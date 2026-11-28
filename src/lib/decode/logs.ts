import { decodeEventLog, decodeFunctionData } from "viem";
import { lookupEvent, lookupFunction } from "./signatures";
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
  };
  if (topics.length === 0) return base;
  const known = lookupEvent(topics[0], topics.length);
  if (!known) return base;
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
  }
  return base;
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
