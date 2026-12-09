"""
"Create next invoice now" for recurring invoice schedules.

The endpoint pulls a schedule's next occurrence forward as a draft. These are
the first tests that drive the shared generation path against a database, so
they also pin the worker's behaviour around it.
"""

import asyncio
import uuid
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, func, select, text, update

from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.domains.invoices.models import Invoice
from app.domains.recurring_invoices import service
from app.domains.recurring_invoices.models import RecurringInvoiceSchedule
from app.main import app
from tests.helpers import login_code_for, set_workspace_tier

TODAY = date(2026, 12, 8)


@pytest.fixture
def clock(monkeypatch):
    """Pin the business date the service sees; tests move it with clock['today']."""
    state = {"today": TODAY}
    monkeypatch.setattr(service, "business_today", lambda _tz: state["today"])
    return state


@asynccontextmanager
async def signed_in(label: str = "owner"):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        email = f"{label}-{uuid.uuid4().hex[:6]}@recurring.design"
        await client.post("/auth/magic-link", json={"email": email})
        verify = await client.post(
            "/auth/verify",
            json={
                "email": email,
                "code": login_code_for(email),
                "full_name": "Recurring Tester",
                "intent": "signup",
            },
        )
        assert verify.status_code == 200, verify.text
        client.cookies.set("bagg_session", verify.cookies["bagg_session"])

        workspace = await client.get("/workspaces/current")
        await set_workspace_tier(workspace.json()["id"])

        yield client


async def new_client(client: AsyncClient) -> str:
    res = await client.post(
        "/clients",
        json={
            "name": "Adaeze Okafor",
            "email": "adaeze@client.co",
            "preferred_currency": "NGN",
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["id"]


async def new_schedule(client: AsyncClient, client_id: str, **overrides) -> dict:
    payload = {
        "client_id": client_id,
        "name": "Monthly design retainer",
        "currency": "NGN",
        "frequency": "monthly",
        "interval": 1,
        "start_date": "2027-01-01",
        "issue_mode": "draft",
        "items": [
            {
                "description": "Design retainer",
                "quantity": 1,
                "unit_price_minor": 15_000_000,
            }
        ],
        **overrides,
    }
    res = await client.post("/recurring-invoices", json=payload)
    assert res.status_code == 201, res.text
    return res.json()


def create_next(client: AsyncClient, schedule_id: str, expected: str, **body):
    return client.post(
        f"/recurring-invoices/{schedule_id}/create-next-invoice",
        json={"expected_next_run_date": expected, **body},
    )


async def invoice_count(schedule_id: str) -> int:
    async with AsyncSessionLocal() as session:
        return (
            await session.execute(
                select(func.count(Invoice.id)).where(
                    Invoice.recurring_schedule_id == schedule_id
                )
            )
        ).scalar_one()


async def set_schedule_row(schedule_id: str, **values) -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(
            update(RecurringInvoiceSchedule)
            .where(RecurringInvoiceSchedule.id == schedule_id)
            .values(**values)
        )
        await session.commit()


async def invoice_status(invoice_id: str) -> str:
    async with AsyncSessionLocal() as session:
        return (await session.get(Invoice, invoice_id)).status


@pytest.mark.asyncio
async def test_creates_a_draft_for_the_next_period_and_moves_the_schedule_on(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))

        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 201, res.text
        body = res.json()
        assert body["created"] is True
        assert body["will_auto_issue_on"] is None
        assert body["occurrence"]["invoice_status"] == "draft"
        assert body["occurrence"]["invoice_number"] is None
        assert body["occurrence"]["period_start"] == "2027-01-01"
        assert body["occurrence"]["period_end"] == "2027-01-31"
        assert body["occurrence"]["due_date"] == "2027-01-15"
        assert body["occurrence"]["total_minor"] == 15_000_000
        assert body["schedule"]["next_run_date"] == "2027-02-01"
        assert body["schedule"]["generated_count"] == 1
        assert body["schedule"]["status"] == "active"

        listed = await client.get(f"/recurring-invoices/{schedule['id']}/invoices")
        assert [i["period_key"] for i in listed.json()["items"]] == ["2027-01"]


@pytest.mark.asyncio
async def test_a_double_tap_cannot_create_a_second_period(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))

        first = await create_next(client, schedule["id"], "2027-01-01")
        second = await create_next(client, schedule["id"], "2027-01-01")

        assert first.status_code == 201
        assert second.status_code == 409
        detail = second.json()["detail"]
        assert detail["code"] == "schedule_changed"
        assert detail["schedule"]["next_run_date"] == "2027-02-01"
        assert await invoice_count(schedule["id"]) == 1


