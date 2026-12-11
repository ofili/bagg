
"""Reusable, module-level Control Plane permission dependencies.

Keep permission factory calls out of endpoint parameter defaults.
Each dependency is constructed once when this module is imported.
"""

from app.domains.admin_auth.step_up import require_step_up
from app.domains.control_plane.rbac.dependencies import require_permission

# Platform-scoped permissions
control_plane_operations_read = require_permission(
    "control_plane.operations.read",
)
control_plane_analytics_read = require_permission(
    "control_plane.analytics.read",
)
workspaces_read = require_permission("workspaces.read")
audit_platform_read = require_permission("audit.platform.read")
communications_retry = require_permission("communications.retry")
automation_jobs_retry = require_permission("automation.jobs.retry")
platform_settings_manage = require_permission("platform.settings.manage")

customers_read = require_permission("customers.read")
customers_suspend = require_permission("customers.suspend")
customers_reinstate = require_permission("customers.reinstate")

entitlements_catalog_read = require_permission("entitlements.read")

billing_subscriptions_read = require_permission(
    "billing.subscriptions.read",
)

security_incidents_assign = require_permission(
    "security.incidents.assign",
)
security_sessions_revoke = require_permission(
    "security.sessions.revoke",
)
security_accounts_suspend = require_permission(
    "security.accounts.suspend",
)

attachments_quarantine = require_permission(
    "attachments.quarantine",
)

staff_roles_manage = require_permission("staff.roles.manage")
staff_accounts_manage = require_permission("staff.accounts.manage")


# Workspace-scoped permissions
workspace_read = require_permission(
    "workspaces.read",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
workspaces_manage = require_permission(
    "workspaces.manage",
    scope_type="workspace",
    scope_id_param="workspace_id",
)

workspace_billing_adjust = require_permission(
    "billing.credits.adjust",
    scope_type="workspace",
    scope_id_param="workspace_id",
)

workspace_billing_adjust_step_up = require_step_up(
    "billing.credits.adjust",
)

entitlements_read = require_permission(
    "entitlements.read",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
entitlements_grant = require_permission(
    "entitlements.grant",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
entitlements_revoke = require_permission(
    "entitlements.revoke",
    scope_type="workspace",
    scope_id_param="workspace_id",
)

workspace_billing_read = require_permission(
    "billing.subscriptions.read",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
workspace_billing_adjust = require_permission(
    "billing.credits.adjust",
    scope_type="workspace",
    scope_id_param="workspace_id",
)
