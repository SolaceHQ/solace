import type { Metadata } from "next";
import Link from "next/link";
import { ReportView } from "@/components/workspace/ReportView";
import { requireUser } from "@/lib/auth/session";
import { SAMPLE_CONVERSATION, SAMPLE_EVENTS } from "@/lib/agents/fixtures";
import { reconstructConversation } from "@/lib/agents/reconstruct";

export const metadata: Metadata = { title: "Example investigation" };

/**
 * An example investigation, reconstructed live by the real pipeline from events constructed to the
 * documented OpenHands schema. Never stored, never counted, and labelled as an example throughout.
 */
export default async function ExampleInvestigationPage() {
  await requireUser("/app/investigations/example");
  const c = SAMPLE_CONVERSATION;
  const report = reconstructConversation(
    { id: c.id, title: c.title, executionStatus: c.execution_status, model: c.llm_model, repository: c.selected_repository, createdAt: c.created_at, updatedAt: c.updated_at },
    SAMPLE_EVENTS,
    { truncated: false, fetchedAt: c.updated_at },
  );
  return (
    <>
      <Link href="/app/investigations" className="text-[13px] font-medium text-accent-text hover:underline">
        ← Investigations
      </Link>
      <div role="note" className="mb-6 mt-3 rounded-xl border border-info/30 bg-info-soft px-4 py-3 text-[14px] text-info" data-testid="example-banner">
        <b>Example.</b> These events were written to illustrate the OpenHands event format; they are not from a real agent or from your account. The reconstruction and findings below are produced by the same pipeline as your own investigations.
      </div>
      <h1 className="mb-6 text-[26px] font-semibold tracking-[-0.03em] text-ink sm:text-[30px]">{c.title} <span className="text-ink-3">(example)</span></h1>
      <ReportView report={report} />
    </>
  );
}
