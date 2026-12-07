import pytest
from pydantic import ValidationError

from app.domains.payments.profile_rules import (
    is_payment_profile_usable,
    normalise_payment_link,
)
from app.domains.payments.schemas import (
    PaymentProfileCreate,
    PaymentProfileResponse,
    PaymentProfileUpdate,
)


def test_a_blank_link_is_stored_as_none():
    assert normalise_payment_link("   ") is None


def test_a_valid_https_link_is_trimmed_and_kept():
    assert (
        normalise_payment_link("  https://pay.example.com/ada  ")
        == "https://pay.example.com/ada"
    )


@pytest.mark.parametrize(
    "link",
    [
        "http://pay.example.com/ada",
        "ftp://pay.example.com/ada",
        "javascript:alert(1)",
        "https://",
        "https://user:secret@pay.example.com/ada",
    ],
)
def test_writes_reject_anything_that_is_not_plain_https(link):
    with pytest.raises(ValueError):
        normalise_payment_link(link)


def test_create_refuses_an_http_link():
    with pytest.raises(ValidationError):
        PaymentProfileCreate(
            currency="NGN",
            payment_link="http://pay.example.com/ada",
        )


def test_update_refuses_an_http_link():
    with pytest.raises(ValidationError):
        PaymentProfileUpdate(payment_link="http://pay.example.com/ada")


def test_existing_http_profiles_can_still_be_read():
    # Grandfathering: the rule applies to writes only. A profile saved
    # before it existed must not turn every read into a 500, and its
    # methods stay usable so already-issued invoices keep their snapshot.
    response = PaymentProfileResponse(
        id="p-1",
        workspace_id="w-1",
        created_at="2026-01-01T00:00:00Z",
        currency="NGN",
        payment_link="http://legacy.example.com/ada",
    )

    assert response.payment_link == "http://legacy.example.com/ada"
    assert response.is_usable is True
    assert response.methods == ["payment_link"]
    assert is_payment_profile_usable(response) is True
