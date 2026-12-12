import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient
from sqlalchemy import update

from app.domains.admin_auth.auth_models import AdminSession
from app.domains.admin_auth.crypto import token_hash
from app.domains.admin_auth.dependencies import ADMIN_SESSION_COOKIE_NAME
from app.domains.admin_auth.staff_router import router as staff_accounts_router
from app.domains.control_plane.rbac.permissions import PERMISSIONS
from app.domains.control_plane.rbac.router import router as rbac_router
from app.domains.control_plane.rbac.service import assign_role
from app.domains.control_plane.router import router as control_plane_router
from tests.helpers import authenticate_staff, authenticate_test_user

_CANONICAL_PREFIX = "/control/v1"
_COMPATIBILITY_PREFIX = "/control-plane"
_HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}


def _router_entries(router, prefix: str) -> list[tuple[APIRoute, str]]:
    """Return route definitions with their effective mounted paths."""
    entries: list[tuple[APIRoute, str]] = []

    for route in router.routes:
        if isinstance(route, APIRoute):
            entries.append((route, f"{prefix}{route.path}"))
            continue

        # FastAPI defers ``include_router`` expansion until startup, storing
        # an ``_IncludedRouter`` placeholder rather than copying the child
        # APIRoutes onto the parent. Flatten those placeholders so the
        # inventory assertions still see every endpoint.
        included_router = getattr(route, "original_router", None)
        include_context = getattr(route, "include_context", None)

        if included_router is not None and include_context is not None:
            entries.extend(
                _router_entries(
                    included_router,
                    f"{prefix}{include_context.prefix}",
                )
            )

    return entries


def _canonical_routes() -> list[tuple[APIRoute, str]]:
    """All canonical Control Plane endpoints, including staff accounts."""
    return (
        _router_entries(control_plane_router, _CANONICAL_PREFIX)
        + _router_entries(rbac_router, _CANONICAL_PREFIX)
        + _router_entries(staff_accounts_router, "")
    )


def _compatibility_routes() -> list[tuple[APIRoute, str]]:
    """Compatibility endpoints; staff accounts are intentionally excluded."""
    return _router_entries(
        control_plane_router, _COMPATIBILITY_PREFIX
    ) + _router_entries(rbac_router, _COMPATIBILITY_PREFIX)


def _permission_keys(dependant) -> set[str]:
    """Find permission keys captured by require_permission dependencies."""
    found: set[str] = set()

    for child in dependant.dependencies:
        call = child.call
        code = getattr(call, "__code__", None)
        closure = getattr(call, "__closure__", None)

        if code is not None and closure:
            captured = {
                name: cell.cell_contents
                for name, cell in zip(code.co_freevars, closure, strict=False)
            }
            permission_key = captured.get("permission_key")

            if isinstance(permission_key, str):
                found.add(permission_key)

        found.update(_permission_keys(child))

    return found


def _route_signature(route: APIRoute, path: str, prefix: str) -> tuple:
    return (
        tuple(sorted(route.methods or ())),
        path.removeprefix(prefix),
    )


def _probe_path(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "route-auth-probe", path)


def _protected_route_requests() -> list[tuple[str, str]]:
    """Return every protected canonical and compatibility method/path pair."""
    requests: list[tuple[str, str]] = []

    for route, path in _canonical_routes() + _compatibility_routes():
        if path.endswith("/me"):
            # /me is authenticated identity discovery, not a business operation.
            # It is still exercised by the identity matrix below.
            pass

        requests.extend(
            (method, _probe_path(path))
            for method in sorted((route.methods or set()) & _HTTP_METHODS)
        )
    return requests


async def _assert_identity_rejected(
    client: AsyncClient,
    *,
    identity_description: str,
) -> None:
    """Assert an identity cannot access any canonical or compatibility route."""
    requests = _protected_route_requests()

    assert requests, "No Control Plane routes were discovered."

    for method, path in requests:
        request_kwargs = {"json": {}} if method != "GET" else {}

        response = await client.request(
            method,
            path,
            **request_kwargs,
        )

        assert response.status_code == 401, (
            f"Expected 401 for {identity_description} on "
            f"{method} {path}; received "
            f"{response.status_code}: {response.text}"
        )


