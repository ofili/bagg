from starlette.requests import Request

from app.domains.admin_auth.dependencies import (
    ADMIN_SESSION_COOKIE_NAME,
    get_admin_session_token,
    get_current_admin,
)
from app.main import app


def _has_dependency(dependant, target) -> bool:
    if dependant.call is target:
        return True
    return any(_has_dependency(child, target) for child in dependant.dependencies)


def _iter_routes():
    for route in app.routes:
        if hasattr(route, "effective_route_contexts"):
            yield from route.effective_route_contexts()
        elif hasattr(route, "path"):
            yield route


def test_canonical_control_plane_routes_require_staff_authentication():
    expected = {
        "/control/v1/me",
        "/control/v1/analytics/overview",
        "/control/v1/analytics/funnel",
        "/control/v1/analytics/cohorts",
        "/control/v1/analytics/segments",
        "/control/v1/analytics/billing",
        "/control/v1/analytics/events",
        "/control/v1/operations/background",
    }
    routes = {
        route.path: route
        for route in _iter_routes()
        if getattr(route, "path", None) in expected
    }
    assert expected.issubset(routes)
    for route in routes.values():
        assert _has_dependency(route.dependant, get_current_admin)


def test_legacy_prefix_is_not_a_customer_authentication_bypass():
    routes = [
        route for route in _iter_routes()
        if getattr(route, "path", "").startswith("/control-plane/")
    ]
    assert routes
    for route in routes:
        assert _has_dependency(route.dependant, get_current_admin)


def test_customer_cookie_is_not_resolved_as_staff_session():
    request = Request({
        "type": "http", "method": "GET", "path": "/control/v1/me",
        "headers": [(b"cookie", b"bagg_session=customer-session-token")],
        "query_string": b"", "server": ("testserver", 80),
        "client": ("testclient", 1234), "scheme": "http",
    })
    assert get_admin_session_token(request) is None
    assert ADMIN_SESSION_COOKIE_NAME == "bagg_admin_session"


def test_staff_cookie_is_the_cookie_used_for_staff_authentication():
    request = Request({
        "type": "http", "method": "GET", "path": "/control/v1/me",
        "headers": [(
            b"cookie",
            b"bagg_session=customer-session-token; bagg_admin_session=staff-session-token",
        )],
        "query_string": b"", "server": ("testserver", 80),
        "client": ("testclient", 1234), "scheme": "http",
    })
    assert get_admin_session_token(request) == "staff-session-token"
