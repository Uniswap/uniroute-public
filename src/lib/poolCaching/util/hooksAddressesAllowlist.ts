/**
 * Ported from routing-api/lib/util/hooksAddressesAllowlist.ts
 */

import {ChainId} from '@uniswap/sdk-core';
import {ADDRESS_ZERO} from '@uniswap/router-sdk';
import {ChainId as UniRouteChainId} from '../../config';
import {
  getDynamicSettleBeforeSwapHooks,
  getDynamicZlcaHookFlags,
  getDynamicZlcaHooks,
  getDynamicZlcaHooksVersion,
} from './dynamicZlcaHooks';
import {HOOKS_ADDRESSES_DENYLIST} from './hooksAddressesDenylist';
import {
  XSTOCK_BALANCE_SLOT,
  XSTOCK_VAULT_BALANCE_SLOT,
  XSTOCK_WRAP_HOOK_ADDRESSES_ON_MONAD,
  XSTOCK_WRAP_HOOKS_ON_MONAD,
} from './xStockWrapHooks';
import {
  AGG_HOOKS_ON_TEMPO,
  FLUID_DEX_1,
  FLUID_DEX_LITE,
  PANCAKESWAP_V3,
  STABLE_SWAP,
  STABLE_SWAP_NG,
  UNISWAP_AGG_HOOK_ON_TEMPO,
} from './aggHooksAddressesAllowlist';
import {Protocol} from '../../../models/pool/Protocol';

export const FAZE_LAUNCHPAD_HOOK_ON_ARC =
  '0x8bfdf31eb89c13adb2188a3b1445ad90574360cc';
export const BASEDBID_HOOK_ON_ARC =
  '0x2ff97fd4a58c653aade8f968e98de577b8d65acc';
export const CTRL_NATIVE_LAUNCH_HOOK_ON_ARC =
  '0xe0e48ae841741c1c5a6efa1dee2838e62d5168cc';
export const BASEDBID_HOOK_ON_ARC_2 =
  '0x0be4c82f9b4791076aaeca04996db454747a1acc';
export const LOAD_V4_TAX_HOOK_ON_ARC =
  '0xb164eaab68a07858dadb7915e1193a611f0888c8';
export const DEPEG_FEE_HOOK_ON_ARC =
  '0xa6ca4c17a0a25e33b25242282c1efea1322960cc';
export const ARCFUN_FEE_HOOK_ON_ARC =
  '0x117c852a9c5de8a56650ba059f2c09a6f6f8a044';
// Protocols listed here are excluded from cached-routes retrieval inside
// CachedRoutesRepository.  All external (agg hook) protocols are included
// because production metrics show cached routes still containing agg hook
// pools that should be filtered out before being returned to callers.
// Remove a protocol from this list to start serving its cached routes again.
//
// NOTE: Do NOT replace this with EXTERNAL_PROTOCOLS from ../../helpers —
// helpers.ts imports from this file, creating a circular dependency that
// causes this set to be undefined at runtime.
export const AGG_HOOKS_PROTOCOL_CACHED_ROUTES_FILTER_OUT_LIST: ReadonlySet<Protocol> =
  new Set<Protocol>();

/**
 * Per-protocol, per-chain map of aggregator hook addresses.
 *
 * Keyed first by the external Protocol that owns the hook contract, then by
 * chainId.  This lets callers look up the exact hook set for a specific
 * protocol/chain pair.
 *
 * Use `getAllAggHooksForChain(chainId)` when you need the full union of all
 * agg-hook addresses for a given chain (e.g. for exclusion filters).
 *
 * Add a new entry here when agg hook support expands to additional chains or
 * protocols.
 */
export const AGG_HOOKS_PER_CHAIN: Partial<
  Record<Protocol, Partial<Record<number, string[]>>>
> = {
  [Protocol.CURVESTABLESWAP]: {
    [ChainId.MAINNET]: STABLE_SWAP,
  },
  [Protocol.CURVESTABLESWAPNG]: {
    [ChainId.MAINNET]: STABLE_SWAP_NG,
  },
  [Protocol.FLUIDDEXT1]: {
    [ChainId.MAINNET]: FLUID_DEX_1,
  },
  [Protocol.FLUIDDEXLITE]: {
    [ChainId.MAINNET]: FLUID_DEX_LITE,
  },
  // NOTE: SLIPSTREAM is intentionally omitted here. The Slipstream singleton
  // on Base routes as a plain V4 pool through the V4Quoter — see
  // SLIPSTREAM_AGG_HOOK_ON_BASE in ZLCA_HOOKS_PER_CHAIN.
  [Protocol.PANCAKESWAPV3]: {
    [ChainId.BASE]: PANCAKESWAP_V3,
  },
  // NOTE: TEMPOEXCHANGE is intentionally omitted here. Tempo agg hook pools
  // are a special case — they are meant to be mixed with V4 pools rather than
  // treated as a separate agg hook protocol in routing.
};

// Reverse lookup built once at module load: chainId -> hookAddress(lowercase) -> Protocol.
// O(1) per-pool lookups replace O(protocols * addresses) set construction on every request.
const AGG_HOOKS_REVERSE_LOOKUP = new Map<number, Map<string, Protocol>>();
for (const [protocol, perChain] of Object.entries(AGG_HOOKS_PER_CHAIN) as [
  Protocol,
  Partial<Record<number, string[]>>,
][]) {
  for (const [chainIdStr, addresses] of Object.entries(perChain ?? {})) {
    const chainId = Number(chainIdStr);
    if (!AGG_HOOKS_REVERSE_LOOKUP.has(chainId)) {
      AGG_HOOKS_REVERSE_LOOKUP.set(chainId, new Map());
    }
    const chainMap = AGG_HOOKS_REVERSE_LOOKUP.get(chainId)!;
    for (const address of addresses ?? []) {
      chainMap.set(address.toLowerCase(), protocol);
    }
  }
}

/**
 * Returns the Protocol that owns a given hook address on a given chain,
 * or undefined if the address is not a known agg hook.
 */
export function getProtocolForAggHookAddress(
  hookAddress: string,
  chainId: number
): Protocol | undefined {
  return AGG_HOOKS_REVERSE_LOOKUP.get(chainId)?.get(hookAddress.toLowerCase());
}

// all hook addresses need to be lower case, since the check in isHooksPoolRoutable assumes lower case
export const ETH_FLETH_AUTO_WRAP_HOOKS_ADDRESS_ON_BASE =
  '0x9e433f32bb5481a9ca7dff5b3af74a7ed041a888';

export const FLAUNCH_POSM_V1_ON_BASE =
  '0x51bba15255406cfe7099a42183302640ba7dafdc';
export const FLAUNCH_POSM_V2_ON_BASE =
  '0xf785bb58059fab6fb19bdda2cb9078d9e546efdc';
export const FLAUNCH_POSM_V3_ON_BASE =
  '0xb903b0ab7bcee8f5e4d8c9b10a71aac7135d6fdc';
export const FLAUNCH_POSM_V4_ON_BASE =
  '0x23321f11a6d44fd1ab790044fdfde5758c902fdc';
export const FLAUNCH_ANYPOSM_V1_ON_BASE =
  '0x8dc3b85e1dc1c846ebf3971179a751896842e5dc';
export const FLAUNCH_ANYPOSM_VESTED_ON_BASE =
  '0xe753a351fb498051a09dc130fcc29aebc76525dc';
export const FLAUNCH_ANYPOSM_VESTED_ON_ARBITRUM =
  '0xe753a351fb498051a09dc130fcc29aebc76525dc';
export const FLAUNCH_ANYPOSM_VESTED_ON_ROBINHOOD =
  '0xe753a351fb498051a09dc130fcc29aebc76525dc';

export const FLAUNCH_POSM_ON_ROBINHOOD =
  '0x5cf8e499c7c466c7e2cf127bdf129f57151e65dc';
export const FLAUNCH_POSM_ON_ROBINHOOD_2 =
  '0x07f7850aa55ffb4a6f2693d493c4477747ec6fdc';

export const GRADUATION_HOOKS_ADDRESS_ON_BASE =
  '0xc5a48b447f01e9ce3ede71e4c1c2038c38bd9000';
export const TWAMM_HOOKS_ADDRESS_ON_BASE =
  '0xed1698c29928a6c44cddb0c75ab0e5d47eb72a80';

export const SLIPPAGE_FEE_HOOK_ON_ARBITRUM =
  '0xc4bf39a096a1b610dd6186935f3ad99c66239080';

export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BASE =
  '0x34a45c6b61876d739400bd71228cbcbd4f53e8cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BASE =
  '0xdd5eeaff7bd481ad55db083062b13a3cdf0a68cc';
export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BASE_v2 =
  '0xd60d6b218116cfd801e28f78d011a203d2b068cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BASE_v2 =
  '0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc';
export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_ARBITRUM =
  '0xfd213be7883db36e1049dc42f5bd6a0ec66b68cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_ARBITRUM =
  '0xf7ac669593d2d9d01026fa5b756dd5b4f7aaa8cc';
export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_UNICHAIN =
  '0x9b37a43422d7bbd4c8b231be11e50ad1ace828cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_UNICHAIN =
  '0xbc6e5abda425309c2534bc2bc92562f5419ce8cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_MAINNET =
  '0x6c24d0bcc264ef6a740754a11ca579b9d225e8cc';
export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BSC =
  '0x011a8ed40095f2d7e9c19125b8254b19678d68cc';

export const WETH_HOOKS_ADDRESS_ON_OP_MAINNET =
  '0x480dafdb4d6092ef3217595b75784ec54b52e888';
export const WETH_HOOKS_ADDRESS_ON_UNICHAIN =
  '0x730b109bad65152c67ecc94eb8b0968603dba888';
export const WETH_HOOKS_ADDRESS_ON_BASE =
  '0xb08211d57032dd10b1974d4b876851a7f7596888';
export const WETH_HOOKS_ADDRESS_ON_MAINNET =
  '0x57991106cb7aa27e2771beda0d6522f68524a888';
export const WETH_HOOKS_ADDRESS_ON_MONAD =
  '0x3fad8a7205f943528915e67cf94fc792c8fce888';
export const WETH_HOOKS_ADDRESS_ON_ARBITRUM =
  '0x2a4adf825bd96598487dbb6b2d8d882a4eb86888';

export const RENZO_ON_UNICHAIN = '0x09dea99d714a3a19378e3d80d1ad22ca46085080';
export const AEGIS_ON_UNICHAIN_V1 =
  '0x27bfccf7fdd8215ce5dd86c2a36651d05c8450cc';
export const AEGIS_ON_UNICHAIN_V2 =
  '0xa0b0d2d00fd544d8e0887f1a3cedd6e24baf10cc';
export const AEGIS_V3 = '0x88c9ff9fc0b22cca42265d3f1d1c2c39e41cdacc';
export const AEGIS_V1_1_ON_POLYGON =
  '0x15cD9520D0fAF71c938Db4426F8C58B5cBAa9ACc';

export const AEGIS_ENGINE_ON_MAINNET =
  '0x8f29bd5c8429730fa4c46e6295c4e679ededd0cc';
export const AEGIS_ENGINE_ON_MONAD =
  '0xe449e013004db4a5681e9622ca10c5ba0ea610cc';
export const AEGIS_ENGINE_ON_ROBINHOOD =
  '0xe449e013004db4a5681e9622ca10c5ba0ea610cc';
export const AEGIS_ENGINE_ON_BASE =
  '0x8f29bd5c8429730fa4c46e6295c4e679ededd0cc';
export const STONK_HOOK_V3_ON_ROBINHOOD =
  '0x9265a95731ce3324d3560573f642ed7006789acc';
export const NULL_TREASURY_FEE_HOOK_ON_ROBINHOOD =
  '0xd6fed15af6b0e9e7f804264327865e8b2ec86044';
export const PAIRPAD_QUOTE_FEE_HOOK_ON_ROBINHOOD =
  '0x0a554e092771b5b271171a6123b7f0cfd15460cc';
export const MARLIN_DYNAMIC_FEE_HOOK_ON_ROBINHOOD =
  '0x4bfe12797a92acdbd89bb6a119532163ba9a6080';
export const MARLIN_DYNAMIC_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xa1393e61ee9b9a605103551e1e54b317e2a86080';
export const EVPLUSAI_HOOK_ON_ROBINHOOD =
  '0xcb787a5cdea8b3715d984d82f1203fd7bfebe0c4';
export const STAKD_ETH_FEE_HOOK_ON_ROBINHOOD =
  '0xf6fbd259fd80be4dc9131efd7ed6f2089aa6e0cc';
export const PULSE_V4_HOOK_ON_ROBINHOOD =
  '0xc4a6b9e55df79289203bd6cfa4872d24567ad0c4';
export const BODKIN_FEE_HOOK_ON_ROBINHOOD =
  '0x90e6e9d7f69920d0fc7500e4b23efda96644a5cc';
export const RIPPLES_LAUNCH_HOOK_ON_ROBINHOOD =
  '0xaf59944a7d03b914567cb0272b7e588a7ae7aac4';
export const SELL_TAX_HOOK_ON_ROBINHOOD =
  '0xd99b92d2f5aa03b5f904cb16c690763393174044';
export const HEDGEFUN_HOOK_ON_ROBINHOOD =
  '0x2a16d0973385952cfbe750d37f803d0958472844';
export const TAMA_DYNAMIC_FEE_HOOK_ON_MAINNET =
  '0xdaf785665b6277c19dd68e63fbd42a55253f5080';
export const TRIPLFUN_FEE_HOOK_ON_ARC =
  '0xf3dd4c1a67f7d970a5d77e9b8d1466a613a820cc';
export const ARCHEMIST_HOOK_ON_ARC =
  '0xf22d3f0200bfdc51f2cba9d13a6b04163745a8cc';
export const UBI_FUN_POSITION_MANAGER_ON_ARC =
  '0xc780c0f4aac690908854d351b8bfda2812daefdc';
export const MIGRATOR_HOOK_NFD_BIC_ON_MAINNET =
  '0x78d1a97a9239443070be0353c68762cccf64a888';
export const TAMA_DYNAMIC_FEE_HOOK_ON_BNB =
  '0x47062f22b15a980fd56390f4c2df531b56df1080';
export const STANDARD_TAX_HOOK_ON_ROBINHOOD =
  '0xf1ee073811b14359d850825e48d200483200edcd';

export const ZORA_CREATOR_HOOK_ON_BASE_v1 =
  '0xfbce3d80c659c765bc6c55e29e87d839c7609040';
export const ZORA_CREATOR_HOOK_ON_BASE_v1_0_0_1 =
  '0x854f820475b229b7805a386f758cfb285023d040';
export const ZORA_CREATOR_HOOK_ON_BASE_v1_1_1 =
  '0x9301690be9ac901de52c5ebff883862bbfc99040';
export const ZORA_CREATOR_HOOK_ON_BASE_v1_1_1_1 =
  '0x5e5d19d22c85a4aef7c1fdf25fb22a5a38f71040';
export const ZORA_CREATOR_HOOK_ON_BASE_v1_1_2 =
  '0xd61a675f8a0c67a73dc3b54fb7318b4d91409040';
export const ZORA_CREATOR_HOOK_ON_BASE_v2_2 =
  '0x8218fa8d7922e22aed3556a09d5a715f16ad5040';
export const ZORA_CREATOR_HOOK_ON_BASE_v2_2_1 =
  '0x1258e5f3c71ca9dce95ce734ba5759532e46d040';

export const ZORA_POST_HOOK_ON_BASE_v1 =
  '0xa1ebdd5ca6470bbd67114331387f2dda7bfad040';
export const ZORA_POST_HOOK_ON_BASE_v1_0_0_1 =
  '0xb030fd8c2f8576f8ab05cfbbe659285e7d7a1040';
export const ZORA_POST_HOOK_ON_BASE_v1_0_0_2 =
  '0xe61bdf0c9e665f02df20fede6dcef379cb751040';
export const ZORA_POST_HOOK_ON_BASE_v1_1_1 =
  '0x81542dc43aff247eff4a0ecefc286a2973ae1040';
export const ZORA_POST_HOOK_ON_BASE_v1_1_1_1 =
  '0x5bf219b3cc11e3f6dd8dc8fc89d7d1deb0431040';
export const ZORA_POST_HOOK_ON_BASE_v1_1_2 =
  '0x9ea932730a7787000042e34390b8e435dd839040';
export const ZORA_POST_HOOK_ON_BASE_v2_2 =
  '0xff74be9d3596ea7a33bb4983dd7906fb34135040';
export const ZORA_POST_HOOK_ON_BASE_v2_2_1 =
  '0x2b15a16b3ef024005ba899bb51764fcd58cf9040';
export const ZORA_POST_HOOK_ON_BASE_v2_3_0 =
  '0xc8d077444625eb300a427a6dfb2b1dbf9b159040';
export const ZORA_POST_HOOK_ON_BASE_v2_4_0 =
  '0xf6d0a13609bb5779bc5d639f2ba3bfda83d4d0c0';

export const DOPPLER_HOOKS_ADDRESS_ON_BASE_V2 =
  '0xbb7784a4d481184283ed89619a3e3ed143e1adc0';
export const DOPPLER_HOOKS_ADDRESS_ON_BASE_V3 =
  '0xbdf938149ac6a781f94faa0ed45e6a0e984c6544';
export const DOPPLER_HOOKS_ADDRESS_ON_MONAD =
  '0x580ca49389d83b019d07E17e99454f2F218e2dc0';

export const LIMIT_ORDER_HOOKS_ADDRESS_ON_ARBITRUM =
  '0xd73339564ac99f3e09b0ebc80603ff8b796500c0';
export const LIMIT_ORDER_HOOKS_ADDRESS_ON_UNICHAIN =
  '0x2016c0e4f8bb1d6fea777dc791be919e2eda40c0';
export const LIMIT_ORDER_HOOKS_ADDRESS_ON_BASE =
  '0x9d11f9505ca92f4b6983c1285d1ac0aaff7ec0c0';

export const PANOPTIC_ORACLE_HOOK_ON_UNICHAIN =
  '0x79330fe369c32a03e3b8516aff35b44706e39080';

export const FEY_ON_BASE = '0x5b409184204b86f708d3aebb3cad3f02835f68cc';

export const PUBHOUSE_HOOK_ON_BASE =
  '0x4ab61d774b170d0610fdcc5559aae2c356c600c8';

export const DEAD_PIZZA_LP_HOOK_ON_MAINNET =
  '0xbbbcab5c52bd9a4d89c5f4bae6157a443f86c0cc';
export const DRAGONX_HOOK_ON_MAINNET =
  '0x6f7243ae6b4ccad256aa6fecd3081f51253b1acc';
export const TOKENWORKS_HOOK_ON_MAINNET_2 =
  '0xbd15e4d324f8d02479a5ff53b52ef4048a79e444';
export const TOKENWORKS_HOOK_ON_MAINNET_3 =
  '0xd6a45df0c82c9a686ab1e58fb28d8fc0cf106444';
export const TOKENWORKS_HOOK_ON_MAINNET_4 =
  '0xe3c63a9813ac03be0e8618b627cb8170cfa468c4';
export const TOKENWORKS_HOOK_ON_MAINNET_5 =
  '0x5d8a61fa2ced43eeabffc00c85f705e3e08c28c4';
export const TOKENWORKS_HOOK_ON_MAINNET_6 =
  '0x8fb66c6e0f3cbb25001e0f1c0352cc888cff6444';

export const STRATEGICRESERVE_HOOK_ON_MAINNET =
  '0x6e1babe41d708f6d46a89cda1ae46de95458e444';
export const ENS_WHEEL_HOOK_ON_MAINNET =
  '0xf13bdafb90c79f2201e2ce42010c8ef75fede8c4';
export const ENS_WHEEL_HOOK_ON_MAINNET_2 =
  '0xA312884b73862377317f0071eC6eB5404025A8C4';
export const AQUINAS_HOOK_ADDRESS_ON_BASE =
  '0xd3c1f2174f37f88811f99b1b1b4c1356c0246000';
export const AQUINAS_HOOK_ADDRESS_ON_BASE_2 =
  '0x98Aa253a44497dfa77ec1170e69f851cB17C2000';
export const ASTERIX_HOOK_ADDRESS_ON_MAINNET =
  '0xdad7ea85ff786b389a13f4714a56b1721b56c044';
export const AZTEC_HOOK_ADDRESS_ON_MAINNET =
  '0xd53006d1e3110fd319a79aeec4c527a0d265e080';

export const DELI_HOOK_ADDRESS_ON_BASE =
  '0x570a48f96035c2874de1c0f13c5075a05683b0cc';
export const DELI_HOOK_CONSTANT_PRODUCT_ON_BASE =
  '0x95afbc0fccf974b41380f24e562f15b6dd90fac8';

export const FINDEX_HOOK_ON_OPTIMISM =
  '0xb35297543d357ef62df204d8c3bd0e96038cf440';
export const FINDEX_HOOK_V2_ON_OPTIMISM =
  '0x4e4ecde86fc904b6e7be363e0f4bf127fd7195d8';
export const DYNAMIC_VOLUME_HOOK_ON_OPTIMISM =
  '0x2c3254da64956f495356a482d51e7311347f5044';
export const FINDEX_HOOK_V2_ON_BNB =
  '0x91fb28d8f4906df4e8c71806dfeb882dd82815d8';
export const FINDEX_HOOK_V2_ON_POLYGON =
  '0x6c67d89c4efdc7b88e5b066b7f3d5a99060a55d8';
export const ACTION_HOOK_ON_MAINNET =
  '0x00bbc6fc07342cf80d14b60695cf0e1aa8de00cc';
export const M0_ALLOWLIST_HOOKS_ADDRESS_ON_MAINNET =
  '0xaf53cb78035a8e0acce38441793e2648b15b88a0';
export const M0_TICK_RANGE_HOOKS_ADDRESS_ON_MAINNET =
  '0xde400595199e6dae55a1bcb742b3eb249af00800';
export const UNIDERP_HOOK_ON_UNICHAIN =
  '0xcc2efb167503f2d7df0eae906600066aec9e8444';
export const SUPERSTRATEGY_HOOK_ON_BASE =
  '0x1e0c810a30fb82391df936602c1161421381b0c8';
export const WASSBLASTER_HOOK_ON_BASE =
  '0x35b9b5b023897da8c7375ba6141245b8416460cc';
export const SIMPLE_SELL_TAX_HOOK_ON_BASE =
  '0xca975b9daf772c71161f3648437c3616e5be0088';

export const RING_FEW_ETH_HOOK_ON_MAINNET =
  '0x044301939deb7ca53c4733dd4d9b3bc5ea0c6888';
export const RING_FEW_UNI_HOOK_ON_MAINNET =
  '0x4b3e2a8cf36c7eb0fba2a5b39b20c896c6f22888';
export const RING_FEW_WBTC_HOOK_ON_MAINNET =
  '0x0fe942afdb2f51e25cbf892aad175c6a574f2888';
export const RING_FEW_CBBTC_HOOK_ON_MAINNET =
  '0x8347b7a3807c681513d2b51b8223e59aa16a2888';
export const RING_FEW_USDC_HOOK_ON_MAINNET =
  '0x4b2eb653d13e6c9ac5a0a01fde22f2c8d6592888';
export const RING_FEW_USDT_HOOK_ON_MAINNET =
  '0xbadf77d50478b4432ef1f243b9c0bc7869486888';
export const RING_FEW_DAI_HOOK_ON_MAINNET =
  '0x85b648a64aed6307d5d5ce26e6ae086c17bde888';
export const RING_FEW_WEETH_HOOK_ON_MAINNET =
  '0x877323adbf747f85eb8d182d42f01f34a5492888';
export const RING_FEW_WSTETH_HOOK_ON_MAINNET =
  '0x75ae0292e8ad3ab60b9a1a7b3046d3f4abdfa888';
export const RING_FEW_V2_DIRECT_ROUTING_HOOK_ON_MAINNET =
  '0x1c94eb938ffb066c3a5f0d43e44a428f35a1e888';

export const BVCC_DYNAMIC_FEE_HOOK_ON_BSC =
  '0x8a36d8408f5285c3f81509947bc187b3c0efd0c4';
export const BVCC_DYNAMIC_FEE_HOOK_ON_MAINNET =
  '0xf9ced7d0f5292af02385410eda5b7570b10b50c4';
export const BVCC_DYNAMIC_FEE_HOOK_ON_ARBITRUM =
  '0x2097d7329389264a1542ad50802bb0de84a650c4';
export const BVCC_DYNAMIC_FEE_HOOK_ON_BASE =
  '0x2c56c1302b6224b2bb1906c46f554622e12f10c4';

export const MEME_STRATEGY_HOOK_ON_MAINNET =
  '0x3ba779bad405d9b68a7a7a86ff6916c806a200cc';
export const FARSTR_HOOKS_ADDRESS_ON_BASE =
  '0xc3b8e77ac038aa260035a1911827086c34a9e844';
export const UNIVERSAL_HOOK_ON_UNICHAIN =
  '0xcdfcab084b2d29025772141d3bf473bd9673aaa8';
export const ARTACLE_INDEX_TOKEN_HOOK_ON_BASE =
  '0xd577f945b6025ce1e60ac1a82f2ee8ff3fb428c4';
export const TOKEN_FLOW_TAX_HOOK_ON_MAINNET =
  '0x74803bd586fa5ce3a9ab38b49a7ca633af8700cc';
export const GPO_HOOKS = '0x6cabe2fd9fb60c5afcab7de732b0a224fc382eec';
export const GPX_HOOKS = '0x4519e2b040ff1b64fa03abe2aef0bc99d7cceaa8';
export const LIQUID_LAUNCH_HOOK_ON_BASE =
  '0xea9346e83952840e69beb36df365c4e68de0e080';
export const ARRAKIS_PRIVATE_HOOK_ON_BASE =
  '0xf9527fb5a34ac6fbc579e4fbc3bf292ed57d4880';
export const ARRAKIS_PRIVATE_HOOK_ON_MAINNET =
  '0xf9527fb5a34ac6fbc579e4fbc3bf292ed57d4880';
// same CREATE2 address on 7 chains
export const ARRAKIS_PRIVATE_HOOK_V2 =
  '0xa4e6f5500e88691fdcb289aa0e99067481434880';
export const CUSTOM_FEE_MEV_PROTECTION_HOOK_ON_MAINNET =
  '0xd5770936a6678353f1b17c342b29c4416b029080';
export const ZOO_FINANCE_LNT_VATH_ATH_HOOKS_ADDRESS_ON_ARBITRUM =
  '0xbf4b4a83708474528a93c123f817e7f2a0637a88';
export const BASEMEME_HOOK_ADDRESS_ON_BASE =
  '0x755776c51399f7ee15d47ddaf47347d26f5ca840';
export const AI_PROTOCOL_SWAP_FEE_HOOK_V1_ON_BASE =
  '0x121f94835dab08ebaf084809a97e525b69e400cc';
export const CLAUNCH_HOOK_ON_BASE =
  '0x2f9354bbb0edef5c2a5c4b78d0c59d73412a28cc';
export const SEEDIFY_SPARK_HOOK_ON_BASE =
  '0x2fd54aaf84023eda60bd65edb5914c1a306850cc';
export const ANSTROM_HOOK_ON_BASE =
  '0x631352aaa9d6554848af674106bcd8bb9e59a5cf';
export const TETRIS_CUSTOM_DYNAMIC_FEE_HOOK_ON_MAINNET =
  '0x3a3a9a072ab438335a52e0cf064f7ec91d824080';
export const AUTO_LIQUIDITY_GENERATOR_HOOK_ON_MAINNET =
  '0x5725dF570e0008997daCef46bC179bbFc4D125cc';
export const ADAPTIVE_BURN_HOOK_ON_BASE =
  '0x5798a5e371346c8e4af1dbc166549d360e008044';
export const DRXGAI_HOOK_ON_BASE = '0x66E51DEab56975Bb1c64413bd3AB01FA95B82acc';
export const INT_FEE_HOOK_ON_BASE =
  '0x9850de90445233c2561dd29fc67aaa353b48a888';
export const ALPHIX_LVR_FEE_HOOK_ON_BASE =
  '0x7cbbff9c4fcd74b221c535f4fb4b1db04f1b9044';
export const ANGSTROM_L2_HOOK_1_ON_BASE =
  '0xcd256a2f4574cb6aca4837313ad225d2fe1de5cf';
export const ANGSTROM_L2_HOOK_2_ON_BASE =
  '0x7fa49d29481b6d168505ccde26635e204c09e5cf';
export const LIQUID_PROTOCOL_HOOK_ON_BASE =
  '0x80e2f7dc8c2c880bbc4bdf80a5fb0eb8b1db68cc';
export const LIQUID_PROTOCOL_HOOK_STATIC_ON_BASE =
  '0x9811f10cd549c754fa9e5785989c422a762c28cc';
export const TOKENS_FUN_ON_BASE = '0x7debe6943acefe85c4ee81aadd736466e07528cc';
export const TOKENS_FUN_2_ON_BASE =
  '0x1f6c7744a0b0393db8e96d3aaa023146828028cc';
export const TOKENS_FUN_3_ON_BASE =
  '0xab29e4cb49980a6ac152515bb69470e0dedc68cc';
export const TOKENS_FUN_4_ON_BASE =
  '0x73e74c090446ad7c9745eba3c26f3e1a9680e8cc';
export const UPEG_HOOK_ON_MAINNET =
  '0xe54082DfBf044B6a8F584bdDdb90a22d5613C440';

