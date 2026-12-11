"""Step-up coverage for high-impact Control Plane mutations."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_models import AdminAuthChallenge
from app.domains.admin_auth.step_up import AdminStepUpService
from app.domains.attachments.models import Attachment
from app.domains.attachments.service import register_attachment
from app.domains.audit.models import PlatformAuditEvent
from app.domains.auth.models import User
from app.domains.entitlements.models import EntitlementOverride
from app.domains.workspaces.models import Workspace
from app.main import app
from tests.helpers import authenticate_staff, create_step_up_proof

STEP_UP_REQUIRED = "A fresh step-up proof for this action is required."


def _client() -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    )


def _failing_audit(*args, **kwargs):
    raise RuntimeError("audit storage unavailable")


def _error_message(response) -> str | None:
    body = response.json()
    if isinstance(body.get("detail"), str):
        return body["detail"]
    error = body.get("error")
    if isinstance(error, dict):
        return error.get("message")
    return None


async def _create_workspace(db_session) -> tuple[User, Workspace]:
    suffix = uuid.uuid4().hex[:12]
    owner = User(
        email=f"step-up-owner-{suffix}@example.com",
        full_name="Step-up Owner",
        is_active=True,
    )
    db_session.add(owner)
    await db_session.flush()

    workspace = Workspace(
        owner_id=owner.id,
        name=f"Step-up Workspace {suffix}",
        business_name="Step-up Studio",
    )
    db_session.add(workspace)
    await db_session.commit()
    await db_session.refresh(workspace)
    return owner, workspace


async def _create_attachment(
    db_session,
    *,
    quarantined: bool = False,
) -> Attachment:
    owner, workspace = await _create_workspace(db_session)
    attachment = await register_attachment(
        db_session,
        workspace_id=workspace.id,
        uploaded_by_user_id=owner.id,
        entity_type="expense",
        entity_id=f"exp_{uuid.uuid4().hex[:12]}",
        filename="receipt.pdf",
        content_type="application/pdf",
        size_bytes=4096,
        sha256_hex="c" * 64,
        storage_key=f"ws/{workspace.id}/{uuid.uuid4().hex}.pdf",
    )

    if quarantined:
        attachment.status = "quarantined"
        attachment.quarantined_at = datetime.now(UTC)
        attachment.quarantine_reason = "Pre-existing quarantine."

    await db_session.commit()
    await db_session.refresh(attachment)
    return attachment


async def _attachment_status(attachment_id: str) -> str:
    async with AsyncSessionLocal() as db:
        return await db.scalar(
            select(Attachment.status).where(Attachment.id == attachment_id)
        )


@pytest.mark.asyncio
async def test_attachment_quarantine_requires_purpose_bound_step_up(db_session):
    attachment = await _create_attachment(db_session)
    url = f"/control/v1/attachments/{attachment.id}/quarantine"
    payload = {"reason": "Suspicious attachment metadata."}

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )

        missing = await http.post(url, json=payload)
        assert missing.status_code == 403
        assert _error_message(missing) == STEP_UP_REQUIRED
        assert await _attachment_status(attachment.id) == "active"

        wrong_purpose = await http.post(
            url,
            json=payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "security.sessions.revoke",
                )
            },
        )
        assert wrong_purpose.status_code == 403
        assert _error_message(wrong_purpose) == STEP_UP_REQUIRED
        assert await _attachment_status(attachment.id) == "active"

        accepted = await http.post(
            url,
            json=payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "attachments.quarantine",
                )
            },
        )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["status"] == "quarantined"

    assert await _attachment_status(attachment.id) == "quarantined"


@pytest.mark.asyncio
async def test_attachment_policy_and_release_require_step_up(db_session):
    attachment = await _create_attachment(db_session, quarantined=True)

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )

        policy_url = f"/control/v1/attachments/{attachment.id}/policy"
        policy_payload = {
            "access_policy": "restricted_staff",
            "reason": "Restrict while investigating.",
        }

        missing_policy = await http.post(policy_url, json=policy_payload)
        assert missing_policy.status_code == 403

        accepted_policy = await http.post(
            policy_url,
            json=policy_payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "attachments.policy.manage",
                )
            },
        )
        assert accepted_policy.status_code == 200, accepted_policy.text
        assert accepted_policy.json()["access_policy"] == "restricted_staff"

        release_url = f"/control/v1/attachments/{attachment.id}/release"
        release_payload = {"reason": "Cleared after manual review."}

        missing_release = await http.post(release_url, json=release_payload)
        assert missing_release.status_code == 403

        accepted_release = await http.post(
            release_url,
            json=release_payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "attachments.release",
                )
            },
        )
        assert accepted_release.status_code == 200, accepted_release.text
        assert accepted_release.json()["status"] == "active"


@pytest.mark.asyncio
async def test_entitlement_override_mutations_require_step_up(db_session):
    _, workspace = await _create_workspace(db_session)
    grant_url = (
        f"/control/v1/workspaces/{workspace.id}/entitlement-overrides"
    )
    grant_payload = {
        "entitlement_key": "documents.send.monthly_limit",
        "override_value": 10,
        "reason": "Step-up coverage for entitlement grant.",
        "expires_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
    }

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )

        missing = await http.post(grant_url, json=grant_payload)
        assert missing.status_code == 403
        assert _error_message(missing) == STEP_UP_REQUIRED

        granted = await http.post(
            grant_url,
            json=grant_payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "entitlements.grant",
                )
            },
        )
        assert granted.status_code == 201, granted.text
        override_id = granted.json()["id"]

        revoke_url = (
            f"/control/v1/workspaces/{workspace.id}"
            f"/entitlement-overrides/{override_id}/revoke"
        )
        revoke_payload = {"reason": "Step-up coverage for revocation."}

        missing_revoke = await http.post(revoke_url, json=revoke_payload)
        assert missing_revoke.status_code == 403

        revoked = await http.post(
            revoke_url,
            json=revoke_payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "entitlements.revoke",
                )
            },
        )
        assert revoked.status_code == 200, revoked.text
        assert revoked.json()["status"] == "revoked"


@pytest.mark.asyncio
async def test_workspace_ownership_transfer_requires_step_up(db_session):
    _, workspace = await _create_workspace(db_session)

    suffix = uuid.uuid4().hex[:12]
    target = User(
        email=f"step-up-target-{suffix}@example.com",
        full_name="Step-up Target",
        is_active=True,
    )
    db_session.add(target)
    await db_session.commit()
    await db_session.refresh(target)

    url = f"/control/v1/workspaces/{workspace.id}/transfer-ownership"
    payload = {
        "target_user_id": target.id,
        "reason": "Customer requested ownership transfer.",
    }

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )

        missing = await http.post(url, json=payload)
        assert missing.status_code == 403
        assert _error_message(missing) == STEP_UP_REQUIRED

        accepted = await http.post(
            url,
            json=payload,
            headers={
                "X-Admin-Step-Up-Proof": await create_step_up_proof(
                    http,
                    staff.id,
                    "workspaces.ownership.transfer",
                )
            },
        )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["new_owner_id"] == target.id

    async with AsyncSessionLocal() as db:
        owner_id = await db.scalar(
            select(Workspace.owner_id).where(Workspace.id == workspace.id)
        )
    assert owner_id == target.id


@pytest.mark.asyncio
async def test_failed_attachment_audit_rolls_back_and_restores_proof(db_session):
    attachment = await _create_attachment(db_session)
    url = f"/control/v1/attachments/{attachment.id}/quarantine"
    payload = {"reason": "Attachment quarantine with failing audit."}

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )
        proof = await create_step_up_proof(
            http,
            staff.id,
            "attachments.quarantine",
        )

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(
                "app.domains.attachments.service.record_admin_auth_event",
                _failing_audit,
            )
            failed = await http.post(
                url,
                json=payload,
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text
        assert await _attachment_status(attachment.id) == "active"

        async with AsyncSessionLocal() as db:
            audit_count = await db.scalar(
                select(func.count(PlatformAuditEvent.id)).where(
                    PlatformAuditEvent.action == "admin.attachment.quarantined",
                    PlatformAuditEvent.target_id == attachment.id,
                )
            )
            assert audit_count == 0

        # Rollback must leave the proof available for a legitimate retry.
        retry = await http.post(
            url,
            json=payload,
            headers={"X-Admin-Step-Up-Proof": proof},
        )
        assert retry.status_code == 200, retry.text

    assert await _attachment_status(attachment.id) == "quarantined"


@pytest.mark.asyncio
async def test_failed_entitlement_audit_rolls_back_and_restores_proof(db_session):
    _, workspace = await _create_workspace(db_session)
    url = f"/control/v1/workspaces/{workspace.id}/entitlement-overrides"
    payload = {
        "entitlement_key": "documents.send.monthly_limit",
        "override_value": 25,
        "reason": "Entitlement grant with failing audit.",
        "expires_at": (datetime.now(UTC) + timedelta(days=7)).isoformat(),
    }

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )
        proof = await create_step_up_proof(
            http,
            staff.id,
            "entitlements.grant",
        )

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(
                "app.domains.entitlements.service.record_audit_event",
                _failing_audit,
            )
            failed = await http.post(
                url,
                json=payload,
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text

        async with AsyncSessionLocal() as db:
            override_count = await db.scalar(
                select(func.count(EntitlementOverride.id)).where(
                    EntitlementOverride.workspace_id == workspace.id,
                )
            )
            assert override_count == 0

        retry = await http.post(
            url,
            json=payload,
            headers={"X-Admin-Step-Up-Proof": proof},
        )
        assert retry.status_code == 201, retry.text

    async with AsyncSessionLocal() as db:
        override_count = await db.scalar(
            select(func.count(EntitlementOverride.id)).where(
                EntitlementOverride.workspace_id == workspace.id,
            )
        )
    assert override_count == 1


@pytest.mark.asyncio
async def test_failed_ownership_audit_rolls_back_and_restores_proof(db_session):
    owner, workspace = await _create_workspace(db_session)

    suffix = uuid.uuid4().hex[:12]
    target = User(
        email=f"step-up-target-{suffix}@example.com",
        full_name="Step-up Target",
        is_active=True,
    )
    db_session.add(target)
    await db_session.commit()
    await db_session.refresh(target)

    original_owner_id = owner.id
    url = f"/control/v1/workspaces/{workspace.id}/transfer-ownership"
    payload = {
        "target_user_id": target.id,
        "reason": "Ownership transfer with failing audit.",
    }

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="platform_owner",
            db=db_session,
        )
        proof = await create_step_up_proof(
            http,
            staff.id,
            "workspaces.ownership.transfer",
        )

        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(
                "app.domains.control_plane.routes.workspaces.record_admin_auth_event",
                _failing_audit,
            )
            failed = await http.post(
                url,
                json=payload,
                headers={"X-Admin-Step-Up-Proof": proof},
            )

        assert failed.status_code == 500, failed.text

        async with AsyncSessionLocal() as db:
            owner_id = await db.scalar(
                select(Workspace.owner_id).where(Workspace.id == workspace.id)
            )
            assert owner_id == original_owner_id

        retry = await http.post(
            url,
            json=payload,
            headers={"X-Admin-Step-Up-Proof": proof},
        )
        assert retry.status_code == 200, retry.text

    async with AsyncSessionLocal() as db:
        owner_id = await db.scalar(
            select(Workspace.owner_id).where(Workspace.id == workspace.id)
        )
    assert owner_id == target.id


@pytest.mark.asyncio
async def test_billing_permission_denial_does_not_consume_step_up_proof(
    db_session,
    monkeypatch,
):
    _, workspace = await _create_workspace(db_session)

    url = (
        f"/control/v1/workspaces/{workspace.id}"
        "/credits/adjust"
    )
    payload = {
        "delta": 10,
        "reason": "Regression test for billing authorization ordering.",
    }

    async with _client() as http:
        staff = await authenticate_staff(
            http,
            f"step-up-{uuid.uuid4().hex[:12]}@bagg.app",
            role_key="analyst",
            db=db_session,
        )

        proof = await create_step_up_proof(
            http,
            staff.id,
            "billing.credits.adjust",
        )

        # Observe whether proof consumption is attempted at all.
        original_consume_proof = AdminStepUpService.consume_proof
        consume_calls = 0

        async def tracked_consume_proof(self, **kwargs):
            nonlocal consume_calls
            consume_calls += 1
            return await original_consume_proof(self, **kwargs)

        monkeypatch.setattr(
            AdminStepUpService,
            "consume_proof",
            tracked_consume_proof,
        )

        response = await http.post(
            url,
            json=payload,
            headers={"X-Admin-Step-Up-Proof": proof},
        )

        assert response.status_code == 403, response.text

        # RBAC must reject the request before step-up proof consumption.
        assert consume_calls == 0

    async with AsyncSessionLocal() as db:
        proof_record = await db.scalar(
            select(AdminAuthChallenge)
            .where(
                AdminAuthChallenge.admin_user_id == staff.id,
                AdminAuthChallenge.challenge_type == "step_up_proof",
            )
            .order_by(AdminAuthChallenge.created_at.desc())
            .limit(1)
        )

        assert proof_record is not None
        assert proof_record.consumed_at is None
