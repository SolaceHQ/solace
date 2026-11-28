"use client";
/**
 * Local-first persistence for per-user workspace data (saved investigations,
 * recent lookups, preferences). Stored only in this browser. Every access is
 * guarded because storage can be unavailable (private mode, blocked site data).
 */
import { useSyncExternalStore } from "react";
import type { NetworkId } from "@/config/chains";

const PREFIX = "solace.v1.";
const listeners = new Set<() => void>();
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, value);
  } catch {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
  }
  snapshotCache.delete(key);
  listeners.forEach((l) => l());
}

const snapshotCache = new Map<string, { raw: string | null; value: unknown }>();

function getParsed<T>(key: string, fallback: T): T {
  const raw = typeof window === "undefined" ? null : read(key);
  const cached = snapshotCache.get(key);
  if (cached && cached.raw === raw) return cached.value as T;
  let value: T = fallback;
  if (raw) {
    try {
      value = JSON.parse(raw) as T;
    } catch {
      value = fallback;
    }
  }
  snapshotCache.set(key, { raw, value });
  return value;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith(PREFIX)) {
      snapshotCache.clear();
      cb();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useStored<T>(key: string, fallback: T): T {
  return useSyncExternalStore(
    subscribe,
    () => getParsed(key, fallback),
    () => fallback,
  );
}

export function setStored<T>(key: string, value: T) {
  write(key, JSON.stringify(value));
}

export function clearAllStored() {
  for (const k of ["investigations", "history", "prefs"]) write(k, null);
}

// ---------- domain ----------

export type EntityKindRef = "tx" | "address" | "block";

export interface SavedInvestigation {
  id: string;
  kind: EntityKindRef;
  ref: string;
  network: NetworkId;
  title: string;
  summary: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface HistoryItem {
  kind: EntityKindRef;
  ref: string;
  network: NetworkId;
  title: string;
  at: string;
}

export interface Prefs {
  network: NetworkId;
  walletWindows: number;
}

export const DEFAULT_PREFS: Prefs = { network: "mainnet", walletWindows: 2 };
const EMPTY_INV: SavedInvestigation[] = [];
const EMPTY_HIST: HistoryItem[] = [];

export const useInvestigations = () => useStored<SavedInvestigation[]>("investigations", EMPTY_INV);
export const useHistory = () => useStored<HistoryItem[]>("history", EMPTY_HIST);
export const usePrefs = () => useStored<Prefs>("prefs", DEFAULT_PREFS);

function current<T>(key: string, fallback: T): T {
  return getParsed(key, fallback);
}

export function saveInvestigation(input: Omit<SavedInvestigation, "id" | "createdAt" | "updatedAt">): SavedInvestigation {
  const list = current("investigations", EMPTY_INV);
  const now = new Date().toISOString();
  const existing = list.find((i) => i.kind === input.kind && i.ref === input.ref && i.network === input.network);
  const item: SavedInvestigation = existing
    ? { ...existing, ...input, updatedAt: now }
    : { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
  setStored("investigations", [item, ...list.filter((i) => i.id !== item.id)].slice(0, 500));
  return item;
}

export function updateInvestigation(id: string, patch: Partial<Pick<SavedInvestigation, "note" | "title">>) {
  const list = current("investigations", EMPTY_INV);
  setStored(
    "investigations",
    list.map((i) => (i.id === id ? { ...i, ...patch, updatedAt: new Date().toISOString() } : i)),
  );
}

export function deleteInvestigation(id: string) {
  setStored("investigations", current("investigations", EMPTY_INV).filter((i) => i.id !== id));
}

export function findInvestigation(list: SavedInvestigation[], kind: EntityKindRef, ref: string, network: NetworkId) {
  return list.find((i) => i.kind === kind && i.ref === ref && i.network === network);
}

export function recordHistory(item: Omit<HistoryItem, "at">) {
  const list = current("history", EMPTY_HIST);
  const next = [
    { ...item, at: new Date().toISOString() },
    ...list.filter((h) => !(h.kind === item.kind && h.ref === item.ref && h.network === item.network)),
  ].slice(0, 50);
  setStored("history", next);
}

export function clearHistory() {
  setStored("history", []);
}

export function setPrefs(patch: Partial<Prefs>) {
  setStored("prefs", { ...current("prefs", DEFAULT_PREFS), ...patch });
}