export const GUIDESTAR_STABLE_STABLE_HOOK_ON_MAINNET =
  '0x0000113dcf4add69999fad8f20f2b63f979bfcc0';
export const GUIDESTAR_STABLE_STABLE_HOOK_ON_ARBITRUM =
  '0x630e9cac0fff557bd3a01daa111ed253c771bcc0';
// Same CREATE2 deployment as the Arbitrum entry.
export const GUIDESTAR_STABLE_STABLE_HOOK_ON_XLAYER =
  '0x630e9cac0fff557bd3a01daa111ed253c771bcc0';
export const VOLATILE_PAIR_HOOK_ON_MAINNET =
  '0x000022ec4ebd6b12294396e852e4c3876b253cc0';
export const ETIM_TAX_HOOK_ON_MAINNET =
  '0x41a9bf2969af822942a553babd6d8dda0dff80cc';
export const ASH_HOOK_ON_MAINNET = '0xebac1d1a384d3ae1a162fdf30788fcfa228380cc';
// multiple deployments of the same contract
export const LIVO_SWAP_HOOK_ON_MAINNET =
  '0x627fa6f76fa96b10bae1b6fba280a3c9264500cc';
export const LIVO_SWAP_HOOK_V2_ON_MAINNET =
  '0x068241d20c59980abeaeded990d2441f05f5c0cc';
export const LIVO_SWAP_HOOK_V3_ON_MAINNET =
  '0x10392843021a1af0abe3b1a21f14673dc05340cc';

export const JANPU_STATIC_FEE_V2_ON_BASE =
  '0xb67f057bfbcb27ff9908dbf2d3d9dbd89d29e8cc';
export const JANPU_HOOK_DYNAMIC_FEE_V2_ON_BASE =
  '0x49659b737c672324a221623f8d3f29e5687f28cc';
export const BURN_ON_SWAP_HOOK_ON_BASE =
  '0xb3ae7c0495fe4d20786cf6d119c7a821f83f40cc';

export const UNIAGENT_V4_HOOK_ON_MAINNET =
  '0xa5db9bd1eac09894c680fe56bc5db26078c800cc';

export const TTTHOOK_ON_MAINNET = '0xdee7a2ffa963f82facbb12a4e3e8909e4a51a444';

export const JRNY_HOOK_ON_MAINNET =
  '0x8cec12bc7ea6b92cd330b77e163fe5dbde88c0cc';

export const A51PEG_HOOK_ON_BASE = '0x1c0c00db76140b4e7deb997ccf1246d8d6b80440';

const AEGIS_DFM_ADDRESS = '0xb4f4949e8d0a177bb6d2fea33e9516bb219610cc';
// same address across all supported chains
export const AEGIS_DFM_ON_MAINNET = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_UNICHAIN = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_OPTIMISM = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_BASE = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_ARBITRUM = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_POLYGON = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_ZORA = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_WORLDCHAIN = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_XLAYER = AEGIS_DFM_ADDRESS;
export const SIZE_MEME_HOOK_ON_XLAYER =
  '0x48ab5124b299c4c437ee6b3a03325ff3b9b56044';
export const KLIK_LABS_HOOK_ON_MAINNET =
  '0xb8d9477eb6ef5f0df5219cf0c8130dd7e520e0cc';
export const AEGIS_DFM_ON_SONEIUM = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_AVALANCHE = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_BNB = AEGIS_DFM_ADDRESS;
export const AEGIS_DFM_ON_CELO = AEGIS_DFM_ADDRESS;

export const ONCHAIN_RAID_ON_MAINNET =
  '0x319c49f68df3da28edceb691dac45e0a16d1d0cc';

export const SNAPBACK_PROTOCOL_ON_BASE =
  '0x2063a2b535a59911532cdf4d1cf28501099f0aec';

export const DEPLOYERTAXHOOK_ON_MAINNET =
  '0x990a91c744d50fe05a123a80f5a5a6a966f28088';

export const SUPER_STRATEGY_ON_BASE =
  '0xca51c787e7136db1cbfd92a24287ea8e9363b0c8';
export const SUPER_STRATEGY_V2_ON_BASE =
  '0x5c062f56e7f1a5cf25b95e626af15176f52fb0c8';
export const SUPER_STRATEGY_V3_ON_BASE =
  '0x6646b048fba0a70a692f7690ae6dad83bcacb0c8';

export const BACKGEOORACLE_ON_MAINNET =
  '0xb13250f0dc8ec6de297e81cda8142db51860bac4';
export const BACKGEOORACLE_ON_BASE =
  '0x59f39091fd6f47e9d0bcb466f74e305f1709bac4';
export const BACKGEOORACLE_ON_BNB =
  '0x77b2051204306786934be8bec29a48584e133ac4';
export const BACKGEOORACLE_ON_ARBITRUM =
  '0x3043e182047f8696dfe483535785ed1c3681bac4';
export const BACKGEOORACLE_ON_OPTIMISM =
  '0x79234983ded8eaa571873fffe94e437e11c7fac4';
export const BACKGEOORACLE_ON_UNICHAIN =
  '0x54bd666ea7fd8d5404c0593eab3dcf9b6e2a3ac4';

export const JRNY_HOOK_V2_ON_MAINNET =
  '0x49c4ab474dc5519bfe120acb4098d3e6f61b40cc';

export const ETIMTAXHOOK_V2_ON_MAINNET =
  '0x05388fb8b99b66867f08b2841d6baaea58b040cc';

export const PAMHOOK_ON_MAINNET = '0x34052720fd88197718251765fe03611d740c00cc';

export const TAXHOOK_ON_MAINNET = '0x6fb14025194d3921942b269ba49c988fbd3fc0cc';

export const SETHHOOK_ON_BASE = '0xe0e522e5888e398d9e5d4d90a48c489425cb2888';

export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BSC_v2 =
  '0x0fcb2c049786054fd35330db361a75a88903a8cc';
export const CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_ROBINHOOD =
  '0x48b8f6ad3a1b4aa477314c9a23035b8f84dde8cc';
export const CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_ROBINHOOD =
  '0x65efdf8cce99b53c925df878df275df21cb6e8cc';

export const THE_POOL_ON_ARBITRUM =
  '0x486579de6391053df88a073cebd673dd545200cc';

export const VORTEXHOOK_ON_MAINNET =
  '0x068f3dd75f3537bc5b396bc0ead71b832c0c2acc';

export const DIAMONDHANDSHOOK_ON_MAINNET =
  '0x1df8e3ce04a62922506e4ba303e1338583155044';

export const LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET =
  '0x958a0904940f744f8c6b72c043ceee3ea34ae888';
export const LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET =
  '0x958942af77dcd973b815b2a16bd88a5134c46888';
export const FEW_V2_SHELL_HOOK_ON_MAINNET =
  '0xbebc5239e446bc78b46654ad943b0fc19a31e088';
export const FEW_V2_SHELL_HOOK_ON_MAINNET_2 =
  '0xb39aa0fea3d8940c1106059460934ccfb0212088';
// STUUS min-buy hook
export const STUUS_MIN_BUY_HOOK_ON_MAINNET =
  '0x0e14d8ec45656ee16ad3cafcb9dfc6709fd68040';

// USDD PSM aggregator
export const USDD_PSM_HOOK_ON_MAINNET =
  '0x013850fac166377480d148471f6243078c482888';
export const USDD_PSM_HOOK_ON_BNB =
  '0x88e77a3662954d369bfbb4560d72ae006224a888';
// BinHook V2
export const BIN_HOOK_V2_ON_ROBINHOOD =
  '0x974215f4c6ce01dd2c52bcbb32e144d8e6722888';
// Sinjoh launchpad hook
export const SINJOH_PREFERRED_HOOK_ON_ROBINHOOD =
  '0x4932a271bfb08c1a97f07d8bb85b876a378b6fec';
// cETH LP-fee hook
export const CETH_FEE_HOOK_ON_ROBINHOOD =
  '0x051f8b642f1eb154bd39cc3fe11440bbada38000';

// Origin-currency `balanceOf` storage slots (lowercased currency -> slot) for
// the FewV2 Shell hooks on mainnet. Declared above ZLCA_HOOKS_PER_CHAIN, which
// references it at module load. The hooks flash-`take` the swap input out of
// the PoolManager inside beforeSwap (`settleBeforeSwap`), so a V4Quoter run —
// which never settles the input — must have it funded via an eth_call state
// override on these slots. Supplied by the hook team and re-verified on-chain
// (the PoolManager's stored balance at keccak256(poolManager, slot) equals its
// balanceOf): COINon(51), USDC(9), WAVAX(5), WETH(3). COINon/USDC/WAVAX are the
// ERC-20 legs shared by both deployments; the WETH-mode hook (…2088) also
// trades WETH, while the native-ETH-mode hook (…e088) uses native ETH
// (address(0)) for that leg — a native balance a storage override can't fund,
// so its native-ETH-input quotes stay uncovered (unchanged from today).
const FEW_V2_SHELL_ERC20_BALANCE_SLOTS_ON_MAINNET: Record<string, bigint> = {
  '0xf042cfa86cf1d598a75bdb55c3507a1f39f9493b': 51n, // COINon
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 9n, // USDC
  '0x85f138bfee4ef8e540890cfb48f620571d67eda3': 5n, // WAVAX
};

// Declared above ZLCA_HOOKS_PER_CHAIN, which references it at module load.
export const ETORO_TOKENIZED_EQUITIES_RFQ_ON_MAINNET =
  '0x2494d3d872a99b7b055304692454a226879de888';
// Native/ERC-20 USDC converter on Arc (Uniswap-deployed, v4-hooks-public
// ArcUSDCHook): a zero-liquidity return-delta hook that re-denominates between
// 18-decimal native USDC (address(0)) and the 6-decimal ERC-20 view of the
// SAME balance at 0x3600...0000 — nothing is wrapped, the hook takes one form
// from the PoolManager and settles the other from the same balance. Its only
// pool is (address(0), 0x3600, fee 0, tickSpacing 1), initialized at
// 2^96 / 1e6 = the exact 1e12 raw ratio, so slot0 already reads the true
// price and the pool needs no `sqrtPriceFromQuoter`. It is the bridge between
// the ERC-20 form every request names (trading always sends 0x3600) and any
// V4 pool keyed on native USDC.
export const NATIVE_USDC_CONVERTER_HOOK_ON_ARC =
  '0xcf2f5f59dfb87eb716d16b37e3e35999b9e56888';
export const DUALPOOL_HOOK_ON_MAINNET =
  '0x00000078bd49d5279a99b5f4011a5c61ee8caac0';
// Aerodrome Slipstream aggregator singleton on Base: no `expiryBlock()`,
// wired to the Slipstream factory 0xf8f2eB4940CFE7d13603DDDD87f123820Fc061Ef.
export const SLIPSTREAM_AGG_HOOK_ON_BASE =
  '0xa1dfe862f1111f5e9d466fd4d7297d7d4fa76888';
// Aerodrome Classic aggregator
export const AERODROME_CLASSIC_AGGREGATOR_ON_BASE =
  '0xa27c837fff49db0089f639a5ae2362c17f7b2888';
export const AERODROME_CLASSIC_AGGREGATOR_V2_ON_BASE =
  '0xeb9b1163b1eb51b00f53a6b2133430bd42832888';
// FountainUrm ERC-4626 wrapper
export const FOUNTAIN_URM_HOOK_ON_BASE =
  '0xe55a5e3d35ad2b0bbe3a0bf9ad13de2599d2e888';
// WOOFi aggregator
export const WOOFI_AGGREGATOR_ON_BASE =
  '0x77132a6b5760651447da262b1180430ae84e2888';
export const WOO_PPV2_AGGREGATOR_ON_POLYGON =
  '0xf6e170d6ea82c005e90c101e65a57784be072888';
export const WOO_PPV2_AGGREGATOR_ON_ARBITRUM =
  '0x3336b2bfc1fc2edd5d0c34abeaafab379c742888';
export const WOO_PPV2_AGGREGATOR_ON_OPTIMISM =
  '0x41ef917128875f75da696a31654440d05d322888';
export const WOO_PPV2_AGGREGATOR_ON_AVALANCHE =
  '0x2725ffb0695a5aebaf7330e8bc9442f8eed52888';
export const WOOFI_AGGREGATOR_ON_ARBITRUM =
  '0x772d41ff3325b5457be90cd79f0dd5c56be12888';
export const WOOFI_AGGREGATOR_ON_AVALANCHE =
  '0x77ce1bcb2bcca5fb6677fcd9deb68a7b64c72888';
export const WOOFI_AGGREGATOR_ON_BNB =
  '0x774791c6557d3ce1fcddc8f29d8a8f5f945c2888';
export const WOO_PPV2_AGGREGATOR_ON_BASE =
  '0x75340154bf95f1c9f7c57cf71aad9e8d42002888';
export const WOO_PPV2_AGGREGATOR_V2_ON_OPTIMISM =
  '0x0cb1c425aba82507adb89c067e7646c52fa02888';
export const WOO_PPV2_AGGREGATOR_V2_ON_ARBITRUM =
  '0x08f1f30bc37ce96ef8370d0cc7f550e3cafc2888';
export const WOO_PPV2_AGGREGATOR_V2_ON_POLYGON =
  '0x007dfd3aa3c72ea427dfe6c655f247a9f9e72888';
// PropAMM aggregator
export const PROPAMM_AGGREGATOR_ON_BASE =
  '0x5159b939db93df3a9cce73a2449c8727b4daa888';
// Aero Slipstream aggregator
export const AERO_SLIPSTREAM_AGGREGATOR_ON_OPTIMISM =
  '0xdcb0c5ed62e12e5a39acbf710fdf6dcd75ec2888';
// Uniswap's Aero V3 SlipstreamAggregator (v1.0, no author fee), wired to the
// Aero V3 CLFactory 0x9CB220581b91b0C83223012FE69688b92aD07a76. Also listed in
// GuideStar as aeroSlipstreamV3.
export const AERO_V3_SLIPSTREAM_AGGREGATOR_ON_BASE =
  '0xa17be220bfb2325482b32e5c6e3d7cf2b7702888';
export const AERO_SLIPSTREAM_AGGREGATOR_ON_ARC =
  '0x0bf6bd200bb39df2d85578d1725e3f40d6682888';
export const AERO_SLIPSTREAM_ELYSIUM_AGGREGATOR_ON_ELYSIUM =
  '0x5b3ab7cbc759effecc75c1387ba980d278382888';
// Fluid DEX T1 aggregator
export const FLUID_DEX_T1_AGGREGATOR_ON_BASE =
  '0x765cf0d0b8f523dbbab8b00a4d66e45fca842888';
// Ramses aggregator
export const RAMSES_V3_ELYSIUM_AGGREGATOR_ON_ELYSIUM =
  '0x97c8022eba8b1d5b3441248979a0d79601fe2888';
// Pharaoh aggregators
export const PHARAOH_V3_AGGREGATOR_ON_AVALANCHE =
  '0xdb0172e3745ea7c8448534533dcb4ac0ab822888';
export const PHARAOH_LB_AGGREGATOR_ON_AVALANCHE =
  '0xbcbd509992a140ec5380d6ecbe960c8197a52888';
// DODO V2 aggregators
export const DODO_V2_AGGREGATOR_WBTC_USDC_ON_POLYGON =
  '0x2fd2d6c11c678b64b3fd3a6acb49818b24452888';
export const DODO_V2_AGGREGATOR_USDCE_WETH_ON_POLYGON =
  '0xbab3ae70f7de795d3f658bd5cc226bab3b5f2888';
export const DODO_V2_AGGREGATOR_BTCB_USDC_ON_AVALANCHE =
  '0xd340727bc278cc5f32d4433eff19ec2a6bce2888';
export const DODO_V2_AGGREGATOR_WETHE_USDC_ON_AVALANCHE =
  '0x143d81826bd4cc07ced69c910e5f8888e1782888';
// PancakeSwap V3 aggregator
export const PANCAKE_V3_AGGREGATOR_ON_BNB =
  '0xda546ccfe17c5f825e26b9797b4a02177d6d2888';
export const PANCAKE_V3_AGGREGATOR_BSTOCKS_ON_BNB =
  '0x37cd72fabf04d02879392b1293da26ab548d2888';
export const PANCAKE_V3_AGGREGATOR_W3_ON_BNB =
  '0xb807c6b295a8d548f49419a75292218f4e8a2888';
// Curve StableSwap-NG aggregator
export const CURVE_STABLE_NG_AGGREGATOR_ON_MAINNET =
  '0x1a0156236e898a1efa7625c72b0f1e2d150b2888';

// Zero-liquidity external-fill adapters. Declared above ZLCA_HOOKS_PER_CHAIN,
// which references them at module load.
export const LOOPER_LFJ_HOOK_ON_AVALANCHE =
  '0xf309d6570ed3e7f3c8e1e2de3a22a37bd92a6888';
export const SPARK_PSM3_HOOK_ON_BASE =
  '0x74f7d1513b19a0eef351db0f6e48a290aaf02888';
export const LOOPER_ORIGIN_ARM_HOOK_ON_MAINNET =
  '0x361395fb06581ccba1c55c25be790a2995652888';

// Groma's GroPrimaryMarketHook (groma-dev/gromacoin), source-verified on
// Etherscan (solc 0.8.26). Mints and redeems GRO at NAV inside `beforeSwap`
// against its v4GRO permissions adapter, so its pool holds no liquidity; it
// gates swaps on the adapter allowlist (ERC-3643/T-REX identity
// verification), so swaps revert for non-verified accounts and need UR 2.2+.
// Sepolia testnet deploy. Declared above ZLCA_HOOKS_PER_CHAIN, which
// references it at module load.
export const GRO_PERMISSIONED_HOOK_ON_SEPOLIA =
  '0xe14faba2f92e9f48b36ba6dd08bbc69333a80888';
// Groma GroPrimaryMarketHook (Base), white-glove permissioned partner.
// Zero-liquidity NAV mint/redeem (in ZLCA_HOOKS_PER_CHAIN below);
// permissionedTokens.ts registration still pending Groma's deployment data.
export const GRO_PERMISSIONED_HOOK_ON_BASE =
  '0xd49f2426c19cba72d7ae919d7704f3497b234888';
// flETH 1:1 ETH-wrapper hooks (flETHHooks). Defined here (above ZLCA_HOOKS_PER_CHAIN)
// because they are referenced in that map. Identical source across Ethereum,
// Unichain, Robinhood, Ink, Arbitrum (Base is a separate earlier build).
export const FLETH_HOOK_ON_MAINNET =
  '0x1ba56371505975eb65bd0789bb78a977b126e888';
export const FLETH_HOOK_ON_UNICHAIN =
  '0x26ba4c1494926c861994e24f9d906234fdf4a888';
export const FLETH_HOOK_ON_ROBINHOOD =
  '0xea22ae03085caf74ac3393f9902539fbe9786888';
export const FLETH_HOOK_ON_INK = '0x1acf9e1642a3edaf0013f3f1a48adfb7ab54a888';
export const SATS_HOOK_ON_INK = '0x937270e122eebcb21c9b4833ca7203c67ceceacc';
export const KALOS_V4_FEE_HOOK_ON_ELYSIUM =
  '0x0559ef6bc07974bfab2149d7fbc0e898914115cf';
export const NEST_AVR_HOOK_ON_ELYSIUM =
  '0x98c8b4690ed910409b857d9156e586a2b2917de3';
// Kleos launch hooks
export const KLEOS_V5_HOOK_ON_ELYSIUM =
  '0x0fa71294c909b11a0b805df4763ba576c69c2acc';
export const KLEOS_V5_HOOK_V2_ON_ELYSIUM =
  '0x1fe9c91651d42a74048dcfcfa63175f8a12eeacc';
export const FLETH_HOOK_ON_ARBITRUM =
  '0x2a8d203ebc8e165b4d94b18131365f4d1c19e888';

/**
 * "ZLCA Hooks" — Zero-Liquidity Custom-Accounting hooks: V4 hooks whose
 * custom accounting means their pools hold no ordinary LP positions, so the
 * standard concentrated-liquidity `liquidity` field is structurally always 0
 * and their subgraph `totalValueLockedETH` may not reflect real backing
 * either. Neither is a usable admission signal, so they are admitted to
 * routing purely by membership in this registry (a small, explicitly curated
 * list — every address here must ALSO appear in `HOOKS_ADDRESSES_ALLOWLIST`).
 * The hook settles the whole swap inside the PoolManager unlock, so the
 * standard V4Quoter prices them fine.
 *
 * Do not add a hook whose pools can involve permissioned or
 * compliance-sensitive tokens — this list applies no known-token bounding —
 * unless the hook is also a `PERMISSIONED_HOOKS_BY_CHAIN` deployment, whose
 * pool admission bounds its pools instead.
 *
 * The map value is the hook's per-hop gas overhead (gas units): a ZLCA entry
 * carries this gas figure, unlike a plain `HOOKS_ADDRESSES_ALLOWLIST` entry.
 * Add future zero-liquidity custom-accounting hooks here for the same
 * treatment automatically.
 */
export interface ZlcaHookConfig {
  /** Per-hop gas overhead (gas units) added on the heuristic estimation path. */
  gasOverheadPerHop: bigint;
  /**
   * Per-hop gas overhead under the Amsterdam gas regime (`gasRegimeForChain`
   * in `core/gas/gas-costs.ts`). The Amsterdam heuristic base is higher, so
   * this is the hook's excess over that base and can be lower than
   * `gasOverheadPerHop`. When absent, `gasOverheadPerHop` applies on both
   * regimes.
   */
  amsterdamGasOverheadPerHop?: bigint;
  /**
   * The hook's V4Quoter gas per hop when the swap crosses no initialized
   * tick, above a hookless hop. It lets `v4CrossingGas`
   * (`core/gas/v4CrossingGas.ts`) separate the hook's own quoter gas from
   * the crossing gas. Set it for every hook whose pools hold concentrated
   * liquidity in the PoolManager, so that a swap can cross initialized
   * ticks, and for no other hook. On mainnet these are StablePair,
   * VolatilePair and the two Few V2 Shell deployments. When absent, a route
   * through the hook gets no crossing term, and the per-hop overhead above
   * must cover crossings.
   */
  quoterGasOverheadPerHop?: bigint;
  /**
   * Derive the pool's `sqrtPriceX96` (and tick) from a small V4Quoter probe
   * instead of the PoolManager's slot0. Set this for hooks that settle swaps
   * against reserves outside the PoolManager (an external DEX pool, an RFQ
   * fill): their pool holds no liquidity and its slot0 stays at whatever
   * `initialize` was called with — 2^96, a 1:1 raw price, for the Slipstream
   * singleton — forever. The SDK trade's mid price, and so the response's
   * `priceImpact`, is derived from slot0, so for a pair whose decimals differ
   * it is off by the decimal ratio (~5e11 for USDC/LAPTOP) and `priceImpact`
   * clamps to -100 on every route through the pool. The probe runs at pool
   * refresh (`stores/pool/ZlcaQuoterPriceReader.ts`, via
   * `OnChainV4PoolsRepository`); any failure keeps the slot0 value. Not
   * needed where the placeholder happens to be right (LitePSM DAI/USDS is 1:1
   * with equal decimals). Quoting itself is unaffected either way: the
   * V4Quoter always executes the hook.
   */
  sqrtPriceFromQuoter?: boolean;
  /**
   * The hook takes the swap input out of the PoolManager inside
   * `beforeSwap` (an ERC-4626 wrapper's `take` before `vault.deposit`), so
   * the input must be settled before the swap runs. Routes through the hook
   * are flagged `settleBeforeSwap` in the quote response, and the calldata
   * UniRoute simulates and the Trading API sends is encoded SETTLE then
   * SWAP. Without it the swap reverts whenever the PoolManager holds less of
   * the input token than the swap amount. The SDK encodes this for
   * EXACT_INPUT only, so EXACT_OUTPUT routes through the hook are dropped.
   */
  settleBeforeSwap?: boolean;
  /**
   * `settleBeforeSwap` for EXACT_INPUT only. EXACT_OUTPUT routes through the
   * hook are kept and encoded SWAP then SETTLE as for any hook, so they fill
   * only up to the PoolManager's own balance of the input token, and their
   * quotes get no `poolManagerBalanceSlots` funding to match. For hooks
   * whose exact-out swaps work from that balance, where dropping them would
   * lose routes.
   */
  settleBeforeSwapExactIn?: boolean;
  /**
   * Storage slot of each pool currency's `balanceOf` mapping, keyed by the
   * lowercased currency. A settle-before-swap hook takes the input out of the
   * PoolManager, and the V4Quoter never settles it, so a quote funds the
   * PoolManager's balance of these currencies with an `eth_call` state
   * override and runs the real hook.
   */
  poolManagerBalanceSlots?: Readonly<Record<string, bigint>>;
}

// Shared ZLCA config for the xStock ERC-4626 vault wrap hooks. 250_000n is a
// conservative per-hop estimate (the vaults have no flow yet to measure
// directly); recalibrate once the pools see prod swaps. Kept as one const so
// the gas figure stays a single source of truth as more Wave-N xStock vaults
// are allowlisted. The wrap hook takes its input inside beforeSwap, so it
// settles before the swap.
const XSTOCK_VAULT_WRAP_ZLCA_CONFIG: ZlcaHookConfig = {
  gasOverheadPerHop: 250_000n,
  sqrtPriceFromQuoter: true,
  settleBeforeSwap: true,
};

// Every xStock wrap hook (from xStockWrapHooks.ts) gets the shared config plus
// the balance slots of its own two currencies. Built here so
// ZLCA_HOOKS_PER_CHAIN can reference it as one entry at module load.
const XSTOCK_WRAP_HOOKS_ZLCA_ON_MONAD: Record<string, ZlcaHookConfig> =
  Object.fromEntries(
    XSTOCK_WRAP_HOOKS_ON_MONAD.map(
      ({hook, underlying, wrapper}) =>
        [
          hook,
          {
            ...XSTOCK_VAULT_WRAP_ZLCA_CONFIG,
            poolManagerBalanceSlots: {
              [underlying]: XSTOCK_BALANCE_SLOT,
              [wrapper]: XSTOCK_VAULT_BALANCE_SLOT,
            },
          },
        ] as const
    )
  );

// The BNB "bstock" equity tokens are OpenZeppelin ERC-7201 ERC20s: balances
// live in the namespaced `openzeppelin.storage.ERC20` struct.
const BSTOCK_BALANCE_SLOT =
  0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;

// Gas fields of both mainnet Few V2 Shell deployments, which run the same hook
// contract. The native-ETH deployment cannot be measured while it is paused,
// so it shares the values measured on the WETH-mode deployment, and a
// recalibration of either changes both.
const FEW_V2_SHELL_GAS_ON_MAINNET: Pick<
  ZlcaHookConfig,
  'gasOverheadPerHop' | 'amsterdamGasOverheadPerHop' | 'quoterGasOverheadPerHop'
> = {
  gasOverheadPerHop: 620_000n,
  amsterdamGasOverheadPerHop: 830_000n,
  quoterGasOverheadPerHop: 450_000n,
};

// Intersected with Record<number, ...> (matching HOOKS_ADDRESSES_ALLOWLIST's
// shape) so this can be indexed by both this file's @uniswap/sdk-core ChainId
// and the separate, numerically-overlapping ChainId enum in lib/config.ts.
export const ZLCA_HOOKS_PER_CHAIN: Partial<
  Record<ChainId, Record<string, ZlcaHookConfig>>
