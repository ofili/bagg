"""Shared pytest setup and database isolation for the API test suite."""

import os
from pathlib import Path

# This suite truncates every application table between cases, so it must never
# fall back to the development database configured in `.env`.
_DEFAULT_TEST_DATABASE_URL = (
    "postgresql+asyncpg://bagg:baggpassword@localhost:5433/bagg_test"
)

os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("DATABASE_URL", _DEFAULT_TEST_DATABASE_URL)
os.environ.setdefault(
    "SYNC_DATABASE_URL",
    _DEFAULT_TEST_DATABASE_URL.replace("+asyncpg", "+psycopg2"),
)

import pytest
import redis as redis_lib
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import make_url

import app.models  # noqa: F401 — register every SQLAlchemy model
from app.core import rate_limit as rate_limit_module
from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from tests.helpers import install_login_code_capture, reset_captured_login_codes


def _assert_test_database() -> None:
    """Refuse to run migrations or tests against non-test databases."""
    environment = settings.ENVIRONMENT.strip().lower()

    if environment != "test":
        raise RuntimeError(
            "Tests require ENVIRONMENT=test. "
            "Set it explicitly before running pytest."
        )

    async_database = make_url(settings.DATABASE_URL).database
    sync_database = make_url(settings.SYNC_DATABASE_URL).database

    if async_database != "bagg_test":
        raise RuntimeError(
            "Tests require the dedicated 'bagg_test' database. "
            f"Refusing to use DATABASE_URL database {async_database!r}."
        )

    if sync_database != "bagg_test":
        raise RuntimeError(
            "Tests require the dedicated 'bagg_test' database. "
            f"Refusing to use SYNC_DATABASE_URL database {sync_database!r}."
        )


def _migrate_test_database() -> None:
    """Bring the isolated test database to the current Alembic head."""
    _assert_test_database()

    api_root = Path(__file__).resolve().parents[1]
    alembic_config = Config(str(api_root / "alembic.ini"))

    # Keep migration discovery independent of the caller's working directory.
    alembic_config.set_main_option(
        "script_location",
        str(api_root / "migrations"),
    )

    command.upgrade(alembic_config, "head")


def pytest_sessionstart(session: pytest.Session) -> None:
    """Apply migrations once before test collection and execution."""
    _migrate_test_database()


def _clear_rate_limits() -> None:
    rate_limit_module._local_windows.clear()

    try:
        client = redis_lib.Redis.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=1,
            socket_timeout=1,
        )

        try:
            keys = list(
                client.scan_iter(
                    match="bagg:ratelimit:*",
                    count=500,
                )
            )

            if keys:
                client.delete(*keys)
        finally:
            client.close()

    except redis_lib.RedisError:
        # Redis is optional locally; the in-memory fallback was cleared above.
        return


async def _clear_test_database() -> None:
    """Remove records from the dedicated test database between test cases."""
    async with engine.begin() as connection:
        tables_result = await connection.execute(text("""
                SELECT format('%I.%I', schemaname, tablename)
                FROM pg_tables
                WHERE schemaname = 'public'
                  AND tablename <> 'alembic_version'
                ORDER BY tablename
                """))

        tables = tables_result.scalars().all()

        if not tables:
            return

        triggered_result = await connection.execute(text("""
                SELECT DISTINCT
                    format('%I.%I', event_object_schema, event_object_table)
                FROM information_schema.triggers
                WHERE event_object_schema = 'public'
                  AND event_object_table <> 'alembic_version'
                """))

        triggered_tables = triggered_result.scalars().all()

        for table in triggered_tables:
            await connection.execute(text(f"ALTER TABLE {table} DISABLE TRIGGER USER"))

        await connection.execute(
            text("TRUNCATE TABLE " + ", ".join(tables) + " RESTART IDENTITY CASCADE")
        )

        for table in triggered_tables:
            await connection.execute(text(f"ALTER TABLE {table} ENABLE TRIGGER USER"))


@pytest.fixture(autouse=True)
async def isolate_test_state(monkeypatch):
    """Reset database and shared infrastructure state around each test."""
    _assert_test_database()

    reset_captured_login_codes()
    install_login_code_capture(monkeypatch)

    _clear_rate_limits()
    await _clear_test_database()

    yield

    _clear_rate_limits()


@pytest.fixture
async def db_session():
    """Yield a database session; uncommitted test data rolls back on close."""
    async with AsyncSessionLocal() as session:
        yield session
