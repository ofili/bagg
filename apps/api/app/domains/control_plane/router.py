
"""Control Plane API composition root.

Route paths remain relative to the prefixes applied in main.py:
- /control/v1
- /control-plane (temporary compatibility alias)
"""

from fastapi import APIRouter

from app.domains.control_plane.routes import (
    analytics,
    attachments,
    audit,
    billing,
    customers,
    entitlements,
    identity,
    operations,
    security,
    settings,
    workspaces,
)

router = APIRouter(tags=["Control Plane"])

router.include_router(identity.router)
router.include_router(analytics.router)
router.include_router(workspaces.router)
router.include_router(entitlements.router)
router.include_router(audit.router)
router.include_router(operations.router)
router.include_router(settings.router)
router.include_router(customers.router)
router.include_router(billing.router)
router.include_router(security.router)
router.include_router(attachments.router)
