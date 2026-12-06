import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.domains.admin_auth.auth_models import (
    AdminMfaCredential,
)
from app.domains.admin_auth.models import (
    AdminUser,
    AdminUserStatus,
)
from app.domains.audit.models import PlatformAuditEvent
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
)
from app.domains.control_plane.rbac.service import (
    RBACError,
    bootstrap_platform_owner,
    recover_platform_owner,
    seed_role_catalogue,
)

RECOVERY_SECRET = "test-owner-recovery-secret-32-characters"


async def create_staff(db_session, *, status=AdminUserStatus.ACTIVE):
    suffix = uuid.uuid4().hex[:12]

    staff = AdminUser(
        email=f"owner-recovery-{suffix}@bagg.ng",
        full_name=f"Owner Recovery {suffix}",
        status=status,
    )

    db_session.add(staff)
    await db_session.flush()

    return staff


async def add_verified_mfa(db_session, admin_user_id):
    db_session.add(
        AdminMfaCredential(
            admin_user_id=admin_user_id,
            encrypted_secret="test-encrypted-mfa-secret",
            verified_at=datetime.now(UTC),
        )
    )
    await db_session.flush()


@pytest.mark.asyncio
async def test_bootstrap_same_owner_is_idempotent(db_session):
    await seed_role_catalogue(db_session)

    owner = await create_staff(db_session)

    # First bootstrap creates the initial Platform Owner assignment.
    first_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    # Retrying bootstrap for the same owner must return the existing
    # assignment. It must not create another assignment or fail.
    second_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    # Both calls must resolve to the same persisted assignment.
    assert second_assignment.id == first_assignment.id
    assert second_assignment.admin_user_id == owner.id

    # Confirm that exactly one current Platform Owner assignment exists
    # for this identity.
    role_result = await db_session.execute(
        select(AdminRole).where(AdminRole.key == "platform_owner")
    )
    owner_role = role_result.scalar_one()

    assignments_result = await db_session.execute(
        select(AdminRoleAssignment).where(
            AdminRoleAssignment.admin_user_id == owner.id,
            AdminRoleAssignment.role_id == owner_role.id,
            AdminRoleAssignment.scope_type == "platform",
            AdminRoleAssignment.scope_id.is_(None),
            AdminRoleAssignment.revoked_at.is_(None),
        )
    )
    assignments = assignments_result.scalars().all()

    assert len(assignments) == 1
    assert assignments[0].id == first_assignment.id


@pytest.mark.asyncio
async def test_bootstrap_rejects_different_owner_after_history_exists(
    db_session,
):
    await seed_role_catalogue(db_session)

    first_owner = await create_staff(db_session)
    second_owner = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=first_owner.id,
    )

    with pytest.raises(RBACError, match="already been used"):
        await bootstrap_platform_owner(
            db_session,
            target_admin_id=second_owner.id,
        )


@pytest.mark.asyncio
async def test_bootstrap_rejects_expired_owner_history(db_session):
    await seed_role_catalogue(db_session)

    first_owner = await create_staff(db_session)
    second_owner = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=first_owner.id,
    )

    role_result = await db_session.execute(
        select(AdminRole).where(AdminRole.key == "platform_owner")
    )
    role = role_result.scalar_one()

    assignment_result = await db_session.execute(
        select(AdminRoleAssignment).where(
            AdminRoleAssignment.admin_user_id == first_owner.id,
            AdminRoleAssignment.role_id == role.id,
        )
    )
    assignment = assignment_result.scalar_one()

    now = datetime.now(UTC)
    assignment.assigned_at = now - timedelta(days=2)
    assignment.expires_at = now - timedelta(days=1)
    await db_session.flush()

    with pytest.raises(RBACError, match="already been used"):
        await bootstrap_platform_owner(
            db_session,
            target_admin_id=second_owner.id,
        )


