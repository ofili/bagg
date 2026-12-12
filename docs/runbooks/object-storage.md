# Object Storage Runbook

Bagg stores two kinds of objects:

| Bucket | Contents | Access |
| :--- | :--- | :--- |
| `bagg-uploads` | Expense receipts, logos and other user uploads | Private; browser uploads via presigned PUT |
| `bagg-documents` | Immutable issued invoice, quote and receipt PDFs | Private; downloaded through the API |

Both buckets are S3-compatible. Local development uses MinIO; staging and
production use Cloudflare R2. The application code is identical for both — only
the endpoint, region and credentials change.

## Local development (MinIO)

Start the infrastructure with the `mocks` profile:

```bash
docker compose --profile mocks up -d
```

The `minio-init` service waits for MinIO, creates `bagg-uploads` and
`bagg-documents`, and sets both to private. It exits after the buckets exist, so
it is safe to run on every start.

Check it ran:

```bash
docker compose --profile mocks logs minio-init
```

Expected final line: `MinIO buckets ready`.

The MinIO console is at [http://localhost:9001](http://localhost:9001)
(`minioadmin` / `minioadminpassword`).

Removing the MinIO volume (`docker compose down -v`) deletes the buckets. The
next `up` recreates them through `minio-init`.

## Production (Cloudflare R2)

R2 is the recommended production provider: zero egress fees, S3-compatible
conditional writes for immutable PDFs, and no server or volume to operate.

### 1. Create the buckets

Create both buckets once, through the Cloudflare dashboard, Wrangler or
Terraform. Keep them private.

```bash
wrangler r2 bucket create bagg-uploads
wrangler r2 bucket create bagg-documents
```

Do not rely on `S3DocumentStorage.ensure_bucket()` in production. Bucket
creation is an infrastructure step, not an API or worker startup step.

### 2. Create an API token

Create an R2 API token with **Object Read & Write** access scoped to the two
buckets. Use its Access Key ID and Secret Access Key as the storage
credentials.

### 3. Configure the environment

```env
# User uploads
S3_ENDPOINT_URL=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET_NAME=bagg-uploads
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>

# Issued document PDFs
DOCUMENTS_S3_ENDPOINT_URL=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
DOCUMENTS_S3_REGION=auto
DOCUMENTS_S3_BUCKET_NAME=bagg-documents
DOCUMENTS_S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
DOCUMENTS_S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
DOCUMENTS_S3_ADDRESSING_STYLE=path
```

No code change is needed. The endpoint is the account-level R2 S3 endpoint and
the region is `auto`.

### 4. Configure CORS on `bagg-uploads`

Browser uploads use a presigned `PUT`. R2 rejects them without a bucket CORS
policy. Allow the web origins you actually deploy:

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000", "https://app.bagg.app"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`bagg-documents` does not need CORS. PDFs are fetched through the API, not
directly from the browser.

### 5. Keep documents private

The API proxies issued PDFs after checking workspace ownership. Do not make
`bagg-documents` public and do not hand out bucket URLs.

If public logos or other marketing assets are added later, use a separate
public bucket behind a custom domain (for example `cdn.bagg.app`) rather than
making an existing private bucket public.

## Behaviour and compatibility

- **Immutable PDFs.** `S3DocumentStorage.put_if_absent()` uses
  `If-None-Match: *`. R2 evaluates this atomically, so concurrent generation
  cannot overwrite an issued artifact. See
  [R2 conditional operations](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).
- **Encryption.** R2 encrypts objects at rest. The code only sends
  `ServerSideEncryption=AES256` when no custom endpoint is configured, so no
  unsupported SSE header is sent to R2.
- **Addressing.** R2 uses path-style addressing in this project.
- **Region.** Use `auto` for R2. MinIO does not validate the region.
- **Data residency.** R2 has no African location. If local data residency
  becomes a hard requirement, self-hosted MinIO is the alternative, but it
  brings backup, replication, TLS and availability work with it.

## Troubleshooting

| Symptom | Likely cause |
| :--- | :--- |
| `NoSuchBucket` in a failed document job | Missing bucket. Run the local `minio-init` service or create the R2 bucket. |
| `SignatureDoesNotMatch` | Wrong access key, secret, or endpoint/region. |
| Browser upload blocked with a CORS error | CORS policy missing from `bagg-uploads`. |
| `PreconditionFailed` while generating a PDF | The immutable artifact key already exists with different bytes. Investigate rather than overwriting. |
| Job stays `pending` | The document worker is not running (`pnpm dev:worker`). |
| Job is `failed` after five attempts | Check `last_error_code` on the job; retry it from the Control Plane Operations page. |
| PDF downloads fail although the UI says the PDF is ready | Artifact rows exist but their storage objects are gone, for example after a storage volume loss. Run `cd apps/api && uv run python scripts/repair_missing_document_artifacts.py` to preview, then add `--apply` to re-render and re-upload. |
