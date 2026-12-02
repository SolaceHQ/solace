"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Menu as MenuIcon, X } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { cx } from "@/components/ui/cx";

export interface NavLink {
  label: string;
  href?: string;
  /** A dropdown of links instead of a direct link. */
  items?: { label: string; href: string; description?: string }[];
  /** Path prefixes that mark this link as current. */
  match?: string[];
}

function isCurrent(pathname: string, l: NavLink) {
  const prefixes = l.match ?? (l.href ? [l.href] : []);
  return prefixes.some((p) => (p === "/" || p === "/app" || p === "/chain" ? pathname === p : pathname === p || pathname.startsWith(`${p}/`)));
}

function Dropdown({ link }: { link: NavLink }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
        className="tap inline-flex h-9 items-center gap-1 rounded-md px-3 text-[14px] font-medium text-ink-2 hover:text-ink"
      >
        {link.label}
        <ChevronDown className={cx("size-3.5 transition-transform", open && "rotate-180")} strokeWidth={2} aria-hidden />
      </button>
      {open && (
        <div className="animate-in absolute left-0 top-full z-40 mt-2 w-72 rounded-lg border border-line bg-surface p-1.5 shadow-[0_8px_24px_-12px_rgba(14,18,16,0.18)]">
          {link.items!.map((i) => (
            <Link key={i.label} href={i.href} onClick={() => setOpen(false)} className="block rounded-md px-3 py-2 hover:bg-surface-2">
              <span className="block text-[14px] font-medium text-ink">{i.label}</span>
              {i.description && <span className="mt-0.5 block text-[12.5px] text-ink-3">{i.description}</span>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Responsive top navigation shared by the public site, the workspace and the on-chain tools.
 * Desktop: horizontal links. Mobile: a hamburger at the top right opening a full-height panel.
 */
export function TopNav({ links, actions, mobileActions, homeHref = "/", label = "Main", children }: { links: NavLink[]; actions?: ReactNode; mobileActions?: ReactNode; homeHref?: string; label?: string; children?: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [lastPath, setLastPath] = useState(pathname);
  const burgerRef = useRef<HTMLButtonElement>(null);
  if (pathname !== lastPath) {
    // Close the mobile menu after navigation (render-phase reset, no effect needed).
    setLastPath(pathname);
    setOpen(false);
  }

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur-sm">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      <div className="mx-auto flex h-16 max-w-[1240px] items-center gap-6 px-4 sm:px-6 lg:px-8">
        <Link href={homeHref} aria-label="Solace home" className="inline-flex min-h-11 shrink-0 items-center">
          <Logo />
        </Link>
        <nav aria-label={label} className="hidden flex-1 items-center justify-center gap-1 lg:flex">
          {links.map((l) =>
            l.items ? (
              <Dropdown key={l.label} link={l} />
            ) : (
              <Link
                key={l.label}
                href={l.href!}
                aria-current={isCurrent(pathname, l) ? "page" : undefined}
                className={cx("tap inline-flex h-9 items-center rounded-md px-3 text-[14px] font-medium transition-colors", isCurrent(pathname, l) ? "bg-accent-soft text-ink" : "text-ink-2 hover:text-ink")}
              >
                {l.label}
              </Link>
            ),
          )}
        </nav>
        <div className="ml-auto hidden items-center gap-2 lg:flex">{actions}</div>
        {children}
        <button
          ref={burgerRef}
          type="button"
          className="ml-auto inline-flex size-11 items-center justify-center rounded-md text-ink hover:bg-surface-2 lg:hidden"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          <MenuIcon className="size-6" strokeWidth={1.75} />
        </button>
      </div>

      {open && (
        <MobileMenu
          onClose={() => {
            setOpen(false);
            burgerRef.current?.focus(); // return focus to the button that opened the menu
          }}
        >
          <nav aria-label={`${label} mobile`} className="mt-2 flex flex-col">
            {links.map((l) =>
              l.items ? (
                <div key={l.label} className="border-b border-line py-2">
                  <p className="px-2 py-2 text-[12px] font-medium uppercase tracking-wide text-ink-3">{l.label}</p>
                  {l.items.map((i) => (
                    <Link key={i.label} href={i.href} onClick={() => setOpen(false)} className="flex min-h-11 items-center rounded-md px-2 text-[15px] text-ink hover:bg-surface-2">
                      {i.label}
                    </Link>
                  ))}
                </div>
              ) : (
                <Link
                  key={l.label}
                  href={l.href!}
                  onClick={() => setOpen(false)}
                  aria-current={isCurrent(pathname, l) ? "page" : undefined}
                  className={cx("flex min-h-12 items-center border-b border-line px-2 text-[16px] font-medium", isCurrent(pathname, l) ? "text-accent-text" : "text-ink")}
                >
                  {l.label}
                </Link>
              ),
            )}
          </nav>
          {mobileActions && <div className="mt-6 flex flex-col gap-2">{mobileActions}</div>}
        </MobileMenu>
      )}
    </header>
  );
}

/**
 * The phone/tablet menu: a modal panel rendered into document.body through a portal. It must not live
 * inside the header: the header's backdrop-filter makes it the containing block for position:fixed
 * descendants, which confined the "full-screen" overlay to the 64 px header strip.
 * Escape, the close button and a tap outside close it; focus moves in on open, stays inside (Tab wraps)
 * and the page behind does not scroll.
 */
function MobileMenu({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu" data-menu>
      <div className="absolute inset-0 bg-black/25" onClick={onClose} aria-hidden />
      <div ref={panelRef} data-menu-panel className="animate-in absolute inset-y-0 right-0 flex w-[min(360px,92vw)] flex-col overflow-y-auto overscroll-contain bg-surface px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex h-16 shrink-0 items-center justify-between">
          <Logo />
          <button ref={closeRef} type="button" className="inline-flex size-11 items-center justify-center rounded-md hover:bg-surface-2" onClick={onClose} aria-label="Close menu">
            <X className="size-6" strokeWidth={1.75} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
