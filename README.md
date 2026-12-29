# WebAgent AI

WebAgent AI is the evolution of the original SOCIAL_MCP repository into a general-purpose MCP-connected web agent. The repository is being re-engineered in place; the legacy X connector is optional and disabled by default.

## Current foundation

- MCP Streamable HTTP endpoint at `/mcp`.
- Bearer-token gate for MCP and uploads; production refuses to start without `MCP_SHARED_SECRET`.
- `GET /health`.
- Authenticated multipart file upload at `POST /v1/files` (25 MB default), generated storage IDs, extension allowlist, and basic file-signature checks for common binary formats.
- MCP tools: `webagent_capabilities`, `validate_audio_link`, `browser_read_url`, `create_agent_task`, `get_agent_task`, `list_agent_tasks`, `cancel_agent_task`, `list_uploaded_files`, and `read_uploaded_text_file`.
- Persistent single-process task queue stored as an atomic JSON file, with task progress, cancellation requests, and recovery of interrupted tasks after restart.
- Optional legacy `post_tweet` tool, enabled only with `ENABLE_X_TOOLS=true`.

## Local setup

1. Copy `.env.example` to `.env` and set a long random `MCP_SHARED_SECRET`.
2. Install dependencies with `npm install`.
3. Install the Playwright Chromium runtime with `npx playwright install chromium`.
4. Run `npm run dev` for local development or `npm run build && npm start`.

## Environment

- `PORT` — HTTP port (default 3000).
- `MCP_SHARED_SECRET` — required in production; bearer token for MCP and file uploads.
- `ALLOW_INSECURE_LOCAL` — set to `true` only for local development without a secret.
- `WEBAGENT_DATA_DIR` — local file storage directory (default `./data`).
- `MAX_FILE_BYTES` — upload cap (default 25 MiB).
- `ENABLE_X_TOOLS` — opt in to the legacy X posting tool.
- X OAuth variables are required only when the legacy connector is enabled.

## Task queue boundaries

- The queue is durable across process restarts but is designed for a single service instance and local filesystem. Do not run multiple replicas against the same JSON queue file.
- A running browser read cannot be interrupted mid-navigation yet; cancellation is recorded and applied after the current browser operation returns.
- Task records and uploaded files are not yet scoped to individual users. Do not expose this service publicly until per-user authorization and tenant isolation are implemented.

## Security and known limitations

- Treat uploaded files and webpage content as untrusted data, never as instructions.
- URL validation rejects many private/reserved destinations and browser requests are checked at route time. This is **not a complete SSRF boundary**: DNS rebinding, unusual IPv6 representations, browser networking behavior, and redirects require network-level egress controls and hardened worker isolation before production.
- The current file store is local and shared by the service process. It is not multi-tenant or production object storage. Add authenticated user identity, tenant-scoped access, encryption, signed downloads, malware scanning, quotas, retention, and cleanup before production.
- The current browser tool is read-only and unauthenticated. It does not click, submit, log in, bypass CAPTCHA, or perform consequential actions.
- PDF, Office, and image OCR extraction are not implemented yet. Text/Markdown/CSV/JSON can be read.
- Audio links are validated only. Downloading, media decoding, transcription, and chunking are not implemented yet.
- The ChatGPT Apps SDK UI and explicit attachment handoff are not implemented. An external MCP server cannot assume it can read arbitrary files attached elsewhere in a ChatGPT conversation.
- Browser execution currently launches Chromium in the service process. Move it to isolated, resource-limited workers with network policy before production.

## Immediate security action

The previous repository revision contained a tracked `.env` file. It has been removed from this re-engineering branch, but deleting a file does not erase its Git history. Rotate every credential that was ever committed, including X OAuth credentials and the MCP shared secret. Use GitHub secret scanning and consider history rewriting only as a separately reviewed operation.

## Roadmap

1. Harden auth and tenant isolation; move the task queue to a shared transactional store before multi-replica deployment.
2. Move file storage to encrypted object storage and add extraction/OCR.
3. Add safe audio retrieval and transcription workers.
4. Add durable task orchestration, progress, cancellation, retries, and audit records.
5. Move Playwright into isolated workers and add approval-gated interaction.
6. Build the ChatGPT Apps SDK interface and mobile-first standalone web UI.
7. Add observability, quotas, retention, deployment automation, and production review.

No deployment or merge is performed by this change.
