"use client";
import { useState } from "react";
import { Dialog } from "@/components/ui/primitives";
import { removeAgentAction } from "@/lib/workspace/actions";
import { PendingButton } from "./forms";

/**
 * "Remove connection" with an explicit confirmation step. The first button only opens the dialog
 * (type="button": without JavaScript it does nothing, so nothing is ever deleted unconfirmed); the
 * deletion runs only from the dialog's "Remove permanently" button. Cancel, Escape and a click outside
 * close the dialog without changes.
 */
export function RemoveConnection({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 items-center justify-center gap-2 rounded-md border border-danger/40 bg-surface px-4 text-[14px] font-medium text-danger hover:bg-danger-soft"
      >
        Remove connection
      </button>
      <Dialog
        open={open}
        onClose={close}
        title="Remove this connection?"
        footer={
          <form action={removeAgentAction} className="flex w-full flex-col-reverse gap-2 sm:w-auto sm:flex-row">
            <input type="hidden" name="agentId" value={agentId} />
            <button type="button" onClick={close} className="inline-flex h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-4 text-[14px] font-medium text-ink hover:bg-surface-2">
              Cancel
            </button>
            <PendingButton variant="danger" pendingLabel="Removing…">
              Remove permanently
            </PendingButton>
          </form>
        }
      >
        <p className="text-[14px] leading-relaxed text-ink-2">
          This permanently deletes the connection <b className="break-all text-ink">{agentName}</b> and its stored, encrypted API key. It cannot be
          undone. Investigations already made from it are kept.
        </p>
        <p className="mt-2 text-[13px] text-ink-3">To revoke access entirely, also delete the key in OpenHands Cloud.</p>
      </Dialog>
    </>
  );
}
