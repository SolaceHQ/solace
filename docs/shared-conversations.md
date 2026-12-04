# Investigate a shared OpenHands conversation (experimental)

Anyone with the share link of a **publicly shared** OpenHands Cloud conversation can investigate it at
`/app/shared`: no OpenHands API key, and nothing for the agent's owner to install.

## Source

OpenHands Cloud documents public, unauthenticated sharing endpoints (OpenAPI tag `Sharing`, no security
requirement) in `openapi/openhands-cloud.json` of the OpenHands/docs repository, checked 2026-12-04:

| Endpoint | Used for |
|---|---|
| `GET /api/shared-conversations?ids=<id>` | Title, model, repository, branch, created/updated times. `null` when the conversation is not publicly shared. |
| `GET /api/shared-events/search?conversation_id=<id>&limit=100&sort_order=TIMESTAMP&page_id=…` | The events, oldest first, in pages of at most 100. Same event schema as the authenticated events API. |
| `GET /api/shared-events/count?conversation_id=<id>` | Only when Solace stops early, to say how many events exist. |

Only conversations whose owner turned on **Public Share** (Personal Workspace) can be read. Organisation
shares ("Share with Org users") and private conversations cannot. There is no endpoint that lists public
conversations: Solace only reads a conversation whose link it is given.

The shared metadata does **not** include the conversation's execution status, so the outcome is inferred
from the events, and every report says so. Not yet verified against a live shared conversation; the
fixtures in `src/lib/agents/sharedFixtures.ts` are constructed from the documented schema.

## Pipeline

`parseSharedConversationUrl` → `buildSharedReport` (`src/lib/agents/sharedReport.ts`):

1. Accepts only `https://app.all-hands.dev/canvas/shared/conversations/<id>` (or `/shared/conversations/<id>`);
   the id must match `[A-Za-z0-9_-]{8,100}`. Private links get a specific explanation.
2. Reads the metadata and up to 500 events: 10 s per request, 40 s in total, 5 MB per response,
   no redirects followed, no credentials sent.
3. Redacts every string in the events, and the title, with the server's redaction patterns
   (`src/lib/ingest/redact.ts`) **before** the existing pipeline (`reconstructConversation`) runs.
4. Adds source limitations (public share, retrieval time, no execution status, redaction, incompleteness)
   and `report.source` (link, retrieval time, events read and total, redacted values).
5. Stores the report as an investigation with `source = 'openhands-shared'` and no agent. Raw events,
   the owner's user id and the sandbox id are never stored.

## Limits

- Per client: 20 per 15 minutes (when clients can be told apart); per workspace: 15 per 15 minutes.
- Per workspace per day: `SOLACE_SHARED_IMPORTS_PER_WORKSPACE_DAY` (default 30); everywhere per day:
  `SOLACE_SHARED_IMPORTS_PER_DAY` (default 500). Both count stored rows, so they hold across instances.
- Cloudflare Turnstile, when configured (as for connecting an agent).

Failures (not shared, OpenHands unavailable or rate limiting, unexpected responses) come back to the form
with a plain explanation; nothing is stored and no workspace is created.
