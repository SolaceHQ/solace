import type { Metadata } from "next";
import { TxView } from "@/components/views/TxView";
import { brand } from "@/config/brand";
import { metaNetwork } from "@/lib/server/meta";

export async function generateMetadata(props: PageProps<"/tx/[hash]">): Promise<Metadata> {
  const { hash } = await props.params;
  const n = metaNetwork(await props.searchParams);
  const valid = /^0x[0-9a-fA-F]{64}$/.test(hash);
  const short = valid ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : "Invalid hash";
  const description = valid
    ? `Evidence-backed reconstruction of transaction ${hash.toLowerCase()} on ${n.name}: execution timeline, asset flows and entities.`
    : brand.description;
  return { title: `Tx ${short}`, description, openGraph: { title: `Transaction ${short} · ${brand.name}`, description } };
}

export default function Page() {
  return <TxView />;
}
