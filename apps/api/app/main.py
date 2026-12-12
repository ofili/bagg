from fastapi import Depends, FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException

import app.models
from app.core.config import settings
from app.core.database import get_db
from app.core.middleware import (
    RequestTracingMiddleware,
    SecurityHeadersMiddleware,
)
from app.core.money import CURRENCY_SPECS
from app.domains.activation.router import (
    activation_router,
    analytics_router,
)
from app.domains.admin_auth.router import router as admin_auth_router
from app.domains.admin_auth.staff_router import router as staff_accounts_router
from app.domains.auth.router import router as auth_router
from app.domains.billing.router import router as billing_router
from app.domains.clients.router import router as clients_router
from app.domains.compliance.router import router as compliance_router
from app.domains.control_plane.error_responses import (
    control_plane_http_exception_handler,
    control_plane_unhandled_exception_handler,
    control_plane_validation_exception_handler,
)
from app.domains.control_plane.rbac.router import router as rbac_router
from app.domains.control_plane.router import router as control_plane_router
from app.domains.documents.router import router as documents_router
from app.domains.engagements.router import router as engagements_router
from app.domains.entitlements.router import router as entitlements_router
from app.domains.expenses.router import router as expenses_router
from app.domains.invoices.router import router as invoices_router
from app.domains.notifications.router import router as notifications_router
from app.domains.onboarding.router import router as onboarding_router
from app.domains.payments.router import router as payments_router
from app.domains.quotes.router import router as quotes_router
from app.domains.receipts.router import router as receipts_router
from app.domains.recurring_invoices.router import (
    router as recurring_invoices_router,
)
from app.domains.reminders.router import router as reminders_router
from app.domains.security.email_change_router import (
    router as email_change_router,
)
from app.domains.security.router import router as security_router
from app.domains.sharing.router import router as sharing_router
from app.domains.team.router import router as team_router
from app.domains.users.router import router as users_router
from app.domains.webhooks.invoice_payments import (
    router as invoice_payment_webhooks_router,
)
from app.domains.webhooks.router import router as webhooks_router
from app.domains.workspaces.router import router as workspaces_router

app = FastAPI(
    title="Bagg API",
    description=(
        "Invoicing and get-paid workspace API " "for African freelancers and creators"
    ),
    version="0.1.0",
    openapi_url="/openapi.json",
    docs_url="/docs",
    redoc_url="/redoc",
)

app.add_exception_handler(
    StarletteHTTPException,
    control_plane_http_exception_handler,
)
app.add_exception_handler(
    RequestValidationError,
    control_plane_validation_exception_handler,
)
app.add_exception_handler(
    Exception,
    control_plane_unhandled_exception_handler,
)


# Security and observability middleware.

app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestTracingMiddleware)


# Cross-origin resource sharing.

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Total-Count",
        "X-Request-ID",
        "Idempotent-Replayed",
        "Content-Disposition",
    ],
)


# Register domain routers.

app.include_router(auth_router)
app.include_router(admin_auth_router)
app.include_router(workspaces_router)
app.include_router(onboarding_router)

app.include_router(entitlements_router)
app.include_router(clients_router)
app.include_router(invoices_router)
app.include_router(quotes_router)
app.include_router(engagements_router)
app.include_router(expenses_router)
app.include_router(documents_router)
app.include_router(payments_router)
app.include_router(sharing_router)
app.include_router(reminders_router)

app.include_router(billing_router)
app.include_router(webhooks_router)
app.include_router(invoice_payment_webhooks_router)

app.include_router(compliance_router)
app.include_router(receipts_router)
app.include_router(notifications_router)

app.include_router(security_router)
app.include_router(email_change_router)
app.include_router(users_router)

app.include_router(recurring_invoices_router)

app.include_router(team_router)

app.include_router(activation_router)
app.include_router(analytics_router)

# Canonical API boundary: independent staff session, no customer auth fallback.
app.include_router(control_plane_router, prefix="/control/v1")
app.include_router(rbac_router, prefix="/control/v1")
app.include_router(staff_accounts_router)

# Temporary compatibility alias for the current analytics UI. It is protected
# by the exact same staff-session dependency and omitted from OpenAPI. Remove
# after the frontend moves to /api/control/v1 and the dedicated route group.
app.include_router(
    control_plane_router,
    prefix="/control-plane",
    include_in_schema=False,
)

app.include_router(rbac_router, prefix="/control-plane", include_in_schema=False)


@app.get("/health", tags=["System"])
async def health_check():
    """Backward-compatible liveness endpoint."""

    return {
        "status": "healthy",
        "environment": settings.ENVIRONMENT,
        "version": "0.1.0",
    }


@app.get("/health/live", tags=["System"])
async def health_live():
    """Indicate that the API process is running."""

    return {
        "status": "alive",
    }


@app.get("/health/ready", tags=["System"])
async def health_ready(
    db: AsyncSession = Depends(get_db),
):
    """Check whether the API can reach its primary database."""

    from fastapi import HTTPException, status

    try:
        await db.execute(text("SELECT 1"))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable.",
        ) from exc

    return {
        "status": "ready",
        "database": "available",
    }


@app.get("/currencies", tags=["Currencies"])
async def get_supported_currencies():
    """Lists supported African and international currencies."""

    return {
        "currencies": [
            {
                "code": code,
                **data,
            }
            for code, data in CURRENCY_SPECS.items()
        ]
    }