@pytest.mark.asyncio
async def test_a_paused_schedule_must_be_resumed_first(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")

        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 409
        assert res.json()["detail"]["code"] == "schedule_not_active"
        assert "Resume" in res.json()["detail"]["message"]
        assert await invoice_count(schedule["id"]) == 0


@pytest.mark.asyncio
async def test_the_last_run_of_a_fixed_length_schedule_completes_it(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), end_rule="after_count", end_after_count=1
        )

        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 201, res.text
        assert res.json()["schedule"]["status"] == "completed"
        again = await create_next(client, schedule["id"], "2027-02-01")
        assert again.status_code == 409
        assert again.json()["detail"]["code"] == "schedule_not_active"


@pytest.mark.asyncio
async def test_a_schedule_with_no_runs_left_is_completed_instead_of_billed(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), end_rule="after_count", end_after_count=1
        )
        await set_schedule_row(schedule["id"], generated_count=1)

        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 409
        assert res.json()["detail"]["code"] == "schedule_ended"
        assert await invoice_count(schedule["id"]) == 0
        assert (await client.get(f"/recurring-invoices/{schedule['id']}")).json()[
            "status"
        ] == "completed"


@pytest.mark.asyncio
async def test_the_overdue_rule_blocks_until_the_person_overrides_it_and_never_pauses(
    clock,
):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), pause_if_previous_overdue_days=7
        )
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()
        finalised = await client.post(
            f"/invoices/{first['occurrence']['invoice_id']}/finalize"
        )
        assert finalised.status_code == 200, finalised.text

        # The January invoice was due 15 Jan; by 1 Feb it is 17 days overdue.
        clock["today"] = date(2027, 2, 1)
        blocked = await create_next(client, schedule["id"], "2027-02-01")

        assert blocked.status_code == 409
        detail = blocked.json()["detail"]
        assert detail["code"] == "previous_invoice_overdue"
        assert detail["days_overdue"] == 17
        assert detail["threshold_days"] == 7
        assert detail["invoice_number"] == finalised.json()["invoice_number"]
        assert await invoice_count(schedule["id"]) == 1
        assert (await client.get(f"/recurring-invoices/{schedule['id']}")).json()[
            "status"
        ] == "active"

        allowed = await create_next(
            client, schedule["id"], "2027-02-01", override_overdue_guard=True
        )

        assert allowed.status_code == 201, allowed.text
        assert allowed.json()["schedule"]["status"] == "active"
        assert allowed.json()["occurrence"]["period_start"] == "2027-02-01"


@pytest.mark.asyncio
async def test_an_invoice_that_already_exists_for_the_period_is_returned_not_duplicated(
    clock,
):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()

        # Simulate a schedule that was left behind an invoice it already created.
        await set_schedule_row(
            schedule["id"], next_run_date=date(2027, 1, 1), generated_count=0
        )
        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 200, res.text
        assert res.json()["created"] is False
        assert (
            res.json()["occurrence"]["invoice_id"] == first["occurrence"]["invoice_id"]
        )
        assert res.json()["schedule"]["next_run_date"] == "2027-02-01"
        assert await invoice_count(schedule["id"]) == 1


