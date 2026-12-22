/**
 * BlockForge Studio · 同性质方块一键替换推荐引擎（Phase 2）
 * ---------------------------------------------------------------------------
 * 纯 ESM 模块：不依赖 window / document / 第三方库。
 * 契约来源：ARCHITECTURE.md（Phase 2 · 第 4 节 `block-recommender.js`）。
 *
 * 两大用途：
 *   1. mode === 'redstone'  —— 红石物理/信号性质完全等价的安全替换（不破坏电路）
 *   2. mode === 'aesthetic' —— 建筑换肤（同材质家族 / 相近色系）
 *
 * 主要导出：
 *   - PROPERTY_GROUPS          9 大物理性质分组字典
 *   - classifyBlockProperties  单方块物理性质分类
 *   - recommendReplacements    推荐等价替换方块
 *   - applyBlockReplacement    纯函数批量替换（保留/清除合法的 properties）
 */

import { BLOCKS, BLOCK_MAP, normalizeBlockId, resolveBlockInfo } from './blocks.js';

// ─────────────────────────────────────────────────────────────────────────────
// 1. 物理性质分组字典
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 9 大物理/红石性质分组。
 * `id` 为分组键，`label` 为中文名，`badge` 为 UI 徽章，`note` 为红石行为说明。
 */
