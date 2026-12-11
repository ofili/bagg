import asyncio
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.models import AdminUser, AdminUserStatus
from app.domains.admin_auth.service import AdminUserService
from app.domains.control_plane.rbac.models import (
    AdminRole,
    AdminRoleAssignment,
)
from app.domains.control_plane.rbac.repository import RBACRepository
from app.domains.control_plane.rbac.service import (
    RBACError,
    assign_role,
    bootstrap_platform_owner,
    revoke_role,
    seed_role_catalogue,
)
from app.domains.control_plane.services.staff_protection import (
    ensure_not_final_platform_owner,
)


async def create_staff(
    db_session,
    *,
    status=AdminUserStatus.ACTIVE,
):
    suffix = uuid.uuid4().hex[:12]
    staff = AdminUser(
        email=f"rbac-{suffix}@bagg.ng",
        full_name=f"RBAC Test {suffix}",
        status=status,
    )
    db_session.add(staff)
    await db_session.flush()
    return staff


@pytest.mark.asyncio
async def test_role_catalogue_is_seeded_idempotently(db_session):
    await seed_role_catalogue(db_session)
    await db_session.flush()

    first_result = await db_session.execute(select(AdminRole))
    first_roles = first_result.scalars().all()
    first_ids = {role.key: role.id for role in first_roles}

    await seed_role_catalogue(db_session)
    await db_session.flush()

    second_result = await db_session.execute(select(AdminRole))
    second_roles = second_result.scalars().all()

    assert len(second_roles) == len(first_roles)
    assert {role.key: role.id for role in second_roles} == first_ids


@pytest.mark.asyncio
async def test_catalogue_synchronization_serializes_with_concurrent_sync():
    """Two catalogue syncs must not race on role creation.

    Without the RBAC advisory lock, the second transaction would race the
    first transaction's uncommitted role inserts and fail on the unique role
    key after the first commits. The lock must make the second wait and then
    reuse the committed catalogue.
    """

    from app.domains.control_plane.rbac.catalogue import ROLE_CATALOGUE

    async with AsyncSessionLocal() as first:
        await seed_role_catalogue(first)

        started = asyncio.Event()

        async def sync_in_second_transaction() -> None:
            async with AsyncSessionLocal() as second:
                started.set()
                await seed_role_catalogue(second)
                await second.commit()

        task = asyncio.create_task(sync_in_second_transaction())
        await started.wait()
        await asyncio.sleep(0.5)

        # The second transaction must still be waiting for the advisory lock.
        assert not task.done()

        await first.commit()
        await asyncio.wait_for(task, timeout=15)

    async with AsyncSessionLocal() as verify:
        roles = (await verify.execute(select(AdminRole))).scalars().all()

    assert {role.key for role in roles} == set(ROLE_CATALOGUE)


@pytest.mark.asyncio
async def test_unassigned_staff_has_no_permissions(db_session):
    await seed_role_catalogue(db_session)
    staff = await create_staff(db_session)

    repository = RBACRepository(db_session)

    assert (
        await repository.list_effective_permissions(
            admin_user_id=staff.id,
        )
        == []
    )

    assert not await repository.has_permission(
        admin_user_id=staff.id,
        permission_key="control_plane.analytics.read",
    )


@pytest.mark.asyncio
async def test_platform_owner_receives_explicit_permission_bundle(db_session):
    await seed_role_catalogue(db_session)

    owner = await create_staff(
        db_session,
        status=AdminUserStatus.ACTIVE,
    )

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    repository = RBACRepository(db_session)
    permissions = set(
        await repository.list_effective_permissions(
            admin_user_id=owner.id,
        )
    )

    from app.domains.control_plane.rbac.permissions import PERMISSIONS

    assert permissions == set(PERMISSIONS)
    assert await repository.has_permission(
        admin_user_id=owner.id,
        permission_key="staff.roles.manage",
    )


@pytest.mark.asyncio
async def test_invited_platform_owner_has_no_effective_permissions(db_session):
    await seed_role_catalogue(db_session)

    owner = await create_staff(
        db_session,
        status=AdminUserStatus.INVITED,
    )

    assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    repository = RBACRepository(db_session)

    assert assignment.admin_user_id == owner.id
    assert (
        await repository.list_effective_permissions(
            admin_user_id=owner.id,
        )
        == []
    )
    assert not await repository.has_permission(
        admin_user_id=owner.id,
        permission_key="staff.roles.manage",
    )


@pytest.mark.asyncio
async def test_workspace_assignment_does_not_grant_platform_permission(
    db_session,
):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    assignment = await assign_role(
        db_session,
        target_admin_id=target.id,
        role_key="support",
        assigned_by_admin_id=owner.id,
        reason="Workspace-specific support access.",
        scope_type="workspace",
        scope_id="ws_rbac_test",
    )
    await db_session.flush()

    repository = RBACRepository(db_session)

    assert await repository.has_permission(
        admin_user_id=target.id,
        permission_key="customers.read",
        scope_type="workspace",
        scope_id="ws_rbac_test",
    )
    assert not await repository.has_permission(
        admin_user_id=target.id,
        permission_key="customers.read",
        scope_type="workspace",
        scope_id="ws_other",
    )
    assert not await repository.has_permission(
        admin_user_id=target.id,
        permission_key="customers.read",
        scope_type="platform",
    )
    assert assignment.scope_id == "ws_rbac_test"


