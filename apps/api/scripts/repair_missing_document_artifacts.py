"""Repair document artifacts whose PDF objects are missing from storage.

Use this after a storage volume loss where the database survived. The artifact
rows still describe valid snapshots, so the PDFs can be re-rendered and
re-uploaded. Rendering is not byte-deterministic because ReportLab embeds
creation timestamps, so the stored sha256 is refreshed to match the repaired
bytes.

Run without --apply first to see what would change.
"""

import argparse
import asyncio
import sys
from pathlib import Path

from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import AsyncSessionLocal
from app.domains.documents.artifacts.hashing import sha256_hex
from app.domains.documents.models import DocumentArtifact
from app.domains.documents.renderers.reportlab_pdf import (
    ReportLabDocumentRenderer,
)
from app.domains.documents.storage.s3 import (
    ImmutableDocumentConflict,
    S3DocumentStorage,
)
from app.jobs.document_worker import parse_document_snapshot


def list_stored_keys(storage: S3DocumentStorage) -> set[str]:
    keys: set[str] = set()
    paginator = storage.client.get_paginator("list_objects_v2")

    for page in paginator.paginate(Bucket=storage.bucket):
        for item in page.get("Contents", []):
            keys.add(item["Key"])

    return keys


async def repair_missing_artifacts(*, apply: bool, limit: int | None) -> int:
    storage = S3DocumentStorage()
    renderer = ReportLabDocumentRenderer()

    existing_keys = await asyncio.to_thread(list_stored_keys, storage)

    async with AsyncSessionLocal() as db:
        rows = (
            await db.execute(
                select(
                    DocumentArtifact.id,
                    DocumentArtifact.storage_key,
                ).order_by(DocumentArtifact.generated_at)
            )
        ).all()

        missing = [
            row.id for row in rows if row.storage_key not in existing_keys
        ]
        missing_total = len(missing)

        if limit is not None:
            missing = missing[:limit]

        print(f"artifacts: {len(rows)}")
        print(f"stored objects: {len(existing_keys)}")
        print(f"missing objects: {missing_total}")

        if limit is not None and missing_total > len(missing):
            print(f"limited to the first {len(missing)}")

        if not apply:
            if not missing:
                print("nothing to repair")
                return 0

            for artifact_id in missing[:10]:
                row = next(row for row in rows if row.id == artifact_id)
                print(f"  would repair {artifact_id}: {row.storage_key}")

            if len(missing) > 10:
                print(f"  ... and {len(missing) - 10} more")

            print("dry run: pass --apply to re-render and upload")
            return 0

        repaired = 0
        failed = 0

        for artifact_id in missing:
            artifact = await db.get(DocumentArtifact, artifact_id)

            if artifact is None:
                print(f"skipped {artifact_id}: row disappeared")
                continue

            try:
                document = parse_document_snapshot(artifact.snapshot)
                pdf_bytes = await asyncio.to_thread(renderer.render, document)

                await asyncio.to_thread(
                    storage.put_if_absent,
                    key=artifact.storage_key,
                    content=pdf_bytes,
                    content_type="application/pdf",
                )
            except ImmutableDocumentConflict:
                # A previous run uploaded the object but failed to commit
                # the new hash. Adopt the stored bytes.
                pdf_bytes = await asyncio.to_thread(
                    storage.get,
                    artifact.storage_key,
                )
            except Exception as exc:  # noqa: BLE001 - keep repairing the batch
                failed += 1
                print(
                    f"failed {artifact_id}: "
                    f"{type(exc).__name__}: {exc}"
                )
                await db.rollback()
                continue

            artifact.sha256 = sha256_hex(pdf_bytes)
            artifact.file_size_bytes = len(pdf_bytes)
            artifact.renderer_version = renderer.renderer_version

            try:
                await db.commit()
            except Exception as exc:  # noqa: BLE001 - keep repairing the batch
                failed += 1
                print(
                    f"failed {artifact_id} database update: "
                    f"{type(exc).__name__}: {exc}"
                )
                await db.rollback()
                continue

            repaired += 1
            print(
                f"repaired {artifact_id} "
                f"({artifact.document_type} {artifact.source_id})"
            )

        print(f"repaired: {repaired}")
        print(f"failed: {failed}")

        return 0 if failed == 0 else 1


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Re-render and re-upload document artifacts whose PDF objects "
            "are missing from storage."
        )
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Upload repaired PDFs and update artifact hashes.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Only process the first N missing artifacts.",
    )
    args = parser.parse_args()

    raise SystemExit(
        asyncio.run(
            repair_missing_artifacts(
                apply=args.apply,
                limit=args.limit,
            )
        )
    )


if __name__ == "__main__":
    main()