export const PROPERTY_GROUPS = Object.freeze({
  full_conductive: Object.freeze({
    id: 'full_conductive',
    label: '完整实体可充能方块',
    badge: '⚡ 可充能实体',
    note: '完整方体，可被红石信号强充能并传导给相邻红石粉；活塞可推动，是最常用的红石基座材料。',
    conductive: true,
    movable: true,
    transparent: false,
  }),
  transparent_non_conductive: Object.freeze({
    id: 'transparent_non_conductive',
    label: '透明/非充能不截断红石',
    badge: '💎 透明防截断',
    note: '透明或非完整方体，不会截断相邻红石粉的连接、也不能被强充能——适合做“玻璃罩”隔离信号。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  immovable: Object.freeze({
    id: 'immovable',
    label: '不可被活塞推动的止推方块',
    badge: '🔒 不可推动',
    note: '活塞与粘性活塞都无法推动它，可安全用作飞行器/活塞门的止推限位块。',
    conductive: true,
    movable: false,
    transparent: false,
  }),
  slime_honey: Object.freeze({
    id: 'slime_honey',
    label: '粘性联动方块',
    badge: '🟢 粘性方块',
    note: '可粘住相邻方块一起被活塞推动；粘液块与蜂蜜块彼此不粘连，适合交错铺设大型飞行器。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  light_source: Object.freeze({
    id: 'light_source',
    label: '发光光源',
    badge: '💡 发光光源',
    note: '提供光源；红石灯需要红石信号点亮，其余为常亮光源。',
    conductive: true,
    movable: true,
    transparent: false,
  }),
  redstone_component: Object.freeze({
    id: 'redstone_component',
    label: '红石机械与信号元件',
    badge: '⚙ 红石元件',
    note: '具有特殊红石逻辑（推动/侦测/延时/比较/信号源）；替换前请确认行为差异。',
    conductive: false,
    movable: true,
    transparent: false,
  }),
  stairs: Object.freeze({
    id: 'stairs',
    label: '定向楼梯类',
    badge: '📐 定向楼梯',
    note: '带 facing / half / shape 状态的定向方块，替换时需保留方块状态。',
    conductive: true,
    movable: true,
    transparent: false,
  }),
  slab: Object.freeze({
    id: 'slab',
    label: '半砖/台阶类',
    badge: '▤ 半砖台阶',
    note: '非完整方体；红石粉不会跨过它下传信号，可作“单向隔离”。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  wood_planks: Object.freeze({
    id: 'wood_planks',
    label: '木板类',
    badge: '🪵 木板',
    note: '完整实体可燃方块，可充能，活塞可推动。',
    conductive: true,
    movable: true,
    transparent: false,
  }),
  wall: Object.freeze({
    id: 'wall',
    label: '墙类（栅栏墙）',
    badge: '🧱 墙类',
    note: '连接型墙体，带 north/east/south/west/up 状态；非完整方块，不截断红石粉，替换时需保留方块状态。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  trapdoor: Object.freeze({
    id: 'trapdoor',
    label: '活板门类',
    badge: '🪟 活板门',
    note: '带 facing/half/open/waterlogged 状态的活板门；木质可徒手开关，铁质需红石信号开启。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  ice: Object.freeze({
    id: 'ice',
    label: '冰类（冰道/滑度）',
    badge: '🧊 冰面',
    note: '冰道材料：蓝冰最滑（滑行 0.989）、浮冰不融化、普通冰受光会融化；三者都可被活塞推动（不能用作止推块）。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  // ── Phase 5 · 多材质全家族（栅栏门/栅栏/门/按钮/压力板/告示牌/玻璃板/树叶/原木/潜影盒/床/珊瑚扇）──
  fence_gate: Object.freeze({
    id: 'fence_gate',
    label: '栅栏门类',
    badge: '🚪 栅栏门',
    note: '可开关的栅栏门，非完整方块、透明、不充能，可被活塞推动；木质可徒手或红石开关，保留 facing/open/in_wall/powered。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  fence: Object.freeze({
    id: 'fence',
    label: '栅栏类',
    badge: '🪵 栅栏',
    note: '连接型栅栏，非完整方块、透明、不充能；保留 north/east/south/west 连接状态。木栅栏与下界砖栅栏彼此不连接。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  door: Object.freeze({
    id: 'door',
    label: '门类',
    badge: '🚪 门',
    note: '双格门，非完整方块、透明、不充能；保留 facing/half/hinge/open/powered。木质可徒手开关，铁门/铜门需红石信号。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  button: Object.freeze({
    id: 'button',
    label: '按钮类',
    badge: '🔘 按钮',
    note: '脉冲信号源，非完整方块、透明；木按钮按 15 刻（可被箭触发），石按钮按 10 刻，保留 face/facing/powered。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  pressure_plate: Object.freeze({
    id: 'pressure_plate',
    label: '压力板类',
    badge: '⬜ 压力板',
    note: '踩踏/物品触发信号源，非完整方块、透明；木压力板可被掉落物/生物/玩家触发，石压力板仅生物/玩家，测重压力板按数量输出信号。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  sign: Object.freeze({
    id: 'sign',
    label: '告示牌类',
    badge: '🪧 告示牌',
    note: '文字/流体阻挡方块，非完整方块、透明、不充能；保留 facing/rotation/waterlogged。墙上与站立/悬挂式互不通用，替换需保持同放置子形态。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  glass_pane: Object.freeze({
    id: 'glass_pane',
    label: '玻璃板/栏杆类',
    badge: '🪟 玻璃板',
    note: '连接型薄板，非完整方块、透明、不充能；保留 north/east/south/west/waterlogged 连接状态。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  leaves: Object.freeze({
    id: 'leaves',
    label: '树叶类',
    badge: '🍃 树叶',
    note: '透明非充能，可传叶距更新；保留 distance/persistent/waterlogged。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  wood_log: Object.freeze({
    id: 'wood_log',
    label: '原木/柱体类',
    badge: '🌲 原木',
    note: '完整实体可充能、可被活塞推动；保留 axis 朝向属性。',
    conductive: true,
    movable: true,
    transparent: false,
  }),
  shulker_box: Object.freeze({
    id: 'shulker_box',
    label: '潜影盒类',
    badge: '📦 潜影盒',
    note: '容器方块，保留 facing；活塞推动潜影盒会使其破坏掉落（不能移动）——不可推动，做止推块前请确认。',
    conductive: false,
    movable: false,
    transparent: false,
  }),
  bed: Object.freeze({
    id: 'bed',
    label: '床类',
    badge: '🛏️ 床',
    note: '双格方块，非完整方块；保留 facing/part/occupied。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  coral_fan: Object.freeze({
    id: 'coral_fan',
    label: '珊瑚扇类',
    badge: '🪸 珊瑚扇',
    note: '常用于 TNT 复制机/装饰，非完整方块、透明、不充能；保留 facing/waterlogged。',
    conductive: false,
    movable: true,
    transparent: true,
  }),
  other: Object.freeze({
    id: 'other',
    label: '其他 / 冷门方块',
    badge: '📦 其他',
    note: '未收录的冷门方块，按名称启发式判断其物理性质，替换前建议人工确认。',
    conductive: false,
    movable: true,
    transparent: false,
  }),
});

/** 分组徽章（按组 id 直接取值，供 classifyBlockProperties 返回） */
const GROUP_BADGE = {
  full_conductive: '⚡ 可充能实体',
  transparent_non_conductive: '💎 透明防截断',
  immovable: '🔒 不可推动',
  slime_honey: '🟢 粘性方块',
  light_source: '💡 发光光源',
  redstone_component: '⚙ 红石元件',
  stairs: '📐 定向楼梯',
  slab: '▤ 半砖台阶',
  wood_planks: '🪵 木板',
  wall: '🧱 墙类',
  trapdoor: '🪟 活板门',
  ice: '🧊 冰面',
  fence_gate: '🚪 栅栏门',
  fence: '🪵 栅栏',
  door: '🚪 门',
  button: '🔘 按钮',
  pressure_plate: '⬜ 压力板',
  sign: '🪧 告示牌',
  glass_pane: '🪟 玻璃板',
  leaves: '🍃 树叶',
  wood_log: '🌲 原木',
  shulker_box: '📦 潜影盒',
  bed: '🛏️ 床',
  coral_fan: '🪸 珊瑚扇',
  other: '📦 其他',
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. 物理性质分类表（按方块 id 归组）
// ─────────────────────────────────────────────────────────────────────────────

/** 完整实体可充能方块（含 Phase 1 + Phase 2 的全部实体方块） */
const FULL_CONDUCTIVE_IDS = new Set([
  // 建筑基础
  'stone', 'cobblestone', 'stone_bricks', 'deepslate_bricks', 'bricks', 'quartz_block',
  'sandstone', 'smooth_stone', 'polished_deepslate', 'dirt', 'grass_block',
  // 矿石/金属块
  'iron_block', 'gold_block', 'diamond_block', 'emerald_block', 'amethyst_block', 'copper_block',
  // 装饰/功能
  'bookshelf', 'crafting_table', 'tnt', 'nether_bricks', 'furnace',
  // 彩色混凝土
  'white_concrete', 'black_concrete', 'red_concrete', 'green_concrete', 'blue_concrete',
  'yellow_concrete', 'orange_concrete', 'purple_concrete', 'cyan_concrete', 'lime_concrete',
  // 羊毛
  'white_wool', 'red_wool', 'blue_wool', 'yellow_wool',
  // 木/容器（实体，可充能）
  'oak_log', 'chest',
]);

/** 木板（单独归类为 wood_planks，但仍可充能/可推动） */
const WOOD_PLANKS_IDS = new Set(['oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks']);

/** 透明/非充能方块（不截断红石、不可被强充能） */
const TRANSPARENT_NON_CONDUCTIVE_IDS = new Set([
  'glass', 'glowstone', 'sea_lantern', 'oak_leaves', 'water', 'stone_slab',
]);

/** 不可被活塞推动的方块 */
const IMMOVABLE_IDS = new Set([
  'obsidian', 'furnace', 'chest', 'hopper', 'dropper', 'dispenser',
  'blast_furnace', 'smoker', 'barrel', 'trapped_chest', 'ender_chest',
  // Phase 5 · 容器 / 工作站（讲台、堆肥桶、唱片机、蜂箱/蜂巢、炼药锅等）
  'lectern', 'composter', 'jukebox', 'beehive', 'bee_nest', 'cauldron', 'water_cauldron',
  'lava_cauldron', 'powder_snow_cauldron', 'brewing_stand', 'enchanting_table', 'stonecutter',
  'loom', 'smithing_table', 'cartography_table', 'fletching_table', 'chiseled_bookshelf',
  'decorated_pot', 'beacon', 'anvil', 'chipped_anvil', 'damaged_anvil', 'grindstone',
  'bookshelf',
  // 注：漏斗/投掷器/发射器在游戏内可被活塞推动，但按本任务契约它们归入 immovable
  // 分组（作为容器/机械限位块），并在红石元件推荐表里有专门的 caution 规则。
]);

/** 容器/工作站（Phase 5）—— immovable 组的容器子族，用于互相推荐 */
const WORKSTATION_IDS = [
  'lectern', 'composter', 'jukebox', 'beehive', 'bee_nest', 'cauldron', 'brewing_stand',
  'enchanting_table', 'stonecutter', 'loom', 'smithing_table', 'cartography_table',
  'fletching_table', 'chiseled_bookshelf', 'decorated_pot', 'beacon', 'anvil', 'grindstone',
  'furnace', 'blast_furnace', 'smoker', 'barrel', 'chest', 'trapped_chest', 'ender_chest',
];

/** 粘性联动方块 */
const SLIME_HONEY_IDS = new Set(['slime_block', 'honey_block']);

/** 发光光源 */
const LIGHT_SOURCE_IDS = new Set(['glowstone', 'sea_lantern', 'lantern', 'redstone_lamp', 'soul_lantern', 'campfire', 'soul_campfire']);

/** 红石机械与信号元件 */
const REDSTONE_COMPONENT_IDS = new Set([
  'redstone_block', 'redstone_wire', 'repeater', 'comparator', 'piston', 'sticky_piston',
  'observer', 'target',
]);

/** 定向楼梯 */
const STAIRS_IDS = new Set(['oak_stairs', 'stone_brick_stairs']);

/** 半砖/台阶 */
const SLAB_IDS = new Set(['stone_slab']);

/** 墙类（栅栏墙） */
const WALL_IDS = new Set(['stone_brick_wall', 'cobblestone_wall', 'deepslate_brick_wall']);

/** 活板门类 */
const TRAPDOOR_IDS = new Set(['oak_trapdoor', 'spruce_trapdoor', 'iron_trapdoor']);

/** 冰类（冰道） */
const ICE_IDS = new Set(['ice', 'packed_ice', 'blue_ice']);

/** 铁轨类（红石元件子族） */
const RAIL_IDS = new Set(['rail', 'powered_rail', 'detector_rail', 'activator_rail']);

// ═════════════════════════════════════════════════════════════════════════════
// Phase 5 · 多材质变种家族表（驱动分类 / 推荐 / 属性兼容）
// ═════════════════════════════════════════════════════════════════════════════

/** 12 种木材（id 前缀 + 中文前缀） */
const WOOD_TYPES = [
  ['oak', '橡木'], ['spruce', '云杉木'], ['birch', '白桦木'], ['jungle', '丛林木'],
  ['acacia', '金合欢木'], ['dark_oak', '深色橡木'], ['mangrove', '红树木'], ['cherry', '樱花木'],
  ['bamboo', '竹'], ['pale_oak', '苍白橡木'], ['crimson', '绯红木'], ['warped', '诡异木'],
];
const WOOD_IDS = WOOD_TYPES.map((x) => x[0]);
const WOOD_ZH = Object.fromEntries(WOOD_TYPES);
/** 下界木（绯红/诡异）：防火，中文为「绯红木/诡异木」 */
const NETHER_WOODS = new Set(['crimson', 'warped']);
const WOOD_FORMS = ['stripped_oak_log', 'oak_wood', 'oak_log']; // 仅用于判定形态

/** 16 种染料色（id 前缀 + 中文前缀） */
const DYE_COLORS = [
  ['white', '白色'], ['light_gray', '淡灰色'], ['gray', '灰色'], ['black', '黑色'],
  ['brown', '棕色'], ['red', '红色'], ['orange', '橙色'], ['yellow', '黄色'],
  ['lime', '黄绿色'], ['green', '绿色'], ['cyan', '青色'], ['light_blue', '淡蓝色'],
  ['blue', '蓝色'], ['purple', '紫色'], ['magenta', '品红色'], ['pink', '粉红色'],
];
const DYE_IDS = DYE_COLORS.map((x) => x[0]);

/** 按“颜色_形状”后缀形状集合 */
const DYE_SHAPE_SUFFIXES = [
  'wool', 'concrete_powder', 'concrete', 'glazed_terracotta', 'terracotta', 'carpet',
  'stained_glass_pane', 'stained_glass', 'shulker_box', 'bed', 'candle',
];

/**
 * 解析一个 id 是否属于「木/染料/材质」多材质变种家族。
 * 返回 `{ family, ... }`：
 *   - `{ family: 'wood_<shape>', wood, shape }` 例如 wood_fence_gate / wood_door / wood_sign / wood_wall_sign / wood_hanging_sign / wood_wall_hanging_sign / wood_stairs / wood_slab / wood_planks / wood_fence / wood_trapdoor / wood_button / wood_pressure_plate
 *   - `{ family: 'wood_log', wood, variant }`（原木/木头/去皮/菌杆/菌核/竹块）
 *   - `{ family: 'dye_<shape>', color, shape }` 例如 dye_wool / dye_concrete / dye_stained_glass ...
 *   - `{ family: 'stone_stairs' | 'stone_slab' | 'stone_wall', base }`
 *   - `{ family: 'copper_bulb', variant }` / `{ family: 'copper_door' }` / `{ family: 'copper_trapdoor' }`
 *   - `null` 表示不属于这些家族
 */
function parseFamily(id) {
  if (typeof id !== 'string' || !id) return null;

  // 1) 染料色 × 形状：先长后缀后短后缀匹配（避免 stained_glass_pane 先匹配 stained_glass）
  for (const suffix of DYE_SHAPE_SUFFIXES) {
    const tail = `_${suffix}`;
    if (id.endsWith(tail)) {
      const color = id.slice(0, id.length - tail.length);
      if (DYE_IDS.includes(color)) {
        return { family: `dye_${suffix}`, color, shape: suffix };
      }
    }
  }
  // 无染色前缀的通用形状（terracotta / shulker_box / candle / bed）
  if (id === 'terracotta') return { family: 'dye_terracotta', color: null, shape: 'terracotta' };
  if (id === 'shulker_box') return { family: 'dye_shulker_box', color: null, shape: 'shulker_box' };
  if (id === 'candle') return { family: 'dye_candle', color: null, shape: 'candle' };
  if (id === 'bed') return { family: 'dye_bed', color: null, shape: 'bed' };
  if (id === 'moss_carpet' || id === 'pale_moss_carpet') return { family: 'dye_carpet', color: null, shape: 'carpet' };

  // 2) 木材 × 形状（顺序：wall_hanging_sign 在 hanging_sign/wall_sign 之前，避免短后缀抢先）
  const WOOD_SHAPE_ORDER = [
    'wall_hanging_sign', 'hanging_sign', 'wall_sign', 'sign', 'pressure_plate', 'fence_gate',
    'trapdoor', 'planks', 'stairs', 'fence', 'button', 'slab', 'door',
  ];
  for (const shape of WOOD_SHAPE_ORDER) {
    const tail = `_${shape}`;
    if (id.endsWith(tail)) {
      const wood = id.slice(0, id.length - tail.length);
      if (WOOD_IDS.includes(wood)) return { family: `wood_${shape}`, wood, shape };
    }
  }
  // 竹马赛克系列（bamboo_mosaic / _stairs / _slab）
  if (id === 'bamboo_mosaic') return { family: 'wood_planks', wood: 'bamboo', shape: 'mosaic' };
  if (id === 'bamboo_mosaic_stairs') return { family: 'wood_stairs', wood: 'bamboo', shape: 'mosaic_stairs' };
  if (id === 'bamboo_mosaic_slab') return { family: 'wood_slab', wood: 'bamboo', shape: 'mosaic_slab' };

  // 3) 原木/木头/去皮/菌杆/菌核/竹块
  if (id === 'bamboo_block' || id === 'stripped_bamboo_block') {
    return { family: 'wood_log', wood: 'bamboo', variant: id.startsWith('stripped_') ? 'stripped_block' : 'block' };
  }
  for (const w of WOOD_IDS) {
    if (id === `${w}_log`) return { family: 'wood_log', wood: w, variant: 'log' };
    if (id === `stripped_${w}_log`) return { family: 'wood_log', wood: w, variant: 'stripped_log' };
    if (id === `${w}_wood`) return { family: 'wood_log', wood: w, variant: 'wood' };
    if (id === `stripped_${w}_wood`) return { family: 'wood_log', wood: w, variant: 'stripped_wood' };
    if (NETHER_WOODS.has(w)) {
      if (id === `${w}_stem`) return { family: 'wood_log', wood: w, variant: 'stem' };
      if (id === `stripped_${w}_stem`) return { family: 'wood_log', wood: w, variant: 'stripped_stem' };
      if (id === `${w}_hyphae`) return { family: 'wood_log', wood: w, variant: 'hyphae' };
      if (id === `stripped_${w}_hyphae`) return { family: 'wood_log', wood: w, variant: 'stripped_hyphae' };
    }
  }

  // 4) 石材 / 砖材 / 铜材 stairs / slab / wall
  if (id.endsWith('_stairs')) return { family: 'stone_stairs', base: id.slice(0, -7) };
  if (id.endsWith('_slab')) return { family: 'stone_slab', base: id.slice(0, -5) };
  if (id.endsWith('_wall')) return { family: 'stone_wall', base: id.slice(0, -5) };
  if (id === 'stone_stairs' || id === 'stone_slab') return null; // 已在 wood 分支处理；不会走到

  // 5) 铜灯（copper_bulb 氧化/涂蜡变种）
  if (id === 'copper_bulb' || /^(waxed_)?(exposed_|weathered_|oxidized_)?copper_bulb$/.test(id)) {
    return { family: 'copper_bulb', variant: id };
  }
  if (id === 'copper_door' || /^(waxed_)?(exposed_|weathered_|oxidized_)?copper_door$/.test(id)) {
    return { family: 'copper_door', variant: id };
  }
  if (id === 'copper_trapdoor' || /^(waxed_)?(exposed_|weathered_|oxidized_)?copper_trapdoor$/.test(id)) {
    return { family: 'copper_trapdoor', variant: id };
  }

  return null;
}

/** 木材形状 → 家族表成员（按 WOOD_IDS 顺序，排除自身） */
function woodFamilyMembers(family, selfId) {
  const shape = family.replace(/^wood_/, '');
  const out = [];
  for (const w of WOOD_IDS) {
    if (shape === 'planks' && w === 'bamboo') {
      a_push(out, selfId, 'bamboo_planks');
      continue;
    }
    a_push(out, selfId, `${w}_${shape}`);
  }
  // 竹板 & 竹马赛克系列
  if (shape === 'planks') {
    a_push(out, selfId, 'bamboo_mosaic');
  } else if (shape === 'stairs') {
    a_push(out, selfId, 'bamboo_mosaic_stairs');
  } else if (shape === 'slab') {
    a_push(out, selfId, 'bamboo_mosaic_slab');
  }
  return out;
}

/** 小工具：往数组推入成员（排除自身） */
function a_push(arr, selfId, id) {
  if (id !== selfId) arr.push(id);
}

/** 原木/柱体家族成员（同形态优先：log↔log，stripped_log↔stripped_log，wood↔wood…） */
function woodLogFamilyMembers(selfId, variant) {
  const out = [];
  if (variant === 'block' || variant === 'stripped_block') {
    // 竹只有两种形态，互推两者
    a_push(out, selfId, 'bamboo_block');
    a_push(out, selfId, 'stripped_bamboo_block');
    return out;
  }
  for (const w of WOOD_IDS) {
    if (w === 'bamboo') continue;
    if (NETHER_WOODS.has(w)) {
      // 绯红 / 诡异 用 stem / hyphae（去皮是 stripped_<w>_stem）
      const map = {
        log: 'stem', stripped_log: 'stripped_stem', wood: 'hyphae', stripped_wood: 'stripped_hyphae',
        stem: 'stem', stripped_stem: 'stripped_stem', hyphae: 'hyphae', stripped_hyphae: 'stripped_hyphae',
      };
      const target = map[variant];
      if (!target) continue;
      const id = target.startsWith('stripped_')
        ? `stripped_${w}_${target.slice('stripped_'.length)}`
        : `${w}_${target}`;
      a_push(out, selfId, id);
    } else {
      const map = {
        log: 'log', stripped_log: 'stripped_log', wood: 'wood', stripped_wood: 'stripped_wood',
        stem: 'log', stripped_stem: 'stripped_log', hyphae: 'wood', stripped_hyphae: 'stripped_wood',
      };
      const target = map[variant];
      if (!target) continue;
      const id = target.startsWith('stripped_')
        ? `stripped_${w}_${target.slice('stripped_'.length)}`
        : `${w}_${target}`;
      a_push(out, selfId, id);
    }
  }
  return out;
}

/** 染料形状 → 家族成员（16 色 + 无前缀通用形状） */
function dyeFamilyMembers(family, selfId) {
  const shape = family.replace(/^dye_/, '');
  const out = [];
  for (const c of DYE_IDS) {
    a_push(out, selfId, `${c}_${shape}`);
  }
  // 仅 terracotta / shulker_box / candle 在原版存在无染色前缀的通用方块
  if (shape === 'terracotta' || shape === 'shulker_box' || shape === 'candle') {
    a_push(out, selfId, shape);
  }
  if (shape === 'carpet') {
    // 苔藓地毯也归地毯家族（透明非充能）
    a_push(out, selfId, 'moss_carpet');
    a_push(out, selfId, 'pale_moss_carpet');
  }
  return out;
}

/** 石材 / 铜材 stairs / slab / wall 家族成员（同材质大类就近排序，木/石分开） */
const WOOD_STAIR_BASES = new Set([
  'oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'bamboo', 'pale_oak', 'crimson', 'warped',
]);
const STONE_STAIR_BASES = [
  'stone', 'cobblestone', 'mossy_cobblestone', 'stone_brick', 'mossy_stone_brick', 'sandstone', 'smooth_sandstone',
  'red_sandstone', 'smooth_red_sandstone', 'brick', 'mud_brick', 'prismarine', 'prismarine_brick',
  'dark_prismarine', 'nether_brick', 'red_nether_brick', 'blackstone', 'polished_blackstone',
  'polished_blackstone_brick', 'quartz', 'smooth_quartz', 'purpur', 'end_stone_brick',
  'granite', 'polished_granite', 'diorite', 'polished_diorite', 'andesite', 'polished_andesite',
  'polished_deepslate', 'cobbled_deepslate', 'deepslate_brick', 'deepslate_tile',
  'tuff', 'polished_tuff', 'tuff_brick', 'cut_copper', 'exposed_cut_copper', 'weathered_cut_copper',
  'oxidized_cut_copper', 'waxed_cut_copper', 'waxed_exposed_cut_copper', 'waxed_weathered_cut_copper',
  'waxed_oxidized_cut_copper',
];
// 既有楼梯又有台阶的石材基底；另有仅台阶的（smooth_stone / cut_sandstone / cut_red_sandstone / petrified_oak）
const STONE_SLAB_BASES = [
  ...STONE_STAIR_BASES,
  'smooth_stone', 'cut_sandstone', 'cut_red_sandstone', 'petrified_oak',
];
const STONE_WALL_BASES = [
  'cobblestone', 'mossy_cobblestone', 'stone_brick', 'mossy_stone_brick', 'brick', 'mud_brick',
  'sandstone', 'red_sandstone', 'prismarine', 'nether_brick', 'red_nether_brick', 'blackstone',
  'polished_blackstone', 'polished_blackstone_brick', 'end_stone_brick', 'granite', 'diorite',
  'andesite', 'deepslate_tile', 'deepslate_brick', 'tuff_brick', 'polished_tuff', 'polished_deepslate',
];

/**
 * 石材 stairs/slab/wall 的家族成员（同大类就近排序）：
 *   - 选木楼梯/木台阶 → 先其他木（12 种），再石材；
 *   - 选石楼梯/石台阶 → 先其他石，再木。
 *   - wall 全部是石材（木没有墙）。
 */
function stoneFamilyMembers(family, selfId, base) {
  const suffix = family.endsWith('stairs') ? '_stairs' : family.endsWith('slab') ? '_slab' : '_wall';
  const stoneList = suffix === '_slab' ? STONE_SLAB_BASES : STONE_STAIR_BASES;
  const out = [];
  const isWoodSelf = WOOD_STAIR_BASES.has(base) || base === 'bamboo_mosaic';
  const pushList = (list) => { for (const b of list) a_push(out, selfId, `${b}${suffix}`); };

  if (family === 'stone_wall') {
    pushList(STONE_WALL_BASES);
    return out;
  }
  const woodList = WOOD_IDS.slice();
  if (isWoodSelf) {
    // 木 → 先其他木（同材质），再石
    for (const w of woodList) a_push(out, selfId, `${w}${suffix}`);
    if (suffix === '_stairs') a_push(out, selfId, 'bamboo_mosaic_stairs');
    if (suffix === '_slab') a_push(out, selfId, 'bamboo_mosaic_slab');
    pushList(stoneList);
  } else {
    // 石 → 先其他石，再木
    pushList(stoneList);
    for (const w of woodList) a_push(out, selfId, `${w}${suffix}`);
    if (suffix === '_stairs') a_push(out, selfId, 'bamboo_mosaic_stairs');
    if (suffix === '_slab') a_push(out, selfId, 'bamboo_mosaic_slab');
  }
  // 去重
  const seen = new Set();
  return out.filter((x) => (seen.has(x) ? false : (seen.add(x), true)));
}

/** 铜灯氧化/涂蜡变种家族成员 */
const COPPER_BULB_VARIANTS = [
  'copper_bulb', 'exposed_copper_bulb', 'weathered_copper_bulb', 'oxidized_copper_bulb',
  'waxed_copper_bulb', 'waxed_exposed_copper_bulb', 'waxed_weathered_copper_bulb', 'waxed_oxidized_copper_bulb',
];
const COPPER_DOOR_VARIANTS = [
  'copper_door', 'exposed_copper_door', 'weathered_copper_door', 'oxidized_copper_door',
  'waxed_copper_door', 'waxed_exposed_copper_door', 'waxed_weathered_copper_door', 'waxed_oxidized_copper_door',
];
const COPPER_TRAPDOOR_VARIANTS = [
  'copper_trapdoor', 'exposed_copper_trapdoor', 'weathered_copper_trapdoor', 'oxidized_copper_trapdoor',
  'waxed_copper_trapdoor', 'waxed_exposed_copper_trapdoor', 'waxed_weathered_copper_trapdoor', 'waxed_oxidized_copper_trapdoor',
];

/** 铜变种 → 家族 */
function copperFamilyMembers(family, selfId) {
  const list = family === 'copper_bulb' ? COPPER_BULB_VARIANTS
    : family === 'copper_door' ? COPPER_DOOR_VARIANTS : COPPER_TRAPDOOR_VARIANTS;
  return list.filter((x) => x !== selfId);
}

/** 叶类（树叶）家族成员 */
const LEAVES_IDS = [
  'oak_leaves', 'spruce_leaves', 'birch_leaves', 'jungle_leaves', 'acacia_leaves', 'dark_oak_leaves',
  'mangrove_leaves', 'cherry_leaves', 'pale_oak_leaves', 'azalea_leaves', 'flowering_azalea_leaves',
];

/** 玻璃板 / 铁栏杆 */
const GLASS_PANES = [
  'glass_pane', ...DYE_IDS.map((c) => `${c}_stained_glass_pane`),
];

/** 16 色 + 无色 玻璃 */
const STAINED_GLASSES = ['glass', ...DYE_IDS.map((c) => `${c}_stained_glass`)];

/** 珊瑚扇（5 种 × 存活/失活 × 地面/墙上） */
const CORAL_TYPES = ['tube', 'brain', 'bubble', 'fire', 'horn'];

/** 压力板（测重）家族 */
const WEIGHTED_PLATES = ['light_weighted_pressure_plate', 'heavy_weighted_pressure_plate'];
const STONE_PLATES = ['stone_pressure_plate', 'polished_blackstone_pressure_plate'];

/** 按钮（石/磨制黑石） */
const STONE_BUTTONS = ['stone_button', 'polished_blackstone_button'];

/** 铜活板门 / 铁活板门 / 铜门 / 铁门 */
const IRON_TRAPDOOR = 'iron_trapdoor';
const IRON_DOOR = 'iron_door';


/**
 * 依据方块 id 得到性质分组（优先查显式表；未知 id 走名称启发式）。
 * @param {string} id 已 normalize 的短 id
 * @returns {keyof typeof PROPERTY_GROUPS}
 */
function classifyGroupById(id) {
  if (SLIME_HONEY_IDS.has(id)) return 'slime_honey';
  if (ICE_IDS.has(id)) return 'ice';
  // ── Phase 5 · 多材质家族分类（优先于通用启发式） ──
  const fam = parseFamily(id);
  if (fam) {
    if (fam.family === 'wood_fence_gate') return 'fence_gate';
    if (fam.family === 'wood_fence') return 'fence';
    if (fam.family === 'wood_door' || fam.family === 'copper_door') return 'door';
    if (fam.family === 'copper_trapdoor' || fam.family === 'wood_trapdoor') return 'trapdoor';
    if (fam.family === 'wood_button') return 'button';
    if (fam.family === 'wood_pressure_plate') return 'pressure_plate';
    if (fam.family === 'wood_sign' || fam.family === 'wood_wall_sign'
      || fam.family === 'wood_hanging_sign' || fam.family === 'wood_wall_hanging_sign') return 'sign';
    if (fam.family === 'wood_planks') return 'wood_planks';
    if (fam.family === 'wood_log') return 'wood_log';
    if (fam.family === 'dye_stained_glass_pane') return 'glass_pane';
    if (fam.family === 'dye_stained_glass') return 'transparent_non_conductive';
    if (fam.family === 'dye_glazed_terracotta') return 'full_conductive';
    if (fam.family === 'dye_shulker_box') return 'shulker_box';
    if (fam.family === 'dye_bed') return 'bed';
    if (fam.family === 'dye_carpet' || fam.family === 'dye_candle') return 'transparent_non_conductive';
    if (fam.family === 'dye_wool' || fam.family === 'dye_concrete' || fam.family === 'dye_concrete_powder'
      || fam.family === 'dye_terracotta') return 'full_conductive';
    if (fam.family === 'copper_bulb') return 'light_source';
    if (fam.family === 'stone_stairs' || fam.family === 'wood_stairs') return 'stairs';
    if (fam.family === 'stone_slab' || fam.family === 'wood_slab') return 'slab';
    if (fam.family === 'stone_wall') return 'wall';
  }
  if (id === 'glass_pane' || id === 'iron_bars' || DYE_IDS.some((c) => id === `${c}_stained_glass_pane`)) return 'glass_pane';
  if (id.endsWith('_leaves')) return 'leaves';
  if (id === 'glass' || id === 'tinted_glass' || DYE_IDS.some((c) => id === `${c}_stained_glass`)) {
    return 'transparent_non_conductive';
  }
  if (CORAL_TYPES.some((t) => id === `${t}_coral_wall_fan` || id === `dead_${t}_coral_wall_fan` || id === `${t}_coral_fan` || id === `dead_${t}_coral_fan`)) {
    return 'coral_fan';
  }
  if (WALL_IDS.has(id)) return 'wall';
  if (TRAPDOOR_IDS.has(id)) return 'trapdoor';
  if (SLAB_IDS.has(id)) return 'slab';
  if (STAIRS_IDS.has(id)) return 'stairs';
  if (REDSTONE_COMPONENT_IDS.has(id)) return 'redstone_component';
  if (LIGHT_SOURCE_IDS.has(id)) return 'light_source';
  if (IMMOVABLE_IDS.has(id)) return 'immovable';
  if (TRANSPARENT_NON_CONDUCTIVE_IDS.has(id)) return 'transparent_non_conductive';
  if (WOOD_PLANKS_IDS.has(id)) return 'wood_planks';
  if (FULL_CONDUCTIVE_IDS.has(id)) return 'full_conductive';
  return 'other';
}

/**
 * 名称启发式：对未收录的冷门方块，按 mc 名称片段推断性质分组。
 *   - 含 `_stairs`        → stairs
 *   - 含 `_slab`          → slab
 *   - 含 `_wool` / `_concrete` / `_planks` / `_bricks` / `_stone` / `_terracotta` → full_conductive
 *   - 含 `_glass` / `_leaves` → transparent_non_conductive
 *   - 含 `_lamp` / `_light` / `_lantern` → light_source
 *   - 含 `_piston` / `_observer` / `_repeater` / `_comparator` / `_door` / `_trapdoor` / `_gate` → redstone_component
 *
 * @param {string} id
 * @returns {keyof typeof PROPERTY_GROUPS}
 */
function classifyGroupByNameHeuristic(id) {
  const lower = id.toLowerCase();
  // 先走 Phase 5 家族解析（精确多材质家族）
  const fam = parseFamily(id);
  if (fam) {
    if (fam.family === 'wood_fence_gate') return 'fence_gate';
    if (fam.family === 'wood_fence') return 'fence';
    if (fam.family === 'wood_door' || fam.family === 'copper_door') return 'door';
    if (fam.family === 'wood_button') return 'button';
    if (fam.family === 'wood_pressure_plate') return 'pressure_plate';
    if (fam.family === 'wood_sign' || fam.family === 'wood_wall_sign'
      || fam.family === 'wood_hanging_sign' || fam.family === 'wood_wall_hanging_sign') return 'sign';
    if (fam.family === 'wood_planks') return 'wood_planks';
    if (fam.family === 'wood_log') return 'wood_log';
    if (fam.family === 'dye_stained_glass_pane') return 'glass_pane';
    if (fam.family === 'dye_stained_glass') return 'transparent_non_conductive';
    if (fam.family === 'dye_glazed_terracotta' || fam.family === 'dye_wool' || fam.family === 'dye_concrete'
      || fam.family === 'dye_concrete_powder' || fam.family === 'dye_terracotta') return 'full_conductive';
    if (fam.family === 'dye_shulker_box') return 'shulker_box';
    if (fam.family === 'dye_bed') return 'bed';
    if (fam.family === 'dye_carpet' || fam.family === 'dye_candle') return 'transparent_non_conductive';
    if (fam.family === 'copper_bulb') return 'light_source';
    if (fam.family === 'wood_stairs' || fam.family === 'stone_stairs') return 'stairs';
    if (fam.family === 'wood_slab' || fam.family === 'stone_slab') return 'slab';
    if (fam.family === 'stone_wall') return 'wall';
  }
  if (lower.endsWith('_leaves')) return 'leaves';
  if (lower.endsWith('_glass_pane')) return 'glass_pane';
  if (lower === 'glass_pane') return 'glass_pane';
  if (lower.endsWith('_coral_wall_fan') || lower.endsWith('_coral_fan')) return 'coral_fan';
  if (lower.endsWith('_stairs') || lower === 'stairs') return 'stairs';
  if (lower.endsWith('_slab') || lower === 'slab') return 'slab';
  if (lower.endsWith('_wall')) return 'wall';
  if (lower.endsWith('_trapdoor') || lower === 'trapdoor') return 'trapdoor';
  if (lower.endsWith('_fence_gate')) return 'fence_gate';
  if (lower.endsWith('_fence')) return 'fence';
  if (lower.endsWith('_door')) return 'door';
  if (lower.endsWith('_button')) return 'button';
  if (lower.endsWith('_pressure_plate')) return 'pressure_plate';
  if (lower.endsWith('_sign')) return 'sign';
  if (lower.endsWith('_log') || lower.endsWith('_wood') || lower.endsWith('_stem') || lower.endsWith('_hyphae')
    || lower === 'bamboo_block' || lower === 'stripped_bamboo_block') return 'wood_log';
  if (lower.endsWith('_carpet') || lower === 'moss_carpet') return 'transparent_non_conductive';
  if (lower === 'rail' || lower.endsWith('_rail')) return 'redstone_component';
  if (lower === 'ice' || lower.endsWith('_ice')) return 'ice';
  if (lower.endsWith('_glass') || lower.includes('glass_') || lower.endsWith('_leaves') || lower.includes('leaves_')) {
    return 'transparent_non_conductive';
  }
  if (lower.endsWith('_wool') || lower.endsWith('_concrete') || lower.endsWith('_planks') || lower.endsWith('_bricks')) {
    return 'full_conductive';
  }
  if (lower.endsWith('_terracotta') || lower.endsWith('_stone') || lower.endsWith('_planks')
    || lower.endsWith('_copper') || lower.endsWith('_iron') || lower.endsWith('_gold')
    || lower.endsWith('_diamond') || lower.endsWith('_emerald') || lower.endsWith('_quartz')) {
    return 'full_conductive';
  }
  if (lower === 'lever' || lower === 'redstone_torch' || lower === 'redstone_wall_torch'
    || lower === 'piston_head' || lower === 'daylight_detector' || lower === 'note_block'
    || lower === 'tripwire_hook' || lower === 'crafter' || lower === 'copper_bulb'
    || lower === 'sculk_sensor' || lower.endsWith('_sculk_sensor') || lower.endsWith('_pressure_plate')
    || lower.endsWith('_piston') || lower.endsWith('_observer') || lower.endsWith('_repeater')
    || lower.endsWith('_comparator') || lower.endsWith('_door') || lower.endsWith('_trapdoor')
    || lower.endsWith('_gate') || lower.endsWith('_button') || lower.endsWith('_lever')) {
    return 'redstone_component';
  }
  if (lower === 'torch' || lower === 'wall_torch' || lower.endsWith('_lamp') || lower.endsWith('_light') || lower.endsWith('_lantern') || lower.endsWith('_torch')) {
    return 'light_source';
  }
  return 'other';
}

/** 汇总名称启发式 + 显式表，得到最终分组 */
function resolvePropertyGroup(id) {
  const byTable = classifyGroupById(id);
  if (byTable !== 'other') return byTable;
  return classifyGroupByNameHeuristic(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. classifyBlockProperties
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 方块物理性质分类。
 *
 * @param {string} blockIdOrMcId 短 ID 或 `minecraft:*` / 模组 ID
 * @returns {{ id: string, mcId: string, name: string, propertyGroup: string, groupLabel: string,
 *   badge: string, conductive: boolean, movable: boolean, transparent: boolean, redstoneNote: string }}
 */
export function classifyBlockProperties(blockIdOrMcId) {
  const info = resolveBlockInfo(blockIdOrMcId);
  const id = info.id;
  const group = resolvePropertyGroup(id);
  const groupMeta = PROPERTY_GROUPS[group] || PROPERTY_GROUPS.other;

  // 个别方块的物理性质覆盖（与分组默认值不同时以方块真实性质为准）
  let conductive = groupMeta.conductive;
  let movable = groupMeta.movable;
  let transparent = Boolean(info.transparent) || groupMeta.transparent;

  // 玻璃/树叶/水虽然 group 是 transparent_non_conductive，但显式透明
  if (id === 'glass' || id === 'water' || id === 'oak_leaves') {
    transparent = true;
    conductive = false;
  }
  // 木板属于完整实体方块：可充能、不透明
  if (group === 'wood_planks') {
    conductive = true;
    transparent = false;
  }
  // 真正的透明非充能块永不强充能
  if (group === 'transparent_non_conductive') {
    conductive = false;
  }
  // 不可推动块：movable = false
  if (group === 'immovable') {
    movable = false;
  }
  // 漏斗/投掷器/发射器：在 MC 里其实可被活塞推动，但作为容器类在红石语境里常被归到
  // immovable（止推参考）。这里为保持一致，movable 跟随 immovable 分组 = false。
  // 红石元件默认不可充能（但可被推动）
  if (group === 'redstone_component') {
    conductive = false;
    movable = true;
  }
  // 光源（红石灯需要红石控制，其余常亮）
  if (group === 'light_source') {
    transparent = false;
    // 萤石/海晶灯是透明发光块：显式透明（玻璃罩式照明）；其余光源不透明
    if (id === 'glowstone' || id === 'sea_lantern') {
      transparent = true;
      conductive = false; // 透明非充能：不能被强充能，也不截断红石粉连接
    }
  }
  // 墙类：非完整方块 → 不可充能、透明（不截断红石粉）
  if (group === 'wall') {
    conductive = false;
    transparent = true;
    movable = true;
  }
  // 活板门：非完整方块 → 不可充能、透明；铁活板门需红石信号开关（但本身仍可被活塞推动）
  if (group === 'trapdoor') {
    conductive = false;
    transparent = true;
    movable = true;
  }
  // 冰类：不充能、透明；Minecraft Java 版中 ice / packed_ice / blue_ice 均可被活塞推动（不是止推块）
  if (group === 'ice') {
    conductive = false;
    transparent = true;
    movable = true;
  }
  // 地毯 / 苔藓地毯：透明非充能，可被活塞推动
  if (id.endsWith('_carpet') || id === 'moss_carpet') {
    conductive = false;
    transparent = true;
    movable = true;
  }
  // 铁轨类：红石元件，非完整方块
  if (RAIL_IDS.has(id) || id === 'rail' || id.endsWith('_rail')) {
    conductive = false;
    transparent = true;
    movable = true;
  }
  // ── Phase 5 · 多材质家族物理性质（全部非完整/透明/非充能，除 wood_log 外）──
  if (group === 'fence_gate' || group === 'fence' || group === 'door' || group === 'button'
    || group === 'pressure_plate' || group === 'sign' || group === 'glass_pane' || group === 'leaves'
    || group === 'bed' || group === 'coral_fan') {
    conductive = false;
    transparent = true;
    movable = true;
  }
  if (group === 'wood_log') {
    conductive = true;
    transparent = false;
    movable = true;
  }
  if (group === 'shulker_box') {
    conductive = false;
    transparent = false;
    movable = false; // 活塞推动潜影盒会破坏掉落
  }
  // 铜灯氧化/涂蜡变种（light_source 组）：铜灯可被红石点亮，是常亮/信号可控的发光方块
  if (id === 'copper_bulb' || /^(waxed_)?(exposed_|weathered_|oxidized_)?copper_bulb$/.test(id)) {
    conductive = false;
    transparent = false;
    movable = true;
  }

  return {
    id,
    mcId: info.mcId,
    name: info.name,
    propertyGroup: group,
    groupLabel: groupMeta.label,
    badge: GROUP_BADGE[group] || GROUP_BADGE.other,
    conductive,
    movable,
    transparent,
    redstoneNote: groupMeta.note,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 推荐规则表
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 组装一条推荐项。
 * Phase 3：候选不再局限于 66 色调色板 —— 通过 `resolveBlockInfo` 支持真实生电方块
 * （如 `smooth_stone_slab`、`powered_rail`、`stone_brick_wall`），名称取自 `MC_ZH_NAMES`。
 */
function makeCandidate(id, safety, reason, preserveProperties = false) {
  const info = resolveBlockInfo(id);
  // 仅接受“已知调色板”或“MC_ZH_NAMES 收录的原版真实方块”，避免把拼错的 id 塞进推荐
  if (!BLOCK_MAP[id] && !info.unknown) return null;
  if (info.unknown && !info.zhName) return null;
  return {
    id: info.id,
    mcId: info.mcId,
    name: info.name,
    color: info.color,
    safety,
    reason,
    preserveProperties,
  };
}

/** 从候选 id 列表批量组装（自动过滤自身与缺失项） */
function buildList(selfId, specs) {
  const out = [];
  for (const spec of specs) {
    const [id, safety, reason, preserve = false] = spec;
    if (id === selfId) continue;
    const cand = makeCandidate(id, safety, reason, preserve);
    if (cand) out.push(cand);
  }
  return out;
}

// ── 4.1 红石安全替换·实体可充能方块（Phase 3 重新排序：真实生电最常用材质优先）──
// 目标：廉价、高辨识度、完整实体可充能、且**材质与真实建筑协调**的方块；
// 混凝土退居后段作为配色可选，不再“什么都先推白色混凝土”。绝不推玻璃/半砖/黑曜石为 safe。
const CONDUCTIVE_SAFE_POOL = [
  ['smooth_stone', 'safe', '平滑石头：全实体可充能、廉价易得，生存生电最常见的基座'],
  ['stone_bricks', 'safe', '石砖：完整实体可充能，建筑常用、视觉层次清晰'],
  ['cobblestone', 'safe', '圆石：完整实体可充能，生存前期最廉价的基石'],
  ['stone', 'safe', '石头：最基础的全实体可充能方块'],
  ['polished_deepslate', 'safe', '磨制深板岩：完整实体可充能，深色建筑首选'],
  ['deepslate_bricks', 'safe', '深板岩砖：完整实体可充能，深色生电建筑常用'],
  ['oak_planks', 'safe', '橡木木板：完整实体可充能，木质建筑换肤的合法等价物'],
  ['white_wool', 'safe', '白色羊毛：完整实体可充能，便于做区分的信号基座'],
  ['quartz_block', 'safe', '石英块：完整实体可充能，白色建筑/现代风常用'],
  ['iron_block', 'safe', '铁块：完整实体可充能，金属质感建筑与机械外壳'],
  ['glowstone', 'caution', '萤石：虽是完整方块但为透明非充能，不能强充能，仅作光源/装饰'],
];

// 混凝土/其它彩色块：作为“配色可选”放在后排，不抢占首推位置
const CONDUCTIVE_TAIL_POOL = [
  ['white_concrete', 'safe', '白色混凝土：完整实体可充能，纯白配色可选（放后段作配色）'],
  ['yellow_concrete', 'safe', '黄色混凝土：完整实体可充能，高对比度便于调试区分'],
  ['red_concrete', 'safe', '红色混凝土：完整实体可充能，常见红石标记色'],
  ['black_concrete', 'safe', '黑色混凝土：完整实体可充能，深色现代风配色'],
  ['blue_concrete', 'safe', '蓝色混凝土：完整实体可充能，蓝色配色可选'],
];

// 每个 safe 池之外会额外给出的 caution 候选（明确标注不可等价替代）
const CONDUCTIVE_CAUTION = [
  ['obsidian', 'caution', '黑曜石：虽可充能但活塞无法推动且挖掘极慢，不能当作普通基座替换'],
  ['furnace', 'caution', '熔炉：可充能但不可被活塞推动，且为容器方块'],
  ['glass', 'caution', '玻璃：透明不截断红石、不可被强充能——不能与实体块互换！'],
  ['stone_slab', 'caution', '石台阶：非完整方体，红石粉不会跨过下传，不能与实体块互换'],
  ['redstone_block', 'caution', '红石块：会持续发出 15 格强信号，作为建材会干扰电路'],
];

// ── 4.2 透明非充能方块 ──
const TRANSPARENT_SAFE_POOL = [
  ['glass', 'safe', '玻璃：透明非充能、不截断红石粉连接——最经典的“红石防截断”外壳'],
  ['glowstone', 'safe', '萤石：透明非充能且发光，可做既透光又防截断的照明罩'],
  ['sea_lantern', 'safe', '海晶灯：透明非充能且比萤石更明亮，适合水下/照明隔离'],
  ['stone_slab', 'safe', '石台阶：非完整方体，红石粉不会跨过下传，可作“单向隔离”'],
  ['oak_leaves', 'safe', '橡树树叶：透明非充能，可透信号被强充能的隔离层'],
];

const TRANSPARENT_CAUTION = [
  ['slime_block', 'caution', '粘液块：透明但能被活塞大范围粘走，不适合当常规玻璃替代'],
  ['honey_block', 'caution', '蜂蜜块：透明但会粘住被推动的方块，不适合当常规玻璃替代'],
  ['water', 'caution', '水：透明但会流动并熄灭红石粉，仅作景观水体'],
];

// ── 4.3 不可推动方块（止推限位） ──
const IMMOVABLE_SAFE_POOL = [
  ['obsidian', 'safe', '黑曜石：最经典的不可推动止推块，活塞永远推不动；纯止推无任何容器/漏斗吸取副作用'],
  ['furnace', 'safe', '熔炉：不可推动且廉价（8 圆石即可合成），最常用的止推限位块；非容器不与漏斗交互'],
  ['chest', 'safe', '箱子：不可推动，可同时当容器顺带存物（注意会被漏斗/投掷器互动）'],
  ['hopper', 'safe', '漏斗：不可推动，可兼作漏斗限位；注意会与上方容器交互'],
  ['dropper', 'safe', '投掷器：不可推动，可兼作小型物品输出限位'],
  ['dispenser', 'safe', '发射器：不可推动，可兼作物品发射限位'],
  ['blast_furnace', 'safe', '高炉：不可推动，与熔炉同为不可推动的实惠止推块'],
  ['smoker', 'safe', '烟熏炉：不可推动，熔炉家族止推块'],
  ['barrel', 'safe', '木桶：不可推动，可当容器/止推两用'],
];

const IMMOVABLE_CAUTION = [
  ['glowstone', 'caution', '萤石：可被活塞推动（只是不会掉落），不能当止推块'],
  ['redstone_block', 'caution', '红石块：可被推动，且会持续发信号，不能当止推块'],
];

// ── 4.4 粘性方块 ──
// slime_block ↔ honey_block：唯一 safe 互推；其它方块仅 caution。
const SLIME_HONEY_MAP = {
  slime_block: 'honey_block',
  honey_block: 'slime_block',
};

// ── 4.5 红石元件的针对性差异推荐（全部 caution） ──
const REDSTONE_COMPONENT_RULES = {
  piston: [['sticky_piston', 'caution', '粘性活塞：推动行为一致但拉回时会把方块粘回来，单纯推方块时才会互换']],
  sticky_piston: [['piston', 'caution', '活塞：推动行为一致但没有“粘回”能力，若需要拉回方块请勿替换']],
  dropper: [['dispenser', 'caution', '发射器：会“发射”物品（射箭/火球/水桶等），投掷器只会把物品丢出，行为不同']],
  dispenser: [['dropper', 'caution', '投掷器：只会把物品丢出，发射器能射箭/发射水桶，功能更丰富，替换前请确认']],
  redstone_block: [['target', 'caution', '标靶：被红石/弹射物击中才发信号，而红石块是常亮 15 格信号源，行为完全不同']],
  target: [['redstone_block', 'caution', '红石块：常亮 15 格信号源，而标靶需被击中才发信号，行为完全不同']],
  redstone_wire: [['redstone_block', 'caution', '红石块：提供 15 格强信号，而红石粉是布线介质，不能直接互换']],
  repeater: [['comparator', 'caution', '比较器：延时/比较逻辑不同，中继器是 1-4 延时并单向放大，功能不通用']],
  comparator: [['repeater', 'caution', '中继器：只有放大/延时，没有比较器的大小比较与减法模式，功能不通用']],
  observer: [['repeater', 'caution', '中继器：无侦测方块更新的能力，侦测器输出脉冲，行为不同']],
};

// ── 4.6 光源 ──
const LIGHT_SOURCE_RULES = {
  glowstone: [
    ['sea_lantern', 'safe', '海晶灯：常亮光源、亮度 15，与萤石同为完整发光方块'],
    ['lantern', 'safe', '灯笼：常亮光源，造型更精致，适合室内照明'],
    ['redstone_lamp', 'caution', '红石灯：需红石信号点亮（通电才亮），常亮场景不能直接替换'],
  ],
  sea_lantern: [
    ['glowstone', 'safe', '萤石：常亮光源、亮度 15，与海晶灯等价'],
    ['lantern', 'safe', '灯笼：常亮小巧光源'],
    ['redstone_lamp', 'caution', '红石灯：需红石信号点亮，常亮场景不能直接替换'],
  ],
  lantern: [
    ['glowstone', 'safe', '萤石：常亮光源、亮度 15'],
    ['sea_lantern', 'safe', '海晶灯：常亮光源、亮度 15'],
    ['redstone_lamp', 'caution', '红石灯：需红石信号点亮，常亮场景不能直接替换'],
  ],
  redstone_lamp: [
    ['glowstone', 'caution', '萤石：常亮光源，不再受红石信号控制——若需要“信号控制开关灯”请勿替换'],
    ['sea_lantern', 'caution', '海晶灯：常亮光源，不再受红石信号控制'],
    ['lantern', 'caution', '灯笼：常亮光源，不再受红石信号控制'],
  ],
};

// ── 4.7 楼梯 ──
const STAIRS_SAFE_POOL = [
  ['oak_stairs', 'safe', '橡木楼梯：同为朝向型楼梯，会保留 facing/half/shape 状态'],
  ['stone_brick_stairs', 'safe', '石砖楼梯：同为朝向型楼梯，会保留 facing/half/shape 状态'],
  ['cobblestone_stairs', 'safe', '圆石楼梯：同为朝向型楼梯，保留 facing/half/shape 状态'],
  ['quartz_stairs', 'safe', '石英楼梯：同为朝向型楼梯，白色现代风，保留状态'],
  ['deepslate_brick_stairs', 'safe', '深板岩砖楼梯：同为朝向型楼梯，深色建筑，保留状态'],
  ['polished_deepslate_stairs', 'safe', '磨制深板岩楼梯：同为朝向型楼梯'],
  ['smooth_stone_stairs', 'safe', '平滑石头楼梯：同为朝向型楼梯'],
  ['cobbled_deepslate_stairs', 'safe', '深板岩圆石楼梯：同为朝向型楼梯'],
  ['spruce_stairs', 'safe', '云杉木楼梯：同为朝向型楼梯，暖木色'],
  ['birch_stairs', 'safe', '白桦木楼梯：同为朝向型楼梯，浅色'],
  ['dark_oak_stairs', 'safe', '深色橡木楼梯：同为朝向型楼梯，深色'],
];

// ── 4.8 半砖 ──
const SLAB_RULES = {
  stone_slab: [
    ['glass', 'caution', '玻璃：透明非充能但为完整方块，不能等价替代半砖'],
    ['stone_bricks', 'caution', '石砖：完整方块，红石可跨过，不能等价替代半砖'],
  ],
};

// ── 4.9 木板 ──
const WOOD_PLANKS_SAFE_POOL = [
  ['oak_planks', 'safe', '橡木木板：同木板家族，完整实体可充能，建筑换肤首选'],
  ['spruce_planks', 'safe', '云杉木板：同木板家族，深色暖木质感'],
  ['birch_planks', 'safe', '白桦木板：同木板家族，浅色明亮'],
  ['dark_oak_planks', 'safe', '深色橡木木板：同木板家族，深色高级'],
];

// ═════════════════════════════════════════════════════════════════════════════
// Phase 3 · 真实生电方块（.litematic 投影常见）的精确分类与推荐
// ═════════════════════════════════════════════════════════════════════════════

// ── 4.10 真实半砖（*_slab）── 同属 slab 族，全部保留 type=top/bottom/double 属性
const REAL_SLAB_SAFE_POOL = [
  ['smooth_stone_slab', 'safe', '平滑石头台阶：同为半砖族，表面平整最常用，替换保留 type 属性'],
  ['stone_brick_slab', 'safe', '石砖台阶：同为半砖族，建筑最常用，替换保留 type 属性'],
  ['cobblestone_slab', 'safe', '圆石台阶：同为半砖族，廉价易得，替换保留 type 属性'],
  ['oak_slab', 'safe', '橡木台阶：同为半砖族，木质建筑常用，替换保留 type 属性'],
  ['deepslate_brick_slab', 'safe', '深板岩砖台阶：同为半砖族，深色建筑首选，替换保留 type 属性'],
  ['polished_deepslate_slab', 'safe', '磨制深板岩台阶：同为半砖族，光滑深色'],
  ['spruce_slab', 'safe', '云杉木台阶：同为半砖族，暖木色'],
  ['birch_slab', 'safe', '白桦木台阶：同为半砖族，浅色明亮'],
  ['bricks_slab', 'safe', '红砖台阶：同为半砖族'],
  ['quartz_slab', 'safe', '石英台阶：同为半砖族，现代白色'],
];

/** 其它方块不能等价替代半砖（非完整方块语义不同） */
const REAL_SLAB_CAUTION = [
  ['stone_bricks', 'caution', '石砖：完整方块，红石可跨过，不能等价替代半砖'],
  ['glass', 'caution', '玻璃：透明非充能但为完整方块，不能等价替代半砖'],
];

// ── 4.11 真实墙类（*_wall）── 全部保留 north/east/south/west/up 连接状态
const REAL_WALL_SAFE_POOL = [
  ['stone_brick_wall', 'safe', '石砖墙：同为墙类连接型方块，替换保留 north/east/south/west/up 属性'],
  ['cobblestone_wall', 'safe', '圆石墙：同为墙类，廉价易得，保留连接状态'],
  ['deepslate_brick_wall', 'safe', '深板岩砖墙：同为墙类，深色建筑首选，保留连接状态'],
  ['polished_deepslate_wall', 'safe', '磨制深板岩墙：同为墙类'],
  ['cobbled_deepslate_wall', 'safe', '深板岩圆石墙：同为墙类'],
  ['brick_wall', 'safe', '红砖墙：同为墙类'],
  ['sandstone_wall', 'safe', '砂岩墙：同为墙类'],
];

const REAL_WALL_CAUTION = [
  ['stone_bricks', 'caution', '石砖：完整方块，不是墙类，替换会丢失连接造型'],
  ['glass', 'caution', '玻璃：透明但非墙类，造型完全不同'],
];

// ── 4.12 真实活板门（*_trapdoor）── 木质 safe（徒手开关），铁质 caution（需红石信号）
const REAL_TRAPDOOR_SAFE_POOL = [
  ['oak_trapdoor', 'safe', '橡木活板门：木质活板门，徒手即可开关，保留 facing/half/open 属性'],
  ['spruce_trapdoor', 'safe', '云杉木活板门：木质活板门，徒手开关，保留朝向/开关状态'],
  ['birch_trapdoor', 'safe', '白桦木活板门：木质活板门，徒手开关'],
  ['dark_oak_trapdoor', 'safe', '深色橡木活板门：木质活板门，徒手开关'],
  ['cherry_trapdoor', 'safe', '樱花木活板门：木质活板门，徒手开关'],
];

const REAL_TRAPDOOR_CAUTION = [
  ['iron_trapdoor', 'caution', '铁活板门：需红石信号才能开启（不能徒手开关），仅作装饰/红石控制时替换'],
];

// ── 4.13 地毯（*_carpet）── 归 transparent_non_conductive，不阻挡红石/防刷怪
const CARPET_SAFE_POOL = [
  ['white_carpet', 'safe', '白色地毯：透明非充能、不阻挡红石，可防刷怪（放置于方块顶面）'],
  ['red_carpet', 'safe', '红色地毯：透明非充能、不阻挡红石，可防刷怪'],
  ['blue_carpet', 'safe', '蓝色地毯：透明非充能、不阻挡红石，可防刷怪'],
  ['yellow_carpet', 'safe', '黄色地毯：透明非充能、不阻挡红石，可防刷怪'],
  ['moss_carpet', 'safe', '覆地苔藓：透明非充能，不阻挡红石'],
  ['stone_slab', 'safe', '石台阶：半砖非完整方块，红石粉不会跨过下传'],
  ['smooth_stone_slab', 'safe', '平滑石头台阶：半砖非完整方块，红石不跨过'],
  ['glass', 'safe', '玻璃：透明非充能，不截断红石'],
];

// ── 4.14 铁轨（rail / *_rail）── 归 redstone_component，caution + 保留 shape
const RAIL_RULES = {
  rail: [
    ['powered_rail', 'caution', '动力铁轨：会被红石信号/红石块加速矿车，普通铁轨不会；功能不同'],
    ['detector_rail', 'caution', '探测铁轨：矿车经过时发出红石信号，普通铁轨无此功能'],
    ['activator_rail', 'caution', '激活铁轨：可激活矿车/令乘客下车，普通铁轨不能'],
  ],
  powered_rail: [
    ['rail', 'caution', '普通铁轨：不会被红石信号加速，矿车只能靠惯性/下坡行驶'],
    ['detector_rail', 'caution', '探测铁轨：用于检测矿车并发出信号，不能加速矿车'],
    ['activator_rail', 'caution', '激活铁轨：用于激活矿车，不能加速矿车'],
  ],
  detector_rail: [
    ['rail', 'caution', '普通铁轨：无探测输出信号的能力'],
    ['powered_rail', 'caution', '动力铁轨：用于加速矿车，不会输出探测信号'],
    ['activator_rail', 'caution', '激活铁轨：用于激活矿车，不会输出探测信号'],
  ],
  activator_rail: [
    ['rail', 'caution', '普通铁轨：无激活矿车的功能'],
    ['powered_rail', 'caution', '动力铁轨：用于加速矿车，不激活矿车'],
    ['detector_rail', 'caution', '探测铁轨：用于检测矿车，不激活矿车'],
  ],
};

// ── 4.15 冰类（冰道/滑度）── 标注滑度与融化差异
const ICE_RULES = {
  ice: [
    ['packed_ice', 'safe', '浮冰：同冰道材料且**永不融化**（普通冰会融化），滑度略高于普通冰'],
    ['blue_ice', 'safe', '蓝冰：**最滑的冰**（滑行 0.989，普通冰 0.98），冰道首选'],
  ],
  packed_ice: [
    ['blue_ice', 'safe', '蓝冰：最滑（滑行 0.989）、同样不融化，冰道首选'],
    ['ice', 'caution', '普通冰：滑度略低（0.98）且**会融化**（光/热处理下变水），仅需普通冰时替换'],
  ],
  blue_ice: [
    ['packed_ice', 'caution', '浮冰：不融化但**滑度低于蓝冰**（0.98 vs 0.989），冰道会变慢'],
    ['ice', 'caution', '普通冰：滑度更低且**会融化**，不适合长途冰道'],
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// 5. recommendReplacements（redstone 模式）
// ─────────────────────────────────────────────────────────────────────────────

// ═════════════════════════════════════════════════════════════════════════════
// Phase 5 · 多材质家族驱动推荐（同时服务 redstone + aesthetic 模式）
// ═════════════════════════════════════════════════════════════════════════════

/** 判断某 id 在 MC_ZH_NAMES/色板中是否为真实存在的方块（避免推荐不存在的 id） */
function isValidBlockId(id) {
  if (!id) return false;
  if (BLOCK_MAP[id]) return true;
  const info = resolveBlockInfo(id);
  return Boolean(info && info.zhName);
}

/** 生成一条推荐候选（若 id 不存在则跳过） */
function famCand(selfId, id, safety, reason, preserve) {
  if (!id || id === selfId) return null;
  if (!isValidBlockId(id)) return null;
  return makeCandidate(id, safety, reason, preserve);
}

/** 取木材中文（用于原因文案） */
function woodZhOf(wood) {
  return WOOD_ZH[wood] || wood;
}

/**
 * 家族驱动推荐（同材质变种家族全部互推）。返回 null 表示不属于任何 Phase 5 家族。
 * 所有同形态家族成员互推为 safe 且 preserveProperties=true（除特殊标注的 caution）。
 */
function buildFamilyRecommendations(selfId, family) {
  const list = [];
  const push = (c) => { if (c) list.push(c); };

  // ── 木栅栏门：其余 11 种木材全互推 safe ──
  if (family.startsWith('wood_') && family !== 'wood_log') {
    const shape = family.slice(5);
    const WOOD_SHAPE_REASON = {
      fence_gate: (w) => `${woodZhOf(w)}栅栏门：同为可开关栅栏门，木质可徒手/红石开关，保留 facing/open/in_wall`,
      fence: (w) => `${woodZhOf(w)}栅栏：同为连接型木栅栏，保留连接状态`,
      door: (w) => `${woodZhOf(w)}门：同为双格木门，木质可徒手开关，保留 facing/half/hinge`,
      trapdoor: (w) => `${woodZhOf(w)}活板门：同为木质活板门，徒手开关，保留 facing/half/open`,
      button: (w) => `${woodZhOf(w)}按钮：同为木按钮（15 刻脉冲，可被箭触发），保留 face/facing`,
      pressure_plate: (w) => `${woodZhOf(w)}压力板：同为木压力板（生物/玩家/掉落物皆可触发），保留 powered`,
      sign: (w) => `${woodZhOf(w)}告示牌：同为告示牌，保留朝向/文字`,
      wall_sign: (w) => `${woodZhOf(w)}告示牌：同为墙上的告示牌，保留 facing`,
      hanging_sign: (w) => `${woodZhOf(w)}悬挂式告示牌：同为悬挂式告示牌，保留朝向/附着`,
      wall_hanging_sign: (w) => `${woodZhOf(w)}悬挂式告示牌：同为墙上的悬挂式告示牌，保留 facing`,
      stairs: (w) => `${woodZhOf(w)}楼梯：同为木楼梯，保留 facing/half/shape`,
      slab: (w) => `${woodZhOf(w)}台阶：同为木台阶，保留 type`,
      planks: (w) => `${woodZhOf(w)}木板：同为木板（完整实体可燃方块）`,
    };
    // 栅栏门：其余 11 种木材（含绯红/诡异，注明下界防火木）
    if (shape === 'fence_gate' || shape === 'fence' || shape === 'door' || shape === 'trapdoor'
      || shape === 'button' || shape === 'pressure_plate' || shape === 'sign' || shape === 'wall_sign'
      || shape === 'hanging_sign' || shape === 'wall_hanging_sign') {
      const famWood = family === 'wood_fence_gate' ? 'fence_gate'
        : family === 'wood_fence' ? 'fence'
          : family === 'wood_door' ? 'door'
            : family === 'wood_trapdoor' ? 'trapdoor'
              : family === 'wood_button' ? 'button'
                : family === 'wood_pressure_plate' ? 'pressure_plate'
                  : family === 'wood_sign' ? 'sign'
                    : family === 'wood_wall_sign' ? 'wall_sign'
                      : family === 'wood_hanging_sign' ? 'hanging_sign'
                        : 'wall_hanging_sign';
      const members = woodFamilyMembers(family, selfId);
      for (const id of members) {
        const w = id.slice(0, id.length - famWood.length - 1);
        const wZh = woodZhOf(w);
        let reason = (WOOD_SHAPE_REASON[famWood] || ((ww) => `${ww}：同材质家族`))(w);
        if (NETHER_WOODS.has(w)) reason += '；绯红/诡异为下界防火木（不燃）';
        push(famCand(selfId, id, 'safe', reason, true));
      }
      // 跨类警示（只在同形态大类里跨材质）
      if (famWood === 'door') {
        push(famCand(selfId, 'iron_door', 'caution', '铁门：仅红石信号才能开关（木质门可徒手开关），且铁门不可被徒手打开', true));
        for (const cid of COPPER_DOOR_VARIANTS) {
          push(famCand(selfId, cid, 'caution', `${resolveBlockInfo(cid).name}：铜门需红石信号开启（木质门可徒手开关）${cid.startsWith('waxed_') ? '，涂蜡后不再氧化' : ''}`, true));
        }
      }
      if (famWood === 'trapdoor') {
        push(famCand(selfId, 'iron_trapdoor', 'caution', '铁活板门：仅红石信号才能开启（木质活板门可徒手开关）', true));
        // 涂蜡铜活板门 safe（红石开启但可安全替代）；未涂蜡铜活板门会氧化 → caution
        for (const cid of COPPER_TRAPDOOR_VARIANTS) {
          const isWaxed = cid.startsWith('waxed_');
          push(famCand(selfId, cid, isWaxed ? 'safe' : 'caution',
            `${resolveBlockInfo(cid).name}：铜活板门（需红石信号开启）${isWaxed ? '，涂蜡后不变色' : '，未涂蜡会随时间氧化变色'}`, true));
        }
      }
      if (famWood === 'fence') {
        push(famCand(selfId, 'nether_brick_fence', 'caution', '下界砖栅栏：与木栅栏彼此**不连接**（不同栅栏类型），仅作造型替代', true));
      }
      if (famWood === 'button') {
        for (const sid of STONE_BUTTONS) {
          push(famCand(selfId, sid, 'caution', `${resolveBlockInfo(sid).name}：石按钮脉冲 10 刻（木按钮 15 刻）且不能被箭触发——脉冲时长不同`, true));
        }
      }
      if (famWood === 'pressure_plate') {
        for (const sid of STONE_PLATES) {
          push(famCand(selfId, sid, 'caution', `${resolveBlockInfo(sid).name}：石压力板仅生物/玩家触发（木压力板掉落物也能触发）`, true));
        }
        for (const sid of WEIGHTED_PLATES) {
          push(famCand(selfId, sid, 'caution', `${resolveBlockInfo(sid).name}：测重压力板按数量输出信号强度，机制与普通压力板不同`, true));
        }
      }
      return list.length ? list : null;
    }
    if (shape === 'stairs' || shape === 'slab') {
      // 木楼梯/木台阶：先其他木（就近），再石材（caution? no—同物理类 safe）
      const members = stoneFamilyMembers(family === 'wood_stairs' ? 'wood_stairs' : 'wood_slab', selfId, selfId.replace(/_(stairs|slab)$/, ''));
      for (const id of members) {
        const isWood = WOOD_IDS.some((w) => id.startsWith(`${w}_`));
        const reason = `${resolveBlockInfo(id).name}：同为${isWood ? '木质' : '石质'}${shape === 'stairs' ? '楼梯' : '台阶'}，保留${shape === 'stairs' ? ' facing/half/shape' : ' type'}`;
        push(famCand(selfId, id, 'safe', reason, true));
      }
      return list.length ? list : null;
    }
    if (shape === 'planks') {
      for (const id of woodFamilyMembers(family, selfId)) {
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为木板（完整实体可燃方块）`, false));
      }
      return list.length ? list : null;
    }
  }

  if (family === 'wood_log') {
    const fam = parseFamily(selfId);
    const variant = fam ? fam.variant : 'log';
    for (const id of woodLogFamilyMembers(selfId, variant)) {
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为原木/柱体（同形态 ${variant}），保留 axis 朝向`, true));
    }
    return list.length ? list : null;
  }

  // ── 染料色家族（16 色全互推 safe）──
  if (family.startsWith('dye_')) {
    const shape = family.slice(4);
    // 染色玻璃：连同普通玻璃 + 遮光玻璃 caution 一起处理（委托给玻璃分支的成员表）
    if (shape === 'stained_glass') {
      const selfIsTinted = selfId === 'tinted_glass';
      for (const id of STAINED_GLASSES) {
        if (id === selfId) continue;
        if (selfIsTinted) {
          // Phase 7：遮光玻璃 → 普通/染色玻璃 也必须是 caution（双向对称）
          push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：透光玻璃（遮光玻璃阻挡光线传播，替换后光照行为改变）`, false));
        } else {
          push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为玻璃（透明非充能，不截断红石）`, false));
        }
      }
      push(famCand(selfId, 'tinted_glass', 'caution', '遮光玻璃：阻挡光线传播（普通/染色玻璃透光）', false));
      return list.length ? list : null;
    }
    if (shape === 'stained_glass_pane') {
      const selfIsBars = selfId === 'iron_bars';
      for (const id of GLASS_PANES) {
        if (id === selfId) continue;
        if (selfIsBars) {
          // Phase 7：铁栏杆 → 玻璃板 双向 caution
          push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：玻璃板（铁栏杆为不透明金属栏杆，材质/透光/硬度不同，仅作造型替代）`, true));
        } else {
          push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为玻璃板（连接型薄板，保留连接状态）`, true));
        }
      }
      push(famCand(selfId, 'iron_bars', 'caution', '铁栏杆：金属栏杆，连接造型类似但不透光，仅作造型替代', true));
      return list.length ? list : null;
    }
    const DYE_REASON = {
      wool: (zh) => `${zh}羊毛：同为羊毛（完整可充能，16 色互推）`,
      concrete: (zh) => `${zh}混凝土：同为混凝土（完整可充能，16 色互推）`,
      concrete_powder: (zh) => `${zh}混凝土粉末：同为受重力影响的混凝土粉末（16 色互推）`,
      terracotta: (zh) => `${zh}陶瓦：同为陶瓦（16 色互推）`,
      glazed_terracotta: (zh) => `${zh}带釉陶瓦：同为带釉陶瓦（保留 facing）`,
      carpet: (zh) => `${zh}地毯：同为地毯（透明非充能，不阻挡红石）`,
      stained_glass: (zh) => `${zh}染色玻璃：同为染色玻璃（透明非充能，不截断红石）`,
      stained_glass_pane: (zh) => `${zh}染色玻璃板：同为染色玻璃板（连接型薄板，保留连接状态）`,
      shulker_box: (zh) => `${zh}潜影盒：同为潜影盒（容器，保留 facing）`,
      bed: (zh) => `${zh}床：同为床（双格方块，保留 facing/part）`,
      candle: (zh) => `${zh}蜡烛：同为蜡烛（保留 燃尽/点亮 状态）`,
    };
    const zhOfColor = Object.fromEntries(DYE_COLORS);
    for (const id of dyeFamilyMembers(family, selfId)) {
      const colorPart = id.slice(0, -shape.length - 1);
      const zh = shape === 'shulker_box' && colorPart === 'shulker' ? '潜影盒' : zhOfColor[colorPart] || '';
      const baseReason = (DYE_REASON[shape] || ((z) => `${z}：同色系家族`))(zh);
      let reason = baseReason;
      if (shape === 'shulker_box') reason += '；活塞推动潜影盒会破坏掉落';
      push(famCand(selfId, id, 'safe', reason, shape === 'glazed_terracotta' || shape === 'shulker_box' || shape === 'bed' || shape === 'candle' || shape === 'stained_glass_pane'));
    }
    // 混凝土粉末：跨普通实体块（如同色混凝土/陶瓦）标 caution（受重力）
    if (shape === 'concrete_powder') {
      const color = family === 'dye_concrete_powder' ? parseFamily(selfId).color : null;
      if (color) push(famCand(selfId, `${color}_concrete`, 'caution', `${zhOfColor[color]}混凝土：混凝土粉末受重力会下落（遇水凝固），普通混凝土不会——不可等价互换`, false));
    }
    // 染色玻璃 ↔ tinted_glass 标 caution（遮光玻璃阻挡光线传播）
    if (shape === 'stained_glass') {
      push(famCand(selfId, 'tinted_glass', 'caution', '遮光玻璃：阻挡光线传播（染色玻璃透光），仅用于遮光造型替换', false));
    }
    if (shape === 'stained_glass_pane') {
      push(famCand(selfId, 'iron_bars', 'caution', '铁栏杆：金属栏杆不透明、不导电特性不同，仅作造型替代', true));
    }
    if (shape === 'wool') {
    }
    return list.length ? list : null;
  }

  // ── 石材 / 铜材 stairs / slab / wall ──
  if (family === 'stone_stairs' || family === 'stone_slab' || family === 'stone_wall') {
    const base = selfId.endsWith('_stairs') ? selfId.slice(0, -7)
      : selfId.endsWith('_slab') ? selfId.slice(0, -5) : selfId.slice(0, -5);
    const members = stoneFamilyMembers(family, selfId, base);
    const suffixWord = family === 'stone_stairs' ? '楼梯' : family === 'stone_slab' ? '台阶' : '墙';
    for (const id of members) {
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为${suffixWord}（保留${family === 'stone_stairs' ? ' facing/half/shape' : family === 'stone_slab' ? ' type' : ' 连接状态'}）`, true));
    }
    return list.length ? list : null;
  }

  // ── 铁轨 ──
  if (RAIL_IDS.has(selfId) || selfId === 'rail' || selfId.endsWith('_rail')) {
    const rules = RAIL_RULES[selfId] || [];
    return buildList(selfId, rules.map(([id, safety, reason]) => [id, safety, reason, true]));
  }

  // ── 铜灯氧化/涂蜡变种互推 ──
  if (family === 'copper_bulb') {
    for (const id of copperFamilyMembers('copper_bulb', selfId)) {
      const isWaxed = id.startsWith('waxed_');
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为铜灯${isWaxed ? '（涂蜡不变色）' : '（会氧化变色）'}，保留 亮度/点亮 状态`, true));
    }
    return list.length ? list : null;
  }
  if (family === 'copper_door') {
    for (const id of copperFamilyMembers('copper_door', selfId)) {
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为铜门（可徒手及红石开关，保留 facing/half/hinge/open）`, true));
    }
    for (const w of WOOD_TYPES) {
      push(famCand(selfId, `${w.id}_door`, 'safe', `${w.zh}门：木质门同样可徒手与红石开关（不会氧化），保留门状态`, true));
    }
    push(famCand(selfId, 'iron_door', 'caution', '铁门：仅红石信号可开启（不可徒手开关），替换前请确认交互需求', true));
    return list.length ? list : null;
  }
  if (family === 'copper_trapdoor') {
    for (const id of copperFamilyMembers('copper_trapdoor', selfId)) {
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为铜活板门（可徒手及红石开关，保留 facing/half/open）`, true));
    }
    for (const w of WOOD_TYPES) {
      push(famCand(selfId, `${w.id}_trapdoor`, 'safe', `${w.zh}活板门：木质活板门同样可徒手与红石开关（不会氧化），保留朝向与开关状态`, true));
    }
    push(famCand(selfId, 'iron_trapdoor', 'caution', '铁活板门：仅红石信号可开启（不可徒手开关），替换前请确认交互需求', true));
    return list.length ? list : null;
  }

  // ── 玻璃 / 染色玻璃 / 遮光玻璃 ──
  if (selfId === 'glass' || selfId === 'tinted_glass' || (family && family === 'dye_stained_glass')) {
    const selfIsTinted = selfId === 'tinted_glass';
    for (const id of STAINED_GLASSES) {
      if (id === selfId) continue;
      if (id === 'tinted_glass' || selfIsTinted) {
        // Phase 7：遮光玻璃 ↔ 普通/染色玻璃 **双向 caution**（遮光玻璃阻挡光线传播，普通/染色玻璃透光）
        const reason = selfIsTinted
          ? `${resolveBlockInfo(id).name}：透光玻璃（遮光玻璃会阻挡光线传播，替换后光照行为改变）`
          : '遮光玻璃：阻挡光线传播（普通/染色玻璃透光）';
        push(famCand(selfId, id, 'caution', reason, false));
      } else {
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为玻璃（透明非充能，不截断红石）`, false));
      }
    }
    return list.length ? list : null;
  }

  // ── 玻璃板 / 染色玻璃板 / 铁栏杆 ──
  if (selfId === 'glass_pane' || selfId === 'iron_bars' || (family && family === 'dye_stained_glass_pane')) {
    const selfIsBars = selfId === 'iron_bars';
    for (const id of GLASS_PANES) {
      if (id === selfId) continue;
      if (selfIsBars) {
        // Phase 7：铁栏杆 ↔ 玻璃板 **双向 caution**（金属栏杆 vs 玻璃板：材质/透光/硬度不同）
        push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：玻璃板（铁栏杆为不透明金属栏杆，玻璃板透光，材质/硬度不同，仅作造型替代）`, true));
      } else {
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为玻璃板（连接型薄板，保留连接状态）`, true));
      }
    }
    if (selfId !== 'iron_bars') push(famCand(selfId, 'iron_bars', 'caution', '铁栏杆：金属栏杆，连接造型类似但不透光，仅作造型替代', true));
    return list.length ? list : null;
  }

  // ── 树叶（11 种）──
  if (selfId.endsWith('_leaves')) {
    for (const id of LEAVES_IDS) {
      if (id === selfId) continue;
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为树叶（透明非充能，保留 distance/persistent）`, true));
    }
    return list.length ? list : null;
  }

  // ── 珊瑚扇（5 种 × 存活/失活 × 地面/墙上）──
  if (family === 'coral_fan') {
    const isDead = selfId.startsWith('dead_');
    const isWall = selfId.endsWith('_wall_fan');
    for (const t of CORAL_TYPES) {
      const prefix = isDead ? `dead_${t}` : t;
      const id = `${prefix}_coral${isWall ? '_wall_fan' : '_fan'}`;
      if (id === selfId) continue;
      push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为${isDead ? '失活' : '存活'}珊瑚扇（${isWall ? '墙上的' : '地面'}），保留 facing/waterlogged`, true));
    }
    // 存活 ↔ 失活：跨类 caution（存活珊瑚扇需要水，失活可离水）
    if (!isDead) {
      for (const t of CORAL_TYPES) push(famCand(selfId, `dead_${t}_coral${isWall ? '_wall_fan' : '_fan'}`, 'caution', '失活的珊瑚扇：不会像存活珊瑚扇那样需要水，但已失活不再更新', true));
    } else {
      for (const t of CORAL_TYPES) push(famCand(selfId, `${t}_coral${isWall ? '_wall_fan' : '_fan'}`, 'caution', '存活珊瑚扇：需要水才能存活，离开水会失活', true));
    }
    return list.length ? list : null;
  }

  // ── 按钮（石/磨制黑石 vs 木按钮）──
  if (family === 'wood_button' || selfId === 'stone_button' || selfId === 'polished_blackstone_button' || selfId.endsWith('_button')) {
    const isWood = family === 'wood_button';
    if (isWood) {
      for (const id of woodFamilyMembers('wood_button', selfId)) {
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为木按钮（15 刻脉冲、可被箭触发），保留 face/facing/powered`, true));
      }
      for (const id of STONE_BUTTONS) {
        push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：石按钮脉冲 10 刻（木按钮 15 刻）且不能被箭触发——脉冲时长不同`, true));
      }
    } else {
      for (const id of STONE_BUTTONS) {
        if (id === selfId) continue;
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为石质按钮（10 刻脉冲），保留 face/facing/powered`, true));
      }
      for (const w of WOOD_IDS) {
        push(famCand(selfId, `${w}_button`, 'caution', `${woodZhOf(w)}按钮：木按钮脉冲 15 刻且可被箭触发（石按钮 10 刻）——脉冲时长不同`, true));
      }
    }
    return list.length ? list : null;
  }

  // ── 压力板（木压力板 / 石压力板 / 测重压力板）──
  if (family === 'wood_pressure_plate' || STONE_PLATES.includes(selfId) || WEIGHTED_PLATES.includes(selfId) || selfId.endsWith('_pressure_plate')) {
    const isWood = family === 'wood_pressure_plate';
    if (isWood) {
      for (const id of woodFamilyMembers('wood_pressure_plate', selfId)) {
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为木压力板（生物/玩家/掉落物可触发），保留 powered`, true));
      }
      for (const id of STONE_PLATES) push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：石压力板仅生物/玩家触发（掉落物不触发），木压力板掉落物也能触发`, true));
      for (const id of WEIGHTED_PLATES) push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：测重压力板按数量输出信号强度，机制与普通压力板不同`, true));
    } else if (STONE_PLATES.includes(selfId)) {
      for (const id of STONE_PLATES) {
        if (id === selfId) continue;
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为石质压力板（仅生物/玩家触发）`, true));
      }
      for (const w of WOOD_IDS) push(famCand(selfId, `${w}_pressure_plate`, 'caution', `${woodZhOf(w)}压力板：木压力板可被掉落物触发（石压力板仅生物/玩家）`, true));
      for (const id of WEIGHTED_PLATES) push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：测重压力板按数量输出信号强度，机制不同`, true));
    } else {
      for (const id of WEIGHTED_PLATES) {
        if (id === selfId) continue;
        push(famCand(selfId, id, 'safe', `${resolveBlockInfo(id).name}：同为测重压力板（按物品数量输出信号），保留 powered`, true));
      }
      for (const id of STONE_PLATES) push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：普通压力板只输出 0/15 信号，测重压力板按数量分级输出`, true));
      for (const w of WOOD_IDS) push(famCand(selfId, `${w}_pressure_plate`, 'caution', `${woodZhOf(w)}压力板：木压力板可被掉落物触发，与测重压力板机制不同`, true));
    }
    return list.length ? list : null;
  }

  return null;
}

