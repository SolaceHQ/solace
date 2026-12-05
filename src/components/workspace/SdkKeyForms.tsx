"use client";
import { createContext, useActionState, useContext, useId, useState, type ReactNode } from "react";
import { Copy, KeyRound } from "lucide-react";
import Link from "next/link";
import { createKeyAction, joinSdkAction, rotateKeyAction, type KeyState } from "@/lib/ingest/actions";
import { PendingButton } from "./forms";

/** The new key, shown once with a copy button. It is not stored anywhere readable. */
function NewKey({ state, rotated = false }: { state: KeyState; rotated?: boolean }) {
  const [copied, setCopied] = useState(false);
  if (!state.secret) return null;
  return (
    <div role="status" className="mt-4 rounded-md border border-accent-ring bg-accent-soft p-3" data-testid={rotated ? "rotated-key" : "new-key"}>
      <p className="flex items-center gap-2 text-[14px] font-medium text-accent-text">
        <KeyRound className="size-4 shrink-0" strokeWidth={2} aria-hidden />
        {rotated
          ? <>Rotated &ldquo;{state.label}&rdquo;: the old key is revoked. Copy the new key now: it will not be shown again.</>
          : <>New key for &ldquo;{state.label}&rdquo;. Copy it now: it will not be shown again.</>}
      </p>
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1.5 font-mono text-[13px] text-ink" data-testid="new-key-value">{state.secret}</code>
        <button
          type="button"
          onClick={() => navigator.clipboard?.writeText(state.secret!).then(() => setCopied(true), () => setCopied(false))}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink hover:bg-surface-2"
        >
          <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="mt-2 text-[12.5px] text-ink-2">Set it as <code className="font-mono">SOLACE_INGEST_KEY</code> where your agent runs. It can only add events to this workspace; it cannot read anything.</p>
    </div>
  );
}

export function CreateKeyForm() {
  const [state, action] = useActionState(createKeyAction, {});
  const [label, setLabel] = useState("");
  const id = useId();
  return (
    <form action={action} data-testid="create-key-form">
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">Key name</label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          name="label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={60}
          placeholder="e.g. laptop, CI, staging agent"
          className="h-11 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring"
        />
        <PendingButton pendingLabel="Creating…" className="shrink-0">Create key</PendingButton>
      </div>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger">{state.error}</p>}
      <NewKey state={state} />
    </form>
  );
}

/**
 * Rotation state lives above the key list, not in a row. Rotating revokes the old key, and the server
 * re-render then removes that row's Rotate button; if the state lived in the row, the one-time secret
 * would disappear with it. The provider stays mounted across re-renders, so the new key is shown once
 * here, above the list.
 */
const RotateContext = createContext<((form: FormData) => void) | null>(null);

export function KeyRotation({ children }: { children: ReactNode }) {
  const [state, action] = useActionState(rotateKeyAction, {});
  return (
    <RotateContext.Provider value={action}>
      {state.error && <p role="alert" className="mt-3 text-[13px] text-danger" data-testid="rotate-error">{state.error}</p>}
      <NewKey key={state.secret} state={state} rotated />
      {children}
    </RotateContext.Provider>
  );
}

export function RotateKeyForm({ keyId }: { keyId: string }) {
  const action = useContext(RotateContext);
  if (!action) throw new Error("RotateKeyForm must be rendered inside <KeyRotation>");
  return (
    <form action={action}>
      <input type="hidden" name="keyId" value={keyId} />
      <PendingButton variant="secondary" pendingLabel="Rotating…">Rotate</PendingButton>
    </form>
  );
}

/** Self-serve sign-up: creates the workspace if needed and enables SDK ingestion for it. */
export function JoinSdkForm({ hasWorkspace, turnstileSiteKey }: { hasWorkspace: boolean; turnstileSiteKey: string | null }) {
  const [state, action] = useActionState(joinSdkAction, {});
  const id = useId();
  return (
    <form action={action} data-testid="join-sdk-form" className="mt-3">
      <label htmlFor={id} className="flex items-start gap-2.5 text-[14px] text-ink-2">
        <input id={id} type="checkbox" name="accept" required className="mt-1 size-4 shrink-0 accent-[var(--color-accent,currentColor)]" />
        <span>
          I accept the <Link href="/terms" className="font-medium text-accent-text hover:underline" target="_blank">terms</Link> and the{" "}
          <Link href="/privacy" className="font-medium text-accent-text hover:underline" target="_blank">privacy policy</Link>, including what the SDK sends and how long
          Solace keeps it.
        </span>
      </label>
      {/* Cloudflare Turnstile, only when configured: the widget adds the cf-turnstile-response field. */}
      {turnstileSiteKey && <div className="cf-turnstile mt-3" data-sitekey={turnstileSiteKey} />}
      <PendingButton pendingLabel="Enabling…" className="mt-3">{hasWorkspace ? "Enable SDK ingestion" : "Create a workspace and enable SDK ingestion"}</PendingButton>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger" data-testid="join-error">{state.error}</p>}
    </form>
  );
}
