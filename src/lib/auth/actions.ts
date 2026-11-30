"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DatabaseNotConfigured } from "@/lib/db";
import { clientKeyFrom } from "@/lib/server/rateLimit";
import { logActivity, onboardingStep, setOnboardingStep } from "@/lib/workspace/service";
import { appUrl } from "./appUrl";
import { completePasswordReset, requestPasswordReset } from "./reset";
import { endAllSessions, endSession, requireUser, safeNext, startSession } from "./session";
import { throttle } from "./throttle";
import { createUser, emailSchema, EmailTaken, nameSchema, passwordSchema, verifyCredentials } from "./users";

/**
 * Auth form actions. Server actions carry Next.js's built-in origin check (CSRF protection).
 * Every action validates its input, throttles guessing, and returns a form state on failure.
 */
export interface FormState {
  error?: string;
  fields?: Record<string, string>;
  values?: Record<string, string>;
  done?: boolean;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

const NO_DB = "Accounts are not available on this deployment yet: no database is configured.";
const WINDOW = 15 * 60_000;

async function clientKey() {
  return clientKeyFrom(new Request("http://solace.internal/", { headers: await headers() }));
}

/** Per-client throttle, only when the deployment can identify clients (otherwise everyone would share one bucket). */
async function clientThrottle(action: string, max: number): Promise<string | null> {
  const key = await clientKey();
  if (key === "shared") return null;
  const t = throttle(`${action}:client:${key}`, max, WINDOW);
  return t.ok ? null : `Too many attempts. Try again in ${Math.ceil(t.retryAfterSeconds / 60)} minute(s).`;
}

function failure(e: unknown, values?: Record<string, string>): FormState {
  if (e instanceof DatabaseNotConfigured) return { error: NO_DB, values };
  // Name and message only (never form values), so failures are diagnosable without exposing credentials.
  console.error("[auth] action failed:", (e as Error)?.name ?? "Error", String((e as Error)?.message ?? "").slice(0, 300));
  return { error: "Something went wrong on our side. Try again.", values };
}

export async function signupAction(_: FormState, form: FormData): Promise<FormState> {
  const values = { email: str(form, "email"), name: str(form, "name") };
  const email = emailSchema.safeParse(values.email);
  const password = passwordSchema.safeParse(str(form, "password"));
  const name = nameSchema.safeParse(values.name);
  const fields: Record<string, string> = {};
  if (!email.success) fields.email = email.error.issues[0].message;
  if (!password.success) fields.password = password.error.issues[0].message;
  if (!name.success) fields.name = name.error.issues[0].message;
  if (Object.keys(fields).length) return { fields, values };
  const limited = await clientThrottle("signup", 20);
  if (limited) return { error: limited, values };
  try {
    const user = await createUser(email.data!, password.data!, name.data || null);
    await setOnboardingStep(user.id, "welcome");
    await logActivity(user.id, "account-created", "Account created");
    await startSession(user.id);
  } catch (e) {
    if (e instanceof EmailTaken) return { fields: { email: "An account with this email already exists. Log in instead." }, values };
    return failure(e, values);
  }
  redirect("/onboarding");
}

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  const values = { email: str(form, "email") };
  const next = str(form, "next");
  const email = emailSchema.safeParse(values.email);
  const password = str(form, "password");
  if (!email.success) return { fields: { email: email.error.issues[0].message }, values };
  if (!password) return { fields: { password: "Enter your password." }, values };
  const perEmail = throttle(`login:email:${email.data}`, 10, WINDOW);
  if (!perEmail.ok) return { error: `Too many attempts for this account. Try again in ${Math.ceil(perEmail.retryAfterSeconds / 60)} minute(s).`, values };
  const limited = await clientThrottle("login", 50);
  if (limited) return { error: limited, values };
  let destination: string;
  try {
    const user = await verifyCredentials(email.data, password.slice(0, 200));
    if (!user) return { error: "The email or password is incorrect.", values };
    await startSession(user.id);
    destination = (await onboardingStep(user.id)) === "done" ? safeNext(next) : "/onboarding";
  } catch (e) {
    return failure(e, values);
  }
  redirect(destination);
}

export async function logoutAction(): Promise<void> {
  try {
    await endSession();
  } catch (e) {
    if (!(e instanceof DatabaseNotConfigured)) throw e;
  }
  redirect("/login?signedOut=1");
}

export async function logoutEverywhereAction(): Promise<void> {
  const user = await requireUser("/app/settings");
  await endAllSessions(user.id);
  await endSession();
  redirect("/login?signedOut=1");
}

export async function forgotPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const values = { email: str(form, "email") };
  const email = emailSchema.safeParse(values.email);
  if (!email.success) return { fields: { email: email.error.issues[0].message }, values };
  const perEmail = throttle(`reset:email:${email.data}`, 5, WINDOW);
  const limited = perEmail.ok ? await clientThrottle("reset", 20) : "Too many reset requests. Try again later.";
  if (limited) return { error: limited, values };
  try {
    const origin = await appUrl();
    if (!origin) return { error: "Password reset is not available on this deployment yet: its public address (SOLACE_APP_URL) is not configured.", values };
    const sent = await requestPasswordReset(email.data, origin);
    if (!sent) return { error: "Password reset emails cannot be sent from this deployment yet: no email provider is configured.", values };
  } catch (e) {
    return failure(e, values);
  }
  return { done: true, values };
}

export async function resetPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const token = str(form, "token");
  const password = passwordSchema.safeParse(str(form, "password"));
  if (!password.success) return { fields: { password: password.error.issues[0].message } };
  if (str(form, "confirm") !== password.data) return { fields: { confirm: "The passwords do not match." } };
  if (!token || token.length > 200) return { error: "This reset link is not valid. Request a new one." };
  const limited = await clientThrottle("reset-complete", 30);
  if (limited) return { error: limited };
  try {
    const r = await completePasswordReset(token, password.data);
    if (!r.ok) {
      return {
        error:
          r.reason === "expired"
            ? "This reset link has expired. Request a new one."
            : r.reason === "used"
              ? "This reset link has already been used. Request a new one if you still need it."
              : "This reset link is not valid. Request a new one.",
      };
    }
  } catch (e) {
    return failure(e);
  }
  redirect("/login?reset=1");
}