@pytest.mark.asyncio
async def test_another_workspaces_schedule_is_not_found(clock):
    async with signed_in("owner") as owner, signed_in("stranger") as stranger:
        schedule = await new_schedule(owner, await new_client(owner))

        res = await create_next(stranger, schedule["id"], "2027-01-01")

        assert res.status_code == 404
        assert await invoice_count(schedule["id"]) == 0


@pytest.mark.asyncio
async def test_it_needs_a_signed_in_user_and_the_expected_date(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))

        missing_date = await client.post(
            f"/recurring-invoices/{schedule['id']}/create-next-invoice", json={}
        )
        assert missing_date.status_code == 422

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as anonymous:
        res = await create_next(anonymous, schedule["id"], "2027-01-01")
        assert res.status_code == 401


@pytest.mark.asyncio
async def test_an_auto_issue_draft_is_issued_on_its_invoice_date_by_the_worker(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), issue_mode="auto_issue"
        )

        res = await create_next(client, schedule["id"], "2027-01-01")

        assert res.status_code == 201, res.text
        assert res.json()["will_auto_issue_on"] == "2027-01-01"
        invoice_id = res.json()["occurrence"]["invoice_id"]
        assert await invoice_status(invoice_id) == "draft"

        # On the invoice date the worker's same-day scan issues it. The schedule has
        # already moved on to February, so no new invoice is generated.
        clock["today"] = date(2027, 1, 1)
        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["generated"] == 0
        assert stats["auto_issued"] == 1
        assert await invoice_status(invoice_id) != "draft"
        assert await invoice_count(schedule["id"]) == 1


@pytest.mark.asyncio
async def test_an_auto_issue_draft_whose_date_has_passed_stays_a_draft(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client,
            await new_client(client),
            issue_mode="auto_issue",
            start_date="2026-12-08",
        )
        clock["today"] = date(2026, 12, 10)

        res = await create_next(client, schedule["id"], "2026-12-08")

        assert res.status_code == 201, res.text
        assert res.json()["will_auto_issue_on"] is None
        assert res.json()["occurrence"]["period_start"] == "2026-12-08"

        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["auto_issued"] == 0
        assert await invoice_status(res.json()["occurrence"]["invoice_id"]) == "draft"


@pytest.mark.asyncio
async def test_the_worker_does_not_bill_the_same_period_again(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        await create_next(client, schedule["id"], "2027-01-01")

        clock["today"] = date(2027, 1, 1)
        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["generated"] == 0
        assert await invoice_count(schedule["id"]) == 1

        # Three days before the February date the worker prepares February, as usual.
        clock["today"] = date(2027, 1, 29)
        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["generated"] == 1
        assert await invoice_count(schedule["id"]) == 2


async def schedule_state(client: AsyncClient, schedule_id: str) -> dict:
    res = await client.get(f"/recurring-invoices/{schedule_id}")
    assert res.status_code == 200, res.text
    return res.json()


@pytest.mark.asyncio
async def test_pausing_records_who_paused_and_resuming_clears_it(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        assert schedule["pause_reason"] is None

        paused = (
            await client.post(f"/recurring-invoices/{schedule['id']}/pause")
        ).json()
        assert paused["status"] == "paused"
        assert paused["pause_reason"] == "user"

        resumed = await client.post(
            f"/recurring-invoices/{schedule['id']}/resume",
            json={"missed_period_policy": "skip_missed"},
        )
        assert resumed.status_code == 200, resumed.text
        assert resumed.json()["status"] == "active"
        assert resumed.json()["pause_reason"] is None


@pytest.mark.asyncio
async def test_ending_a_paused_schedule_clears_the_pause_reason(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")

        ended = (
            await client.post(f"/recurring-invoices/{schedule['id']}/cancel")
        ).json()

        assert ended["status"] == "cancelled"
        assert ended["pause_reason"] is None


@pytest.mark.asyncio
async def test_bagg_pausing_for_an_overdue_invoice_is_recorded(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), pause_if_previous_overdue_days=7
        )
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()
        await client.post(f"/invoices/{first['occurrence']['invoice_id']}/finalize")

        # Due 15 Jan, so 17 days overdue by 1 Feb, past the 7 day rule.
        clock["today"] = date(2027, 2, 1)
        async with AsyncSessionLocal() as session:
            await service.process_due_recurring_invoices(session, limit=50)

        state = await schedule_state(client, schedule["id"])
        assert state["status"] == "paused"
        assert state["pause_reason"] == "previous_invoice_overdue"
        assert state["paused_at"] is not None
        assert state["pause_started_on"] is None


@pytest.mark.asyncio
async def test_bagg_pausing_for_a_missing_client_is_recorded(clock, monkeypatch):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))

        async def no_client(self, *_args, **_kwargs):
            return None

        monkeypatch.setattr(service.RecurringInvoiceRepository, "get_client", no_client)

        # The default three day lead means the first draft is due on 29 Dec.
        clock["today"] = date(2026, 12, 29)
        async with AsyncSessionLocal() as session:
            await service.process_due_recurring_invoices(session, limit=50)

        state = await schedule_state(client, schedule["id"])
        assert state["status"] == "paused"
        assert state["pause_reason"] == "client_missing"
        assert await invoice_count(schedule["id"]) == 0


