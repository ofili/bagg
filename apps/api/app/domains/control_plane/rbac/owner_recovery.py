from __future__ import annotations

import argparse
import asyncio

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.domains.control_plane.rbac.service import recover_platform_owner


async def run_recovery(
    *,
    target_admin_id: str,
    operator_id: str,
    reason: str,
) -> str:
    async with AsyncSessionLocal() as db:
        try:
            assignment = await recover_platform_owner(
                db,
                target_admin_id=target_admin_id,
                recovery_token=settings.CONTROL_PLANE_OWNER_RECOVERY_TOKEN,
                operator_id=operator_id,
                reason=reason,
            )

            await db.commit()
            return assignment.id

        except Exception:
            await db.rollback()
            raise


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Controlled Bagg Platform Owner recovery.",
    )

    parser.add_argument(
        "--target-admin-id",
        required=True,
        help="Existing active staff identity to receive Platform Owner.",
    )
    parser.add_argument(
        "--operator-id",
        required=True,
        help="Identifier of the human or operational process authorizing recovery.",
    )
    parser.add_argument(
        "--reason",
        required=True,
        help="Incident or operational reason for the recovery.",
    )

    return parser.parse_args()


async def async_main() -> None:
    args = parse_args()

    try:
        assignment_id = await run_recovery(
            target_admin_id=args.target_admin_id,
            operator_id=args.operator_id,
            reason=args.reason,
        )

        print("Platform Owner recovery completed.")
        print(f"New assignment: {assignment_id}")

    finally:
        await engine.dispose()


def main() -> None:
    asyncio.run(async_main())


if __name__ == "__main__":
    main()
