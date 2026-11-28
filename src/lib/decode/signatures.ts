import { parseAbiItem, toEventSelector, toFunctionSelector, type AbiEvent, type AbiFunction } from "viem";

/**
 * Registry of well-known event and function signatures.
 *
 * A topic0 / selector match is strong but not absolute evidence of meaning:
 * any contract can emit an event with the same signature. Decoders therefore
 * attach `family` and the reconstruction layer reports protocol-level meaning
 * as inferred, with the matching log as evidence.
 */
export type EventFamily =
  | "erc20"
  | "erc721"
  | "erc1155"
  | "weth"
  | "uniswap-v2"
  | "uniswap-v3"
  | "uniswap-v4"
  | "ownership"
  | "proxy"
  | "stock-token"
  | "oracle"
  | "permit2"
  | "account-abstraction"
  | "metadata";

export interface KnownEvent {
  key: string;
  family: EventFamily;
  label: string;
  abi: AbiEvent;
  topic0: `0x${string}`;
  /** Number of topics (incl. topic0) used to disambiguate same-topic events. */
  topicCount?: number;
}

const ev = (key: string, family: EventFamily, label: string, sig: string, topicCount?: number): KnownEvent => {
  const abi = parseAbiItem(sig) as AbiEvent;
  return { key, family, label, abi, topic0: toEventSelector(abi), topicCount };
};

export const KNOWN_EVENTS: KnownEvent[] = [
  ev("erc20.transfer", "erc20", "Token transfer", "event Transfer(address indexed from, address indexed to, uint256 value)", 3),
  ev("erc721.transfer", "erc721", "NFT transfer", "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)", 4),
  ev("erc20.approval", "erc20", "Token approval", "event Approval(address indexed owner, address indexed spender, uint256 value)", 3),
  ev("erc721.approval", "erc721", "NFT approval", "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)", 4),
  ev("erc721.approvalForAll", "erc721", "Operator approval", "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)"),
  ev("erc1155.transferSingle", "erc1155", "Multi-token transfer", "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)"),
  ev("erc1155.transferBatch", "erc1155", "Multi-token batch transfer", "event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)"),
  ev("weth.deposit", "weth", "Wrap", "event Deposit(address indexed dst, uint256 wad)"),
  ev("weth.withdrawal", "weth", "Unwrap", "event Withdrawal(address indexed src, uint256 wad)"),
  ev("v2.swap", "uniswap-v2", "Pool swap (V2-style)", "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)"),
  ev("v2.sync", "uniswap-v2", "Reserve sync (V2-style)", "event Sync(uint112 reserve0, uint112 reserve1)"),
  ev("v2.mint", "uniswap-v2", "Liquidity added (V2-style)", "event Mint(address indexed sender, uint256 amount0, uint256 amount1)"),
  ev("v2.burn", "uniswap-v2", "Liquidity removed (V2-style)", "event Burn(address indexed sender, uint256 amount0, uint256 amount1, address indexed to)"),
  ev("v2.pairCreated", "uniswap-v2", "Pair created (V2-style)", "event PairCreated(address indexed token0, address indexed token1, address pair, uint256)"),
  ev("v3.swap", "uniswap-v3", "Pool swap (V3-style)", "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"),
  ev("v3.mint", "uniswap-v3", "Liquidity added (V3-style)", "event Mint(address sender, address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)"),
  ev("v3.burn", "uniswap-v3", "Liquidity removed (V3-style)", "event Burn(address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)"),
  ev("v3.collect", "uniswap-v3", "Fees collected (V3-style)", "event Collect(address indexed owner, address recipient, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount0, uint128 amount1)"),
  ev("v3.poolCreated", "uniswap-v3", "Pool created (V3-style)", "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)"),
  ev("v3pm.increaseLiquidity", "uniswap-v3", "Position liquidity increased", "event IncreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)"),
  ev("v3pm.decreaseLiquidity", "uniswap-v3", "Position liquidity decreased", "event DecreaseLiquidity(uint256 indexed tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)"),
  ev("v4.swap", "uniswap-v4", "Pool swap (V4-style)", "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"),
  ev("v4.modifyLiquidity", "uniswap-v4", "Liquidity modified (V4-style)", "event ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)"),
  ev("v4.initialize", "uniswap-v4", "Pool initialised (V4-style)", "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)"),
  ev("v3pm.collect", "uniswap-v3", "Position fees collected", "event Collect(uint256 indexed tokenId, address recipient, uint256 amount0, uint256 amount1)"),
  // ERC-8056 Scaled UI Amount (Robinhood stock tokens). Verified on mainnet 2026-11-28:
  // scaledValue = value * uiMultiplier() / 1e18 on the NVDA token, emitted right after the standard Transfer.
  ev("stock.transferScaledUI", "stock-token", "Stock token transfer (scaled UI amount)", "event TransferWithScaledUI(address indexed from, address indexed to, uint256 value, uint256 scaledValue)", 3),
  ev("oracle.feedUpdated", "oracle", "Price feed updated", "event FeedUpdated(bytes32 indexed feedId)", 2),
  ev("permit2.approval", "permit2", "Permit2 allowance set", "event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)", 4),
  ev("aa.userOperation", "account-abstraction", "User operation executed (ERC-4337)", "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)", 4),
  ev("aa.beforeExecution", "account-abstraction", "User operation batch started (ERC-4337)", "event BeforeExecution()", 1),
  ev("meta.update", "metadata", "Token metadata updated (ERC-4906)", "event MetadataUpdate(uint256 _tokenId)", 1),
  ev("own.transferred", "ownership", "Ownership transferred", "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)"),
  ev("proxy.upgraded", "proxy", "Implementation upgraded", "event Upgraded(address indexed implementation)"),
];

