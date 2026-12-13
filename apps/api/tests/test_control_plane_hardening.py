import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.domains.admin_auth.auth_models import AdminSession
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.crypto import token_hash
from app.domains.audit.models import PlatformAuditEvent
from app.domains.audit.service import record_platform_audit_event
from app.domains.auth.models import User
from app.domains.billing.models import CreditLedgerEntry
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
    AdminRolePermission,
)
from app.domains.onboarding.models import OnboardingProgress
from app.domains.workspaces.models import Workspace
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof


async def create_customer(
    db_session,
    *,
    label: str,
    active: bool = True,
) -> User:
    suffix = uuid.uuid4().hex[:12]
    user = User(
        email=f"{label}-{suffix}@example.com",
        full_name=f"{label.title()} {suffix}",
        is_active=active,
    )
    db_session.add(user)
    await db_session.flush()
    return user


async def create_workspace(db_session, owner: User) -> Workspace:
    workspace = Workspace(
        owner_id=owner.id,
        name="Hardening Workspace",
        business_name="Hardening Studio",
    )
    db_session.add(workspace)
    await db_session.flush()
    return workspace


def client() -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    )


@pytest.mark.asyncio
async def test_workspace_ownership_transfer_and_onboarding_reset(db_session):
    owner = await create_customer(db_session, label="owner")
    target = await create_customer(db_session, label="target")
    workspace = await create_workspace(db_session, owner)
    workspace_id = workspace.id
    workspace.onboarding_completed = True
    progress = OnboardingProgress(
        workspace_id=workspace_id,
        status="completed",
        completed_steps=["business_profile"],
        completed_at=datetime.now(UTC),
    )
    db_session.add(progress)
    await db_session.commit()

    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key="operations",
            db=db_session,
        )

        transfer_response = await http.post(
            f"/control/v1/workspaces/{workspace_id}/transfer-ownership",
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "workspaces.ownership.transfer",
                )
            },
            json={
                "target_user_id": target.id,
                "reason": "Customer requested ownership transfer.",
            },
        )
        assert transfer_response.status_code == 200, transfer_response.text
        assert transfer_response.json()["new_owner_id"] == target.id

        reset_response = await http.post(
            f"/control/v1/workspaces/{workspace_id}/onboarding/reset",
            json={"reason": "Support re-running onboarding."},
        )
        assert reset_response.status_code == 200, reset_response.text
        assert reset_response.json()["progress_reset"] is True

    refreshed = (
        await db_session.execute(
            select(Workspace)
            .where(Workspace.id == workspace_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    assert refreshed.owner_id == target.id
    assert refreshed.onboarding_completed is False

    refreshed_progress = (
        await db_session.execute(
            select(OnboardingProgress)
            .where(OnboardingProgress.workspace_id == workspace_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    assert refreshed_progress.status == "not_started"
    assert refreshed_progress.completed_steps == []
    assert refreshed_progress.completed_at is None

    actions = set(
        (
            await db_session.execute(
                select(PlatformAuditEvent.action).where(
                    PlatformAuditEvent.actor_id == staff.id
                )
            )
        )
        .scalars()
        .all()
    )
    assert "admin.workspace.ownership_transferred" in actions
    assert "admin.workspace.onboarding_reset" in actions


@pytest.mark.asyncio
async def test_workspace_management_denied_without_permission(db_session):
    owner = await create_customer(db_session, label="owner")
    target = await create_customer(db_session, label="target")
    workspace = await create_workspace(db_session, owner)
    await db_session.commit()

    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        await authenticate_staff(
            http,
            staff_email,
            role_key="analyst",
            db=db_session,
        )

        response = await http.post(
            f"/control/v1/workspaces/{workspace.id}/transfer-ownership",
            json={
                "target_user_id": target.id,
                "reason": "Unauthorized transfer attempt.",
            },
        )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_security_settings_update_and_effective_session_ttl(db_session):
    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key="platform_owner",
            db=db_session,
        )

        update_response = await http.patch(
            "/control/v1/settings",
            json={
                "session_hours": 12,
                "max_password_failures": 7,
                "reason": "Tightening staff authentication policy.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "platform.settings.manage",
                )
            },
        )
        assert update_response.status_code == 200, update_response.text
        body = update_response.json()
        assert body["session_hours"] == 12
        assert body["max_password_failures"] == 7

        get_response = await http.get("/control/v1/settings")
        assert get_response.status_code == 200, get_response.text
        assert get_response.json()["session_hours"] == 12
        assert get_response.json()["max_password_failures"] == 7

        invalid_response = await http.patch(
            "/control/v1/settings",
            json={
                "session_hours": 0,
                "reason": "Out of range setting.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "platform.settings.manage",
                )
            },
        )
        assert invalid_response.status_code == 422

    audit_event = (
        await db_session.execute(
            select(PlatformAuditEvent).where(
                PlatformAuditEvent.action == "admin.security.settings_updated"
            )
        )
    ).scalar_one()
    assert audit_event.actor_id == staff.id
    assert audit_event.before_state == {
        "login_ttl_hours": 8,
        "failed_attempt_limit": 5,
    }
    assert audit_event.after_state == {
        "login_ttl_hours": 12,
        "failed_attempt_limit": 7,
    }

    # The authentication service resolves the persisted override instead of
    # only reading the compiled class constants.
    now = datetime.now(UTC)
    raw_token = await AdminAuthenticationService(db_session)._create_session(
        staff.id,
        now,
        None,
        None,
    )
    await db_session.flush()

    session = (
        await db_session.execute(
            select(AdminSession).where(AdminSession.id == token_hash(raw_token))
        )
    ).scalar_one()
    lifetime = session.expires_at - now
    assert timedelta(hours=11, minutes=59) <= lifetime <= timedelta(hours=12, minutes=1)


@pytest.mark.asyncio
async def test_security_settings_denied_without_permission(db_session):
    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key="operations",
            db=db_session,
        )

        response = await http.patch(
            "/control/v1/settings",
            json={
                "session_hours": 4,
                "reason": "Unauthorized settings change.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "platform.settings.manage",
                )
            },
        )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_audit_filters_totals_and_csv_export(db_session):
    now = datetime.now(UTC)

    await record_platform_audit_event(
        db_session,
        actor_type="admin",
        actor_id="audit-actor-one",
        action="test.audit.one",
        target_type="workspace",
        target_id="ws_audit_one",
        reason="=SUM(1,2)",
        occurred_at=now,
    )
    await record_platform_audit_event(
        db_session,
        actor_type="system",
        actor_id="audit-actor-two",
        action="test.audit.two",
        target_type="workspace",
        target_id="ws_audit_two",
        occurred_at=now - timedelta(days=10),
    )
    await db_session.commit()

    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        await authenticate_staff(
            http,
            staff_email,
            role_key="platform_owner",
            db=db_session,
        )

        filtered = await http.get(
            "/control/v1/audit",
            params={
                "action": "test.audit.two",
                "actor_type": "system",
                "target_type": "workspace",
            },
        )
        assert filtered.status_code == 200, filtered.text
        assert filtered.headers["x-total-count"] == "1"
        assert [event["action"] for event in filtered.json()] == ["test.audit.two"]

        date_filtered = await http.get(
            "/control/v1/audit",
            params={
                "action": "test.audit.one",
                "from_date": now.date().isoformat(),
                "to_date": now.date().isoformat(),
            },
        )
        assert date_filtered.status_code == 200, date_filtered.text
        assert date_filtered.headers["x-total-count"] == "1"

        export_response = await http.get(
            "/control/v1/audit/export",
            params={"target_id": "ws_audit_one"},
        )
        assert export_response.status_code == 200, export_response.text
        assert export_response.headers["content-type"].startswith("text/csv")
        assert "test.audit.one" in export_response.text
        assert "'=SUM(1,2)" in export_response.text

    export_audit = (
        await db_session.execute(
            select(PlatformAuditEvent).where(
                PlatformAuditEvent.action == "control_plane.audit.exported"
            )
        )
    ).scalar_one()
    assert export_audit.metadata_json["row_count"] == 1


@pytest.mark.asyncio
async def test_rbac_role_permissions_come_from_database(db_session):
    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key="platform_owner",
            db=db_session,
        )

        custom_role = AdminRole(
            key="custom_reader",
            name="Custom Reader",
            description="Not present in the static catalogue.",
            is_system=False,
            is_active=True,
        )
        db_session.add(custom_role)
        await db_session.flush()
        db_session.add(
            AdminRolePermission(
                role_id=custom_role.id,
                permission_key="control_plane.analytics.read",
            )
        )
        db_session.add(
            AdminRoleAssignment(
                admin_user_id=staff.id,
                role_id=custom_role.id,
                scope_type="platform",
                scope_id=None,
                assigned_by_admin_id=staff.id,
                reason="Custom role test assignment.",
                expires_at=datetime.now(UTC) + timedelta(days=2),
            )
        )
        await db_session.commit()

        roles_response = await http.get("/control/v1/staff/roles")
        assert roles_response.status_code == 200, roles_response.text
        roles = {role["key"]: role for role in roles_response.json()}
        assert roles["custom_reader"]["permissions"] == ["control_plane.analytics.read"]

        permissions_response = await http.get("/control/v1/staff/roles/permissions")
        assert permissions_response.status_code == 200
        permission_keys = {item["key"] for item in permissions_response.json()}
        assert "staff.roles.manage" in permission_keys
        assert "workspaces.manage" in permission_keys

        assignments_response = await http.get(
            "/control/v1/staff/roles/assignments",
            params={
                "role_key": "custom_reader",
                "active_only": "true",
                "expiring_within_days": 7,
            },
        )
        assert assignments_response.status_code == 200
        assert assignments_response.headers["x-total-count"] == "1"
        assert len(assignments_response.json()) == 1

        access_response = await http.get(f"/control/v1/staff/roles/access/{staff.id}")
        assert access_response.status_code == 200
        access = access_response.json()["access"]
        assert "staff.roles.manage" in access["platform"]["permissions"]
        assert "control_plane.analytics.read" in access["platform"]["permissions"]