> &
  Record<number, Record<string, ZlcaHookConfig>> = {
  // Values were measured on a mainnet fork at block 26,251,620 (or the
  // block named in the entry) with the patched anvil, --hardfork osaka and
  // amsterdam, same calldata. Each live pool of the hook was swapped through
  // the Universal Router in both directions, exact in and exact out, in two
  // V4 action envelopes and at up to four sizes, with a recipient that holds
  // the output token and with a fresh recipient (zero output balance, or a
  // new account for native out). Only swaps that the V4Quoter quotes and
  // that fill completely count, because uniroute cannot route the others.
  // The need is the largest eth_estimateGas minimum gas limit minus the
  // heuristic estimate for the same route and quote without this overhead
  // (V4 single hop 97,000 Osaka, 182,000 Amsterdam, plus the crossing term of
  // `v4CrossingGas` on mainnet), per hop through the hook. Swaps that cross
  // more than one initialized tick count too. The value is the need plus
  // 20%, rounded up to 10,000. DualPool keeps its values, which are above
  // that. The Osaka value of the hooks measured at block 26,579,189 is at
  // least 500,000.
  // StablePair and VolatilePair pools hold concentrated liquidity, so their
  // swaps cross initialized ticks, and `quoterGasOverheadPerHop` turns on the
  // crossing term for them. Their value is also at least the need of swaps
  // that cross at most one initialized tick without the crossing term, plus
  // 20% and rounded up to 10,000, so a
  // route that gets no crossing term (another hook without a quoter
  // reference on the route, or no quoter gas) still covers those swaps.
  // The values cover the heuristic path only, and only a recipient that
  // already holds the output token. A fresh recipient creates a new output
  // slot once per transaction, not once per hop. Trading reserves that cost
  // downstream (97,920 per new slot on Amsterdam, ROUTE-2487, and the 1.3
  // padding on Osaka), so the fresh need is listed but not used.
  [ChainId.MAINNET]: {
    // Osaka need 248,145 (fresh 266,397). Amsterdam need 277,504 (fresh
    // 368,449).
    [LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET]: {
      gasOverheadPerHop: 300_000n,
      amsterdamGasOverheadPerHop: 340_000n,
    },
    // Osaka need 121,803 (fresh 139,676). Amsterdam need 111,553 (fresh
    // 195,244).
    [LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET]: {
      gasOverheadPerHop: 150_000n,
      amsterdamGasOverheadPerHop: 140_000n,
      // Takes its input from the PoolManager in beforeSwap, so without this
      // DAI->USDC was capped at the PoolManager's DAI (~351.8k at block
      // 26,637,286) and USDC->DAI at its USDC (~34.4M).
      settleBeforeSwapExactIn: true,
      poolManagerBalanceSlots: {
        '0x6b175474e89094c44da98b954eedeac495271d0f': 2n, // DAI
        '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 9n, // USDC
      },
    },
    // Osaka need 385,127 (fresh 424,166). Amsterdam need 516,753 (fresh
    // 534,217). Block 26,579,189.
    [USDD_PSM_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 500_000n,
      amsterdamGasOverheadPerHop: 630_000n,
      sqrtPriceFromQuoter: true,
      // The hook takes the swap input out of the PoolManager in beforeSwap.
      // Without settle-before-swap, USDD->USDT only quoted and filled up to
      // the PoolManager's own USDD balance (25,358 USDD at block 26,637,286).
      // Exact-in only: exact-out keeps working from that balance (USDT->USDD
      // at any size), where full settleBeforeSwap would drop it.
      settleBeforeSwapExactIn: true,
      poolManagerBalanceSlots: {
        '0x4f8e5de400de08b164e7421b3ee387f461becd1a': 2n, // USDD
        '0xdac17f958d2ee523a2206206994597c13d831ec7': 2n, // USDT
      },
    },
    // Osaka need 2,041,530 (fresh 2,047,430), and the Osaka value is 1.47
    // times the need. Amsterdam need 4,481,162 (fresh 4,251,855). Swaps above
    // the pool's quotable size fill only in part, need up to 4,003,411 on
    // Osaka and 6,538,503 on Amsterdam and are not counted, because the
    // V4Quoter rejects them. Most of the gas is the hook's ERC-4626 vault
    // withdraw and deposit, so it depends on the vault state at the measured
    // block more than on the swap amount.
    [DUALPOOL_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 3_000_000n,
      amsterdamGasOverheadPerHop: 5_380_000n,
    },
    // Osaka need 110,535 (fresh 128,982). Amsterdam need 77,033 (fresh
    // 182,924).
    [ETORO_TOKENIZED_EQUITIES_RFQ_ON_MAINNET]: {
      gasOverheadPerHop: 140_000n,
      amsterdamGasOverheadPerHop: 100_000n,
    },
    // Osaka need 84,384 (fresh 102,819), and 104,017 for at most one
    // crossing without the crossing term. Amsterdam need 57,164 (fresh
    // 163,041), and 98,420 without the term. Zero-crossing quoter gas above a
    // hookless hop is at most 21,889.
    [GUIDESTAR_STABLE_STABLE_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 130_000n,
      amsterdamGasOverheadPerHop: 120_000n,
      quoterGasOverheadPerHop: 22_000n,
    },
    // Osaka need 65,899 (fresh 94,676), and 122,605 for at most one crossing
    // without the crossing term. Amsterdam need 225,442 (fresh 420,912), and
    // 270,474 without the term. Swaps up to 7 crossings count. Zero-crossing
    // quoter gas above a hookless hop is at most 25,557.
    [VOLATILE_PAIR_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 150_000n,
      amsterdamGasOverheadPerHop: 330_000n,
      quoterGasOverheadPerHop: 26_000n,
    },
    // Paused at block 26,579,189, so no swap could be measured. It uses the
    // values of the WETH-mode deployment below, which is the same hook
    // contract.
    [FEW_V2_SHELL_HOOK_ON_MAINNET]: {
      ...FEW_V2_SHELL_GAS_ON_MAINNET,
      sqrtPriceFromQuoter: true,
      // Native-ETH mode (useNativeCurrencyForWeth=true): the WETH leg is native
      // ETH (address(0)), which the quote override can't fund, so only the
      // ERC-20 legs are listed. settleBeforeSwap still fixes exact-input
      // execution ordering (SETTLE then SWAP) for the ERC-20 input legs.
      settleBeforeSwap: true,
      poolManagerBalanceSlots: FEW_V2_SHELL_ERC20_BALANCE_SLOTS_ON_MAINNET,
    },
    // Osaka need 514,396 (fresh 532,042). Amsterdam need 684,678 (fresh
    // 684,678). Block 26,579,189. Zero-crossing quoter gas above a hookless
    // hop is at most 441,004, so no measured swap got a crossing term.
    [FEW_V2_SHELL_HOOK_ON_MAINNET_2]: {
      ...FEW_V2_SHELL_GAS_ON_MAINNET,
      sqrtPriceFromQuoter: true,
      // WETH mode (useNativeCurrencyForWeth=false): all four origin currencies
      // are ERC-20s, so every leg can be funded for quoting.
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        ...FEW_V2_SHELL_ERC20_BALANCE_SLOTS_ON_MAINNET,
        '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 3n, // WETH
      },
    },
    // Pool is 1:1 with equal decimals, so slot0's 2^96 placeholder is already
    // correct — no sqrtPriceFromQuoter needed.
    // Osaka need 327,903 (fresh 356,680) at 20 ETH, where the hook's own gas
    // rises from about 85,000 to 380,000. Amsterdam need 359,443 (fresh
    // 504,122) at 20 ETH and 369,105 at 276 flETH in, the largest quotable
    // flETH input. Between 20 ETH and the largest quotable sizes (58,647 ETH
    // in, 276 flETH in), the need stays within 359,443 to 369,105.
    [FLETH_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 400_000n,
      amsterdamGasOverheadPerHop: 450_000n,
    },
    // Osaka need 592,967 (fresh 603,408). Amsterdam need 796,435 (fresh
    // 796,435). Block 26,579,189.
    [LOOPER_ORIGIN_ARM_HOOK_ON_MAINNET]: {
      gasOverheadPerHop: 720_000n,
      amsterdamGasOverheadPerHop: 960_000n,
      settleBeforeSwap: true,
      // One-way LST->WETH: only the wstETH input is ever taken from the PM.
      poolManagerBalanceSlots: {
        '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 0n,
      },
    },
    // crvUSD is a Vyper token (balances keyed keccak(slot, owner)), which
    // balanceStorageKey cannot express, so crvUSD sells quote against the
    // PoolManager's real crvUSD balance and revert above it.
    // Osaka need 344,157 (fresh 363,820). Amsterdam need 593,897 (fresh
    // 594,363). Block 26,579,189.
    [CURVE_STABLE_NG_AGGREGATOR_ON_MAINNET]: {
      gasOverheadPerHop: 500_000n,
      amsterdamGasOverheadPerHop: 720_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x085780639cc2cacd35e474e71f4d000e2405d8f6': 151n,
        '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 9n,
        '0xdac17f958d2ee523a2206206994597c13d831ec7': 2n,
        '0x6c3ea9036406852006290770bedfcaba0e23a0e8': 1n,
        '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 3n,
        '0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee': 101n,
        '0x18084fba666a33d37592fa2633fd49a74dd93a88': 1n,
        '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 9n,
        '0x99cd4ec3f88a45940936f469e4bb72a2a701eeb9': 2n,
        '0xdc035d45d973e3ec169d2276ddab16f1e407384f': 2n,
        '0x7c135549504245b5eae64fc0e99fa5ebabb8e35d': 351n,
      },
    },
  },
  [ChainId.BASE]: {
    [FLUID_DEX_T1_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452': 1n,
        '0x04c0599ae5a44757c0af6f9ec3b93da8976c150a':
          0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n,
      },
    },
    // Same Aero V3 CLPools as the third-party AeroSlipstreamAggregator entries
    // this replaced (simulated 455k-682k gas on the tokenized-equity pools).
    [AERO_V3_SLIPSTREAM_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 700_000n,
      sqrtPriceFromQuoter: true,
    },
    [SLIPSTREAM_AGG_HOOK_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
    [AERODROME_CLASSIC_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
    [AERODROME_CLASSIC_AGGREGATOR_V2_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x4200000000000000000000000000000000000006': 3n,
        '0xacfe6019ed1a7dc6f7b508c02d1b04ec88cc21bf': 3n,
        '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 9n,
        '0x940181a94a35a4569e4529a3cdfb74e38fd98631': 0n,
        '0x9b5e262cf9bb04869ab40b19af91d2dc85761722': 0n,
        '0xe014d2a4da6e450f21b5050120d291e63c8940fd': 0n,
        '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': 0n,
        '0x8c0d3adcf8ce094e1ae437557ec90a6374dc9bdd': 0n,
        '0xf4d97f2da56e8c3098f3a8d538db630a2606a024': 0n,
        '0xc0634090f2fe6c6d75e61be2b949464abb498973': 0n,
      },
    },
    [FOUNTAIN_URM_HOOK_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
    [WOOFI_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
    [WOO_PPV2_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x4200000000000000000000000000000000000006': 3n,
        '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 9n,
        '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 9n,
      },
    },
    [PROPAMM_AGGREGATOR_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
    // Groma NAV mint/redeem: a real buy burned ~701k gas (maxGas() reports
    // 100000, but that's the read-only quote budget, not execution). Fills at
    // NAV so slot0 drifts → sqrtPriceFromQuoter.
    [GRO_PERMISSIONED_HOOK_ON_BASE]: {
      gasOverheadPerHop: 700_000n,
      sqrtPriceFromQuoter: true,
    },
    [ETH_FLETH_AUTO_WRAP_HOOKS_ADDRESS_ON_BASE]: {gasOverheadPerHop: 500_000n},
    // 6- vs 18-decimal pairs, so slot0's placeholder needs the quoter price.
    [SPARK_PSM3_HOOK_ON_BASE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 9n,
        '0x820c137fa70c8691f0e44dc420a5e53c168921dc': 2n,
        '0x5875eee11cf8398102fdad704c9e96607675467a': 2n,
      },
    },
  },
  // xStock ERC-4626 vault wrap hooks (one per vault): a vault deposit/redeem
  // runs inside beforeSwap, so settlement is outside the PoolManager against a
  // yield-bearing vault rate — real per-hop gas the heuristic path can't see,
  // and a drifting slot0 that needs a quoter probe (see
  // XSTOCK_VAULT_WRAP_ZLCA_CONFIG). xStock tokens are compliance-sensitive,
  // which the doc above says not to put behind a TVL bypass — but each hook's
  // beforeInitialize only accepts its own {vault, vault.asset()} pair at fee 0,
  // so the hook itself bounds the pool set (the "pool admission bounds its
  // pools" exception the doc allows).
  [ChainId.MONAD]: XSTOCK_WRAP_HOOKS_ZLCA_ON_MONAD,
  [ChainId.UNICHAIN]: {
    [FLETH_HOOK_ON_UNICHAIN]: {gasOverheadPerHop: 500_000n},
  },
  [ChainId.ARBITRUM_ONE]: {
    [FLETH_HOOK_ON_ARBITRUM]: {gasOverheadPerHop: 500_000n},
    [GUIDESTAR_STABLE_STABLE_HOOK_ON_ARBITRUM]: {gasOverheadPerHop: 50_000n},
    [WOO_PPV2_AGGREGATOR_ON_ARBITRUM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x912ce59144191c1204e64559fe8253a0e49e6548': 51n,
        '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 9n,
      },
    },
    [WOO_PPV2_AGGREGATOR_V2_ON_ARBITRUM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 9n,
        '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 51n,
        '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': 51n,
        '0x912ce59144191c1204e64559fe8253a0e49e6548': 51n,
        '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 51n,
      },
    },
    [WOOFI_AGGREGATOR_ON_ARBITRUM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 9n,
        '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 51n,
        '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 51n,
        '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': 51n,
        '0x912ce59144191c1204e64559fe8253a0e49e6548': 51n,
      },
    },
  },
  [ChainId.OPTIMISM]: {
    [WOO_PPV2_AGGREGATOR_ON_OPTIMISM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x4200000000000000000000000000000000000006': 3n,
        '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58': 0n,
        '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 9n,
        '0x68f180fcce6836688e9084f035309e29bf0a2095': 0n,
        '0x4200000000000000000000000000000000000042': 0n,
      },
    },
    [WOO_PPV2_AGGREGATOR_V2_ON_OPTIMISM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x4200000000000000000000000000000000000006': 3n,
        '0x68f180fcce6836688e9084f035309e29bf0a2095': 0n,
        '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58': 0n,
        '0x7f5c764cbc14f9669b88837ca1490cca17c31607': 0n,
        '0x4200000000000000000000000000000000000042': 0n,
        '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 9n,
      },
    },
    [AERO_SLIPSTREAM_AGGREGATOR_ON_OPTIMISM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
  },
  [ChainId.AVALANCHE]: {
    [LOOPER_LFJ_HOOK_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7': 51n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
      },
    },
    [PHARAOH_V3_AGGREGATOR_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 0n,
        '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': 3n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
        '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': 0n,
      },
    },
    [PHARAOH_LB_AGGREGATOR_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 0n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
      },
    },
    [WOO_PPV2_AGGREGATOR_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': 0n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
        '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 0n,
        '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': 3n,
      },
    },
    [WOOFI_AGGREGATOR_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7': 51n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
        '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': 0n,
        '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 0n,
        '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': 3n,
      },
    },
    [DODO_V2_AGGREGATOR_BTCB_USDC_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 0n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
      },
    },
    [DODO_V2_AGGREGATOR_WETHE_USDC_ON_AVALANCHE]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': 0n,
        '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 9n,
      },
    },
  },
  [ChainId.BNB]: {
    [WOOFI_AGGREGATOR_ON_BNB]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x55d398326f99059ff775485246999027b3197955': 1n,
        '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 1n,
        '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 3n,
        '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 1n,
        '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 1n,
      },
    },
    [USDD_PSM_HOOK_ON_BNB]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      // Same beforeSwap take as the mainnet hook; the BNB PoolManager held
      // only 193 USDD (block 139,532,779), which capped USDD->USDT there.
      settleBeforeSwapExactIn: true,
      poolManagerBalanceSlots: {
        '0x45e51bc23d592eb2dba86da3985299f7895d66ba': 2n, // USDD
        '0x55d398326f99059ff775485246999027b3197955': 1n, // USDT
      },
    },
    [PANCAKE_V3_AGGREGATOR_ON_BNB]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x55d398326f99059ff775485246999027b3197955': 1n,
        '0xaa036928c9c0df07d525b55ea8ee690bb5a628c1': 0n,
      },
    },
    [PANCAKE_V3_AGGREGATOR_BSTOCKS_ON_BNB]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x55d398326f99059ff775485246999027b3197955': 1n,
        '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 3n,
        '0x02fca66c1d1afb4e2a7884261eb00f63598a7436': BSTOCK_BALANCE_SLOT,
        '0x38dd26788cf2d901e3abf04efe3007d459d0fc53': BSTOCK_BALANCE_SLOT,
        '0x205812cdbed920aff76c6580abd681a46d11efc7': BSTOCK_BALANCE_SLOT,
        '0x5b1910eaad6450e50f816082aa078c41f10c292f': BSTOCK_BALANCE_SLOT,
        '0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1': BSTOCK_BALANCE_SLOT,
        '0xca750ef65f295bbecd685abf54e82caf297bdb61': BSTOCK_BALANCE_SLOT,
        '0x7138b48df7d98d7e3cc221bfe7192d0a178182d8': BSTOCK_BALANCE_SLOT,
        '0x431a3bee82e2ca41e49895cbece5bb0f76a89b7a': BSTOCK_BALANCE_SLOT,
        '0x80f3d493ebce97e343c53d29a137942416b4ffc0': BSTOCK_BALANCE_SLOT,
      },
    },
    [PANCAKE_V3_AGGREGATOR_W3_ON_BNB]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x55d398326f99059ff775485246999027b3197955': 1n,
        '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 3n,
        '0x10d4183389e99233db3cc981c43443ebd28ebd5e': 1n,
        '0x02fca66c1d1afb4e2a7884261eb00f63598a7436': BSTOCK_BALANCE_SLOT,
        '0x5d3a12c42e5372b2cc3264ab3cdcf660a1555238': 0n,
        '0x0e4f6209ed984b21edea43ace6e09559ed051d48': 0n,
        '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 1n,
        '0x55ad16bd573b3365f43a9daeb0cc66a73821b4a5': 0n,
        '0x3b4de3c7855c03bb9f50ea252cd2c9fa1125ab07': 0n,
        '0x7c8217517ed4711fe2deccdfeffe8d906b9ae11f': 151n,
        '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 1n,
        '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 1n,
      },
    },
  },
  [ChainId.POLYGON]: {
    [WOO_PPV2_AGGREGATOR_ON_POLYGON]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': 0n,
        '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': 0n,
        '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 9n,
        '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 0n,
        '0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': 0n,
      },
    },
    [WOO_PPV2_AGGREGATOR_V2_ON_POLYGON]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 0n,
        '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': 0n,
        '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 9n,
        '0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': 0n,
        '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270': 3n,
        '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': 0n,
      },
    },
    [DODO_V2_AGGREGATOR_WBTC_USDC_ON_POLYGON]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': 0n,
        '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 9n,
      },
    },
    [DODO_V2_AGGREGATOR_USDCE_WETH_ON_POLYGON]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 0n,
        '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': 0n,
      },
    },
  },
  [ChainId.XLAYER]: {
    [GUIDESTAR_STABLE_STABLE_HOOK_ON_XLAYER]: {gasOverheadPerHop: 50_000n},
  },
  [ChainId.ROBINHOOD]: {
    [FLETH_HOOK_ON_ROBINHOOD]: {gasOverheadPerHop: 500_000n},
    [BIN_HOOK_V2_ON_ROBINHOOD]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    },
  },
  [ChainId.INK]: {
    [FLETH_HOOK_ON_INK]: {gasOverheadPerHop: 500_000n},
  },
  [UniRouteChainId.ELYSIUM]: {
    [AERO_SLIPSTREAM_ELYSIUM_AGGREGATOR_ON_ELYSIUM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65': 51n,
        '0xba876237b0f021a6c6d852d6c26e107997cc5e81': 51n,
        '0xe45a355d9e9cad2ad85f2d03e3ee3102a036acf0': 51n,
        '0x248888d396a546a69a188f3deb476964e581e9d0': 51n,
      },
    },
    [RAMSES_V3_ELYSIUM_AGGREGATOR_ON_ELYSIUM]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65': 51n,
        '0xba876237b0f021a6c6d852d6c26e107997cc5e81': 51n,
        '0xe45a355d9e9cad2ad85f2d03e3ee3102a036acf0': 51n,
      },
    },
  },
  [ChainId.ARC]: {
    // Pool initialized at the exact 1e12 raw ratio (2^96 / 1e6), so slot0 is
    // already right — no sqrtPriceFromQuoter (see the constant's doc).
    [NATIVE_USDC_CONVERTER_HOOK_ON_ARC]: {gasOverheadPerHop: 250_000n},
    [AERO_SLIPSTREAM_AGGREGATOR_ON_ARC]: {
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
      settleBeforeSwap: true,
      poolManagerBalanceSlots: {
        '0x128cc466b61f542da60c70e3aa11c10e19b84edb':
          0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n,
        '0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1': 9n,
        '0x171a4217b86a807a64eb94757db6849fb4bdbaa0': 9n,
      },
    },
  },
  [ChainId.SEPOLIA]: {
    // The hook's `maxGas()` reports 100000. Its pool sits at a 1:1 raw
    // initialize price over an 18- vs 6-decimal pair while swaps fill at NAV.
    [GRO_PERMISSIONED_HOOK_ON_SEPOLIA]: {
      gasOverheadPerHop: 100_000n,
      sqrtPriceFromQuoter: true,
    },
  },
};

// The static registry wins over a factory-discovered (dynamic) hook's
// inherited flags, matching zlcaHookGasAdjustment's gas precedence.

/** Whether `hooks` on `chainId` is a ZLCA hook flagged `sqrtPriceFromQuoter`. */
export function isZlcaHookPricedFromQuoter(
  chainId: number,
  hooks: string
): boolean {
  const hookLower = hooks.toLowerCase();
  const config = ZLCA_HOOKS_PER_CHAIN[chainId]?.[hookLower];
  if (config) return config.sqrtPriceFromQuoter === true;
  return (
    getDynamicZlcaHookFlags(chainId, hookLower)?.sqrtPriceFromQuoter === true
  );
}

/** Whether `hooks` on `chainId` is a ZLCA hook flagged `settleBeforeSwap`. */
export function isZlcaHookSettleBeforeSwap(
  chainId: number,
  hooks: string
): boolean {
  const hookLower = hooks.toLowerCase();
  const config = ZLCA_HOOKS_PER_CHAIN[chainId]?.[hookLower];
  if (config) return config.settleBeforeSwap === true;
  return getDynamicZlcaHookFlags(chainId, hookLower)?.settleBeforeSwap === true;
}

/** Whether `hooks` on `chainId` is a static ZLCA hook flagged `settleBeforeSwapExactIn`. */
function isZlcaHookSettleBeforeSwapExactInOnly(
  chainId: number,
  hooks: string
): boolean {
  return (
    ZLCA_HOOKS_PER_CHAIN[chainId]?.[hooks.toLowerCase()]
      ?.settleBeforeSwapExactIn === true
  );
}

/**
 * Whether a trade through `hooks` on `chainId` settles the hook's input
 * before the swap: always for `settleBeforeSwap`, and on exact-input trades
 * for `settleBeforeSwapExactIn`.
 */
export function isZlcaHookSettleBeforeSwapForTrade(
  chainId: number,
  hooks: string,
  exactIn: boolean
): boolean {
  return (
    isZlcaHookSettleBeforeSwap(chainId, hooks) ||
    (exactIn && isZlcaHookSettleBeforeSwapExactInOnly(chainId, hooks))
  );
}

/**
 * Hooks outside `ZLCA_HOOKS_PER_CHAIN` that take the swap input out of the
 * PoolManager inside `beforeSwap`, lowercased, by chain. A trade through one
 * is encoded as for a `settleBeforeSwapExactIn` hook: SETTLE then SWAP on
 * exact input, the ordinary SWAP then SETTLE on exact output. Listing a hook
 * here brings none of a ZLCA entry's other treatment: no TVL bypass, per-hop
 * gas overhead, quoter-priced slot0 or `poolManagerBalanceSlots` quote
 * funding.
 *
 * The Tempo aggregator hook fills from the Tempo DEX. Its single-hop routes
 * are quoted by the hook's own `quote()` (`AggHookQuoter`), which reads no
 * PoolManager balance, so its quotes need no funding.
 */
const NON_ZLCA_SETTLE_BEFORE_SWAP_EXACT_IN_HOOKS_PER_CHAIN: Readonly<
  Record<number, ReadonlySet<string>>
> = {
  [ChainId.TEMPO]: new Set([UNISWAP_AGG_HOOK_ON_TEMPO.toLowerCase()]),
};

/**
 * Whether a trade through `hooks` on `chainId` settles the hook's input
 * before the swap: a ZLCA hook as `isZlcaHookSettleBeforeSwapForTrade`
 * answers, or on an exact-input trade a
 * `NON_ZLCA_SETTLE_BEFORE_SWAP_EXACT_IN_HOOKS_PER_CHAIN` hook.
 */
export function isSettleBeforeSwapForTrade(
  chainId: number,
  hooks: string,
  exactIn: boolean
): boolean {
  return (
    isZlcaHookSettleBeforeSwapForTrade(chainId, hooks, exactIn) ||
    (exactIn &&
      NON_ZLCA_SETTLE_BEFORE_SWAP_EXACT_IN_HOOKS_PER_CHAIN[chainId]?.has(
        hooks.toLowerCase()
      ) === true)
  );
}

/**
 * The lowercased hooks on `chainId` whose input a trade settles before the
 * swap, as `isSettleBeforeSwapForTrade` answers for each: the ZLCA hooks
 * flagged `settleBeforeSwap` (the static registry's, plus factory-discovered
 * hooks not listed statically), and on an exact-input trade those flagged
 * `settleBeforeSwapExactIn` and the
 * `NON_ZLCA_SETTLE_BEFORE_SWAP_EXACT_IN_HOOKS_PER_CHAIN` hooks.
 */
export function getSettleBeforeSwapHooks(
  chainId: number,
  exactIn: boolean
): string[] {
  const staticConfigs = ZLCA_HOOKS_PER_CHAIN[chainId] ?? {};
  const candidateHooks = [
    ...Object.keys(staticConfigs),
    ...getDynamicSettleBeforeSwapHooks(chainId).filter(
      hook => !(hook in staticConfigs)
    ),
    ...(NON_ZLCA_SETTLE_BEFORE_SWAP_EXACT_IN_HOOKS_PER_CHAIN[chainId] ?? []),
  ];
  return candidateHooks.filter(hook =>
    isSettleBeforeSwapForTrade(chainId, hook, exactIn)
  );
}

/**
 * The `balanceOf` mapping slots, keyed by lowercased currency, that quotes
 * through the ZLCA hook `hooks` on `chainId` fund for the PoolManager. The
 * static registry wins; a factory-discovered hook falls back to the slots it
 * inherited from its admitted vault (so a wrap-direction quote through it can
 * fund the PoolManager rather than reverting). With `exactIn` false, a
 * `settleBeforeSwapExactIn` hook gets none: its exact-out swaps run from the
 * PoolManager's real balance, so its quotes must too.
 */
export function getZlcaPoolManagerBalanceSlots(
  chainId: number,
  hooks: string,
  exactIn: boolean
): Readonly<Record<string, bigint>> | undefined {
  if (!exactIn && isZlcaHookSettleBeforeSwapExactInOnly(chainId, hooks)) {
    return undefined;
  }
  const hookLower = hooks.toLowerCase();
  const staticSlots =
    ZLCA_HOOKS_PER_CHAIN[chainId]?.[hookLower]?.poolManagerBalanceSlots;
  if (staticSlots) return staticSlots;
  return getDynamicZlcaHookFlags(chainId, hookLower)?.poolManagerBalanceSlots;
}

const MEV_X_HOMELANDER_ADDRESS = '0xdfe0f6d6cdda8f8ea47d6c5bddbdea51425290c0';
export const MEV_X_HOMELANDER_ON_BASE = MEV_X_HOMELANDER_ADDRESS;

export const FWATOKENHOOK_ON_MAINNET =
  '0x3a84bc99fd208bdc0fee2eb72a9d6c9a7271a444';
export const FWATOKENHOOK_ON_MAINNET_2 =
  '0x2c67eba8a50af0db5fba55f725247a75cbda6444';

export const BONKER_DYNAMIC_FEE_HOOK_ON_BASE =
  '0x963e91a45148b39737b9df10c5b897b55ca9e8cc';
export const BONKER_STATIC_FEE_HOOK_ON_BASE =
  '0xc9156c1868e122ef5b3e6ed946e1e88ff7da68cc';

export const URULAUNCH_HOOK_ON_BASE =
  '0x367bf580a1a6cc784f30a77713e02eca76210044';
export const STOCKIFY_FEE_HOOK_ON_BASE =
  '0x47ec48c74f3069e9ae69406197821996d80200cc';
export const ZNS_HOOK_STATIC_FEE_ON_BASE =
  '0xacf358b129423f0107b0bf892b3eff6c770128cc';
export const STOBOX_FEE_HOOK_ON_BASE =
  '0x0507140088aa5b266d6b44eef02ad55cf1fb40c0';
export const LAUNCH_HOOK_ON_BASE = '0x3b2b979df21036cee51b8debb13100e2cb8deacc';
export const LAUNCH_HOOK_2_ON_BASE =
  '0x985c14baa2a18316ffda0aefb3a632fadfca2acc';
export const V4RCADE_FEE_HOOK_ON_BASE =
  '0xe5d1a9ceb14b505b230115213f1ed277b48a7acc';
export const REVERT_STABLE_SWAP_HOOK_ON_BASE =
  '0x37ca10c307fa8caa772f3583b3fd1e923dee2aa8';
export const STONK_HOOK_ON_BASE = '0x702b1fe403ec993a102adde47f2ab52eb2eadacc';
export const ZORA_V4_COIN_HOOK_ON_BASE =
  '0x0469a4bd3724dc86c9542f4694c976da13c450c0';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BASE =
  '0x0ae73dfa41f1acacf32ad050924384b295e968cc';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_2 =
  '0x1aea38f06dece45c252ef1ac5af989d51dc8e8cc';
export const CORNERS_HOOK_STATIC_FEE_ON_BASE =
  '0xa52ee9411402a4c44cc87948343c6ce50258a8cc';
export const BERYL_PAD_HOOK_STATIC_FEE_V2_ON_BASE =
  '0x130b18baa7f6f0d7b3730acc605aabe56df028cc';
export const DOPPLER_HOOK_INITIALIZER_ON_BASE =
  '0xaa096f558f3d4c9226de77e7cc05f18e180b2544';
export const VVVEITY_FEE_HOOK_V2_ON_BASE =
  '0x4951d0e1cfb915f64ab19aed153bd6305a244088';

export const DOPPLER_HOOKS_ADDRESS_ON_ROBINHOOD =
  '0x4e3468951d49f2eea976ed0d6e75ffcb44a9a544';
