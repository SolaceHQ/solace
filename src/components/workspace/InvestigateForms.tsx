"use client";
import { useActionState, useId } from "react";
import { importExecutionAction, investigateIdentifierAction } from "@/lib/discovery/actions";
import { PendingButton } from "./forms";

const input = "h-11 w-full min-w-0 rounded-md border border-line-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-ring";

export function IdentifierForm({ initial }: { initial: string }) {
  const [state, action] = useActionState(investigateIdentifierAction, { value: initial });
  const id = useId();
  return (
    <form action={action} data-testid="identifier-form">
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">Agent identifier</label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <input id={id} name="q" defaultValue={state.value ?? initial} maxLength={300} required placeholder="Wallet, transaction hash, erc8004:<id>, nomad:nomad-ai, or a run id" className={`${input} font-mono text-[14px]`} />
        <PendingButton pendingLabel="Investigating…" className="shrink-0">Investigate</PendingButton>
      </div>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger" data-testid="identifier-error">{state.error}</p>}
      <p className="mt-2 text-[12.5px] text-ink-3">Solace reads public sources (the chain, the agent&apos;s published pages and feeds) and this workspace. It can take up to a minute.</p>
    </form>
  );
}

/** Same as IMPORT_MAX_BYTES (lib/agents/importFile.ts), kept here so the importer is not bundled for the browser. */
const UPLOAD_MAX_BYTES = 4_000_000;

export function ImportForm() {
  const [state, action] = useActionState(importExecutionAction, {});
  const id = useId();
  return (
    <form action={action} data-testid="import-form">
      <label htmlFor={id} className="block text-[14px] font-medium text-ink">Execution record</label>
      <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
        <input
          id={id}
          name="file"
          type="file"
          required
          accept=".json,.jsonl,.ndjson,application/json"
          // Checked here too: a body over the platform's limit is refused before the server can explain why.
          onChange={(e) => e.currentTarget.setCustomValidity((e.currentTarget.files?.[0]?.size ?? 0) > UPLOAD_MAX_BYTES ? "The file is larger than 4 MB." : "")}
          className={`${input} py-2 file:mr-3 file:rounded file:border-0 file:bg-surface-2 file:px-2 file:py-1 file:text-[13px]`} />
        <PendingButton pendingLabel="Reading…" className="shrink-0">Investigate file</PendingButton>
      </div>
      {state.error && <p role="alert" className="mt-2 text-[13px] text-danger" data-testid="import-error">{state.error}</p>}
      <p className="mt-2 text-[12.5px] text-ink-3">Up to 4 MB. Secrets are redacted by pattern before anything is stored; only the investigation is kept, not the file.</p>
    </form>
  );
}
