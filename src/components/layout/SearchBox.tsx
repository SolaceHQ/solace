"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { classifyQuery } from "@/lib/validation";
import { hrefAddress, hrefBlock, hrefTx, useNetwork } from "@/lib/client/network";
import { cx } from "@/components/ui/primitives";

/** Global search: tx hash, address or block number. Classification is local; no request is made for invalid input. */
export function SearchBox({ autoFocus, onDone, className, hotkey }: { autoFocus?: boolean; onDone?: () => void; className?: string; hotkey?: boolean }) {
  const router = useRouter();
  const network = useNetwork();
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey]);

  useEffect(() => {
    const onFocusReq = () => ref.current?.focus();
    window.addEventListener("solace:focus-search", onFocusReq);
    return () => window.removeEventListener("solace:focus-search", onFocusReq);
  }, []);

  const submit = () => {
    const c = classifyQuery(q);
    if (!q.trim()) return;
    if (c.kind === "unknown") {
      setErr("Enter a transaction hash (0x + 64 hex), an address (0x + 40 hex) or a block number.");
      return;
    }
    setErr(null);
    setQ("");
    onDone?.();
    ref.current?.blur();
    router.push(c.kind === "tx" ? hrefTx(c.value, network) : c.kind === "address" ? hrefAddress(c.value, network) : hrefBlock(c.value, network));
  };

  return (
    <form
      role="search"
      className={cx("relative w-full", className)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="global-search" className="sr-only">
        Search transactions, addresses or blocks
      </label>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" strokeWidth={1.75} aria-hidden />
      <input
        id="global-search"
        ref={ref}
        autoFocus={autoFocus}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          if (err) setErr(null);
        }}
        placeholder="Search transaction hash, address or block…"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={!!err}
        aria-describedby={err ? "global-search-err" : undefined}
        className="h-10 w-full rounded-lg border border-line-strong bg-surface pl-9 pr-10 text-sm text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
      />
      {hotkey && (
        <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 font-mono text-[11px] text-ink-3 sm:block">/</kbd>
      )}
      {err && (
        <p id="global-search-err" role="alert" className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-danger/20 bg-surface px-3 py-2 text-[12.5px] text-danger shadow-sm">
          {err}
        </p>
      )}
    </form>
  );
}