export const INDEX_FEE_HOOK_ON_ROBINHOOD =
  '0x2cd91bd228ff4c537031d6b8204782090c84c0cc';
export const PENSION_TAX_HOOK_ON_ROBINHOOD =
  '0x2539029365c03b131cca25cb10ff4519a1dcc0cc';
export const RIVERS_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x12783b423b9cf1a136bd7e0f8baca5944f5baacc';
export const SHARES_HOOK_ON_ROBINHOOD =
  '0x25a1bb2313e4b24307e8259b177431a61bfe04cc';
export const PLEB_INDEX_FEE_HOOK_ON_ROBINHOOD =
  '0xa507e8c472918338c6c15eb894c9703581b060cc';
export const LIVO_SWAP_HOOK_ON_ROBINHOOD =
  '0xbffe76cc9e506285032b2e5d1b74b579e39ac0cc';
export const LIVO_SWAP_HOOK_ON_ROBINHOOD_2 =
  '0xb00f65499050a4752f7027e578faf690efff40cc';
export const LIVO_SWAP_HOOK_ON_ROBINHOOD_3 =
  '0xdb1902bc975992828616b0224d9c5ff907e9c0cc';
export const PUMP_V4_HOOK_ON_ROBINHOOD =
  '0x14bcc18fdb0e7a427122b9c2f1a40ff7d63eaacc';
export const MEME_ETF_PORTFOLIO_FEE_HOOK_ON_ROBINHOOD =
  '0x29a2a39143f5aafba61bb8c649bc7c7d50b1e0cc';
export const ROB_FEE_HOOK_ON_ROBINHOOD =
  '0x5f794cf7faba3c8526079292726f29e5a88f40cc';
export const LITTLE_JOHN_BONDING_HOOK_ON_ROBINHOOD =
  '0xa8a5c4932ba4cc71347dcab30329c2816ba028cc';
export const LITTLE_JOHN_HOOK_ON_ROBINHOOD =
  '0x23739445e76d83a40f87fe2fd6a53e73badf60cc';
export const RIVERS_LAUNCH_HOOK_V2_ON_ROBINHOOD =
  '0xcd87186fc4f809241f3e7ff3ca557bb7cc962acc';
export const RIVERS_LAUNCH_HOOK_V3_ON_ROBINHOOD =
  '0x59e2cea84bf858b66d46b22742bef4304ee0aacc';
export const RIVERS_LAUNCH_HOOK_V4_ON_ROBINHOOD =
  '0x7a8e7ef7cdeeddef23735689639becba9cfeaacc';
// multiple deployments of the same contract
export const STRATEGY_HOOK_ON_ROBINHOOD =
  '0x4a00b5f169eadee5524e819bf418dfd797336544';
export const STRATEGY_HOOK_ON_ROBINHOOD_2 =
  '0xc8fe3570f110d092e86393c095c6998a8d5a6544';
export const BACKED_FEE_HOOK_ON_ROBINHOOD =
  '0xced7aa50727f3cd251985b09a2080db056a8c0cc';
export const KLIK_HOOK_ON_ROBINHOOD =
  '0x745d717620052a97a22deee2e5eba59583f3e0cc';
export const WICK_HOOK_ON_ROBINHOOD =
  '0x3d1bfb1e3634c9d278359143ee7bb0e12cf690c4';
export const LENDS_PROTOCOL_HOOK_ON_ROBINHOOD =
  '0x78f535390f5c3ac2ac67d11abb9f6e48043340cc';
export const EQUITY_LAUNCH_HOOK_ON_ROBINHOOD =
  '0xd8e101ca5a6dc06382536b26c7ca7bc1a8a6a8cc';
export const HOODX_LAUNCH_FEE_HOOK_ON_ROBINHOOD =
  '0x032ff68841f3c93e3bc1de27919a00ae5a7620cc';
export const HOODX_FEE_HOOK_ON_ROBINHOOD =
  '0xc29603a6662d0f383a57aba262407ab7f2f1a0cc';
export const ROBINS_WORLD_LAUNCHPAD_HOOK_ON_ROBINHOOD =
  '0x6244de7a51c9db9ee044fca9069b04b9c24020cc';
export const LAUNCH_HOOK_ON_ROBINHOOD =
  '0x2baa91b984d93626adaab071b0491d47a7b868cc';
export const HOODS_HOOK_ON_ROBINHOOD =
  '0xc0efa7dcf62df7b1145f137d307d9c137c4660cc';
export const SPCX_STRATEGY_HOOK_ON_ROBINHOOD =
  '0xf7c46f4ddb5d6b8c6a040e19cf2064e832d32444';
export const URU_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x8933d28e68d02faa02436aef42e6ba9674698044';
export const MIKO_FEE_HOOK_ON_ROBINHOOD =
  '0x0a790b185f5f3f4bf6ecae95bf3f275ea5ff60cc';
// multiple deployments of the same contract
export const PONS_V2_MEME_HOOK_ON_ROBINHOOD =
  '0x8e99d2009d60a917e9b1c00c04c077b8c0c3a044';
export const PONS_V2_MEME_HOOK_ON_ROBINHOOD_2 =
  '0x107251ffcc1fc808643dc8da345e901f59ec2044';
export const SLVR_HOOK_ON_ROBINHOOD =
  '0x64c6103255ccc638febe3619aeb52d2b59d6a0cc';
export const ARENA_FEE_HOOK_ON_ROBINHOOD =
  '0x99d4c5cf21d8f00b627afe2bf1ee2840f886e044';
export const LEV7_FEE_HOOK_ON_ROBINHOOD =
  '0xf08000d2ea844255dd9352769f31efe08d0c00cc';
export const M1_ADAPTIVE_HOOK_ON_ROBINHOOD =
  '0xe908dd34310da285be504f2ec62189d51d37c0cc';
export const ETH_CREATOR_FEE_HOOK_V3_ON_ROBINHOOD =
  '0xf804df937d9f84660e4626aadad9358db702e0cc';
export const MOON_FLAME_BURN_TAX_HOOK_ON_ROBINHOOD =
  '0x92657be80f14e339c6ca6ba3d023ecae0a2bc0cc';
export const GAZZ_FEE_HOOK_ON_ROBINHOOD =
  '0xed4b32249a657228207c0a429dd8668690afe0cc';
export const GAZZ_LAUNCH_FEE_HOOK_ON_ROBINHOOD =
  '0xfe70e6370bd5ffed8dd3df16d81e886ab76520cc';
export const KARAT_CURVE_HOOK_ON_ROBINHOOD =
  '0xf9176589b6fe2d5f68dbef7bcc79475be21a20cc';
export const MEMESTONK_FEE_HOOK_ON_ROBINHOOD =
  '0x075e528fbf5df06caec4642d9baf6bc99516a0cc';
export const MEME_RACE_HOOK_ON_ROBINHOOD =
  '0xd623b79a6d49ed38c6b0183caca7612d41eb90cc';
export const BHE_REWARD_HOOK_ON_ROBINHOOD =
  '0xe00a5ca7b828e2ef9238725422f2dc6192df20cc';
export const QUOTE_ASSET_CREATOR_FEE_HOOK_V1_ON_ROBINHOOD =
  '0x3d1f36aac352d8d2ac41831e7a2e48c37e4820cc';
export const ARCHERY_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xd790922706d434f7925b4998a4fe72feb68ae0cc';
export const PONS_V2_MEME_HOOK_ON_ROBINHOOD_3 =
  '0xe5e702641ea86f4ae6cc3cdaed2b886f976be044';
export const PONS_V2_MEME_HOOK_ON_ROBINHOOD_4 =
  '0x332f85e7e323214b2d55286414b059ebb1f2a044';
export const PR_ADAPTIVE_HOOK_V2_ON_ROBINHOOD =
  '0xc3c15bde8bfb101bbdb36932b2222791f5f1c0cc';
export const DIRECTIONAL_FEE_HOOK_ON_ROBINHOOD =
  '0x62f788a21a26ee3fe5d70ef6ef9942d8b2cb8044';
export const MULTI_HOOK_HOST_V10_ON_ROBINHOOD =
  '0x48c22af8ad989fc9d5e82d6055dc0f263076e0c4';
export const MULTI_HOOK_HOST_V11_ON_ROBINHOOD =
  '0x83d6fa59bef503112887b16277cf559fdc93e0c4';
export const STOCK_RIP_TOKEN_HOOK_ON_ROBINHOOD =
  '0xf295127365a2c3055fdfba01b0596da56dcfa444';
export const MIGRATOR_MEME_HOOK_ON_ROBINHOOD =
  '0x8fecfbffd5f5e430d3a375c0af0fdb5a458f6044';
export const STONKFI_DAMPER_HOOK_ON_ROBINHOOD =
  '0x8dbdf613fc5bf103d1718620e15e45a6982d3ac8';
export const STONK_BIRDS_FEE_HOOK_ON_ROBINHOOD =
  '0x1cdbdc57b803a5270f76b52468b3d368d124e0cc';
export const STONK_BIRDS_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xeb05ff77166f09fe78edcf4e137e001ea1e660cc';
export const CASH_CAT_HOOK_V2_ON_ROBINHOOD =
  '0x75a54357d9c78a2db19004a5fdc76c50f9242aec';
export const CREATOR_FEE_ANTI_SNIPE_HOOK_ON_ROBINHOOD =
  '0xa527da47273720a1178b7a44ac8907628242e0c4';
export const MONKEY_HOOK_ON_ROBINHOOD =
  '0xb1a660b86c85561263de93cb9aa534c46a5d0044';
export const MR_SUCC_HOOK_ON_ROBINHOOD =
  '0x88b2d9f3abddec35cca02f7a52c0b0294b7704cc';
export const DEEP_STATE_AGGREGATOR_HOOK_ON_ROBINHOOD =
  '0xd11758ec960e365df35e3790b172b25c708a6888';
export const MORPHOGEN_HOOK_ON_ROBINHOOD =
  '0xd27596add474e5f645cc1d2141e8ff2a3fd33aec';
export const HOOKR_HOOK_ON_ROBINHOOD =
  '0xe7c3461a4c762ff9db4f91bee3cf8deaafc2e8cc';
export const LAUNCH_TAX_HOOK_ON_ROBINHOOD =
  '0xa726975b51e716708417374c39180c1f12e960cc';
export const HOOD10_HOOK_ON_ROBINHOOD =
  '0xe6234a98ff84220ccda12985548ddab36327aacc';
export const EQUIFOLD_DYNAMIC_FEE_HOOK_ON_ROBINHOOD =
  '0xfb2a13e978d88eebc75227c0857b8b65772940c0';
export const FRONTIER_HOOK_ON_ROBINHOOD =
  '0xee588bcf2bd3e658f5160489f4199d1851bbf0cc';
export const FRONTIER_HOOK_OLD_ON_ROBINHOOD =
  '0xb31780aad49d3cc7dd6e03e9e462606f0a5a30cc';
export const MARKET_SESSION_FEE_HOOK_ON_ROBINHOOD =
  '0x14637f24f9c778aef1637ba836ff8580395fe0c4';
export const PUMP_V4_STOCK_HOOK_ON_ROBINHOOD =
  '0x5a9e9859d2bff9e103dc061185731dfa802a6acc';
export const ZIA_FEE_HOOK_ON_ROBINHOOD =
  '0x64e9ae1066c47ac4a3cc0a5bd7b135908590e088';
export const SUDOCAT_HOOK_ON_ROBINHOOD =
  '0xa35ebc56f0a1cb4762eabd788dad8606667da0cc';
export const INDEX_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xf5d9aad1bd2210fe87307b1e977005e5f267c0cc';
export const FAMILY_LAUNCH_HOOK_ON_ROBINHOOD =
  '0xd450f631efa0596c67e3eb1e2b38513b203e30c8';
export const ENVY_NVDA_INDEX_FEE_HOOK_ON_ROBINHOOD =
  '0xd877ce2928915326973f07958be60d6fbf68d0cc';
export const EQUITY_NVDA_INDEX_FEE_HOOK_ON_ROBINHOOD =
  '0xf8512b4c39a012fb59ec126b4b801a17a04c90cc';
export const DYNAMIC_FEE_REBALANCE_HOOK_ON_ROBINHOOD =
  '0xc538c832bf24e2bc53eb19decefa0bcfd59dd0c4';
export const BYTEMINE_DATA_FEE_HOOK_ON_ROBINHOOD =
  '0x412233c138299cb76d937a96f7fed133563144cc';
export const FLOCKFALL_DYNAMIC_FEE_HOOK_ON_ROBINHOOD =
  '0xdd1a91b3093c12bbe38ab80537f1b53a7d07a880';
export const OK_MEME_TAX_HOOK_ON_XLAYER =
  '0xd5ebd05d63fdeb7ef3f91ddc387121623b51a8cc';
export const FAZE_LAUNCHPAD_HOOK_V2_ON_ARC =
  '0x47e7936ae9891e61c5123db720593c05de7120cc';
export const RAMP_HOOK_ON_BNB = '0xd5c0249cc9f32f4696a6357d66b5317870d5c880';
export const RAMP_HOOK_ON_ROBINHOOD =
  '0xfc1088203547710cdd8a45ba9ec80369cc254880';
export const SAZARE_FAIR_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x19805f92aa9c285a0da78959d03d9242fe0cefec';
export const ORE_HOOK_ON_ROBINHOOD =
  '0xd3be000d2d970a00c9cfe7e1a437f5003038a0cc';
export const FLASH_HOOK_V3_ON_BASE =
  '0x3994497d9c9fa5d9c47e67d1e8dc38c7ef2fe0cc';
export const FEE_HOOK_ON_BASE = '0xc90eddf51569270e06270ea98f7efff828dde0cc';
export const DYNAMIC_STABLE_FEE_HOOK_ON_BASE =
  '0xcd6822f6373bd730b71c69ee3af96214e86280c4';
export const MARBLE_POOL_HOOK_ON_ROBINHOOD =
  '0x2de4cf05a9d769a3d4bd1e48e876e6e5286c80cc';
export const ETHICS_V4_FEE_MODE_V2_HOOK_ON_ROBINHOOD =
  '0xa0cfc3eb8339001971f4473365cb1614971a40cc';
export const COAT_FEE_HOOK_ON_ROBINHOOD =
  '0x51149a925e9193ea13ae406da6cc154eccd0a044';
export const PRINTER_HOOK_ON_ROBINHOOD =
  '0x83608601b5db694a63f38686ec064312b60420cc';
export const DTF_FEE_HOOK_ON_ROBINHOOD =
  '0x380a2836760631d8b69ac1cbafce60bb919b40cc';
export const WETH_RICK_FEE_HOOK_ON_ROBINHOOD =
  '0xd34e9fd6b28281c67ddd41d0028214e1b34cb000';
export const FABLES_ETH_USDG_HOOK_ON_ROBINHOOD =
  '0x06a889870c8f83640d6816319f72e2aa579b6080';
export const FABLES_NVDA_USDG_HOOK_ON_ROBINHOOD =
  '0x66622f77b797d506e5376f7798b67ab288966080';
export const FABLES_SPY_USDG_HOOK_ON_ROBINHOOD =
  '0xa0e8fbff13e24af2b5e61a72800e08a161bde080';
export const FABLES_AAPL_USDG_HOOK_ON_ROBINHOOD =
  '0x70a9a88402989226847ec122043ce5e7ff462080';
export const FABLES_TSLA_USDG_HOOK_ON_ROBINHOOD =
  '0x67d86050d22d574df046f3d90f722045f714e080';
export const FABLES_META_USDG_HOOK_ON_ROBINHOOD =
  '0x8af95932ec4484fb10c641a4cbcf19a798cb2080';
export const FABLES_GOLD_USDG_HOOK_ON_ROBINHOOD =
  '0xb608a78761f179f7c56f15e7d13921b92f00a080';
export const FABLES_NVDA_SPY_HOOK_ON_ROBINHOOD =
  '0x79576fbad6e83915630bbb5d5658483f05532080';
export const FABLES_GLD_SPY_HOOK_ON_ROBINHOOD =
  '0xa4570c37590e45f0b06898123d4de16307a32080';
export const LEV7_FEE_HOOK_V2_ON_ROBINHOOD =
  '0x423026f3b47b8ee39a96ce1f27a8939ad21340cc';
export const LEV7_FEE_HOOK_V3_ON_ROBINHOOD =
  '0x0830a76ca883f5e56ff1083c372e8b5375b000cc';
export const DOUBLE_BACKED_FEE_HOOK_ON_ROBINHOOD =
  '0xa75fea154fd6c2dc233e9ccd1499afb61f6b40cc';
export const REFLECTION_HOOK_ON_ROBINHOOD =
  '0x96b65787e57b80116955e3e28a5d8fd86b1bc0cc';
export const REFLECTION_HOOK_STOCK_PAIRED_ON_ROBINHOOD =
  '0x2dafe4a6348cd003bc3de8267984c4807a5f40cc';
export const HOOKED_V1_ON_ROBINHOOD =
  '0x46c4455f65da6d0e8bb0274e257f99733dde2544';
export const MULTI_HOOK_HOST_V12_ON_ROBINHOOD =
  '0xc282245a22b602c90d04283b22e414f75afc20c4';
export const CREATOR_FEE_HOOK_V1_ON_ROBINHOOD =
  '0x01617950099780f43dbd331cecc27b8af521e0cc';
export const PRIMER_ADAPTIVE_BURN_HOOK_ON_ROBINHOOD =
  '0xafc105fb435cb085dc13699882977b02889800cc';
export const SEAL_DAO_FEE_HOOK_ON_ROBINHOOD =
  '0xeb1e05df4b1e0e7eed94cd06628900868ea3a0cc';
export const FWATOKENHOOK_ON_ROBINHOOD =
  '0xd64961c357327510b8416c8b25aed37b67856444';
export const BUYBACK_BURN_HOOK_V1_ON_ROBINHOOD =
  '0x7aa716e1a2dad5309abeca3e8c75abfed287a0cc';
export const HOARD_FEE_HOOK_ON_ROBINHOOD =
  '0x2a100c4b29c2e2c76dbbc794334f54d794d8a0cc';
export const V4RCADE_FEE_HOOK_ON_ROBINHOOD =
  '0xeda3a8f4047cba1b1c9327c896b4b9f1cb393acc';
export const YIN_YANG_HOOK_ON_ROBINHOOD =
  '0x1218cc0dddf71b9f0a86297a515ef37eca80d0cc';
export const FOUNDRY_HOOK_V4_R2E2_ON_ROBINHOOD =
  '0xc078941e04c8b7161ac5539d8df027bb797a00c4';
export const FOUNDRY_HOOK_V4_VARIABLE_ON_ROBINHOOD =
  '0x70f9835c096ec6ca60b2b4a8674d141eecec40c0';
export const INSTANT_HOOK_ON_ROBINHOOD =
  '0xa3a48a91b52e8553a9422f7ed71497d76405b8cc';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_ROBINHOOD =
  '0xe6edb82cd1effb8b3a685b4ef4dee22e6698a8cc';
export const PMAV_HOOK_ON_ROBINHOOD =
  '0x54198ff2fce9b0df255051d49748fe53a8e428cc';
export const PMAV_HOOK_ON_ROBINHOOD_2 =
  '0x97472ae141ff13a4d317328bc4f3f95172fba8cc';
export const BALLISTIC_FEE_HOOK_V3_ON_MAINNET =
  '0xffbfa95c07ba855fee037350634aba4a404e20cc';
export const BALLISTIC_FEE_HOOK_V1_ON_MAINNET =
  '0x47b35474ede2b3ae9b82915e2f57647073a6a0cc';
export const SWING_HOOK_ON_MAINNET =
  '0xad3cc8eb9d34abeb3b0ca9b98cbfd3837b7d40c8';
export const FORGE_HOOK_ON_MAINNET =
  '0x411236bebc7adf67b3657096c66cb637537680cc';
export const ALPHA_HOOK_3PCT_ON_BNB =
  '0x10d46c0ea45c5257a1e29c8dced7ede70125e0c4';
export const ALPHA_HOOK_2PCT_ON_BNB =
  '0x9c854853e00bfe5867a86a37fb1030f259a5a0c4';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BNB =
  '0xc5d309026bcab6630888d51ce21154ad2f4828cc';

export const PRICE_IMPACT_DYNAMIC_FEE_HOOK_ON_MAINNET =
  '0x3a9f9e9fcb1377de2c2f88ea0d8166e92bbf60c0';
export const NFTX_V4_HOOK_ON_MAINNET =
  '0xd2094b5cdb1a12b6274e4a4d3a252cd94c51efcc';
export const NFTX_FLEX_HOOK_ON_MAINNET =
  '0xc26a5cb51b1818f62a4c6693a9a1fedb3340efc4';
export const NFTX_V4_HOOK_ON_ARBITRUM =
  '0xaa49adadd33c5e953b645567afb10cbbba63afc4';
export const NFTX_V4_HOOK_ON_INK = '0xaa49adadd33c5e953b645567afb10cbbba63afc4';
export const NFTX_HOOK_ON_INK = '0xc1595f4277c94fa15c397ecad787fc0072862fc4';
export const NFTX_V4_HOOK_ON_BASE =
  '0xaa49adadd33c5e953b645567afb10cbbba63afc4';
export const NFTX_V4_HOOK_ON_MAINNET_2 =
  '0xaa49adadd33c5e953b645567afb10cbbba63afc4';
export const FLAUNCH_POSITION_MANAGER_ON_MAINNET =
  '0xb741a710e456fc6d7f76c88f5c56b27d05e8a5dc';
export const FLAUNCH_ANY_POSITION_MANAGER_ON_MAINNET =
  '0x0215c3ef94ef3e86c32e847c662ad649000965dc';
// Flaunch PositionManager v1.6.0 — new version of the allowlisted launchpad;
// same CREATE2 address across chains.
export const FLAUNCH_POSITION_MANAGER_V1_6_ON_MAINNET =
  '0x54bedd41afdf57722518cf6dd826a70d81e9a5dc';
export const FLAUNCH_POSITION_MANAGER_V1_6_ON_BASE =
  '0x54bedd41afdf57722518cf6dd826a70d81e9a5dc';
export const FLAUNCH_POSITION_MANAGER_V1_6_ON_ARBITRUM =
  '0x54bedd41afdf57722518cf6dd826a70d81e9a5dc';
export const FLAUNCH_POSITION_MANAGER_V1_6_ON_ROBINHOOD =
  '0x54bedd41afdf57722518cf6dd826a70d81e9a5dc';
export const NFTX_V4_HOOK_ON_ROBINHOOD =
  '0xaa49adadd33c5e953b645567afb10cbbba63afc4';
export const LAUNCHPAD_V4_HOOK_ON_ROBINHOOD =
  '0xa19b52055ca74d5a8764745c932595b4c5d0f8cc';
export const PROGRAMMABLE_CLASSIC_FEE_HOOK_ON_MAINNET =
  '0x025a386eaa79f6067d29848fd05ccc71beab20cc';
export const PROGRAMMABLE_STOCK_PAIRED_FEE_HOOK_ON_MAINNET =
  '0x90c67c1e866f86526f0e338459cd435e1f23a0cc';

export const DYNAMIC_FEE_HOOK_V2_ON_BASE =
  '0x4db263809e6ea36d223161535173a01b5b3240c0';
export const ZORA_V4_COIN_HOOK_ON_BASE_2 =
  '0x721eeec896f413ca7b971e0ef3cad2cd16b350c0';
export const ZORA_V4_COIN_HOOK_ON_BASE_3 =
  '0x26541922c531ad24e26437f51fa77ff8c6ef90c0';
export const ZORA_V4_COIN_HOOK_ON_BASE_4 =
  '0x221fab939d3c966122da95cea963e1b8d3f410c0';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_3 =
  '0xa10a6f4b918e963ec8694d37aa22e438706fe8cc';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_4 =
  '0x8e7640e6bbcc483be39c9898a41dae86013368cc';
export const CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_5 =
  '0xf5ee090f78bb3aa9e8719c776449bfa1587828cc';
export const CORNERS_HOOK_STATIC_FEE_ON_BASE_2 =
  '0xd2f43d17307e31a706f83055ebc82a0738bda8cc';
export const CLANKER_HOOK_DYNAMIC_FEE_V2_ON_BASE =
  '0xc8b624ad72059c41b6e324c7840651e1dfa268cc';
export const TUPLE_ORACLE_HOOK_ON_BASE =
  '0x0a10576d56379b951317e07363301c1e8c7e9fcc';
export const TAX_HOOK_ON_BASE = '0x766d77aa976ad92fa785dc505228dca7a36f80cc';
export const FORGE_HOOK_ON_BASE = '0xd103012ad40bcd053fdda1ae80f62f39366ca080';
export const DOPPLER_HOOK_INITIALIZER_ON_MAINNET =
  '0xbdf938149ac6a781f94faa0ed45e6a0e984c6544';
// same CREATE2 address as DOPPLER_HOOKS_ADDRESS_ON_BASE_V3 (line 229)
export const CLANKER_HOOK_DYNAMIC_FEE_V2_ON_BNB =
  '0xd0c5728911a9f67efe47cf25411c2e052a2fe8cc';
export const ZNS_HOOK_STATIC_FEE_ON_ROBINHOOD =
  '0x0b1daad7084aca64e2c21cf1b16374b8a26968cc';
export const FRIAR_TIER_HOOK_ON_ROBINHOOD =
  '0x35b59db64335c22840d98be894b8f3e1e2efd080';
export const FRIAR_TIER_HOOK_ON_ROBINHOOD_2 =
  '0x8b1256ed9b20ac387151e956498ec9fd0e291080';
export const FRIAR_HOOK_ON_ROBINHOOD =
  '0xfeda24f0d3805170e7566ce617cfba01ce05d080';
export const FACTORY_HOOK_ON_ROBINHOOD =
  '0xac8a969865c553ba47bc523f7f65af1abc3470cc';
export const AGEN_ENGINE_HOOK_V2_ON_ROBINHOOD =
  '0xcf57aa494e8b99e6d9c5098e55f04b73eed278cc';
export const AGEN_ENGINE_HOOK_ON_ROBINHOOD =
  '0x41bc055e9abc03fad3a8f65da05b93f449f3f8cc';
export const PMAV_HOOK_ON_ROBINHOOD_3 =
  '0x2d0e12fec42cea31022c37e9d714db6d2d49a8cc';
export const PMAV_HOOK_QUOTED_ON_ROBINHOOD =
  '0x24f90d176cdb7f288d4390083dfaa41d6ff968cc';
export const FOUNDRY_HOOK_V4_R2E2_ON_ROBINHOOD_2 =
  '0x49da475657157f2cc276024d5920ad61ad30c0c4';
export const GLASS_BOX_HOOK_ON_ROBINHOOD =
  '0xdc75967c5a8c49a82059ebdb55aeb6575ad370c4';
export const BAGS_V4_HOOK_ON_ROBINHOOD =
  '0x2380abf72c17aabab76480244759ac7e2932eecc';

export const VLADS_HOOK_ON_ROBINHOOD =
  '0xadaf12314ba795702434cc542f4a43050a9a84cc';
export const SHROOM_HOOK_ON_ROBINHOOD =
  '0xe5493b503cc29b9cf87b77d852bd60e8efd940cc';
export const RH_MOS_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xb0c700d7d93e38a6e27af8335733b1b2c9bfa544';
export const FLOCK_STOCK_PAIR_HOOK_ON_ROBINHOOD =
  '0x33e924fb8663871bab61d6844e79cdea159c60c0';
export const OUROBOROS_HOOK_ON_ROBINHOOD =
  '0x7bc2af6fb9a989505e9629470869a19143532aec';
export const LAUNCHPAD_HOOK_ON_ROBINHOOD =
  '0xd88dcacf4e77b7ff2778aee824639d30cb1640cc';
export const SEMI_HOOK_ON_ROBINHOOD =
  '0x7b89c56da91425f35d07290ecfecf4e58dc13088';
export const FIRE_HOOK_ON_ROBINHOOD =
  '0xe3fa8fa0d0a3f59c9b08ea0fe36d654a506850cc';
export const GUH_HOOK_ON_ROBINHOOD =
  '0x37fafa41011b79265b2e754df2624742d74360cc';
export const PROGRAMMABLE_LAUNCH_FEE_HOOK_ON_ROBINHOOD =
  '0x720e649549f7bc2118acba9f4c9ae6fcc7586080';
export const LAUNCH_HOOD_HOOK_ON_ROBINHOOD =
  '0xdcf5a30aad9d194330a3934e7994b3d2b25f68cc';
export const RIGGLE_FEE_HOOK_ON_ROBINHOOD =
  '0xf28a5a5376de6d7b8eed6a14fda2ab18910620cc';
export const LAUNCH_HOOK_2_ON_ROBINHOOD =
  '0x778b0c4eea7d35d66513b587ba87fc9084b0eacc';
export const LAUNCH_HOOK_3_ON_ROBINHOOD =
  '0x0310cfebe1d7a69f2414f6595bbe9d17c5342acc';
export const STOCK_FEE_HOOK_ON_ROBINHOOD =
  '0x601df4eefef8e876758a2a1b251398f66a1200cc';
export const VECTIS_REWARD_HOOK_ON_ROBINHOOD =
  '0xf4312871bb45614926d000d95c82adfba07ae0cc';
export const RH_MOS_FEE_HOOK_V1_ON_ROBINHOOD =
  '0x4c7ea83a39b144ef91b2e80c9163b5ef80e320cc';
