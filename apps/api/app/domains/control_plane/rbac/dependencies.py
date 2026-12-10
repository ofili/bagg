
from __future__ import annotations

from collections.abc import Callable

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.audit.service import record_platform_audit_event
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)
from app.domains.control_plane.rbac.permissions import (
    is_registered_permission,
)
from app.domains.control_plane.rbac.repository import RBACRepository

# Explicit allowlist: authorization denials for these operations are
# security-significant and must be retained in the platform audit trail.
_HIGH_RISK_PERMISSIONS = frozenset(
    {
        "customers.suspend",
        "customers.reinstate",
        "workspaces.manage",
        "entitlements.grant",
        "entitlements.revoke",
        "billing.credits.adjust",
        "attachments.quarantine",
        "communications.retry",
        "automation.jobs.retry",
        "security.incidents.assign",
        "security.sessions.revoke",
        "security.accounts.suspend",
        "staff.roles.manage",
        "staff.accounts.manage",
        "platform.settings.manage",
    }
)

def _canonical_route_template(request: Request) -> str:
    """Return the full path template for the matched route.

    FastAPI 0.152 exposes the innermost router's path in ``scope["route"]``,
    so a route included under a prefix would otherwise be recorded without it
    (and with the concrete path parameter values). Align the route's template
    segments with the actual URL segments to recover the canonical template.
    """
    url_segments = request.url.path.split("/")
    route = request.scope.get("route")
    route_path = getattr(route, "path", None)

    if not route_path:
        return request.url.path

    route_segments = route_path.split("/")
    if len(url_segments) < len(route_segments):
        return request.url.path

    offset = len(url_segments) - len(route_segments)
    for index, segment in enumerate(route_segments):
        if segment.startswith("{") and segment.endswith("}"):
            url_segments[offset + index] = segment

    return "/".join(url_segments)


async def _audit_denied_high_risk_operation(
    db: AsyncSession,
    *,
    request: Request,
    context: ControlRequestContext,
    permission_key: str,
    scope_type: str,
    scope_id: str | None,
) -> None:
    """Persist a high-risk authorization denial before returning 403.

    This commits the audit event independently of the rejected operation.
    The permission dependency executes before the endpoint handler, so no
    protected business mutation has been performed at this point.
    """
    route_template = _canonical_route_template(request)

    await record_platform_audit_event(
        db,
        actor_type="admin",
        actor_id=context.staff.id,
        action="control_plane.authorization.denied",
        target_type="permission",
        target_id=permission_key,
        outcome="denied",
        reason="Staff member lacks the required permission.",
        metadata={
            "http_method": request.method,
            "route": route_template,
            "scope_type": scope_type,
            "scope_id": scope_id,
        },
        correlation_id=context.correlation_id,
    )

    # get_db rolls back when the subsequent HTTPException propagates.
    # Commit here so the denial evidence survives that rollback.
    await db.commit()

def require_permission(
    permission_key: str,
    *,
    scope_type: str = "platform",
    scope_id_param: str | None = None,
) -> Callable:
    """Build a FastAPI dependency enforcing a registered permission.

    For workspace-scoped authorization, provide scope_type="workspace"
    and the name of the workspace ID path parameter.

    A missing or invalid scope fails closed.
    """
    if not is_registered_permission(permission_key):
        raise RuntimeError(
            f"Cannot enforce unregistered permission: {permission_key}",
        )

    if scope_type not in {"platform", "workspace"}:
        raise ValueError("Unsupported RBAC scope type")

    if scope_type == "workspace" and not scope_id_param:
        raise ValueError(
            "scope_id_param is required for workspace-scoped permissions",
        )

    async def dependency(
        request: Request,
        db: AsyncSession = Depends(get_db),
        context: ControlRequestContext = Depends(
            get_control_request_context,
        ),
    ) -> ControlRequestContext:
        scope_id = None

        if scope_type == "workspace":
            candidate = request.path_params.get(scope_id_param)

            if not isinstance(candidate, str) or not candidate.strip():
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Insufficient permissions.",
                )

            scope_id = candidate.strip()

        allowed = await RBACRepository(db).has_permission(
            admin_user_id=context.staff.id,
            permission_key=permission_key,
            scope_type=scope_type,
            scope_id=scope_id,
        )

        if not allowed:
            if permission_key in _HIGH_RISK_PERMISSIONS:
                await _audit_denied_high_risk_operation(
                    db,
                    request=request,
                    context=context,
                    permission_key=permission_key,
                    scope_type=scope_type,
                    scope_id=scope_id,
                )

            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions.",
            )

        return context

    return dependency