const byTopic = new Map<string, KnownEvent[]>();
for (const e of KNOWN_EVENTS) {
  const list = byTopic.get(e.topic0) ?? [];
  list.push(e);
  byTopic.set(e.topic0, list);
}

export function lookupEvent(topic0: string, topicCount: number): KnownEvent | undefined {
  const list = byTopic.get(topic0.toLowerCase());
  if (!list) return undefined;
  return list.find((e) => e.topicCount === undefined || e.topicCount === topicCount) ?? undefined;
}

/**
 * Signatures identified by topic0 in the openchain.xyz signature database
 * (researched 2026-11-28 from a 42,348-log mainnet sample). Indexed-parameter
 * layout is NOT verified, so these are named but their arguments are not decoded.
 */
export { IDENTIFIED_EVENTS } from "./identified-events";

export const TOPIC = {
  transfer: KNOWN_EVENTS[0].topic0,
} as const;

export interface KnownFunction {
  selector: `0x${string}`;
  name: string;
  signature: string;
  abi: AbiFunction;
  label: string;
}

const fn = (sig: string, label: string): KnownFunction => {
  const abi = parseAbiItem(`function ${sig}`) as AbiFunction;
  return { selector: toFunctionSelector(abi), name: abi.name, signature: sig, abi, label };
};

export const KNOWN_FUNCTIONS: KnownFunction[] = [
  fn("transfer(address to, uint256 amount)", "Transfer tokens"),
  fn("transferFrom(address from, address to, uint256 amount)", "Transfer tokens on behalf of owner"),
  fn("approve(address spender, uint256 amount)", "Approve spender"),
  fn("setApprovalForAll(address operator, bool approved)", "Set operator approval"),
  fn("safeTransferFrom(address from, address to, uint256 tokenId)", "Safe NFT transfer"),
  fn("safeTransferFrom(address from, address to, uint256 tokenId, bytes data)", "Safe NFT transfer"),
  fn("safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)", "Safe multi-token transfer"),
  fn("deposit()", "Wrap native ETH"),
  fn("withdraw(uint256 amount)", "Unwrap to native ETH"),
  fn("multicall(bytes[] data)", "Batched calls"),
  fn("multicall(uint256 deadline, bytes[] data)", "Batched calls with deadline"),
  fn("execute(bytes commands, bytes[] inputs)", "Router command execution"),
  fn("execute(bytes commands, bytes[] inputs, uint256 deadline)", "Router command execution"),
  fn("swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact tokens for tokens"),
  fn("swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline)", "Swap tokens for exact tokens"),
  fn("swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact ETH for tokens"),
  fn("swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact tokens for ETH"),
  fn("swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact ETH for fee-on-transfer tokens"),
  fn("swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact fee-on-transfer tokens for ETH"),
  fn("swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)", "Swap exact fee-on-transfer tokens"),
  fn("addLiquidity(address tokenA, address tokenB, uint256 amountADesired, uint256 amountBDesired, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline)", "Add liquidity"),
  fn("addLiquidityETH(address token, uint256 amountTokenDesired, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline)", "Add liquidity with ETH"),
  fn("removeLiquidity(address tokenA, address tokenB, uint256 liquidity, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline)", "Remove liquidity"),
  fn("exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)", "Single-pool exact input swap (V3 router 02)"),
  fn("exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params)", "Multi-pool exact input swap (V3 router 02)"),
  fn("exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params)", "Single-pool exact output swap (V3 router 02)"),
  fn("exactOutput((bytes path, address recipient, uint256 amountOut, uint256 amountInMaximum) params)", "Multi-pool exact output swap (V3 router 02)"),
  fn("exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params)", "Single-pool exact input swap (V3 router)"),
  fn("exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params)", "Multi-pool exact input swap (V3 router)"),
  fn("exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params)", "Single-pool exact output swap (V3 router)"),
  fn("exactOutput((bytes path, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum) params)", "Multi-pool exact output swap (V3 router)"),
  fn("multicall(bytes32 previousBlockhash, bytes[] data)", "Batched calls with block check"),
  fn("modifyLiquidities(bytes unlockData, uint256 deadline)", "V4 position manager liquidity actions"),
  fn("unwrapWETH9(uint256 amountMinimum, address recipient)", "Unwrap WETH to native ETH"),
  fn("refundETH()", "Refund unspent ETH"),
  fn("sweepToken(address token, uint256 amountMinimum, address recipient)", "Sweep router token balance"),
  fn("permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)", "Gasless approval (EIP-2612)"),
  fn("handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)", "Bundle of ERC-4337 user operations"),
  fn("execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)", "Safe multisig transaction"),
  fn("removeLiquidityETH(address token, uint256 liquidity, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline)", "Remove liquidity to ETH"),
];

const fnBySelector = new Map(KNOWN_FUNCTIONS.map((f) => [f.selector, f]));
export function lookupFunction(selector: string): KnownFunction | undefined {
  return fnBySelector.get(selector.toLowerCase() as `0x${string}`);
}
