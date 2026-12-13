from app.domains.control_plane.rbac.permissions import PERMISSIONS

ROLE_CATALOGUE: dict[str, dict] = {
    "platform_owner": {
        "name": "Platform Owner",
        "description": "Explicit full platform governance and operational authority.",
        "permissions": tuple(PERMISSIONS),
    },
    "platform_admin": {
        "name": "Platform Administrator",
        "description": "Platform administration, excluding owner-only platform settings.",
        "permissions": (
            "control_plane.analytics.read",
            "control_plane.operations.read",
            "customers.read",
            "customers.suspend",
            "customers.reinstate",
            "workspaces.read",
            "workspaces.manage",
            "entitlements.read",
            "entitlements.grant",
            "entitlements.revoke",
            "billing.subscriptions.read",
            "billing.credits.adjust",
            "attachments.quarantine",
            "communications.retry",
            "automation.jobs.retry",
            "security.incidents.read",
            "security.incidents.assign",
            "security.sessions.revoke",
            "security.accounts.suspend",
            "audit.platform.read",
            "staff.roles.manage",
            "staff.accounts.manage",
        ),
    },
    "operations": {
        "name": "Engineering Operations",
        "description": "Operational visibility and controlled execution of platform jobs.",
        "permissions": (
            "control_plane.operations.read",
            "workspaces.read",
            "workspaces.manage",
            "attachments.quarantine",
            "communications.retry",
            "automation.jobs.retry",
        ),
    },
    "support": {
        "name": "Customer Operations",
        "description": "Customer and workspace support with read-only entitlement access.",
        "permissions": (
            "customers.read",
            "customers.suspend",
            "customers.reinstate",
            "workspaces.read",
            "entitlements.read",
        ),
    },
    "finance": {
        "name": "Finance Operations",
        "description": "Billing, subscription and entitlement governance.",
        "permissions": (
            "control_plane.analytics.read",
            "entitlements.read",
            "entitlements.grant",
            "entitlements.revoke",
            "billing.subscriptions.read",
            "billing.credits.adjust",
        ),
    },
    "security": {
        "name": "Security Operations",
        "description": "Security incident visibility, account, session and platform audit access.",
        "permissions": (
            "security.incidents.read",
            "security.incidents.assign",
            "security.sessions.revoke",
            "security.accounts.suspend",
            "audit.platform.read",
        ),
    },
    "analyst": {
        "name": "Read-only Analyst",
        "description": "Read-only access to platform analytics.",
        "permissions": ("control_plane.analytics.read",),
    },
}


def validate_role_catalogue() -> None:
    for role_key, definition in ROLE_CATALOGUE.items():
        if unknown := set(definition["permissions"]) - set(PERMISSIONS):
            raise ValueError(
                f"Role {role_key!r} contains unregistered permissions: "
                f"{sorted(unknown)}"
            )


validate_role_catalogue()
