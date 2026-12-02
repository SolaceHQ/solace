"use client";
import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "@/components/ui/cx";

/**
 * A page heading kept to one line. When the text does not fit it is cut with an ellipsis and the
 * heading becomes a toggle (tap or keyboard) that shows the full text, wrapped, and hides it again.
 * The complete text is always in the DOM, so screen readers read it in full; `title` adds a tooltip
 * for mouse users. Short text that fits renders as plain text with no control.
 */
export function TruncatedHeading({ text, className }: { text: string; className?: string }) {
  // The text element changes when the heading switches between plain text and a toggle, so it is held
  // in state (callback ref) and re-observed each time; detached elements (size 0) are ignored, otherwise
  // the old element's removal would read as "fits" and flip the heading back.
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!el || expanded) return;
    const measure = () => {
      if (el.isConnected) setTruncated(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, expanded, text]);

  const label = (
    <span ref={setEl} data-heading-text className={cx("min-w-0", expanded ? "break-all" : "truncate")}>
      {text}
    </span>
  );

  return (
    <h1 title={text} className={cx("min-w-0 font-semibold tracking-[-0.03em] text-ink", className)}>
      {truncated || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className={cx("flex min-h-11 w-full min-w-0 gap-1.5 text-left", expanded ? "items-start" : "items-center")}
        >
          {label}
          {/* Expanded, the chevron sits beside the first line of the wrapped name. */}
          <ChevronDown className={cx("size-5 shrink-0 text-ink-3 transition-transform", expanded && "mt-[0.3em] rotate-180")} aria-hidden />
          <span className="sr-only">{expanded ? "(collapse name)" : "(show full name)"}</span>
        </button>
      ) : (
        <span className="flex min-w-0">{label}</span>
      )}
    </h1>
  );
}
