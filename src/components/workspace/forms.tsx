"use client";
import { useActionState, useId, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { connectAgentAction, verifyAgentAction, type ConnectState, type VerifyState } from "@/lib/workspace/actions";
import type { Troubleshooting } from "@/lib/workspace/service";

const input = "h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring aria-[invalid=true]:border-danger";
const primary = "inline-flex h-11 items-center justify-center gap-2 rounded-md bg-accent px-5 text-[15px] font-medium text-white hover:bg-accent-hover disabled:opacity-60";
const secondary = "inline-flex h-10 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink hover:bg-surface-2 disabled:opacity-60";

export function PendingButton({ children, pendingLabel, variant = "primary", className = "" }: { children: ReactNode; pendingLabel: string; variant?: "primary" | "secondary"; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={`${variant === "primary" ? primary : secondary} ${className}`}>
      {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {pending ? pendingLabel : children}
    </button>
  );
}

function Field({ label, name, type = "text", error, defaultValue, hint, readOnly, autoComplete }: { label: string; name: string; type?: string; error?: string; defaultValue?: string; hint?: ReactNode; readOnly?: boolean; autoComplete?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">{label}</label>
      <input id={id} name={name} type={type} defaultValue={defaultValue} readOnly={readOnly} autoComplete={autoComplete} spellCheck={false} aria-invalid={!!error} aria-describedby={`${id}-d`} className={`${input} mt-1.5 ${readOnly ? "bg-surface-2 text-ink-2" : ""}`} />
      <p id={`${id}-d`} className={`mt-1.5 text-[13px] ${error ? "text-danger" : "text-ink-3"}`}>{error ?? hint}</p>
    </div>
  );
}

/** OpenHands Cloud connection form. The key is sent once, encrypted at rest, and never shown again. */
export function ConnectForm({ defaultBaseUrl, allowCustomUrl, turnstileSiteKey }: { defaultBaseUrl: string; allowCustomUrl: boolean; turnstileSiteKey: string | null }) {
  const [s, act] = useActionState<ConnectState, FormData>(connectAgentAction, {});
  return (
    <form action={act} className="space-y-4" noValidate data-testid="connect-form">
      {s.error && <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[14px] text-danger">{s.error}</p>}
      <Field label="Connection name" name="name" defaultValue={s.values?.name ?? "OpenHands Cloud"} error={s.fields?.name} hint="Shown in your workspace." />
      <Field label="OpenHands API key" name="apiKey" type="password" autoComplete="off" error={s.fields?.apiKey} hint="Encrypted before it is stored. Solace never displays it again." />
      <Field
        label="Server"
        name="baseUrl"
        defaultValue={s.values?.baseUrl ?? defaultBaseUrl}
        readOnly={!allowCustomUrl}
        error={s.fields?.baseUrl}
        hint={allowCustomUrl ? "Local development: an http://localhost address is allowed." : "OpenHands Cloud. Self-hosted servers are not supported yet."}
      />
      {/* Cloudflare Turnstile, only when configured: the widget adds the cf-turnstile-response field. */}
      {turnstileSiteKey && <div className="cf-turnstile" data-sitekey={turnstileSiteKey} />}
      <PendingButton pendingLabel="Connecting and verifying…">Connect and verify</PendingButton>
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
        <PendingButton variant="secondary" pendingLabel="Verifying…">{label}</PendingButton>
      </form>
    </div>
  );
}
