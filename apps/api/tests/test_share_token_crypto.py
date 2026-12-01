import base64

import pytest

from app.core.config import settings
from app.core.security import generate_share_token, hash_token
from app.core.share_secrets import (
    decrypt_share_token,
    encrypt_share_token,
)


@pytest.fixture
def share_encryption_key(monkeypatch):
    key = base64.urlsafe_b64encode(b"x" * 32).decode("ascii")
    monkeypatch.setattr(
        settings,
        "SHARE_TOKEN_ENCRYPTION_KEY",
        key,
    )
    return key


def test_generated_share_token_has_expected_entropy_and_shape():
    raw_token, token_hash = generate_share_token()

    assert len(raw_token) == 43
    assert all(character.isalnum() or character in "-_" for character in raw_token)
    assert token_hash == hash_token(raw_token)
    assert raw_token != token_hash


def test_share_token_encryption_round_trip(share_encryption_key):
    token = "a" * 43

    encrypted = encrypt_share_token(
        "invoice",
        "inv_test_001",
        token,
    )

    decrypted = decrypt_share_token(
        "invoice",
        "inv_test_001",
        encrypted,
        "v1",
    )

    assert decrypted == token
    assert encrypted != token


def test_share_token_encryption_uses_unique_nonces(
    share_encryption_key,
):
    token = "b" * 43

    encrypted_a = encrypt_share_token(
        "invoice",
        "inv_test_002",
        token,
    )
    encrypted_b = encrypt_share_token(
        "invoice",
        "inv_test_002",
        token,
    )

    assert encrypted_a != encrypted_b

    assert (
        decrypt_share_token(
            "invoice",
            "inv_test_002",
            encrypted_a,
            "v1",
        )
        == token
    )

    assert (
        decrypt_share_token(
            "invoice",
            "inv_test_002",
            encrypted_b,
            "v1",
        )
        == token
    )


@pytest.mark.parametrize(
    ("document_type", "document_id"),
    [
        ("quote", "inv_test_003"),
        ("invoice", "inv_another_document"),
        ("receipt", "inv_test_003"),
    ],
)
def test_share_token_cannot_be_decrypted_for_another_document(
    share_encryption_key,
    document_type,
    document_id,
):
    encrypted = encrypt_share_token(
        "invoice",
        "inv_test_003",
        "c" * 43,
    )

    with pytest.raises(ValueError):
        decrypt_share_token(
            document_type,
            document_id,
            encrypted,
            "v1",
        )


def test_tampered_share_token_ciphertext_is_rejected(
    share_encryption_key,
):
    encrypted = encrypt_share_token(
        "invoice",
        "inv_test_004",
        "d" * 43,
    )

    tampered = encrypted[:-2] + ("A" if encrypted[-2] != "A" else "B") + encrypted[-1]

    with pytest.raises(ValueError):
        decrypt_share_token(
            "invoice",
            "inv_test_004",
            tampered,
            "v1",
        )


def test_unsupported_share_token_key_version_is_rejected(
    share_encryption_key,
):
    encrypted = encrypt_share_token(
        "invoice",
        "inv_test_005",
        "e" * 43,
    )

    with pytest.raises(ValueError, match="Unsupported share-secret key version"):
        decrypt_share_token(
            "invoice",
            "inv_test_005",
            encrypted,
            "v2",
        )


def test_production_fails_closed_without_share_encryption_key(
    monkeypatch,
):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "SHARE_TOKEN_ENCRYPTION_KEY", None)

    with pytest.raises(
        RuntimeError,
        match="Share-token encryption key is not configured",
    ):
        encrypt_share_token(
            "invoice",
            "inv_test_006",
            "f" * 43,
        )
