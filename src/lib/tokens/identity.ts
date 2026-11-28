/**
 * Token identity: is this contract an official Robinhood Chain token, and does it
 * imitate one? Pure and deterministic; all inputs come from the official sources
 * (Robinhood docs, the Robinhood asset registry) and on-chain reads.
 *
 * Rule from Robinhood's Token Contracts page: "a token with a matching name/ticker but a
 * different contract address is not a Robinhood Stock Token." Identity is therefore decided
 * by contract address only. Self-reported symbol/name never make a token official.
 */
import type { Hex } from "@/lib/reconstruct/types";

export type OfficialSource = "robinhood-docs" | "robinhood-registry" | "robinhood-registry-snapshot";

export interface OfficialToken {
  address: Hex;
  symbol: string;
  name: string;
  kind: "core" | "stock-token";
  source: OfficialSource;
  /** Registry uid (stock tokens). Must equal the contract's on-chain uid(). */
  registryId: string | null;
  status: "active" | "inactive" | null;
  /** Shares per token (18-dp decimal string) as published by the registry, when present. */
  multiplier: string | null;
  sourceUrl: string;
}

export interface IdentityCheck {
  id: "address-in-official-list" | "onchain-uid" | "onchain-symbol" | "registry-status";
  ok: boolean | null; // null = could not be evaluated
  detail: string;
}

export type RiskLevel = "high" | "medium" | "notice";

export interface LookalikeMatch {
  official: { address: Hex; symbol: string; name: string };
  reason: "same-symbol" | "confusable-symbol" | "same-name" | "contains-symbol";
  level: RiskLevel;
}

export interface TokenIdentity {
  status: "official" | "unverified" | "impersonation-risk";
  /** Present when status is official. */
  official: OfficialToken | null;
  checks: IdentityCheck[];
  risk: { level: RiskLevel; summary: string; matches: LookalikeMatch[]; brandingClaim: boolean } | null;
}

// ---------- normalisation ----------

/**
 * Characters commonly used to imitate Latin letters (Cyrillic, Greek, fullwidth handled by NFKC).
 * A deliberately small, explicit table: each entry is a visual homoglyph of an ASCII letter.
 */
const CONFUSABLES: Record<string, string> = {
  а: "a", в: "b", с: "c", е: "e", һ: "h", і: "i", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", ѕ: "s", т: "t", у: "y", х: "x", ԁ: "d", ԛ: "q", ԝ: "w",
  α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ζ: "z", μ: "u",
};
const INVISIBLE = /[​-‏⁠-⁤﻿­͏᠎]/g;

/** Plain comparison key: NFKC, invisible characters removed, case-folded. */
export function symbolKey(s: string): string {
  return s.normalize("NFKC").replace(INVISIBLE, "").trim().toLowerCase();
}

/** Visual skeleton: symbolKey plus homoglyph folding and separator removal. */
export function skeleton(s: string): string {
  return [...symbolKey(s)]
    .map((c) => CONFUSABLES[c] ?? c)
    .join("")
    .replace(/[\s._\-·•]/g, "");
}

const nameKey = (s: string) => symbolKey(s).replace(/[^a-z0-9]+/g, " ").trim();

// ---------- index of official tokens ----------

export interface OfficialIndex {
  byAddress: Map<string, OfficialToken>;
  bySymbolKey: Map<string, OfficialToken[]>;
  bySkeleton: Map<string, OfficialToken[]>;
  byName: Map<string, OfficialToken[]>;
  /** Symbols long enough to be matched as substrings without excessive false positives. */
  containable: { skel: string; token: OfficialToken }[];
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);

export function buildIndex(tokens: OfficialToken[]): OfficialIndex {
  const idx: OfficialIndex = { byAddress: new Map(), bySymbolKey: new Map(), bySkeleton: new Map(), byName: new Map(), containable: [] };
  for (const t of tokens) {
    idx.byAddress.set(t.address.toLowerCase(), t);
    push(idx.bySymbolKey, symbolKey(t.symbol), t);
    push(idx.bySkeleton, skeleton(t.symbol), t);
    push(idx.byName, nameKey(t.name), t);
    // Very short tickers (e.g. "P", "F", "GE") appear inside countless unrelated symbols.
    if (skeleton(t.symbol).length >= 4) idx.containable.push({ skel: skeleton(t.symbol), token: t });
  }
  return idx;
}

// ---------- classification ----------

export interface OnchainFacts {
  symbol: string | null;
  name: string | null;
  /** Result of uid() (stock tokens); undefined when not queried, null when the call failed. */
  uid?: string | null;
}

const ROBINHOOD_BRAND = /robin\s*hood/i;

