import "server-only";
import { ALLOWED_FEEDS } from "../directory";
import { safeText } from "@/lib/agents/adapters/spans";

/**
 * Public agent feeds: the lines an agent publishes about its own runs. Only URLs listed in the public
 * agent directory are fetched (never a user-supplied URL), with a timeout, a size cap, no redirects
 * followed, and a short cache. The content is the agent's own account of what it did: self-reported.
 */
const MAX_BYTES = 64_000;
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: FeedResult }>();

export type FeedResult = { ok: true; lines: string[]; fetchedAt: string } | { ok: false; detail: string };

export async function readFeed(url: string, fetcher: typeof fetch = fetch): Promise<FeedResult> {
  if (!ALLOWED_FEEDS.has(url)) return { ok: false, detail: "This feed is not in the public agent directory." };
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: FeedResult;
  try {
    const res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" }, cache: "no-store" });
    if (!res.ok) value = { ok: false, detail: `The feed answered HTTP ${res.status}.` };
    else {
      const text = await readCapped(res, MAX_BYTES);
      if (text === null) value = { ok: false, detail: "The feed is larger than Solace reads (64 KB)." };
      else {
        const doc = JSON.parse(text) as unknown;
        const raw = Array.isArray(doc) ? doc : Array.isArray((doc as { moves?: unknown }).moves) ? (doc as { moves: unknown[] }).moves : null;
        value = raw
          ? { ok: true, lines: raw.slice(0, 100).map((l) => safeText(typeof l === "string" ? l : JSON.stringify(l), 500)).filter((l): l is string => !!l), fetchedAt: new Date().toISOString() }
          : { ok: false, detail: "The feed's format is not one Solace reads (a JSON list of lines, or { moves: [...] })." };
      }
    }
  } catch (e) {
    value = { ok: false, detail: e instanceof SyntaxError ? "The feed is not valid JSON." : "The feed could not be reached." };
  }
  cache.set(url, { at: Date.now(), value });
  return value;
}

/** Read at most `max` bytes of the body; null when it is larger (the rest is never downloaded). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export const resetFeedCacheForTests = () => cache.clear();
