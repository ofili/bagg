from datetime import datetime
from uuid import uuid4

from sqlalchemy import (
    JSON,
    DateTime,
    Index,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def generate_heartbeat_id() -> str:
    return f"hb_{uuid4().hex}"


class BackgroundWorkerHeartbeat(Base):
    __tablename__ = "background_worker_heartbeats"

    __table_args__ = (
        UniqueConstraint(
            "worker_name",
            "worker_id",
            name="uq_background_worker_heartbeat_identity",
        ),
        Index(
            "ix_background_worker_heartbeats_name_last_seen",
            "worker_name",
            "last_heartbeat_at",
        ),
        Index(
            "ix_background_worker_heartbeats_last_seen",
            "last_heartbeat_at",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(40),
        primary_key=True,
        default=generate_heartbeat_id,
    )

    worker_name: Mapped[str] = mapped_column(String(40), nullable=False)
    worker_id: Mapped[str] = mapped_column(String(160), nullable=False)

    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default="starting",
    )

    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    last_heartbeat_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    stopped_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    last_success_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    last_error_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    last_error_code: Mapped[str | None] = mapped_column(
        String(100),
        nullable=True,
    )

    metadata_json: Mapped[dict] = mapped_column(
        "metadata",
        JSON,
        nullable=False,
        default=dict,
        server_default="{}",
    )
