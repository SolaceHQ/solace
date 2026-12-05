import Link from "next/link";
import { Activity, AlertTriangle, ArrowRight, FileCheck2, Wrench } from "lucide-react";
import { ExecutionPreview, EXAMPLE_STEPS } from "@/components/site/ExecutionPreview";
import { INTEGRATIONS, STATUS_LABEL, type IntegrationStatus } from "@/config/integrations";
import { CONTRACT_ADDRESS, officialXUrl } from "@/config/site";
import { ContractAddress } from "@/components/site/ContractAddress";
import { cx } from "@/components/ui/cx";
import { SDK_INSTALL_COMMAND, TUTORIAL_URL } from "@/lib/ingest/sdkRelease";

const CAPABILITIES = [
  { icon: Activity, title: "Execution tracing", body: "Reconstruct each run as an ordered timeline of tool calls, inputs, outputs and durations, read from your agent's own event log." },
  { icon: AlertTriangle, title: "Anomaly detection", body: "Surface unrecovered failures, repeated failures, retries, rejected actions and actions the agent itself marked high risk." },
  { icon: Wrench, title: "Tool & action analysis", body: "See which tools ran, with which arguments, what came back, and how every call ended: succeeded, failed, rejected or no result." },
  { icon: FileCheck2, title: "Evidence-backed reports", body: "Every finding names the steps and events it rests on, with a confidence level and the limits of what Solace could see." },
];

const STATUS_STYLE: Record<IntegrationStatus, string> = {
  available: "bg-accent-soft text-accent-text",
  experimental: "bg-warn-soft text-warn",
  planned: "bg-surface-2 text-ink-3",
};

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.36 5.77L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.09 14.43Z" />
    </svg>
  );
}

