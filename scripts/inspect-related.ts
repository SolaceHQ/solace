// Dev utility: prints related-transaction output for live mainnet transactions.
// NODE_USE_ENV_PROXY=1 npx tsx --conditions=react-server scripts/inspect-related.ts <hash...>
import { relatedTransactions } from "../src/lib/services/related";

async function main() {
  for (const h of process.argv.slice(2)) {
    const r = await relatedTransactions("mainnet", h as `0x${string}`);
    console.log(`\n=== ${h.slice(0, 12)} block ${r.at.block}  coverage ${JSON.stringify(r.coverage)}`);
    for (const x of r.relationships) console.log(` [${x.direction}] ${x.type} ${x.provenance}/${x.confidence} ${x.tx.slice(0, 12)} b${x.at.block}: ${x.summary.slice(0, 150)}`);
    for (const l of r.limitations.slice(3)) console.log("  limit:", l.slice(0, 160));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
