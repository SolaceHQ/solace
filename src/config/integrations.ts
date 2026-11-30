import type { LucideIcon } from "lucide-react";
import { Box, Layers, Server, Waypoints } from "lucide-react";

/**
 * Agent framework integrations and their honest status.
 *  - available:    works end to end and has been verified against the live service.
 *  - experimental: implemented against the provider's published API reference, but not yet verified
 *                  against a live account; may need changes.
 *  - planned:      not implemented. Listed so users know it is intended, never as working.
 * Icons are generic (no third-party logos).
 */
export type IntegrationStatus = "available" | "experimental" | "planned";

export interface Integration {
  id: string;
  name: string;
  framework: string;
  status: IntegrationStatus;
  icon: LucideIcon;
  description: string;
  /** Only for integrations that can be connected today. */
  connect?: { docsUrl: string; keyUrl: string; defaultBaseUrl: string };
}

export const INTEGRATIONS: Integration[] = [
  {
    id: "openhands-cloud",
    name: "OpenHands Cloud",
    framework: "OpenHands",
    status: "experimental",
    icon: Box,
    description: "Reads your OpenHands Cloud conversations and their events (tool calls, results, errors) through the OpenHands REST API, using an API key you create.",
    connect: {
      docsUrl: "https://docs.openhands.dev/openhands/usage/cloud/cloud-api",
      keyUrl: "https://app.all-hands.dev/settings/api-keys",
      defaultBaseUrl: "https://app.all-hands.dev",
    },
  },
  { id: "openhands-self-hosted", name: "OpenHands (self-hosted)", framework: "OpenHands", status: "planned", icon: Server, description: "Investigating executions from a self-hosted OpenHands server. Not supported yet." },
  { id: "goose", name: "Goose", framework: "Goose", status: "planned", icon: Waypoints, description: "Not supported yet." },
  { id: "openclaw", name: "OpenClaw", framework: "OpenClaw", status: "planned", icon: Layers, description: "Not supported yet." },
];

export const STATUS_LABEL: Record<IntegrationStatus, string> = { available: "Available", experimental: "Experimental", planned: "Planned" };
