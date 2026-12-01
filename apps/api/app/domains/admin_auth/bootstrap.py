"""Controlled first-staff provisioning.

Run from apps/api:
    uv run python -m app.domains.admin_auth.bootstrap \
        --email admin@example.com --name "Bagg Platform Admin"

This creates only an INVITED identity. It does not create credentials, a
session, or an active principal. Activation belongs to CTRL-AUTH-001.
"""

import argparse
import asyncio

from app.core.database import AsyncSessionLocal
from app.domains.admin_auth.service import AdminUserService


async def _provision(email: str, full_name: str) -> None:
    async with AsyncSessionLocal() as db:
        admin_user = await AdminUserService(db).provision_staff_user(
            email=email,
            full_name=full_name,
            invited_by_admin_id=None,
        )
        print(f"Created invited staff identity: {admin_user.id} ({admin_user.email})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Provision the first Bagg staff identity.")
    parser.add_argument("--email", required=True)
    parser.add_argument("--name", required=True)
    args = parser.parse_args()
    asyncio.run(_provision(args.email, args.name))


if __name__ == "__main__":
    main()
