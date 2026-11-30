import type { Metadata } from "next";
import { ConnectPanel } from "@/components/workspace/ConnectPanel";
import { WsHeader } from "@/components/workspace/ui";

export const metadata: Metadata = { title: "Connect agent" };

export default async function ConnectPage() {
  return (
    <>
      <WsHeader title="Connect an agent" description="Solace reads an agent's executions through its framework's API. Connect one, verify it, then investigate." />
      <ConnectPanel />
    </>
  );
}