@pytest.mark.asyncio
async def test_the_migration_classifies_schedules_that_were_already_paused(clock):
    api_root = Path(__file__).resolve().parents[1]
    config = Config(str(api_root / "alembic.ini"))
    config.set_main_option("script_location", str(api_root / "migrations"))

    async with signed_in() as client:
        client_id = await new_client(client)
        by_user = await new_schedule(client, client_id, name="paused by the user")
        overdue_rule = await new_schedule(
            client,
            client_id,
            name="paused by the rule",
            pause_if_previous_overdue_days=7,
        )
        unknown = await new_schedule(client, client_id, name="paused, cause unknown")
        active = await new_schedule(client, client_id, name="still active")

        sync_engine = create_engine(settings.SYNC_DATABASE_URL)
        try:
            await asyncio.to_thread(command.downgrade, config, "6d9e1f2a3b4c")
            with sync_engine.begin() as connection:
                connection.execute(
                    text(
                        "UPDATE recurring_invoice_schedules SET status = 'paused', "
                        "pause_started_on = :day WHERE id = :id"
                    ),
                    {"day": date(2026, 12, 2), "id": by_user["id"]},
                )
                connection.execute(
                    text(
                        "UPDATE recurring_invoice_schedules SET status = 'paused' "
                        "WHERE id IN (:a, :b)"
                    ),
                    {"a": overdue_rule["id"], "b": unknown["id"]},
                )
        finally:
            await asyncio.to_thread(command.upgrade, config, "head")
            sync_engine.dispose()

        assert (await schedule_state(client, by_user["id"]))["pause_reason"] == "user"
        assert (await schedule_state(client, overdue_rule["id"]))[
            "pause_reason"
        ] == "previous_invoice_overdue"
        assert (await schedule_state(client, unknown["id"]))["pause_reason"] is None
        assert (await schedule_state(client, active["id"]))["pause_reason"] is None


def resume_preview(client: AsyncClient, schedule_id: str):
    return client.get(f"/recurring-invoices/{schedule_id}/resume-preview")


@pytest.mark.asyncio
async def test_resume_preview_skips_passed_dates_and_changes_nothing(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), start_date="2026-12-08"
        )
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")
        clock["today"] = date(2027, 3, 15)

        res = await resume_preview(client, schedule["id"])

        assert res.status_code == 200, res.text
        body = res.json()
        # 8 Dec, 8 Jan, 8 Feb and 8 Mar have passed; the next is 8 Apr.
        assert body["next_run_date"] == "2027-04-08"
        assert body["skipped_count"] == 4
        assert body["skipped_dates"] == ["2026-12-08", "2027-01-08", "2027-02-08"]
        assert body["ends_on_resume"] is False
        assert body["will_pause_again"] is False
        assert body["previous_invoice"] is None
        assert body["client_missing"] is False

        state = await schedule_state(client, schedule["id"])
        assert state["status"] == "paused"
        assert state["next_run_date"] == "2026-12-08"