@pytest.mark.asyncio
async def test_credit_adjustment_idempotency(db_session):
    owner = await create_customer(db_session, label="credits-owner")
    workspace = await create_workspace(db_session, owner)
    await db_session.commit()

    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key="platform_owner",
            db=db_session,
        )

        headers = {"Idempotency-Key": "adjust-credit-0001"}
        payload = {"delta": 100, "reason": "Goodwill credit for outage."}

        first = await http.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json=payload,
            headers={
                **headers,
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "billing.credits.adjust",
                ),
            },
        )
        assert first.status_code == 200, first.text
        first_body = first.json()
        assert first_body["balance_after"] == 100
        assert "idempotent-replayed" not in first.headers

        replay = await http.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json=payload,
            headers={
                **headers,
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "billing.credits.adjust",
                ),
            },
        )
        assert replay.status_code == 200, replay.text
        assert replay.headers["idempotent-replayed"] == "true"
        assert replay.json()["entry_id"] == first_body["entry_id"]
        assert replay.json()["balance_after"] == 100

        mismatch = await http.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json={"delta": 500, "reason": "Different request."},
            headers={
                **headers,
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "billing.credits.adjust",
                ),
            },
        )
        assert mismatch.status_code == 409

        invalid_key = await http.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json=payload,
            headers={
                "Idempotency-Key": "short",
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "billing.credits.adjust",
                ),
            },
        )
        assert invalid_key.status_code == 422

    entry_count = (
        await db_session.execute(
            select(func.count(CreditLedgerEntry.id)).where(
                CreditLedgerEntry.workspace_id == workspace.id
            )
        )
    ).scalar_one()
    assert entry_count == 1



