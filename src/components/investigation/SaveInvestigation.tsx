"use client";
import { useState } from "react";
import { Bookmark, BookmarkCheck } from "lucide-react";
import type { NetworkId } from "@/config/chains";
import { Button, Dialog } from "@/components/ui/primitives";
import { deleteInvestigation, findInvestigation, saveInvestigation, useInvestigations, type EntityKindRef } from "@/lib/client/storage";

/** Save the current entity as an investigation with an analyst note (stored locally). */
export function SaveInvestigation({ kind, refId, network, defaultTitle, summary }: { kind: EntityKindRef; refId: string; network: NetworkId; defaultTitle: string; summary: string }) {
  const list = useInvestigations();
  const existing = findInvestigation(list, kind, refId, network);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");

  const openDialog = () => {
    setTitle(existing?.title ?? defaultTitle);
    setNote(existing?.note ?? "");
    setOpen(true);
  };

  return (
    <>
      <Button size="sm" variant={existing ? "secondary" : "primary"} onClick={openDialog}>
        {existing ? <BookmarkCheck className="size-3.5" strokeWidth={1.75} /> : <Bookmark className="size-3.5" strokeWidth={1.75} />}
        {existing ? "Saved" : "Save investigation"}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={existing ? "Edit investigation" : "Save investigation"}
        footer={
          <>
            {existing && (
              <Button
                variant="danger"
                size="sm"
                className="mr-auto"
                onClick={() => {
                  deleteInvestigation(existing.id);
                  setOpen(false);
                }}
              >
                Remove
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!title.trim()}
              onClick={() => {
                saveInvestigation({ kind, ref: refId, network, title: title.trim().slice(0, 120), note: note.slice(0, 5000), summary: summary.slice(0, 240) });
                setOpen(false);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <label className="block">
            <span className="text-[13px] font-medium text-ink">Title</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              className="mt-1 h-10 w-full rounded-lg border border-line-strong px-3 text-sm focus:border-accent focus:outline-none"
            />
          </label>
          <label className="block">
            <span className="text-[13px] font-medium text-ink">Analyst note</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={5}
              maxLength={5000}
              placeholder="Findings, hypotheses, follow-ups. Included in exported reports."
              className="mt-1 w-full rounded-lg border border-line-strong px-3 py-2 text-sm focus:border-accent focus:outline-none"
            />
          </label>
          <p className="text-[12px] text-ink-3">Investigations are stored in this browser only. Nothing is sent to a server.</p>
        </div>
      </Dialog>
    </>
  );
}
