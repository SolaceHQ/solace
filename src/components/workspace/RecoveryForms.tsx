"use client";
import { useActionState, useEffect, useId, useState } from "react";
import { Copy, Link2, ShieldCheck } from "lucide-react";
import { attachBrowserAction, createRecoveryCodeAction, createTransferLinkAction, type AttachState } from "@/lib/workspace/recoveryActions";
import { PendingButton } from "./forms";

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard?.writeText(value).then(() => setCopied(true), () => setCopied(false))}
      className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-medium text-ink hover:bg-surface-2"
    >
      <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Secret({ value, testId }: { value: string; testId: string }) {
  return (
    <div className="mt-2 flex min-w-0 items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1.5 font-mono text-[13px] text-ink" data-testid={testId}>{value}</code>
      <CopyButton value={value} />
    </div>
  );
}

/** Create a single-use transfer link; it is shown once. */
export function TransferLinkForm() {
  const [state, action] = useActionState(createTransferLinkAction, {});
  return (
    <form action={action} data-testid="transfer-link-form">
      <PendingButton variant="secondary" pendingLabel="Creating…">{state.link ? "Create another link" : "Create a transfer link"}</PendingButton>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger">{state.error}</p>}
      {state.link && (
        <div role="status" className="mt-3 rounded-md border border-accent-ring bg-accent-soft p-3">
          <p className="flex items-center gap-2 text-[14px] font-medium text-accent-text">
            <Link2 className="size-4" aria-hidden /> Open this link in the other browser within 15 minutes. It works once.
          </p>
          <Secret value={state.link} testId="transfer-link" />
          <p className="mt-2 text-[12.5px] text-ink-2">Anyone who opens it first gets this workspace. Send it only to yourself, over a channel you trust.</p>
        </div>
      )}
    </form>
  );
}

/** Create (or replace) the recovery code; it is shown once. */
export function RecoveryCodeForm({ hasCode }: { hasCode: boolean }) {
  const [state, action] = useActionState(createRecoveryCodeAction, {});
  return (
    <form action={action} data-testid="recovery-code-form">
      <PendingButton variant="secondary" pendingLabel="Creating…">{hasCode || state.code ? "Replace the recovery code" : "Create a recovery code"}</PendingButton>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger">{state.error}</p>}
      {state.code && (
        <div role="status" className="mt-3 rounded-md border border-accent-ring bg-accent-soft p-3">
          <p className="flex items-center gap-2 text-[14px] font-medium text-accent-text">
            <ShieldCheck className="size-4" aria-hidden /> Save this code somewhere safe now (a password manager). It will not be shown again.
          </p>
          <Secret value={state.code} testId="recovery-code" />
          <p className="mt-2 text-[12.5px] text-ink-2">It attaches one browser, once. Anyone with it gets this workspace. Any earlier code no longer works.</p>
        </div>
      )}
    </form>
  );
}

const inputClass =
  "h-11 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 font-mono text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring";

/**
 * Attach this browser with a transfer link (its token is read from the URL fragment, which browsers
 * never send to the server) or a recovery code. Nothing happens until the visitor confirms.
 */
export function AttachForm({ turnstileSiteKey }: { turnstileSiteKey: string | null }) {
  const [state, action] = useActionState<AttachState, FormData>(attachBrowserAction, {});
  const [link, setLink] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const id = useId();
  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("t");
    if (t) {
      // The fragment exists only in the browser, so it can be read only after hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLink(t);
      // Keep the token out of the address bar and history once it has been read.
      history.replaceState(null, "", window.location.pathname);
    }
  }, []);
  const replace = state.confirmReplace ? (
    <div role="alert" className="mt-3 rounded-md border border-warn bg-warn-soft p-3 text-[13.5px] text-ink">
      This browser already holds another workspace. Attaching replaces it here: you will no longer see it in this browser (it stays for its other
      browsers, or until it expires). Confirm to continue.
      <input type="hidden" name="replace" value="1" />
    </div>
  ) : null;
  const bot = turnstileSiteKey && <div className="cf-turnstile mt-3" data-sitekey={turnstileSiteKey} />;
  const error = state.error && <p role="alert" className="mt-2 text-[13px] text-danger" data-testid="attach-error">{state.error}</p>;

  if (link)
    return (
      <form action={action} data-testid="attach-link-form">
        <input type="hidden" name="kind" value="link" />
        <input type="hidden" name="secret" value={link} />
        <p className="text-[14px] text-ink-2">You opened a transfer link. Attach this browser to the workspace it was created for?</p>
        {replace}
        {bot}
        <PendingButton pendingLabel="Attaching…" className="mt-3">{state.confirmReplace ? "Replace and attach" : "Attach this browser"}</PendingButton>
        {error}
      </form>
    );
  return (
    <form action={action} data-testid="attach-code-form">
      <input type="hidden" name="kind" value="code" />
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">Recovery code</label>
      <input id={id} name="secret" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" className={`mt-1.5 ${inputClass}`} />
      {replace}
      {bot}
      <PendingButton pendingLabel="Checking…" className="mt-3">{state.confirmReplace ? "Replace and attach" : "Attach this browser"}</PendingButton>
      {error}
    </form>
  );
}