export const FABLES_RWA_HOOK_ON_ROBINHOOD =
  '0x5eb87f69be00df39981622fd60a8de4b7837e080';
export const FABLES_RAMP_HOOK_ON_ROBINHOOD =
  '0x08e52564bad99e05a694b4809f397edca417a080';
export const FABLES_RWA_ETH_HOOK_ON_ROBINHOOD =
  '0xca89f079af00f752bfd3c345358dc38d4d73e080';
export const FABLES_RAMP_ETH_HOOK_ON_ROBINHOOD =
  '0x594e8e6281edf2d363a0293a50004cf868e7a080';
export const PREMIUM_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x1af6269a7e53422406ff2410b8ed5590f610aacc';
export const COVERT_HOOK_ON_ROBINHOOD =
  '0x64d106b139e360df3ed3cbd74e7cf5ff0f9aa0c8';
export const CATCH_FAMILY_V1_CGOLD_ON_ROBINHOOD =
  '0x65a5ca88b08960daf4818435280f69c48ede80cc';
export const CATCH_FAMILY_V1_CSPY_ON_ROBINHOOD =
  '0xe47059cdcb36f96acf7a79791acec540b793c0cc';
export const CATCH_FAMILY_V1_CNVDA_ON_ROBINHOOD =
  '0x19a1e7a63e54f27feaea859422bb99326c35c0cc';
export const CATCH_FAMILY_V1_CEWY_ON_ROBINHOOD =
  '0xcf20ad024bc02536c5b75a10753de795528540cc';
export const CATCH_FAMILY_V1_CSGOV_ON_ROBINHOOD =
  '0xc1eb0b1557f241a069c38136ce69bfa4502700cc';
export const CATCH_FAMILY_V1_CSLV_ON_ROBINHOOD =
  '0x390450501a6d939f52642e7a216c017f204e00cc';
export const CATCH_FAMILY_V1_CETH_ON_ROBINHOOD =
  '0x2dfc9d8e6d425f6a4e54e40f9343ce1db5c780cc';
export const CATCH_FAMILY_V1_CPONS_ON_ROBINHOOD =
  '0x732ea1fcef546dfecbb90fd350fe09e3ebac80cc';
export const CATCH_FAMILY_V1_CSPCX_ON_ROBINHOOD =
  '0x1fe80095a6c4e0bb562669577eb5e29e843980cc';
export const CATCH_FAMILY_V1_CTSLA_ON_ROBINHOOD =
  '0x33c47df31f2ef88c95b87d5cd8e9e6ed828100cc';
export const ROBINHOOD_MIXED_FEE_HOOK_ON_ROBINHOOD =
  '0xa4555952075bdfd473521f3d754d13442ee3e0cc';
export const FOOL_HOOK_ON_ROBINHOOD =
  '0x86460353c4264eeb3ac7b4d7c836b18b7f84e444';
export const NASDANK_FEE_HOOK_ON_ROBINHOOD =
  '0xea553f825bf879af542f8770144200be2c8840cc';
export const FOOL_HOOK_V2_ON_ROBINHOOD =
  '0x99b00ecf6c6cfd4ac18f22a1245bb2d0087b6444';
export const LONGER_HOOK_ON_MONAD =
  '0x07114b9c40d99fee1672cdce8d3cc6a64d409088';
export const ASCNT_SIM_HOOK_ON_MAINNET =
  '0xbf9828455cdc5f02771536e3ecb3c0f931eabec4';
export const ASCNT_SIM_HOOK_ON_ROBINHOOD =
  '0x92ff73eba2289c3b5c1b4a2fb50ea2012df53ec4';
export const HEKS_V2_HOOK_ON_ROBINHOOD =
  '0x34981f91a8039610c8451040a6ffa09de38deafc';
export const NIGHTSHADES_FACTION_GAME_HOOK_ON_ROBINHOOD =
  '0x065388fa59505cef471529ffa08d7ecfab1faacc';
export const BRUNO_HOOK_STATIC_FEE_V2_ON_BASE =
  '0x641110ac3cb30adeaab4db29ac61e9a8635a28cc';
export const RHUBARB_FEE_HOOK_ON_ARBITRUM =
  '0xea8fc796fc7105c3071947a642aa8caace958044';
export const REALM_SWAP_HOOK_ON_ROBINHOOD =
  '0x72034202d58001973751fb78d7e1c05a943100cc';
export const REALM_HOOK_ON_ROBINHOOD =
  '0xae4c0cf7c3feb79e0c244edbc6a3f8a3290940cc';
export const SPY_TREASURY_FEE_HOOK_ON_ROBINHOOD =
  '0xbbcbd97241525086889f0b30bcf383831221e8cc';
export const PREMIUM_LAUNCH_HOOK_V2_ON_ROBINHOOD =
  '0xfa225fe7b2404f8a361a15fa88ad515032726acc';
export const BOEING_CRASH_HOOK_ON_ROBINHOOD =
  '0x4cf941b44263659686303a056ab53938fc4540cc';
export const HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD =
  '0xb3ca29cf721380cee8b8e4755f3865ebc68fe8cc';
export const HOOKR_ROOT_ON_ROBINHOOD =
  '0x89c9fb50d1f03192230ffb1c279bb6e7d3fe6acc';
// Bankr launch hook: same address on Base, Arbitrum, Mainnet, BNB, Robinhood
// and Arc. Declared above HOOK_MIN_GAS_PER_CHAIN, which references it.
export const BANKR_LAUNCH_HOOK = '0xf8df392d399af9c1235b02e5df8c56fedb7978cc';
export const HOODSALE_V4_HOOK_ON_ROBINHOOD =
  '0xd996bb10ee4c780bd619bc9f3fb22d62c4bda0cc';
export const LAUNCHX_V4_TAX_HOOK_ON_ROBINHOOD =
  '0x142c4c47e235b471da3e7098dc59139c1f31a8cc';
export const TAMA_DYNAMIC_FEE_HOOK_ON_ROBINHOOD =
  '0x729f012edde46c7c134bdb4b028a6fedb0409080';
export const INUSWAP_HOOK_ON_ROBINHOOD =
  '0xac5187fa1ffbd9882ce6eba5b29aa0a6692e50cc';
export const QPULL_TAX_HOOK_ON_ROBINHOOD =
  '0x3536e961b166254e678ddf9f602cbc94d9009acc';
export const FEESH_FEE_HOOK_ON_ROBINHOOD =
  '0x3d1f46aa87bbcdecb3afb64db6a84eace32204cc';
export const ADVANCED_FEE_HOOK_B20_ON_BASE =
  '0x805975d27518e3e23c4838802d9dda7302dca044';
export const RAMP_HOOK_ON_BASE = '0x63e0ff2e9c38db24c56a075b69653d99c412c880';
export const ADVANCED_FEE_HOOK_ON_BASE =
  '0x03d2434d5a9ab7fb46bd3c7956a7c62e0cd46044';
export const ADVANCED_FEE_HOOK_V3_ON_BASE =
  '0xbeff407b7062e2fe15928960a58aec93b0c76044';
export const ADVANCED_FEE_HOOK_V6_ON_BASE =
  '0x7c672f3850afadcb8f83478e0a2a90d109fa6044';
export const LAUNCH_HOOK_3_ON_BASE =
  '0x1f91c998e7c2f4b690d75bdbf6502bdcd6e02acc';
export const LAUNCH_HOOK_ON_MAINNET =
  '0xafed2c6e0d906520ca17143a8918ce6d54b128cc';
export const ALPHIX_HOOK_ON_ARBITRUM =
  '0x5e645c3d580976ca9e3fe77525d954e73a0ce0c0';
export const FLOWSTATE_C1_HOOK_ON_ROBINHOOD =
  '0x1c74a4ca5cfd8c550e54be091abda476acffa8cc';
export const MEMESTOCK_HOOK_ON_BASE =
  '0xdec66745e5a7ba272aa3e801ed655f92b33528c0';

/**
 * Allowlisted V4 hooks whose pools hold real liquidity but whose
 * subgraph-reported `totalValueLockedETH` is below `V4_MIN_TVL_ETH` (e.g.
 * hook-accounted reserves or an unpriced counter token), so the standard
 * discovery query would drop them. Addresses listed here are admitted to the
 * routing cache by hook address, bypassing the TVL/liquidity floor — same
 * routing-admission treatment and trust model as `ZLCA_HOOKS_PER_CHAIN`
 * (but with no per-hop gas overhead). Every address must also appear in
 * `HOOKS_ADDRESSES_ALLOWLIST`; remove an entry once its pool clears the
 * floor on its own.
 *
 * The WETH wrapper hooks convert ETH<->WETH 1:1 inside the hook, so their
 * ETH/WETH pools hold no PoolManager liquidity and always measure zero TVL
 * from pool state, however much the hook can wrap. They never clear the floor
 * on their own.
 */
export const ZERO_MEASURED_TVL_HOOKS_PER_CHAIN: Partial<
  Record<ChainId, string[]>
> &
  Record<number, string[]> = {
  [ChainId.MAINNET]: [NFTX_V4_HOOK_ON_MAINNET_2, WETH_HOOKS_ADDRESS_ON_MAINNET],
  [ChainId.OPTIMISM]: [WETH_HOOKS_ADDRESS_ON_OP_MAINNET],
  [ChainId.ARBITRUM_ONE]: [WETH_HOOKS_ADDRESS_ON_ARBITRUM],
  [ChainId.BASE]: [WETH_HOOKS_ADDRESS_ON_BASE, MEMESTOCK_HOOK_ON_BASE],
  [ChainId.UNICHAIN]: [WETH_HOOKS_ADDRESS_ON_UNICHAIN],
  [ChainId.MONAD]: [WETH_HOOKS_ADDRESS_ON_MONAD],
  [ChainId.ROBINHOOD]: [
    INDEX_FEE_HOOK_ON_ROBINHOOD,
    PENSION_TAX_HOOK_ON_ROBINHOOD,
  ],
};

// Union of both TVL-bypass registries, built once at module load (same
// rationale as AGG_HOOKS_REVERSE_LOOKUP): chainId -> lowercased hook set.
const TVL_BYPASS_HOOKS_BY_CHAIN = new Map<number, Set<string>>();
{
  const addHooks = (chainIdStr: string, hooks: string[]) => {
    if (hooks.length === 0) return;
    const chainId = Number(chainIdStr);
    const set = TVL_BYPASS_HOOKS_BY_CHAIN.get(chainId) ?? new Set<string>();
    hooks.forEach(hook => set.add(hook.toLowerCase()));
    TVL_BYPASS_HOOKS_BY_CHAIN.set(chainId, set);
  };
  for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
    addHooks(chainIdStr, Object.keys(hooks));
  }
  for (const [chainIdStr, hooks] of Object.entries(
    ZERO_MEASURED_TVL_HOOKS_PER_CHAIN
  )) {
    addHooks(chainIdStr, hooks);
  }
}

/**
 * TVL-bypass hook addresses for a chain (ZLCA ∪ zero-measured-TVL ∪
 * factory-discovered dynamic ZLCA, lowercased), or undefined when no
 * registry has entries — callers use the undefined to skip bypass handling
 * entirely. Single source of truth for the routing-admission consumers
 * (subgraph fetch + sanitize exemption, top-pool force-selection,
 * cache-read force-select).
 *
 * This is an ADMISSION accessor, so denylisted dynamic hooks are excluded
 * here (the store keeps them for gas calibration — see dynamicZlcaHooks.ts).
 * The union is memoized per store version: this runs per-pool in the
 * snapshot cache-read filter, so a fresh Set per call would be thousands of
 * allocations per read.
 */
const tvlBypassUnionMemo = new Map<
  number,
  {version: number; result: ReadonlySet<string> | undefined}
>();

export function getTvlBypassHookAddresses(
  chainId: number
): ReadonlySet<string> | undefined {
  const staticHooks = TVL_BYPASS_HOOKS_BY_CHAIN.get(chainId);
  const dynamicHooks = getDynamicZlcaHooks(chainId);
  if (!dynamicHooks) return staticHooks;

  const version = getDynamicZlcaHooksVersion();
  const memo = tvlBypassUnionMemo.get(chainId);
  if (memo && memo.version === version) return memo.result;

  const denylisted = new Set(
    (HOOKS_ADDRESSES_DENYLIST[chainId] ?? []).map(hook => hook.toLowerCase())
  );
  const union = new Set(staticHooks ?? []);
  for (const hook of dynamicHooks.keys()) {
    if (!denylisted.has(hook)) union.add(hook);
  }
  const result = union.size > 0 ? union : undefined;
  tvlBypassUnionMemo.set(chainId, {version, result});
  return result;
}

type HookMinGas = Readonly<{
  /** Per-call gas for the on-chain quote of a route through the hook. */
  quoteGasPerCall: number;
  /** Gas-limit floor each swap through the hook adds to its transaction. */
  swapGasLimit: number;
}>;

// 960k of per-pool headroom on top of a plain swap.
const BANKR_LAUNCH_HOOK_MIN_GAS: HookMinGas = {
  quoteGasPerCall: 1_200_000,
  swapGasLimit: 1_300_000,
};

/**
 * Gas minimums for hooks whose swap callback reverts below a `gasleft()`
 * floor. `OnChainQuoteFetcher` raises the per-call quote gas of a route
 * through one of them to `quoteGasPerCall` (the chain's per-call limit,
 * `env:multicallGasLimitByChain`, sits below the floor), and the quote
 * response carries the sum of `swapGasLimit` over the route's swaps through
 * listed hooks as `minGasLimit`, because the heuristic and simulated
 * `gasUseEstimate` only count gas used, not the gas the hook needs left. Keys
 * are lowercase, and every hook must also be in `HOOKS_ADDRESSES_ALLOWLIST`.
 */
export const HOOK_MIN_GAS_PER_CHAIN: Partial<
  Record<ChainId, Readonly<Record<string, HookMinGas>>>
> &
  Record<number, Readonly<Record<string, HookMinGas>>> = {
  [ChainId.MAINNET]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
  },
  [ChainId.BASE]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
  },
  [ChainId.ARBITRUM_ONE]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
  },
  [ChainId.BNB]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
  },
  [ChainId.ARC]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
  },
  [ChainId.ROBINHOOD]: {
    [BANKR_LAUNCH_HOOK]: BANKR_LAUNCH_HOOK_MIN_GAS,
    // beforeSwap reverts 0x897f2822 below ~6.8M gasleft; a quote through it
    // uses ~1.5M. A Universal Router swap through it estimates at ~7.5M
    // (eth_estimateGas) and reverts at 7M; 10M is that estimate with trading's
    // 1.3x gas-limit buffer, rounded up. Floors add up: two swaps through it in
    // one transaction estimate at up to ~15M, three at ~22.3M.
    [HOOKR_ROOT_ON_ROBINHOOD]: {
      quoteGasPerCall: 8_000_000,
      swapGasLimit: 10_000_000,
    },
  },
};

export function getHookMinQuoteGasPerCall(
  chainId: number,
  hooks: Iterable<string>
): number | undefined {
  const minGasByHook = HOOK_MIN_GAS_PER_CHAIN[chainId];
  if (minGasByHook === undefined) return undefined;
  let largest: number | undefined;
  for (const hook of hooks) {
    const minGas = minGasByHook[hook.toLowerCase()]?.quoteGasPerCall;
    if (minGas !== undefined && (largest === undefined || minGas > largest)) {
      largest = minGas;
    }
  }
  return largest;
}

/**
 * Trading rejects a quote whose `minGasLimit` exceeds this
 * (`MAX_ROUTER_MIN_GAS_LIMIT` there), so the summed swap floor is capped here.
 */
export const MAX_HOOK_MIN_SWAP_GAS_LIMIT = 30_000_000;

/**
 * Sum of `swapGasLimit` over `hooks`, one entry per swap (pool hop) in the
 * transaction, so a hook crossed twice counts twice. Undefined when none is
 * listed. Not capped; see `MAX_HOOK_MIN_SWAP_GAS_LIMIT`.
 */
export function getHookMinSwapGasLimit(
  chainId: number,
  hooks: Iterable<string>
): number | undefined {
  const minGasByHook = HOOK_MIN_GAS_PER_CHAIN[chainId];
  if (minGasByHook === undefined) return undefined;
  let total: number | undefined;
  for (const hook of hooks) {
    const minGas = minGasByHook[hook.toLowerCase()]?.swapGasLimit;
    if (minGas !== undefined) total = (total ?? 0) + minGas;
  }
  return total;
}

export const B20_HOOK_ON_BASE = '0xf85f1f3082cfbc5e1149972309b25054e4d420cc';
export const LAUNCH_HOOK_4_ON_BASE =
  '0xa068cf4c52abdd3479145c4b3cbd8e3d71542a44';
export const LEVERAGED_LIQUIDITY_HOOK_ON_BASE =
  '0xa2f9ef299771f00ecca388ec46d3f4d30baaeac4';
export const LEVERAGED_LIQUIDITY_JIT_HOOK_ON_BASE =
  '0x4f573870eb41d219ea9ab42559f1207918f9f8c0';
export const FEW_V4_SHELL_HOOK_ON_MAINNET =
  '0xb003f2cc4b314d98b4ea77667350b974ad102088';
export const FEW_V4_SHELL_HOOK_ON_MAINNET_2 =
  '0xadef200b8e8b66e27d5bd11c87d789d4d6e82088';
export const FEW_V4_SHELL_HOOK_ON_MAINNET_3 =
  '0x154a0e150e7b34dd6a65d514b10805ca0f63e088';
export const OHMVAULT_HOOK_ON_MAINNET =
  '0x450c7eb41cb3c98690f8411dfe0fbe690b22f0c8';
export const MANUMISSION_HOOK_ON_MAINNET =
  '0x5ea347b1a8e70dd72782833ca3104db1d44750cc';
export const DEDD_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x7b567970d15a4dc805f5ebbf3203b2e06d5b78cc';
export const CHUD_TAX_HOOK_ON_ROBINHOOD =
  '0x6f67022844e4b7c6b1779882afa19290cf04a0cc';
export const HEKS_V22_HOOK_ON_ROBINHOOD =
  '0x4a3ab7799003381230f6ba6158aab5b5c2812aec';
export const HEKS_V23_HOOK_ON_ROBINHOOD =
  '0x5d3274f5be4e63f596888a20dcb81940e054aaec';
export const SPIRAL_HOOK_V3_ON_MAINNET =
  '0xe3bf665a9545d34d061fa5bd7a0676c81b5aaacc';
export const BOOST_HOOK_ON_ROBINHOOD =
  '0x566d0c13bfcc3c4dd35aba341f1a4897f78d65cc';
export const PULSE_HOOK_ON_ROBINHOOD =
  '0x5e0cedebde9360bef3f527951e008bdb679b78cc';
export const CTRL_LAUNCH_HOOK_V1_ON_ROBINHOOD =
  '0x5ae59a607fbe48e62270272ee0ec266a544368cc';
export const RARE_FRIENDS_HOOK_ON_ROBINHOOD =
  '0x7a65d0194e6cc43971c31ce7d1471da01d42a0cc';

export const NVDA_ADAPTIVE_FEE_HOOK_ON_ROBINHOOD =
  '0xda56a5171a54afcaaed244f21d21d2553c0d60e4';
export const PILAO_HOOK_ON_ROBINHOOD =
  '0xda9e6f340daa16d260fc450d7081ffc21b0b20cc';
export const FLASH_V2_HOOK_ON_BASE =
  '0x9c91eb3879c469a124a6ed6e95dfc485b7dd60cc';
export const BASEDBID_HOOK_ON_MAINNET =
  '0x558c8768a17ddcabbdbdd75a99433609933fdacc';
export const PACKED_FEE_HOOK_ON_MAINNET =
  '0x993b3f99a2963b65345f7b7d73bbff7ceeea28c0';
export const PACKED_SNIPE_HOOK_ON_MAINNET =
  '0x0b89dc37a77255ceea712bbba2969f367a3920cc';
export const BASEDBID_HOOK_ON_BASE =
  '0xcb9d09fba2195cb59d979df042fee667f2b15acc';
export const BASESTONK_ADVANCED_FEE_HOOK_V6B_ON_BASE =
  '0x3e6b46810b1fd5085086fd1417e8adb02f34a044';
export const BASEDBID_HOOK_ON_ROBINHOOD =
  '0x037bf303462bb3cde80038a1945cd10af1ebdacc';
export const BASEDBID_HOOK_ON_BNB =
  '0x6b715008bd41a96a33775d709207724cd7941acc';
export const OURS_MEME_HOOK_ON_ROBINHOOD =
  '0x0e0a2593831f413a0267016bf2eedc7ad0b16044';
export const REALM_HOOK_ANY_PAIR_ON_ROBINHOOD =
  '0x24d9308561c322a603370a0c3bead39e05da00cc';
export const MOFO_HOOK_ON_ROBINHOOD =
  '0x665c52d02ddc506dfb3158c100edc77fe412a8c0';
export const PACKED_TAX_HOOK_ON_ROBINHOOD =
  '0x106b176f14fc793e37178b8afdea3bbd13eba044';
export const PACKED_TAX_HOOK_REWARD_ON_ROBINHOOD =
  '0xa9362f54b41bd75a9c3f5dfc295aad79ddabe044';
export const PACKED_TAX_HOOK_REWARD_2_ON_ROBINHOOD =
  '0x50844d4553e252ca779b736e34db1e6743ec6044';
export const PACKED_TAX_HOOK_ON_ARC =
  '0x6f6aab7d90306e6681dbec37605f59ab2f02e044';
export const CIR_BTC_USDC_HOOK_ON_ARC =
  '0xdc373c588ba1a75df4d883ffab2568af5dee2080';
export const MEMESPAD_HOOK_ON_ARC =
  '0xde81be3a1aadeb9f01dfcf334f189901ef8600cc';
export const MEMESPAD_HOOK_2_ON_ARC =
  '0x5640a3a688c2bb745061a7d42430307e766d00cc';
export const KERB_FEE_HOOK_ON_BASE =
  '0x9b23a46c7127b2f43b2d0e02fd42199771c32080';
export const TAMA_DYNAMIC_FEE_HOOK_ON_BASE =
  '0x51a88d64e670efdf8041ec71c75428ce9241d080';
export const TAMA_DYNAMIC_FEE_HOOK_ON_UNICHAIN =
  '0xc3e5aef728c8e55b6e49a6bc6f8940de32465080';
export const TAMA_DYNAMIC_FEE_HOOK_ON_XLAYER =
  '0x6eb786eff8279313dccd57e6da6d4f823f70d080';
export const FCS_PRIMARY_HOOK_ON_MAINNET =
  '0x747a076611a138ae063179800d43d8ae33b7e888';
export const CUBIT_HOOK_ON_MAINNET =
  '0xb64231a7a23efe2531c46b2d35a54bac7fed58cc';
export const PACKED_FEE_HOOK_V2_ON_MAINNET =
  '0xb3a92b1cdcf6e5f6717aaeda563bdb39ca9a68c0';
export const PACKED_FEE_HOOK_V3_ON_MAINNET =
  '0xac710b52fbe09a13f5bf8675728758ff52b228c0';
export const LAUNCH_TAX_HOOK_ON_MAINNET =
  '0xf72c3e2f83aef19d1917c7612a9473756f8ae0cc';
export const BEERS_DAMES_BURN_HOOK_ON_ROBINHOOD =
  '0x0fcb47dcfbd8365f9cc3d34fc6e6595485fac0cc';
export const HEGG_V4_TAX_HOOK_ON_ROBINHOOD =
  '0xab1463582af21d843e2425fc0e5b5cee190a40cc';
export const DUCAT_ORACLE_HOOK_ON_ROBINHOOD =
  '0xfbf47e5de83e0cc2896d7e80165a59c61d90dddc';
export const REIN_HOOK_ON_ROBINHOOD =
  '0x09e5624d01dba8f3a92f4c85d331ee387af0e0cc';
export const SACRED_CAT_LAUNCH_HOOK_ON_ROBINHOOD =
  '0xfcbe7afd547d0bd393730892ba7652d2ac372acc';
export const HOODS_TAX_HOOK_ON_ROBINHOOD =
  '0xf991bd1aba9613e10480d6b221d7817b7b82a8cc';
export const SENTRY_INK_WETH_XSTOCK_HOOK_ON_INK =
  '0x18d155d3a8d65ab32793926392a11671c78038cc';
export const SENTRY_STOCK_FEE_HOOK_V3_ON_INK =
  '0x976697adcf27d0962d3b0b6304d5975ba647b0cc';
export const DIRECT_ANY_HOOK_ON_MAINNET =
  '0xcba49142a75da64a679f32a159f4316f11a7e0cc';
export const ALWAYS_QUOTE_FEE_HOOK_ON_ROBINHOOD =
  '0xf81d6a46199e4ea66a8bba266ba226ff426700cc';
export const ROBINHOOD_NATIVE_FEE_HOOK_V1_ON_ROBINHOOD =
  '0xe7c4c3b075c317c3473866afbc1516ccb863a0cc';
export const SHREDDER_HOOK_ON_ROBINHOOD =
  '0x18327b9dcf924f6846873c4a9a9d7cf8702760cc';
export const TIBBIR_HOOK_ON_ROBINHOOD =
  '0x88e5d1cf9907acd48e7c81ff6ebc088ad358a5cc';
export const PROTECTED_SPY_HOOK_ON_ROBINHOOD =
  '0x0d41311c3e310d90339e39fd1841dddb08d550c0';
export const GENIE_HOOK_ON_ROBINHOOD =
  '0xbffde2c00a6a1957a5d7c6425ecac8a8780e20cc';
export const ONCHAIN_BUREAU_HOOK_ON_ROBINHOOD =
  '0x724641b0e3341b8b78c5495e533fe690c43af0c0';
export const XFUND_HOOK_ON_ROBINHOOD =
  '0xcb90d87b5c1f4cd10702a28ca683b552dc9c20cc';
export const BASTION_HOOK_ON_ROBINHOOD =
  '0xa8027e71ade2523536220a56e45047770bf73ae4';
export const LAUNCH_TAX_HOOK_ON_ROBINHOOD_2 =
  '0xbb91434507908e1b37d36b46b8106633a3da20cc';
export const TAMA_DYNAMIC_FEE_HOOK_ON_MONAD =
  '0x14a233aacbfa823d2fad13b3e52ee3ddbc6c9080';
export const TAMA_DYNAMIC_FEE_HOOK_ON_ARC =
  '0x6e3ba2861ec4c4ef6a86051a40c2441b4d959080';
export const TWIG_WRAP_HOOK_ON_BASE =
  '0xf7423f48886f86f551b517254d21af4267732888';
export const BLINKTRADE_HOOK_ON_ROBINHOOD =
  '0x3747cfde3f57c25d7e9e2c217e80f86c45ad20cc';
// FloorHook (ROUTE-2164): afterSwap fee <=2% (MAX_FEE_BPS, positive delta,
// quote-reflected); 3% price-impact cap reverts large swaps; buyback-and-burn
// runs off the swap path. No caller/quoter gate, no hookData, no oracle. Pass.
export const FLOOR_HOOK_ON_ROBINHOOD =
  '0x7d309a342f12e7f788ccf992740e5c482d4b6044';
// TreasuryFeeHook (ROUTE-2166) / SwapFeeHook (ROUTE-2167): sibling fixed-fee
// hooks; buy/sell fee <= immutable maxFeeBps, hard-ceilinged by constant
// ABSOLUTE_MAX_FEE_BPS=10%; positive gross-up. No caller/quoter gate (§1.9.5
// clean: no sender==quoter branch), no hookData, no oracle. Pass.
export const TREASURY_FEE_HOOK_ON_ROBINHOOD =
  '0xe5015a5074658b073c10ecd3826b84f5340540cc';
export const SWAP_FEE_HOOK_ON_ROBINHOOD =
  '0xf8da5ccbdcf2240b055331e694e4c32f848e00cc';
// RobinhoodWarsTaxHook: steady-state tax <=1.5% (timelocked); 90-99%
// "launch tax" is pre-trading-only (setLaunchTax reverts once trading
// starts), hard-capped by MAX_LAUNCH_TAX_BPS, time-boxed <=1h, positive
// gross-up (quote-reflected + slippage-protected). Flagged for operator
// awareness of the launch-window magnitude.
export const ROBINHOOD_WARS_TAX_HOOK_ON_ROBINHOOD =
  '0xd3202a4b307b73d3f9014081af34880ba222a0cc';
export const USDG_SWAP_FEE_HOOK_ON_ROBINHOOD =
  '0x33bb0887be93d1ae6da35317450e2ca614f200cc';
export const DAOS_WORLD_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x4bc7ba3a253d048dc36c17ac3f4e6484dad120cc';
export const GOLDSTEIN_FLAGSHIP_HOOK_ON_ROBINHOOD =
  '0x2d7b87d19e1f7fa0335bc1acd061f8756bb3d080';
export const GOLDSTEIN_ANCHOR_HOOK_ON_ROBINHOOD =
  '0xf40e58b64b0982571ab67976e731d71bacca90c0';
export const RIVERS_LAUNCH_HOOK_V5_ON_ROBINHOOD =
  '0x3428dbc65aae441d1695acfa4f94be1332f5aacc';
export const SOURCE_ANCHORED_SPY_HOOK_ON_ROBINHOOD =
  '0xd0757ddd2eb737b064f5460148a811becf7010c0';
export const LINU_MARKET_HOOK_ON_ROBINHOOD =
  '0x3b153a14e58de38e886f01cbf1cb1b844589aacc';
