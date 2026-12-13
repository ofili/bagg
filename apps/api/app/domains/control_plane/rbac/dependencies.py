from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class PermissionDefinition:
    key: str
    resource: str
    action: str
    description: str


_PERMISSION_DEFINITIONS = (
    PermissionDefinition(
        "control_plane.analytics.read",
        "control_plane.analytics",
        "read",
        "View platform analytics and commercial metrics.",
    ),
    PermissionDefinition(
        "control_plane.operations.read",
        "control_plane.operations",
        "read",
        "View background operations and worker health.",
    ),
    PermissionDefinition(
        "customers.read", "customers", "read", "View customer account information."
    ),
    PermissionDefinition(
        "customers.suspend", "customers", "suspend", "Suspend customer accounts."
    ),
    PermissionDefinition(
        "customers.reinstate", "customers", "reinstate", "Reinstate customer accounts."
    ),
    PermissionDefinition(
        "workspaces.read", "workspaces", "read", "View workspace information."
    ),
    PermissionDefinition(
        "workspaces.manage",
        "workspaces",
        "manage",
        "Manage workspace-level platform operations.",
    ),
    PermissionDefinition(
        "entitlements.read",
        "entitlements",
        "read",
        "View workspace entitlement overrides.",
    ),
    PermissionDefinition(
        "entitlements.grant",
        "entitlements",
        "grant",
        "Grant workspace entitlement overrides.",
    ),
    PermissionDefinition(
        "entitlements.revoke",
        "entitlements",
        "revoke",
        "Revoke workspace entitlement overrides.",
    ),
    PermissionDefinition(
        "billing.subscriptions.read",
        "billing.subscriptions",
        "read",
        "View subscription and billing information.",
    ),
    PermissionDefinition(
        "billing.credits.adjust",
        "billing.credits",
        "adjust",
        "Adjust customer billing credits.",
    ),
    PermissionDefinition(
        "attachments.quarantine",
        "attachments",
        "quarantine",
        "Quarantine customer attachments.",
    ),
    PermissionDefinition(
        "communications.retry",
        "communications",
        "retry",
        "Retry failed communications.",
    ),
    PermissionDefinition(
        "automation.jobs.retry",
        "automation.jobs",
        "retry",
        "Retry failed automation jobs.",
    ),
    PermissionDefinition(
        "security.incidents.read",
        "security.incidents",
        "read",
        "View security incidents and security operations overview.",
    ),
    PermissionDefinition(
        "security.incidents.assign",
        "security.incidents",
        "assign",
        "Create, assign, and triage security incidents.",
    ),
    PermissionDefinition(
        "security.sessions.revoke",
        "security.sessions",
        "revoke",
        "Revoke security sessions.",
    ),
    PermissionDefinition(
        "security.accounts.suspend",
        "security.accounts",
        "suspend",
        "Suspend compromised staff or platform accounts.",
    ),
    PermissionDefinition(
        "staff.roles.manage",
        "staff.roles",
        "manage",
        "Manage staff roles and assignments.",
    ),
    PermissionDefinition(
        "staff.accounts.manage",
        "staff.accounts",
        "manage",
        "Invite staff, reset credentials, and suspend or disable staff access.",
    ),
    PermissionDefinition(
        "platform.settings.manage",
        "platform.settings",
        "manage",
        "Manage platform-wide settings.",
    ),
    PermissionDefinition(
        "audit.platform.read",
        "audit.platform",
        "read",
        "View platform-level audit events.",
    ),
)

PERMISSIONS: dict[str, PermissionDefinition] = {
    permission.key: permission for permission in _PERMISSION_DEFINITIONS
}


def get_permission(permission_key: str) -> PermissionDefinition | None:
    return PERMISSIONS.get(permission_key)


def is_registered_permission(permission_key: str) -> bool:
    return permission_key in PERMISSIONS


def validate_permission_keys(permission_keys: set[str]) -> None:
    if unknown := sorted(permission_keys.difference(PERMISSIONS)):
        raise ValueError(f"Unregistered permission keys: {', '.join(unknown)}")
