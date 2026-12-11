import uuid

import pytest
from httpx import ASGITransport, AsyncClient

from app.domains.admin_auth.models import AdminUserStatus
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof, login_code_for


async def authenticate(
    client: AsyncClient,
    email: str,
) -> None:
    request_response = await client.post(
        "/auth/magic-link",
        json={"email": email},
    )
    assert request_response.status_code == 200

    verify_response = await client.post(
        "/auth/verify",
        json={
            "email": email,
            "code": login_code_for(email),
            "intent": "signup",
            "full_name": "Control Plane Test User",
        },
    )
    assert verify_response.status_code == 200

    client.cookies.set(
        "bagg_session",
        verify_response.cookies["bagg_session"],
    )


@pytest.mark.asyncio
async def test_control_plane_requires_authentication():
    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        response = await client.get("/control/v1/me")
        legacy_response = await client.get("/control-plane/me")

    assert response.status_code == 401
    assert legacy_response.status_code == 401


@pytest.mark.asyncio
async def test_control_plane_denies_authenticated_customer():
    email = f"customer-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate(client, email)

        response = await client.get("/control/v1/me")
        legacy_response = await client.get("/control-plane/me")

    assert response.status_code == 401
    assert legacy_response.status_code == 401


@pytest.mark.asyncio
async def test_control_plane_allows_authenticated_staff():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        response = await client.get("/control/v1/me")

    assert response.status_code == 200

    body = response.json()

    assert body["authenticated"] is True
    assert body["is_control_plane_admin"] is True
    assert body["staff"]["email"] == email


@pytest.mark.asyncio
async def test_control_plane_denies_suspended_staff():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email, status=AdminUserStatus.SUSPENDED)

        response = await client.get("/control/v1/me")

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_entitlement_override_creation_returns_404_for_missing_workspace():
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    transport = ASGITransport(app=app)

    async with AsyncClient(
        transport=transport,
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        response = await client.post(
            "/control/v1/workspaces/ws_missing/entitlement-overrides",
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "entitlements.grant",
                )
            },
            json={
                "entitlement_key": "documents.send.monthly_limit",
                "override_value": 10,
                "reason": "Regression test",
                "expires_at": "2099-12-31T23:59:59Z",
            },
        )

    body = response.json()

    assert response.status_code == 404
    assert body["error"]["code"] == "NOT_FOUND"
    assert body["error"]["message"] == "Workspace not found."
    assert body["error"]["details"] is None
    assert body["request_id"] == response.headers["x-request-id"]
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_control_plane_workspace_lookup_and_detail(db_session):
    from app.domains.auth.models import User
    from app.domains.workspaces.models import Workspace

    owner = User(
        email=f"owner-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Phase One Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Phase One",
        business_name="Studio Phase One",
    )
    db_session.add(workspace)
    await db_session.commit()
    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email, db=db_session)

        list_response = await client.get(
            "/control/v1/workspaces",
            params={"q": "Phase One"},
        )
        assert list_response.status_code == 200, list_response.text
        listed = list_response.json()
        assert any(item["id"] == workspace.id for item in listed)

        detail_response = await client.get(
            f"/control/v1/workspaces/{workspace.id}",
        )
        assert detail_response.status_code == 200, detail_response.text
        detail = detail_response.json()
        assert detail["id"] == workspace.id
        assert detail["business_name"] == "Studio Phase One"
        assert "entitlements" in detail
        assert "available_entitlement_keys" in detail
        assert "subscription" in detail

        missing_response = await client.get(
            "/control/v1/workspaces/ws_missing_phase_one",
        )
        assert missing_response.status_code == 404


@pytest.mark.asyncio
async def test_control_plane_operations_retry_and_settings(db_session):
    from app.integrations.email_models import EmailOutbox

    failed_email = EmailOutbox(
        message_type="invoice_sent",
        aggregate_id="inv_retry_1",
        status="failed",
        attempts=3,
        last_error_code="smtp_timeout",
    )
    db_session.add(failed_email)
    await db_session.commit()

    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        await authenticate_staff(client, email)

        failures_response = await client.get("/control/v1/operations/failures")
        assert failures_response.status_code == 200, failures_response.text
        failures = failures_response.json()
        assert any(item["id"] == failed_email.id for item in failures["emails"])

        retry_response = await client.post(
            f"/control/v1/operations/communications/{failed_email.id}/retry",
        )
        assert retry_response.status_code == 200, retry_response.text

        settings_response = await client.get("/control/v1/settings")
        assert settings_response.status_code == 200, settings_response.text
        settings_body = settings_response.json()
        assert "admin_email_domain" in settings_body
        assert "session_hours" in settings_body


