/**
 * Event signatures identified by topic0 via the openchain.xyz signature database.
 * Researched 2026-11-28 from a 42,348-log Robinhood Chain mainnet sample (6 windows of ~400 blocks
 * spread across ~600,000 blocks, about 20 hours). `topics` is the topic count observed on chain.
 *
 * Arguments are decoded ONLY when the layout is unambiguous from the observed topic count:
 * no indexed parameters (topics = 1) or every parameter indexed (topics = params + 1).
 * Otherwise only the name is shown. Entries in KNOWN_EVENTS take precedence.
 * Trailing comment = occurrences in the research sample.
 */
export const IDENTIFIED_EVENTS: Record<string, { name: string; topics: number }> = {
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef": { name: "Transfer(address,address,uint256)", topics: 3 }, // 18253
  "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67": { name: "Swap(address,address,int256,int256,uint160,uint128,int24)", topics: 3 }, // 3307
  "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f": { name: "Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)", topics: 3 }, // 2609
  "0x37e7f0db430edc9dd31bc66f25f8449353aa0818f503b906747dd8f286cd3802": { name: "TransferWithScaledUI(address,address,uint256,uint256)", topics: 3 }, // 2560
  "0x29e088dffd7bf6815d088137a59f364d6747163baa7ff4bc47f316a1ad1b9586": { name: "FeedUpdated(bytes32)", topics: 2 }, // 2399
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925": { name: "Approval(address,address,uint256)", topics: 3 }, // 1448
  "0x49435801cf735ac077f83ed90d053b54c89f865de1791ad128ff92af1ac09507": { name: "PriceRead(address,bytes32)", topics: 3 }, // 330
  "0xcad09799f755048f0fd388c6b2fcc8e0cebefd15756c6903522cc2a95f661f70": { name: "BinSwapped(int256,uint256,uint256)", topics: 1 }, // 263
  "0xe9825ae829fa2250c5855c902f911d05a43df7de12d349e2ac9d52b7fe74176d": { name: "FeeStateUpdated(bytes32,uint40,uint160,uint24,uint24,uint24,bool)", topics: 2 }, // 256
  "0x0c396cd989a39f4459b5fa1aed6a9a8dcdbc45908acfd67e028cd568da98982c": { name: "Burn(address,int24,int24,uint128,uint256,uint256)", topics: 4 }, // 253
  "0x70935338e69775456a85ddef226c395fb668b63fa0115f5f20610b388e6ca9c0": { name: "Collect(address,address,int24,int24,uint128,uint128)", topics: 4 }, // 253
  "0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01": { name: "Collect(uint256,address,uint256,uint256)", topics: 2 }, // 238
  "0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec": { name: "ModifyLiquidity(bytes32,address,int24,int24,int256,bytes32)", topics: 3 }, // 237
  "0xf8e1a15aba9398e019f0b49df1a4fde98ee17ae345cb5f6b5e2c27f5033e8ce7": { name: "MetadataUpdate(uint256)", topics: 1 }, // 212
  "0x9734819749a91fc3be03ea83205f924ee08479bd3f0da48efc91d94d050cac1e": { name: "Swap(address,address,uint256,uint256,uint256)", topics: 3 }, // 178
  "0x1b3d7edb2e9c0b0e7c525b20aaaef0f5940d2ed71663c7d39266ecafac728859": { name: "Transfer(address,address,address,uint256,uint256)", topics: 4 }, // 165
  "0x41b532d633b984408c6cb99e0de889a69f64dac4d263e6771fb826cacfa84b6d": { name: "SolverCallExecuted(address,bytes32,uint256)", topics: 1 }, // 150
  "0xc532c43b3423e14ef72748f1c8291238829ca0af8ba9b67975ad1483485a4b4d": { name: "HookFeeCollected(bytes32,address,uint256,uint256)", topics: 2 }, // 142
  "0x4a260ccf5c8d0088b956d7e6501d6f46fed2259a5802161d8d18b18b3f497494": { name: "AutoBuybackFailed(address,bytes)", topics: 2 }, // 127
  "0x18a1b886b82e9d843ddb22037a8853782961b55add98a7df3ada5b0174e1bede": { name: "SignedPricePushed(address,uint128,uint128,uint64,uint64,uint64,bool)", topics: 2 }, // 114
  "0xafbab204e8271965231d37baed9b1abca8725b7409c70314455f68bc89142b91": { name: "FundsMovement(address,address,address,uint256,bytes)", topics: 1 }, // 114
  "0xa6fee24309b1d83d9ec7b9e4dbb73c6f882746efbfb26db7b7d9e9f2fb6dc95a": { name: "Exchange(address,address,address,uint256,uint256)", topics: 1 }, // 106
  "0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde": { name: "Mint(address,address,int24,int24,uint128,uint256,uint256)", topics: 4 }, // 100
  "0x2fc4875070bf2f61f7192e9e3710c8c8e3738c1a7ec632e3cbc591fc1242051a": { name: "GaugeCapSettled(address,uint128,uint128,uint128,uint256)", topics: 2 }, // 98
  "0xd14a5bd00daa2f3d53854ba105be35afa78eb389d08398e4bdc0fb5620d02fce": { name: "GaugeSettled(uint256,uint256)", topics: 1 }, // 98
  "0xbb47ee3e183a558b1a2ff0874b079f3fc5478b7454eacf2bfc5af2ff5878f972": { name: "BeforeExecution()", topics: 1 }, // 86
  "0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f": { name: "UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)", topics: 4 }, // 86
  "0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4": { name: "DecreaseLiquidity(uint256,uint128,uint256,uint256)", topics: 2 }, // 77
  "0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1": { name: "Sync(uint112,uint112)", topics: 1 }, // 77
  "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822": { name: "Swap(address,uint256,uint256,uint256,uint256,address)", topics: 3 }, // 71
  "0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b": { name: "Approval(address,address,address,uint160,uint48)", topics: 4 }, // 70
  "0x5bd0d57384c2375b68788878f98a8356ca1f1bc3f485e911b6cf8f07a7db76ce": { name: "AnchorUpdated(uint128,uint64)", topics: 1 }, // 64
  "0x6bacc01dbe442496068f7d234edd811f1a5f833243e0aec824f86ab861f3c90d": { name: "OrderCancelled(bytes32,address,address)", topics: 3 }, // 60
  "0x1eeaa4acf3c225a4033105c2647625dbb298dec93b14e16253c4231e26c02b1d": { name: "Swapped(address,address,address,uint256,uint256,address)", topics: 4 }, // 56
  "0xc76f1b4fe4396ac07a9fa55a415d4ca430e72651d37d3401f3bed7cb13fc4f12": { name: "FlashLoan(address,address,uint256)", topics: 3 }, // 54
  "0x9d9af8e38d66c62e2c12f0225249fd9d721c54b83f48d9352c97c6cacdcb6f31": { name: "OrderFulfilled(bytes32,address,address,address,(uint8,address,uint256,uint256)[],(uint8,address,uint256,uint256,address)[])", topics: 3 }, // 54
  "0x7724394874fdd8ad13292ec739b441f85c6559f10dc4141b8d4c0fa4cbf55bdb": { name: "SwapOrderId(uint256)", topics: 1 }, // 52
  "0x1bb43f2da90e35f7b0cf38521ca95a49e68eb42fac49924930a5bd73cdf7576c": { name: "OrderRecord(address,address,address,uint256,uint256)", topics: 1 }, // 52
  "0x3d0ce9bfc3ed7d6862dbb28b2dea94561fe714a1b4d019aa8af39730d1ad7c3d": { name: "SafeReceived(address,uint256)", topics: 2 }, // 50
  "0x6c703791f399558807424f489ccd811c72b4ff0b74af547264fad7c646776df0": { name: "ETHDeposited(address,uint256)", topics: 2 }, // 49
  "0xd6d4f5681c246c9f42c203e287975af1601f8df8035a9251f79aab5c8f09e2f8": { name: "Swapped(address,address,address,address,uint256,uint256)", topics: 1 }, // 49
  "0xddac40937f35385a34f721af292e5a83fc5b840f722bff57c2fc71adba708c48": { name: "Exchange(address,uint256,address)", topics: 1 }, // 49
  "0x095e66fa4dd6a6f7b43fb8444a7bd0edb870508c7abf639bc216efb0bcff9779": { name: "ClientData(bytes)", topics: 1 }, // 49
  "0x4dec04e750ca11537cabcd8a9eab06494de08da3735bc8871cd41250e190bc04": { name: "AccrueInterest(uint256,uint256,uint256,uint256)", topics: 1 }, // 49
  "0xe90cf9cc0a552cf52ea6ff74ece0f1c8ae8cc9ad630d3181f55ac43ca076b7d6": { name: "SeaDropMint(address,address,address,address,uint256,uint256,uint256,uint256)", topics: 4 }, // 48
  "0x4e45da441832cf53bdaa69235704fc0575e68210f459ee1562911024b12967d5": { name: "Credited(address,address,uint256)", topics: 3 }, // 46
  "0x7970b0744fdb6cf0b120e5e0a5f4da3ab8cbec6d5d9ec8a4f327ccc1d8a5eb8b": { name: "CommissionAndTrimInfo(uint256,uint256,uint256,uint256)", topics: 1 }, // 46
  "0xb202ec83aa221eb19af3b64e325e0f5acfa21a8993dc9014656df95cedb8f3db": { name: "RouteTrialSucceeded(uint256,address,uint256)", topics: 2 }, // 46
  "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455": { name: "CurveBuy(address,address,uint256,uint256,uint256,uint256)", topics: 3 }, // 45
  "0x0f8712c47eb813e705bf827a60bdd551e6f2e055b4a1c2004304d52208a5a513": { name: "IncreaseLiquidity(uint256,uint128,uint256,uint256,int24,int24)", topics: 2 }, // 45
  "0xc9817c7b5bf7b2417ea338292b8681857834d37427fbb1899f98e6897f3fe426": { name: "Deposit(address,address,uint256,uint128)", topics: 4 }, // 45
  "0x1d9f7b5e406d8c887155e1a78e070d2d41c5d0444dab8b21612f846835c27183": { name: "Swap(address,(address,address,uint24,int24,address),bytes32,(bool,int256,uint160),int128,int128,bytes)", topics: 4 }, // 44
  "0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f": { name: "IncreaseLiquidity(uint256,uint128,uint256,uint256)", topics: 2 }, // 43
  "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df": { name: "CurveSell(address,address,uint256,uint256,uint256,uint256)", topics: 3 }, // 42
  "0x5c73ddc351c7ef1a1d2bbdfe988e7d72c92a8d41570c1803a0fe5ca2318de58d": { name: "ObservationRecorded(address,uint16,uint48)", topics: 2 }, // 40
  "0xfd6c5bf6a0a27a1d592d147f3c72be1f3e6fef9426c17c0a99e3823a30f8f9ea": { name: "Quoted(address,uint8,uint16,uint16)", topics: 3 }, // 40
  "0x5d2c285d7e86ec84b7a404ba6d7627ca0a71709acce9c1cc05fada583e3ded81": { name: "TransferOut(address,address,uint256)", topics: 3 }, // 40
  "0xbf9d03ac543e8f596c6f4af5ab5e75f366a57d2d6c28d2ff9c024bd3f88e8771": { name: "SickleHarvestedNft(address,address,uint256,address,uint256)", topics: 4 }, // 39
};