@pytest.mark.asyncio
async def test_revoked_assignment_removes_effective_permissions(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    assignment = await assign_role(
        db_session,
        target_admin_id=target.id,
        role_key="analyst",
        assigned_by_admin_id=owner.id,
        reason="Temporary analytics access.",
    )
    await db_session.flush()

    repository = RBACRepository(db_session)
    assert await repository.has_permission(
        admin_user_id=target.id,
        permission_key="control_plane.analytics.read",
    )

    await revoke_role(
        db_session,
        assignment_id=assignment.id,
        revoked_by_admin_id=owner.id,
        reason="Temporary access has ended.",
    )
    await db_session.flush()

    assert not await repository.has_permission(
        admin_user_id=target.id,
        permission_key="control_plane.analytics.read",
    )


@pytest.mark.asyncio
async def test_expired_assignment_is_not_effective(db_session):
    await seed_role_catalogue(db_session)
    staff = await create_staff(db_session)

    role_result = await db_session.execute(
        select(AdminRole).where(AdminRole.key == "analyst")
    )
    role = role_result.scalar_one()

    db_session.add(
        AdminRoleAssignment(
            admin_user_id=staff.id,
            role_id=role.id,
            scope_type="platform",
            scope_id=None,
            assigned_by_admin_id=None,
            reason="Expired test assignment.",
            assigned_at=datetime.now(UTC) - timedelta(days=2),
            expires_at=datetime.now(UTC) - timedelta(days=1),
        )
    )
    await db_session.flush()

    repository = RBACRepository(db_session)
    assert not await repository.has_permission(
        admin_user_id=staff.id,
        permission_key="control_plane.analytics.read",
    )


@pytest.mark.asyncio
async def test_staff_cannot_assign_role_to_themselves(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="themselves"):
        await assign_role(
            db_session,
            target_admin_id=owner.id,
            role_key="analyst",
            assigned_by_admin_id=owner.id,
            reason="Self-assignment regression test.",
        )


@pytest.mark.asyncio
async def test_assigner_cannot_grant_permissions_they_do_not_hold(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    support_staff = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    await assign_role(
        db_session,
        target_admin_id=support_staff.id,
        role_key="platform_admin",
        assigned_by_admin_id=owner.id,
        reason="Delegated role-management access.",
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="permissions"):
        await assign_role(
            db_session,
            target_admin_id=target.id,
            role_key="platform_owner",
            assigned_by_admin_id=support_staff.id,
            reason="Privilege escalation regression test.",
        )


@pytest.mark.asyncio
async def test_staff_without_role_management_permission_cannot_assign(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    analyst = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(db_session, target_admin_id=owner.id)
    await db_session.flush()

    await assign_role(
        db_session,
        target_admin_id=analyst.id,
        role_key="analyst",
        assigned_by_admin_id=owner.id,
        reason="Read-only analytics access.",
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="staff.roles.manage"):
        await assign_role(
            db_session,
            target_admin_id=target.id,
            role_key="analyst",
            assigned_by_admin_id=analyst.id,
            reason="Unauthorized role assignment.",
        )


@pytest.mark.asyncio
async def test_staff_without_role_management_permission_cannot_revoke(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    analyst = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(db_session, target_admin_id=owner.id)
    await db_session.flush()

    assignment = await assign_role(
        db_session,
        target_admin_id=target.id,
        role_key="analyst",
        assigned_by_admin_id=owner.id,
        reason="Read-only analytics access.",
    )
    await assign_role(
        db_session,
        target_admin_id=analyst.id,
        role_key="analyst",
        assigned_by_admin_id=owner.id,
        reason="Read-only analytics access.",
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="staff.roles.manage"):
        await revoke_role(
            db_session,
            assignment_id=assignment.id,
            revoked_by_admin_id=analyst.id,
            reason="Unauthorized role revocation.",
        )


@pytest.mark.asyncio
async def test_workspace_role_manager_is_limited_to_its_workspace(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)
    manager = await create_staff(db_session)
    target = await create_staff(db_session)

    await bootstrap_platform_owner(db_session, target_admin_id=owner.id)
    await db_session.flush()

    await assign_role(
        db_session,
        target_admin_id=manager.id,
        role_key="platform_admin",
        assigned_by_admin_id=owner.id,
        reason="Workspace A role manager.",
        scope_type="workspace",
        scope_id="ws_rbac_a",
    )
    await db_session.flush()

    assignment = await assign_role(
        db_session,
        target_admin_id=target.id,
        role_key="analyst",
        assigned_by_admin_id=manager.id,
        reason="Workspace A analytics access.",
        scope_type="workspace",
        scope_id="ws_rbac_a",
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="staff.roles.manage"):
        await assign_role(
            db_session,
            target_admin_id=target.id,
            role_key="analyst",
            assigned_by_admin_id=manager.id,
            reason="Cross-workspace assignment must be denied.",
            scope_type="workspace",
            scope_id="ws_rbac_b",
        )

    await revoke_role(
        db_session,
        assignment_id=assignment.id,
        revoked_by_admin_id=manager.id,
        reason="Workspace A access ended.",
    )
    await db_session.flush()

    other_workspace_assignment = await assign_role(
        db_session,
        target_admin_id=target.id,
        role_key="analyst",
        assigned_by_admin_id=owner.id,
        reason="Workspace B analytics access.",
        scope_type="workspace",
        scope_id="ws_rbac_b",
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="staff.roles.manage"):
        await revoke_role(
            db_session,
            assignment_id=other_workspace_assignment.id,
            revoked_by_admin_id=manager.id,
            reason="Cross-workspace revocation must be denied.",
        )


@pytest.mark.asyncio
async def test_final_platform_owner_cannot_be_revoked(db_session):
    await seed_role_catalogue(db_session)
    owner = await create_staff(db_session)

    assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    with pytest.raises(RBACError, match="final active Platform Owner"):
        await revoke_role(
            db_session,
            assignment_id=assignment.id,
            revoked_by_admin_id=owner.id,
            reason="Attempt to remove the final owner.",
        )


@pytest.mark.asyncio
async def test_suspended_owner_does_not_count_as_active_owner(db_session):
    await seed_role_catalogue(db_session)

    active_owner = await create_staff(db_session)
    suspended_owner = await create_staff(
        db_session,
        status=AdminUserStatus.SUSPENDED,
    )

    active_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=active_owner.id,
    )

    await db_session.flush()

    # Create a second owner assignment while the second identity is
    # active, then suspend that identity.
    suspended_owner.status = AdminUserStatus.ACTIVE
    await db_session.flush()

    await assign_role(
        db_session,
        target_admin_id=suspended_owner.id,
        role_key="platform_owner",
        assigned_by_admin_id=active_owner.id,
        reason="Second owner before suspension.",
    )
    await db_session.flush()

    suspended_owner.status = AdminUserStatus.SUSPENDED
    await db_session.flush()

    with pytest.raises(RBACError, match="final active Platform Owner"):
        await revoke_role(
            db_session,
            assignment_id=active_assignment.id,
            revoked_by_admin_id=active_owner.id,
            reason="Regression: suspended owner must not count.",
        )


@pytest.mark.asyncio
async def test_bootstrap_same_owner_is_idempotent(db_session):
    await seed_role_catalogue(db_session)

    owner = await create_staff(db_session)

    first_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    # Same owner retry must return the original assignment.
    second_assignment = await bootstrap_platform_owner(
        db_session,
        target_admin_id=owner.id,
    )
    await db_session.flush()

    assert second_assignment.id == first_assignment.id
    assert second_assignment.admin_user_id == owner.id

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
async def test_concurrent_owner_suspensions_leave_one_active_owner(db_session):
    """Two independent sessions must not both remove a Platform Owner."""
    await seed_role_catalogue(db_session)

    first_owner = await create_staff(db_session)
    second_owner = await create_staff(db_session)

    await bootstrap_platform_owner(
        db_session,
        target_admin_id=first_owner.id,
    )
    await db_session.flush()

    await assign_role(
        db_session,
        target_admin_id=second_owner.id,
        role_key="platform_owner",
        assigned_by_admin_id=first_owner.id,
        reason="Second owner for the concurrency regression.",
    )
    await db_session.commit()

    async def suspend_owner(admin_user_id: str) -> str:
        async with AsyncSessionLocal() as session:
            try:
                # The guard and the mutation share one transaction, mirroring
                # the protected route boundary.
                await ensure_not_final_platform_owner(session, admin_user_id)
                await AdminUserService(session).suspend_staff_user(
                    admin_user_id,
                    commit=False,
                )
                await session.commit()
            except HTTPException as exc:
                await session.rollback()
                return str(exc.status_code)
            return "suspended"

    outcomes = await asyncio.gather(
        suspend_owner(first_owner.id),
        suspend_owner(second_owner.id),
    )

    assert sorted(outcomes) == ["409", "suspended"]

    async with AsyncSessionLocal() as session:
        remaining_owners = await session.scalar(
            select(func.count(func.distinct(AdminUser.id)))
            .select_from(AdminRoleAssignment)
            .join(AdminRole, AdminRole.id == AdminRoleAssignment.role_id)
            .join(AdminUser, AdminUser.id == AdminRoleAssignment.admin_user_id)
            .where(
                AdminRole.key == "platform_owner",
                AdminRole.is_active.is_(True),
                AdminUser.status == AdminUserStatus.ACTIVE,
                AdminRoleAssignment.scope_type == "platform",
                AdminRoleAssignment.scope_id.is_(None),
                AdminRoleAssignment.revoked_at.is_(None),
            )
        )

    assert remaining_owners == 1
