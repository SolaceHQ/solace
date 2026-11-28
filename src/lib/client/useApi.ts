"use client";
import { useCallback, useEffect, useState } from "react";

export interface ApiFailure {
  code: string;
  message: string;
  status: number;
}

export interface ApiState<T> {
  data: T | null;
  error: ApiFailure | null;
  loading: boolean;
  /** True while refreshing with stale data still shown. */
  refreshing: boolean;
  /** Client time (ms) of the last successful response, or null if none yet. */
  updatedAt: number | null;
  reload: () => void;
}

/** A request that has not answered by then is reported as a timeout instead of loading indefinitely. */
export const CLIENT_TIMEOUT_MS = 30_000;

export async function apiGet<T>(url: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  // Manual combination (AbortSignal.any is missing on older mobile Safari).
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, CLIENT_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
  } catch (e) {
    if (timedOut) throw { code: "TIMEOUT", message: `No response from the Solace API within ${CLIENT_TIMEOUT_MS / 1000} seconds.`, status: 0 } satisfies ApiFailure;
    if ((e as Error).name === "AbortError") throw e;
    throw { code: "NETWORK", message: "Could not reach the Solace API. Check your connection.", status: 0 } satisfies ApiFailure;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code: string; message: string } } | null)?.error;
    throw { code: err?.code ?? "HTTP_ERROR", message: err?.message ?? `Request failed (HTTP ${res.status}).`, status: res.status } satisfies ApiFailure;
  }
  return body as T;
}

/** Fetch JSON from the Solace API with abort, typed errors, and optional polling. */
export function useApi<T>(url: string | null, opts: { pollMs?: number } = {}): ApiState<T> {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null; url: string | null; doneKey: string | null; updatedAt: number | null }>({
    data: null,
    error: null,
    url,
    doneKey: null,
    updatedAt: null,
  });
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const key = url ? `${url}#${tick}` : null;

  // Reset synchronously when the URL changes (render-phase update pattern), so stale data never shows for a new entity.
  if (state.url !== url) setState({ data: null, error: null, url, doneKey: null, updatedAt: null });

  useEffect(() => {
    if (!url || !key) return;
    const ctrl = new AbortController();
    apiGet<T>(url, ctrl.signal)
      .then((data) => setState((s) => (s.url === url ? { data, error: null, url, doneKey: key, updatedAt: Date.now() } : s)))
      .catch((e) => {
        if ((e as Error)?.name === "AbortError") return;
        setState((s) => (s.url === url ? { ...s, error: e as ApiFailure, doneKey: key } : s));
      });
    return () => ctrl.abort();
  }, [url, key]);

  useEffect(() => {
    if (!url || !opts.pollMs) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    }, opts.pollMs);
    return () => clearInterval(id);
  }, [url, opts.pollMs]);

  const pending = !!key && state.doneKey !== key;
  return {
    data: state.data,
    error: pending && !state.data ? null : state.error,
    loading: pending && !state.data,
    refreshing: pending && !!state.data,
    updatedAt: state.updatedAt,
    reload,
  };
}
