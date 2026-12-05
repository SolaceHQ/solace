import type { ReactNode } from "react";

/** Layout and typography for the privacy policy and terms pages. */
export function LegalPage({ title, version, children }: { title: string; version: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-[760px] px-4 py-16 sm:px-6 sm:py-20">
      <p className="text-[13px] font-medium text-accent-text">Legal</p>
      <h1 className="mt-2 text-[36px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[44px]">{title}</h1>
      <p className="mt-3 text-[13.5px] text-ink-3">Version {version}. Applies to www.solace.fast and the Solace Python SDK.</p>
      <div className="mt-8 space-y-4 text-[15px] leading-relaxed text-ink-2">{children}</div>
    </article>
  );
}

export function LH({ children, id }: { children: ReactNode; id?: string }) {
  return <h2 id={id} className="pt-6 text-[20px] font-semibold tracking-[-0.02em] text-ink">{children}</h2>;
}

export function LList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-2 pl-5">{children}</ul>;
}
