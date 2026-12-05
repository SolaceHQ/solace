import type { Metadata } from "next";
import { NETWORKS } from "@/config/chains";
import { RPC_ENDPOINTS } from "@/config/rpc.server";
import { PageHeader } from "@/components/layout/PageHeader";
import Link from "next/link";
import { Panel } from "@/components/ui/primitives";
import { SDK_INSTALL_COMMAND, TUTORIAL_URL } from "@/lib/ingest/sdkRelease";

export const metadata: Metadata = { title: "Docs & methodology" };

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-5 text-sm font-semibold text-ink first:mt-0">{children}</h3>;
}
function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{children}</p>;
}

export default function DocsPage() {
  const m = NETWORKS.mainnet;
  const t = NETWORKS.testnet;
  return (
    <>
      <PageHeader eyebrow="Docs" title="Docs & methodology" description="How Solace reconstructs activity, what it can and cannot see, and how to read its output." />
      <div className="grid max-w-4xl gap-5">
        <Panel title="Python SDK (experimental beta)" id="sdk">
          <P>
            Instrument your own Python agent and investigate its runs in Solace. The SDK records each run&apos;s tool calls (name, kind, timing, status, and, only
            if you opt in, inputs, outputs and error messages, redacted before they are sent) and sends them in batches to your workspace.
          </P>
          <H>Get started</H>
          <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[13.5px] text-ink-2">
            <li>Open the <Link href="/app/sdk" className="font-medium text-accent-text hover:underline">SDK page</Link>, accept the terms and privacy policy, and create an ingestion key. No account is needed.</li>
            <li>Install the SDK (Python 3.9+, needs Git): <code className="break-all font-mono text-[12.5px]">{SDK_INSTALL_COMMAND}</code></li>
            <li>Set <code className="font-mono text-[12.5px]">SOLACE_INGEST_KEY</code> and <code className="font-mono text-[12.5px]">SOLACE_ENDPOINT=https://www.solace.fast</code>, then add <code className="font-mono text-[12.5px]">solace.init()</code>, <code className="font-mono text-[12.5px]">@solace.tool</code> and <code className="font-mono text-[12.5px]">solace.run()</code>.</li>
          </ol>
          <P>
            Step by step, with a runnable example agent and Windows instructions:{" "}
            <a href={TUTORIAL_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-text hover:underline">the Python SDK tutorial</a>.
          </P>
          <H>Limits</H>
          <P>
            Ingestion keys are write-only and scoped to one workspace. Each workspace has a daily request quota and a storage limit; raw events are deleted after 7
            days and SDK reports after 30 days. The service has overall capacity limits and may pause ingestion when they are reached. The SDK is not on PyPI yet.
            See the <Link href="/privacy" className="font-medium text-accent-text hover:underline">privacy policy</Link> for exactly what is collected.
          </P>
        </Panel>
        <Panel title="Agent investigations" id="agents">
          <P>
            Solace reconstructs an AI agent&apos;s execution from the agent framework&apos;s own event records. The first integration is OpenHands Cloud
            (experimental): Solace reads a conversation&apos;s events through the OpenHands REST API with an API key you provide, and only ever sends read requests.
          </P>
          <H>What a reconstruction contains</H>
          <P>
            An ordered timeline of tool calls (paired with their results by tool-call id), messages and errors, with inputs, outputs and the time between
            each call and its result. Each call is marked succeeded, failed, rejected or no result recorded.
          </P>
          <H>Findings</H>
          <P>
            Failed calls are grouped into incidents: calls with the same tool and target belong to one incident from the first failure until an attempt
            succeeds or the run ends. One problem is one finding, however many attempts it took. Each finding has a recommendation.
          </P>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13.5px] text-ink-2">
            <li><b className="text-ink">Run ended with an error</b> (high): the conversation or agent server recorded an error, linked to the last unresolved problem before it.</li>
            <li><b className="text-ink">Unresolved failure</b> (high when the run ended on it, otherwise medium): an operation whose last attempt failed.</li>
            <li><b className="text-ink">Recovered failure</b> (low; medium when identical retries were wasted, or a permission or not-found error cleared without any change): recorded as an identical retry, a changed retry, or fixed then re-ran.</li>
            <li><b className="text-ink">Blocked action</b> (medium): a call was rejected by the user or a hook.</li>
            <li><b className="text-ink">Recurring pattern</b> (medium): the same kind of failure on two or more different operations, pointing to a shared cause.</li>
            <li><b className="text-ink">High-risk action</b> and <b className="text-ink">missing result</b>: the agent&apos;s own HIGH risk rating (folded into another finding when one covers the call), and calls with no recorded result.</li>
          </ul>
          <P>
            Failures are categorised (permission, not found, timeout, network, tests failed, command failed, tool or agent error, rejected) from recorded
            fields where possible, otherwise from the output text at lower confidence. The probable root cause is the latest unresolved failure before an
            error ending; it is always marked as inferred, because the agent does not record why it stopped. Every finding lists the timeline steps and raw
            event ids it rests on, and each step links back to the findings that cite it.
          </P>
          <H>Limits</H>
          <P>Anything the agent did without producing an event is invisible. Long inputs and outputs are shortened to 2,000 characters. Very long conversations are read up to 500 events, and the report says so.</P>
          <H>Your workspace and your data</H>
          <P>
            There are no accounts. The workspace is tied to your browser by a random, HttpOnly cookie; only its hash is stored. Agent API keys are encrypted
            at rest and never sent back to the browser. Everything in a workspace is visible only to the browser holding its cookie, and is deleted after 30
            days without use or when you delete the workspace in Settings.
          </P>
        </Panel>
        <Panel title="Provenance model">
          <P>Every fact in Solace carries one of four labels.</P>
          <ul className="mt-3 space-y-2 text-[13.5px] text-ink-2">
            <li><b className="text-ink">Verified:</b> read directly from Robinhood Chain over JSON-RPC (transactions, receipts, logs, balances, bytecode).</li>
            <li><b className="text-ink">Derived:</b> deterministic computation over verified data, such as fees and net balance changes.</li>
            <li><b className="text-ink">Inferred:</b> an interpretation, such as “this is a swap”. Always shown with a confidence level, a rationale and the evidence (log indexes, calls) it rests on.</li>
            <li><b className="text-ink">Unavailable:</b> the data source cannot provide it. Solace never substitutes a guess.</li>
          </ul>
        </Panel>
        <Panel title="How transaction reconstruction works">
          <H>1. Fetch</H>
          <P>The transaction, receipt and block are read in one batch. Token contracts are queried for name, symbol and decimals. Pool contracts are queried for their token pair. For V4-style pools, pool currencies are recovered from the PoolManager&apos;s Initialize event.</P>
          <H>2. Decode</H>
          <P>Logs are decoded against a registry of well-known event signatures (ERC-20, ERC-721, ERC-1155, WETH, V2, V3 and V4-style pools, ownership and proxy events). Unrecognised logs are shown raw. Calldata selectors are matched against known functions; selector matches are inferred because selectors can collide.</P>
          <H>Robinhood stock tokens</H>
          <P>Stock tokens implement ERC-8056 (Scaled UI Amount). Alongside the standard Transfer they emit TransferWithScaledUI, whose second amount equals the raw amount times the token&apos;s uiMultiplier (corporate actions such as splits and dividends). Solace pairs the two events and shows the share amount next to the raw token amount. Net balance changes use raw units.</P>
          <H>Signature coverage</H>
          <P>On a 42,348-log mainnet sample, 76.6% of logs are fully decoded with meaning, 80.1% have their arguments decoded, and 84.7% are at least named. Events identified only by a public signature database are labelled &quot;signature match&quot;; their arguments are decoded only when the parameter layout is unambiguous.</P>
          <H>3. Correlate</H>
          <P>Transfers are extracted from events. Each swap event is joined with the pool&apos;s token pair and with transfer logs into and out of that pool. When the swap amounts, the pair and the transfers agree, confidence is high. Fewer agreeing signals lower the confidence. Any leg settled in native ETH is capped at medium, because internal ETH transfers are not observable on this RPC. Correlation windows are bounded by the previous and next swap on the same pool.</P>
          <H>4. Explain</H>
          <P>Net balance changes are computed per address. The sender (or the called contract, when the sender&apos;s balances do not move) is treated as the actor. Interpretations are produced with rationale and evidence. Steps are ordered by log index, which is the order events were emitted.</P>
        </Panel>
        <Panel title="Transaction finality">
          <P>Solace reports Robinhood&apos;s three documented finality stages for the block containing a transaction:</P>
          <ul className="mt-3 list-disc space-y-2 pl-4 text-[13.5px] text-ink-2">
            <li><b className="text-ink">Soft confirmation:</b> the sequencer executed and ordered the transaction. Reversible only if the sequencer posts a batch with a different order.</li>
            <li><b className="text-ink">Posted to Ethereum:</b> the batch containing the block is on Ethereum. Ordering is fixed unless Ethereum reorganizes. Marked &quot;L1 safe&quot; once the L1 block is safe.</li>
            <li><b className="text-ink">Ethereum finality:</b> the L1 block carrying the batch is finalized. Irreversible.</li>
          </ul>
          <P>
            Stages come from the RPC&apos;s safe and finalized block tags and Arbitrum&apos;s NodeInterface batch lookup, never from block or confirmation counts. If signals
            disagree, the lower stage is shown. Finality is distinct from the 7-day withdrawal challenge period for bridging to Ethereum.
          </P>
        </Panel>
        <Panel title="Verified token identity">
          <P>
            Whether a token is official is decided only by its contract address. Robinhood&apos;s Token Contracts page states that a token with a matching name or ticker at a
            different address is not the official token. Solace checks every token against three sources:
          </P>
          <ul className="mt-3 list-disc space-y-2 pl-4 text-[13.5px] text-ink-2">
            <li><b className="text-ink">Robinhood documentation:</b> core tokens (WETH, USDG) from the Token Contracts and Protocol Contracts pages.</li>
            <li><b className="text-ink">Robinhood asset registry:</b> stock tokens from api.robinhood.com/rhj/assets, the same source the documentation uses for its live table. Cached for an hour. If unreachable, Solace uses the last good copy, then a dated snapshot, and says so.</li>
            <li><b className="text-ink">On-chain cross-check:</b> each official stock token&apos;s uid() must equal its registry id, and its symbol() must match the official symbol. Failed or unreadable checks are shown, never hidden.</li>
          </ul>
          <P>
            Tokens that are not official but reuse an official symbol or name, including case, invisible-character and homoglyph variants, are marked high risk. Tokens that
            reference Robinhood in their name are marked medium. Tokens whose symbol only contains a long official symbol (often wrappers or receipts) get a notice. Search by
            ticker returns official tokens only.
          </P>
        </Panel>
        <Panel title="Known limitations">
          <ul className="list-disc space-y-2 pl-4 text-[13.5px] text-ink-2">
            <li>The public Robinhood Chain RPC does not expose debug_* or trace_* methods. Internal calls, internal ETH transfers and revert reasons are not visible.</li>
            <li>eth_getLogs is limited to {m.maxLogBlockSpan.toLocaleString("en-US")} blocks per query without an address filter (about one hour on mainnet). Wallet scans therefore cover an explicit block range and can be paged backwards.</li>
            <li>The public RPC is not an archive node for state: historical balances are not available.</li>
            <li>Finality is read from the Robinhood Chain RPC, not from an Ethereum node. It reflects what that RPC reports at the time of the check.</li>
            <li>The public RPC is rate limited. Solace caches immutable data, bounds concurrency and retries with backoff, and reports a rate-limit error rather than partial fabricated output.</li>
            <li>Token metadata is self-reported by contracts and is not proof of identity.</li>
          </ul>
        </Panel>
        <Panel title="Data sources">
          <ul className="space-y-2 text-[13.5px] text-ink-2">
            <li><b className="text-ink">{m.name}</b> (chain ID {m.chainId}): RPC {RPC_ENDPOINTS.mainnet.defaultUrl}, explorer {m.explorerUrl}</li>
            <li><b className="text-ink">{t.name}</b> (chain ID {t.chainId}): RPC {RPC_ENDPOINTS.testnet.defaultUrl}, explorer {t.explorerUrl}</li>
            <li>Chain IDs and explorers are taken from the official documentation at {m.docsUrl}. RPC endpoints were verified by calling eth_chainId. Operators can point Solace at a provider endpoint with the SOLACE_RPC_URL_MAINNET and SOLACE_RPC_URL_TESTNET environment variables.</li>
          </ul>
        </Panel>
        <Panel title="Privacy">
          <P>Solace has no accounts. On-chain saved investigations, notes and history are stored only in your browser. Agent workspaces are anonymous and tied to your browser by a cookie; see the agent investigations section. Lookups are proxied through the Solace server to the RPC and are not logged with identifiers. The full{" "}
            <Link href="/privacy" className="font-medium text-accent-text hover:underline">privacy policy</Link> and{" "}
            <Link href="/terms" className="font-medium text-accent-text hover:underline">terms of use</Link> describe what is collected and how it is handled.</P>
        </Panel>
      </div>
    </>
  );
}
