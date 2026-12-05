import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, LH, LList } from "@/components/site/LegalPage";
import { TERMS_VERSION } from "@/lib/ingest/terms";

export const metadata: Metadata = { title: "Terms of use", description: "The terms for using Solace, its workspace and the Python SDK during the beta." };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of use" version={TERMS_VERSION}>
      <p>
        These terms apply to the Solace website, the Solace workspace and the Solace Python SDK (together, &ldquo;Solace&rdquo;). By creating a workspace, creating an
        ingestion key or sending data to Solace, you agree to them and to the <Link href="/privacy" className="font-medium text-accent-text hover:underline">privacy policy</Link>.
      </p>

      <LH>1. Beta service</LH>
      <p>Solace is experimental and in beta. It is provided free of charge, &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without any service level, warranty of
        fitness for a particular purpose, or guarantee that it will be available, accurate or complete. Features, limits, data formats and the service itself may change
        or be withdrawn. Investigations include inferred conclusions; they are labelled as such and are not a substitute for your own review.</p>

      <LH>2. Workspaces and keys</LH>
      <LList>
        <li>There are no accounts. Whoever holds a browser cookie, transfer link or recovery code for a workspace has full access to it. Keep them private.</li>
        <li>Ingestion keys can only add events to their own workspace. You are responsible for keeping keys secret and for revoking a key that may have leaked.</li>
        <li>Workspaces that are not visited for 30 days are deleted with everything in them. A deleted workspace cannot be restored.</li>
      </LList>

      <LH>3. Your data</LH>
      <p>You keep all rights to the data you send. You give Solace permission to store and process it only to provide the service to you, as the privacy policy
        describes. You confirm that you are entitled to send it, and that you will not send personal data, secrets or confidential information about others unless you
        have a lawful basis and the right to do so. Turn content capture on only for content you are comfortable sending.</p>

      <LH>4. Acceptable use</LH>
      <p>Do not:</p>
      <LList>
        <li>try to access another workspace, or data that is not yours;</li>
        <li>try to bypass rate limits, quotas, admission controls or other protections, including by creating workspaces in bulk;</li>
        <li>send malware, unlawful content, or data you have no right to send;</li>
        <li>use Solace to attack, overload or probe other systems, or to disrupt Solace.</li>
      </LList>

      <LH>5. Limits, suspension and removal</LH>
      <p>Solace applies quotas per workspace and across the service (requests per day and per month, events and bytes stored, keys per workspace, sign-ups per day). They
        are shown on the SDK page and in the documentation, and may change. When a limit is reached, requests are refused with a clear error code. Solace may pause
        ingestion for everyone, refuse new sign-ups, or block a workspace that breaks these terms or endangers the service, without notice.</p>

      <LH>6. Liability</LH>
      <p>To the extent permitted by law, Solace and its operators are not liable for indirect, incidental or consequential damages, or for loss of data, profits or
        business, arising from your use of Solace. Nothing in these terms limits liability that cannot be limited by law.</p>

      <LH>7. Open-source SDK</LH>
      <p>The Solace Python SDK is licensed under the Apache License 2.0; that licence governs your use of the SDK&apos;s code. These terms govern your use of the hosted
        service it sends data to.</p>

      <LH>8. Changes</LH>
      <p>When these terms change, the version above changes and the new text is published here. Material changes are announced on the website before they apply.
        Continuing to use Solace after a change means you accept the new terms; you can stop at any time by deleting your workspace.</p>
    </LegalPage>
  );
}
