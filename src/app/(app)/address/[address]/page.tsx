import type { Metadata } from "next";
import { AddressView } from "@/components/views/AddressView";
import { brand } from "@/config/brand";
import { metaNetwork } from "@/lib/server/meta";

export async function generateMetadata(props: PageProps<"/address/[address]">): Promise<Metadata> {
  const { address } = await props.params;
  const n = metaNetwork(await props.searchParams);
  const valid = /^0x[0-9a-fA-F]{40}$/.test(address);
  const short = valid ? `${address.slice(0, 6)}…${address.slice(-4)}` : "Invalid address";
  const description = valid
    ? `Wallet investigation for ${address.toLowerCase()} on ${n.name}: account state, token transfers, counterparties and flows.`
    : brand.description;
  return { title: `Address ${short}`, description, openGraph: { title: `Address ${short} · ${brand.name}`, description } };
}

export default function Page() {
  return <AddressView />;
}