@pytest.mark.asyncio
async def test_control_plane_entitlement_catalog_and_customer_lifecycle(db_session):
    from datetime import UTC, datetime, timedelta

    from app.domains.auth.models import User, UserSession
    from app.domains.workspaces.models import Workspace

    customer = User(
        email=f"cust-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Customer Lifecycle",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.flush()

    workspace = Workspace(
        owner_id=customer.id,
        name="Lifecycle WS",
        business_name="Lifecycle Studio",
    )
    db_session.add(workspace)
    db_session.add(
        UserSession(
            id=f"sess_{uuid.uuid4().hex[:16]}",
            user_id=customer.id,
            workspace_id=workspace.id,
            expires_at=datetime.now(UTC) + timedelta(hours=4),
        )
    )
    await db_session.commit()

    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        cat_res = await client.get("/control/v1/entitlements/catalog")
        assert cat_res.status_code == 200, cat_res.text
        catalog = cat_res.json()
        assert catalog["version"]
        assert any(p["key"] == "free" for p in catalog["plans"])

        ws_res = await client.get(f"/control/v1/workspaces/{workspace.id}")
        assert ws_res.status_code == 200, ws_res.text
        assert "usage" in ws_res.json()

        list_res = await client.get(
            "/control/v1/customers",
            params={"q": customer.email},
        )
        assert list_res.status_code == 200, list_res.text
        assert any(c["id"] == customer.id for c in list_res.json())

        detail_res = await client.get(f"/control/v1/customers/{customer.id}")
        assert detail_res.status_code == 200, detail_res.text
        assert len(detail_res.json()["active_sessions"]) == 1

        suspend_res = await client.post(
            f"/control/v1/customers/{customer.id}/suspend",
            json={"reason": "Fraud review intervention."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "customers.suspend",
                )
            },
        )
        assert suspend_res.status_code == 200, suspend_res.text

        after_suspend = await client.get(f"/control/v1/customers/{customer.id}")
        assert after_suspend.json()["is_active"] is False
        assert after_suspend.json()["active_sessions"] == []

        reinstate_res = await client.post(
            f"/control/v1/customers/{customer.id}/reinstate",
            json={"reason": "Verification completed."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "customers.reinstate",
                )
            },
        )
        assert reinstate_res.status_code == 200, reinstate_res.text
        after_reinstate = await client.get(f"/control/v1/customers/{customer.id}")
        assert after_reinstate.json()["is_active"] is True


@pytest.mark.asyncio
async def test_control_plane_billing_overview_and_credit_adjustment(db_session):
    from app.domains.auth.models import User
    from app.domains.billing.models import BillingCheckout, Subscription
    from app.domains.workspaces.models import Workspace

    owner = User(
        email=f"billing-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Billing Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Billing WS",
        business_name="Billing Studio",
        tier="creator_pro",
    )
    db_session.add(workspace)
    await db_session.flush()

    db_session.add(
        Subscription(
            workspace_id=workspace.id,
            tier="creator_pro",
            status="active",
            currency="NGN",
            amount_minor=150000,
            billing_interval="monthly",
            processor="paystack",
        )
    )
    db_session.add(
        BillingCheckout(
            workspace_id=workspace.id,
            provider="paystack",
            provider_reference=f"ref_{uuid.uuid4().hex[:12]}",
            purchase_type="subscription",
            plan_code="creator_pro",
            currency="NGN",
            amount_minor=150000,
            status="failed",
            failure_reason="Insufficient funds",
        )
    )
    await db_session.commit()

    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        overview_res = await client.get(
            "/control/v1/billing/overview",
            params={"q": "Billing Studio"},
        )
        assert overview_res.status_code == 200, overview_res.text
        overview = overview_res.json()
        assert any(s["workspace_id"] == workspace.id for s in overview["subscriptions"])
        assert any(c["workspace_id"] == workspace.id for c in overview["checkouts"])

        adjust_res = await client.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json={"delta": 10, "reason": "Goodwill compensation."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "billing.credits.adjust",
                )
            },
        )
        assert adjust_res.status_code == 200, adjust_res.text
        assert adjust_res.json()["balance_after"] == 10

        overdraw_res = await client.post(
            f"/control/v1/workspaces/{workspace.id}/credits/adjust",
            json={"delta": -20, "reason": "Invalid overdraw."},
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "billing.credits.adjust",
                )
            },
        )
        assert overdraw_res.status_code == 409

        ws_billing = await client.get(f"/control/v1/workspaces/{workspace.id}/billing")
        assert ws_billing.status_code == 200, ws_billing.text
        assert ws_billing.json()["credit_balance"] == 10