export function classifyToken(address: Hex, facts: OnchainFacts, idx: OfficialIndex): TokenIdentity {
  const addr = address.toLowerCase();
  const official = idx.byAddress.get(addr);

  if (official) {
    const checks: IdentityCheck[] = [
      {
        id: "address-in-official-list",
        ok: true,
        detail: `Contract address is listed by ${official.source === "robinhood-docs" ? "Robinhood's Token Contracts documentation" : official.source === "robinhood-registry" ? "Robinhood's official asset registry" : "a dated snapshot of Robinhood's official asset registry"}.`,
      },
    ];
    if (official.registryId) {
      checks.push(
        facts.uid === undefined || facts.uid === null
          ? { id: "onchain-uid", ok: null, detail: "On-chain uid() could not be read, so the registry id was not cross-checked." }
          : facts.uid.toLowerCase() === official.registryId.toLowerCase()
            ? { id: "onchain-uid", ok: true, detail: "On-chain uid() matches the registry id." }
            : { id: "onchain-uid", ok: false, detail: `On-chain uid() ${facts.uid} does not match registry id ${official.registryId}.` },
      );
    }
    checks.push(
      facts.symbol === null
        ? { id: "onchain-symbol", ok: null, detail: "On-chain symbol() could not be read." }
        : symbolKey(facts.symbol) === symbolKey(official.symbol)
          ? { id: "onchain-symbol", ok: true, detail: `On-chain symbol() "${facts.symbol}" matches the official symbol.` }
          : { id: "onchain-symbol", ok: false, detail: `On-chain symbol() "${facts.symbol}" differs from the official symbol "${official.symbol}".` },
    );
    if (official.status) {
      checks.push({
        id: "registry-status",
        ok: official.status === "active",
        detail: official.status === "active" ? "Registry status: active." : "Registry status: inactive. The token is official but no longer active.",
      });
    }
    return { status: "official", official, checks, risk: null };
  }

  // Not an official address: look for imitation of an official token.
  const matches: LookalikeMatch[] = [];
  const seen = new Set<string>();
  const add = (t: OfficialToken, reason: LookalikeMatch["reason"], level: RiskLevel) => {
    const k = `${t.address}|${reason}`;
    if (seen.has(k) || matches.some((m) => m.official.address === t.address && rank(m.level) >= rank(level))) return;
    seen.add(k);
    matches.push({ official: { address: t.address, symbol: t.symbol, name: t.name }, reason, level });
  };

  if (facts.symbol) {
    const key = symbolKey(facts.symbol);
    const skel = skeleton(facts.symbol);
    for (const t of idx.bySymbolKey.get(key) ?? []) add(t, "same-symbol", "high");
    for (const t of idx.bySkeleton.get(skel) ?? []) if (symbolKey(t.symbol) !== key) add(t, "confusable-symbol", "high");
    if (!matches.length && skel.length > 0) {
      for (const { skel: s, token } of idx.containable) if (skel !== s && skel.includes(s)) add(token, "contains-symbol", "notice");
    }
  }
  if (facts.name) {
    for (const t of idx.byName.get(nameKey(facts.name)) ?? []) add(t, "same-name", "high");
  }
  const brandingClaim = !!(facts.name && ROBINHOOD_BRAND.test(facts.name.normalize("NFKC"))) || !!(facts.symbol && ROBINHOOD_BRAND.test(facts.symbol.normalize("NFKC")));

  if (!matches.length && !brandingClaim) return { status: "unverified", official: null, checks: [], risk: null };

  matches.sort((a, b) => rank(b.level) - rank(a.level));
  let level: RiskLevel = matches[0]?.level ?? "notice";
  if (brandingClaim && rank(level) < rank("medium")) level = "medium";
  return {
    status: "impersonation-risk",
    official: null,
    checks: [],
    risk: { level, summary: riskSummary(facts, matches, brandingClaim, level), matches: matches.slice(0, 5), brandingClaim },
  };
}

function rank(l: RiskLevel) {
  return l === "high" ? 3 : l === "medium" ? 2 : 1;
}

function riskSummary(facts: OnchainFacts, matches: LookalikeMatch[], branding: boolean, level: RiskLevel): string {
  const m = matches[0];
  const self = facts.symbol ? `"${facts.symbol}"` : "This token";
  if (m && level === "high") {
    const what = m.reason === "same-name" ? `the name "${m.official.name}"` : m.reason === "confusable-symbol" ? `a look-alike of the symbol ${m.official.symbol}` : `the symbol ${m.official.symbol}`;
    return `${self} uses ${what} of an official Robinhood Chain token but is a different contract. A matching ticker or name at a different address is not the official token.`;
  }
  if (branding) return `${self} references Robinhood in its name or symbol but is not an official Robinhood token.`;
  return `${self} contains the symbol ${m!.official.symbol} of an official token. This is common for wrappers, receipts and LP tokens, but it is not the official token.`;
}
