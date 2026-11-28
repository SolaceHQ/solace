"use client";
import { useState } from "react";
import { Check, CircleDashed, Loader2 } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import { STAGE_TEXT, type FinalityStage } from "@/lib/finality/classify";
import type { FinalityReport } from "@/lib/services/finality";
import { useApi } from "@/lib/client/useApi";
import { ProvenanceBadge } from "@/components/ui/data";
import { ErrorState, LoadingBlock, Panel, cx } from "@/components/ui/primitives";

const ORDER: FinalityStage[] = ["soft", "posted", "finalized"];
const DOCS = "https://docs.robinhood.com/chain/transaction-finality/";

/**
 * Finality of the L2 block containing a transaction, using Robinhood's three documented stages.
 * Refreshes every 15 seconds until Ethereum finality is reached.
 */
export function FinalityPanel({ block, network, subject = "transaction" }: { block: number; network: NetworkId; subject?: "transaction" | "block" }) {
  const url = `/api/v1/finality/${block}?network=${network}`;
  const [done, setDone] = useState(false);
  const { data: f, error: err, reload } = useApi<FinalityReport>(url, { pollMs: done ? undefined : 15_000 });
  // Ethereum finality is irreversible: stop polling once reached.
  if (f?.stage === "finalized" && !done) setDone(true);
  const error = f ? null : err;
  const reached = f && f.stage !== "unknown" ? ORDER.indexOf(f.stage) : -1;

  return (
    <Panel
      title="Finality"
      description={f ? `Checked ${new Date(f.checkedAt).toLocaleTimeString()}${done ? "" : ", refreshing every 15s"}` : "Robinhood Chain finality stages"}
      actions={<ProvenanceBadge value={f?.stage === "unknown" ? "unavailable" : "verified"} />}
    >
      {error && <ErrorState title="Finality unavailable" message={error.message} code={error.code} onRetry={reload} />}
      {!f && !error && <LoadingBlock rows={3} label="Checking finality" />}
      {f && (
        <div data-testid="finality" data-stage={f.stage}>
          <ol className="space-y-3" aria-label="Finality stages">
            {ORDER.map((stage, i) => {
              const state = i < reached ? "done" : i === reached ? "current" : "pending";
              return (
                <li key={stage} className="flex gap-3" aria-current={state === "current" ? "step" : undefined}>
                  <span
                    className={cx(
                      "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                      state === "pending" ? "border-line text-ink-3" : "border-accent/30 bg-accent-soft text-accent-text",
                    )}
                  >
                    {state === "pending" ? (
                      i === reached + 1 && !done ? <Loader2 className="size-3.5 motion-safe:animate-spin" strokeWidth={2} aria-hidden /> : <CircleDashed className="size-3.5" strokeWidth={2} aria-hidden />
                    ) : (
                      <Check className="size-3.5" strokeWidth={2.25} aria-hidden />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className={cx("text-sm", state === "current" ? "font-semibold text-ink" : state === "done" ? "text-ink" : "text-ink-3")}>
                      {STAGE_TEXT[stage].title}
                      {stage === "posted" && state !== "pending" && f.l1Safe && <span className="ml-1.5 text-[12px] font-normal text-ink-3">(L1 safe)</span>}
                    </p>
                    {state === "current" && <p className="mt-0.5 text-[12.5px] text-ink-2">{f.guarantee}</p>}
                    {state === "pending" && <p className="mt-0.5 text-[12px] text-ink-3">Typically: {STAGE_TEXT[stage].typicalLatency.toLowerCase()}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
          {f.stage === "unknown" && <p className="mt-3 text-[13px] text-ink-2">{f.guarantee}</p>}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-[12px]">
            <dt className="text-ink-3">L1 batch</dt>
            <dd className="tabular text-ink-2">{f.evidence.batch.batch ? `#${Number(f.evidence.batch.batch).toLocaleString("en-US")}` : f.evidence.batch.status === "no-batch" ? "Not posted yet" : "Unavailable"}</dd>
            {f.evidence.batch.l1Confirmations !== null && (
              <>
                <dt className="text-ink-3">Batch L1 confirmations</dt>
                <dd className="tabular text-ink-2">{Number(f.evidence.batch.l1Confirmations).toLocaleString("en-US")}</dd>
              </>
            )}
            <dt className="text-ink-3">Finalized through</dt>
            <dd className="tabular text-ink-2">{f.evidence.tags.finalized !== null ? `block ${f.evidence.tags.finalized.toLocaleString("en-US")}` : "Unavailable"}</dd>
            <dt className="text-ink-3">L1 safe through</dt>
            <dd className="tabular text-ink-2">{f.evidence.tags.safe !== null ? `block ${f.evidence.tags.safe.toLocaleString("en-US")}` : "Unavailable"}</dd>
          </dl>
          {f.notes.length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-4 text-[12px] text-warn">
              {f.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-[12px] text-ink-3">
            Stages follow{" "}
            <a href={DOCS} target="_blank" rel="noopener noreferrer nofollow" className="underline underline-offset-2 hover:text-ink">
              Robinhood&apos;s finality model
            </a>
            , determined from the RPC&apos;s safe and finalized block tags and the NodeInterface batch lookup, not from block counts. Applies to the whole{" "}
            {subject === "block" ? "block" : "block containing this transaction"}.
          </p>
        </div>
      )}
    </Panel>
  );
}
