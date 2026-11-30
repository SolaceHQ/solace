import { headers } from "next/headers";
import { ExternalLink } from "lucide-react";
import { cx } from "@/components/ui/cx";
import { INTEGRATIONS, STATUS_LABEL } from "@/config/integrations";
import { localAgentUrlAllowed, OPENHANDS_CLOUD_URL } from "@/lib/agents/openhands";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { ConnectForm } from "./forms";

const oh = INTEGRATIONS.find((i) => i.id === "openhands-cloud")!;

/** Integration choice, instructions, data/permission explanation and the connection form. */
export async function ConnectPanel() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
      {turnstileSiteKey() && <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce={nonce} />}
      <div className="rounded-xl border border-line bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[18px] font-semibold text-ink">{oh.name}</h2>
          <span className="rounded bg-warn-soft px-2 py-0.5 text-[12px] font-medium text-warn">{STATUS_LABEL[oh.status]}</span>
        </div>
        <p className="mt-2 text-[14px] text-ink-2">{oh.description}</p>
        <p className="mt-2 text-[13px] text-ink-3">Experimental: built against the published OpenHands Cloud API reference and not yet verified against a live account. If OpenHands responds differently, Solace shows the error rather than guessing.</p>

        <h3 className="mt-6 text-[14px] font-semibold text-ink">How to connect</h3>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-[14px] text-ink-2">
          <li>
            In OpenHands Cloud, open{" "}
            <a href={oh.connect!.keyUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
              Settings › API Keys <ExternalLink className="size-3" aria-hidden />
            </a>{" "}
            and create a key for Solace.
          </li>
          <li>Paste the key below. Solace verifies it straight away by reading your OpenHands profile.</li>
          <li>Pick a conversation to investigate.</li>
        </ol>
        <p className="mt-3 text-[13px] text-ink-3">No account needed. The connection is saved in an anonymous workspace tied to this browser (a cookie). Anyone using this browser profile can see it; delete the workspace in Settings when you are done on a shared computer.</p>
        <div className="mt-6">
          <ConnectForm defaultBaseUrl={OPENHANDS_CLOUD_URL} allowCustomUrl={localAgentUrlAllowed()} turnstileSiteKey={turnstileSiteKey()} />
        </div>
      </div>

      <div className="grid content-start gap-6">
        <section className="rounded-xl border border-line bg-surface p-5">
          <h3 className="text-[14px] font-semibold text-ink">What Solace can access</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13.5px] text-ink-2">
            <li>An OpenHands API key acts with your account&apos;s permissions. Solace only sends read requests: your profile, your conversation list, and the events of conversations you choose to investigate.</li>
            <li>Solace never starts, changes or deletes conversations.</li>
            <li>Event content (commands, file contents, outputs) is stored with each investigation, trimmed to 2,000 characters per field.</li>
            <li>The key is encrypted at rest (AES-256-GCM) and is never shown again. Remove the connection to delete it; revoke it in OpenHands to cut access entirely.</li>
          </ul>
          <a href={oh.connect!.docsUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">
            OpenHands Cloud API documentation <ExternalLink className="size-3" aria-hidden />
          </a>
        </section>
        <section className="rounded-xl border border-line bg-surface p-5">
          <h3 className="text-[14px] font-semibold text-ink">Other agents</h3>
          <ul className="mt-3 space-y-2">
            {INTEGRATIONS.filter((i) => i.status === "planned").map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 text-[14px]">
                <span className="text-ink-2">{i.name}</span>
                <span className={cx("rounded bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-ink-3")}>{STATUS_LABEL[i.status]}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12.5px] text-ink-3">Planned integrations are not built yet and cannot be connected.</p>
        </section>
      </div>
    </div>
  );
}
