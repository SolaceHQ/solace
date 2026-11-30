"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { throttle } from "@/lib/auth/throttle";
import { OPENHANDS_CLOUD_URL, validBaseUrl } from "@/lib/agents/openhands";
import { addAgent, getAgent, investigateConversation, ONBOARDING_STEPS, removeAgent, setOnboardingStep, verifyAgent, type OnboardingStep, type Troubleshooting } from "./service";

/**
 * Workspace actions. Each one re-checks the session and scopes every query to the signed-in user.
 */
export interface ConnectState {
  error?: string;
  fields?: Record<string, string>;
  values?: { name?: string; baseUrl?: string };
}

export interface VerifyState {
  status?: "connected" | "failed";
  problem?: Troubleshooting | null;
  account?: string | null;
  error?: string;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v : "";
};

const connectSchema = z.object({
  name: z.string().trim().min(1, "Give this connection a name.").max(80, "Use at most 80 characters."),
  apiKey: z.string().trim().min(8, "Paste the API key from OpenHands Cloud.").max(500, "That does not look like an OpenHands API key."),
  baseUrl: z.string().trim().max(200),
});

/** Store an OpenHands Cloud connection, verify it immediately, then show the result. */
export async function connectAgentAction(_: ConnectState, form: FormData): Promise<ConnectState> {
  const user = await requireUser();
  const onboarding = str(form, "onboarding") === "1";
  const values = { name: str(form, "name"), baseUrl: str(form, "baseUrl") || OPENHANDS_CLOUD_URL };
  const parsed = connectSchema.safeParse({ name: values.name, apiKey: str(form, "apiKey"), baseUrl: values.baseUrl });
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const i of parsed.error.issues) fields[String(i.path[0])] ??= i.message;
    return { fields, values };
  }
  const base = validBaseUrl(parsed.data.baseUrl);
  if (!base) return { fields: { baseUrl: "Use the https:// address of your OpenHands server." }, values };
  if (!throttle(`connect:${user.id}`, 20, 15 * 60_000).ok) return { error: "Too many connection attempts. Wait a few minutes and try again.", values };
  const agent = await addAgent(user.id, { name: parsed.data.name, baseUrl: base, apiKey: parsed.data.apiKey });
  const { agent: verified } = await verifyAgent(user.id, agent.id);
  if (onboarding) {
    await setOnboardingStep(user.id, "verify");
    redirect(`/onboarding?agent=${verified.id}`);
  }
  redirect(`/app/agents/${verified.id}`);
}

/** Re-run verification for a stored connection. */
export async function verifyAgentAction(_: VerifyState, form: FormData): Promise<VerifyState> {
  const user = await requireUser();
  const agentId = str(form, "agentId");
  if (!(await getAgent(user.id, agentId))) return { error: "This connection no longer exists." };
  if (!throttle(`verify:${user.id}`, 30, 15 * 60_000).ok) return { error: "Too many verification attempts. Wait a few minutes and try again." };
  const { agent, problem } = await verifyAgent(user.id, agentId);
  revalidatePath("/app", "layout");
  revalidatePath("/onboarding");
  return { status: agent.status === "connected" ? "connected" : "failed", problem, account: agent.account };
}

/** Investigate one conversation and open the result. */
export async function investigateAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const agentId = str(form, "agentId");
  const conversationId = str(form, "conversationId");
  if (!throttle(`investigate:${user.id}`, 30, 15 * 60_000).ok) redirect(`/app/agents/${agentId}?error=rate-limited`);
  const id = await investigateConversation(user.id, agentId, conversationId);
  if (str(form, "onboarding") === "1") await setOnboardingStep(user.id, "done");
  revalidatePath("/app", "layout");
  redirect(`/app/investigations/${id}`);
}

export async function removeAgentAction(form: FormData): Promise<void> {
  const user = await requireUser();
  await removeAgent(user.id, str(form, "agentId"));
  revalidatePath("/app", "layout");
  redirect("/app/agents?removed=1");
}

/** Move through onboarding (forward, back, or finish). Only known steps are accepted. */
export async function onboardingStepAction(form: FormData): Promise<void> {
  const user = await requireUser();
  const step = str(form, "step");
  if (!(ONBOARDING_STEPS as readonly string[]).includes(step)) redirect("/onboarding");
  await setOnboardingStep(user.id, step as OnboardingStep);
  const agent = str(form, "agent");
  redirect(step === "done" ? "/app" : `/onboarding${agent ? `?agent=${encodeURIComponent(agent)}` : ""}`);
}
