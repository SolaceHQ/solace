import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard, GoogleButton } from "@/components/auth/AuthCard";
import { SignupForm } from "@/components/auth/forms";
import { googleEnabled } from "@/lib/auth/google";
import { currentUserSafe } from "@/lib/auth/safe";

export const metadata: Metadata = { title: "Create an account" };

export default async function SignupPage() {
  if (await currentUserSafe()) redirect("/app");
  return (
    <AuthCard
      title="Create your Solace account"
      description="Then connect an agent and investigate its executions."
      footer={<>Already have an account? <Link href="/login" className="font-medium text-accent-text hover:underline">Log in</Link></>}
    >
      {googleEnabled() && <GoogleButton next="/onboarding" label="Sign up with Google" />}
      <SignupForm />
    </AuthCard>
  );
}
