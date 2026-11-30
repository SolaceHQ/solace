import { Suspense } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { Logo } from "@/components/brand/Logo";

/** Static first paint while client-side routing state (network from the URL) resolves. */
function ShellFallback() {
  return (
    <div className="min-h-dvh">
      <header className="h-16 border-b border-line">
        <div className="mx-auto flex h-16 max-w-[1240px] items-center px-4 sm:px-6 lg:px-8">
          <Logo />
        </div>
      </header>
      <main className="mx-auto max-w-[1240px] px-4 pt-6 sm:px-6 lg:px-8" aria-busy>
        <div className="skeleton h-8 w-72" />
        <div className="skeleton mt-6 h-40 w-full" />
      </main>
    </div>
  );
}

export default function ChainLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
