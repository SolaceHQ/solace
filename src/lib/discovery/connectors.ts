/**
 * The evidence sources Solace can investigate from, with an honest status for each:
 *   available     built and verified against real data;
 *   experimental  built and tested with real records, but young or narrow;
 *   planned       not built. Shown so users know where things stand, never presented as working.
 * Frameworks are sources, not products: most reach Solace through a shared route (OpenTelemetry).
 */
import { NOMAD_CONNECTOR_IDS, nomadEnabled } from "./nomadFlag";

export type ConnectorStatus = "available" | "experimental" | "planned";
export type ConnectorKind = "identifier" | "file" | "workspace";

export interface ConnectorInfo {
  id: string;
  name: string;
  kind: ConnectorKind;
  status: ConnectorStatus;
  /** What the user gives Solace. */
  accepts: string;
  /** What evidence comes back, and what does not. */
  evidence: string;
}

export const CONNECTORS: ConnectorInfo[] = [
  { id: "robinhood-chain", name: "Robinhood Chain", kind: "identifier", status: "available", accepts: "Wallet address, transaction hash, or an explorer link", evidence: "Transactions with verified status, sender, block and time; token transfers in a recent block range; balance and nonce. The public RPC cannot list every transaction a wallet sent." },
  { id: "erc8004", name: "ERC-8004 agent identities", kind: "identifier", status: "experimental", accepts: "erc8004:<id> or eip155:<chain>:<registry>:<id> (Robinhood Chain)", evidence: "Owner, inline registration file, declared agent wallet, and the identity's registration and transfer transactions. Remote registration files are not fetched yet." },
  { id: "directory", name: "Public agent directory", kind: "identifier", status: "experimental", accepts: "<platform>:<agent>, e.g. nomad:nomad-ai, or a listed profile URL", evidence: "Wallets, identities and feeds an agent's operator publishes, each cited and treated as a claim. One entry so far (Nomad AI)." },
  { id: "nomad-onchain", name: "Nomad agents (on-chain)", kind: "identifier", status: "experimental", accepts: "nomad:agent:<token id>, or a Nomad agent wallet or main account address", evidence: "The agent's token and creator (verified), its wallet (inferred from set-up time, with confidence), and each gas-sponsored operation decoded and checked against its receipt: trades on Stoa, approvals, transfers and mints. For each, the signing key is derived from the operation (the account's owner key or a session key); that a session key is Nomad's runner is an inference, since the chain records the key, not who holds it. A run that did not trade leaves no record; Nomad's run records are not read." },
  { id: "nomad-runs", name: "Nomad run records", kind: "workspace", status: "planned", accepts: "An agent creator's own Nomad account, with their consent", evidence: "Not built. What each run checked, what its models answered and why it traded or not are private to the creator; Nomad offers no read-only access for them yet." },
  { id: "public-feed", name: "Public agent feeds", kind: "identifier", status: "experimental", accepts: "Through a directory entry", evidence: "The lines an agent publishes about its own runs: self-reported, without timestamps." },
  { id: "import-opentelemetry", name: "OpenTelemetry traces (OTLP/JSON)", kind: "file", status: "experimental", accepts: "A Collector file-exporter file or OTLP/JSON export, with OpenInference or GenAI semantic-convention attributes", evidence: "Tool calls with inputs, outputs and errors; agents; handoffs; concurrency. Tested through OpenInference with LangGraph, the OpenAI Agents SDK, CrewAI and the Claude Agent SDK." },
  { id: "import-openai-agents", name: "OpenAI Agents SDK traces", kind: "file", status: "experimental", accepts: "The SDK's own trace export (spans from a TracingProcessor)", evidence: "Function calls, agents, handoffs, guardrails. The SDK redacts tool error details by default." },
  { id: "import-openhands", name: "OpenHands event files", kind: "file", status: "experimental", accepts: "Conversation events as JSON (array, { items }, or { conversation, events })", evidence: "The same reconstruction as a connected OpenHands account, from a file." },
  { id: "openhands", name: "OpenHands Cloud", kind: "workspace", status: "experimental", accepts: "A connected agent's conversation id", evidence: "Conversation events read through the OpenHands API with your key." },
  { id: "solace-sdk", name: "Solace Python SDK", kind: "workspace", status: "experimental", accepts: "A run id sent to this workspace", evidence: "Runs your instrumented agent sent, with content capture off by default." },
  { id: "langchain", name: "LangChain / LangGraph", kind: "file", status: "experimental", accepts: "Through OpenTelemetry (OpenInference instrumentor)", evidence: "Tested with a LangGraph ReAct agent. No direct LangSmith connection." },
  { id: "crewai", name: "CrewAI", kind: "file", status: "experimental", accepts: "Through OpenTelemetry (OpenInference CrewAI instrumentor)", evidence: "Tested with a two-agent crew (CrewAI 1.15): agents, tool calls per agent, errors. Tool calls are recorded only for agents using function calling; text (ReAct) agents produce agent spans only, and the report says so. No model-call spans." },
  { id: "autogen-llamaindex", name: "AutoGen, LlamaIndex", kind: "file", status: "planned", accepts: "Through OpenTelemetry instrumentors", evidence: "Expected to work through the OpenTelemetry import, but not tested with real traces yet." },
  { id: "anthropic", name: "Claude Agent SDK", kind: "file", status: "experimental", accepts: "Through OpenTelemetry (OpenInference Claude Agent SDK instrumentor)", evidence: "Tested with the SDK and its bundled Claude Code CLI: built-in tools (Bash, Read), in-process MCP tools, failures with their messages, parallel tool calls. No model-call spans. Agents built directly on the Anthropic API need their own instrumentation." },
  { id: "langsmith-langfuse", name: "LangSmith and Langfuse APIs", kind: "identifier", status: "planned", accepts: "A trace id with an API key", evidence: "Not built." },
  { id: "otlp-live", name: "Live OpenTelemetry ingestion", kind: "workspace", status: "planned", accepts: "An OTLP/HTTP endpoint per workspace", evidence: "Not built. Traces can be uploaded as files today." },
  { id: "evm-chains", name: "Other EVM chains", kind: "identifier", status: "planned", accepts: "Addresses and identities on Ethereum, Base and others", evidence: "Not built: Solace reads Robinhood Chain only." },
];

export const STATUS_LABEL: Record<ConnectorStatus, string> = { available: "Available", experimental: "Experimental", planned: "Planned" };

/**
 * The connectors this deployment offers: every row, less the Nomad rows unless the experimental Nomad
 * connector is enabled (SOLACE_NOMAD_ENABLED). Use this, not CONNECTORS, for anything shown or returned.
 */
export const listConnectors = (): ConnectorInfo[] => (nomadEnabled() ? CONNECTORS : CONNECTORS.filter((c) => !NOMAD_CONNECTOR_IDS.includes(c.id)));