@pytest.mark.asyncio
async def test_recovery_replaces_existing_owner_and_records_audit(
    db_session,
    monkeypatch,
):
    await seed_role_catalogue(db_session)

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_OWNER_RECOVERY_TOKEN",
        RECOVERY_SECRET,
    )

    old_owner = await create_staff(db_session)
    new_owner = await create_staff(db_session)

    old_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=old_owner.id,
    )

    # Simulate the previous owner becoming inaccessible.
    old_owner.status = AdminUserStatus.SUSPENDED

    await add_verified_mfa(db_session, new_owner.id)

    new_assignment = await recover_platform_owner(
        db_session,
        target_admin_id=new_owner.id,
        recovery_token=RECOVERY_SECRET,
        operator_id="incident-test-001",
        reason="Recovery test after owner account suspension.",
    )

    await db_session.flush()

    assert new_assignment.admin_user_id == new_owner.id
    assert new_assignment.id != old_assignment.id

    await db_session.refresh(old_assignment)

    assert old_assignment.revoked_at is not None
    assert old_assignment.revoked_by_admin_id is None

    audit_result = await db_session.execute(
        select(PlatformAuditEvent).where(
            PlatformAuditEvent.action == "control_plane.platform_owner.recovered"
        )
    )
    audit_event = audit_result.scalar_one()

    assert audit_event.actor_type == "service"
    assert audit_event.actor_id == "control_plane_owner_recovery"
    assert audit_event.metadata_json["operator_id"] == "incident-test-001"

    assert RECOVERY_SECRET not in str(audit_event.metadata_json)
    assert RECOVERY_SECRET not in str(audit_event.before_state)
    assert RECOVERY_SECRET not in str(audit_event.after_state)


@pytest.mark.asyncio
async def test_recovery_rejects_invalid_secret(db_session, monkeypatch):
    await seed_role_catalogue(db_session)

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_OWNER_RECOVERY_TOKEN",
        RECOVERY_SECRET,
    )

    owner = await create_staff(db_session)
    await add_verified_mfa(db_session, owner.id)

    with pytest.raises(RBACError, match="authorization failed"):
        await recover_platform_owner(
            db_session,
            target_admin_id=owner.id,
            recovery_token="incorrect-secret",
            operator_id="incident-test-002",
            reason="Invalid recovery secret test.",
        )


@pytest.mark.asyncio
async def test_recovery_requires_verified_mfa(db_session, monkeypatch):
    await seed_role_catalogue(db_session)

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_OWNER_RECOVERY_TOKEN",
        RECOVERY_SECRET,
    )

    owner = await create_staff(db_session)

    with pytest.raises(RBACError, match="verified MFA"):
        await recover_platform_owner(
            db_session,
            target_admin_id=owner.id,
            recovery_token=RECOVERY_SECRET,
            operator_id="incident-test-003",
            reason="MFA enforcement test.",
        )


@pytest.mark.asyncio
async def test_recovery_rejects_non_active_target(db_session, monkeypatch):
    await seed_role_catalogue(db_session)

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_OWNER_RECOVERY_TOKEN",
        RECOVERY_SECRET,
    )

    owner = await create_staff(
        db_session,
        status=AdminUserStatus.SUSPENDED,
    )
    await add_verified_mfa(db_session, owner.id)

    with pytest.raises(RBACError, match="unavailable"):
        await recover_platform_owner(
            db_session,
            target_admin_id=owner.id,
            recovery_token=RECOVERY_SECRET,
            operator_id="incident-test-004",
            reason="Inactive target enforcement test.",
        )


@pytest.mark.asyncio
async def test_recovery_requires_reason(db_session, monkeypatch):
    await seed_role_catalogue(db_session)

    monkeypatch.setattr(
        settings,
        "CONTROL_PLANE_OWNER_RECOVERY_TOKEN",
        RECOVERY_SECRET,
    )

    owner = await create_staff(db_session)
    await add_verified_mfa(db_session, owner.id)

    with pytest.raises(RBACError, match="reason is required"):
        await recover_platform_owner(
            db_session,
            target_admin_id=owner.id,
            recovery_token=RECOVERY_SECRET,
            operator_id="incident-test-005",
            reason=" ",
        )
