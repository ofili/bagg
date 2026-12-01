"""Compatibility exports for the independent Control Plane staff identity."""

from app.domains.admin_auth.dependencies import (
    ADMIN_SESSION_COOKIE_NAME,
    get_admin_session_token,
    get_current_admin,
)

# Retain the previous import name without retaining its former customer-session
# and email-allowlist behaviour.
require_control_plane_admin = get_current_admin

__all__ = [
    "ADMIN_SESSION_COOKIE_NAME",
    "get_admin_session_token",
    "get_current_admin",
    "require_control_plane_admin",
]