export const FABLE_HOOK_ON_ROBINHOOD =
  '0x376aa4c2e48ac2498caaac06bd7a6b6ef373f8e0';
export const OTTO_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xe10365af44cb192236994c9af915a06acf382080';
export const MEMEFUN_HOOK_ON_BASE =
  '0x87a4e12530071269f0671a2f064afffbfe74eaec';
export const AEGIS_ENGINE_ON_INK = '0xe449e013004db4a5681e9622ca10c5ba0ea610cc';
export const BASTION_HOOK_ON_ROBINHOOD_2 =
  '0x137ddd218f8a8ece1d96b3358b47f074c41f3aec';
export const GAME_HOOK_ON_ROBINHOOD =
  '0x5f3667e93079ba614607e0665d5157a1041aa0cc';
export const PINEAPPLE_LAUNCH_FEE_HOOK_ON_ROBINHOOD =
  '0x60656b137e65f84009df77e6732ab22f0828e8cc';
export const SHERWOOD_HOOK_ON_ROBINHOOD =
  '0x0c9ddd9e45817252d56f70ec015a4e828212a0cc';
export const RUNITUP_TAX_HOOK_ON_ROBINHOOD =
  '0x53d0dc3438e84566936f402bc98a0310b65820cc';
export const MOTHERSHIP_LP_MANAGER_ON_BASE =
  '0xbd53d10cc87127a6dcc38cbf285688e8dacf6acc';
export const LAUNCHER_RELAY_POOL_HOOK_ON_INK =
  '0x92fdd38cdac2345a689b2e0382047bf458152888';
export const STOCK_HOOK_ON_ROBINHOOD =
  '0x1c3794f44430fd5bbcde988d8a636df6699068cc';
export const KERB_FEE_HOOK_V1_ON_ROBINHOOD =
  '0x6cdfb1f3dec216b16b206ea2387c119b3a34a080';
export const OURSMEME_HOOK_ON_ROBINHOOD =
  '0x52ff89461872e17d5861dc769897c71a8065e044';
export const RUNNER_HOOK_ON_ROBINHOOD =
  '0xba7bcddca454841ec6b2fe3ebc8d9d881ad4e0cc';
export const IMPEPE_FEE_HOOK_ON_MAINNET =
  '0x5108c5507da225a4582e8629661b5d83d476aacc';
export const EPHEMERAL_HOOK_ON_MAINNET =
  '0xb7424b2d72ad941763b198d13a3eb07fc0e768cc';
export const FARMERS_FEE_HOOK_ON_ROBINHOOD =
  '0x8f6cdbd0f47158cbefca49a74aa050d2b956a0cc';
export const FARMERS_FEE_HOOK_2_ON_ROBINHOOD =
  '0xf88b62a1b2a8a4f55509a69eb09e2f32566c20cc';
export const PROOF_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x83b1a8f2ffcd2e9898ffe55fe53444943200c8cc';
export const BASESTONK_ADVANCED_FEE_HOOK_V6_ON_BASE =
  '0x5c999109609f9f857f4d58240ccb12bf219ee044';
export const STANDARD_SESSION_FEE_HOOK_ON_ROBINHOOD =
  '0xc15b155a3094934171a15625d1a80aba267b6080';
export const STANDARD_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x048f2dc8a71a0321b5e119cd577c56d0190920cc';
export const STANDARD_LAUNCH_HOOK_ON_MAINNET =
  '0x322dcec4958c14e021a9f1cd49df11b9457968cc';
export const PANGEA_FEE_HOOK_ON_MAINNET =
  '0x5b58765d0b919f485bc36487bada7f9f7fe6e8cc';
export const PANGEA_FEE_HOOK_2_ON_MAINNET =
  '0x898b9e0a40f30d00be3098a5865ad5d71a93a8cc';
export const PANGEA_FEE_HOOK_V2_ON_MAINNET =
  '0x1aef1467b4e4723996c01d31043d146c0cf6e8cc';
export const PANGEA_FEE_HOOK_V2_ON_BASE = PANGEA_FEE_HOOK_V2_ON_MAINNET;
export const PANGEA_FEE_HOOK_V2_ON_BNB = PANGEA_FEE_HOOK_V2_ON_MAINNET;
export const PANGEA_FEE_HOOK_V2_ON_ROBINHOOD = PANGEA_FEE_HOOK_V2_ON_MAINNET;
export const IMDO_HOOK_ON_MAINNET =
  '0x5d79a5998cfcb4f17fffcaa0aa603499f73e60cc';
export const STATICS_SWAP_FEE_HOOK_ON_ROBINHOOD =
  '0x2a8dfc6608dd8cc8dcb385f8876947f181c1d0ec';
export const BLOCK_HOOK_ON_ROBINHOOD =
  '0xd01805fac286906dd6ca888ae7288f3c7175e8fc';
export const HIPPOCAMPUS_HOOK_ON_MAINNET =
  '0x0ee851f1fe2f4bdba79fee78969e329c136ca0cc';
export const CHC_PROTOCOL_HOOK_ON_ROBINHOOD =
  '0xcc71726bb12b498f2882da2a01fbfa708c24a0cc';
export const BLOCKS_COIN_HOOK_ON_ROBINHOOD =
  '0x48a43678faaa9a7874809434d297a0f71a17a8fc';
export const XHOOK_LAUNCH_HOOK_ON_XLAYER =
  '0x88af729eebca1a7b8502a5b896ffeeabd3f5eacc';
export const OLYTAX_HOOK_ON_ROBINHOOD =
  '0x221a6792b911f9e48814d50609cc3641d1ea40cc';
export const FAIR_HOOK_HOST_ON_ROBINHOOD =
  '0xddc9a293cfdd6a824dbd33c58a9e78fee85828c4';
export const FAIR_HOOK_HOST_ON_ROBINHOOD_2 =
  '0xfa7feccfb9a08e69457f876c3bebccbb39bde8c4';
// AdaptiveDynamicFeeHookV4 (ROUTE-2483): ownerless on-chain dynamic LP fee,
// beforeSwap returns zero delta, immutable cap MAX_COMBINED_FEE=10_000 (1%).
export const ADAPTIVE_DYNAMIC_FEE_HOOK_V4_ON_ROBINHOOD =
  '0x6c13bb6046d162ddc0114f1fdb3612945def1fc0';
// FrankUniv4Hook (ROUTE-2492): FRANK/ORBIO fee-on-top skim, cap MAX_FEE_BPS=500 (5%).
export const FRANK_UNIV4_HOOK_ON_ROBINHOOD =
  '0x6c4d9adb3c4caaeb03df683256aa77331286e0cc';
// PonsV2MemeHook (ROUTE-2460, REA.fund): afterSwap fee-on-top, immutable caps
// MAX_HOOK_FEE_BPS=1000, total<=MAX_TOTAL_TRADE_FEE_BPS=2000; frozen per pool.
export const PONS_V2_MEME_HOOK_ON_ROBINHOOD_5 =
  '0xe6da98faca06d7db50a42f93ca79fd6d1ffba044';
// PonsV2MemeHook gen3 (ROUTE-2884): fee-on-top frozen per pool, total capped by
// MAX_TOTAL_TRADE_FEE_BPS=2000. Anti-snipe buy tax (<=99%, <=3s) can be armed only
// once per pool, at launch.
export const PONS_V2_MEME_HOOK_GEN3_ON_ROBINHOOD =
  '0xb496109611aafb4f4b3792fff19f7bc80e5d65cc';
// BankrIndexHook (ROUTE-2457): operator override. Index engine — beforeSwap
// executes the basket on each component's own Uniswap v3/v4 pools (LP + protocol
// fees paid downstream); external-liquidity / mutable-composition accepted.
export const BANKR_INDEX_HOOK_ON_ROBINHOOD =
  '0xba97750d0f40fedf13a98abdb131a7a598b06888';
export const BANKR_INDEX_HOOK_ON_BASE =
  '0x2fd0ba044faa96a9d1b0f010c0dac3f696aa2888';
export const BURR_ORACLE_HOOK_ON_MAINNET =
  '0xbea2154cd15c7ac673d62c1f638a3a5a2ef1d080';
export const SKYLINE_HOOK_ON_MAINNET =
  '0x9f6a5d8712b62ca8f1f1ce3bcd5f8e020462e8cc';
// OLYTaxHook (ROUTE-2472): fee-on-top 5% ETH tax, immutable FEE_BPS=500
// (same codebase as the allowlisted Robinhood OLYTaxHook).
export const OLYTAX_HOOK_ON_MAINNET =
  '0x6dbc016559869b6b4a85c942a4fe927ea733c0cc';
// OGClubHook (ROUTE-2469): fee-on-top 1% ETH, immutable CLUB_FEE_BPS=100.
export const OG_CLUB_HOOK_ON_MAINNET =
  '0xb726548e355a7434f6d8b130e6a34e2fa55e20cc';
// BackedFundFeeHook (ROUTE-2484): fixed 1% fee-on-top, immutable
// MAX_TOTAL_FEE_PIPS=10_000; protocol fee left under core control.
export const BACKED_FUND_FEE_HOOK_ON_BASE =
  '0x9e39e2aea10df684c9bef7a6ce52c02a26bf98cc';
export const DEVIATION_FEE_HOOK_ON_UNICHAIN =
  '0xe109c2b5fb7b1639dd7824787b6b3091e4265080';
export const SINGLETON_FLOOR_HOOK_ON_MAINNET =
  '0xe44886ffe0a894c6c5900d77a51c7d49732c60cc';
export const SINGLETON_FLOOR_HOOK_ON_BNB =
  '0xe44886ffe0a894c6c5900d77a51c7d49732c60cc';
export const SINGLETON_FLOOR_HOOK_ON_BASE =
  '0xe44886ffe0a894c6c5900d77a51c7d49732c60cc';
export const SINGLETON_FLOOR_HOOK_ON_ROBINHOOD =
  '0xe44886ffe0a894c6c5900d77a51c7d49732c60cc';
export const SINGLETON_FLOOR_HOOK_ON_ARC =
  '0xe44886ffe0a894c6c5900d77a51c7d49732c60cc';
export const SHERWOOD_V2_HOOK_ON_ROBINHOOD =
  '0xc33c907127b94303f578d6be551c36f45939e0cc';
export const OPENFI_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x41d26f8fc5582323a68251715c423632c5d76aec';
export const HEDGEFUN_HOOK_V2_ON_ROBINHOOD =
  '0xb5babc5609de876d56662d066a0b5f63ef90a8cc';
export const ERC20T_TAX_HOOK_ON_ROBINHOOD =
  '0xf43c7cc459a9430093f06b081f672f27e103a544';
export const BUX_WRAPPER_HOOK_ON_ROBINHOOD =
  '0x41a39f3b09651a49e04b6ecac2584ba0e453a888';
export const PANGEA_MULTICHAIN_HOOK_ON_MAINNET =
  '0x15e5e7206c661a1e881f5cd33a94eaf2328fa8cc';
export const PANGEA_MULTICHAIN_HOOK_ON_BNB =
  '0x15e5e7206c661a1e881f5cd33a94eaf2328fa8cc';
export const PANGEA_MULTICHAIN_HOOK_ON_BASE =
  '0x15e5e7206c661a1e881f5cd33a94eaf2328fa8cc';
export const PANGEA_MULTICHAIN_HOOK_ON_ROBINHOOD =
  '0x15e5e7206c661a1e881f5cd33a94eaf2328fa8cc';
export const PARE_PT_POOL_HOOK_ON_MAINNET =
  '0x7a6189a1075000c68aa3c7614b19d6bbe57ba0c4';
export const UBI_FUN_POSITION_MANAGER_V3_ON_ARC =
  '0x01427fc5b40d6dd3289b0052fb90dbf8dd5ba5dc';
export const STANDARD_LAUNCHPAD_V2_HOOK_ON_ROBINHOOD =
  '0x963fe3e549308734048e42dbe751150ef1c425cc';
export const STABLE_PAIR_HOOK_ON_ROBINHOOD =
  '0xd061f665d1c4816787fceaa168fa66c59d3abcc0';
export const VOLATILE_PAIR_HOOK_ON_ROBINHOOD =
  '0x987e330f00b79864a07fe81dfac344d0078abcc0';
export const PRL_USDG_FEE_HOOK_ON_ROBINHOOD =
  '0x1a6675bb1b8d878c51a98baad0dbc97487972044';
export const V4RCADE_FEE_HOOK_ON_ROBINHOOD_2 =
  '0xc2ad155613fdd01a2c9ebbcd34b40a6cd904facc';
export const CHANGING_FEE_HOOK_ON_MAINNET =
  '0x89ea496c2d7a8834b85249984dc0279eddaea080';
export const ACCUMULATION_HOOK_ON_MAINNET =
  '0x38248a9a12f51858d872ee574c0b49c1d5a51080';
export const SELL_ONLY_HOOK_ON_MAINNET =
  '0x56c6038207e87424d3a1dab544526f75761428a0';
export const IMDUEL_HOOK_ON_MAINNET =
  '0xa92f72dcdd90229c32f6d51229f4cc5c916410cc';
export const COLLECTION_HOOK_ON_MAINNET =
  '0xf4b101ea2008a01f7944b019109e7d22095ea0cc';
export const CHANGING_FEE_HOOK_ON_POLYGON =
  '0x3a9671f5ac0ee185cc168ec0fc66e334a24d6080';
export const BITNA_HOOK_ON_BASE = '0x5d3eda1369c42f9a4fe450f3da599b32aeda6840';
export const CHANGING_FEE_HOOK_ON_BASE =
  '0x5eab65856c5fe9d8a06c40b412390660f5d3e080';
export const TAX_HOOK_V2_ON_BASE = '0xf32850c195e059fbbd779282d319708159ba65cf';
export const RYFT_POOL_HOOK_ON_ROBINHOOD =
  '0x56b6f9d5afe2335dcbb974777357088e38e620cc';
export const LAUNCH_POOL_HOOK_ON_ROBINHOOD =
  '0x6649600c1f4ac7b538fd0de01e0a4ff5937660cc';
export const OFIN_HOOK_ON_ROBINHOOD =
  '0x59f2e3877d9aeab72d2a58cb9328d95ec567afec';
// Second HookrHook launchpad-singleton deployment (distinct from
// HOOKR_HOOK_ON_ROBINHOOD above, 0xe7c3...e8cc).
export const HOOKR_HOOK_ON_ROBINHOOD_2 =
  '0xd0005624da88a688bcab3dbfb4d1cb23d32ca0cc';
export const SNOW_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x0c983373e1e3d2189ce27aaab3b2fbe8323beacc';
export const PLAYR_HOOK_ON_ROBINHOOD =
  '0x3fe3b596663b46ecfd9475dfed537cb396329acc';
export const FLASH_V3_HOOK_ON_BASE =
  '0x6aeabb2029dcc4758c168a0651dc4f49ad9928cc';
export const REFERRAL_COIN_HOOK_ON_BASE =
  '0x77424a443429be042afd9d88421945efa38e6acc';
export const FLASH_PERPS_V5_HOOK_ON_BASE =
  '0xc4df67d58fb02ecc2499fdacc4d1d71fea4fb8c8';
export const APEFUN_LAUNCH_FEE_HOOK_ON_BASE =
  '0x8abef0ebad6370307aa7f2455a7e2c992d7ca0cc';
export const APEFUN_LAUNCH_FEE_HOOK_ON_BNB =
  '0x8b1e37b73a19591a4b78f46c4373d27bef54a0cc';
export const GREENWODE_HOOK_V2_ON_ROBINHOOD =
  '0xcc0879ee8a46a175de0d34a9494e1fbb893348cc';
export const ZEALZ_FAIR_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x2b569229f6f171b5114b90dee154b0e39ff020cc';
export const MEME_HOOK_V4_ON_ROBINHOOD =
  '0x893488222c5657ddf4d749671637638859966044';
export const FOBO_HOOK_ON_ROBINHOOD =
  '0x0af57f62982d03066ef917acad87f771c06528ec';
export const APEFUN_LAUNCH_FEE_HOOK_ON_ARC =
  '0x73d1b3c74552481ff1fb57e28f5f3b1bf481e0cc';
export const APEFUN_LAUNCH_FEE_HOOK_ON_ROBINHOOD =
  '0x6a87584119a16ef1df36c17a7d7c55e090da60cc';
export const CREORA_GRADUATION_HOOK_ON_ROBINHOOD =
  '0x23ccf25787c0df2dab3edab05ed8cc08a4ff2880';
export const STOCKMON_DNA_HOOK_ON_ROBINHOOD =
  '0x89f06408db183b130b3124d8a8c40a248c6075ef';
export const REBATE_PAD_HOOK_ON_ROBINHOOD =
  '0x97240e95756c7b70db1ffaeee85a6c091c33a4ce';
export const FLOOR_HOOK_CL_ON_ARC =
  '0x964a52ed56109b412b44213d28a611ac5be1c8ec';
export const PEACH_POOL_RWA_HOOK_ON_ARC =
  '0x7049b3d3e87ad5dab65caf2a7834e9b7bf582080';
export const PEACH_POOL_DEFAULT_HOOK_ON_ARC =
  '0x0d93bdb104bc302da6cb7210da56fd44c5bb6080';
export const PEACH_ADAPTIVE_POOL_RWA_HOOK_ON_ARC =
  '0x3722d2840bfa4e9610d265da08078d178bf46080';
export const PEACH_ADAPTIVE_POOL_DEFAULT_HOOK_ON_ARC =
  '0x8c960de62a26a688b72e6cbf644f46715642a080';
export const MYSPHERE_LAUNCH_HOOK_ON_BASE =
  '0x71028ea6999e2c415b46cc022ed0a9fdca2e2044';
export const ENALEL_HOOK_ON_BASE = '0xd6155ce86ff3a33f52493e08cf77d7bbdf21fffc';
export const PROTO_HOOK_ON_MAINNET =
  '0x60ec590a5a9638fc5524b790a1327ccb20e56844';
export const POOL_AGL_HOOK = '0x0000000456b76bc801253ef2366664750f602840';
export const RAVENHOOD_HOOK_ON_ROBINHOOD =
  '0x7f2c33c3aad9e769b41ff6b8a021357f2092f0cc';
export const INCOME_MARKET_HOOK_1000_ON_ROBINHOOD =
  '0x4adbfa936020fb330587ee1862478316da5ba0cc';
export const SOVRN_HOOK_ON_ROBINHOOD =
  '0x1a035f8043416c4252e068075f5e69e78f8668cc';
export const UP_ONLY_HOOK_ON_ROBINHOOD =
  '0xbac8ede8270e762576afdbe6bd8d90c637c420cc';
export const WFIATHOOK_ON_BASE = '0xb37db659c8e32c3957f75ccd1088d8e9f4ea48c0';
export const SWAP_TAX_HOOK_ON_BASE =
  '0x7687056110e94f6302676d5ebc1194250550c0cc';
export const SWAP_FEE_HOOK_ON_BASE =
  '0x3eecf45aa5239909dcbbf304b12b9c224d920044';
// EMA dynamic fee
export const EMA_DYNAMIC_FEE_HOOK_ON_MAINNET =
  '0x0070a9c7ae1e77288797f951fe0eb3000d64c0c0';
export const EMA_DYNAMIC_FEE_HOOK_ON_BNB =
  '0x0a00b53df3053cdacb33805c59ec62fe77ffc0c0';
// zETH
export const ZETH_HOOK_ON_MAINNET =
  '0x347d15a81cd331cc7e92faf8b1431140f304b0c4';
// BurnRise
export const BURN_RISE_HOOK_ON_ROBINHOOD =
  '0x1e9a5ed566669fde4d7d5fd48a2f077b41cea8cc';
// Ether Share
export const DIRECT_LAUNCH_HOOK_ON_ROBINHOOD =
  '0x41bf10238f14d0d244c3e520ed8a7d2540e6a044';
// HookPot
export const HOOK_POT_ON_ROBINHOOD =
  '0x2b90d9d9be5279ca20ccf89ed537be26a805a0cc';
// Callpad fee hook (ROUTE-2920): constant 1% fee, own pool liquidity
export const CALLPAD_HOOK_ON_ROBINHOOD =
  '0x68a61d62372327f67d09c4877b10306c93e1a0cc';
// Liquidmint fee hook (ROUTE-2984): 30 s launch tax, then 1%, own liquidity
export const LIQUIDMINT_FEE_HOOK_ON_ROBINHOOD =
  '0x72a21ba458e1a1b191ac0c4e8eeebe1ea600a2cc';
// PrimeHash fee hook (ROUTE-2979): constant 3% fee, own pool liquidity
export const PRIME_HASH_HOOK_ON_MAINNET =
  '0x22fc32f6abf32ec820207dd6751a9334cee320cc';
// SwapAndSpray hook (ROUTE-3086): zero delta on empty hookData, own liquidity
export const SWAP_AND_SPRAY_HOOK_ON_BASE =
  '0xd5a632a1f24231847f3c0be6adecf209c1830044';
// YieldHook (ROUTE-3037, Yield Fields): ETH/YIELD fee-on-top tax in ETH, caps
// fixed by constants (buy base 5%, sell base 5%, sell cap 20%); one-shot launch
// buy tax 90% decaying to the base over 6h.
export const YIELD_FIELDS_HOOK_ON_ROBINHOOD =
  '0xb17f8f2028325be1ec3e2157e215c4107eae9fec';
export const ROUTING_DYNAMIC_FEE_HOOK_ON_ROBINHOOD =
  '0x75f2f994edee422bb1a4ae96d97ba9488d9728c0';
export const CREAFUN_POOL_FEE_HOOK_ON_ROBINHOOD =
  '0xe45a2cb0b9dbbbca5b883f8017d1ddfffded68cc';
export const SIGILLO_FEE_HOOK_ON_MAINNET =
  '0xc56914d2af31531da162606861be58dadbb400cc';
export const SIGILLO_FEE_HOOK_ON_ROBINHOOD =
  '0x561f40c103c0951902b89cd7408abf2d98ccc0cc';
export const QAT_SWAP_HOOK_ON_MAINNET =
  '0x85f7a7b290057720fc7a9196f0795d483af840cc';
export const ROBIN_VISTA_HOOK_ON_MAINNET =
  '0xc2988a37d611779ad34b561231ee33603d15a0cc';
export const TIMBERLINE_HOOK_ON_BASE =
  '0x0b7a2797af22345602b3af229157f15f22ae28cc';
export const ZBASE_HOOK_ON_BASE = '0x1c00593150c313197ba40bdadc89be9201a0baec';
export const QUANTHEREUM_HOOK_ON_MAINNET =
  '0x1a5c55752db5a33bd8d90a90a782c56d76bd2aec';
export const KALOS_LAUNCH_HOOK_ON_BASE =
  '0x9ab821df794d93f985bba88691684ec4234b65cf';
export const KALOS_LAUNCH_HOOK_ON_BNB = KALOS_LAUNCH_HOOK_ON_BASE;
export const KALOS_LAUNCH_HOOK_ON_ROBINHOOD = KALOS_LAUNCH_HOOK_ON_BASE;
export const KALOS_LAUNCH_HOOK_ON_ELYSIUM = KALOS_LAUNCH_HOOK_ON_BASE;
export const QUADRA_LAUNCH_HOOK_ON_BASE =
  '0x0d9ddcc907658e3c61318d0f979f978e600aa880';
export const UMIA_HOOK_V2_ON_BASE =
  '0xbea11b032bfb6d7e20b9fd975c0211ad81a03a80';
export const UMIA_HOOK_V2_ON_ROBINHOOD = UMIA_HOOK_V2_ON_BASE;
export const PUFFOO_LAUNCH_HOOK_V2_2_ON_ROBINHOOD =
  '0xa756689838d9cb4f3131ce33a5802dca5be6e8cc';
export const PUFFOO_LAUNCH_HOOK_V2_3_ON_ROBINHOOD =
  '0xe3ecb4456085e7f0f3dfdfd77fc04f32667968cc';
export const PUFFOO_LAUNCH_HOOK_V2_3_ON_BASE =
  '0x89642ee624dd96bc459cee9cde5f025006ef28cc';
export const PUFFOO_LAUNCH_HOOK_V2_4_ON_BASE =
  '0x3e7bd316aa66148cbe9293a0117acea3f00e28cc';
export const PUFFOO_LAUNCH_HOOK_V2_4_USDC_ON_BASE =
  '0xf06c0fbed4037292b5eb4bf83002c160b41228cc';
export const PUFFOO_LAUNCH_HOOK_V2_4_ON_ROBINHOOD =
  '0x7e43b647c7fa6561157e59b0f183d975a03368cc';
export const PUFFOO_LAUNCH_HOOK_V2_3_USDG_ON_ROBINHOOD =
  '0xb75cad12f4ab1f629f0c8db6008fedd4222528cc';
export const GOTON_V4_HOOK_ON_ARC =
  '0x02c618481f48159aa40c7d081b387056d0df20cc';
export const GOTON_V4_HOOK_ON_ELYSIUM =
  '0x0beebd2ff17c13943cb33a0249f7ae357786e0cc';
export const ROUTING_DYNAMIC_FEE_HOOK_V2_ON_ROBINHOOD =
  '0xd31c5bc9429f28cc8ed3ad7c6c9ffe8912c028c0';
export const TIDEWELL_LAUNCH_HOOK_ON_ROBINHOOD =
  '0xf01b8d7f55729231b403a38bafb73421ee2daacc';
export const FAIRFLOW_HOOK_ON_ROBINHOOD =
  '0x82b7181201efdde2a352ca5cb5f802a2b674c5c5';
export const BACKED_FUND_FEE_HOOK_V2_ON_BASE =
  '0x87c59d86b2cc7396beab4c962d807eeaea0e1dcd';
export const AEON_DAILY_WINDOW_GATE_HOOK_ON_BASE =
  '0x752b180116f5110dcbea9564a43acbef82ebc080';
export const AEON_MARKET_HOURS_GATE_HOOK_ON_BASE =
  '0x82086452fe75cb217f44cf8c33af638bf9018080';
export const AEON_DYNAMIC_FEE_HOOK_ON_BASE =
  '0x723b16ef13a1b9a2bd63238bec47cdf1d4a010c4';
export const FAIRFLOW_HOOK_ON_MAINNET =
  '0x138e938cc8e676ab1c3412b051e788db8a2705c5';
// POOLZ
export const POOLZ_FEE_HOOK_ON_ROBINHOOD =
  '0x4d51f3c2be02329c3270ce32ce1b38bd7fc620cc';
// Up Only
export const UP_ONLY_CLASSIC_HOOK_ON_ROBINHOOD =
  '0x072b0542e60ba7b317c2a895f4870521624520cc';
// Helm
export const HELM_FEE_HOOK_ON_ROBINHOOD =
  '0xa607e4dde59e382e3dca27b183d6d0dee109e088';
// Stray Society
export const STRAY_FEE_HOOK_ON_ROBINHOOD =
  '0xd0849fb0c69c7ace0af96cdafd6d3a27ee0890cc';
// Pact launchpad
export const PACT_HOOK_ON_ROBINHOOD =
  '0x12c864a64f812bfade4e0b1d95ec18daa45a2acc';
export const UNI_HOOKS_SHARED_ON_MAINNET =
  '0x6e67da46312092703a7f79c3093550fb11a42acc';
export const UNI_HOOKS_SHARED_ON_BASE =
  '0x091b87307469a12a70fe093678b0c9fb4db1eacc';
export const UNI_HOOKS_SHARED_ON_ARBITRUM =
  '0x79137cc216eefcc442a7ce6d0b74db81bbb16acc';
export const UNI_HOOKS_SHARED_ON_UNICHAIN =
  '0x50b41d21564752c55ff3c5b68966314fec77aacc';
export const UNI_HOOKS_SHARED_ON_ROBINHOOD =
  '0xda2ddce29f58b8e267dd20098463c8ae100aeacc';
export const UNI_HOOKS_SHARED_ON_BNB =
  '0xd62a1b68e8ca808441d2ebb4b5e6f79a7572aacc';
export const ASYMMETRIC_FEE_100BP_30BP_ON_MAINNET =
  '0x769fae66c90e506d42fce7a837b6a91998c19080';
export const ASYMMETRIC_FEE_30BP_100BP_ON_MAINNET =
  '0x2b3d9affbb061e1f43ac5c3fe67b909c26919080';
export const ASYMMETRIC_FEE_300BP_100BP_ON_MAINNET =
  '0x94b38ae9efeaa84e50cd715e51fec60114e11080';
export const ASYMMETRIC_FEE_100BP_300BP_ON_MAINNET =
  '0x8d114c4e5f878c46827db9c139585377a3009080';
export const ASTRA_HOOK_ON_MAINNET =
  '0xaefba1fd93a5469ea0ce2352ec161ca0b1d1e0cc';
export const VOLATILITY_GUARD_HOOK_V8_ON_MAINNET =
  '0xc971d348357bdd36fc444045ba96e9494a3970cc';
export const FLOOR_HOOK_CL_2_ON_ARC =
  '0xcacafe72fd39938c92a734b31dc68a2b024448ec';
export const HOOKS_ADDRESSES_ALLOWLIST: Partial<
  Record<ChainId, Array<string>>
