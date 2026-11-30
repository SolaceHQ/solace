import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard, GoogleButton } from "@/components/auth/AuthCard";
import { FormError, FormNotice, LoginForm } from "@/components/auth/forms";
import { googleEnabled } from "@/lib/auth/google";
import { currentUserSafe } from "@/lib/auth/safe";
import { safeNext } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Log in" };

const GOOGLE_ERRORS: Record<string, string> = {
  google: "Google sign-in did not complete. Try again, or log in with your email and password.",
  "google-unverified": "That Google account's email address is not verified, so it cannot be used to sign in.",
  "google-unavailable": "Google sign-in is not configured on this deployment.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const next = one("next") ? safeNext(one("next")) : undefined;
  if (await currentUserSafe()) redirect(next ?? "/app");
  const error = one("error");
  return (
    <AuthCard title="Log in to Solace" footer={<>New to Solace? <Link href="/signup" className="font-medium text-accent-text hover:underline">Create an account</Link></>}>
      <div className="space-y-4 empty:hidden">
        {one("signedOut") && <FormNotice>You have been signed out.</FormNotice>}
        {one("reset") && <FormNotice>Your password has been changed. Log in with the new password.</FormNotice>}
        {error && GOOGLE_ERRORS[error] && <FormError>{GOOGLE_ERRORS[error]}</FormError>}
      </div>
      <div className="mt-4">
        {googleEnabled() && <GoogleButton next={next} label="Continue with Google" />}
        <LoginForm next={next} />
      </div>
    </AuthCard>
  );
}
