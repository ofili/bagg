"""Controlled first-staff provisioning and Platform Owner assignment."""

import argparse
import asyncio

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.auth_service import AdminAuthenticationService
from app.domains.admin_auth.models import AdminUserStatus
from app.domains.admin_auth.repository import AdminUserRepository
from app.domains.admin_auth.service import AdminAuthError, AdminUserService
from app.domains.control_plane.rbac.service import (
    bootstrap_platform_owner,
    seed_role_catalogue,
)


async def _provision(
    email: str,
    full_name: str,
    resend: bool = False,
) -> None:
    async with AsyncSessionLocal() as db:
        if resend:
            clean_email = AdminUserService.normalize_control_plane_email(email)
            admin_user = await AdminUserRepository(db).get_by_email(clean_email)

            if admin_user is None or admin_user.status != AdminUserStatus.INVITED:
                raise AdminAuthError(
                    "Resend is available only for an existing invited staff identity.",
                    409,
                )

            await AdminAuthenticationService(db).issue_invitation(admin_user)
            print(
                "Re-issued staff activation email: "
                f"{admin_user.id} ({admin_user.email})"
            )
            return

        admin_user = await AdminUserService(db).provision_staff_user(
            email=email,
            full_name=full_name,
            invited_by_admin_id=None,
        )

        try:
            await seed_role_catalogue(db)
            assignment = await bootstrap_platform_owner(
                db,
                target_admin_id=admin_user.id,
            )
            await db.commit()
        except Exception:
            await db.rollback()
            raise

        await AdminAuthenticationService(db).issue_invitation(admin_user)

        print(
            "Created invited staff identity, assigned Platform Owner, "
            "and queued activation email: "
            f"{admin_user.id} ({admin_user.email}); "
            f"assignment={assignment.id}"
        )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Provision the first Bagg Platform Owner."
    )
    parser.add_argument("--email", required=True)
    parser.add_argument("--name", default="Platform Administrator")
    parser.add_argument(
        "--resend",
        action="store_true",
        help="Re-issue an invitation to an existing invited identity.",
    )
    args = parser.parse_args()

    asyncio.run(
        _provision(
            email=args.email,
            full_name=args.name,
            resend=args.resend,
        )
    )


if __name__ == "__main__":
    main()
