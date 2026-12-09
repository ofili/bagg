"""Runtime policy settings for staff authentication.

The compiled defaults remain the source of truth for a fresh installation.
Control Plane operators may override the operational thresholds through the
`platform.settings.manage` permission; overrides are persisted and audited.

Audit state deliberately uses non-sensitive aliases. The platform audit
service rejects JSON keys containing authentication-sensitive words such as
"password" or "session", so raw setting keys cannot be written there.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    select,
    text,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import func

from app.core.database import Base
from app.domains.audit.service import record_platform_audit_event

_SETTINGS_LOCK_KEY = 0x4241474753455454


def generate_setting_id() -> str:
    return f"aset_{uuid.uuid4().hex}"


async def _lock_settings(db: AsyncSession) -> None:
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:lock_key)"),
        {"lock_key": _SETTINGS_LOCK_KEY},
    )


DEFAULT_SECURITY_SETTINGS: dict[str, int] = {
    "session_hours": 8,
    "max_password_failures": 5,
    "password_lock_minutes": 15,
    "password_reset_minutes": 30,
}


@dataclass(frozen=True, slots=True)
class SecuritySettingDefinition:
    key: str
    default: int
    minimum: int
    maximum: int
    audit_key: str
    description: str


SECURITY_SETTING_DEFINITIONS: dict[str, SecuritySettingDefinition] = {
    "session_hours": SecuritySettingDefinition(
        key="session_hours",
        default=DEFAULT_SECURITY_SETTINGS["session_hours"],
        minimum=1,
        maximum=168,
        audit_key="login_ttl_hours",
        description="Lifetime of a Control Plane staff session.",
    ),
    "max_password_failures": SecuritySettingDefinition(
        key="max_password_failures",
        default=DEFAULT_SECURITY_SETTINGS["max_password_failures"],
        minimum=3,
        maximum=20,
        audit_key="failed_attempt_limit",
        description="Failed password attempts before a staff credential locks.",
    ),
    "password_lock_minutes": SecuritySettingDefinition(
        key="password_lock_minutes",
        default=DEFAULT_SECURITY_SETTINGS["password_lock_minutes"],
        minimum=1,
        maximum=1440,
        audit_key="lockout_minutes",
        description="Duration of a locked staff credential.",
    ),
    "password_reset_minutes": SecuritySettingDefinition(
        key="password_reset_minutes",
        default=DEFAULT_SECURITY_SETTINGS["password_reset_minutes"],
        minimum=5,
        maximum=1440,
        audit_key="reset_link_minutes",
        description="Lifetime of a staff password reset link.",
    ),
}

MUTABLE_SECURITY_SETTING_KEYS = tuple(SECURITY_SETTING_DEFINITIONS)


class SecuritySettingsError(Exception):
    def __init__(self, message: str, status_code: int = 422):
        self.message = message
        self.status_code = status_code
        super().__init__(message)


class AdminSecuritySetting(Base):
    """A persisted override of one staff authentication policy value."""

    __tablename__ = "admin_security_settings"

    id = Column(
        String(40),
        primary_key=True,
        default=generate_setting_id,
    )

    key = Column(
        String(80),
        nullable=False,
    )

    value = Column(
        Integer,
        nullable=False,
    )

    updated_by_admin_id = Column(
        String(40),
        ForeignKey(
            "admin_users.id",
            ondelete="SET NULL",
        ),
        nullable=True,
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    __table_args__ = (
        UniqueConstraint(
            "key",
            name="uq_admin_security_settings_key",
        ),
        CheckConstraint(
            "key = lower(trim(key))",
            name="ck_admin_security_settings_key_normalized",
        ),
    )


def _normalized_value(
    definition: SecuritySettingDefinition,
    value: object,
) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < definition.minimum or value > definition.maximum:
        return None
    return value


async def get_effective_security_settings(
    db: AsyncSession,
) -> dict[str, int]:
    """Return persisted overrides merged over the compiled defaults."""

    effective = {
        key: definition.default
        for key, definition in SECURITY_SETTING_DEFINITIONS.items()
    }

    result = await db.execute(select(AdminSecuritySetting))
    for row in result.scalars().all():
        definition = SECURITY_SETTING_DEFINITIONS.get(row.key)
        if definition is None:
            continue
        value = _normalized_value(definition, row.value)
        if value is not None:
            effective[row.key] = value

    return effective


def _validate_changes(changes: dict[str, int]) -> dict[str, int]:
    if not changes:
        raise SecuritySettingsError("At least one setting must be provided.")

    unknown = sorted(set(changes) - set(SECURITY_SETTING_DEFINITIONS))
    if unknown:
        raise SecuritySettingsError(f"Unknown security setting: {', '.join(unknown)}.")

    validated: dict[str, int] = {}
    for key, value in changes.items():
        definition = SECURITY_SETTING_DEFINITIONS[key]
        normalized = _normalized_value(definition, value)
        if normalized is None:
            raise SecuritySettingsError(
                f"{key} must be an integer between "
                f"{definition.minimum} and {definition.maximum}."
            )
        validated[key] = normalized

    return validated


async def update_security_settings(
    db: AsyncSession,
    *,
    changes: dict[str, int],
    reason: str,
    actor_id: str,
    correlation_id: str | None = None,
) -> dict[str, int]:
    """Persist validated overrides in the caller's transaction.

    The caller owns the commit or rollback. Every successful update records
    one platform audit event containing only non-sensitive aliases.
    """

    validated = _validate_changes(changes)

    await _lock_settings(db)

    clean_reason = (reason or "").strip()
    if len(clean_reason) < 5:
        raise SecuritySettingsError("A meaningful reason is required.")
    if len(clean_reason) > 500:
        raise SecuritySettingsError("Reason cannot exceed 500 characters.")

    now = datetime.now(UTC)

    existing_result = await db.execute(
        select(AdminSecuritySetting)
        .where(AdminSecuritySetting.key.in_(validated))
        .with_for_update()
    )
    existing = {row.key: row for row in existing_result.scalars().all()}

    before = await get_effective_security_settings(db)
    after = {**before, **validated}

    for key, value in validated.items():
        row = existing.get(key)
        if row is None:
            db.add(
                AdminSecuritySetting(
                    key=key,
                    value=value,
                    updated_by_admin_id=actor_id,
                    updated_at=now,
                )
            )
            continue

        row.value = value
        row.updated_by_admin_id = actor_id
        row.updated_at = now

    await db.flush()

    def audit_state(values: dict[str, int], keys: tuple[str, ...]) -> dict:
        return {
            SECURITY_SETTING_DEFINITIONS[key].audit_key: values[key] for key in keys
        }

    changed_keys = tuple(sorted(validated))

    await record_platform_audit_event(
        db,
        actor_type="admin",
        actor_id=actor_id,
        action="admin.security.settings_updated",
        target_type="admin_security_settings",
        target_id="platform",
        reason=clean_reason,
        before_state=audit_state(before, changed_keys),
        after_state=audit_state(after, changed_keys),
        metadata={
            "changed_settings": [
                SECURITY_SETTING_DEFINITIONS[key].audit_key for key in changed_keys
            ],
        },
        correlation_id=correlation_id,
    )

    return after
