"use client";
import { useActionState, useEffect, useId, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { connectAgentAction, investigateSharedAction, verifyAgentAction, type ConnectState, type SharedState, type VerifyState } from "@/lib/workspace/actions";
import type { Troubleshooting } from "@/lib/workspace/service";

const input = "h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring aria-[invalid=true]:border-danger";
const primary = "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-5 text-[15px] font-medium text-white hover:bg-accent-hover disabled:opacity-60";
const danger = "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-danger px-4 text-[14px] font-medium text-white hover:bg-danger/90 disabled:opacity-60";
const secondary = "inline-flex h-11 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink hover:bg-surface-2 disabled:opacity-60";

export function PendingButton({ children, pendingLabel, variant = "primary", className = "" }: { children: ReactNode; pendingLabel: string; variant?: "primary" | "secondary" | "danger"; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={`${variant === "primary" ? primary : variant === "danger" ? danger : secondary} ${className}`}>
      {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {pending ? pendingLabel : children}
    </button>
  );
}

/**
 * A text field. Controlled, so the value survives React's automatic form reset after a server action
 * returns an error: nothing the user typed (the API key included) has to be entered again, and the key
 * never has to travel back from the server to restore it.
 */
function Field({ label, name, type = "text", error, value, onChange, hint, readOnly, autoComplete, maxLength }: { label: string; name: string; type?: string; error?: string; value: string; onChange: (v: string) => void; hint?: ReactNode; readOnly?: boolean; autoComplete?: string; maxLength?: number }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="block text-[14px] font-medium text-ink">{label}</label>
        {maxLength && (
          <span className={`shrink-0 text-[12px] tabular-nums ${value.length > maxLength ? "text-danger" : "text-ink-3"}`} aria-hidden>
            {value.length}/{maxLength}
          </span>
        )}
      </div>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        autoComplete={autoComplete}
        maxLength={maxLength}
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby={`${id}-d`}
        className={`${input} mt-1.5 min-w-0 text-ellipsis ${readOnly ? "bg-surface-2 text-ink-2" : ""}`}
      />
      <p id={`${id}-d`} className={`mt-1.5 text-[13px] wrap-anywhere ${error ? "text-danger" : "text-ink-3"}`}>{error ?? hint}</p>
    </div>
  );
}

/** Whole seconds since this component mounted; real wall-clock time, nothing estimated. */
function useElapsedSinceMount(): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return elapsed;
}

/**
 * Shown while a connect or verify request is running. It describes what Solace is doing on the server
 * (no fabricated progress: the server does not report stages), with real elapsed time, and says what to
 * expect if OpenHands is slow. The request itself is bounded: each call to OpenHands times out after 15 s.
 */
function VerifyingStatus({ mode, testId }: { mode: "connect" | "verify"; testId: string }) {
  const { pending } = useFormStatus();
  // Mounted only while the request runs, so its clock starts at submission.
  return pending ? <VerifyingPanel mode={mode} testId={testId} /> : null;
}

function VerifyingPanel({ mode, testId }: { mode: "connect" | "verify"; testId: string }) {
  const elapsed = useElapsedSinceMount();
  return (
    <div role="status" aria-live="polite" className="rounded-lg border border-line bg-surface-2 p-3.5 text-[13.5px] text-ink-2" data-testid={testId}>
      <p className="flex items-center gap-2 font-medium text-ink">
        <Loader2 className="size-4 shrink-0 animate-spin text-accent-text" aria-hidden />
        Checking the key with OpenHands Cloud
        <span className="ml-auto shrink-0 font-normal tabular-nums text-ink-3">{elapsed} s</span>
      </p>
      <p className="mt-1.5">
        {mode === "connect" ? "Solace has encrypted the key and is asking OpenHands for the profile that belongs to it. " : "Solace is asking OpenHands for the profile that belongs to the stored key. "}
        This usually takes a few seconds; a rejected key is checked twice (OpenHands accepts two header formats), so it can take longer.
      </p>
      {elapsed >= 10 && <p className="mt-1.5 text-ink">OpenHands is slow to answer. Solace stops waiting after 15 seconds per request and will show what happened.</p>}
    </div>
  );
}

/** OpenHands Cloud connection form. The key is sent once, encrypted at rest, and never shown again. */
export const NAME_MAX = 80;