export default function LandingPage() {
  const xUrl = officialXUrl();
  return (
    <>
      <section className="mx-auto grid max-w-[1240px] items-center gap-12 px-4 pb-16 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.05fr_1fr] lg:gap-16 lg:px-8 lg:pb-24 lg:pt-24">
        <div>
          <h1 className="text-[44px] font-semibold leading-[1.02] tracking-[-0.045em] text-ink sm:text-[60px] lg:text-[72px]">
            Investigate what your agents do.
          </h1>
          <p className="mt-6 max-w-[520px] text-[17px] leading-relaxed text-ink-2 sm:text-[19px]">
            Reconstruct executions, trace actions, and uncover failures, anomalies, and unexpected behaviour.
          </p>
          <div className="mt-8 flex flex-col gap-3 min-[420px]:flex-row">
            <Link href="/app" className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-accent px-6 text-[15px] font-medium text-white hover:bg-accent-hover">
              Get started <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
            </Link>
            {xUrl && (
              <a href={xUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center justify-center gap-2 rounded-md border border-line-strong px-6 text-[15px] font-medium text-ink hover:bg-surface-2" data-testid="follow-x">
                <XIcon /> Follow us on X
              </a>
            )}
          </div>
          <p className="mt-5 text-[14px] text-ink-2">
            Building your own agent?{" "}
            <Link href="/#sdk" className="font-medium text-accent-text hover:underline" data-testid="hero-sdk-link">
              Instrument it with the Python SDK
            </Link>
            .
          </p>
          <ContractAddress address={CONTRACT_ADDRESS} />
        </div>
        <ExecutionPreview steps={EXAMPLE_STEPS} subtitle="Execution trace" status={{ label: "Completed", tone: "ok" }} example />
      </section>

      <section id="capabilities" className="border-t border-line">
        <div className="mx-auto max-w-[1240px] px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
          <h2 className="max-w-[640px] text-[30px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[36px]">From raw agent events to an explanation you can check.</h2>
          <div className="mt-10 grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITIES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="bg-surface p-6">
                <Icon className="size-6 text-accent-text" strokeWidth={1.75} aria-hidden />
                <h3 className="mt-4 text-[16px] font-semibold text-ink">{title}</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-ink-2">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="sdk" className="border-t border-line" data-testid="sdk-section">
        <div className="mx-auto grid max-w-[1240px] gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[1fr_1.1fr] lg:items-center lg:px-8 lg:py-20">
          <div>
            <p className="text-[12.5px] font-medium uppercase tracking-wide text-ink-3">Python SDK · experimental beta</p>
            <h2 className="mt-2 text-[30px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[36px]">Instrument any Python agent.</h2>
            <p className="mt-3 max-w-[560px] text-[15px] leading-relaxed text-ink-2">
              Three additions send your agent&apos;s runs to Solace: <code className="font-mono text-[13.5px]">init()</code>, a decorator on your tools, and{" "}
              <code className="font-mono text-[13.5px]">solace.run()</code> around each run. Every failed run becomes an investigation with a timeline, findings and a
              probable root cause. No dependencies beyond the standard library; by default only structure is sent, never inputs or outputs.
            </p>
            <ol className="mt-5 space-y-2 text-[14px] text-ink-2">
              <li><b className="text-ink">1.</b> Open the SDK page, accept the terms, and create a write-only ingestion key. No account needed.</li>
              <li><b className="text-ink">2.</b> Install the SDK and set <code className="font-mono text-[13px]">SOLACE_INGEST_KEY</code> and <code className="font-mono text-[13px]">SOLACE_ENDPOINT</code>.</li>
              <li><b className="text-ink">3.</b> Run your agent, then open the run in Solace.</li>
            </ol>
            <div className="mt-7 flex flex-col gap-3 min-[420px]:flex-row">
              <Link href="/app/sdk" className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-accent px-6 text-[15px] font-medium text-white hover:bg-accent-hover">
                Get an ingestion key <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
              </Link>
              <a href={TUTORIAL_URL} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center justify-center rounded-md border border-line-strong px-6 text-[15px] font-medium text-ink hover:bg-surface-2">
                Read the tutorial
              </a>
            </div>
          </div>
          <pre className="overflow-x-auto rounded-xl border border-line bg-surface-2 p-5 font-mono text-[12.5px] leading-relaxed text-ink">{`${SDK_INSTALL_COMMAND}

import solace_sdk as solace

solace.init(agent="trip-planner")

@solace.tool(kind="http")
def book_hotel(hotel: str) -> dict:
    ...

with solace.run("plan a weekend in Lisbon"):
    book_hotel("Casa Azul")

solace.flush()`}</pre>
        </div>
      </section>

      <section id="integrations" className="border-t border-line bg-surface-2">
        <div className="mx-auto max-w-[1240px] px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
          <h2 className="text-[30px] font-semibold leading-tight tracking-[-0.03em] text-ink sm:text-[36px]">Agents</h2>
          <p className="mt-3 max-w-[640px] text-[15px] leading-relaxed text-ink-2">
            Solace reads executions from the agent framework you already run, from traces you upload, and from public identifiers such as wallets and ERC-8004
            agent identities. Each source is labelled with what it can honestly do today.{" "}
            <Link href="/app/investigate" className="font-medium text-accent-text hover:underline" data-testid="investigate-link">Investigate an agent</Link>
          </p>
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {INTEGRATIONS.map(({ id, name, status, icon: Icon, description }) => (
              <li key={id} className="flex flex-col rounded-xl border border-line bg-surface p-5" data-testid={`integration-${id}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex size-10 items-center justify-center rounded-lg border border-line-strong">
                    <Icon className="size-5" strokeWidth={1.75} aria-hidden />
                  </span>
                  <span className={cx("rounded px-2 py-0.5 text-[12px] font-medium", STATUS_STYLE[status])}>{STATUS_LABEL[status]}</span>
                </div>
                <h3 className="mt-4 text-[15px] font-semibold text-ink">{name}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{description}</p>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-[13px] text-ink-3">
            Experimental: built and tested with real records or against the provider&apos;s published API, but not yet verified widely. Planned: not built yet.
          </p>
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto flex max-w-[1240px] flex-col items-start gap-6 px-4 py-16 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
          <div>
            <h2 className="text-[26px] font-semibold tracking-[-0.03em] text-ink">Connect your first agent.</h2>
            <p className="mt-2 text-[15px] text-ink-2">No account needed: instrument a Python agent with the SDK, or connect OpenHands Cloud with an API key, and investigate a real execution.</p>
          </div>
          <div className="flex flex-col gap-3 min-[420px]:flex-row">
            <Link href="/app/sdk" className="inline-flex h-12 items-center gap-2 rounded-md bg-accent px-6 text-[15px] font-medium text-white hover:bg-accent-hover">
              Start with the Python SDK <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
            </Link>
            <Link href="/app/connect" className="inline-flex h-12 items-center gap-2 rounded-md border border-line-strong px-6 text-[15px] font-medium text-ink hover:bg-surface-2">
              Connect OpenHands Cloud
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
