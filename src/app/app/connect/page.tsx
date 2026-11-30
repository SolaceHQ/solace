import type { Metadata } from "next";
import { ConnectPanel } from "@/components/workspace/ConnectPanel";
import { WsHeader } from "@/components/workspace/ui";
import { requireUser } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Connect agent" };

export default async function ConnectPage() {
  await requireUser("/app/connect");
  return (
    <>
      <WsHeader title="Connect an agent" description="Solace reads an agent's executions through its framework's API. Connect one, verify it, then investigate." />
      <ConnectPanel />
    </>
  );
}
