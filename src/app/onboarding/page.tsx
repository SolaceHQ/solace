import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Check } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { cx } from "@/components/ui/cx";
import { ConnectPanel } from "@/components/workspace/ConnectPanel";
import { ConnectionOutcome, ConversationPicker } from "@/components/workspace/agent";
import { PendingButton, VerifyForm } from "@/components/workspace/forms";
import { logoutAction } from "@/lib/auth/actions";
import { requireUser } from "@/lib/auth/session";
import { onboardingStepAction } from "@/lib/workspace/actions";
import { listAgents, onboardingStep, type OnboardingStep } from "@/lib/workspace/service";

export const metadata: Metadata = { title: "Get set up", robots: { index: false } };

const STEPS: { id: Exclude<OnboardingStep, "done">; label: string }[] = [
  { id: "welcome", label: "Welcome" },
  { id: "connect", label: "Connect" },
  { id: "verify", label: "Verify" },
  { id: "investigate", label: "First investigation" },
];

function StepButton({ step, agent, children, variant = "primary" }: { step: OnboardingStep; agent?: string; children: React.ReactNode; variant?: "primary" | "secondary" }) {
  return (
    <form action={onboardingStepAction}>
      <input type="hidden" name="step" value={step} />
      {agent && <input type="hidden" name="agent" value={agent} />}
      <PendingButton variant={variant} pendingLabel="One moment…">{children}</PendingButton>
    </form>
  );
}

export default async function OnboardingPage({ searchParams }: PageProps<"/onboarding">) {
  const user = await requireUser("/onboarding");
  const step = await onboardingStep(user.id);
  if (step === "done") redirect("/app");
  const sp = await searchParams;
  const agents = await listAgents(user.id);
  const requested = typeof sp.agent === "string" ? agents.find((a) => a.id === sp.agent) : undefined;
  const agent = requested ?? agents[agents.length - 1];
  const current = STEPS.findIndex((s) => s.id === step);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-[1100px] items-center justify-between gap-4 px-4 sm:px-6">
          <Logo />
          <div className="flex items-center gap-1">
            <form action={onboardingStepAction}>
              <input type="hidden" name="step" value="done" />
              <button type="submit" className="h-10 rounded-md px-3 text-[14px] text-ink-2 hover:bg-surface-2 hover:text-ink">Skip setup</button>
            </form>
            <form action={logoutAction}>
              <button type="submit" className="h-10 rounded-md px-3 text-[14px] text-ink-2 hover:bg-surface-2 hover:text-ink">Sign out</button>
            </form>
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-[1100px] px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
        <ol className="mb-10 flex flex-wrap gap-x-6 gap-y-2" aria-label="Setup progress" data-testid="onboarding-steps">
          {STEPS.map((s, i) => (
            <li key={s.id} className="flex items-center gap-2 text-[13.5px]" aria-current={i === current ? "step" : undefined}>
              <span className={cx("flex size-6 items-center justify-center rounded-full border text-[12px] font-semibold", i < current ? "border-accent bg-accent text-white" : i === current ? "border-accent text-accent-text" : "border-line-strong text-ink-3")}>
                {i < current ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : i + 1}
              </span>
              <span className={i === current ? "font-medium text-ink" : "text-ink-3"}>{s.label}</span>
            </li>
          ))}
        </ol>

        {step === "welcome" && (
          <section className="max-w-[620px]">
            <h1 className="text-[36px] font-semibold leading-tight tracking-[-0.04em] text-ink sm:text-[44px]">Welcome to Solace. Let&apos;s connect your first agent.</h1>
            <p className="mt-4 text-[16px] leading-relaxed text-ink-2">
              Solace reads your agent&apos;s own execution records and reconstructs what it did: every tool call, its input and output, how long it took, and whether it failed or was retried. Findings always point back to the events they come from.
            </p>
            <p className="mt-3 text-[14px] text-ink-3">Setup takes a few minutes: connect, verify, then investigate one execution. You can stop at any point and pick up where you left off.</p>
            <div className="mt-8">
              <StepButton step="connect">Connect an agent</StepButton>
            </div>
          </section>
        )}

        {step === "connect" && (
          <section>
            <h1 className="mb-2 text-[30px] font-semibold tracking-[-0.035em] text-ink">Connect your agent</h1>
            <p className="mb-8 text-[15px] text-ink-2">OpenHands Cloud is the first supported framework.</p>
            <ConnectPanel onboarding />
            <div className="mt-6 flex flex-wrap gap-2">
              <StepButton step="welcome" variant="secondary">Back</StepButton>
              {agents.length > 0 && (
                <StepButton step="verify" variant="secondary" agent={agent?.id}>
                  Use my existing connection
                </StepButton>
              )}
            </div>
          </section>
        )}

        {step === "verify" &&
          (agent ? (
            <section className="max-w-[640px]">
              <h1 className="text-[30px] font-semibold tracking-[-0.035em] text-ink">Verify the connection</h1>
              <p className="mt-2 text-[15px] text-ink-2">
                Solace checks <b>{agent.name}</b> by asking OpenHands for the profile that belongs to the key.
              </p>
              <div className="mt-6 space-y-4">
                <ConnectionOutcome agent={agent} />
                {agent.status !== "connected" && <VerifyForm agentId={agent.id} label={agent.status === "pending" ? "Verify connection" : "Try again"} />}
              </div>
              <div className="mt-8 flex flex-wrap gap-2">
                {agent.status === "connected" ? (
                  <StepButton step="investigate" agent={agent.id}>Continue</StepButton>
                ) : (
                  <StepButton step="connect" variant="secondary">Use a different key</StepButton>
                )}
              </div>
            </section>
          ) : (
            <section className="max-w-[640px]">
              <h1 className="text-[30px] font-semibold tracking-[-0.035em] text-ink">No connection to verify</h1>
              <p className="mt-2 text-[15px] text-ink-2">Add a connection first.</p>
              <div className="mt-6"><StepButton step="connect">Connect an agent</StepButton></div>
            </section>
          ))}

        {step === "investigate" && (
          <section className="max-w-[820px]">
            <h1 className="text-[30px] font-semibold tracking-[-0.035em] text-ink">Investigate your first execution</h1>
            <p className="mt-2 text-[15px] text-ink-2">Choose a conversation. Solace reads its events and reconstructs the execution; nothing in OpenHands is changed.</p>
            <div className="mt-6 rounded-xl border border-line bg-surface p-4 sm:p-5">
              {agent ? <ConversationPicker agent={agent} userId={user.id} onboarding /> : <p className="text-[14px] text-ink-2">No connected agent.</p>}
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <StepButton step="verify" variant="secondary" agent={agent?.id}>Back</StepButton>
              <StepButton step="done" variant="secondary">Skip and open the workspace</StepButton>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
