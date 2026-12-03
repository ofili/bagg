"""Controlled first-staff provisioning.

Run from apps/api:
    uv run python -m app.domains.admin_auth.bootstrap \
        --email admin@example.com --name "Bagg Platform Admin"

This creates an INVITED identity and queues a one-time activation email.
Credentials, MFA and the first session are established by the invitation flow.
"""

import argparse
import asyncio

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.models import AdminUserStatus
from app.domains.admin_auth.repository import AdminUserRepository
from app.domains.admin_auth.service import AdminAuthError, AdminUserService


async def _provision(email: str, full_name: str, resend: bool = False) -> None:
    async with AsyncSessionLocal() as db:
        if resend:
            clean_email = AdminUserService.normalize_control_plane_email(email)
            admin_user = await AdminUserRepository(db).get_by_email(clean_email)
            if admin_user is None or admin_user.status != AdminUserStatus.INVITED:
                raise AdminAuthError("Resend is available only for an existing invited staff identity.", 409)
            await AdminAuthenticationService(db).issue_invitation(admin_user)
            print(f"Re-issued staff activation email: {admin_user.id} ({admin_user.email})")
            return

        admin_user = await AdminUserService(db).provision_staff_user(
            email=email,
            full_name=full_name,
            invited_by_admin_id=None,
        )
        await AdminAuthenticationService(db).issue_invitation(admin_user)
        print(f"Created invited staff identity and queued activation email: {admin_user.id} ({admin_user.email})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Provision the first Bagg staff identity.")
    parser.add_argument("--email", required=True)
    parser.add_argument("--name", default="Platform Administrator")
    parser.add_argument("--resend", action="store_true", help="Re-issue an invitation to an existing invited identity")
    args = parser.parse_args()
    asyncio.run(_provision(args.email, args.name, args.resend))


if __name__ == "__main__":
    main()
