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
    reissued: bool = False,
) -> None:
    if reissued:
        heading = "Bagg Control Plane access reset"
        introduction = (
            "Your staff access has been reset. Set a new password and enrol a "
            "new authenticator to regain access."
        )
        subject = "Restore your Bagg Control Plane access"
    else:
        heading = "Bagg Control Plane invitation"
        introduction = "You have been invited to access the Bagg Control Plane."
        subject = "Your Bagg Control Plane invitation"

    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
      <h2>{heading}</h2>
      <p>Hello {escape(full_name)},</p>
      <p>{introduction}</p>
      <p><a href="{escape(activation_url, quote=True)}">Continue to staff activation</a></p>
      <p>This link expires in {int(expires_in_hours)} hours and can be used once.</p>
      <p>If you were not expecting this message, contact the Bagg platform team.</p>
    </div>
    """
    enqueue_email(
        db,
        message_type="admin_invitation",
        aggregate_id=invitation_id,
        payload={"to_email": recipient, "subject": subject, "html": html},
    )


def enqueue_admin_password_reset(
    db: AsyncSession,
    *,
    challenge_id: str,
    recipient: str,
    full_name: str,
    reset_url: str,
    expires_in_minutes: int = 30,
) -> None:
    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
      <h2>Reset your Bagg Control Plane password</h2>
      <p>Hello {escape(full_name)},</p>
      <p>Use the link below to choose a new password for your staff account.</p>
      <p><a href="{escape(reset_url, quote=True)}">Reset staff password</a></p>
      <p>This link expires in {int(expires_in_minutes)} minutes and can be used once.</p>
      <p>If you did not request this, no action is needed. Your current password stays active.</p>
    </div>
    """
    enqueue_email(
        db,
        message_type="admin_password_reset",
        aggregate_id=challenge_id,
        payload={
            "to_email": recipient,
            "subject": "Reset your Bagg Control Plane password",
            "html": html,
        },
    )
