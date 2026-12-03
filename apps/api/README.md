
# Bagg API

FastAPI service and background workers for Bagg.

## Getting Started

Install dependencies:

```bash
uv sync --extra dev
```

Start the API:

```bash
uv run uvicorn app.main:app --reload --port 8000
```

## Tests

The API suite runs against a dedicated `bagg_test` database and refuses to run
against `bagg_dev`. Create it once in the local Postgres container:

```bash
docker exec bagg-postgres psql -U bagg -d bagg_dev -c "CREATE DATABASE bagg_test;"
```

Apply migrations to it, then run the suite:

```bash
ENVIRONMENT=test \
DATABASE_URL=postgresql+asyncpg://bagg:baggpassword@localhost:5433/bagg_test \
SYNC_DATABASE_URL=postgresql+psycopg2://bagg:baggpassword@localhost:5433/bagg_test \
uv run alembic upgrade head

uv run pytest
```

`tests/conftest.py` defaults the environment and database URLs to `bagg_test`,
so `uv run pytest` is safe even though `.env` points at the development database.

## Background workers

Bagg uses separate processes for email delivery and PDF generation.

Start the email worker:

```bash
uv run python -m app.jobs.worker
```

Start the document-generation worker:

```bash
uv run python -m app.jobs.document_worker
```

Both workers use the same database and durable job records. They can run independently of the API process.

The document worker:
- Claims pending jobs using PostgreSQL row locking.
- Processes each claimed batch concurrently.
- Uses claim tokens to prevent stale workers from updating reclaimed jobs.
- Retries transient failures and marks exhausted jobs as failed.
- Handles SIGINT and SIGTERM by stopping new claims and finishing the current batch.
- Relies on job leases to recover work after an ungraceful process termination.
