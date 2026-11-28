import { decodeAbiParameters, decodeEventLog, decodeFunctionData, parseAbiParameters } from "viem";
import { IDENTIFIED_EVENTS, lookupEvent, lookupFunction } from "./signatures";
import type { CallInfo, DecodedArg, DecodedLog, Hex } from "@/lib/reconstruct/types";

export interface RawLog {
  address: string;
  topics: string[];
  data: string;
  logIndex: string;
}

function stringify(v: unknown): string {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string") return v.toLowerCase().startsWith("0x") ? v.toLowerCase() : v;
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(stringify).join(", ")}]`;
  if (v && typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  return String(v);
}

export function decodeLog(raw: RawLog): DecodedLog {
  const topics = raw.topics.map((t) => t.toLowerCase() as Hex);
  const base: DecodedLog = {
    index: parseInt(raw.logIndex, 16),
    address: raw.address.toLowerCase() as Hex,
    topics,
    data: raw.data.toLowerCase() as Hex,
    event: null,
    args: [],
    identified: null,
  };
  if (topics.length === 0) return base;
  const known = lookupEvent(topics[0], topics.length);
  if (!known) {
    const id = IDENTIFIED_EVENTS[topics[0]];
    if (id) {
      base.identified = id.name;
      base.args = decodeUnambiguous(id.name, topics, base.data) ?? [];
    }
    return base;
  }
  try {
    const decoded = decodeEventLog({
      abi: [known.abi],
      topics: topics as [Hex, ...Hex[]],
      data: base.data,
      strict: true,
    });
    const args = decoded.args as Record<string, unknown>;
    base.event = { key: known.key, label: known.label, name: known.abi.name, family: known.family };
    base.args = known.abi.inputs.map((inp) => ({
      name: inp.name ?? "",
      type: inp.type,
      value: stringify(args[inp.name ?? ""]),
    }));
  } catch {
    // Topic matched but payload does not fit the ABI: leave undecoded rather than guess.
    base.identified = IDENTIFIED_EVENTS[topics[0]]?.name ?? null;
  }
  return base;
}

/**
 * Decode an identified signature only when its layout cannot be ambiguous:
 * no indexed parameters (all in data) or all parameters indexed (static types in topics).
 * Parameter names are unknown, so arguments are named arg0, arg1, ...
 */
export function decodeUnambiguous(signature: string, topics: Hex[], data: Hex): DecodedArg[] | null {
  const m = signature.match(/^\w+\((.*)\)$/);
  if (!m) return null;
  let params;
  try {
    params = m[1] ? parseAbiParameters(m[1]) : [];
  } catch {
    return null;
  }
  const types = params.map((p) => p.type);
  try {
    if (topics.length === 1) {
      const values = types.length ? decodeAbiParameters(params, data) : [];
      return values.map((v, i) => ({ name: `arg${i}`, type: types[i], value: stringify(v) }));
    }
    const dynamic = (t: string) => t === "string" || t === "bytes" || t.endsWith("]") || t.startsWith("(");
    if (topics.length === params.length + 1 && (data === "0x" || data.length <= 2) && !types.some(dynamic)) {
      return params.map((p, i) => ({ name: `arg${i}`, type: p.type, value: stringify(decodeAbiParameters([p], topics[i + 1])[0]) }));
    }
  } catch {
    return null;
  }
  return null;
}

export function argMap(log: DecodedLog): Record<string, string> {
  return Object.fromEntries(log.args.map((a) => [a.name, a.value]));
}

export function decodeCall(input: string): CallInfo {
  const data = (input || "0x").toLowerCase() as Hex;
  if (data.length < 10) {
    return { selector: null, inputSize: Math.max(0, (data.length - 2) / 2), match: null, args: [], provenance: "unavailable" };
  }
  const selector = data.slice(0, 10) as Hex;
  const known = lookupFunction(selector);
  const info: CallInfo = {
    selector,
    inputSize: (data.length - 2) / 2,
    match: null,
    args: [],
    provenance: known ? "inferred" : "unavailable",
  };
  if (!known) return info;
  info.match = { name: known.name, signature: known.signature, label: known.label };
  try {
    const decoded = decodeFunctionData({ abi: [known.abi], data });
    const args = (decoded.args ?? []) as readonly unknown[];
    info.args = known.abi.inputs.map(
      (inp, i): DecodedArg => ({ name: inp.name ?? `arg${i}`, type: inp.type, value: stringify(args[i]) }),
    );
  } catch {
    info.args = [];
  }
  return info;
}
