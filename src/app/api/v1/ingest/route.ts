import { handleIngest } from "@/lib/ingest/service";

/**
 * SDK ingestion (solace.ingest.v1): write-only, authenticated by a workspace ingestion key.
 * Off unless SOLACE_INGEST_ENABLED=1, and then only for invited workspaces. See docs/ingestion.md.
 */
export async function POST(req: Request) {
  try {
    return await handleIngest(req);
  } catch (e) {
    console.error("[ingest] unexpected error", e instanceof Error ? e.name : "unknown");
    return Response.json({ error: { code: "INTERNAL", message: "Unexpected server error." } }, { status: 500, headers: { "cache-control": "no-store", "retry-after": "5" } });
  }
}
