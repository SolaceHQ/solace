/** Formatting helpers shared by server reconstruction and UI. Pure. */
export function formatUnitsStr(raw: string, decimals: number): string {
  const neg = raw.startsWith("-");
  const digits = (neg ? raw.slice(1) : raw).replace(/^0+/, "") || "0";
  if (decimals === 0) return (neg ? "-" : "") + digits;
  const padded = digits.padStart(decimals + 1, "0");
  const int = padded.slice(0, padded.length - decimals);
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, "");
  return (neg ? "-" : "") + int + (frac ? `.${frac}` : "");
}

/** Human display with grouping and bounded precision; exact value stays available elsewhere. */
export function formatAmount(raw: string, decimals: number | null, maxFrac = 6): string {
  if (decimals === null) return `${groupInt(raw)} raw`;
  const full = formatUnitsStr(raw, decimals);
  const neg = full.startsWith("-");
  const [i, f = ""] = (neg ? full.slice(1) : full).split(".");
  let frac = f.slice(0, maxFrac).replace(/0+$/, "");
  if (!frac && f && i === "0") {
    // keep tiny values visible instead of rendering 0
    const firstNz = f.search(/[1-9]/);
    frac = f.slice(0, Math.min(f.length, firstNz + 3)).replace(/0+$/, "");
  }
  return `${neg ? "-" : ""}${groupInt(i)}${frac ? `.${frac}` : ""}`;
}

function groupInt(i: string): string {
  const neg = i.startsWith("-");
  const s = neg ? i.slice(1) : i;
  return (neg ? "-" : "") + s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export const MAX_UINT256 = (2n ** 256n - 1n).toString();

export function shortHex(h: string, head = 6, tail = 4): string {
  if (!h || h.length <= head + tail + 2) return h;
  return `${h.slice(0, head)}…${h.slice(-tail)}`;
}

export function timeAgo(unixSeconds: number, now = Date.now()): string {
  const s = Math.max(0, Math.round(now / 1000 - unixSeconds));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Approximate length of a time span, for scan coverage ("about 2.1 hours"). */
export function formatSpan(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 90 * 60) return `about ${Math.max(1, Math.round(s / 60))} minute${Math.round(s / 60) === 1 ? "" : "s"}`;
  if (s < 48 * 3600) return `about ${(s / 3600).toFixed(1).replace(/\.0$/, "")} hours`;
  return `about ${Math.round(s / 86400)} days`;
}

export function formatUtc(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}
