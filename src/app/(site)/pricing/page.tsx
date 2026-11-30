import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Pricing" };

export default function PricingPage() {
  return (
    <section className="mx-auto max-w-[760px] px-4 py-16 sm:px-6 sm:py-24">
      <p className="text-[13px] font-medium text-accent-text">Pricing</p>
      <h1 className="mt-2 text-[36px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[44px]">Pricing has not been published yet.</h1>
      <p className="mt-4 text-[16px] leading-relaxed text-ink-2">
        Solace is in early access. Creating an account and investigating your agents&apos; executions does not require payment today.
        When paid plans exist they will be described here before anything is charged.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/signup" className="inline-flex h-11 items-center rounded-md bg-accent px-5 text-[15px] font-medium text-white hover:bg-accent-hover">
          Get started
        </Link>
        <Link href="/" className="inline-flex h-11 items-center rounded-md border border-line-strong px-5 text-[15px] font-medium text-ink hover:bg-surface-2">
          Back to home
        </Link>
      </div>
    </section>
  );
}
