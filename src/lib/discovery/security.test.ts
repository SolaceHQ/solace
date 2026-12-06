import { describe, expect, it } from "vitest";
import { identify, ERC8004_IDENTITY_REGISTRY } from "./identify";
import { ALLOWED_FEEDS } from "./directory";
import { readFeed, resetFeedCacheForTests } from "./sources/feed";
import { decodeDataUri } from "./sources/erc8004";
import { investigateFile } from "./investigate";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IMPORT_MAX_BYTES } from "@/lib/agents/importFile";

/** Hostile inputs: outbound requests, identity resolution and uploaded files. */
const FEED = [...ALLOWED_FEEDS][0];

describe("outbound requests", () => {
  it("never fetches a URL outside the directory, whatever the user types", async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response("[]");
    }) as typeof fetch;
    for (const u of ["https://evil.example/moves.json", "http://169.254.169.254/latest/meta-data/", `${FEED}?x=1`, FEED.replace("https", "http")])
      expect(await readFeed(u, fetcher)).toMatchObject({ ok: false });
    expect(calls).toBe(0);
    for (const q of ["https://evil.example/address/0xF965596B6b9e76Ec08c2DD2147AC88f72E9eBA4a", "http://127.0.0.1:8080/", "file:///etc/passwd"]) expect(identify(q).kind).toMatch(/unrecognised|unsupported/);
  });

  it("does not follow redirects and stops reading a feed past 64 KB", async () => {
    resetFeedCacheForTests();
    let init: RequestInit | undefined;
    const redirect = (async (_: unknown, i?: RequestInit) => {
      init = i;
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    }) as typeof fetch;
    expect(await readFeed(FEED, redirect)).toMatchObject({ ok: false, detail: "The feed answered HTTP 302." });
    expect(init?.redirect).toBe("manual");

    resetFeedCacheForTests();
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(16_384).fill(32));
        if (pulled > 10_000) c.close();
      },
    });
    const big = (async () => new Response(endless)) as typeof fetch;
    expect(await readFeed(FEED, big)).toMatchObject({ ok: false, detail: expect.stringMatching(/larger than/) });
    expect(pulled).toBeLessThan(10);
    resetFeedCacheForTests();
  });
});

describe("identity resolution", () => {
  it("reads only the official ERC-8004 registry: another contract could claim anything", () => {
    expect(identify(`eip155:4663:${ERC8004_IDENTITY_REGISTRY}:26287`).kind).toBe("erc8004-agent");
    const fake = identify("eip155:4663:0x1111111111111111111111111111111111111111:26287");
    expect(fake.kind).toBe("unsupported");
    expect(fake.kind === "unsupported" && fake.reason).toMatch(/not a known ERC-8004 Identity Registry/);
    // The mainnet address on testnet is not the testnet registry.
    expect(identify(`eip155:46630:${ERC8004_IDENTITY_REGISTRY}:1`).kind).toBe("unsupported");
  });

  it("does not parse an oversized inline registration file", () => {
    expect(decodeDataUri(`data:application/json,${encodeURIComponent('{"name":"ok"}')}`)).toEqual({ name: "ok" });
    expect(() => decodeDataUri(`data:application/json;base64,${"A".repeat(300_000)}`)).toThrow(/larger than 256 KB/);
  });
});

describe("uploaded files", () => {
  it("the upload limit fits under Vercel's 4.5 MB request body limit, and the browser checks the same limit", () => {
    expect(IMPORT_MAX_BYTES).toBeLessThan(4_500_000);
    expect(readFileSync(join(__dirname, "../../components/workspace/InvestigateForms.tsx"), "utf8")).toContain(`UPLOAD_MAX_BYTES = ${IMPORT_MAX_BYTES.toLocaleString("en-US").replace(/,/g, "_")}`);
    expect(readFileSync(join(__dirname, "../../../next.config.ts"), "utf8")).toContain('bodySizeLimit: "4.5mb"');
  });

  const span = (attrs: string) => `{"resourceSpans":[{"resource":{},"scopeSpans":[{"scope":{"name":"x"},"spans":[{"traceId":"a","spanId":"b","name":"t","startTimeUnixNano":"1","endTimeUnixNano":"2","attributes":${attrs}}]}]}]}`;
  const kind = `{"key":"openinference.span.kind","value":{"stringValue":"TOOL"}}`;

  it("deeply nested attribute values are cut off instead of exhausting the stack", () => {
    const n = 20_000;
    const nested = `${'{"arrayValue":{"values":['.repeat(n)}{"stringValue":"x"}${"]}}".repeat(n)}`;
    const c = investigateFile("deep.json", span(`[${kind},{"key":"input.value","value":${nested}}]`));
    expect(c.executions).toHaveLength(1);
  });

  it("attribute keys such as __proto__ are plain keys", () => {
    const c = investigateFile("proto.json", span(`[{"key":"__proto__","value":{"stringValue":"x"}},${kind},{"key":"tool.name","value":{"stringValue":"lookup"}}]`));
    const step = c.executions[0].report.timeline[0];
    expect(step.type === "tool" && step.tool).toBe("lookup");
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("secrets in a trace are redacted before anything is stored", () => {
    const secret = "sk-ant-api03-" + "a".repeat(40);
    const c = investigateFile("s.json", span(`[${kind},{"key":"tool.name","value":{"stringValue":"call"}},{"key":"input.value","value":{"stringValue":"Authorization: Bearer ${secret}"}}]`));
    expect(JSON.stringify(c)).not.toContain(secret);
  });
});
