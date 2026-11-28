import type { ExecutionStep } from "./types";

export interface StepGroup {
  key: string;
  steps: ExecutionStep[];
  /** Length of the repeating pattern (1 = identical consecutive steps). */
  period: number;
  /** Number of pattern repetitions (steps.length / period). */
  repeats: number;
}

const MAX_PERIOD = 6;
const sig = (s: ExecutionStep) => `${s.kind}|${s.title}|${s.address ?? ""}`;
const groupable = (s: ExecutionStep) => s.kind === "event" || s.kind === "transfer" || s.kind === "swap";

/**
 * Collapse repeating runs so busy transactions stay readable. Detects both identical
 * consecutive steps and short repeating patterns (e.g. A,B,B,A,B,B… from batched
 * liquidity operations), up to a period of 6. A pattern must repeat at least minRepeats
 * times. Display-only: every underlying step is preserved in order.
 */
export function groupSteps(steps: ExecutionStep[], minRepeats = 3): StepGroup[] {
  const sigs = steps.map(sig);
  const out: StepGroup[] = [];
  let i = 0;
  while (i < steps.length) {
    let best = { period: 1, repeats: 1 };
    if (groupable(steps[i])) {
      for (let p = 1; p <= MAX_PERIOD && i + p <= steps.length; p++) {
        if (!steps.slice(i, i + p).every(groupable)) break;
        let k = 1;
        while (i + (k + 1) * p <= steps.length && sigs.slice(i + k * p, i + (k + 1) * p).every((s, j) => s === sigs[i + j])) k++;
        if (k >= minRepeats && p * k > best.period * best.repeats) best = { period: p, repeats: k };
      }
    }
    const len = best.repeats >= minRepeats ? best.period * best.repeats : 1;
    const run = steps.slice(i, i + len);
    out.push({ key: `${len > 1 ? "g" : "s"}:${steps[i].seq}`, steps: run, period: len > 1 ? best.period : 1, repeats: len > 1 ? best.repeats : 1 });
    i += len;
  }
  return out;
}