def test_every_control_plane_route_declares_registered_permission():
    routes = _canonical_routes()

    assert (
        len(routes) == 56
    ), f"Expected 56 canonical Control Plane routes, discovered {len(routes)}."

    unprotected = []
    unknown_permissions = []

    for route, path in routes:
        permission_keys = _permission_keys(route.dependant)

        # Identity discovery is authenticated but does not require an
        # operation permission.
        if path.endswith("/me"):
            continue

        if not permission_keys:
            unprotected.append(f"{','.join(sorted(route.methods or []))} {path}")
            continue

        unknown_permissions.extend(
            f"{path}: {permission_key}"
            for permission_key in permission_keys
            if permission_key not in PERMISSIONS
        )
    assert (
        not unprotected
    ), "Control Plane routes missing explicit permission dependencies: " + "; ".join(
        unprotected
    )

    assert (
        not unknown_permissions
    ), "Control Plane routes use unregistered permissions: " + "; ".join(
        unknown_permissions
    )


def test_control_plane_compatibility_mount_matches_canonical_route_inventory():
    canonical_routes = _router_entries(
        control_plane_router, _CANONICAL_PREFIX
    ) + _router_entries(rbac_router, _CANONICAL_PREFIX)

    compatibility_routes = _compatibility_routes()

    canonical = {
        _route_signature(route, path, _CANONICAL_PREFIX)
        for route, path in canonical_routes
    }

    compatibility = {
        _route_signature(route, path, _COMPATIBILITY_PREFIX)
        for route, path in compatibility_routes
    }

    assert (
        len(canonical) == 47
    ), f"Expected 47 canonical compatibility routes, found {len(canonical)}."
    assert (
        canonical == compatibility
    ), "Compatibility route inventory differs from canonical route inventory."


@pytest.mark.asyncio
async def test_anonymous_identity_is_denied_by_every_control_plane_route():
    from app.main import app

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await _assert_identity_rejected(
            client,
            identity_description="anonymous caller",
        )


@pytest.mark.asyncio
async def test_customer_session_is_denied_by_every_control_plane_route():
    from app.main import app

    email = f"customer-boundary-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_test_user(client, email)

        cookie_names = {cookie.name for cookie in client.cookies.jar}

        assert "bagg_session" in cookie_names
        assert ADMIN_SESSION_COOKIE_NAME not in cookie_names

        await _assert_identity_rejected(
            client,
            identity_description="customer-only session",
        )


@pytest.mark.asyncio
async def test_expired_staff_session_is_denied_by_every_control_plane_route(
    db_session,
):
    from app.main import app

    email = f"expired-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            db=db_session,
        )

        raw_token = client.cookies.get(ADMIN_SESSION_COOKIE_NAME)
        assert raw_token

        await db_session.execute(
            update(AdminSession)
            .where(AdminSession.id == token_hash(raw_token))
            .values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await db_session.commit()

        await _assert_identity_rejected(
            client,
            identity_description="expired staff session",
        )


@pytest.mark.asyncio
async def test_revoked_staff_session_is_denied_by_every_control_plane_route(
    db_session,
):
    from app.main import app

    email = f"revoked-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            db=db_session,
        )

        raw_token = client.cookies.get(ADMIN_SESSION_COOKIE_NAME)
        assert raw_token

        await db_session.execute(
            update(AdminSession)
            .where(AdminSession.id == token_hash(raw_token))
            .values(revoked_at=datetime.now(UTC))
        )
        await db_session.commit()

        await _assert_identity_rejected(
            client,
            identity_description="revoked staff session",
        )


@pytest.mark.asyncio
async def test_suspended_staff_identity_is_denied_by_every_control_plane_route():
    from app.main import app

    email = f"suspended-staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(
            client,
            email,
            status="suspended",
            role_key="platform_owner",
        )

        await _assert_identity_rejected(
            client,
            identity_description="suspended staff identity",
        )


