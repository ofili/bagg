from __future__ import annotations

import uuid

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.core.database import Base


def _id(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex}"


class AdminCredential(Base):
    __tablename__ = "admin_credentials"

    admin_user_id = Column(
        String(40), ForeignKey("admin_users.id", ondelete="CASCADE"), primary_key=True
    )
    password_hash = Column(String(255), nullable=False)
    password_changed_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    failed_attempts = Column(Integer, nullable=False, default=0, server_default="0")
    locked_until = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class AdminAuthChallenge(Base):
    __tablename__ = "admin_auth_challenges"

    id = Column(String(40), primary_key=True, default=lambda: _id("ach_"))
    admin_user_id = Column(String(40), ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True)
    challenge_type = Column(String(32), nullable=False)
    token_hash = Column(String(64), nullable=False)
    attempts = Column(Integer, nullable=False, default=0, server_default="0")
    max_attempts = Column(Integer, nullable=False, default=5, server_default="5")
    expires_at = Column(DateTime(timezone=True), nullable=False)
    consumed_at = Column(DateTime(timezone=True), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_admin_auth_challenges_token_hash"),
        Index("ix_admin_auth_challenge_type_expiry", "challenge_type", "expires_at"),
    )


class AdminMfaCredential(Base):
    __tablename__ = "admin_mfa_credentials"

    admin_user_id = Column(String(40), ForeignKey("admin_users.id", ondelete="CASCADE"), primary_key=True)
    encrypted_secret = Column(String(512), nullable=False)
    verified_at = Column(DateTime(timezone=True), nullable=True)
    last_counter = Column(BigInteger, nullable=False, default=-1, server_default="-1")
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())


class AdminSession(Base):
    __tablename__ = "admin_sessions"

    id = Column(String(64), primary_key=True)  # SHA-256 hash of opaque bearer token
    admin_user_id = Column(String(40), ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    ip_address = Column(String(64), nullable=True)
    user_agent = Column(String(500), nullable=True)
    mfa_verified_at = Column(DateTime(timezone=True), nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (Index("ix_admin_sessions_user_expiry", "admin_user_id", "expires_at"),)



class AdminRecoveryCode(Base):
    __tablename__ = "admin_recovery_codes"

    id = Column(String(40), primary_key=True, default=lambda: _id("arc_"))
    admin_user_id = Column(String(40), ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True)
    code_hash = Column(String(64), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("code_hash", name="uq_admin_recovery_codes_code_hash"),
        Index("ix_admin_recovery_user_used", "admin_user_id", "used_at"),
    )
