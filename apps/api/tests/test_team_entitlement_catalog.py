
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app.domains.entitlements.catalog import (
    ENTITLEMENT_DEFINITIONS,
    PLAN_ENTITLEMENTS,
    get_entitlement_catalog,
)
from app.domains.entitlements.resolver import resolve_entitlements


NOW = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)


def active_subscription(plan: str):
    return SimpleNamespace(
        plan_code=plan,
        tier=plan,
        status="active",
        current_period_end=NOW + timedelta(days=30),
        grace_period_end=None,
    )


def test_team_entitlements_are_defined_and_typed():
    assert ENTITLEMENT_DEFINITIONS["team.enabled"].value_type == "boolean"
    assert ENTITLEMENT_DEFINITIONS["team.members.limit"].value_type == "limit"


def test_professional_includes_three_additional_team_seats():
    entitlements = PLAN_ENTITLEMENTS["professional"]

    assert entitlements["team.enabled"] is True
    assert entitlements["team.members.limit"] == 3


def test_creator_pro_does_not_include_team_seats():
    entitlements = PLAN_ENTITLEMENTS["creator_pro"]

    assert entitlements["team.enabled"] is False
    assert entitlements["team.members.limit"] == 0


def test_free_plan_does_not_include_team_seats():
    entitlements = PLAN_ENTITLEMENTS["free"]

    assert entitlements["team.enabled"] is False
    assert entitlements["team.members.limit"] == 0


def test_professional_subscription_resolves_team_entitlements():
    result = resolve_entitlements(
        workspace_tier="free",
        subscription=active_subscription("professional"),
        now=NOW,
    )

    assert result.plan == "professional"
    assert result.entitlements["team.enabled"] is True
    assert result.entitlements["team.members.limit"] == 3


def test_creator_pro_subscription_resolves_without_team_access():
    result = resolve_entitlements(
        workspace_tier="free",
        subscription=active_subscription("creator_pro"),
        now=NOW,
    )

    assert result.plan == "creator_pro"
    assert result.entitlements["team.enabled"] is False
    assert result.entitlements["team.members.limit"] == 0


def test_team_entitlement_overrides_are_typed():
    result = resolve_entitlements(
        workspace_tier="free",
        subscription=None,
        now=NOW,
        overrides={
            "team.enabled": True,
            "team.members.limit": 2,
        },
    )

    assert result.entitlements["team.enabled"] is True
    assert result.entitlements["team.members.limit"] == 2


def test_invalid_team_limit_override_is_rejected():
    try:
        resolve_entitlements(
            workspace_tier="professional",
            subscription=None,
            now=NOW,
            overrides={"team.members.limit": -1},
        )
    except ValueError as exc:
        assert "non-negative integer" in str(exc)
    else:
        raise AssertionError("A negative team seat limit must be rejected.")


def test_entitlement_catalog_exposes_professional_team_seats():
    catalog = get_entitlement_catalog()

    professional = next(
        plan for plan in catalog["plans"] if plan["key"] == "professional"
    )

    assert professional["entitlements"]["team.enabled"] is True
    assert professional["entitlements"]["team.members.limit"] == 3
