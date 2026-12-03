import re
import uuid
from dataclasses import dataclass

from fastapi import Depends, Request

from app.domains.admin_auth.dependencies import get_current_admin
from app.domains.admin_auth.models import AdminUser

_CORRELATION_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")


@dataclass(frozen=True, slots=True)
class ControlRequestContext:
    """Authenticated staff identity and request-scoped correlation identity."""

    staff: AdminUser
    correlation_id: str


def get_control_request_context(
    request: Request,
    staff: AdminUser = Depends(get_current_admin),
) -> ControlRequestContext:
    """Build the Control Plane request context from existing Staff IAM."""

    request_id = getattr(request.state, "request_id", None)

    if not isinstance(request_id, str) or not _CORRELATION_ID_PATTERN.fullmatch(
        request_id
    ):
        request_id = f"req_{uuid.uuid4().hex[:16]}"
        request.state.request_id = request_id

    return ControlRequestContext(
        staff=staff,
        correlation_id=request_id,
    )