@pytest.mark.asyncio
async def test_audit_filter_accepts_maximum_date(db_session):
    staff_email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        await authenticate_staff(
            http,
            staff_email,
            role_key="platform_owner",
            db=db_session,
        )

        response = await http.get(
            "/control/v1/audit",
            params={"to_date": "9999-12-31"},
        )

    assert response.status_code == 200, response.text



@pytest.mark.asyncio
async def test_security_incident_read_permission_does_not_grant_write_access(
    db_session,
):
    staff_email = f"security-reader-{uuid.uuid4().hex[:12]}@example.com"

    async with client() as http:
        staff = await authenticate_staff(
            http,
            staff_email,
            role_key=None,
            db=db_session,
        )

        role = AdminRole(
            key=f"security_reader_{uuid.uuid4().hex[:8]}",
            name="Security Incident Reader",
            description="Read-only security incident access.",
            is_system=False,
            is_active=True,
        )
        db_session.add(role)
        await db_session.flush()

        db_session.add(
            AdminRolePermission(
                role_id=role.id,
                permission_key="security.incidents.read",
            )
        )
        db_session.add(
            AdminRoleAssignment(
                admin_user_id=staff.id,
                role_id=role.id,
                scope_type="platform",
                scope_id=None,
                assigned_by_admin_id=staff.id,
                reason="Read-only security incident access test.",
                expires_at=datetime.now(UTC) + timedelta(days=2),
            )
        )
        await db_session.commit()

        overview = await http.get("/control/v1/security/overview")
        assert overview.status_code == 200, overview.text

        create_response = await http.post(
            "/control/v1/security/incidents",
            json={
                "title": "Unauthorized incident creation",
                "summary": "This request must be rejected.",
                "severity": "medium",
                "target_type": "system",
                "target_id": "platform",
            },
        )
        assert create_response.status_code == 403, create_response.text

        triage_response = await http.post(
            "/control/v1/security/incidents/sinc_test/triage",
            json={
                "status": "investigating",
                "resolution_notes": "This request must be rejected.",
            },
        )
        assert triage_response.status_code == 403, triage_response.text
