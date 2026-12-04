"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path (some in-app mobile browsers block the Clipboard API).
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function ContractAddress({ address }: { address: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function onCopy() {
    const ok = await copyText(address);
    setState(ok ? "copied" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <div className="mt-8 max-w-[560px]" data-testid="contract-address">
      <p className="text-[12px] font-medium uppercase tracking-[0.08em] text-ink-3">Contract address</p>
      <div className="mt-2 flex items-center gap-2 rounded-lg border border-line-strong bg-surface-2 py-1.5 pl-3.5 pr-1.5">
        <code className="min-w-0 flex-1 break-all font-mono text-[13.5px] leading-snug text-ink sm:text-[14px]" data-testid="contract-address-value">
          {address}
        </code>
        <button
          type="button"
          onClick={onCopy}
          aria-label={state === "copied" ? "Contract address copied" : "Copy contract address"}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[13px] font-medium text-ink-2 hover:border-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ring"
          data-testid="copy-contract-address"
        >
          {state === "copied" ? (
            <Check className="size-4 text-accent-text" strokeWidth={2} aria-hidden />
          ) : (
            <Copy className="size-4" strokeWidth={1.75} aria-hidden />
          )}
          <span aria-hidden className={state === "copied" ? "text-accent-text" : undefined}>
            {state === "copied" ? "Copied!" : state === "failed" ? "Copy failed" : "Copy"}
          </span>
        </button>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? "Copied!" : state === "failed" ? "Copy failed. Select the address to copy it." : ""}
      </p>
    </div>
  );
}
