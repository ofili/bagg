from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from datetime import UTC, datetime

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.core.config import settings


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    if len(password) < 14 or len(password) > 256:
        raise ValueError("Password must be between 14 and 256 characters.")
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, dklen=64, maxmem=64 * 1024 * 1024)
    return f"scrypt$32768$8$1${base64.urlsafe_b64encode(salt).decode()}${base64.urlsafe_b64encode(derived).decode()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, n, r, p, salt_b64, digest_b64 = encoded.split("$", 5)
        if algorithm != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(salt_b64.encode())
        expected = base64.urlsafe_b64decode(digest_b64.encode())
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=int(n), r=int(r), p=int(p), dklen=len(expected), maxmem=64 * 1024 * 1024)
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def _mfa_key() -> bytes:
    if configured := settings.ADMIN_MFA_ENCRYPTION_KEY:
        return base64.urlsafe_b64decode(configured.encode("ascii"))
    if settings.is_production:
        raise RuntimeError("ADMIN_MFA_ENCRYPTION_KEY is required in production")
    return hashlib.sha256(
        f"{settings.SECRET_KEY}:admin-mfa-dev-only".encode()
    ).digest()


def encrypt_mfa_secret(secret: bytes) -> str:
    nonce = secrets.token_bytes(12)
    encrypted = AESGCM(_mfa_key()).encrypt(nonce, secret, b"bagg-admin-mfa-v1")
    return base64.urlsafe_b64encode(nonce + encrypted).decode("ascii")


def decrypt_mfa_secret(envelope: str) -> bytes:
    raw = base64.urlsafe_b64decode(envelope.encode("ascii"))
    return AESGCM(_mfa_key()).decrypt(raw[:12], raw[12:], b"bagg-admin-mfa-v1")


def new_totp_secret() -> bytes:
    return secrets.token_bytes(20)


def totp_counter(at_timestamp: int | None = None) -> int:
    return int((at_timestamp if at_timestamp is not None else time.time()) // 30)


def totp_code(secret: bytes, counter: int) -> str:
    digest = hmac.new(secret, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    binary = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return f"{binary % 1_000_000:06d}"


def verify_totp(secret: bytes, code: str, last_counter: int, now: datetime | None = None) -> int | None:
    if len(code) != 6 or not code.isdigit():
        return None
    timestamp = int((now or datetime.now(UTC)).timestamp())
    current = totp_counter(timestamp)
    return next(
        (
            counter
            for counter in (current - 1, current, current + 1)
            if counter > last_counter
            and hmac.compare_digest(totp_code(secret, counter), code)
        ),
        None,
    )


def provisioning_uri(secret: bytes, email: str) -> str:
    encoded = base64.b32encode(secret).decode("ascii").rstrip("=")
    label = f"Bagg Control Plane:{email}"
    from urllib.parse import quote
    return f"otpauth://totp/{quote(label)}?secret={encoded}&issuer=Bagg%20Control%20Plane&algorithm=SHA1&digits=6&period=30"