@pytest.mark.asyncio
async def test_resume_preview_says_when_resuming_would_end_the_schedule(clock):
    async with signed_in() as client:
        schedule = await new_schedule(
            client,
            await new_client(client),
            start_date="2026-12-08",
            end_rule="on_date",
            end_date="2027-01-01",
        )
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")
        clock["today"] = date(2027, 2, 1)

        body = (await resume_preview(client, schedule["id"])).json()

        assert body["ends_on_resume"] is True
        assert body["will_pause_again"] is False


@pytest.mark.asyncio
async def test_resume_preview_matches_what_the_worker_does_for_an_overdue_invoice(
    clock,
):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), pause_if_previous_overdue_days=7
        )
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()
        invoice_id = first["occurrence"]["invoice_id"]
        finalised = await client.post(f"/invoices/{invoice_id}/finalize")
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")

        # Due 15 Jan, so 17 days overdue on 1 Feb, past the 7 day rule.
        clock["today"] = date(2027, 2, 1)
        body = (await resume_preview(client, schedule["id"])).json()

        assert body["will_pause_again"] is True
        assert body["previous_invoice"] == {
            "invoice_id": invoice_id,
            "invoice_number": finalised.json()["invoice_number"],
            "due_date": "2027-01-15",
            "days_overdue": 17,
        }

        # The preview told the truth: resuming is undone on the worker's next pass.
        await client.post(
            f"/recurring-invoices/{schedule['id']}/resume",
            json={"missed_period_policy": "skip_missed"},
        )
        async with AsyncSessionLocal() as session:
            await service.process_due_recurring_invoices(session, limit=50)
        state = await schedule_state(client, schedule["id"])
        assert state["status"] == "paused"
        assert state["pause_reason"] == "previous_invoice_overdue"


@pytest.mark.asyncio
async def test_resume_preview_is_calm_when_the_overdue_rule_is_off(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()
        await client.post(f"/invoices/{first['occurrence']['invoice_id']}/finalize")
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")
        clock["today"] = date(2027, 2, 1)

        body = (await resume_preview(client, schedule["id"])).json()

        assert body["will_pause_again"] is False
        assert body["previous_invoice"] is None


@pytest.mark.asyncio
async def test_resume_preview_flags_a_missing_client(clock, monkeypatch):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        await client.post(f"/recurring-invoices/{schedule['id']}/pause")

        async def no_client(self, *_args, **_kwargs):
            return None

        monkeypatch.setattr(service.RecurringInvoiceRepository, "get_client", no_client)

        assert (await resume_preview(client, schedule["id"])).json()[
            "client_missing"
        ] is True


@pytest.mark.asyncio
async def test_resume_preview_only_applies_to_paused_schedules_in_your_workspace(clock):
    async with signed_in("owner") as owner, signed_in("stranger") as stranger:
        schedule = await new_schedule(owner, await new_client(owner))

        assert (await resume_preview(owner, schedule["id"])).status_code == 400
        await owner.post(f"/recurring-invoices/{schedule['id']}/pause")
        assert (await resume_preview(stranger, schedule["id"])).status_code == 404

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as anonymous:
        assert (await resume_preview(anonymous, schedule["id"])).status_code == 401


def attention(client: AsyncClient, schedule_id: str):
    return client.get(f"/recurring-invoices/{schedule_id}/attention")


async def attention_kinds(client: AsyncClient, schedule_id: str) -> list[str]:
    res = await attention(client, schedule_id)
    assert res.status_code == 200, res.text
    return [item["kind"] for item in res.json()["items"]]


@pytest.mark.asyncio
async def test_a_healthy_schedule_has_nothing_that_needs_attention(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))

        assert (await attention(client, schedule["id"])).json() == {"items": []}
        assert schedule["last_run_error_code"] is None


