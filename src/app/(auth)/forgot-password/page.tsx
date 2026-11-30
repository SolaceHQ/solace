import type { Metadata } from "next";
import Link from "next/link";
import { AuthCard } from "@/components/auth/AuthCard";
import { ForgotPasswordForm } from "@/components/auth/forms";

export const metadata: Metadata = { title: "Reset your password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard
      title="Reset your password"
      description="Enter the email you signed up with and we will send you a link to set a new password."
      footer={<Link href="/login" className="font-medium text-accent-text hover:underline">Back to log in</Link>}
    >
      <ForgotPasswordForm />
    </AuthCard>
  );
}
