import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { Card, WsHeader } from "@/components/workspace/ui";
import { AttachForm } from "@/components/workspace/RecoveryForms";
import { turnstileSiteKey } from "@/lib/security/turnstile";
import { currentWorkspace } from "@/lib/workspace/identity";

export const metadata: Metadata = { title: "Attach this browser" };

/**
 * Attach this browser to an existing workspace with a transfer link (/app/recover#t=…, the token stays
 * in the fragment) or a recovery code. No accounts: whoever holds a valid link or code gets the workspace.
 */
export default async function RecoverPage() {
  const ws = await currentWorkspace();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const site = turnstileSiteKey();
  return (
    <>
      {site && <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce={nonce} />}
      <WsHeader title="Attach this browser" description="Open a workspace you use in another browser, with a transfer link or a recovery code." />
      <div className="grid max-w-2xl gap-6">
        <Card>
          <AttachForm turnstileSiteKey={site} />
        </Card>
        <Card title="How this works">
          <ul className="list-disc space-y-1.5 pl-5 text-[14px] text-ink-2">
            <li>Solace has no accounts. Whoever holds a valid transfer link or recovery code gets the workspace, so keep them private.</li>
            <li>
              A <strong className="font-medium text-ink">transfer link</strong> is created in Settings by a browser that already has the workspace. It works once, within 15 minutes.
            </li>
            <li>
              A <strong className="font-medium text-ink">recovery code</strong> is an optional backup you saved earlier. It also works once; create a new one afterwards.
            </li>
            <li>Attaching is recorded in the workspace&apos;s activity, and any attached browser can revoke the others in Settings.</li>
          </ul>
          {ws && (
            <p className="mt-3 text-[13px] text-ink-3">
              This browser already has a workspace. To add another browser to it instead, create a link in <Link href="/app/settings" className="tap inline-block whitespace-nowrap font-medium text-accent-text hover:underline">Settings</Link>.
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
