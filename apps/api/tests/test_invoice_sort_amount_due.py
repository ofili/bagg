"""Sorting the invoice list by what is still owed."""

import uuid
from datetime import date, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import update

from app.core.database import AsyncSessionLocal
from app.domains.invoices.models import Invoice
from app.main import app
from tests.helpers import create_sent_invoice, login_code_for, set_workspace_tier


async def _signed_in(client: AsyncClient) -> str:
    email = f"owed-{uuid.uuid4().hex[:6]}@sort.design"
    await client.post("/auth/magic-link", json={"email": email})
    verify = await client.post(
        "/auth/verify",
        json={
            "email": email,
            "code": login_code_for(email),
            "full_name": "Sort Tester",
            "intent": "signup",
        },
    )
    assert verify.status_code == 200, verify.text
    client.cookies.set("bagg_session", verify.cookies["bagg_session"])
    workspace = await client.get("/workspaces/current")
    await set_workspace_tier(workspace.json()["id"])
    created = await client.post(
        "/clients",
        json={
            "name": "Adaeze Okafor",
            "email": "a@client.co",
            "preferred_currency": "NGN",
        },
    )
    return created.json()["id"]


async def _invoice(client: AsyncClient, client_id: str, amount: int) -> dict:
    today = date.today()
    return await create_sent_invoice(
        client,
        {
            "client_id": client_id,
            "currency": "NGN",
            "issue_date": today.isoformat(),
            "due_date": (today + timedelta(days=14)).isoformat(),
            "items": [
                {"description": "Work", "quantity": 1, "unit_price_minor": amount}
            ],
        },
    )


async def _set_paid(invoice_id: str, paid: int) -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(
            update(Invoice)
            .where(Invoice.id == invoice_id)
            .values(amount_paid_minor=paid)
        )
        await session.commit()


async def _numbers(client: AsyncClient, order: str) -> list[str]:
    res = await client.get(f"/invoices?sort_by=amount_due&sort_order={order}")
    assert res.status_code == 200, res.text
    return [row["invoice_number"] for row in res.json()["items"]]


@pytest.mark.asyncio
async def test_invoices_sort_by_what_is_still_owed_not_by_the_total():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        client_id = await _signed_in(client)

        big_but_mostly_paid = await _invoice(client, client_id, 90_000_000)
        small_unpaid = await _invoice(client, client_id, 20_000_000)
        medium_part_paid = await _invoice(client, client_id, 50_000_000)
        overpaid = await _invoice(client, client_id, 10_000_000)

        await _set_paid(big_but_mostly_paid["id"], 85_000_000)  # owes 5,000,000
        await _set_paid(medium_part_paid["id"], 20_000_000)  # owes 30,000,000
        await _set_paid(overpaid["id"], 12_000_000)  # owes nothing

        by_owed = [
            overpaid["invoice_number"],  # 0
            big_but_mostly_paid["invoice_number"],  # 5m
            small_unpaid["invoice_number"],  # 20m
            medium_part_paid["invoice_number"],  # 30m
        ]
        assert await _numbers(client, "asc") == by_owed
        assert await _numbers(client, "desc") == list(reversed(by_owed))

        # By total the order is different, so the new key really is a different sort.
        by_total = await client.get("/invoices?sort_by=total_minor&sort_order=asc")
        assert [r["invoice_number"] for r in by_total.json()["items"]] != by_owed
