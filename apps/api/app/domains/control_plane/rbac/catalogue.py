from app.domains.control_plane.rbac.permissions import PERMISSIONS

ROLE_CATALOGUE: dict[str, dict] = {
    "platform_owner": {
        "name": "Platform Owner",
        "description": "Full platform governance and operational authority.",
        "permissions": tuple(PERMISSIONS),
    },
    "platform_admin": {
        "name": "Platform Administrator",
        "description": "Platform operations and staff governance, excluding owner-only authority.",
        "permissions": (
            "control_plane.analytics.read",
            "control_plane.operations.read",
            "customers.read",
            "workspaces.read",
            "entitlements.read",
            "entitlements.grant",
            "entitlements.revoke",
            "billing.subscriptions.read",
            "billing.credits.adjust",
            "attachments.quarantine",
            "communications.retry",
            "automation.jobs.retry",
            "security.incidents.assign",
            "security.sessions.revoke",
            "audit.platform.read",
            "staff.roles.manage",
        ),
    },
    "operations": {
        "name": "Operations",
        "description": "Operational visibility and controlled job execution.",
        "permissions": (
            "control_plane.operations.read",
            "workspaces.read",
            "attachments.quarantine",
            "communications.retry",
            "automation.jobs.retry",
        ),
    },
    "support": {
        "name": "Customer Support",
        "description": "Customer and workspace support with read-only entitlement access.",
        "permissions": (
            "customers.read",
            "workspaces.read",
            "entitlements.read",
        ),
    },
    "finance": {
        "name": "Finance",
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
        "name": "Security",
        "description": "Security incident, session and platform audit access.",
        "permissions": (
            "security.incidents.assign",
            "security.sessions.revoke",
            "audit.platform.read",
        ),
    },
    "analyst": {
        "name": "Analyst",
        "description": "Read-only platform analytics.",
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
