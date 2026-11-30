import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <p className="font-mono text-[13px] text-ink-3">404</p>
      <h1 className="mt-2 text-xl font-semibold">Page not found</h1>
      <p className="mt-1 text-sm text-ink-3">The page you are looking for does not exist or has moved.</p>
      <Link href="/" className="mt-4 inline-block text-sm font-medium text-accent-text hover:underline">
        Back to Solace
      </Link>
    </div>
  );
}
