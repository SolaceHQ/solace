import { DataSourceError } from "@/lib/chain/errors";

/**
 * Historical log scans that survive slow or picky RPCs: a range that times out, or that the RPC says is
 * too large, is split in half and each half retried, down to a minimum span and within a retry allowance
 * shared by the whole investigation. Ranges that still cannot be read are returned as gaps next to the
 * logs that were read, so callers can keep partial evidence and say exactly what is missing.
 *
 * Retries never bypass the RPC client's own protections: every query still goes through it, so its rate
 * limiting, 429 backoff, per-request call cap and end-to-end deadline apply unchanged. A rate limit, the
 * call cap or the deadline is never answered with more queries: the range becomes a gap at once.
 */

export interface LogGap {
  fromBlock: number;
  toBlock: number;
  /** Fixed, public wording: never upstream error text. */
  reason: string;
}

export interface ScanOptions {
  /** Blocks per query before any split (the RPC's own limit for address-filtered logs). */
  span: number;
  /** A range this small or smaller is not split further. */
  minSpan: number;
  /** Extra queries the splits may use, shared across scans (mutated). A split costs 2. */
  budget: { left: number };
  /** Time left before the investigation's deadline (Infinity when none). */
  remainingMs: () => number;
  /** Below this many ms left, no new query is started. */
  minAttemptMs?: number;
}

export interface ScanResult<T> {
  items: T[];
  gaps: LogGap[];
  queries: number;
  splits: number;
}

const SPLITTABLE = new Set(["TIMEOUT", "RANGE_TOO_LARGE"]);

export async function scanLogRange<T>(query: (lo: number, hi: number) => Promise<T[]>, fromBlock: number, toBlock: number, o: ScanOptions): Promise<ScanResult<T>> {
  const minAttempt = o.minAttemptMs ?? 250;
  const out: ScanResult<T> = { items: [], gaps: [], queries: 0, splits: 0 };
  const run = async (lo: number, hi: number): Promise<void> => {
    if (o.remainingMs() < minAttempt) return void out.gaps.push({ fromBlock: lo, toBlock: hi, reason: "the investigation's time limit was reached before this range was read" });
    try {
      out.queries++;
      out.items.push(...(await query(lo, hi)));
    } catch (e) {
      const code = e instanceof DataSourceError ? e.code : null;
      // The RPC client reports the investigation's own deadline as TIMEOUT too: with no time left it is the deadline.
      const deadline = code === "TIMEOUT" && o.remainingMs() < minAttempt;
      const splittable = !deadline && code !== null && SPLITTABLE.has(code);
      const size = hi - lo + 1;
      if (splittable && size > o.minSpan && o.budget.left >= 2) {
        o.budget.left -= 2;
        out.splits++;
        const mid = lo + Math.floor((hi - lo) / 2);
        await run(lo, mid);
        await run(mid + 1, hi);
        return;
      }
      out.gaps.push({ fromBlock: lo, toBlock: hi, reason: reasonOf(e, code, deadline, splittable, size <= o.minSpan, o.minSpan) });
    }
  };
  for (let lo = fromBlock; lo <= toBlock; lo += o.span) await run(lo, Math.min(toBlock, lo + o.span - 1));
  // Adjacent gaps with the same reason read as one range.
  out.gaps = out.gaps.reduce<LogGap[]>((acc, g) => {
    const last = acc[acc.length - 1];
    if (last && last.toBlock + 1 === g.fromBlock && last.reason === g.reason) last.toBlock = g.toBlock;
    else acc.push({ ...g });
    return acc;
  }, []);
  return out;
}

function reasonOf(e: unknown, code: string | null, deadline: boolean, splittable: boolean, atMin: boolean, minSpan: number): string {
  if (deadline) return "the investigation's time limit was reached";
  const what = code === "TIMEOUT" ? "the RPC timed out" : "the RPC refused the range as too large";
  if (splittable && atMin) return `${what}, also on the smallest range Solace retries (${minSpan.toLocaleString("en-US")} blocks)`;
  if (splittable) return `${what} and the investigation's allowance for smaller-range retries was used up`;
  if (code === "RATE_LIMITED") return "the RPC's rate limit was still reached after backing off";
  if (code === "REQUEST_TOO_EXPENSIVE") return "the investigation reached its limit of upstream queries";
  return e instanceof DataSourceError ? e.message.replace(/\.$/, "") : "the RPC request failed";
}

/** "blocks 1,000–2,000 and 5,000–6,000" */
export function describeGaps(gaps: LogGap[]): string {
  const r = gaps.map((g) => `${g.fromBlock.toLocaleString("en-US")}–${g.toBlock.toLocaleString("en-US")}`);
  return `block${gaps.length === 1 && gaps[0].fromBlock === gaps[0].toBlock ? "" : "s"} ${r.length > 3 ? `${r.slice(0, 3).join(", ")} and ${r.length - 3} more ranges` : r.join(", ").replace(/, ([^,]*)$/, " and $1")}`;
}
