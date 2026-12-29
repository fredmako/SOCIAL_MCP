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
- The shared bearer token is a temporary service-level gate, not user authentication or tenant isolation.
- Production must isolate browser workers, enforce network egress restrictions, use per-user authorization, and store files in encrypted object storage.

## Planned components

1. Identity/session service with tenant-scoped authorization.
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

This queue is intentionally single-instance. A multi-replica deployment needs a transactional database or managed queue, leases/heartbeats, per-tenant authorization, and worker isolation.