/**
 * Phase 5 · 跨材质家族的特殊方块推荐（铁门 / 铁活板门 / 下界砖栅栏）。
 * 铁门/铁活板门需红石信号 → 与木质互跨标 caution；下界砖栅栏与木栅栏互不连接 → caution。
 */
function buildSpecialFamilyRecommendations(selfId) {
  const list = [];
  const push = (c) => { if (c) list.push(c); };
  if (selfId === 'iron_door') {
    for (const w of WOOD_IDS) {
      push(famCand(selfId, `${w}_door`, 'caution', `${woodZhOf(w)}门：木质门可徒手开关，而铁门仅红石信号才能开启——如需要徒手开关请勿替换`, true));
    }
    for (const id of COPPER_DOOR_VARIANTS) {
      push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：铜门同为红石开启的金属门（材质观感不同）`, true));
    }
    return list;
  }
  if (selfId === 'iron_trapdoor') {
    for (const w of WOOD_IDS) {
      push(famCand(selfId, `${w}_trapdoor`, 'caution', `${woodZhOf(w)}活板门：木质活板门可徒手开关，而铁活板门需红石信号——如需要红石控制请勿替换`, true));
    }
    for (const id of COPPER_TRAPDOOR_VARIANTS) {
      push(famCand(selfId, id, 'caution', `${resolveBlockInfo(id).name}：铜活板门同为红石开启的金属活板门（材质不同）`, true));
    }
    return list;
  }
  if (selfId === 'nether_brick_fence') {
    for (const w of WOOD_IDS) {
      push(famCand(selfId, `${w}_fence`, 'caution', `${woodZhOf(w)}栅栏：木栅栏与下界砖栅栏彼此**不连接**（不同栅栏类型），仅作造型替代`, true));
    }
    return list;
  }
  return list;
}

/** 按分组生成红石安全推荐（按 mode 过滤） */
function buildRedstoneRecommendations(selfId, group) {
  // Phase 5 · 多材质变种家族优先：属于任何家族时，按“同形态家族成员全部互推”驱动推荐
  const fam = parseFamily(selfId);
  if (fam) {
    const famRecs = buildFamilyRecommendations(selfId, fam.family);
    if (famRecs && famRecs.length) return famRecs;
  }
  // 玻璃/遮光玻璃/染色玻璃（非染料形状前缀，单独处理）
  if (selfId === 'glass' || selfId === 'tinted_glass') {
    const famRecs = buildFamilyRecommendations(selfId, 'dye_stained_glass');
    if (famRecs && famRecs.length) return famRecs;
  }
  // 玻璃板 / 铁栏杆
  if (selfId === 'glass_pane' || selfId === 'iron_bars') {
    const famRecs = buildFamilyRecommendations(selfId, 'dye_stained_glass_pane');
    if (famRecs && famRecs.length) return famRecs;
  }
  // 树叶
  if (selfId.endsWith('_leaves')) {
    const famRecs = buildFamilyRecommendations(selfId, 'leaves');
    if (famRecs && famRecs.length) return famRecs;
  }
  // 珊瑚扇
  if (CORAL_TYPES.some((t) => selfId === `${t}_coral_wall_fan` || selfId === `dead_${t}_coral_wall_fan`
    || selfId === `${t}_coral_fan` || selfId === `dead_${t}_coral_fan`)) {
    const famRecs = buildFamilyRecommendations(selfId, 'coral_fan');
    if (famRecs && famRecs.length) return famRecs;
  }
  // 石按钮 / 磨制黑石按钮 / 测重压力板 / 石压力板（非木家族前缀）
  if (selfId === 'stone_button' || selfId === 'polished_blackstone_button') {
    const famRecs = buildFamilyRecommendations(selfId, 'button');
    if (famRecs && famRecs.length) return famRecs;
  }
  if (STONE_PLATES.includes(selfId) || WEIGHTED_PLATES.includes(selfId)) {
    const famRecs = buildFamilyRecommendations(selfId, 'pressure_plate');
    if (famRecs && famRecs.length) return famRecs;
  }
  // 铁门 / 铁活板门 / 下界砖栅栏（跨材质家族，非木材家族前缀）
  if (selfId === 'iron_door' || selfId === 'iron_trapdoor' || selfId === 'nether_brick_fence') {
    const spRecs = buildSpecialFamilyRecommendations(selfId);
    if (spRecs && spRecs.length) return spRecs;
  }
  switch (group) {
    case 'full_conductive': {
      const list = buildList(selfId, [
        ...CONDUCTIVE_SAFE_POOL,
        ...CONDUCTIVE_TAIL_POOL,
        ...CONDUCTIVE_CAUTION,
      ]);
      // 同组内的其它实体可充能方块也补齐为 safe（更贴近“同性质替换”），
      // 但把“填充类/贵金属/混凝土”放在推荐末尾，避免顶掉廉价建材的首推位置。
      const TAIL_PRIORITY = new Set(['grass_block', 'dirt', 'gold_block', 'diamond_block',
        'emerald_block', 'amethyst_block', 'copper_block', 'tnt',
        'white_concrete', 'yellow_concrete', 'red_concrete', 'black_concrete', 'blue_concrete',
        'green_concrete', 'orange_concrete', 'purple_concrete', 'cyan_concrete', 'lime_concrete']);
      for (const b of BLOCKS) {
        if (b.id === selfId) continue;
        if (classifyGroupById(b.id) !== 'full_conductive') continue;
        if (list.some((c) => c.id === b.id)) continue;
        list.push(makeCandidate(b.id, 'safe', `${b.name}：完整实体可充能方块，与当前方块红石性质完全等价`, false));
      }
      const front = list.filter((c) => c.safety === 'safe' && !TAIL_PRIORITY.has(c.id));
      const tail = list.filter((c) => c.safety === 'safe' && TAIL_PRIORITY.has(c.id));
      const caution = list.filter((c) => c.safety !== 'safe');
      return [...front, ...tail, ...caution];
    }
    case 'transparent_non_conductive': {
      // 地毯/苔藓地毯：推荐其它地毯 + 半砖（不阻挡红石、可防刷怪）
      if (selfId.endsWith('_carpet') || selfId === 'moss_carpet') {
        const carpetList = buildList(selfId, CARPET_SAFE_POOL);
        return carpetList;
      }
      const list = buildList(selfId, [...TRANSPARENT_SAFE_POOL, ...TRANSPARENT_CAUTION]);
      // 同组其它透明方块补齐
      for (const b of BLOCKS) {
        if (b.id === selfId) continue;
        if (classifyGroupById(b.id) !== 'transparent_non_conductive') continue;
        if (list.some((c) => c.id === b.id)) continue;
        list.push(makeCandidate(b.id, 'safe', `${b.name}：透明非充能方块，不截断红石信号`, false));
      }
      // Phase 3：追加真实地毯（透明非充能）作为额外可选
      for (const cid of ['white_carpet', 'red_carpet', 'moss_carpet']) {
        if (cid === selfId) continue;
        if (list.some((c) => c.id === cid)) continue;
        list.push(makeCandidate(cid, 'safe', '地毯：透明非充能、不阻挡红石，可防刷怪', false));
      }
      return list;
    }
    case 'immovable': {
      // 投掷器 / 发射器：虽属 immovable 容器族，但彼此互换有明确行为差异 → 走 redstone 元件规则（caution）
      if (selfId === 'dropper' || selfId === 'dispenser') {
        const rules = REDSTONE_COMPONENT_RULES[selfId] || [];
        return buildList(selfId, rules);
      }
      // Phase 5 · 容器/工作站：优先推荐其他容器/工作站（同为不可推动容器），并保留原有止推块推荐
      if (WORKSTATION_IDS.includes(selfId)) {
        const list = [];
        // 优先保留纯止推块与原有 immovable 池（保证 furnace/blast_furnace/smoker/barrel/chest 的既有推荐顺序）
        const base = buildList(selfId, [...IMMOVABLE_SAFE_POOL, ...IMMOVABLE_CAUTION]);
        for (const c of base) if (c && !list.some((x) => x.id === c.id)) list.push(c);
        // 再推荐其他容器/工作站
        for (const id of WORKSTATION_IDS) {
          if (id === selfId) continue;
          if (list.some((x) => x.id === id)) continue;
          const c = makeCandidate(id, 'safe', `${resolveBlockInfo(id).name}：同为不可推动的容器/工作站，可作止推限位块（注意功能不同）`, false);
          if (c) list.push(c);
        }
        return list;
      }
      const list = buildList(selfId, [...IMMOVABLE_SAFE_POOL, ...IMMOVABLE_CAUTION]);
      for (const b of BLOCKS) {
        if (b.id === selfId) continue;
        if (classifyGroupById(b.id) !== 'immovable') continue;
        if (list.some((c) => c.id === b.id)) continue;
        list.push(makeCandidate(b.id, 'safe', `${b.name}：不可被活塞推动，可安全用作止推限位块`, false));
      }
      return list;
    }
    case 'slime_honey': {
      const other = SLIME_HONEY_MAP[selfId];
      const list = [];
      if (other) {
        list.push(makeCandidate(
          other,
          'safe',
          `${other === 'honey_block' ? '蜂蜜块' : '粘液块'}：同为粘性方块且彼此不粘连，适合交错铺设大型飞行器（slime↔honey 互不粘连）`,
          false
        ));
      }
      // 明确 caution：其它方块都不是粘性块
      list.push(makeCandidate('glowstone', 'caution', '萤石：可被推动但不具粘性，不能代替粘性方块', false));
      list.push(makeCandidate('redstone_block', 'caution', '红石块：不具粘性，不能代替粘性方块', false));
      return list.filter(Boolean);
    }
    case 'redstone_component': {
      // 铁轨类（rail / powered_rail / detector_rail / activator_rail）→ 精准铁轨功能对比（caution，保留 shape）
      if (RAIL_IDS.has(selfId) || selfId === 'rail' || selfId.endsWith('_rail')) {
        const railRules = RAIL_RULES[selfId] || [];
        return buildList(selfId, railRules.map(([id, safety, reason]) => [id, safety, reason, true]));
      }
      const rules = REDSTONE_COMPONENT_RULES[selfId] || [];
      const list = buildList(selfId, rules);
      // 兜底：所有红石元件都标 caution，给一个通用差异提醒
      if (list.length === 0) {
        list.push(makeCandidate('piston', 'caution', '活塞：红石机械元件，功能差异较大，替换前请确认逻辑', false));
      }
      return list;
    }
    case 'light_source': {
      // Phase 5/7：火把/灯笼/营火 的 普通 ↔ 灵魂 变体（亮度/驱赶猪灵差异 → caution），
      // 并继续合并 LIGHT_SOURCE_RULES 的原有光源推荐（不再提前 return 只剩 1 条）
      const SOUL_PAIRS = {
        torch: 'soul_torch', soul_torch: 'torch',
        wall_torch: 'soul_wall_torch', soul_wall_torch: 'wall_torch',
        lantern: 'soul_lantern', soul_lantern: 'lantern',
        campfire: 'soul_campfire', soul_campfire: 'campfire',
      };
      const soulLabel = (id) => (id.includes('campfire') ? '营火' : id.includes('lantern') ? '灯笼' : '火把');
      if (SOUL_PAIRS[selfId]) {
        const other = SOUL_PAIRS[selfId];
        // 灵魂变体与普通变体：亮度不同（灵魂火把 10 vs 火把 14）、能驱赶猪灵，并仍可被红石控制行为一致 → caution
        const soulRec = buildList(selfId, [
          [other, 'caution', `${resolveBlockInfo(other).name}：同为${soulLabel(selfId)}（${selfId.startsWith('soul_') ? '普通' : '灵魂'}变体，亮度${selfId.startsWith('soul_') ? '更高' : '略低'}且${selfId.startsWith('soul_') ? '不驱赶' : '可驱赶'}猪灵）`, true],
        ]);
        // 灵魂变体没有独立的 LIGHT_SOURCE_RULES：回退使用对应普通变体的光源规则（如 soul_lantern → lantern 的规则）
        const baseRules = LIGHT_SOURCE_RULES[selfId] || LIGHT_SOURCE_RULES[other] || [];
        const baseRecs = buildList(selfId, baseRules);
        const merged = [...soulRec];
        for (const c of baseRecs) {
          if (!c || merged.some((x) => x.id === c.id)) continue;
          merged.push(c);
        }
        return merged;
      }
      const rules = LIGHT_SOURCE_RULES[selfId] || [];
      return buildList(selfId, rules);
    }
    case 'stairs': {
      return buildList(selfId, STAIRS_SAFE_POOL.map(([id, safety, reason]) => [id, safety, reason, true]));
    }
    case 'slab': {
      // 真实半砖族：推荐其它真实半砖（保留 type 属性），而不是把完整方块标 safe
      const list = buildList(selfId, [
        ...REAL_SLAB_SAFE_POOL.map(([id, safety, reason]) => [id, safety, reason, true]),
        ...REAL_SLAB_CAUTION,
      ]);
      // 补上同组（其它 *_slab）方块
      for (const b of BLOCKS) {
        if (b.id === selfId) continue;
        if (classifyGroupById(b.id) !== 'slab') continue;
        if (list.some((c) => c.id === b.id)) continue;
        list.push(makeCandidate(b.id, 'safe', `${b.name}：同为半砖族，替换保留 type 属性`, true));
      }
      // 旧的 stone_slab 规则仍保留兼容（补充 caution 说明）
      if (selfId === 'stone_slab') {
        const old = SLAB_RULES.stone_slab || [];
        for (const [id2, safety2, reason2] of old) {
          if (list.some((c) => c.id === id2)) continue;
          list.push(makeCandidate(id2, safety2, reason2, false));
        }
      }
      return list;
    }
    case 'wall': {
      // 墙类同族替换保留 north/east/south/west/up 连接状态；跨族完整方块仅 caution
      const list = buildList(selfId, [
        ...REAL_WALL_SAFE_POOL.map(([id, safety, reason]) => [id, safety, reason, true]),
        ...REAL_WALL_CAUTION,
      ]);
      // 补上同组其它墙
      for (const b of BLOCKS) {
        if (b.id === selfId) continue;
        if (classifyGroupById(b.id) !== 'wall') continue;
        if (list.some((c) => c.id === b.id)) continue;
        list.push(makeCandidate(b.id, 'safe', `${b.name}：同为墙类连接型方块，保留连接状态`, true));
      }
      return list;
    }
    case 'trapdoor': {
      // 铁活板门：木质活板门虽造型等价，但木质可徒手开关、铁质需红石信号 → 替代时标 caution
      if (selfId === 'iron_trapdoor') {
        return buildList(selfId, [
          ['oak_trapdoor', 'caution', '橡木活板门：木质活板门可徒手开关，而铁活板门必须红石信号才能开启——如需要红石控制请勿替换', true],
          ['spruce_trapdoor', 'caution', '云杉木活板门：可徒手开关（铁活板门需红石信号）', true],
          ['birch_trapdoor', 'caution', '白桦木活板门：可徒手开关（铁活板门需红石信号）', true],
        ]);
      }
      const list = buildList(selfId, [
        ...REAL_TRAPDOOR_SAFE_POOL.map(([id, safety, reason]) => [id, safety, reason, true]),
        ...REAL_TRAPDOOR_CAUTION.map(([id, safety, reason]) => [id, safety, reason, true]),
      ]);
      return list;
    }
    case 'ice': {
      const rules = ICE_RULES[selfId] || [];
      return buildList(selfId, rules);
    }
    case 'wood_planks': {
      return buildList(selfId, WOOD_PLANKS_SAFE_POOL);
    }
    default: {
      // other：尽力按名称启发式给一个保守建议
      const list = [];
      if (idIsStairsLike(selfId)) {
        list.push(...buildList(selfId, STAIRS_SAFE_POOL.map(([id, safety, reason]) => [id, safety, reason, true])));
      }
      return list;
    }
  }
}

/** 名称启发式：判断 id 是否楼梯类 */
function idIsStairsLike(id) {
  return /(_stairs|^stairs)/.test(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. recommendReplacements（aesthetic 模式）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 建筑换肤推荐：同材质家族 / 相近色系。
 * 优先：同分类 → 同 pattern 家族 → 相近色系。
 */
function buildAestheticRecommendations(selfId) {
  const self = BLOCK_MAP[selfId] || resolveBlockInfo(selfId);
  const selfCat = self.category;
  const selfPattern = self.pattern;
  const candidates = [];
  const seen = new Set([selfId]);

  const push = (b, safety, reason) => {
    if (!b || seen.has(b.id)) return;
    seen.add(b.id);
    candidates.push(makeCandidate(b.id, safety, reason, false));
  };

  // 0) Phase 5 · 多材质变种家族：aesthetic 模式也按同家族全材质换肤
  {
    const fam = parseFamily(selfId);
    let famRecs = null;
    const SOUL_PAIRS = {
      torch: 'soul_torch', soul_torch: 'torch', wall_torch: 'soul_wall_torch', soul_wall_torch: 'wall_torch',
      lantern: 'soul_lantern', soul_lantern: 'lantern', campfire: 'soul_campfire', soul_campfire: 'campfire',
    };
    if (SOUL_PAIRS[selfId]) {
      const other = SOUL_PAIRS[selfId];
      // Phase 7：不再提前 return 仅返回 1 条 —— 灵魂配对作为 caution 推入候选，随后继续走同分类/同 pattern 换肤推荐
      const label = selfId.includes('campfire') ? '营火' : selfId.includes('lantern') ? '灯笼' : '火把';
      const soulCand = makeCandidate(other, 'caution', `${resolveBlockInfo(other).name}：同为${label}（普通↔灵魂变体，亮度/驱赶猪灵差异）`, true);
      if (soulCand) { seen.add(soulCand.id); candidates.push(soulCand); }
    }
    if (fam) famRecs = buildFamilyRecommendations(selfId, fam.family);
    else if (selfId === 'glass' || selfId === 'tinted_glass') famRecs = buildFamilyRecommendations(selfId, 'dye_stained_glass');
    else if (selfId === 'glass_pane' || selfId === 'iron_bars') famRecs = buildFamilyRecommendations(selfId, 'dye_stained_glass_pane');
    else if (selfId.endsWith('_leaves')) famRecs = buildFamilyRecommendations(selfId, 'leaves');
    else if (selfId === 'stone_button' || selfId === 'polished_blackstone_button') famRecs = buildFamilyRecommendations(selfId, 'button');
    else if (STONE_PLATES.includes(selfId) || WEIGHTED_PLATES.includes(selfId)) famRecs = buildFamilyRecommendations(selfId, 'pressure_plate');
    else if (CORAL_TYPES.some((t) => selfId === `${t}_coral_wall_fan` || selfId === `dead_${t}_coral_wall_fan` || selfId === `${t}_coral_fan` || selfId === `dead_${t}_coral_fan`)) famRecs = buildFamilyRecommendations(selfId, 'coral_fan');
    else if (selfId === 'iron_door' || selfId === 'iron_trapdoor' || selfId === 'nether_brick_fence') famRecs = buildSpecialFamilyRecommendations(selfId);
    if (famRecs && famRecs.length) {
      return famRecs;
    }
  }

  // 0) Phase 3 · 真实生电方块（不在 66 色板，但属于 slab/wall/trapdoor/stairs/铁轨 家族）：
  //    优先推荐同家族的真实换肤方块（保留造型属性）
  const paletteKnown = Boolean(BLOCK_MAP[selfId]);
  const familyGroup = resolvePropertyGroup(selfId);
  const isRailSelf = selfId === 'rail' || selfId.endsWith('_rail');
  if (!paletteKnown && (familyGroup === 'slab' || familyGroup === 'wall' || familyGroup === 'trapdoor'
    || familyGroup === 'stairs' || familyGroup === 'ice' || isRailSelf)) {
    const familyPool = familyGroup === 'slab' ? REAL_SLAB_SAFE_POOL
      : familyGroup === 'wall' ? REAL_WALL_SAFE_POOL
        : familyGroup === 'trapdoor' ? REAL_TRAPDOOR_SAFE_POOL
          : familyGroup === 'stairs' ? STAIRS_SAFE_POOL
            : familyGroup === 'ice' ? (ICE_RULES[selfId] || [])
              : (RAIL_RULES[selfId] || []);
    for (const [id, , reason] of familyPool) {
      if (id === selfId) continue;
      const info = resolveBlockInfo(id);
      if (!info.zhName) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      candidates.push(makeCandidate(id, 'safe', `同家族换肤：${reason}`, true));
    }
    return candidates;
  }

  // 0b) Phase 3 · 不在色板的容器/止推类（barrel/blast_furnace/smoker/…）：按 immovable 家族推荐
  if (!paletteKnown && familyGroup === 'immovable') {
    const immPool = ['furnace', 'chest', 'obsidian', 'blast_furnace', 'smoker', 'barrel'];
    for (const id of immPool) {
      if (id === selfId) continue;
      const info = resolveBlockInfo(id);
      if (!info.zhName && !BLOCK_MAP[id]) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      candidates.push(makeCandidate(id, 'safe', '同为不可推动的容器/止推方块，换肤后可保持止推逻辑', false));
    }
    return candidates;
  }

  // 1) 同分类优先
  for (const b of BLOCKS) {
    if (b.id === selfId || b.category !== selfCat) continue;
    push(b, 'safe', `同属「${selfCat}」分类，色系/材质相近，可直接换肤`);
  }
  // 2) 同 pattern 家族（跨分类也推荐，但标 caution 以提示材质差异）
  if (selfPattern) {
    for (const b of BLOCKS) {
      if (seen.has(b.id) || b.pattern !== selfPattern) continue;
      push(b, 'caution', `同 pattern「${selfPattern}」材质家族，但分属不同分类，换肤前请确认风格`);
    }
  }
  // 3) 同为彩色建材的色系互换（混凝土↔羊毛）
  if (selfCat === 'color') {
    for (const b of BLOCKS) {
      if (seen.has(b.id)) continue;
      if (b.category === 'color' || b.pattern === 'wool' || b.pattern === 'smooth') {
        push(b, 'caution', '彩色建材色系互换（注意混凝土/羊毛的材质观感差异）');
      }
    }
  }
  return candidates;
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. recommendReplacements（统一入口）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 推荐同性质替换方块（不含自身）。
 *
 * @param {string} blockIdOrMcId 短 ID / `minecraft:*` / 模组 ID
 * @param {{ mode?: 'redstone' | 'aesthetic', limit?: number }} [opts]
 * @returns {Array<{ id: string, mcId: string, name: string, color: string,
 *   safety: 'safe' | 'caution', reason: string, preserveProperties: boolean }>}
 */
export function recommendReplacements(blockIdOrMcId, { mode = 'redstone', limit = 10 } = {}) {
  const info = resolveBlockInfo(blockIdOrMcId);
  const id = info.id;
  const max = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 10;
  if (max <= 0) return [];

  const cls = classifyBlockProperties(id);
  let list = mode === 'aesthetic'
    ? buildAestheticRecommendations(id)
    : buildRedstoneRecommendations(id, cls.propertyGroup);

  // 排序：safe 在前，caution 在后；保持插入顺序稳定
  list = list.slice().sort((a, b) => {
    const sa = a.safety === 'safe' ? 0 : 1;
    const sb = b.safety === 'safe' ? 0 : 1;
    return sa - sb;
  });

  // 去除自身 + 去重 + 截断
  const seen = new Set([id]);
  const out = [];
  for (const item of list) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. applyBlockReplacement
// ─────────────────────────────────────────────────────────────────────────────

/** 需要保留方块状态的“兼容家族”判定 */
function arePropertyCompatible(fromId, toId) {
  // 注意：使用 resolvePropertyGroup（含名称启发式），才能识别 *_slab / *_wall / *_trapdoor 等真实生电方块
  const gFrom = resolvePropertyGroup(fromId);
  const gTo = resolvePropertyGroup(toId);
  // ── Phase 5 · 多材质变种家族：同形态家族才可保留 properties（跨形态不兼容）──
  const fFrom = parseFamily(fromId);
  const fTo = parseFamily(toId);
  if (fFrom && fTo && fFrom.family === fTo.family) {
    // 同 family（含 wood_sign / wood_wall_sign 等子形态，完全相同才匹配）→ 保留属性
    return true;
  }
  // 标识牌子形态严格匹配：只有同子形态才允许保留属性
  const signSub = (id) => { const f = parseFamily(id); return f ? f.family : null; };
  const isSignFam = (f) => Boolean(f && f.startsWith('wood_') && f.endsWith('sign'));
  // 玻璃 / 染色玻璃 / 遮光玻璃：都不带状态，但同组可保留（无属性，安全）
  if (gFrom === 'transparent_non_conductive' && gTo === 'transparent_non_conductive') return false;
  // 玻璃板 ↔ 玻璃板 / 同族玻璃板（连接状态通用）
  if (gFrom === 'glass_pane' && gTo === 'glass_pane') return true;
  // 树叶 ↔ 树叶（distance/persistent/waterlogged 通用）
  if (gFrom === 'leaves' && gTo === 'leaves') return true;
  // 原木/柱体 ↔ 原木/柱体（axis 通用）
  if (gFrom === 'wood_log' && gTo === 'wood_log') return true;
  // 栅栏门 / 栅栏 / 门 / 按钮 / 压力板 / 告示牌 / 珊瑚扇
  if (gFrom === 'fence_gate' && gTo === 'fence_gate') return true;
  if (gFrom === 'fence' && gTo === 'fence') return true;
  if (gFrom === 'door' && gTo === 'door') return true;
  if (gFrom === 'button' && gTo === 'button') return true;
  if (gFrom === 'pressure_plate' && gTo === 'pressure_plate') return true;
  if (gFrom === 'sign' && gTo === 'sign') {
    return isSignFam(signSub(fromId)) && signSub(fromId) === signSub(toId);
  }
  if (gFrom === 'coral_fan' && gTo === 'coral_fan') return true;
  if (gFrom === 'shulker_box' && gTo === 'shulker_box') return true;
  if (gFrom === 'bed' && gTo === 'bed') return true;
  // 楼梯↔楼梯
  if (gFrom === 'stairs' && gTo === 'stairs') return true;
  // 半砖↔半砖（type=top/bottom/double 通用）
  if (gFrom === 'slab' && gTo === 'slab') return true;
  // 墙↔墙（north/east/south/west/up 连接状态通用）
  if (gFrom === 'wall' && gTo === 'wall') return true;
  // 活板门↔活板门（facing/half/open 通用）
  if (gFrom === 'trapdoor' && gTo === 'trapdoor') return true;
  // 铁轨↔铁轨（rail / powered_rail / detector_rail / activator_rail 的 shape 通用）
  const isRail = (id) => id === 'rail' || id.endsWith('_rail');
  if (isRail(fromId) && isRail(toId)) return true;
  // 活塞 ↔ 粘性活塞
  if ((fromId === 'piston' && toId === 'sticky_piston') || (fromId === 'sticky_piston' && toId === 'piston')) return true;
  // 投掷器 ↔ 发射器
  if ((fromId === 'dropper' && toId === 'dispenser') || (fromId === 'dispenser' && toId === 'dropper')) return true;
  // 红石粉 ↔ 红石粉（同名时本就兼容）
  return false;
}

/**
 * 纯函数批量替换：把所有匹配 `fromBlock` 的体素替换成 `toBlock`。
 *
 * - 不修改传入的 `voxels` 原数组/原对象（浅拷贝生成新数组）。
 * - 若新旧方块同属需要保留方块状态（`properties`）的家族且 `preserveCompatibleProperties === true`，
 *   则保留 `properties`；否则清除旧 `properties`，避免写出非法方块状态。
 *
 * @param {Array<{x:number,y:number,z:number,block:string,properties?:Record<string,string>}>} voxels
 * @param {{ fromBlock?: string, toBlock?: string, preserveCompatibleProperties?: boolean }} [opts]
 * @returns {{ voxels: Array<object>, replacedCount: number }}
 */
export function applyBlockReplacement(voxels, { fromBlock, toBlock, preserveCompatibleProperties = true } = {}) {
  if (!Array.isArray(voxels)) return { voxels: [], replacedCount: 0 };
  const fromId = normalizeBlockId(fromBlock);
  const toId = normalizeBlockId(toBlock);
  if (!fromBlock || !toBlock) {
    // 无效参数：原样返回浅拷贝，不改变任何体素
    return { voxels: voxels.map((v) => (v && typeof v === 'object' ? { ...v } : v)), replacedCount: 0 };
  }

  const compatible = arePropertyCompatible(fromId, toId);
  const keepProps = compatible && preserveCompatibleProperties === true;

  let replacedCount = 0;
  const next = voxels.map((v) => {
    if (!v || typeof v !== 'object') return v;
    const current = normalizeBlockId(v.block);
    if (current !== fromId) return v; // 未命中：保持原引用不变（不破坏其它对象）
    replacedCount++;
    const cloned = { ...v, block: toId };
    if (keepProps) {
      // 保留 properties（浅拷贝，避免共享引用）
      if (v.properties && typeof v.properties === 'object') {
        cloned.properties = { ...v.properties };
      }
    } else {
      delete cloned.properties;
    }
    return cloned;
  });

  return { voxels: next, replacedCount };
}

export default {
  PROPERTY_GROUPS,
  classifyBlockProperties,
  recommendReplacements,
  applyBlockReplacement,
};
