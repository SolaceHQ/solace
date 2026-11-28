import { z } from "zod";
import { NETWORK_IDS, DEFAULT_NETWORK, type NetworkId } from "@/config/chains";

export const txHashSchema = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Expected a 32-byte transaction hash (0x + 64 hex chars).")
  .transform((s) => s.toLowerCase() as `0x${string}`);

export const addressSchema = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Expected a 20-byte address (0x + 40 hex chars).")
  .transform((s) => s.toLowerCase() as `0x${string}`);

export const blockIdSchema = z.union([
  z.literal("latest"),
  z
    .string()
    .trim()
    .regex(/^\d{1,12}$/, "Expected a block number.")
    .transform((s) => Number(s)),
]);

export const networkSchema = z
  .enum(NETWORK_IDS as [NetworkId, ...NetworkId[]])
  .default(DEFAULT_NETWORK);

export type SearchKind = "tx" | "address" | "block" | "unknown";

/** Classify a free-text query without any network calls. */
export function classifyQuery(raw: string): { kind: SearchKind; value: string } {
  const q = raw.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(q)) return { kind: "tx", value: q.toLowerCase() };
  if (/^0x[0-9a-fA-F]{40}$/.test(q)) return { kind: "address", value: q.toLowerCase() };
  const n = q.replace(/[,_\s]/g, "").replace(/^#/, "");
  if (/^\d{1,12}$/.test(n)) return { kind: "block", value: String(Number(n)) };
  return { kind: "unknown", value: q };
}
