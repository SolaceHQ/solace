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
  reload: () => void;
}

export async function apiGet<T>(url: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { signal, headers: { accept: "application/json" } });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw { code: "NETWORK", message: "Could not reach the Solace API. Check your connection.", status: 0 } satisfies ApiFailure;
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
  const [state, setState] = useState<{ data: T | null; error: ApiFailure | null; url: string | null; doneKey: string | null }>({
    data: null,
    error: null,
    url,
    doneKey: null,
  });
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const key = url ? `${url}#${tick}` : null;

  // Reset synchronously when the URL changes (render-phase update pattern), so stale data never shows for a new entity.
  if (state.url !== url) setState({ data: null, error: null, url, doneKey: null });

  useEffect(() => {
    if (!url || !key) return;
    const ctrl = new AbortController();
    apiGet<T>(url, ctrl.signal)
      .then((data) => setState((s) => (s.url === url ? { data, error: null, url, doneKey: key } : s)))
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
    reload,
  };
}
