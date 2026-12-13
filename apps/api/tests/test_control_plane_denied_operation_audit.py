import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.models import AdminUser
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)
from app.domains.control_plane.rbac.service import seed_role_catalogue
from app.domains.audit.models import PlatformAuditEvent
from app.domains.auth.models import User
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof


async def _grant_test_permissions(
    db_session,
    *,
    role_key: str,
    permissions: set[str],
) -> None:
    role_result = await db_session.execute(
        select(AdminRole).where(AdminRole.key == role_key)
    )
    role = role_result.scalar_one()

    existing_result = await db_session.execute(
        select(AdminRolePermission.permission_key).where(
            AdminRolePermission.role_id == role.id
        )
    )
    existing = set(existing_result.scalars().all())

    for permission_key in permissions - existing:
        db_session.add(
            AdminRolePermission(
                role_id=role.id,
                permission_key=permission_key,
            )
        )

    await db_session.commit()


async def _committed_denial_events(action: str):
    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(PlatformAuditEvent).where(
                PlatformAuditEvent.action == action
            )
        )
        return list(result.scalars().all())


async def _denial_events(db_session):
    result = await db_session.execute(
        select(PlatformAuditEvent).where(
            PlatformAuditEvent.action == "control_plane.authorization.denied"
        )
    )
    return list(result.scalars().all())



@pytest.mark.asyncio
async def test_role_assignment_escalation_is_audited_and_rolled_back(
    db_session,
):
    suffix = uuid.uuid4().hex[:12]
    actor_email = f"role-denial-actor-{suffix}@bagg.app"
    target_email = f"role-denial-target-{suffix}@bagg.app"

    await seed_role_catalogue(db_session)
    await db_session.commit()

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        actor = await authenticate_staff(
            client,
            actor_email,
            role_key="support",
        )

        # Create the target using a separate client so its staff cookie
        # cannot overwrite the actor's authenticated session.
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as target_client:
            target = await authenticate_staff(
                target_client,
                target_email,
                role_key=None,
            )

        await _grant_test_permissions(
            db_session,
            role_key="support",
            permissions={"staff.roles.manage"},
        )

        proof = await create_step_up_proof(
            client,
            actor.id,
            "staff.roles.manage",
        )

        response = await client.post(
            "/control/v1/staff/roles/assignments",
            json={
                "admin_user_id": target.id,
                "role_key": "platform_owner",
                "reason": "Attempted escalation regression.",
                "scope_type": "platform",
                "scope_id": None,
            },
            headers={"X-Admin-Step-Up-Proof": proof},
        )

    assert response.status_code == 403, response.text

    events = await _committed_denial_events(
        "control_plane.role.assignment.denied"
    )
    assert len(events) == 1

    event = events[0]
    assert event.actor_id == actor.id
    assert event.target_type == "admin_user"
    assert event.target_id == target.id
    assert event.outcome == "denied"
    assert event.reason == "permission_bundle_exceeds_actor_permissions"
    assert event.metadata_json == {
        "target_admin_id": target.id,
        "role_key": "platform_owner",
        "scope_type": "platform",
        "scope_id": None,
    }

    async with AsyncSessionLocal() as session:
        assignment_count = await session.scalar(
            select(func.count(AdminRoleAssignment.id)).where(
                AdminRoleAssignment.admin_user_id == target.id,
                AdminRoleAssignment.role_id
                == select(AdminRole.id)
                .where(AdminRole.key == "platform_owner")
                .scalar_subquery(),
                AdminRoleAssignment.revoked_at.is_(None),
            )
        )

    assert assignment_count == 0


@pytest.mark.asyncio
async def test_invitation_role_escalation_is_audited_without_provisioning_staff(
    db_session,
):
    suffix = uuid.uuid4().hex[:12]
    actor_email = f"invite-denial-actor-{suffix}@bagg.app"
    invited_email = f"invite-denial-target-{suffix}@bagg.app"

    await seed_role_catalogue(db_session)
    await db_session.commit()

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        actor = await authenticate_staff(
            client,
            actor_email,
            role_key="support",
        )

        await _grant_test_permissions(
            db_session,
            role_key="support",
            permissions={
                "staff.roles.manage",
                "staff.accounts.manage",
            },
        )

        proof = await create_step_up_proof(
            client,
            actor.id,
            "staff.accounts.invite",
        )

        response = await client.post(
            "/control/v1/staff/accounts/invite",
            json={
                "email": invited_email,
                "full_name": "Escalation Regression Target",
                "role_key": "platform_owner",
                "reason": "Attempted invitation escalation regression.",
            },
            headers={"X-Admin-Step-Up-Proof": proof},
        )

    assert response.status_code == 403, response.text

    events = await _committed_denial_events(
        "control_plane.staff.invitation.denied"
    )
    assert len(events) == 1

    event = events[0]
    assert event.actor_id == actor.id
    assert event.target_type == "staff_invitation"
    assert event.target_id == invited_email
    assert event.outcome == "denied"
    assert event.reason == "invitation_role_escalation"
    assert event.metadata_json == {
        "attempted_email": invited_email,
        "role_key": "platform_owner",
        "requested_scope_type": "platform",
        "requested_scope_id": None,
    }

    async with AsyncSessionLocal() as session:
        invited_count = await session.scalar(
            select(func.count(AdminUser.id)).where(
                AdminUser.email == invited_email
            )
        )

    assert invited_count == 0


@pytest.mark.asyncio
async def test_denied_high_risk_operation_is_audited(db_session):
    customer = User(
        email=f"audit-denial-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Audit Denial Target",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.commit()

    email = f"audit-denial-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(
            client,
            email,
            role_key=None,
        )

        response = await client.post(
            f"/control/v1/customers/{customer.id}/suspend",
            json={"reason": "Security investigation."},
        )

    assert response.status_code == 403, response.text

    events = await _denial_events(db_session)

    assert len(events) == 1
    event = events[0]

    assert event.actor_type == "admin"
    assert event.actor_id == staff.id
    assert event.action == "control_plane.authorization.denied"
    assert event.target_type == "permission"
    assert event.target_id == "customers.suspend"
    assert event.outcome == "denied"
    assert event.correlation_id
    assert event.metadata_json["http_method"] == "POST"
    assert event.metadata_json["route"] == "/control/v1/customers/{user_id}/suspend"
    assert event.metadata_json["scope_type"] == "platform"


@pytest.mark.asyncio
async def test_successful_high_risk_operation_creates_no_denial_event(
    db_session,
):
    customer = User(
        email=f"audit-success-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Audit Success Target",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.commit()

    email = f"audit-success-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        response = await client.post(
            f"/control/v1/customers/{customer.id}/suspend",
            json={"reason": "Confirmed policy violation."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "customers.suspend",
                )
            },
        )

    assert response.status_code == 200, response.text
    assert await _denial_events(db_session) == []


@pytest.mark.asyncio
async def test_denied_low_risk_read_does_not_create_denial_event(
    db_session,
):
    email = f"audit-read-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            role_key=None,
        )

        response = await client.get("/control/v1/customers")

    assert response.status_code == 403, response.text
    assert await _denial_events(db_session) == []