@pytest.mark.asyncio
async def test_unassigned_staff_is_denied_by_every_protected_control_plane_route():
    from app.main import app

    email = f"rbac-deny-{uuid.uuid4().hex[:12]}@example.com"

    routes = _canonical_routes() + _compatibility_routes()

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email, role_key=None)

        identity = await client.get("/control/v1/me")
        legacy_identity = await client.get("/control-plane/me")

        assert identity.status_code == 200, identity.text
        assert legacy_identity.status_code == 200, legacy_identity.text

        for route, path in routes:
            if path.endswith("/me"):
                continue

            probe_path = _probe_path(path)
            methods = sorted((route.methods or set()) & _HTTP_METHODS)

            for method in methods:
                request_kwargs = {"json": {}} if method != "GET" else {}

                response = await client.request(
                    method,
                    probe_path,
                    **request_kwargs,
                )

                assert response.status_code == 403, (
                    f"Expected 403 for unassigned staff on "
                    f"{method} {probe_path}; received "
                    f"{response.status_code}: {response.text}"
                )


@pytest.mark.asyncio
async def test_workspace_scoped_permission_cannot_cross_workspace_boundary(
    db_session,
):
    owner_email = f"rbac-owner-{uuid.uuid4().hex[:12]}@example.com"
    staff_email = f"rbac-scoped-{uuid.uuid4().hex[:12]}@example.com"

    from app.main import app

    async with (
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as owner_client,
        AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as scoped_client,
    ):
        owner = await authenticate_staff(
            owner_client,
            owner_email,
            db=db_session,
        )

        scoped_staff = await authenticate_staff(
            scoped_client,
            staff_email,
            role_key=None,
            db=db_session,
        )

        await assign_role(
            db_session,
            target_admin_id=scoped_staff.id,
            role_key="support",
            assigned_by_admin_id=owner.id,
            reason="Workspace-scoped authorization regression test.",
            scope_type="workspace",
            scope_id="ws_route_scope_a",
        )
        await db_session.commit()

        same_workspace = await scoped_client.get(
            "/control/v1/workspaces/ws_route_scope_a"
        )

        other_workspace = await scoped_client.get(
            "/control/v1/workspaces/ws_route_scope_b"
        )

    assert same_workspace.status_code == 404, same_workspace.text
    assert other_workspace.status_code == 403, other_workspace.text


    @pytest.mark.asyncio
    async def test_customer_session_is_denied_by_every_control_plane_route():
        from app.main import app
    
        email = f"customer-boundary-{uuid.uuid4().hex[:12]}@example.com"
    
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            await authenticate_test_user(client, email)
    
            customer_token = client.cookies.get("bagg_session")
            assert customer_token
    
            cookie_names = {cookie.name for cookie in client.cookies.jar}
            assert "bagg_session" in cookie_names
            assert ADMIN_SESSION_COOKIE_NAME not in cookie_names
    
            await _assert_identity_rejected(
                client,
                identity_description="customer-only session cookie",
            )
    
            # The customer token must not become a staff credential when
            # presented through the Authorization header instead.
            client.cookies.clear()
            client.headers["Authorization"] = f"Bearer {customer_token}"
    
            await _assert_identity_rejected(
                client,
                identity_description="customer Bearer token",
            )


    @pytest.mark.asyncio
    async def test_disabled_staff_identity_is_denied_by_every_control_plane_route():
        from app.main import app
    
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
    async def test_staff_session_is_denied_by_customer_api_routes():
        from app.main import app
    
        email = f"staff-customer-boundary-{uuid.uuid4().hex[:12]}@example.com"
    
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            await authenticate_staff(
                client,
                email,
                role_key="platform_owner",
            )
    
            assert client.cookies.get(ADMIN_SESSION_COOKIE_NAME)
            assert client.cookies.get("bagg_session") is None
    
            for method, path in (
                ("GET", "/auth/me"),
                ("GET", "/users/me"),
                ("GET", "/workspaces/current"),
            ):
                response = await client.request(method, path)
    
                assert response.status_code == 401, (
                    f"Expected staff-only session to be rejected by "
                    f"{method} {path}; received "
                    f"{response.status_code}: {response.text}"
                )
