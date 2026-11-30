import type { Metadata } from "next";
import Link from "next/link";
import { AuthCard } from "@/components/auth/AuthCard";
import { FormError, ResetPasswordForm } from "@/components/auth/forms";

export const metadata: Metadata = { title: "Set a new password", referrer: "no-referrer" };

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" ? sp.token : "";
  return (
    <AuthCard
      title="Set a new password"
      description="Setting a new password signs you out everywhere else."
      footer={<Link href="/login" className="font-medium text-accent-text hover:underline">Back to log in</Link>}
    >
      {token ? (
        <ResetPasswordForm token={token} />
      ) : (
        <FormError>
          This page needs the link from your reset email.{" "}
          <Link href="/forgot-password" className="font-medium underline">
            Request a new link
          </Link>
        </FormError>
      )}
    </AuthCard>
  );
}
