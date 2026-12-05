from __future__ import annotations

from collections.abc import Callable

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.control_plane.context import (
    ControlRequestContext,
    get_control_request_context,
)
from app.domains.control_plane.rbac.permissions import (
    is_registered_permission,
)
from app.domains.control_plane.rbac.repository import RBACRepository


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
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions.",
            )

        return context

    return dependency
