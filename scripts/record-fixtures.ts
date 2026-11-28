/**
 * Records real Robinhood Chain mainnet data as test fixtures.
 * Fixtures are raw chain responses (never hand-written) so engine tests
 * exercise real-world data. Run:
 *   NODE_USE_ENV_PROXY=1 node --conditions=react-server --import tsx scripts/record-fixtures.ts
 */
import { writeFileSync } from "node:fs";
import { getAccountKinds, getBlock, getHead, getPoolTokens, getTokenMetas, getTxAndReceipt, getV4PoolCurrencies, hexToNum } from "../src/lib/chain/reads";
import { analyze } from "../src/lib/reconstruct/transaction";
import type { Hex } from "../src/lib/reconstruct/types";

const samples: Record<string, Hex> = {
  arbitrage: "0x2ca9cf546fe60e5305e089537d2f5a30f5c3d9f3d23c9dcd07fe42f6a3241158",
  v3swap: "0x6780a6f519cba9f789b3d444c6feeb0780bfdd9edc1a44a2eddf3b7b783a3266",
  v4swap: "0xfbb582e6935d15ea9c789fd1188051ba12c52a0ed156df5422ec21c67121bc69",
  reverted: "0xa16124792920099279642787582e4a182f866bfef7e5c8b6b1890249e33346cc",
  approval: "0xbf41ed0ff12ecb9e5dca882f337cf1e113ba7e6ebf72bdc72a8fab712f278b48",
  erc20: "0x8ffdd895dedc4aa415e5fd489ad5ec13c70883f04bba73f6daf11b2238975bfd",
  native: "0x72ca770da84b11a96eb9f639d5b73ca70897dab59889fa64dd481974bb8a411b",
};

async function main() {
const net = "mainnet" as const;
const head = await getHead(net);
for (const [name, hash] of Object.entries(samples)) {
  const { tx, receipt } = await getTxAndReceipt(net, hash);
  if (!tx || !receipt) throw new Error(`missing ${name}`);
  const a = analyze(tx, receipt);
  const block = await getBlock(net, hexToNum(receipt.blockNumber));
  const kinds = await getAccountKinds(net, a.entityAddresses);
  const tokens = await getTokenMetas(net, a.tokenAddresses);
  const poolTokens = await getPoolTokens(net, a.v2v3Pools);
  const v4Pools: Record<string, unknown> = {};
  for (const { poolManager, ids } of a.v4) Object.assign(v4Pools, await getV4PoolCurrencies(net, poolManager, ids, head));
  const extra = [
    ...Object.values(poolTokens).flatMap((p) => (p ? [p.token0, p.token1] : [])),
    ...Object.values(v4Pools).flatMap((p) => (p ? [(p as { currency0: Hex }).currency0, (p as { currency1: Hex }).currency1] : [])),
  ].filter((t) => !/^0x0{40}$/.test(t) && !tokens[t]);
  Object.assign(tokens, await getTokenMetas(net, [...new Set(extra)]));
  writeFileSync(
    `src/lib/reconstruct/__fixtures__/${name}.json`,
    JSON.stringify({ recordedAt: new Date().toISOString(), network: net, head, tx, receipt, blockTimestamp: hexToNum(block!.timestamp), kinds, tokens, poolTokens, v4Pools }, null, 1),
  );
  console.log("recorded", name, receipt.logs.length, "logs");
}
}
main().catch((e) => { console.error(e); process.exit(1); });