export function ConnectForm({ defaultBaseUrl, allowCustomUrl, turnstileSiteKey }: { defaultBaseUrl: string; allowCustomUrl: boolean; turnstileSiteKey: string | null }) {
  const [s, act] = useActionState<ConnectState, FormData>(connectAgentAction, {});
  const [name, setName] = useState("OpenHands Cloud");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl);
  return (
    <form action={act} className="min-w-0 space-y-4" noValidate data-testid="connect-form">
      {s.error && <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[14px] text-danger">{s.error}</p>}
      <Field label="Connection name" name="name" value={name} onChange={setName} maxLength={NAME_MAX} error={s.fields?.name} hint="Shown in your workspace." />
      <Field label="OpenHands API key" name="apiKey" type="password" autoComplete="off" value={apiKey} onChange={setApiKey} error={s.fields?.apiKey} hint="Encrypted before it is stored. Solace never displays it again." />
      <Field
        label="Server"
        name="baseUrl"
        value={baseUrl}
        onChange={setBaseUrl}
        readOnly={!allowCustomUrl}
        error={s.fields?.baseUrl}
        hint={allowCustomUrl ? "Local development: an http://localhost address is allowed." : "OpenHands Cloud. Self-hosted servers are not supported yet."}
      />
      {/* Cloudflare Turnstile, only when configured: the widget adds the cf-turnstile-response field. */}
      {turnstileSiteKey && <div className="cf-turnstile" data-sitekey={turnstileSiteKey} />}
      {/* OpenHands rejected or could not check the key: nothing was saved; fix the inputs and retry. */}
      {s.problem && <ConnectProblem problem={s.problem} />}
      <VerifyingStatus mode="connect" testId="connect-progress" />
      <PendingButton pendingLabel="Connecting…">Connect and verify</PendingButton>
    </form>
  );
}

/** Submit a publicly shared OpenHands conversation link. Errors come back to the form; nothing is stored on failure. */
export function SharedConversationForm({ turnstileSiteKey }: { turnstileSiteKey: string | null }) {
  const [s, act] = useActionState<SharedState, FormData>(investigateSharedAction, {});
  const [url, setUrl] = useState(s.url ?? "");
  return (
    <form action={act} className="min-w-0 space-y-4" noValidate data-testid="shared-form">
      {s.error && <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[14px] text-danger" data-testid="shared-error">{s.error}</p>}
      <Field
        label="Shared conversation link"
        name="url"
        type="url"
        autoComplete="off"
        value={url}
        onChange={setUrl}
        error={s.field}
        hint="The Public Share link from OpenHands Cloud: https://app.all-hands.dev/canvas/shared/conversations/…"
      />
      {turnstileSiteKey && <div className="cf-turnstile" data-sitekey={turnstileSiteKey} />}
      <PendingButton pendingLabel="Reading the conversation…">Investigate</PendingButton>
    </form>
  );
}

export function TroubleshootingBox({ problem }: { problem: Troubleshooting }) {
  return (
    <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-4" data-testid="verify-failed">
      <p className="flex items-center gap-2 text-[14.5px] font-semibold text-danger">
        <XCircle className="size-4" aria-hidden /> Verification failed
      </p>
      <p className="mt-1 text-[14px] text-danger">{problem.detail}</p>
      <p className="mt-3 text-[13px] font-medium text-ink">Troubleshooting</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-[13.5px] text-ink-2">
        {problem.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
    </div>
  );
}

export function VerifiedBox({ account }: { account: string | null }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-accent-ring bg-accent-soft p-4 text-[14px] text-accent-text" data-testid="verify-ok">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        <b>Connected.</b> OpenHands accepted the key{account ? <> for <b>{account}</b></> : null}. Solace can now read this account&apos;s conversations and events.
      </span>
    </div>
  );
}

/** A failed check in the connect form: the error, the fix, and that nothing was stored. Hidden while retrying. */
function ConnectProblem({ problem }: { problem: Troubleshooting }) {
  const { pending } = useFormStatus();
  if (pending) return null;
  return (
    <div className="space-y-2">
      <TroubleshootingBox problem={problem} />
      <p className="text-[13px] text-ink-3">Nothing was saved. Correct the key (or server) above and connect again.</p>
    </div>
  );
}

/**
 * Re-run verification. The page itself shows the stored outcome (it is refreshed by the action),
 * so this only reports errors that prevented a check from running.
 */
export function VerifyForm({ agentId, label = "Verify again" }: { agentId: string; label?: string }) {
  const [s, act] = useActionState<VerifyState, FormData>(verifyAgentAction, {});
  return (
    <div className="space-y-3">
      {s.error && <p role="alert" className="text-[14px] text-danger">{s.error}</p>}
      <form action={act}>
        <input type="hidden" name="agentId" value={agentId} />
        <div className="space-y-3">
          <VerifyingStatus mode="verify" testId="verify-progress" />
          <PendingButton variant="secondary" pendingLabel="Verifying…">{label}</PendingButton>
        </div>
      </form>
    </div>
  );
}
