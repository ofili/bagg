from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.domains.admin_auth.audit import record_admin_auth_event
from app.domains.control_plane.context import ControlRequestContext
from app.domains.control_plane.routes.permission_dependencies import (
    automation_jobs_retry,
    communications_retry,
    control_plane_operations_read,
)
from app.domains.documents.models import DocumentGenerationJob
from app.integrations.email_models import EmailOutbox
from app.jobs.observability import get_background_operations

router = APIRouter()


@router.get("/operations/background")
async def background_operations(
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(control_plane_operations_read),
):
    response.headers["Cache-Control"] = "no-store"
    return await get_background_operations(db)


@router.get("/operations/failures")
async def list_operations_failures(
    response: Response,
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(control_plane_operations_read),
):
    response.headers["Cache-Control"] = "no-store"

    failed_emails = (
        (
            await db.execute(
                select(EmailOutbox)
                .where(EmailOutbox.status == "failed")
                .order_by(EmailOutbox.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    failed_jobs = (
        (
            await db.execute(
                select(DocumentGenerationJob)
                .where(DocumentGenerationJob.status == "failed")
                .order_by(DocumentGenerationJob.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )

    return {
        "emails": [
            {
                "id": email.id,
                "message_type": email.message_type,
                "aggregate_id": email.aggregate_id,
                "status": email.status,
                "attempts": email.attempts,
                "last_error_code": email.last_error_code,
                "failed_at": email.failed_at,
                "created_at": email.created_at,
            }
            for email in failed_emails
        ],
        "document_jobs": [
            {
                "id": job.id,
                "workspace_id": job.workspace_id,
                "document_type": job.document_type,
                "source_id": job.source_id,
                "status": job.status,
                "attempts": job.attempts,
                "last_error_code": job.last_error_code,
                "created_at": job.created_at,
            }
            for job in failed_jobs
        ],
    }


@router.post("/operations/communications/{email_id}/retry")
async def retry_failed_communication(
    email_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(communications_retry),
):
    response.headers["Cache-Control"] = "no-store"

    email = (
        await db.execute(
            select(EmailOutbox).where(EmailOutbox.id == email_id).with_for_update()
        )
    ).scalar_one_or_none()

    if email is None:
        raise HTTPException(
            status_code=404,
            detail="Communication record not found.",
        )

    if email.status != "failed":
        raise HTTPException(
            status_code=409,
            detail="Only failed communications can be retried.",
        )

    now = datetime.now(UTC)
    email.status = "pending"
    email.available_at = now
    email.locked_at = None
    email.locked_by = None
    email.failed_at = None

    await record_admin_auth_event(
        db,
        action="admin.operations.communication_retried",
        target_type="email_outbox",
        target_id=email.id,
        actor_id=context.staff.id,
        metadata={"message_type": email.message_type},
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {"message": "Communication queued for retry."}


@router.post("/operations/jobs/{job_id}/retry")
async def retry_failed_document_job(
    job_id: str,
    response: Response,
    db: AsyncSession = Depends(get_db),
    context: ControlRequestContext = Depends(automation_jobs_retry),
):
    response.headers["Cache-Control"] = "no-store"

    job = (
        await db.execute(
            select(DocumentGenerationJob)
            .where(DocumentGenerationJob.id == job_id)
            .with_for_update()
        )
    ).scalar_one_or_none()

    if job is None:
        raise HTTPException(status_code=404, detail="Document job not found.")

    if job.status != "failed":
        raise HTTPException(
            status_code=409,
            detail="Only failed jobs can be retried.",
        )

    now = datetime.now(UTC)
    job.status = "pending"
    job.available_at = now
    job.locked_at = None
    job.locked_by = None
    job.claim_token = None

    await record_admin_auth_event(
        db,
        action="admin.operations.job_retried",
        target_type="document_generation_job",
        target_id=job.id,
        actor_id=context.staff.id,
        metadata={
            "document_type": job.document_type,
            "workspace_id": job.workspace_id,
        },
        correlation_id=context.correlation_id,
    )
    await db.commit()

    return {"message": "Document job queued for retry."}
