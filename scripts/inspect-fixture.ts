import { readFileSync } from "node:fs";
import { analyze, reconstruct } from "../src/lib/reconstruct/transaction";

export function build(name: string) {
  const f = JSON.parse(readFileSync(`src/lib/reconstruct/__fixtures__/${name}.json`, "utf8"));
  return reconstruct({
    network: "mainnet", chainId: 4663, nativeSymbol: "ETH", tx: f.tx, receipt: f.receipt, blockTimestamp: f.blockTimestamp,
    head: f.head, analysis: analyze(f.tx, f.receipt), kinds: f.kinds, tokens: f.tokens, poolTokens: f.poolTokens,
    v4Pools: f.v4Pools, v4LookupFailed: false, rpcHost: "rpc.mainnet.chain.robinhood.com", fetchedAt: f.recordedAt,
  });
}
if (process.argv[2]) {
  for (const n of process.argv.slice(2)) {
    const r = build(n);
    console.log(`\n=== ${n} ${r.status}`);
    for (const i of r.interpretations) console.log(` [${i.confidence}] ${i.type}: ${i.summary}`);
    for (const p of r.pools) console.log(`  pool ${p.protocol} ${p.confidence} in=${p.tokenIn?.token}:${p.tokenIn?.amount} out=${p.tokenOut?.token}:${p.tokenOut?.amount}`);
    for (const s of r.steps) console.log(`   ${s.seq}. (${s.provenance}) ${s.title}`);
    console.log("  net:", r.netChanges.map((c) => `${c.address.slice(0, 8)} ${c.token?.slice(0, 8) ?? "ETH"} ${c.delta}`).join(" | "));
  }
}