> &
  Record<number, Array<string>> = {
  [ChainId.MAINNET]: [
    UNI_HOOKS_SHARED_ON_MAINNET,
    EMA_DYNAMIC_FEE_HOOK_ON_MAINNET,
    ZETH_HOOK_ON_MAINNET,
    SIGILLO_FEE_HOOK_ON_MAINNET,
    QAT_SWAP_HOOK_ON_MAINNET,
    ROBIN_VISTA_HOOK_ON_MAINNET,
    QUANTHEREUM_HOOK_ON_MAINNET,
    FAIRFLOW_HOOK_ON_MAINNET,
    CURVE_STABLE_NG_AGGREGATOR_ON_MAINNET,
    IMDO_HOOK_ON_MAINNET,
    PANGEA_FEE_HOOK_V2_ON_MAINNET,
    STANDARD_LAUNCH_HOOK_ON_MAINNET,
    PANGEA_FEE_HOOK_ON_MAINNET,
    PANGEA_FEE_HOOK_2_ON_MAINNET,
    IMPEPE_FEE_HOOK_ON_MAINNET,
    EPHEMERAL_HOOK_ON_MAINNET,
    DIRECT_ANY_HOOK_ON_MAINNET,
    CUBIT_HOOK_ON_MAINNET,
    PACKED_FEE_HOOK_V2_ON_MAINNET,
    LAUNCH_TAX_HOOK_ON_MAINNET,
    FCS_PRIMARY_HOOK_ON_MAINNET,
    BASEDBID_HOOK_ON_MAINNET,
    PACKED_FEE_HOOK_ON_MAINNET,
    PACKED_FEE_HOOK_V3_ON_MAINNET,
    PACKED_SNIPE_HOOK_ON_MAINNET,
    LAUNCH_HOOK_ON_MAINNET,
    FLETH_HOOK_ON_MAINNET,
    KLIK_LABS_HOOK_ON_MAINNET,
    ASCNT_SIM_HOOK_ON_MAINNET,
    ADDRESS_ZERO,
    WETH_HOOKS_ADDRESS_ON_MAINNET,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_MAINNET,
    TAMA_DYNAMIC_FEE_HOOK_ON_MAINNET,
    MIGRATOR_HOOK_NFD_BIC_ON_MAINNET,
    DEAD_PIZZA_LP_HOOK_ON_MAINNET,
    DRAGONX_HOOK_ON_MAINNET,
    TOKENWORKS_HOOK_ON_MAINNET_4,
    TOKENWORKS_HOOK_ON_MAINNET_5,
    TOKENWORKS_HOOK_ON_MAINNET_6,
    STRATEGICRESERVE_HOOK_ON_MAINNET,
    ENS_WHEEL_HOOK_ON_MAINNET,
    ASTERIX_HOOK_ADDRESS_ON_MAINNET,
    ACTION_HOOK_ON_MAINNET,
    M0_ALLOWLIST_HOOKS_ADDRESS_ON_MAINNET,
    M0_TICK_RANGE_HOOKS_ADDRESS_ON_MAINNET,
    RING_FEW_ETH_HOOK_ON_MAINNET,
    RING_FEW_UNI_HOOK_ON_MAINNET,
    RING_FEW_WBTC_HOOK_ON_MAINNET,
    RING_FEW_CBBTC_HOOK_ON_MAINNET,
    RING_FEW_USDC_HOOK_ON_MAINNET,
    RING_FEW_USDT_HOOK_ON_MAINNET,
    RING_FEW_DAI_HOOK_ON_MAINNET,
    RING_FEW_WEETH_HOOK_ON_MAINNET,
    RING_FEW_WSTETH_HOOK_ON_MAINNET,
    RING_FEW_V2_DIRECT_ROUTING_HOOK_ON_MAINNET,
    MEME_STRATEGY_HOOK_ON_MAINNET,
    TOKEN_FLOW_TAX_HOOK_ON_MAINNET,
    ARRAKIS_PRIVATE_HOOK_ON_MAINNET,
    ARRAKIS_PRIVATE_HOOK_V2,
    CUSTOM_FEE_MEV_PROTECTION_HOOK_ON_MAINNET,
    BVCC_DYNAMIC_FEE_HOOK_ON_MAINNET,
    AZTEC_HOOK_ADDRESS_ON_MAINNET,
    TETRIS_CUSTOM_DYNAMIC_FEE_HOOK_ON_MAINNET,
    AUTO_LIQUIDITY_GENERATOR_HOOK_ON_MAINNET,
    ENS_WHEEL_HOOK_ON_MAINNET_2,
    UPEG_HOOK_ON_MAINNET,
    ETIM_TAX_HOOK_ON_MAINNET,
    ASH_HOOK_ON_MAINNET,
    LIVO_SWAP_HOOK_ON_MAINNET,
    LIVO_SWAP_HOOK_V2_ON_MAINNET,
    LIVO_SWAP_HOOK_V3_ON_MAINNET,
    UNIAGENT_V4_HOOK_ON_MAINNET,
    AEGIS_ENGINE_ON_MAINNET,
    TTTHOOK_ON_MAINNET,
    JRNY_HOOK_ON_MAINNET,
    AEGIS_DFM_ON_MAINNET,
    ONCHAIN_RAID_ON_MAINNET,
    DEPLOYERTAXHOOK_ON_MAINNET,
    TOKENWORKS_HOOK_ON_MAINNET_2,
    TOKENWORKS_HOOK_ON_MAINNET_3,
    BACKGEOORACLE_ON_MAINNET,
    JRNY_HOOK_V2_ON_MAINNET,
    ETIMTAXHOOK_V2_ON_MAINNET,
    PAMHOOK_ON_MAINNET,
    TAXHOOK_ON_MAINNET,
    VORTEXHOOK_ON_MAINNET,
    DIAMONDHANDSHOOK_ON_MAINNET,
    LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
    LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
    USDD_PSM_HOOK_ON_MAINNET,
    DUALPOOL_HOOK_ON_MAINNET,
    LOOPER_ORIGIN_ARM_HOOK_ON_MAINNET,
    FWATOKENHOOK_ON_MAINNET,
    PRICE_IMPACT_DYNAMIC_FEE_HOOK_ON_MAINNET,
    NFTX_V4_HOOK_ON_MAINNET,
    NFTX_FLEX_HOOK_ON_MAINNET,
    NFTX_V4_HOOK_ON_MAINNET_2,
    FLAUNCH_POSITION_MANAGER_ON_MAINNET,
    FLAUNCH_ANY_POSITION_MANAGER_ON_MAINNET,
    FLAUNCH_POSITION_MANAGER_V1_6_ON_MAINNET,
    FWATOKENHOOK_ON_MAINNET_2,
    PROGRAMMABLE_CLASSIC_FEE_HOOK_ON_MAINNET,
    PROGRAMMABLE_STOCK_PAIRED_FEE_HOOK_ON_MAINNET,
    BALLISTIC_FEE_HOOK_V3_ON_MAINNET,
    ETORO_TOKENIZED_EQUITIES_RFQ_ON_MAINNET,
    BALLISTIC_FEE_HOOK_V1_ON_MAINNET,
    SWING_HOOK_ON_MAINNET,
    FORGE_HOOK_ON_MAINNET,
    DOPPLER_HOOK_INITIALIZER_ON_MAINNET,
    GUIDESTAR_STABLE_STABLE_HOOK_ON_MAINNET,
    VOLATILE_PAIR_HOOK_ON_MAINNET,
    FEW_V4_SHELL_HOOK_ON_MAINNET,
    FEW_V4_SHELL_HOOK_ON_MAINNET_2,
    FEW_V4_SHELL_HOOK_ON_MAINNET_3,
    OHMVAULT_HOOK_ON_MAINNET,
    MANUMISSION_HOOK_ON_MAINNET,
    SPIRAL_HOOK_V3_ON_MAINNET,
    SINGLETON_FLOOR_HOOK_ON_MAINNET,
    PANGEA_MULTICHAIN_HOOK_ON_MAINNET,
    PARE_PT_POOL_HOOK_ON_MAINNET,
    FEW_V2_SHELL_HOOK_ON_MAINNET,
    HIPPOCAMPUS_HOOK_ON_MAINNET,
    BURR_ORACLE_HOOK_ON_MAINNET,
    SKYLINE_HOOK_ON_MAINNET,
    OLYTAX_HOOK_ON_MAINNET,
    OG_CLUB_HOOK_ON_MAINNET,
    CHANGING_FEE_HOOK_ON_MAINNET,
    FEW_V2_SHELL_HOOK_ON_MAINNET_2,
    ACCUMULATION_HOOK_ON_MAINNET,
    SELL_ONLY_HOOK_ON_MAINNET,
    IMDUEL_HOOK_ON_MAINNET,
    COLLECTION_HOOK_ON_MAINNET,
    PROTO_HOOK_ON_MAINNET,
    POOL_AGL_HOOK,
    ASYMMETRIC_FEE_100BP_30BP_ON_MAINNET,
    ASYMMETRIC_FEE_30BP_100BP_ON_MAINNET,
    ASYMMETRIC_FEE_300BP_100BP_ON_MAINNET,
    ASYMMETRIC_FEE_100BP_300BP_ON_MAINNET,
    ASTRA_HOOK_ON_MAINNET,
    VOLATILITY_GUARD_HOOK_V8_ON_MAINNET,
    STUUS_MIN_BUY_HOOK_ON_MAINNET,
    BANKR_LAUNCH_HOOK,
    PRIME_HASH_HOOK_ON_MAINNET,
    ...(AGG_HOOKS_REVERSE_LOOKUP.get(ChainId.MAINNET)?.keys() ?? []),
  ],
  [ChainId.GOERLI]: [ADDRESS_ZERO],
  [ChainId.SEPOLIA]: [ADDRESS_ZERO, GRO_PERMISSIONED_HOOK_ON_SEPOLIA],
  [ChainId.OPTIMISM]: [
    ADDRESS_ZERO,
    AERO_SLIPSTREAM_AGGREGATOR_ON_OPTIMISM,
    WOO_PPV2_AGGREGATOR_ON_OPTIMISM,
    WOO_PPV2_AGGREGATOR_V2_ON_OPTIMISM,
    ARRAKIS_PRIVATE_HOOK_V2,
    WETH_HOOKS_ADDRESS_ON_OP_MAINNET,
    FINDEX_HOOK_ON_OPTIMISM,
    FINDEX_HOOK_V2_ON_OPTIMISM,
    DYNAMIC_VOLUME_HOOK_ON_OPTIMISM,
    AEGIS_DFM_ON_OPTIMISM,
    BACKGEOORACLE_ON_OPTIMISM,
    POOL_AGL_HOOK,
  ],
  [ChainId.OPTIMISM_GOERLI]: [ADDRESS_ZERO],
  [ChainId.OPTIMISM_SEPOLIA]: [ADDRESS_ZERO],
  [ChainId.ARBITRUM_ONE]: [
    UNI_HOOKS_SHARED_ON_ARBITRUM,
    ALPHIX_HOOK_ON_ARBITRUM,
    ADDRESS_ZERO,
    FLETH_HOOK_ON_ARBITRUM,
    ARRAKIS_PRIVATE_HOOK_V2,
    SLIPPAGE_FEE_HOOK_ON_ARBITRUM,
    RHUBARB_FEE_HOOK_ON_ARBITRUM,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_ARBITRUM,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_ARBITRUM,
    WETH_HOOKS_ADDRESS_ON_ARBITRUM,
    LIMIT_ORDER_HOOKS_ADDRESS_ON_ARBITRUM,
    BVCC_DYNAMIC_FEE_HOOK_ON_ARBITRUM,
    ZOO_FINANCE_LNT_VATH_ATH_HOOKS_ADDRESS_ON_ARBITRUM,
    AEGIS_DFM_ON_ARBITRUM,
    BACKGEOORACLE_ON_ARBITRUM,
    THE_POOL_ON_ARBITRUM,
    NFTX_V4_HOOK_ON_ARBITRUM,
    FLAUNCH_ANYPOSM_VESTED_ON_ARBITRUM,
    FLAUNCH_POSITION_MANAGER_V1_6_ON_ARBITRUM,
    GUIDESTAR_STABLE_STABLE_HOOK_ON_ARBITRUM,
    BANKR_LAUNCH_HOOK,
    WOO_PPV2_AGGREGATOR_ON_ARBITRUM,
    WOO_PPV2_AGGREGATOR_V2_ON_ARBITRUM,
    WOOFI_AGGREGATOR_ON_ARBITRUM,
    POOL_AGL_HOOK,
  ],
  [ChainId.ARBITRUM_GOERLI]: [ADDRESS_ZERO],
  [ChainId.ARBITRUM_SEPOLIA]: [ADDRESS_ZERO],
  [ChainId.POLYGON]: [
    ADDRESS_ZERO,
    CHANGING_FEE_HOOK_ON_POLYGON,
    AEGIS_V1_1_ON_POLYGON,
    AEGIS_DFM_ON_POLYGON,
    FINDEX_HOOK_V2_ON_POLYGON,
    DODO_V2_AGGREGATOR_WBTC_USDC_ON_POLYGON,
    DODO_V2_AGGREGATOR_USDCE_WETH_ON_POLYGON,
    WOO_PPV2_AGGREGATOR_ON_POLYGON,
    WOO_PPV2_AGGREGATOR_V2_ON_POLYGON,
    POOL_AGL_HOOK,
  ],
  [ChainId.POLYGON_MUMBAI]: [ADDRESS_ZERO],
  [ChainId.CELO]: [ADDRESS_ZERO, AEGIS_DFM_ON_CELO, POOL_AGL_HOOK],
  [ChainId.CELO_ALFAJORES]: [ADDRESS_ZERO],
  [ChainId.GNOSIS]: [ADDRESS_ZERO],
  [ChainId.MOONBEAM]: [ADDRESS_ZERO],
  [ChainId.BNB]: [
    USDD_PSM_HOOK_ON_BNB,
    UNI_HOOKS_SHARED_ON_BNB,
    PANGEA_FEE_HOOK_V2_ON_BNB,
    ADDRESS_ZERO,
    APEFUN_LAUNCH_FEE_HOOK_ON_BNB,
    BASEDBID_HOOK_ON_BNB,
    TAMA_DYNAMIC_FEE_HOOK_ON_BNB,
    RAMP_HOOK_ON_BNB,
    ARRAKIS_PRIVATE_HOOK_V2,
    BVCC_DYNAMIC_FEE_HOOK_ON_BSC,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BSC,
    FINDEX_HOOK_V2_ON_BNB,
    AEGIS_DFM_ON_BNB,
    BACKGEOORACLE_ON_BNB,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BSC_v2,
    ALPHA_HOOK_3PCT_ON_BNB,
    ALPHA_HOOK_2PCT_ON_BNB,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BNB,
    CLANKER_HOOK_DYNAMIC_FEE_V2_ON_BNB,
    SINGLETON_FLOOR_HOOK_ON_BNB,
    PANGEA_MULTICHAIN_HOOK_ON_BNB,
    EMA_DYNAMIC_FEE_HOOK_ON_BNB,
    KALOS_LAUNCH_HOOK_ON_BNB,
    BANKR_LAUNCH_HOOK,
    PANCAKE_V3_AGGREGATOR_ON_BNB,
    PANCAKE_V3_AGGREGATOR_BSTOCKS_ON_BNB,
    PANCAKE_V3_AGGREGATOR_W3_ON_BNB,
    WOOFI_AGGREGATOR_ON_BNB,
    POOL_AGL_HOOK,
  ],
  [ChainId.AVALANCHE]: [
    ADDRESS_ZERO,
    AEGIS_DFM_ON_AVALANCHE,
    LOOPER_LFJ_HOOK_ON_AVALANCHE,
    PHARAOH_V3_AGGREGATOR_ON_AVALANCHE,
    PHARAOH_LB_AGGREGATOR_ON_AVALANCHE,
    DODO_V2_AGGREGATOR_BTCB_USDC_ON_AVALANCHE,
    DODO_V2_AGGREGATOR_WETHE_USDC_ON_AVALANCHE,
    WOO_PPV2_AGGREGATOR_ON_AVALANCHE,
    WOOFI_AGGREGATOR_ON_AVALANCHE,
    POOL_AGL_HOOK,
  ],
  [ChainId.BASE_GOERLI]: [ADDRESS_ZERO],
  [ChainId.BASE_SEPOLIA]: [ADDRESS_ZERO],
  [ChainId.BASE]: [
    WFIATHOOK_ON_BASE,
    SWAP_TAX_HOOK_ON_BASE,
    SWAP_FEE_HOOK_ON_BASE,
    PANGEA_FEE_HOOK_V2_ON_BASE,
    UNI_HOOKS_SHARED_ON_BASE,
    TIMBERLINE_HOOK_ON_BASE,
    ZBASE_HOOK_ON_BASE,
    KALOS_LAUNCH_HOOK_ON_BASE,
    QUADRA_LAUNCH_HOOK_ON_BASE,
    UMIA_HOOK_V2_ON_BASE,
    PUFFOO_LAUNCH_HOOK_V2_3_ON_BASE,
    PUFFOO_LAUNCH_HOOK_V2_4_ON_BASE,
    PUFFOO_LAUNCH_HOOK_V2_4_USDC_ON_BASE,
    BACKED_FUND_FEE_HOOK_V2_ON_BASE,
    AEON_DAILY_WINDOW_GATE_HOOK_ON_BASE,
    AEON_MARKET_HOURS_GATE_HOOK_ON_BASE,
    AEON_DYNAMIC_FEE_HOOK_ON_BASE,
    POOL_AGL_HOOK,
    MEMESTOCK_HOOK_ON_BASE,
    BANKR_INDEX_HOOK_ON_BASE,
    AERO_V3_SLIPSTREAM_AGGREGATOR_ON_BASE,
    FLUID_DEX_T1_AGGREGATOR_ON_BASE,
    BANKR_LAUNCH_HOOK,
    FEE_HOOK_ON_BASE,
    MYSPHERE_LAUNCH_HOOK_ON_BASE,
    GRO_PERMISSIONED_HOOK_ON_BASE,
    SPARK_PSM3_HOOK_ON_BASE,
    FLAUNCH_POSITION_MANAGER_V1_6_ON_BASE,
    ENALEL_HOOK_ON_BASE,
    BASESTONK_ADVANCED_FEE_HOOK_V6_ON_BASE,
    MEMEFUN_HOOK_ON_BASE,
    MOTHERSHIP_LP_MANAGER_ON_BASE,
    KERB_FEE_HOOK_ON_BASE,
    TWIG_WRAP_HOOK_ON_BASE,
    TAMA_DYNAMIC_FEE_HOOK_ON_BASE,
    BASEDBID_HOOK_ON_BASE,
    BASESTONK_ADVANCED_FEE_HOOK_V6B_ON_BASE,
    AEGIS_ENGINE_ON_BASE,
    STOBOX_FEE_HOOK_ON_BASE,
    FLASH_HOOK_V3_ON_BASE,
    DYNAMIC_STABLE_FEE_HOOK_ON_BASE,
    ADVANCED_FEE_HOOK_ON_BASE,
    BRUNO_HOOK_STATIC_FEE_V2_ON_BASE,
    ADVANCED_FEE_HOOK_B20_ON_BASE,
    RAMP_HOOK_ON_BASE,
    ADVANCED_FEE_HOOK_V3_ON_BASE,
    ADVANCED_FEE_HOOK_V6_ON_BASE,
    LAUNCH_HOOK_3_ON_BASE,
    ADDRESS_ZERO,
    ZORA_V4_COIN_HOOK_ON_BASE,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BASE,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_2,
    CORNERS_HOOK_STATIC_FEE_ON_BASE,
    CORNERS_HOOK_STATIC_FEE_ON_BASE_2,
    BERYL_PAD_HOOK_STATIC_FEE_V2_ON_BASE,
    DOPPLER_HOOK_INITIALIZER_ON_BASE,
    DYNAMIC_FEE_HOOK_V2_ON_BASE,
    ZORA_V4_COIN_HOOK_ON_BASE_2,
    ZORA_V4_COIN_HOOK_ON_BASE_3,
    ZORA_V4_COIN_HOOK_ON_BASE_4,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_3,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_4,
    CLANKER_HOOK_STATIC_FEE_V2_ON_BASE_5,
    CLANKER_HOOK_DYNAMIC_FEE_V2_ON_BASE,
    TUPLE_ORACLE_HOOK_ON_BASE,
    TAX_HOOK_ON_BASE,
    FORGE_HOOK_ON_BASE,
    FLAUNCH_POSM_V1_ON_BASE,
    FLAUNCH_POSM_V2_ON_BASE,
    FLAUNCH_POSM_V3_ON_BASE,
    FLAUNCH_POSM_V4_ON_BASE,
    FLAUNCH_ANYPOSM_V1_ON_BASE,
    FLAUNCH_ANYPOSM_VESTED_ON_BASE,
    ETH_FLETH_AUTO_WRAP_HOOKS_ADDRESS_ON_BASE,
    GRADUATION_HOOKS_ADDRESS_ON_BASE,
    TWAMM_HOOKS_ADDRESS_ON_BASE,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BASE,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BASE,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_BASE_v2,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_BASE_v2,
    WETH_HOOKS_ADDRESS_ON_BASE,
    DOPPLER_HOOKS_ADDRESS_ON_BASE_V2,
    DOPPLER_HOOKS_ADDRESS_ON_BASE_V3,
    LIMIT_ORDER_HOOKS_ADDRESS_ON_BASE,
    ZORA_CREATOR_HOOK_ON_BASE_v1,
    ZORA_CREATOR_HOOK_ON_BASE_v1_0_0_1,
    ZORA_CREATOR_HOOK_ON_BASE_v1_1_1,
    ZORA_CREATOR_HOOK_ON_BASE_v1_1_1_1,
    ZORA_CREATOR_HOOK_ON_BASE_v1_1_2,
    ZORA_CREATOR_HOOK_ON_BASE_v2_2,
    ZORA_CREATOR_HOOK_ON_BASE_v2_2_1,
    ZORA_POST_HOOK_ON_BASE_v1,
    ZORA_POST_HOOK_ON_BASE_v1_0_0_1,
    ZORA_POST_HOOK_ON_BASE_v1_0_0_2,
    ZORA_POST_HOOK_ON_BASE_v1_1_1,
    ZORA_POST_HOOK_ON_BASE_v1_1_1_1,
    ZORA_POST_HOOK_ON_BASE_v1_1_2,
    ZORA_POST_HOOK_ON_BASE_v2_2,
    ZORA_POST_HOOK_ON_BASE_v2_2_1,
    ZORA_POST_HOOK_ON_BASE_v2_3_0,
    ZORA_POST_HOOK_ON_BASE_v2_4_0,
    FEY_ON_BASE,
    PUBHOUSE_HOOK_ON_BASE,
    DELI_HOOK_ADDRESS_ON_BASE,
    DELI_HOOK_CONSTANT_PRODUCT_ON_BASE,
    AQUINAS_HOOK_ADDRESS_ON_BASE,
    AQUINAS_HOOK_ADDRESS_ON_BASE_2,
    SUPERSTRATEGY_HOOK_ON_BASE,
    SIMPLE_SELL_TAX_HOOK_ON_BASE,
    WASSBLASTER_HOOK_ON_BASE,
    BVCC_DYNAMIC_FEE_HOOK_ON_BASE,
    AEGIS_V3,
    FARSTR_HOOKS_ADDRESS_ON_BASE,
    ARTACLE_INDEX_TOKEN_HOOK_ON_BASE,
    GPO_HOOKS,
    GPX_HOOKS,
    ARRAKIS_PRIVATE_HOOK_ON_BASE,
    ARRAKIS_PRIVATE_HOOK_V2,
    BASEMEME_HOOK_ADDRESS_ON_BASE,
    AI_PROTOCOL_SWAP_FEE_HOOK_V1_ON_BASE,
    LIQUID_LAUNCH_HOOK_ON_BASE,
    BVCC_DYNAMIC_FEE_HOOK_ON_BASE,
    CLAUNCH_HOOK_ON_BASE,
    SEEDIFY_SPARK_HOOK_ON_BASE,
    ANSTROM_HOOK_ON_BASE,
    ADAPTIVE_BURN_HOOK_ON_BASE,
    DRXGAI_HOOK_ON_BASE,
    INT_FEE_HOOK_ON_BASE,
    ALPHIX_LVR_FEE_HOOK_ON_BASE,
    ANGSTROM_L2_HOOK_1_ON_BASE,
    ANGSTROM_L2_HOOK_2_ON_BASE,
    LIQUID_PROTOCOL_HOOK_ON_BASE,
    LIQUID_PROTOCOL_HOOK_STATIC_ON_BASE,
    TOKENS_FUN_ON_BASE,
    TOKENS_FUN_2_ON_BASE,
    TOKENS_FUN_3_ON_BASE,
    TOKENS_FUN_4_ON_BASE,
    MEV_X_HOMELANDER_ON_BASE,
    JANPU_STATIC_FEE_V2_ON_BASE,
    JANPU_HOOK_DYNAMIC_FEE_V2_ON_BASE,
    A51PEG_HOOK_ON_BASE,
    AEGIS_DFM_ON_BASE,
    SNAPBACK_PROTOCOL_ON_BASE,
    BACKGEOORACLE_ON_BASE,
    SUPER_STRATEGY_ON_BASE,
    SUPER_STRATEGY_V2_ON_BASE,
    SUPER_STRATEGY_V3_ON_BASE,
    SETHHOOK_ON_BASE,
    BONKER_DYNAMIC_FEE_HOOK_ON_BASE,
    BONKER_STATIC_FEE_HOOK_ON_BASE,
    URULAUNCH_HOOK_ON_BASE,
    BURN_ON_SWAP_HOOK_ON_BASE,
    STOCKIFY_FEE_HOOK_ON_BASE,
    ZNS_HOOK_STATIC_FEE_ON_BASE,
    LAUNCH_HOOK_ON_BASE,
    VVVEITY_FEE_HOOK_V2_ON_BASE,
    LAUNCH_HOOK_2_ON_BASE,
    V4RCADE_FEE_HOOK_ON_BASE,
    REVERT_STABLE_SWAP_HOOK_ON_BASE,
    STONK_HOOK_ON_BASE,
    SLIPSTREAM_AGG_HOOK_ON_BASE,
    AERODROME_CLASSIC_AGGREGATOR_ON_BASE,
    AERODROME_CLASSIC_AGGREGATOR_V2_ON_BASE,
    FOUNTAIN_URM_HOOK_ON_BASE,
    WOOFI_AGGREGATOR_ON_BASE,
    WOO_PPV2_AGGREGATOR_ON_BASE,
    PROPAMM_AGGREGATOR_ON_BASE,
    B20_HOOK_ON_BASE,
    LAUNCH_HOOK_4_ON_BASE,
    LEVERAGED_LIQUIDITY_HOOK_ON_BASE,
    LEVERAGED_LIQUIDITY_JIT_HOOK_ON_BASE,
    FLASH_V2_HOOK_ON_BASE,
    SINGLETON_FLOOR_HOOK_ON_BASE,
    PANGEA_MULTICHAIN_HOOK_ON_BASE,
    NFTX_V4_HOOK_ON_BASE,
    BACKED_FUND_FEE_HOOK_ON_BASE,
    BITNA_HOOK_ON_BASE,
    CHANGING_FEE_HOOK_ON_BASE,
    FLASH_V3_HOOK_ON_BASE,
    REFERRAL_COIN_HOOK_ON_BASE,
    FLASH_PERPS_V5_HOOK_ON_BASE,
    APEFUN_LAUNCH_FEE_HOOK_ON_BASE,
    TAX_HOOK_V2_ON_BASE,
    SWAP_AND_SPRAY_HOOK_ON_BASE,
    ...(AGG_HOOKS_REVERSE_LOOKUP.get(ChainId.BASE)?.keys() ?? []),
  ],
  [ChainId.ZORA]: [ADDRESS_ZERO, AEGIS_DFM_ON_ZORA],
  [ChainId.ZORA_SEPOLIA]: [ADDRESS_ZERO],
  [ChainId.ROOTSTOCK]: [ADDRESS_ZERO],
  [ChainId.ZKSYNC]: [ADDRESS_ZERO],
  [ChainId.WORLDCHAIN]: [ADDRESS_ZERO, AEGIS_DFM_ON_WORLDCHAIN],
  [ChainId.UNICHAIN_SEPOLIA]: [ADDRESS_ZERO],
  [ChainId.UNICHAIN]: [
    UNI_HOOKS_SHARED_ON_UNICHAIN,
    TAMA_DYNAMIC_FEE_HOOK_ON_UNICHAIN,
    ADDRESS_ZERO,
    FLETH_HOOK_ON_UNICHAIN,
    RENZO_ON_UNICHAIN,
    AEGIS_ON_UNICHAIN_V1,
    AEGIS_ON_UNICHAIN_V2,
    AEGIS_V3,
    WETH_HOOKS_ADDRESS_ON_UNICHAIN,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_UNICHAIN,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_UNICHAIN,
    LIMIT_ORDER_HOOKS_ADDRESS_ON_UNICHAIN,
    PANOPTIC_ORACLE_HOOK_ON_UNICHAIN,
    UNIDERP_HOOK_ON_UNICHAIN,
    UNIVERSAL_HOOK_ON_UNICHAIN,
    AEGIS_DFM_ON_UNICHAIN,
    BACKGEOORACLE_ON_UNICHAIN,
    DEVIATION_FEE_HOOK_ON_UNICHAIN,
  ],
  [ChainId.MONAD_TESTNET]: [ADDRESS_ZERO],
  [ChainId.MONAD]: [
    ADDRESS_ZERO,
    TAMA_DYNAMIC_FEE_HOOK_ON_MONAD,
    LONGER_HOOK_ON_MONAD,
    WETH_HOOKS_ADDRESS_ON_MONAD,
    DOPPLER_HOOKS_ADDRESS_ON_MONAD,
    AEGIS_ENGINE_ON_MONAD,
    ...XSTOCK_WRAP_HOOK_ADDRESSES_ON_MONAD,
  ],
  [ChainId.SONEIUM]: [ADDRESS_ZERO, AEGIS_DFM_ON_SONEIUM],
  [ChainId.XLAYER]: [
    ADDRESS_ZERO,
    TAMA_DYNAMIC_FEE_HOOK_ON_XLAYER,
    ARRAKIS_PRIVATE_HOOK_V2,
    AEGIS_DFM_ON_XLAYER,
    SIZE_MEME_HOOK_ON_XLAYER,
    OK_MEME_TAX_HOOK_ON_XLAYER,
    XHOOK_LAUNCH_HOOK_ON_XLAYER,
    GUIDESTAR_STABLE_STABLE_HOOK_ON_XLAYER,
  ],
  [ChainId.LINEA]: [ADDRESS_ZERO],
  [ChainId.MEGAETH]: [ADDRESS_ZERO],
  [ChainId.ROBINHOOD]: [
    POOLZ_FEE_HOOK_ON_ROBINHOOD,
    UP_ONLY_CLASSIC_HOOK_ON_ROBINHOOD,
    HELM_FEE_HOOK_ON_ROBINHOOD,
    STRAY_FEE_HOOK_ON_ROBINHOOD,
    PACT_HOOK_ON_ROBINHOOD,
    BIN_HOOK_V2_ON_ROBINHOOD,
    SINJOH_PREFERRED_HOOK_ON_ROBINHOOD,
    CETH_FEE_HOOK_ON_ROBINHOOD,
    BURN_RISE_HOOK_ON_ROBINHOOD,
    DIRECT_LAUNCH_HOOK_ON_ROBINHOOD,
    HOOK_POT_ON_ROBINHOOD,
    CALLPAD_HOOK_ON_ROBINHOOD,
    LIQUIDMINT_FEE_HOOK_ON_ROBINHOOD,
    YIELD_FIELDS_HOOK_ON_ROBINHOOD,
    ROUTING_DYNAMIC_FEE_HOOK_ON_ROBINHOOD,
    CREAFUN_POOL_FEE_HOOK_ON_ROBINHOOD,
    SIGILLO_FEE_HOOK_ON_ROBINHOOD,
    KALOS_LAUNCH_HOOK_ON_ROBINHOOD,
    UMIA_HOOK_V2_ON_ROBINHOOD,
    PUFFOO_LAUNCH_HOOK_V2_2_ON_ROBINHOOD,
    PUFFOO_LAUNCH_HOOK_V2_3_ON_ROBINHOOD,
    PUFFOO_LAUNCH_HOOK_V2_4_ON_ROBINHOOD,
    PUFFOO_LAUNCH_HOOK_V2_3_USDG_ON_ROBINHOOD,
    ROUTING_DYNAMIC_FEE_HOOK_V2_ON_ROBINHOOD,
    TIDEWELL_LAUNCH_HOOK_ON_ROBINHOOD,
    FAIRFLOW_HOOK_ON_ROBINHOOD,
    INCOME_MARKET_HOOK_1000_ON_ROBINHOOD,
    SOVRN_HOOK_ON_ROBINHOOD,
    UP_ONLY_HOOK_ON_ROBINHOOD,
    PANGEA_FEE_HOOK_V2_ON_ROBINHOOD,
    UNI_HOOKS_SHARED_ON_ROBINHOOD,
    RAVENHOOD_HOOK_ON_ROBINHOOD,
    GREENWODE_HOOK_V2_ON_ROBINHOOD,
    ZEALZ_FAIR_LAUNCH_HOOK_ON_ROBINHOOD,
    MEME_HOOK_V4_ON_ROBINHOOD,
    APEFUN_LAUNCH_FEE_HOOK_ON_ROBINHOOD,
    CREORA_GRADUATION_HOOK_ON_ROBINHOOD,
    STOCKMON_DNA_HOOK_ON_ROBINHOOD,
    REBATE_PAD_HOOK_ON_ROBINHOOD,
    FOBO_HOOK_ON_ROBINHOOD,
    STABLE_PAIR_HOOK_ON_ROBINHOOD,
    VOLATILE_PAIR_HOOK_ON_ROBINHOOD,
    PRL_USDG_FEE_HOOK_ON_ROBINHOOD,
    V4RCADE_FEE_HOOK_ON_ROBINHOOD_2,
    STATICS_SWAP_FEE_HOOK_ON_ROBINHOOD,
    STANDARD_SESSION_FEE_HOOK_ON_ROBINHOOD,
    STANDARD_LAUNCH_HOOK_ON_ROBINHOOD,
    FARMERS_FEE_HOOK_ON_ROBINHOOD,
    FARMERS_FEE_HOOK_2_ON_ROBINHOOD,
    PROOF_LAUNCH_HOOK_ON_ROBINHOOD,
    ALWAYS_QUOTE_FEE_HOOK_ON_ROBINHOOD,
    ROBINHOOD_NATIVE_FEE_HOOK_V1_ON_ROBINHOOD,
    BEERS_DAMES_BURN_HOOK_ON_ROBINHOOD,
    HEGG_V4_TAX_HOOK_ON_ROBINHOOD,
    DUCAT_ORACLE_HOOK_ON_ROBINHOOD,
    REIN_HOOK_ON_ROBINHOOD,
    SACRED_CAT_LAUNCH_HOOK_ON_ROBINHOOD,
    HOODS_TAX_HOOK_ON_ROBINHOOD,
    OURS_MEME_HOOK_ON_ROBINHOOD,
    REALM_HOOK_ANY_PAIR_ON_ROBINHOOD,
    BASEDBID_HOOK_ON_ROBINHOOD,
    MOFO_HOOK_ON_ROBINHOOD,
    PACKED_TAX_HOOK_ON_ROBINHOOD,
    PACKED_TAX_HOOK_REWARD_ON_ROBINHOOD,
    PACKED_TAX_HOOK_REWARD_2_ON_ROBINHOOD,
    ADDRESS_ZERO,
    FLETH_HOOK_ON_ROBINHOOD,
    AEGIS_ENGINE_ON_ROBINHOOD,
    STONK_HOOK_V3_ON_ROBINHOOD,
    NULL_TREASURY_FEE_HOOK_ON_ROBINHOOD,
    PAIRPAD_QUOTE_FEE_HOOK_ON_ROBINHOOD,
    MARLIN_DYNAMIC_FEE_HOOK_ON_ROBINHOOD,
    MARLIN_DYNAMIC_FEE_HOOK_V2_ON_ROBINHOOD,
    EVPLUSAI_HOOK_ON_ROBINHOOD,
    STAKD_ETH_FEE_HOOK_ON_ROBINHOOD,
    PULSE_V4_HOOK_ON_ROBINHOOD,
    BODKIN_FEE_HOOK_ON_ROBINHOOD,
    RIPPLES_LAUNCH_HOOK_ON_ROBINHOOD,
    SELL_TAX_HOOK_ON_ROBINHOOD,
    HEDGEFUN_HOOK_ON_ROBINHOOD,
    STANDARD_TAX_HOOK_ON_ROBINHOOD,
    NASDANK_FEE_HOOK_ON_ROBINHOOD,
    FOOL_HOOK_V2_ON_ROBINHOOD,
    NFTX_V4_HOOK_ON_ROBINHOOD,
    LAUNCHPAD_V4_HOOK_ON_ROBINHOOD,
    RAMP_HOOK_ON_ROBINHOOD,
    SAZARE_FAIR_LAUNCH_HOOK_ON_ROBINHOOD,
    ORE_HOOK_ON_ROBINHOOD,
    SUDOCAT_HOOK_ON_ROBINHOOD,
    INDEX_FEE_HOOK_V2_ON_ROBINHOOD,
    FAMILY_LAUNCH_HOOK_ON_ROBINHOOD,
    ENVY_NVDA_INDEX_FEE_HOOK_ON_ROBINHOOD,
    EQUITY_NVDA_INDEX_FEE_HOOK_ON_ROBINHOOD,
    DYNAMIC_FEE_REBALANCE_HOOK_ON_ROBINHOOD,
    BYTEMINE_DATA_FEE_HOOK_ON_ROBINHOOD,
    FLOCKFALL_DYNAMIC_FEE_HOOK_ON_ROBINHOOD,
    FLOWSTATE_C1_HOOK_ON_ROBINHOOD,
    VLADS_HOOK_ON_ROBINHOOD,
    SHROOM_HOOK_ON_ROBINHOOD,
    RH_MOS_FEE_HOOK_V2_ON_ROBINHOOD,
    FLOCK_STOCK_PAIR_HOOK_ON_ROBINHOOD,
    OUROBOROS_HOOK_ON_ROBINHOOD,
    LAUNCHPAD_HOOK_ON_ROBINHOOD,
    SEMI_HOOK_ON_ROBINHOOD,
    FIRE_HOOK_ON_ROBINHOOD,
    GUH_HOOK_ON_ROBINHOOD,
    PROGRAMMABLE_LAUNCH_FEE_HOOK_ON_ROBINHOOD,
    LAUNCH_HOOD_HOOK_ON_ROBINHOOD,
    RIGGLE_FEE_HOOK_ON_ROBINHOOD,
    LAUNCH_HOOK_2_ON_ROBINHOOD,
    LAUNCH_HOOK_3_ON_ROBINHOOD,
    ARRAKIS_PRIVATE_HOOK_V2,
    HOARD_FEE_HOOK_ON_ROBINHOOD,
    V4RCADE_FEE_HOOK_ON_ROBINHOOD,
    YIN_YANG_HOOK_ON_ROBINHOOD,
    FOUNDRY_HOOK_V4_R2E2_ON_ROBINHOOD,
    FOUNDRY_HOOK_V4_VARIABLE_ON_ROBINHOOD,
    INSTANT_HOOK_ON_ROBINHOOD,
    CLANKER_HOOK_STATIC_FEE_V2_ON_ROBINHOOD,
    PMAV_HOOK_ON_ROBINHOOD,
    PMAV_HOOK_ON_ROBINHOOD_2,
    PMAV_HOOK_ON_ROBINHOOD_3,
    PMAV_HOOK_QUOTED_ON_ROBINHOOD,
    FOUNDRY_HOOK_V4_R2E2_ON_ROBINHOOD_2,
    ZNS_HOOK_STATIC_FEE_ON_ROBINHOOD,
    FRIAR_TIER_HOOK_ON_ROBINHOOD,
    FRIAR_TIER_HOOK_ON_ROBINHOOD_2,
    FRIAR_HOOK_ON_ROBINHOOD,
    FACTORY_HOOK_ON_ROBINHOOD,
    AGEN_ENGINE_HOOK_V2_ON_ROBINHOOD,
    AGEN_ENGINE_HOOK_ON_ROBINHOOD,
    GLASS_BOX_HOOK_ON_ROBINHOOD,
    BAGS_V4_HOOK_ON_ROBINHOOD,
    MARBLE_POOL_HOOK_ON_ROBINHOOD,
    ETHICS_V4_FEE_MODE_V2_HOOK_ON_ROBINHOOD,
    COAT_FEE_HOOK_ON_ROBINHOOD,
    DOPPLER_HOOKS_ADDRESS_ON_ROBINHOOD,
    INDEX_FEE_HOOK_ON_ROBINHOOD,
    MR_SUCC_HOOK_ON_ROBINHOOD,
    DEEP_STATE_AGGREGATOR_HOOK_ON_ROBINHOOD,
    MORPHOGEN_HOOK_ON_ROBINHOOD,
    HOOKR_HOOK_ON_ROBINHOOD,
    LAUNCH_TAX_HOOK_ON_ROBINHOOD,
    HOOD10_HOOK_ON_ROBINHOOD,
    EQUIFOLD_DYNAMIC_FEE_HOOK_ON_ROBINHOOD,
    FRONTIER_HOOK_ON_ROBINHOOD,
    FRONTIER_HOOK_OLD_ON_ROBINHOOD,
    MARKET_SESSION_FEE_HOOK_ON_ROBINHOOD,
    PUMP_V4_STOCK_HOOK_ON_ROBINHOOD,
    ZIA_FEE_HOOK_ON_ROBINHOOD,
    PRINTER_HOOK_ON_ROBINHOOD,
    DTF_FEE_HOOK_ON_ROBINHOOD,
    WETH_RICK_FEE_HOOK_ON_ROBINHOOD,
    FABLES_ETH_USDG_HOOK_ON_ROBINHOOD,
    FABLES_NVDA_USDG_HOOK_ON_ROBINHOOD,
    FABLES_SPY_USDG_HOOK_ON_ROBINHOOD,
    FABLES_AAPL_USDG_HOOK_ON_ROBINHOOD,
    FABLES_TSLA_USDG_HOOK_ON_ROBINHOOD,
    FABLES_META_USDG_HOOK_ON_ROBINHOOD,
    FABLES_GOLD_USDG_HOOK_ON_ROBINHOOD,
    FABLES_NVDA_SPY_HOOK_ON_ROBINHOOD,
    FABLES_GLD_SPY_HOOK_ON_ROBINHOOD,
    MIGRATOR_MEME_HOOK_ON_ROBINHOOD,
    STONKFI_DAMPER_HOOK_ON_ROBINHOOD,
    STONK_BIRDS_FEE_HOOK_ON_ROBINHOOD,
    STONK_BIRDS_FEE_HOOK_V2_ON_ROBINHOOD,
    CASH_CAT_HOOK_V2_ON_ROBINHOOD,
    CREATOR_FEE_ANTI_SNIPE_HOOK_ON_ROBINHOOD,
    MONKEY_HOOK_ON_ROBINHOOD,
    PENSION_TAX_HOOK_ON_ROBINHOOD,
    CLANKER_STATIC_FEE_HOOKS_ADDRESS_ON_ROBINHOOD,
    CLANKER_DYNAMIC_FEE_HOOKS_ADDRESS_ON_ROBINHOOD,
    RIVERS_LAUNCH_HOOK_ON_ROBINHOOD,
    SHARES_HOOK_ON_ROBINHOOD,
    PLEB_INDEX_FEE_HOOK_ON_ROBINHOOD,
    LIVO_SWAP_HOOK_ON_ROBINHOOD,
    LIVO_SWAP_HOOK_ON_ROBINHOOD_2,
    LIVO_SWAP_HOOK_ON_ROBINHOOD_3,
    PUMP_V4_HOOK_ON_ROBINHOOD,
    MEME_ETF_PORTFOLIO_FEE_HOOK_ON_ROBINHOOD,
    ROB_FEE_HOOK_ON_ROBINHOOD,
    LITTLE_JOHN_BONDING_HOOK_ON_ROBINHOOD,
    LITTLE_JOHN_HOOK_ON_ROBINHOOD,
    RIVERS_LAUNCH_HOOK_V2_ON_ROBINHOOD,
    RIVERS_LAUNCH_HOOK_V3_ON_ROBINHOOD,
    STRATEGY_HOOK_ON_ROBINHOOD,
    STRATEGY_HOOK_ON_ROBINHOOD_2,
    BACKED_FEE_HOOK_ON_ROBINHOOD,
    KLIK_HOOK_ON_ROBINHOOD,
    FLAUNCH_POSM_ON_ROBINHOOD,
    FLAUNCH_POSM_ON_ROBINHOOD_2,
    FLAUNCH_POSITION_MANAGER_V1_6_ON_ROBINHOOD,
    RIVERS_LAUNCH_HOOK_V4_ON_ROBINHOOD,
    WICK_HOOK_ON_ROBINHOOD,
    LENDS_PROTOCOL_HOOK_ON_ROBINHOOD,
    EQUITY_LAUNCH_HOOK_ON_ROBINHOOD,
    HOODX_LAUNCH_FEE_HOOK_ON_ROBINHOOD,
    HOODX_FEE_HOOK_ON_ROBINHOOD,
    ROBINS_WORLD_LAUNCHPAD_HOOK_ON_ROBINHOOD,
    LAUNCH_HOOK_ON_ROBINHOOD,
    HOODS_HOOK_ON_ROBINHOOD,
    SPCX_STRATEGY_HOOK_ON_ROBINHOOD,
    URU_LAUNCH_HOOK_ON_ROBINHOOD,
    MIKO_FEE_HOOK_ON_ROBINHOOD,
    PONS_V2_MEME_HOOK_ON_ROBINHOOD,
    PONS_V2_MEME_HOOK_ON_ROBINHOOD_2,
    PONS_V2_MEME_HOOK_ON_ROBINHOOD_4,
    SLVR_HOOK_ON_ROBINHOOD,
    ARENA_FEE_HOOK_ON_ROBINHOOD,
    LEV7_FEE_HOOK_ON_ROBINHOOD,
    M1_ADAPTIVE_HOOK_ON_ROBINHOOD,
    ETH_CREATOR_FEE_HOOK_V3_ON_ROBINHOOD,
    MOON_FLAME_BURN_TAX_HOOK_ON_ROBINHOOD,
    GAZZ_FEE_HOOK_ON_ROBINHOOD,
    GAZZ_LAUNCH_FEE_HOOK_ON_ROBINHOOD,
    KARAT_CURVE_HOOK_ON_ROBINHOOD,
    MEMESTONK_FEE_HOOK_ON_ROBINHOOD,
    MEME_RACE_HOOK_ON_ROBINHOOD,
    BHE_REWARD_HOOK_ON_ROBINHOOD,
    QUOTE_ASSET_CREATOR_FEE_HOOK_V1_ON_ROBINHOOD,
    ARCHERY_FEE_HOOK_V2_ON_ROBINHOOD,
    PONS_V2_MEME_HOOK_ON_ROBINHOOD_3,
    PR_ADAPTIVE_HOOK_V2_ON_ROBINHOOD,
    DIRECTIONAL_FEE_HOOK_ON_ROBINHOOD,
    MULTI_HOOK_HOST_V10_ON_ROBINHOOD,
    MULTI_HOOK_HOST_V11_ON_ROBINHOOD,
    STOCK_RIP_TOKEN_HOOK_ON_ROBINHOOD,
    LEV7_FEE_HOOK_V2_ON_ROBINHOOD,
    LEV7_FEE_HOOK_V3_ON_ROBINHOOD,
    DOUBLE_BACKED_FEE_HOOK_ON_ROBINHOOD,
    REFLECTION_HOOK_ON_ROBINHOOD,
    REFLECTION_HOOK_STOCK_PAIRED_ON_ROBINHOOD,
    HOOKED_V1_ON_ROBINHOOD,
    MULTI_HOOK_HOST_V12_ON_ROBINHOOD,
    CREATOR_FEE_HOOK_V1_ON_ROBINHOOD,
    PRIMER_ADAPTIVE_BURN_HOOK_ON_ROBINHOOD,
    SEAL_DAO_FEE_HOOK_ON_ROBINHOOD,
    FWATOKENHOOK_ON_ROBINHOOD,
    BUYBACK_BURN_HOOK_V1_ON_ROBINHOOD,
    STOCK_FEE_HOOK_ON_ROBINHOOD,
    VECTIS_REWARD_HOOK_ON_ROBINHOOD,
    RH_MOS_FEE_HOOK_V1_ON_ROBINHOOD,
    FABLES_RWA_HOOK_ON_ROBINHOOD,
    FABLES_RAMP_HOOK_ON_ROBINHOOD,
    FABLES_RWA_ETH_HOOK_ON_ROBINHOOD,
    FABLES_RAMP_ETH_HOOK_ON_ROBINHOOD,
    PREMIUM_LAUNCH_HOOK_ON_ROBINHOOD,
    COVERT_HOOK_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CGOLD_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CSPY_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CNVDA_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CEWY_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CSGOV_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CSLV_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CETH_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CPONS_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CSPCX_ON_ROBINHOOD,
    CATCH_FAMILY_V1_CTSLA_ON_ROBINHOOD,
    REALM_SWAP_HOOK_ON_ROBINHOOD,
    REALM_HOOK_ON_ROBINHOOD,
    SPY_TREASURY_FEE_HOOK_ON_ROBINHOOD,
    PREMIUM_LAUNCH_HOOK_V2_ON_ROBINHOOD,
    BOEING_CRASH_HOOK_ON_ROBINHOOD,
    HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD,
    HOOKR_ROOT_ON_ROBINHOOD,
    DEDD_LAUNCH_HOOK_ON_ROBINHOOD,
    CHUD_TAX_HOOK_ON_ROBINHOOD,
    HEKS_V22_HOOK_ON_ROBINHOOD,
    HEKS_V23_HOOK_ON_ROBINHOOD,
    ROBINHOOD_MIXED_FEE_HOOK_ON_ROBINHOOD,
    FOOL_HOOK_ON_ROBINHOOD,
    BOOST_HOOK_ON_ROBINHOOD,
    PULSE_HOOK_ON_ROBINHOOD,
    CTRL_LAUNCH_HOOK_V1_ON_ROBINHOOD,
    RARE_FRIENDS_HOOK_ON_ROBINHOOD,
    PILAO_HOOK_ON_ROBINHOOD,
    NVDA_ADAPTIVE_FEE_HOOK_ON_ROBINHOOD,
    ASCNT_SIM_HOOK_ON_ROBINHOOD,
    HEKS_V2_HOOK_ON_ROBINHOOD,
    FLAUNCH_ANYPOSM_VESTED_ON_ROBINHOOD,
    NIGHTSHADES_FACTION_GAME_HOOK_ON_ROBINHOOD,
    HOODSALE_V4_HOOK_ON_ROBINHOOD,
    LAUNCHX_V4_TAX_HOOK_ON_ROBINHOOD,
    TAMA_DYNAMIC_FEE_HOOK_ON_ROBINHOOD,
    INUSWAP_HOOK_ON_ROBINHOOD,
    QPULL_TAX_HOOK_ON_ROBINHOOD,
    FEESH_FEE_HOOK_ON_ROBINHOOD,
    SHREDDER_HOOK_ON_ROBINHOOD,
    TIBBIR_HOOK_ON_ROBINHOOD,
    PROTECTED_SPY_HOOK_ON_ROBINHOOD,
    GENIE_HOOK_ON_ROBINHOOD,
    ONCHAIN_BUREAU_HOOK_ON_ROBINHOOD,
    XFUND_HOOK_ON_ROBINHOOD,
    BASTION_HOOK_ON_ROBINHOOD,
    LAUNCH_TAX_HOOK_ON_ROBINHOOD_2,
    BLINKTRADE_HOOK_ON_ROBINHOOD,
    FLOOR_HOOK_ON_ROBINHOOD,
    TREASURY_FEE_HOOK_ON_ROBINHOOD,
    SWAP_FEE_HOOK_ON_ROBINHOOD,
    ROBINHOOD_WARS_TAX_HOOK_ON_ROBINHOOD,
    USDG_SWAP_FEE_HOOK_ON_ROBINHOOD,
    DAOS_WORLD_LAUNCH_HOOK_ON_ROBINHOOD,
    GOLDSTEIN_FLAGSHIP_HOOK_ON_ROBINHOOD,
    GOLDSTEIN_ANCHOR_HOOK_ON_ROBINHOOD,
    RIVERS_LAUNCH_HOOK_V5_ON_ROBINHOOD,
    SOURCE_ANCHORED_SPY_HOOK_ON_ROBINHOOD,
    LINU_MARKET_HOOK_ON_ROBINHOOD,
    FABLE_HOOK_ON_ROBINHOOD,
    OTTO_FEE_HOOK_V2_ON_ROBINHOOD,
    BASTION_HOOK_ON_ROBINHOOD_2,
    GAME_HOOK_ON_ROBINHOOD,
    PINEAPPLE_LAUNCH_FEE_HOOK_ON_ROBINHOOD,
    SHERWOOD_HOOK_ON_ROBINHOOD,
    RUNITUP_TAX_HOOK_ON_ROBINHOOD,
    STOCK_HOOK_ON_ROBINHOOD,
    KERB_FEE_HOOK_V1_ON_ROBINHOOD,
    OURSMEME_HOOK_ON_ROBINHOOD,
    RUNNER_HOOK_ON_ROBINHOOD,
    BLOCK_HOOK_ON_ROBINHOOD,
    SINGLETON_FLOOR_HOOK_ON_ROBINHOOD,
    SHERWOOD_V2_HOOK_ON_ROBINHOOD,
    OPENFI_LAUNCH_HOOK_ON_ROBINHOOD,
    HEDGEFUN_HOOK_V2_ON_ROBINHOOD,
    ERC20T_TAX_HOOK_ON_ROBINHOOD,
    BUX_WRAPPER_HOOK_ON_ROBINHOOD,
    PANGEA_MULTICHAIN_HOOK_ON_ROBINHOOD,
    STANDARD_LAUNCHPAD_V2_HOOK_ON_ROBINHOOD,
    CHC_PROTOCOL_HOOK_ON_ROBINHOOD,
    BLOCKS_COIN_HOOK_ON_ROBINHOOD,
    OLYTAX_HOOK_ON_ROBINHOOD,
    FAIR_HOOK_HOST_ON_ROBINHOOD,
    FAIR_HOOK_HOST_ON_ROBINHOOD_2,
    ADAPTIVE_DYNAMIC_FEE_HOOK_V4_ON_ROBINHOOD,
    FRANK_UNIV4_HOOK_ON_ROBINHOOD,
    PONS_V2_MEME_HOOK_ON_ROBINHOOD_5,
    PONS_V2_MEME_HOOK_GEN3_ON_ROBINHOOD,
    BANKR_INDEX_HOOK_ON_ROBINHOOD,
    BANKR_LAUNCH_HOOK,
    RYFT_POOL_HOOK_ON_ROBINHOOD,
    LAUNCH_POOL_HOOK_ON_ROBINHOOD,
    OFIN_HOOK_ON_ROBINHOOD,
    HOOKR_HOOK_ON_ROBINHOOD_2,
    SNOW_LAUNCH_HOOK_ON_ROBINHOOD,
    PLAYR_HOOK_ON_ROBINHOOD,
  ],
  [ChainId.INK]: [
    ADDRESS_ZERO,
    SATS_HOOK_ON_INK,
    AEGIS_ENGINE_ON_INK,
    LAUNCHER_RELAY_POOL_HOOK_ON_INK,
    NFTX_V4_HOOK_ON_INK,
    NFTX_HOOK_ON_INK,
    FLETH_HOOK_ON_INK,
    SENTRY_INK_WETH_XSTOCK_HOOK_ON_INK,
    SENTRY_STOCK_FEE_HOOK_V3_ON_INK,
  ],
  [ChainId.TEMPO]: [ADDRESS_ZERO, ...AGG_HOOKS_ON_TEMPO],
  [UniRouteChainId.ELYSIUM]: [
    ADDRESS_ZERO,
    KALOS_V4_FEE_HOOK_ON_ELYSIUM,
    NEST_AVR_HOOK_ON_ELYSIUM,
    KLEOS_V5_HOOK_ON_ELYSIUM,
    KLEOS_V5_HOOK_V2_ON_ELYSIUM,
    KALOS_LAUNCH_HOOK_ON_ELYSIUM,
    GOTON_V4_HOOK_ON_ELYSIUM,
    AERO_SLIPSTREAM_ELYSIUM_AGGREGATOR_ON_ELYSIUM,
    RAMSES_V3_ELYSIUM_AGGREGATOR_ON_ELYSIUM,
  ],
  [ChainId.ARC]: [
    APEFUN_LAUNCH_FEE_HOOK_ON_ARC,
    FLOOR_HOOK_CL_ON_ARC,
    PEACH_POOL_RWA_HOOK_ON_ARC,
    PEACH_POOL_DEFAULT_HOOK_ON_ARC,
    PEACH_ADAPTIVE_POOL_RWA_HOOK_ON_ARC,
    PEACH_ADAPTIVE_POOL_DEFAULT_HOOK_ON_ARC,
    TAMA_DYNAMIC_FEE_HOOK_ON_ARC,
    PACKED_TAX_HOOK_ON_ARC,
    CIR_BTC_USDC_HOOK_ON_ARC,
    MEMESPAD_HOOK_ON_ARC,
    MEMESPAD_HOOK_2_ON_ARC,
    ADDRESS_ZERO,
    FAZE_LAUNCHPAD_HOOK_ON_ARC,
    FAZE_LAUNCHPAD_HOOK_V2_ON_ARC,
    NATIVE_USDC_CONVERTER_HOOK_ON_ARC,
    TRIPLFUN_FEE_HOOK_ON_ARC,
    ARCHEMIST_HOOK_ON_ARC,
    BANKR_LAUNCH_HOOK,
    UBI_FUN_POSITION_MANAGER_ON_ARC,
    BASEDBID_HOOK_ON_ARC,
    CTRL_NATIVE_LAUNCH_HOOK_ON_ARC,
    BASEDBID_HOOK_ON_ARC_2,
    LOAD_V4_TAX_HOOK_ON_ARC,
    DEPEG_FEE_HOOK_ON_ARC,
    ARCFUN_FEE_HOOK_ON_ARC,
    SINGLETON_FLOOR_HOOK_ON_ARC,
    UBI_FUN_POSITION_MANAGER_V3_ON_ARC,
    FLOOR_HOOK_CL_2_ON_ARC,
    GOTON_V4_HOOK_ON_ARC,
    AERO_SLIPSTREAM_AGGREGATOR_ON_ARC,
  ],
};
