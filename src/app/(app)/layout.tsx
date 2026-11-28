import { Suspense } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { Logo } from "@/components/brand/Logo";

/** Static first paint while client-side routing state (network from the URL) resolves. */
function ShellFallback() {
  return (
    <div className="min-h-dvh lg:pl-60">
      <aside className="fixed inset-y-0 left-0 hidden w-60 border-r border-line bg-surface px-6 pt-5 lg:block">
        <Logo />
      </aside>
      <header className="h-16 border-b border-line" />
      <main className="pb-mobile-nav mx-auto max-w-[1400px] px-4 pt-6 sm:px-6 lg:px-8" aria-busy>
        <div className="skeleton h-8 w-72" />
        <div className="skeleton mt-6 h-40 w-full" />
      </main>
    </div>
  );
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
