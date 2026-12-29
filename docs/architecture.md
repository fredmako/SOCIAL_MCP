# WebAgent AI architecture — foundation

## Runtime boundaries

- Node.js service exposes MCP Streamable HTTP at `/mcp`, a health endpoint, and an authenticated multipart upload endpoint.
- MCP tools are deliberately typed and narrow: capability discovery, public URL validation, read-only browser page extraction, uploaded-file listing, and plain-text file reading.
- The legacy X posting tool is retained only as an opt-in connector (`ENABLE_X_TOOLS=true`); it is not the primary product surface.
- Browser page reading uses Playwright and applies URL checks to navigation and each routed request. This is defense-in-depth, not a replacement for worker-level egress policy.

## Trust boundaries

- All user-provided URLs, files, and extracted page text are untrusted.
- Uploads receive generated IDs and are never addressed by the original filename.
- File type is constrained by extension plus basic signature checks for common binary types.
- Tenant-scoped bearer API keys are compared using constant-time equality and resolve each request to a tenant ID. Task queues and uploaded files use tenant-specific directories. This is service-level tenant isolation, not end-user identity/session authentication.
- Production must isolate browser workers, enforce network egress restrictions, use per-user authorization, and store files in encrypted object storage.

## Planned components

1. Identity-provider session service with per-user authorization inside each tenant.
2. Durable task queue and event log for task progress, retries, cancellation, and audit.
3. File extraction pipeline for PDF, Office, image OCR, and structured formats.
4. Audio ingestion worker with redirect revalidation, byte/time limits, decoding, transcription, and chunking.
5. Isolated Playwright workers with per-user encrypted sessions and approval-gated actions.
6. ChatGPT Apps SDK widget and explicit file handoff, plus responsive standalone web UI.


## Durable task execution foundation

The feature branch now includes a file-backed task store and one in-process worker:
- Tasks are persisted atomically to a local JSON file.
- MCP tools can create, inspect, list, and cancel tasks.
- The worker currently supports read-only public webpage inspection.
- Interrupted running tasks are re-queued on service restart.
- Running-task cancellation is cooperative and takes effect after the active browser request returns.

This queue is intentionally single-instance. Tenant API keys scope each task store to a tenant-specific local directory, but this is not end-user identity. A multi-replica deployment needs a transactional database or managed queue, leases/heartbeats, and isolated workers.


## Tenant boundary milestone

- MCP and file-upload requests resolve a tenant from a bearer API key configured in `WEBAGENT_TENANT_KEYS` (JSON map of tenant IDs to 32+ character keys).
- The legacy `MCP_SHARED_SECRET` remains compatible as the single `default` tenant.
- Task JSON files and uploaded files are stored under `WEBAGENT_DATA_DIR/tenants/<tenant-id>/`.
- The worker iterates the configured tenant stores; a tenant's MCP tools can only access that tenant's task store and upload directory.
- These API keys are tenant service credentials, not individual user sessions. Do not interpret this milestone as complete public multi-user identity, RBAC, or production storage isolation.
