"use client";
import type { NetworkId } from "@/config/chains";
import type { TokenMeta } from "@/lib/reconstruct/types";
import { AddressLink } from "@/components/ui/data";

/** Renders reconstruction prose, turning embedded 20-byte addresses into navigable entity links. */
export function RichText({ text, network, tokens }: { text: string; network: NetworkId; tokens?: Record<string, TokenMeta> }) {
  const parts = text.split(/(0x[0-9a-f]{40})(?![0-9a-f])/gi);
  return (
    <>
      {parts.map((p, i) =>
        /^0x[0-9a-f]{40}$/i.test(p) ? (
          <AddressLink key={i} address={p.toLowerCase()} network={network} token={tokens?.[p.toLowerCase()]} copy={false} className="align-bottom" />
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}
