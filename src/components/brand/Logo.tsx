import { brand } from "@/config/brand";

/**
 * Placeholder mark: an S crossed by a restrained green diagonal.
 * Replace this single component when the final logo is approved.
 */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path
        d="M22.5 9.6c-1.4-1.6-3.6-2.5-6.2-2.5-3.8 0-6.4 2-6.4 4.9 0 6.3 12.8 3.3 12.8 9 0 2.9-2.7 4.8-6.6 4.8-2.9 0-5.2-1-6.8-2.7"
        fill="none"
        stroke="var(--text)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path d="M8 22.5 24 9.5" stroke="var(--accent-text)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2">
      <LogoMark />
      <span className="text-[17px] font-semibold tracking-[-0.02em] text-ink lowercase">{brand.name}</span>
    </span>
  );
}