@pytest.mark.asyncio
async def test_a_run_that_is_days_late_is_flagged_until_the_invoice_exists(clock):
    async with signed_in() as client:
        # Draft mode with the default three day lead: the draft was due on 8 Dec.
        schedule = await new_schedule(
            client, await new_client(client), start_date="2026-12-11"
        )
        clock["today"] = date(2026, 12, 12)

        body = (await attention(client, schedule["id"])).json()

        assert body["items"] == [
            {
                "kind": "generation_late",
                "since": "2026-12-08",
                "expected_date": "2026-12-11",
                "days_late": 4,
                "invoice_id": None,
            }
        ]

        await create_next(client, schedule["id"], "2026-12-11")
        assert await attention_kinds(client, schedule["id"]) == []


@pytest.mark.asyncio
async def test_a_plan_without_recurring_invoices_is_flagged(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        workspace = await client.get("/workspaces/current")
        await set_workspace_tier(workspace.json()["id"], "free")

        assert await attention_kinds(client, schedule["id"]) == ["plan_blocked"]


@pytest.mark.asyncio
async def test_a_failed_generation_is_recorded_flagged_and_cleared_by_the_next_success(
    clock, monkeypatch
):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        clock["today"] = date(2026, 12, 29)  # the first draft is due

        async def broken(*_args, **_kwargs):
            raise RuntimeError("storage unavailable")

        with monkeypatch.context() as patched:
            patched.setattr(service, "_create_period_invoice", broken)
            async with AsyncSessionLocal() as session:
                stats = await service.process_due_recurring_invoices(session, limit=50)
            assert stats["errors"] == 1

            state = await schedule_state(client, schedule["id"])
            assert state["last_run_error_code"] == "generation_failed"
            assert state["last_run_error_at"] is not None
            assert state["next_run_date"] == "2027-01-01"
            assert await attention_kinds(client, schedule["id"]) == [
                "generation_failed"
            ]

            # The same failure on the next pass is not written again.
            first_recorded = state["last_run_error_at"]
            async with AsyncSessionLocal() as session:
                await service.process_due_recurring_invoices(session, limit=50)
            assert (await schedule_state(client, schedule["id"]))[
                "last_run_error_at"
            ] == first_recorded

        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["generated"] == 1
        state = await schedule_state(client, schedule["id"])
        assert state["last_run_error_code"] is None
        assert state["last_run_error_at"] is None
        assert await attention_kinds(client, schedule["id"]) == []


@pytest.mark.asyncio
async def test_an_auto_issue_failure_is_flagged_while_the_invoice_is_a_draft(
    clock, monkeypatch
):
    async with signed_in() as client:
        schedule = await new_schedule(
            client,
            await new_client(client),
            issue_mode="auto_issue",
            start_date="2026-12-08",
        )

        async def refuse(*_args, **_kwargs):
            raise RuntimeError("could not issue")

        with monkeypatch.context() as patched:
            patched.setattr(service, "finalize_invoice", refuse)
            async with AsyncSessionLocal() as session:
                stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["generated"] == 1
        assert stats["auto_issued"] == 0
        state = await schedule_state(client, schedule["id"])
        assert state["last_run_error_code"] == "auto_issue_failed"

        items = (await attention(client, schedule["id"])).json()["items"]
        assert [i["kind"] for i in items] == ["auto_issue_failed"]
        assert items[0]["expected_date"] == "2026-12-08"
        draft_id = items[0]["invoice_id"]
        assert await invoice_status(draft_id) == "draft"

        # Issuing it yourself ends the problem.
        issued = await client.post(f"/invoices/{draft_id}/finalize")
        assert issued.status_code == 200, issued.text
        assert await attention_kinds(client, schedule["id"]) == []


@pytest.mark.asyncio
async def test_a_same_day_retry_that_succeeds_clears_an_auto_issue_failure(
    clock, monkeypatch
):
    async with signed_in() as client:
        schedule = await new_schedule(
            client,
            await new_client(client),
            issue_mode="auto_issue",
            start_date="2026-12-08",
        )

        async def refuse(*_args, **_kwargs):
            raise RuntimeError("could not issue")

        with monkeypatch.context() as patched:
            patched.setattr(service, "finalize_invoice", refuse)
            async with AsyncSessionLocal() as session:
                await service.process_due_recurring_invoices(session, limit=50)
        assert (await schedule_state(client, schedule["id"]))[
            "last_run_error_code"
        ] == "auto_issue_failed"

        async with AsyncSessionLocal() as session:
            stats = await service.process_due_recurring_invoices(session, limit=50)

        assert stats["auto_issued"] == 1
        state = await schedule_state(client, schedule["id"])
        assert state["last_run_error_code"] is None
        assert state["last_run_error_at"] is None
        assert await attention_kinds(client, schedule["id"]) == []


@pytest.mark.asyncio
async def test_attention_belongs_to_the_workspace_and_needs_sign_in(clock):
    async with signed_in("owner") as owner, signed_in("stranger") as stranger:
        schedule = await new_schedule(owner, await new_client(owner))

        assert (await attention(stranger, schedule["id"])).status_code == 404

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as anonymous:
        assert (await attention(anonymous, schedule["id"])).status_code == 401


@pytest.mark.asyncio
async def test_the_overdue_rule_can_be_set_changed_and_turned_off(clock):
    async with signed_in() as client:
        schedule = await new_schedule(client, await new_client(client))
        assert schedule["pause_if_previous_overdue_days"] is None

        async def patch(value):
            return await client.patch(
                f"/recurring-invoices/{schedule['id']}",
                json={"pause_if_previous_overdue_days": value},
            )

        on = await patch(14)
        assert on.status_code == 200, on.text
        assert on.json()["pause_if_previous_overdue_days"] == 14

        off = await patch(None)
        assert off.status_code == 200, off.text
        assert off.json()["pause_if_previous_overdue_days"] is None

        assert (await patch(0)).status_code == 422
        assert (await patch(366)).status_code == 422
        assert (await schedule_state(client, schedule["id"]))[
            "pause_if_previous_overdue_days"
        ] is None


@pytest.mark.asyncio
async def test_turning_the_overdue_rule_off_lets_a_schedule_it_paused_resume_for_good(
    clock,
):
    async with signed_in() as client:
        schedule = await new_schedule(
            client, await new_client(client), pause_if_previous_overdue_days=7
        )
        first = (await create_next(client, schedule["id"], "2027-01-01")).json()
        await client.post(f"/invoices/{first['occurrence']['invoice_id']}/finalize")
        clock["today"] = date(2027, 2, 1)
        async with AsyncSessionLocal() as session:
            await service.process_due_recurring_invoices(session, limit=50)
        assert (await schedule_state(client, schedule["id"]))[
            "pause_reason"
        ] == "previous_invoice_overdue"
        assert (await resume_preview(client, schedule["id"])).json()[
            "will_pause_again"
        ] is True

        # The rule is the only thing in the way. Switch it off and the preview agrees.
        await client.patch(
            f"/recurring-invoices/{schedule['id']}",
            json={"pause_if_previous_overdue_days": None},
        )
        assert (await resume_preview(client, schedule["id"])).json()[
            "will_pause_again"
        ] is False

        await client.post(
            f"/recurring-invoices/{schedule['id']}/resume",
            json={"missed_period_policy": "skip_missed"},
        )
        async with AsyncSessionLocal() as session:
            await service.process_due_recurring_invoices(session, limit=50)

        state = await schedule_state(client, schedule["id"])
        assert state["status"] == "active"
        assert state["pause_reason"] is None
