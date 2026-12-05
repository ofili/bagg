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
        "customers.read",
        "customers",
        "read",
        "View customer account information.",
    ),
    PermissionDefinition(
        "workspaces.read",
        "workspaces",
        "read",
        "View workspace information.",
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
        "security.incidents.assign",
        "security.incidents",
        "assign",
        "Assign security incidents.",
    ),
    PermissionDefinition(
        "security.sessions.revoke",
        "security.sessions",
        "revoke",
        "Revoke security sessions.",
    ),
    PermissionDefinition(
        "staff.roles.manage",
        "staff.roles",
        "manage",
        "Create roles and manage staff role assignments.",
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
    unknown = sorted(permission_keys.difference(PERMISSIONS))

    if unknown:
        raise ValueError(
            f"Unregistered permission keys: {', '.join(unknown)}",
        )
