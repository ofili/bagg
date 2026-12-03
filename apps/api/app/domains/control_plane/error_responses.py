from __future__ import annotations

import logging
from typing import Any

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.errors import BaggException

logger = logging.getLogger(__name__)

_CONTROL_PLANE_PREFIXES = ("/control/v1", "/control-plane")

_STATUS_CODES = {
    400: "BAD_REQUEST",
    401: "UNAUTHENTICATED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    410: "GONE",
    422: "VALIDATION_ERROR",
    429: "RATE_LIMITED",
    500: "INTERNAL_ERROR",
    503: "SERVICE_UNAVAILABLE",
}


def is_control_plane_request(request: Request) -> bool:
    path = request.url.path
    return any(
        path == prefix or path.startswith(f"{prefix}/")
        for prefix in _CONTROL_PLANE_PREFIXES
    )


def _request_id(request: Request) -> str | None:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else None


def _error_response(
    request: Request,
    *,
    status_code: int,
    code: str,
    message: str,
    details: Any = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    error: dict[str, Any] = {
        "code": code,
        "message": message,
        "details": details,
    }

    response_headers = dict(headers or {})
    response_headers["Cache-Control"] = "no-store"
    response_headers["Pragma"] = "no-cache"

    request_id = _request_id(request)
    if request_id:
        response_headers["X-Request-ID"] = request_id

    return JSONResponse(
        status_code=status_code,
        content={
            "error": error,
            "request_id": request_id,
        },
        headers=response_headers,
    )


async def control_plane_http_exception_handler(
    request: Request,
    exc: StarletteHTTPException,
) -> JSONResponse:
    if not is_control_plane_request(request):
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": jsonable_encoder(exc.detail)},
            headers=exc.headers,
        )

    message = exc.detail if isinstance(exc.detail, str) else "Request failed."

    code = (
        exc.code
        if isinstance(exc, BaggException)
        else _STATUS_CODES.get(exc.status_code, "HTTP_ERROR")
    )

    details = exc.detail if isinstance(exc.detail, (dict, list)) else None

    return _error_response(
        request,
        status_code=exc.status_code,
        code=code,
        message=message,
        details=details,
        headers=exc.headers,
    )


async def control_plane_validation_exception_handler(
    request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    if not is_control_plane_request(request):
        return JSONResponse(
            status_code=422,
            content={"detail": jsonable_encoder(exc.errors())},
        )

    details = [
        {
            "loc": list(error.get("loc", ())),
            "msg": error.get("msg", "Invalid value."),
            "type": error.get("type", "value_error"),
        }
        for error in exc.errors()
    ]

    return _error_response(
        request,
        status_code=422,
        code="VALIDATION_ERROR",
        message="Request validation failed.",
        details=details,
    )


async def control_plane_unhandled_exception_handler(
    request: Request,
    exc: Exception,
) -> JSONResponse | PlainTextResponse:
    logger.exception(
        "Unhandled API exception",
        exc_info=(type(exc), exc, exc.__traceback__),
    )

    if not is_control_plane_request(request):
        return PlainTextResponse(
            status_code=500,
            content="Internal Server Error",
        )

    return _error_response(
        request,
        status_code=500,
        code="INTERNAL_ERROR",
        message="An unexpected error occurred.",
    )
