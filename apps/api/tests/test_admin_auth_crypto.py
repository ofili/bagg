from datetime import UTC, datetime

from app.domains.admin_auth.crypto import (
    decrypt_mfa_secret,
    encrypt_mfa_secret,
    hash_password,
    new_totp_secret,
    token_hash,
    totp_code,
    verify_password,
    verify_totp,
)


def test_password_hash_is_salted_and_verifiable():
    password = "A-strong-platform-password-123!"
    first = hash_password(password)
    second = hash_password(password)

    assert first != second
    assert verify_password(password, first)
    assert not verify_password("incorrect-password", first)


def test_totp_rejects_replay_of_same_counter():
    secret = new_totp_secret()
    now = datetime.now(UTC)
    counter = int(now.timestamp() // 30)
    code = totp_code(secret, counter)

    assert verify_totp(secret, code, counter - 1, now) == counter
    assert verify_totp(secret, code, counter, now) is None


def test_mfa_secret_encryption_round_trip():
    secret = new_totp_secret()
    encrypted = encrypt_mfa_secret(secret)

    assert encrypted != secret.hex()
    assert decrypt_mfa_secret(encrypted) == secret


def test_session_token_hash_is_one_way_digest():
    token = "opaque-session-token"
    assert token_hash(token) != token
    assert token_hash(token) == token_hash(token)
