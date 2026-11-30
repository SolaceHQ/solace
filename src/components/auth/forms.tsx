"use client";
import Link from "next/link";
import { useActionState, useId, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { forgotPasswordAction, loginAction, resetPasswordAction, signupAction, type FormState } from "@/lib/auth/actions";

const input = "h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring aria-[invalid=true]:border-danger";

function Field({ label, name, type = "text", error, defaultValue, autoComplete, hint, required = true }: { label: string; name: string; type?: string; error?: string; defaultValue?: string; autoComplete?: string; hint?: ReactNode; required?: boolean }) {
  const id = useId();
  const errId = `${id}-err`;
  return (
    <div>
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">
        {label}
      </label>
      <input id={id} name={name} type={type} defaultValue={defaultValue} autoComplete={autoComplete} required={required} aria-invalid={!!error} aria-describedby={error ? errId : undefined} className={`${input} mt-1.5`} />
      {error ? (
        <p id={errId} className="mt-1.5 text-[13px] text-danger">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1.5 text-[13px] text-ink-3">{hint}</p>
      )}
    </div>
  );
}

function Submit({ children }: { children: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="inline-flex h-11 w-full items-center justify-center rounded-md bg-accent text-[15px] font-medium text-white hover:bg-accent-hover disabled:opacity-60">
      {pending ? "Please wait…" : children}
    </button>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-[14px] text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

export function FormNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-md border border-accent-ring bg-accent-soft px-3 py-2.5 text-[14px] text-accent-text">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
      <span>{children}</span>
    </div>
  );
}

export function SignupForm() {
  const [s, act] = useActionState<FormState, FormData>(signupAction, {});
  return (
    <form action={act} className="space-y-4" noValidate>
      {s.error && <FormError>{s.error}</FormError>}
      <Field label="Name" name="name" autoComplete="name" defaultValue={s.values?.name} error={s.fields?.name} required={false} hint="Optional." />
      <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={s.values?.email} error={s.fields?.email} />
      <Field label="Password" name="password" type="password" autoComplete="new-password" error={s.fields?.password} hint="At least 10 characters." />
      <Submit>Create account</Submit>
    </form>
  );
}

export function LoginForm({ next }: { next?: string }) {
  const [s, act] = useActionState<FormState, FormData>(loginAction, {});
  return (
    <form action={act} className="space-y-4" noValidate>
      {s.error && <FormError>{s.error}</FormError>}
      <input type="hidden" name="next" value={next ?? ""} />
      <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={s.values?.email} error={s.fields?.email} />
      <div>
        <Field label="Password" name="password" type="password" autoComplete="current-password" error={s.fields?.password} />
        <Link href="/forgot-password" className="mt-2 inline-block text-[13px] font-medium text-accent-text hover:underline">
          Forgot your password?
        </Link>
      </div>
      <Submit>Log in</Submit>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [s, act] = useActionState<FormState, FormData>(forgotPasswordAction, {});
  if (s.done)
    return (
      <FormNotice>
        If an account exists for <b>{s.values?.email}</b>, a reset link is on its way. It works once and expires after 60 minutes.
      </FormNotice>
    );
  return (
    <form action={act} className="space-y-4" noValidate>
      {s.error && <FormError>{s.error}</FormError>}
      <Field label="Email" name="email" type="email" autoComplete="email" defaultValue={s.values?.email} error={s.fields?.email} />
      <Submit>Send reset link</Submit>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [s, act] = useActionState<FormState, FormData>(resetPasswordAction, {});
  return (
    <form action={act} className="space-y-4" noValidate>
      {s.error && (
        <FormError>
          {s.error}{" "}
          <Link href="/forgot-password" className="font-medium underline">
            Request a new link
          </Link>
        </FormError>
      )}
      <input type="hidden" name="token" value={token} />
      <Field label="New password" name="password" type="password" autoComplete="new-password" error={s.fields?.password} hint="At least 10 characters." />
      <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" error={s.fields?.confirm} />
      <Submit>Set new password</Submit>
    </form>
  );
}