@pytest.mark.asyncio
async def test_control_plane_security_incidents_and_interventions(db_session):
    from datetime import UTC, datetime, timedelta

    from app.domains.auth.models import User, UserSession
    from app.domains.security.models import SecurityAuditEvent

    customer = User(
        email=f"sec-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Security Target",
        is_active=True,
    )
    db_session.add(customer)
    await db_session.flush()

    db_session.add(
        UserSession(
            id=f"secsess_{uuid.uuid4().hex[:14]}",
            user_id=customer.id,
            expires_at=datetime.now(UTC) + timedelta(hours=2),
        )
    )
    db_session.add(
        SecurityAuditEvent(
            user_id=customer.id,
            event_type="login_failed",
            outcome="failure",
            ip_address="198.51.100.10",
        )
    )
    await db_session.commit()

    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        overview_res = await client.get("/control/v1/security/overview")
        assert overview_res.status_code == 200, overview_res.text
        overview = overview_res.json()
        assert any(
            evt["user_id"] == customer.id and evt["risk_level"] == "high"
            for evt in overview["security_events"]
        )

        create_res = await client.post(
            "/control/v1/security/incidents",
            json={
                "title": "Credential stuffing burst",
                "summary": "Repeated failed logins from single IP.",
                "severity": "high",
                "target_type": "customer_user",
                "target_id": customer.id,
                "assigned_to_admin_id": staff.id,
            },
        )
        assert create_res.status_code == 201, create_res.text
        incident_id = create_res.json()["id"]

        triage_res = await client.post(
            f"/control/v1/security/incidents/{incident_id}/triage",
            json={
                "status": "escalated",
                "resolution_notes": "Escalated for session revocation.",
            },
        )
        assert triage_res.status_code == 200, triage_res.text
        assert triage_res.json()["status"] == "escalated"

        revoke_res = await client.post(
            "/control/v1/security/sessions/revoke",
            json={
                "target_type": "customer_user",
                "target_id": customer.id,
                "reason": "Containment for credential stuffing.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "security.sessions.revoke",
                )
            },
        )
        assert revoke_res.status_code == 200, revoke_res.text

        suspend_res = await client.post(
            "/control/v1/security/accounts/suspend",
            json={
                "target_type": "customer_user",
                "target_id": customer.id,
                "reason": "Confirmed account compromise.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "security.accounts.suspend",
                )
            },
        )
        assert suspend_res.status_code == 200, suspend_res.text

        self_suspend = await client.post(
            "/control/v1/security/accounts/suspend",
            json={
                "target_type": "admin_user",
                "target_id": staff.id,
                "reason": "Should be blocked.",
            },
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "security.accounts.suspend",
                )
            },
        )
        assert self_suspend.status_code == 409


@pytest.mark.asyncio
async def test_control_plane_attachment_registry_and_quarantine(db_session):
    from app.domains.attachments.service import AttachmentError, register_attachment
    from app.domains.auth.models import User
    from app.domains.workspaces.models import Workspace

    owner = User(
        email=f"att-{uuid.uuid4().hex[:12]}@example.com",
        full_name="Attachment Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name="Attachment WS",
        business_name="Attachment Studio",
    )
    db_session.add(workspace)
    await db_session.flush()

    with pytest.raises(AttachmentError, match="Unsupported attachment content type"):
        await register_attachment(
            db_session,
            workspace_id=workspace.id,
            uploaded_by_user_id=owner.id,
            entity_type="expense",
            entity_id="exp_bad",
            filename="payload.exe",
            content_type="application/x-msdownload",
            size_bytes=128,
            sha256_hex="a" * 64,
            storage_key=f"ws/{workspace.id}/bad.exe",
        )

    attachment = await register_attachment(
        db_session,
        workspace_id=workspace.id,
        uploaded_by_user_id=owner.id,
        entity_type="expense",
        entity_id="exp_123",
        filename="receipt.pdf",
        content_type="application/pdf",
        size_bytes=4096,
        sha256_hex="b" * 64,
        storage_key=f"ws/{workspace.id}/exp_123/receipt.pdf",
    )
    await db_session.commit()

    email = f"staff-{uuid.uuid4().hex[:12]}@example.com"
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        staff = await authenticate_staff(client, email)

        list_res = await client.get(
            "/control/v1/attachments",
            params={"q": "receipt.pdf"},
        )
        assert list_res.status_code == 200, list_res.text
        body = list_res.json()
        assert any(item["id"] == attachment.id for item in body["attachments"])
        assert "application/pdf" in body["policy"]["allowed_content_types"]

        q_res = await client.post(
            f"/control/v1/attachments/{attachment.id}/quarantine",
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "attachments.quarantine",
                )
            },
            json={"reason": "Suspicious receipt metadata."},
        )
        assert q_res.status_code == 200, q_res.text
        assert q_res.json()["status"] == "quarantined"

        p_res = await client.post(
            f"/control/v1/attachments/{attachment.id}/policy",
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "attachments.policy.manage",
                )
            },
            json={
                "access_policy": "restricted_staff",
                "reason": "Restrict during investigation.",
            },
        )
        assert p_res.status_code == 200, p_res.text
        assert p_res.json()["access_policy"] == "restricted_staff"

        r_res = await client.post(
            f"/control/v1/attachments/{attachment.id}/release",
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    client,
                    staff.id,
                    "attachments.release",
                )
            },
            json={"reason": "Cleared after manual review."},
        )
        assert r_res.status_code == 200, r_res.text
        assert r_res.json()["status"] == "active"
