import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, LH, LList } from "@/components/site/LegalPage";
import { TERMS_VERSION } from "@/lib/ingest/terms";
import { SOLACE_GITHUB_URL, SOLACE_X_URL } from "@/config/site";

export const metadata: Metadata = { title: "Privacy policy", description: "What Solace collects, why, how long it is kept, and how to delete it." };

/**
 * Every statement here describes what the code does (see docs/proposals/legal-licence-privacy-terms.md
 * for the inventory it was written from). Change the code and this page together.
 */
export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" version={TERMS_VERSION}>
      <p>
        Solace reconstructs what AI agents did and reports evidence-backed findings. This policy explains what Solace stores when you use the website, the
        workspace and the Python SDK, why, for how long, and how to delete it. Solace is an experimental service in beta.
      </p>

      <LH>In short</LH>
      <LList>
        <li>There are no accounts. You do not give Solace your name or email address to use it.</li>
        <li>A workspace is anonymous and tied to your browser by a cookie. Everything in it is visible only to browsers attached to it.</li>
        <li>By default the SDK sends only the structure of your agent&apos;s runs, never inputs, outputs or messages. Content is sent only if you turn capture on.</li>
        <li>You can delete a workspace and everything in it at any time, in <Link href="/app/settings" className="font-medium text-accent-text hover:underline">Settings</Link>.</li>
        <li>Solace does not sell data, show ads, use analytics or tracking scripts, or send your data to AI model providers.</li>
      </LList>

      <LH>What Solace stores</LH>
      <p><b className="text-ink">Your workspace.</b> When you first create something (a workspace, a key, an agent connection), Solace creates an anonymous workspace and sets
        an HttpOnly cookie (<code className="font-mono text-[13.5px]">solace_workspace</code>) holding a random token. Only a hash of the token is stored. For each browser
        attached to the workspace, Solace stores a short label derived from the browser&apos;s user agent (for example, &ldquo;Chrome on Windows&rdquo;) and when it was last seen,
        so you can recognise and revoke browsers. The workspace keeps an activity log of what was done in it (keys created, browsers attached, investigations made).</p>
      <p><b className="text-ink">Python SDK data.</b> When your agent sends runs with an ingestion key, Solace stores the events it receives:</p>
      <LList>
        <li>Always: run and tool names, tool kinds, timings, statuses, exit codes, error types and codes, the agent and model names and tags you set, the SDK version,
          per-run counters, and a fingerprint of each call&apos;s arguments that is computed with a key that never leaves your process (it lets Solace recognise identical
          retries without seeing the arguments).</li>
        <li>Only if you turn content capture on: the inputs, outputs, error messages and chat messages you choose to capture, and call targets (such as URLs). Captured
          text is redacted by the SDK before it is sent and again by Solace before it is stored. Redaction matches known secret patterns (tokens, keys, passwords,
          connection strings); it can miss secrets and is not a guarantee, so capture only what you are entitled to send.</li>
        <li>About each ingestion key: a hash of the key (never the key itself), its name, when it was created, last used and revoked, counts of accepted, duplicate and
          rejected events, and the SDK&apos;s last delivery report.</li>
        <li>When you enable SDK ingestion: the time and the version of these terms that were accepted.</li>
      </LList>
      <p><b className="text-ink">OpenHands Cloud connections.</b> If you connect OpenHands Cloud, Solace stores the API key you provide, encrypted at rest (AES-256-GCM),
        and reads your conversations&apos; events with read-only requests to build investigations. The key is never shown again or sent back to your browser.</p>
      <p><b className="text-ink">Investigations.</b> Reports built from SDK runs or OpenHands conversations: timelines, findings and the evidence they cite.</p>
      <p><b className="text-ink">Agent investigations from an identifier or a file.</b> When you investigate an identifier (a wallet, a transaction, an ERC-8004 identity
        or a directory agent), Solace stores the identifier and the investigation it built in your workspace. To build it, Solace reads public sources: the Robinhood
        Chain RPC, the chain&apos;s block explorer API (it receives the wallet address being investigated) and, for agents in its directory, the public feeds
        their operators publish. When you upload an execution record (a trace or event file), Solace
        reads it in memory, redacts known secret patterns, and stores only the investigation built from it; the file itself is not kept. Uploaded text can include
        tool inputs and outputs: upload only what you are entitled to share. On the free tier, each agent investigation is kept for
        48 hours after it completes and then deleted automatically, with everything stored for it; its expiry time is shown on it. A workspace holds at
        most 50 of them and 5 MB in total at a time, and a new one is refused (not stored) when that limit or Solace&apos;s shared storage for saved
        investigations is full.</p>
      <p><b className="text-ink">On-chain tools.</b> Saved investigations, notes and history in the on-chain tools are stored only in your browser&apos;s local storage. Lookups
        are passed through the Solace server to the Robinhood Chain RPC and public data sources, and are not logged with identifiers.</p>

      <LH>IP addresses and logs</LH>
      <p>Solace uses your IP address, in memory, to apply rate limits and abuse protections; the application does not store it in its database. The hosting provider
        (Vercel) keeps its own request logs, which include IP addresses, under its own policies. Errors are logged without request content.</p>

      <LH>Why Solace uses this data</LH>
      <p>Only to provide the service you asked for: to keep your workspace, receive your agent&apos;s runs, build investigations, enforce quotas and protect the service from
        abuse. Under the GDPR and UK GDPR, the legal basis is performance of the service you request and Solace&apos;s legitimate interest in keeping it secure.
        Solace does not sell or share personal information as defined by the CCPA.</p>

      <LH>How long it is kept</LH>
      <LList>
        <li>Raw SDK events: 7 days after they are received.</li>
        <li>SDK investigation reports: 30 days after they are first built.</li>
        <li>Agent investigations from an identifier or a file (free tier): 48 hours after the investigation completes, with the activity entry that
          records them. An expired investigation can no longer be opened from that moment, and is deleted from storage by a daily clean-up (normally
          within a day of expiring, often sooner).</li>
        <li>Workspaces and everything in them: deleted 30 days after the last visit by one of their browsers (SDK ingestion does not keep a workspace alive), or at once
          when you delete the workspace.</li>
        <li>Daily usage counters: 90 days. Transfer links: deleted once used or expired.</li>
      </LList>

      <LH>Where it is processed</LH>
      <p>Solace runs on Vercel (hosting, in the United States) and stores data in a Neon Postgres database. If the operator turns on Cloudflare Turnstile to block bots,
        Cloudflare checks the forms that use it. The SDK is downloaded from GitHub when you install it. These providers process data under their own terms.</p>

      <LH>Your choices and rights</LH>
      <LList>
        <li><b className="text-ink">Delete:</b> Settings &rarr; Delete this workspace deletes the workspace, its keys, events, investigations, connections and activity at once.</li>
        <li><b className="text-ink">Stop sending:</b> revoke an ingestion key on the SDK page; requests with it are refused from then on.</li>
        <li><b className="text-ink">Access:</b> everything stored about your workspace is shown in the workspace.</li>
        <li><b className="text-ink">Limit:</b> leave content capture off, or capture only what you need.</li>
      </LList>
      <p>Because there are no accounts, Solace cannot identify you or find your workspace from your name or email; requests must come from a browser attached to the
        workspace. For anything you cannot do yourself, contact Solace on <a href={SOLACE_X_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-text hover:underline">X</a>{" "}
        or through the <a href={SOLACE_GITHUB_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-text hover:underline">GitHub repository</a>{" "}
        (do not post personal data or keys in public issues).</p>

      <LH>Your responsibility for what your agents send</LH>
      <p>You decide what your agents send. Do not capture personal data, secrets or other content you are not entitled to share with Solace. If you capture content about
        other people, you are responsible for having a lawful basis to do so.</p>

      <LH>Children</LH>
      <p>Solace is a developer tool and is not directed at children under 16.</p>

      <LH>Changes</LH>
      <p>When this policy changes, the version above changes and the new text is published here. Material changes are announced on the website before they apply. See
        also the <Link href="/terms" className="font-medium text-accent-text hover:underline">terms of use</Link>.</p>
    </LegalPage>
  );
}
