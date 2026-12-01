from html import escape

from sqlalchemy.ext.asyncio import AsyncSession

from app.integrations.email_outbox import enqueue_email


def enqueue_admin_invitation(
    db: AsyncSession,
    *,
    invitation_id: str,
    recipient: str,
    full_name: str,
    activation_url: str,
    expires_in_hours: int = 24,
) -> None:
    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
      <h2>Bagg Control Plane invitation</h2>
      <p>Hello {escape(full_name)},</p>
      <p>You have been invited to access the Bagg Control Plane.</p>
      <p><a href="{escape(activation_url, quote=True)}">Accept invitation</a></p>
      <p>This invitation expires in {int(expires_in_hours)} hours and can be used once.</p>
      <p>If you were not expecting this invitation, ignore this email.</p>
    </div>
    """
    enqueue_email(
        db,
        message_type="admin_invitation",
        aggregate_id=invitation_id,
        payload={"to_email": recipient, "subject": "Your Bagg Control Plane invitation", "html": html},
    )
