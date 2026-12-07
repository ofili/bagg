import re
import uuid

import pytest
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

from app.domains.admin_auth.staff_router import router as staff_accounts_router
from app.domains.control_plane.rbac.permissions import PERMISSIONS
from app.domains.control_plane.rbac.router import router as rbac_router
from app.domains.control_plane.rbac.service import assign_role
from app.domains.control_plane.router import router as control_plane_router
from tests.helpers import authenticate_staff

_CANONICAL_PREFIX = "/control/v1"
_COMPATIBILITY_PREFIX = "/control-plane"
_HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}


def _router_entries(router, prefix: str) -> list[tuple[APIRoute, str]]:
    """Return route definitions with their effective mounted paths."""
    entries = []

    for route in router.routes:
        if isinstance(route, APIRoute):
            entries.append((route, f"{prefix}{route.path}"))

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


def test_every_control_plane_route_declares_registered_permission():
    routes = _canonical_routes()

    assert (
        len(routes) == 50
    ), f"Expected 50 canonical Control Plane routes, discovered {len(routes)}."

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

        for permission_key in permission_keys:
            if permission_key not in PERMISSIONS:
                unknown_permissions.append(f"{path}: {permission_key}")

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
        len(canonical) == 41
    ), f"Expected 41 canonical compatibility routes, found {len(canonical)}."
    assert (
        canonical == compatibility
    ), "Compatibility route inventory differs from canonical route inventory."


@pytest.mark.asyncio
async def test_unassigned_staff_is_denied_by_every_protected_control_plane_route():
    email = f"rbac-deny-{uuid.uuid4().hex[:12]}@example.com"

    routes = _canonical_routes() + _compatibility_routes()

    async with AsyncClient(
        transport=ASGITransport(app=__import__("app.main", fromlist=["app"]).app),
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
