
"""Plan-to-entitlement mappings and capability registry.

This module defines application feature access, not subscription state.
Commercial subscription records remain owned by the billing domain.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Final

FREE_PLAN: Final[str] = "free"
PAID_PLANS: Final[frozenset[str]] = frozenset({"creator_pro", "professional"})
PLAN_CATALOG_VERSION: Final[str] = "2026-12-12"


@dataclass(frozen=True, slots=True)
class EntitlementDefinition:
    key: str
    label: str
    description: str
    value_type: str  # "boolean" | "limit"
    unit: str | None = None
    enforcement: str = "block"  # "block" | "quota"


ENTITLEMENT_DEFINITIONS: Final[dict[str, EntitlementDefinition]] = {
    "documents.invoice.create": EntitlementDefinition(
        key="documents.invoice.create",
        label="Create invoices",
        description="Allows creating and editing draft invoices.",
        value_type="boolean",
    ),
    "documents.quote.create": EntitlementDefinition(
        key="documents.quote.create",
        label="Create quotes",
        description="Allows creating and sending commercial quotes.",
        value_type="boolean",
    ),
    "documents.send.monthly_limit": EntitlementDefinition(
        key="documents.send.monthly_limit",
        label="Monthly document sends",
        description=(
            "Maximum issued invoices and quotes sent per calendar month "
            "(null = unlimited)."
        ),
        value_type="limit",
        unit="documents/month",
        enforcement="quota",
    ),
    "invoices.recurring.enabled": EntitlementDefinition(
        key="invoices.recurring.enabled",
        label="Recurring invoices",
        description="Allows configuring automated recurring invoice schedules.",
        value_type="boolean",
    ),
    "payments.profiles.enabled": EntitlementDefinition(
        key="payments.profiles.enabled",
        label="Payment profiles",
        description="Allows attaching verified payout instructions to documents.",
        value_type="boolean",
    ),
    "team.enabled": EntitlementDefinition(
        key="team.enabled",
        label="Workspace team",
        description="Allows inviting additional users into a shared workspace.",
        value_type="boolean",
    ),
    "team.members.limit": EntitlementDefinition(
        key="team.members.limit",
        label="Additional team member seats",
        description=(
            "Maximum active additional workspace members. "
            "The workspace owner is not counted."
        ),
        value_type="limit",
        unit="members",
        enforcement="quota",
    ),
}


PLAN_ENTITLEMENTS: Final[dict[str, dict[str, bool | int | None]]] = {
    "free": {
        "documents.invoice.create": True,
        "documents.quote.create": True,
        "documents.send.monthly_limit": 3,
        "invoices.recurring.enabled": False,
        "payments.profiles.enabled": True,
        "team.enabled": False,
        "team.members.limit": 0,
    },
    "creator_pro": {
        "documents.invoice.create": True,
        "documents.quote.create": True,
        "documents.send.monthly_limit": None,
        "invoices.recurring.enabled": True,
        "payments.profiles.enabled": True,
        "team.enabled": False,
        "team.members.limit": 0,
    },
    "professional": {
        "documents.invoice.create": True,
        "documents.quote.create": True,
        "documents.send.monthly_limit": None,
        "invoices.recurring.enabled": True,
        "payments.profiles.enabled": True,
        "team.enabled": True,
        "team.members.limit": 3,
    },
}


PLAN_METADATA: Final[dict[str, dict[str, str]]] = {
    "free": {
        "name": "Free",
        "description": (
            "Core invoicing, quotes, and payment profiles with a monthly send cap."
        ),
    },
    "creator_pro": {
        "name": "Creator Pro",
        "description": "Unlimited document sends and recurring invoice automation.",
    },
    "professional": {
        "name": "Professional",
        "description": (
            "Full commercial suite with unlimited sends, recurring schedules, "
            "and three additional team member seats."
        ),
    },
}


ENTITLEMENT_KEYS: Final[frozenset[str]] = frozenset(
    key for entitlements in PLAN_ENTITLEMENTS.values() for key in entitlements
)


def get_entitlement_catalog() -> dict:
    """Return the versioned capability registry and plan catalogue."""
    return {
        "version": PLAN_CATALOG_VERSION,
        "capabilities": [
            asdict(definition) for definition in ENTITLEMENT_DEFINITIONS.values()
        ],
        "plans": [
            {
                "key": plan_key,
                "name": PLAN_METADATA[plan_key]["name"],
                "description": PLAN_METADATA[plan_key]["description"],
                "is_paid": plan_key in PAID_PLANS,
                "entitlements": dict(entitlements),
            }
            for plan_key, entitlements in PLAN_ENTITLEMENTS.items()
        ],
    }
