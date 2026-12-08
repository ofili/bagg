from datetime import UTC, datetime, timedelta
import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.domains.control_plane.rbac.service import assign_role, revoke_role
from app.main import app
from tests.helpers import authenticate_staff
from tests.test_control_plane_route_authorization import (
    _assert_identity_rejected,
)


@pytest.mark.asyncio
async def test_disabled_staff_is_denied_by_every_control_plane_route():
    email = f"disabled-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            status="disabled",
            role_key="platform_owner",
        )

        await _assert_identity_rejected(
            client,
            identity_description="disabled staff identity",
        )


@pytest.mark.asyncio
async def test_revoked_analytics_role_loses_route_access_immediately(db_session):
    owner_email = f"role-owner-{uuid.uuid4().hex[:12]}@example.com"
    analyst_email = f"role-analyst-{uuid.uuid4().hex[:12]}@example.com"

    async with (
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as owner_client,
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as analyst_client,
    ):
        owner = await authenticate_staff(
            owner_client,
            owner_email,
            db=db_session,
        )
        analyst = await authenticate_staff(
            analyst_client,
            analyst_email,
            role_key=None,
            db=db_session,
        )

        assignment = await assign_role(
            db_session,
            target_admin_id=analyst.id,
            role_key="analyst",
            assigned_by_admin_id=owner.id,
            reason="Route-level authorization lifecycle regression.",
        )
        await db_session.commit()

        allowed = await analyst_client.get(
            "/control/v1/analytics/overview",
        )
        assert allowed.status_code == 200, allowed.text

        await revoke_role(
            db_session,
            assignment_id=assignment.id,
            revoked_by_admin_id=owner.id,
            reason="End temporary analytics access.",
        )
        await db_session.commit()

        denied = await analyst_client.get(
            "/control/v1/analytics/overview",
        )
        assert denied.status_code == 403, denied.text


@pytest.mark.asyncio
async def test_expired_analytics_role_is_denied_at_route_level(db_session):
    owner_email = f"expiry-owner-{uuid.uuid4().hex[:12]}@example.com"
    analyst_email = f"expiry-analyst-{uuid.uuid4().hex[:12]}@example.com"

    async with (
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as owner_client,
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as analyst_client,
    ):
        owner = await authenticate_staff(
            owner_client,
            owner_email,
            db=db_session,
        )
        analyst = await authenticate_staff(
            analyst_client,
            analyst_email,
            role_key=None,
            db=db_session,
        )

        assignment = await assign_role(
            db_session,
            target_admin_id=analyst.id,
            role_key="analyst",
            assigned_by_admin_id=owner.id,
            reason="Expired analytics access regression.",
            expires_at=datetime.now(UTC) + timedelta(days=1),
        )

        now = datetime.now(UTC)

        assignment.assigned_at = now - timedelta(days=2)
        assignment.expires_at = now - timedelta(days=1)

        await db_session.commit()

        denied = await analyst_client.get(
            "/control/v1/analytics/overview",
        )

        assert denied.status_code == 403, denied.text
