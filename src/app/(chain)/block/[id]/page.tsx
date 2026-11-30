import type { Metadata } from "next";
import { BlockView } from "@/components/views/BlockView";
import { brand } from "@/config/brand";
import { metaNetwork } from "@/lib/server/meta";

export async function generateMetadata(props: PageProps<"/block/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const n = metaNetwork(await props.searchParams);
  const label = id === "latest" ? "Latest block" : /^\d{1,12}$/.test(id) ? `Block #${Number(id).toLocaleString("en-US")}` : "Invalid block";
  const description = `${label} on ${n.name}: transactions, status and block facts.`;
  return { title: label, description, openGraph: { title: `${label} · ${brand.name}`, description } };
}

export default function Page() {
  return <BlockView />;
}
