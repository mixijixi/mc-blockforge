/**
 * BlockForge Studio · Minecraft 方块词典与材料清单统计（Phase 6：接入官方 zh_cn 译名库）
 * ---------------------------------------------------------------------------
 * 纯 ESM 模块：不依赖 window / document / 任何第三方库，可在 Node.js 与浏览器中直接使用。
 * 契约来源：ARCHITECTURE.md（Phase 2 · 第 4 节）+ Phase 3 生电投影真实译名库 + Phase 6 动态译名注入。
 *
 * 约定：
 *   - 所有颜色统一为 6 位小写 `#rrggbb`
 *   - `transparent` 仅 glass / water / slime_block / honey_block 为 true
 *   - `emissive` 仅 glowstone / sea_lantern / redstone_lamp / lantern 为 true
 *   - Phase 1 的 42 种方块 id / 字段保持完全不变（向后兼容）
 *   - Phase 3：`MC_ZH_NAMES` 提供 180+ 真实原版方块的官方简体中文译名，
 *     由 `resolveBlockInfo` 用于冷门/投影方块的 `name` 与 `textureHint`
 *   - Phase 6：`registerExternalZhNames` 可动态注入 Mojang `zh_cn.json` 官方译名
 *     （存于内部 `externalZhNames`，优先级高于静态 `MC_ZH_NAMES`，不破坏冻结常量）
 */

/** 六大方块分类（供 UI 过滤栏使用） */
export const BLOCK_CATEGORIES = Object.freeze([
  { id: 'basic', name: '建筑基础' },
  { id: 'nature', name: '木材与自然' },
  { id: 'ore', name: '矿石与发光' },
  { id: 'decor', name: '装饰与红石' },
  { id: 'color', name: '彩色建材' },
  { id: 'redstone', name: '红石与机械' },
]);

/** 合法的程序化纹理 pattern 取值（Phase 1 + Phase 2 红石/建筑扩展） */
export const BLOCK_PATTERNS = Object.freeze([
  // Phase 1
  'grass',
  'noise',
  'bricks',
  'planks',
  'log',
  'leaves',
  'glass',
  'water',
  'ore_block',
  'glow',
  'bookshelf',
  'crafting',
  'tnt',
  'smooth',
  'pillar',
  // Phase 2（红石 / 机械 / 高频建筑）
  'redstone',
  'piston',
  'observer',
  'slime',
  'honey',
  'wool',
  'slab',
  'stairs',
  'container',
]);

/** 颜色格式校验：必须是 6 位标准 #rrggbb（小写） */
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/;

/** 未知方块的统一回退命名空间 ID（getBlockMcId 契约） */
const FALLBACK_MC_ID = 'minecraft:stone';

/** 未知/冷门方块的兜底元数据（resolveBlockInfo 契约） */
const UNKNOWN_COLOR = '#7d8ba1';

/**
 * 内部工具：构造一条不可变方块记录。
 * topColor 缺省时回退到 color，bottomColor 缺省时回退到 color。
 */
function defBlock(id, mcId, name, category, color, topColor, bottomColor, pattern, transparent = false, emissive = false) {
  return Object.freeze({
    id,
    mcId,
    name,
    category,
    color,
    topColor: topColor || color,
    bottomColor: bottomColor || color,
    pattern,
    transparent: Boolean(transparent),
    emissive: Boolean(emissive),
  });
}

/**
 * 66 种经典 Minecraft 方块词典。
 * 顺序：基础 → 矿石发光 → 自然 → 装饰 → 彩色 → 红石与机械（Phase 2 新增）。
 * id 为短 ID，mcId 为完整命名空间 ID。
 */
export const BLOCKS = Object.freeze([
  // ───────────────────────── basic · 建筑基础 ─────────────────────────
  defBlock('grass_block', 'minecraft:grass_block', '草方块', 'basic', '#8a6b44', '#5fa544', '#8a6b44', 'grass'),
  defBlock('dirt', 'minecraft:dirt', '泥土', 'basic', '#8b6a45', '#8b6a45', '#7a5c3b', 'noise'),
  defBlock('stone', 'minecraft:stone', '石头', 'basic', '#8a8a8e', '#929296', '#7e7e82', 'noise'),
  defBlock('cobblestone', 'minecraft:cobblestone', '圆石', 'basic', '#7f7f83', '#8a8a8e', '#74747a', 'noise'),
  defBlock('stone_bricks', 'minecraft:stone_bricks', '石砖', 'basic', '#7e7e82', '#86868a', '#76767a', 'bricks'),
  defBlock('deepslate_bricks', 'minecraft:deepslate_bricks', '深板岩砖', 'basic', '#45444a', '#4c4b52', '#3e3d43', 'bricks'),
  defBlock('bricks', 'minecraft:bricks', '红砖块', 'basic', '#9c4e3d', '#a4553f', '#8a4233', 'bricks'),
  defBlock('quartz_block', 'minecraft:quartz_block', '石英块', 'basic', '#ebe6dc', '#f2eee6', '#e2dccf', 'smooth'),
  defBlock('obsidian', 'minecraft:obsidian', '黑曜石', 'basic', '#140d1c', '#1b1226', '#0e0814', 'noise'),
  defBlock('sandstone', 'minecraft:sandstone', '砂岩', 'basic', '#dcd0a0', '#e6dbb0', '#cdbf8c', 'smooth'),
  // Phase 2 · 高频建筑材料
  defBlock('smooth_stone', 'minecraft:smooth_stone', '平滑石头', 'basic', '#9d9d9f', '#a6a6a8', '#949496', 'smooth'),
  defBlock('polished_deepslate', 'minecraft:polished_deepslate', '磨制深板岩', 'basic', '#3f3e44', '#46454b', '#38373d', 'smooth'),
  defBlock('stone_slab', 'minecraft:stone_slab', '石台阶', 'basic', '#96969a', '#a2a2a6', '#8a8a8e', 'slab'),
  defBlock('stone_brick_stairs', 'minecraft:stone_brick_stairs', '石砖楼梯', 'basic', '#7e7e82', '#86868a', '#76767a', 'stairs'),

  // ───────────────────────── ore · 矿石与发光 ─────────────────────────
  defBlock('glowstone', 'minecraft:glowstone', '荧石', 'ore', '#c68d40', '#e0a955', '#8a5c22', 'glow', false, true),
  defBlock('sea_lantern', 'minecraft:sea_lantern', '海晶灯', 'ore', '#a6d2c9', '#c4e8e0', '#7fb4aa', 'glow', false, true),
  defBlock('redstone_lamp', 'minecraft:redstone_lamp', '红石灯', 'ore', '#b8753a', '#d08e4c', '#8f5626', 'glow', false, true),
  defBlock('lantern', 'minecraft:lantern', '灯笼', 'ore', '#c98a2e', '#e0a84a', '#8f5e1e', 'glow', false, true),
  defBlock('iron_block', 'minecraft:iron_block', '铁块', 'ore', '#dcdcdc', '#e6e6e6', '#cfcfcf', 'ore_block'),
  defBlock('gold_block', 'minecraft:gold_block', '金块', 'ore', '#f6d13a', '#ffe05a', '#e0b82c', 'ore_block'),
  defBlock('diamond_block', 'minecraft:diamond_block', '钻石块', 'ore', '#4fe0e0', '#6ff0f0', '#3cc8c8', 'ore_block'),
  defBlock('emerald_block', 'minecraft:emerald_block', '绿宝石块', 'ore', '#2fd36a', '#4ae885', '#22b856', 'ore_block'),
  defBlock('amethyst_block', 'minecraft:amethyst_block', '紫水晶块', 'ore', '#8e5fd0', '#a274e0', '#7a4cbd', 'ore_block'),
  defBlock('copper_block', 'minecraft:copper_block', '铜块', 'ore', '#c06a42', '#d07a52', '#a85836', 'ore_block'),

  // ───────────────────────── nature · 木材与自然 ─────────────────────────
  defBlock('oak_log', 'minecraft:oak_log', '橡木原木', 'nature', '#6b5232', '#9a7d4d', '#6b5232', 'log'),
  defBlock('oak_planks', 'minecraft:oak_planks', '橡木木板', 'nature', '#b8945a', '#c09c62', '#a98550', 'planks'),
  defBlock('spruce_planks', 'minecraft:spruce_planks', '云杉木板', 'nature', '#7a5a34', '#86633b', '#6e502e', 'planks'),
  defBlock('birch_planks', 'minecraft:birch_planks', '白桦木板', 'nature', '#d7c38c', '#e0cd98', '#cbb680', 'planks'),
  defBlock('dark_oak_planks', 'minecraft:dark_oak_planks', '深色橡木木板', 'nature', '#4a3218', '#54391c', '#3f2a13', 'planks'),
  defBlock('oak_leaves', 'minecraft:oak_leaves', '橡树树叶', 'nature', '#4a8a2e', '#56992f', '#3f7c27', 'leaves'),
  defBlock('glass', 'minecraft:glass', '玻璃', 'nature', '#cfe8ef', '#dff2f7', '#b7d6df', 'glass', true, false),
  defBlock('water', 'minecraft:water', '水', 'nature', '#3a6fd8', '#4a80e6', '#2f5dc0', 'water', true, false),
  // Phase 2 · 高频木/自然
  defBlock('oak_stairs', 'minecraft:oak_stairs', '橡木楼梯', 'nature', '#b8945a', '#c09c62', '#a98550', 'stairs'),

  // ───────────────────────── decor · 装饰与红石 ─────────────────────────
  defBlock('bookshelf', 'minecraft:bookshelf', '书架', 'decor', '#9a7a4a', '#c09c62', '#b8945a', 'bookshelf'),
  defBlock('crafting_table', 'minecraft:crafting_table', '工作台', 'decor', '#9b6a3a', '#b07c48', '#8a5a30', 'crafting'),
  defBlock('tnt', 'minecraft:tnt', 'TNT', 'decor', '#b9342b', '#c94a3a', '#8a2a22', 'tnt'),
  defBlock('nether_bricks', 'minecraft:nether_bricks', '下界砖块', 'decor', '#2f1d21', '#3a2428', '#26161a', 'bricks'),
  // Phase 2 · 容器 / 装饰
  defBlock('furnace', 'minecraft:furnace', '熔炉', 'decor', '#8a8a8e', '#9a9a9e', '#7a7a7e', 'container'),
  defBlock('chest', 'minecraft:chest', '箱子', 'decor', '#a98145', '#b98f52', '#97713a', 'container'),

  // ───────────────────────── color · 彩色建材 ─────────────────────────
  defBlock('white_concrete', 'minecraft:white_concrete', '白色混凝土', 'color', '#e3e3e3', '#e3e3e3', '#e3e3e3', 'smooth'),
  defBlock('black_concrete', 'minecraft:black_concrete', '黑色混凝土', 'color', '#08080a', '#08080a', '#08080a', 'smooth'),
  defBlock('red_concrete', 'minecraft:red_concrete', '红色混凝土', 'color', '#a12722', '#a12722', '#a12722', 'smooth'),
  defBlock('green_concrete', 'minecraft:green_concrete', '绿色混凝土', 'color', '#4d7a1e', '#4d7a1e', '#4d7a1e', 'smooth'),
  defBlock('blue_concrete', 'minecraft:blue_concrete', '蓝色混凝土', 'color', '#2c2f97', '#2c2f97', '#2c2f97', 'smooth'),
  defBlock('yellow_concrete', 'minecraft:yellow_concrete', '黄色混凝土', 'color', '#e6b419', '#e6b419', '#e6b419', 'smooth'),
  defBlock('orange_concrete', 'minecraft:orange_concrete', '橙色混凝土', 'color', '#e1701e', '#e1701e', '#e1701e', 'smooth'),
  defBlock('purple_concrete', 'minecraft:purple_concrete', '紫色混凝土', 'color', '#6a2c98', '#6a2c98', '#6a2c98', 'smooth'),
  defBlock('cyan_concrete', 'minecraft:cyan_concrete', '青色混凝土', 'color', '#157a8a', '#157a8a', '#157a8a', 'smooth'),
  defBlock('lime_concrete', 'minecraft:lime_concrete', '黄绿色混凝土', 'color', '#5fb818', '#5fb818', '#5fb818', 'smooth'),
  // Phase 2 · 羊毛
  defBlock('white_wool', 'minecraft:white_wool', '白色羊毛', 'color', '#eef0f2', '#f6f8fa', '#e4e6e8', 'wool'),
  defBlock('red_wool', 'minecraft:red_wool', '红色羊毛', 'color', '#a12e2a', '#b23a36', '#8c2521', 'wool'),
  defBlock('blue_wool', 'minecraft:blue_wool', '蓝色羊毛', 'color', '#35399d', '#4247ad', '#2c3088', 'wool'),
  defBlock('yellow_wool', 'minecraft:yellow_wool', '黄色羊毛', 'color', '#f0c420', '#f7d13a', '#dcb012', 'wool'),

  // ───────────────────────── redstone · 红石与机械（Phase 2 新增） ─────────────────────────
  defBlock('redstone_block', 'minecraft:redstone_block', '红石块', 'redstone', '#b3261e', '#c8342b', '#9c1f18', 'redstone'),
  defBlock('redstone_wire', 'minecraft:redstone_wire', '红石粉', 'redstone', '#9c1b16', '#b8241d', '#7d1410', 'redstone'),
  defBlock('repeater', 'minecraft:repeater', '红石中继器', 'redstone', '#9b9b9f', '#b0b0b4', '#86868a', 'redstone'),
  defBlock('comparator', 'minecraft:comparator', '红石比较器', 'redstone', '#a7a7ab', '#bcbcc0', '#909094', 'redstone'),
  defBlock('piston', 'minecraft:piston', '活塞', 'redstone', '#8a7a5a', '#9c8a66', '#77684c', 'piston'),
  defBlock('sticky_piston', 'minecraft:sticky_piston', '粘性活塞', 'redstone', '#8a9a5a', '#9aab66', '#77874c', 'piston'),
  defBlock('observer', 'minecraft:observer', '侦测器', 'redstone', '#6f6f73', '#808084', '#5f5f63', 'observer'),
  defBlock('hopper', 'minecraft:hopper', '漏斗', 'redstone', '#4a4a4e', '#5a5a5e', '#3c3c40', 'container'),
  defBlock('dropper', 'minecraft:dropper', '投掷器', 'redstone', '#7e7e82', '#8e8e92', '#6e6e72', 'container'),
  defBlock('dispenser', 'minecraft:dispenser', '发射器', 'redstone', '#7e7e82', '#8e8e92', '#6e6e72', 'container'),
  defBlock('slime_block', 'minecraft:slime_block', '粘液块', 'redstone', '#7dbb54', '#8fcf65', '#6ba644', 'slime', true, false),
  defBlock('honey_block', 'minecraft:honey_block', '蜂蜜块', 'redstone', '#e0a41c', '#f2b52a', '#c98d12', 'honey', true, false),
  defBlock('target', 'minecraft:target', '标靶', 'redstone', '#e3b9a3', '#f2cbb6', '#d2a48e', 'redstone'),
]);

/** 按 id 映射的方块字典 */
export const BLOCK_MAP = Object.freeze(Object.fromEntries(BLOCKS.map((b) => [b.id, b])));

/**
 * 真实 Minecraft 方块官方简体中文译名库（Phase 5：多材质全家族全量覆盖）。
 *
 * 由「木材表 × 木质形状表」「16 染料表 × 彩色形状表」「石材/砖材/铜材表」程序化生成，
 * 再与手工词条合并后冻结导出。键为短 ID（不带 `minecraft:`），值为官方简体中文名。
 * 供 `resolveBlockInfo` 为导入投影里的方块显示真实中文名（附 `textureHint` 指向贴图）。
 *
 * ⚠ 只使用 Minecraft 1.21+ 真实存在的原版 ID：
 *   - 红砖台阶是 `brick_slab`（不是 bricks_slab）；石头楼梯是 `stone_stairs`（原版无 smooth_stone_stairs）。
 *   - 下界木没有 planks 以外的原木：`crimson_stem` / `warped_stem` / `*_hyphae`。
 *   - 竹子是 `bamboo_block` / `stripped_bamboo_block` / `bamboo_mosaic` 系列。
 */

// ── 木材表（12 种木材 + 中文前缀） ──────────────────────────────────────────
const WOOD_TYPES = [
  ['oak', '橡木'],
  ['spruce', '云杉木'],
  ['birch', '白桦木'],
  ['jungle', '丛林木'],
  ['acacia', '金合欢木'],
  ['dark_oak', '深色橡木'],
  ['mangrove', '红树木'],
  ['cherry', '樱花木'],
  ['bamboo', '竹'],
  ['pale_oak', '苍白橡木'],
  ['crimson', '绯红木'],
  ['warped', '诡异木'],
];

// 木质形状（后缀 → 中文形状名 + 是否带“木”字修饰）。
// 说明：中文官方名里 “橡木台阶 / 樱花木楼梯 / 竹马赛克” 都是“前缀 + 形状名”。
const WOOD_SHAPES = [
  ['planks', '木板'],
  ['slab', '台阶'],
  ['stairs', '楼梯'],
  ['fence', '栅栏'],
  ['fence_gate', '栅栏门'],
  ['trapdoor', '活板门'],
  ['door', '门'],
  ['button', '按钮'],
  ['pressure_plate', '压力板'],
  ['sign', '告示牌'],
  ['wall_sign', '@WALL@告示牌'],
  ['hanging_sign', '悬挂式告示牌'],
  ['wall_hanging_sign', '@WALL@悬挂式告示牌'],
  // 竹的马赛克系列是 bamboo_mosaic*，单独走下方 BAMBOO_MOSAIC 词条
];

// 原木/木头的 4 种形态（下界木用 stem / hyphae 命名，其余用 log / wood）
const WOOD_LOGS = [
  'oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak',
];

// ── 16 染料色表 ────────────────────────────────────────────────────────────
const DYE_COLORS = [
  ['white', '白色'],
  ['light_gray', '淡灰色'],
  ['gray', '灰色'],
  ['black', '黑色'],
  ['brown', '棕色'],
  ['red', '红色'],
  ['orange', '橙色'],
  ['yellow', '黄色'],
  ['lime', '黄绿色'],
  ['green', '绿色'],
  ['cyan', '青色'],
  ['light_blue', '淡蓝色'],
  ['blue', '蓝色'],
  ['purple', '紫色'],
  ['magenta', '品红色'],
  ['pink', '粉红色'],
];

// 染色形状（后缀 → 中文形状名）
const DYE_SHAPES = [
  ['wool', '羊毛'],
  ['concrete', '混凝土'],
  ['concrete_powder', '混凝土粉末'],
  ['terracotta', '陶瓦'],
  ['glazed_terracotta', '带釉陶瓦'],
  ['carpet', '地毯'],
  ['stained_glass', '染色玻璃'],
  ['stained_glass_pane', '染色玻璃板'],
  ['shulker_box', '潜影盒'],
  ['bed', '床'],
  ['candle', '蜡烛'],
];

// ── 石材 / 砖材 / 铜材家族表（base → 中文基数名）──────────────────────────
// 用于生成 base_stairs / base_slab / base_wall（仅在实际存在的组合上）。
const STONE_BASES = [
  ['stone', '石头'],
  ['granite', '花岗岩'],
  ['polished_granite', '磨制花岗岩'],
  ['diorite', '闪长岩'],
  ['polished_diorite', '磨制闪长岩'],
  ['andesite', '安山岩'],
  ['polished_andesite', '磨制安山岩'],
  ['cobblestone', '圆石'],
  ['mossy_cobblestone', '苔石'],
  ['sandstone', '砂岩'],
  ['smooth_sandstone', '平滑砂岩'],
  ['red_sandstone', '红砂岩'],
  ['smooth_red_sandstone', '平滑红砂岩'],
  ['brick', '红砖'],
  ['mud_brick', '泥砖'],
  ['prismarine', '海晶石'],
  ['nether_brick', '下界砖'],
  ['red_nether_brick', '红色下界砖'],
  ['blackstone', '黑石'],
  ['polished_blackstone', '磨制黑石'],
  ['polished_blackstone_brick', '磨制黑石砖'],
  ['end_stone_brick', '末地石砖'],
  ['quartz', '石英'],
  ['deepslate_tile', '深板岩瓦'],
  ['deepslate_brick', '深板岩砖'],
  ['tuff_brick', '凝灰岩砖'],
  ['polished_tuff', '磨制凝灰岩'],
  ['cut_copper', '切制铜'],
  ['exposed_cut_copper', '斑驳的切制铜'],
  ['weathered_cut_copper', '风化的切制铜'],
  ['oxidized_cut_copper', '氧化的切制铜'],
  ['waxed_cut_copper', '涂蜡切制铜'],
  ['waxed_exposed_cut_copper', '涂蜡的斑驳切制铜'],
  ['waxed_weathered_cut_copper', '涂蜡的风化切制铜'],
  ['waxed_oxidized_cut_copper', '涂蜡的氧化切制铜'],
];

// 哪些 base 有 wall（不是所有石材都有墙）
const WALL_BASES = new Set([
  'cobblestone', 'mossy_cobblestone', 'brick', 'mud_brick', 'sandstone', 'red_sandstone',
  'prismarine', 'nether_brick', 'red_nether_brick', 'blackstone', 'polished_blackstone',
  'polished_blackstone_brick', 'end_stone_brick', 'stone_brick', 'mossy_stone_brick',
  'granite', 'diorite', 'andesite', 'deepslate_tile', 'deepslate_brick', 'tuff_brick',
  'polished_tuff', 'polished_deepslate',
]);

// 哪些 base 有 stairs / slab
const STAIRS_BASES = new Set([
  'stone', 'granite', 'polished_granite', 'diorite', 'polished_diorite', 'andesite',
  'polished_andesite', 'cobblestone', 'mossy_cobblestone', 'stone_brick', 'mossy_stone_brick',
  'sandstone', 'smooth_sandstone', 'red_sandstone', 'smooth_red_sandstone', 'brick', 'mud_brick',
  'prismarine', 'prismarine_brick', 'dark_prismarine', 'nether_brick', 'red_nether_brick',
  'blackstone', 'polished_blackstone', 'polished_blackstone_brick', 'end_stone_brick', 'quartz',
  'smooth_quartz', 'tuff', 'polished_tuff', 'tuff_brick', 'cut_copper', 'exposed_cut_copper',
  'weathered_cut_copper', 'oxidized_cut_copper', 'waxed_cut_copper', 'waxed_exposed_cut_copper',
  'waxed_weathered_cut_copper', 'waxed_oxidized_cut_copper', 'polished_deepslate',
  'cobbled_deepslate', 'deepslate_brick', 'deepslate_tile',
]);

const SLAB_BASES = new Set([...STAIRS_BASES, 'smooth_stone', 'stone', 'smooth_sandstone', 'cut_copper']);
// 不在 STAIRS_BASES 里但有 slab 的：smooth_stone_slab、stone_slab（stone 已有 stairs）、
// cut_copper 已有 stairs。polished_blackstone_pressure_plate 等另计。

// 铜的 4 种氧化状态 + 涂蜡（铜门 / 铜活板门 / 铜灯 / 铜格栅）
const COPPER_STATES = [
  ['', '铜'],
  ['exposed_', '斑驳的铜'],
  ['weathered_', '风化的铜'],
  ['oxidized_', '氧化的铜'],
  ['waxed_', '涂蜡铜'],
  ['waxed_exposed_', '涂蜡的斑驳铜'],
  ['waxed_weathered_', '涂蜡的风化铜'],
  ['waxed_oxidized_', '涂蜡的氧化铜'],
];

// ── 手工补充词条（无法简单由表格生成 / 特例） ───────────────────────────────
const MANUAL_ZH = {
  // 基础
  stone: '石头', cobblestone: '圆石', mossy_cobblestone: '苔石', stone_brick: '石砖',
  mossy_stone_brick: '苔石砖', smooth_stone: '平滑石头', granite: '花岗岩',
  polished_granite: '磨制花岗岩', diorite: '闪长岩', polished_diorite: '磨制闪长岩',
  andesite: '安山岩', polished_andesite: '磨制安山岩', deepslate: '深板岩',
  cobbled_deepslate: '深板岩圆石', polished_deepslate: '磨制深板岩',
  deepslate_brick: '深板岩砖', deepslate_bricks: '深板岩砖', deepslate_tile: '深板岩瓦',
  deepslate_tiles: '深板岩瓦', tuff: '凝灰岩', polished_tuff: '磨制凝灰岩', tuff_brick: '凝灰岩砖',
  tuff_bricks: '凝灰岩砖', calcite: '方解石', basalt: '玄武岩', smooth_basalt: '平滑玄武岩',
  blackstone: '黑石', polished_blackstone: '磨制黑石',
  polished_blackstone_bricks: '磨制黑石砖', chiseled_polished_blackstone: '雕纹磨制黑石',
  quartz_block: '石英块', smooth_quartz: '平滑石英', chiseled_quartz_block: '雕纹石英块',
  quartz_pillar: '石英柱', quartz_bricks: '石英砖', sandstone: '砂岩',
  smooth_sandstone: '平滑砂岩', red_sandstone: '红砂岩', smooth_red_sandstone: '平滑红砂岩',
  chiseled_sandstone: '雕纹砂岩', cut_sandstone: '切制砂岩', bricks: '红砖块',
  mud: '泥巴', packed_mud: '泥坯', mud_bricks: '泥砖', prismarine: '海晶石',
  prismarine_bricks: '海晶石砖', dark_prismarine: '暗海晶石', nether_bricks: '下界砖块',
  red_nether_bricks: '红色下界砖块', end_stone: '末地石', end_stone_bricks: '末地石砖',
  purpur_block: '紫珀块', purpur_pillar: '紫珀柱', purpur_stairs: '紫珀楼梯', purpur_slab: '紫珀台阶',
  copper_block: '铜块', exposed_copper: '斑驳的铜块', weathered_copper: '风化的铜块',
  oxidized_copper: '氧化的铜块', waxed_copper_block: '涂蜡铜块',
  waxed_exposed_copper: '涂蜡的斑驳铜块', waxed_weathered_copper: '涂蜡的风化铜块',
  waxed_oxidized_copper: '涂蜡的氧化铜块', cut_copper: '切制铜块', chiseled_copper: '雕纹铜块',
  exposed_chiseled_copper: '斑驳的雕纹铜块', weathered_chiseled_copper: '风化的雕纹铜块',
  oxidized_chiseled_copper: '氧化的雕纹铜块', waxed_chiseled_copper: '涂蜡雕纹铜块',
  exposed_copper_grate: '斑驳的铜格栅', weathered_copper_grate: '风化的铜格栅',
  oxidized_copper_grate: '氧化的铜格栅', waxed_copper_grate: '涂蜡铜格栅',
  waxed_exposed_copper_grate: '涂蜡的斑驳铜格栅', waxed_weathered_copper_grate: '涂蜡的风化铜格栅',
  waxed_oxidized_copper_grate: '涂蜡的氧化铜格栅',
  exposed_copper_bulb: '斑驳的铜灯', weathered_copper_bulb: '风化的铜灯',
  oxidized_copper_bulb: '氧化的铜灯', waxed_copper_bulb: '涂蜡铜灯',
  waxed_exposed_copper_bulb: '涂蜡的斑驳铜灯', waxed_weathered_copper_bulb: '涂蜡的风化铜灯',
  waxed_oxidized_copper_bulb: '涂蜡的氧化铜灯',
  exposed_copper_door: '斑驳的铜门', weathered_copper_door: '风化的铜门',
  oxidized_copper_door: '氧化的铜门', waxed_copper_door: '涂蜡铜门',
  waxed_exposed_copper_door: '涂蜡的斑驳铜门', waxed_weathered_copper_door: '涂蜡的风化铜门',
  waxed_oxidized_copper_door: '涂蜡的氧化铜门',
  exposed_copper_trapdoor: '斑驳的铜活板门', weathered_copper_trapdoor: '风化的铜活板门',
  oxidized_copper_trapdoor: '氧化的铜活板门', waxed_copper_trapdoor: '涂蜡铜活板门',
  waxed_exposed_copper_trapdoor: '涂蜡的斑驳铜活板门', waxed_weathered_copper_trapdoor: '涂蜡的风化铜活板门',
  waxed_oxidized_copper_trapdoor: '涂蜡的氧化铜活板门',
  iron_door: '铁门', iron_trapdoor: '铁活板门', iron_bars: '铁栏杆', iron_block: '铁块',
  lightning_rod: '避雷针', chain: '锁链', anvil: '铁砧', chipped_anvil: '开裂的铁砧',
  damaged_anvil: '损坏的铁砧', iron_ore: '铁矿石', deepslate_iron_ore: '深板岩铁矿石',
  raw_iron_block: '粗铁块', heavy_core: '沉重核心',

  // 非木材 / 非染色的木类
  bamboo_block: '竹块', stripped_bamboo_block: '去皮竹块', bamboo: '竹子',
  bamboo_mosaic: '竹马赛克', bamboo_mosaic_stairs: '竹马赛克楼梯', bamboo_mosaic_slab: '竹马赛克台阶',
  bamboo_planks: '竹木板', bamboo_sapling: '竹笋',
  crimson_stem: '绯红菌杆', stripped_crimson_stem: '去皮绯红菌杆',
  crimson_hyphae: '绯红菌核', stripped_crimson_hyphae: '去皮绯红菌核',
  warped_stem: '诡异菌杆', stripped_warped_stem: '去皮诡异菌杆',
  warped_hyphae: '诡异菌核', stripped_warped_hyphae: '去皮诡异菌核',
  crimson_nylium: '绯红菌岩', warped_nylium: '诡异菌岩', nether_wart_block: '下界疣块',
  warped_wart_block: '诡异疣块', crimson_fungus: '绯红菌', warped_fungus: '诡异菌',
  shroomlight: '菌光体', crimson_roots: '绯红菌根', warped_roots: '诡异菌根',

  // 树叶
  oak_leaves: '橡树树叶', spruce_leaves: '云杉树叶', birch_leaves: '白桦树叶',
  jungle_leaves: '丛林树叶', acacia_leaves: '金合欢树叶', dark_oak_leaves: '深色橡树树叶',
  mangrove_leaves: '红树树叶', cherry_leaves: '樱花树叶', pale_oak_leaves: '苍白橡树树叶',
  azalea_leaves: '杜鹃树叶', flowering_azalea_leaves: '盛开的杜鹃树叶',
  mangrove_roots: '红树根', muddy_mangrove_roots: '沾泥的红树根', mangrove_propagule: '红树胎生苗',
  moss_block: '苔藓块', moss_carpet: '覆地苔藓', pale_moss_block: '苍白苔藓块',
  pale_moss_carpet: '苍白苔藓地毯', pale_hanging_moss: '苍白垂挂苔藓', pale_oak_sapling: '苍白橡树树苗',
  big_dripleaf: '大型垂滴叶', small_dripleaf: '小型垂滴叶', dripleaf: '垂滴叶',
  lily_pad: '睡莲', cactus: '仙人掌', sugar_cane: '甘蔗', vine: '藤蔓',
  glow_lichen: '发光地衣', hanging_roots: '垂根', twisting_vines: '缠怨藤',
  weeping_vines: '垂泪藤', cave_vines: '洞穴藤蔓', kelp: '海带', seagrass: '海草',
  dead_bush: '枯萎的灌木', fern: '蕨', large_fern: '大型蕨', grass: '草', tall_grass: '高草丛',
  sweet_berry_bush: '甜浆果丛', sunflower: '向日葵', rose_bush: '玫瑰丛', peony: '牡丹',
  lilac: '丁香', poppy: '虞美人', dandelion: '蒲公英', cornflower: '矢车菊',
  lily_of_the_valley: '铃兰', azure_bluet: '蓝花美耳草', oxeye_daisy: '滨菊',
  allium: '绒球葱', blue_orchid: '兰花', red_tulip: '红色郁金香', orange_tulip: '橙色郁金香',
  white_tulip: '白色郁金香', pink_tulip: '粉红色郁金香', torchflower: '火把花', pitcher_plant: '瓶子草',

  // 矿石 / 粗矿
  coal_ore: '煤矿石', deepslate_coal_ore: '深板岩煤矿石', copper_ore: '铜矿石',
  deepslate_copper_ore: '深板岩铜矿石', gold_ore: '金矿石', deepslate_gold_ore: '深板岩金矿石',
  redstone_ore: '红石矿石', deepslate_redstone_ore: '深板岩红石矿石',
  lapis_ore: '青金石矿石', deepslate_lapis_ore: '深板岩青金石矿石',
  diamond_ore: '钻石矿石', deepslate_diamond_ore: '深板岩钻石矿石',
  emerald_ore: '绿宝石矿石', deepslate_emerald_ore: '深板岩绿宝石矿石',
  nether_gold_ore: '下界金矿石', nether_quartz_ore: '下界石英矿石', ancient_debris: '远古残骸',
  coal_block: '煤炭块', raw_copper_block: '粗铜块', gold_block: '金块', diamond_block: '钻石块',
  emerald_block: '绿宝石块', lapis_block: '青金石块', amethyst_block: '紫水晶块',
  amethyst_cluster: '紫水晶簇', budding_amethyst: '紫水晶母岩', quartz: '下界石英',
  netherite_block: '下界合金块', redstone_block: '红石块',

  // 玻璃 / 玻璃板 / 光源
  glass: '玻璃', glass_pane: '玻璃板', tinted_glass: '遮光玻璃',
  glowstone: '荧石', sea_lantern: '海晶灯', lantern: '灯笼', soul_lantern: '灵魂灯笼',
  torch: '火把', wall_torch: '墙上的火把', soul_torch: '灵魂火把', soul_wall_torch: '墙上的灵魂火把',
  redstone_torch: '红石火把', redstone_wall_torch: '墙上的红石火把',
  redstone_lamp: '红石灯', campfire: '营火', soul_campfire: '灵魂营火',
  end_rod: '末地烛', beacon: '信标', conduit: '潮涌核心',
  sea_pickle: '海泡菜', froglight: '青蛙灯', ochre_froglight: '赭黄蛙明灯',
  verdant_froglight: '翠绿蛙明灯', pearlescent_froglight: '珠光蛙明灯',

  // 珊瑚（存活 + 失活）
  tube_coral_block: '管珊瑚块', brain_coral_block: '脑纹珊瑚块', bubble_coral_block: '气泡珊瑚块',
  fire_coral_block: '火珊瑚块', horn_coral_block: '鹿角珊瑚块',
  dead_tube_coral_block: '失活的管珊瑚块', dead_brain_coral_block: '失活的脑纹珊瑚块',
  dead_bubble_coral_block: '失活的气泡珊瑚块', dead_fire_coral_block: '失活的火珊瑚块',
  dead_horn_coral_block: '失活的鹿角珊瑚块',
  tube_coral: '管珊瑚', brain_coral: '脑纹珊瑚', bubble_coral: '气泡珊瑚', fire_coral: '火珊瑚',
  horn_coral: '鹿角珊瑚', dead_tube_coral: '失活的管珊瑚', dead_brain_coral: '失活的脑纹珊瑚',
  dead_bubble_coral: '失活的气泡珊瑚', dead_fire_coral: '失活的火珊瑚', dead_horn_coral: '失活的鹿角珊瑚',
  tube_coral_fan: '管珊瑚扇', brain_coral_fan: '脑纹珊瑚扇', bubble_coral_fan: '气泡珊瑚扇',
  fire_coral_fan: '火珊瑚扇', horn_coral_fan: '鹿角珊瑚扇',
  dead_tube_coral_fan: '失活的管珊瑚扇', dead_brain_coral_fan: '失活的脑纹珊瑚扇',
  dead_bubble_coral_fan: '失活的气泡珊瑚扇', dead_fire_coral_fan: '失活的火珊瑚扇',
  dead_horn_coral_fan: '失活的鹿角珊瑚扇',
  tube_coral_wall_fan: '墙上的管珊瑚扇', brain_coral_wall_fan: '墙上的脑纹珊瑚扇',
  bubble_coral_wall_fan: '墙上的气泡珊瑚扇', fire_coral_wall_fan: '墙上的火珊瑚扇',
  horn_coral_wall_fan: '墙上的鹿角珊瑚扇',
  dead_tube_coral_wall_fan: '失活的管珊瑚扇', dead_brain_coral_wall_fan: '失活的脑纹珊瑚扇',
  dead_bubble_coral_wall_fan: '失活的气泡珊瑚扇', dead_fire_coral_wall_fan: '失活的火珊瑚扇',
  dead_horn_coral_wall_fan: '失活的鹿角珊瑚扇',

  // 红石 / 机械 / 铁轨 / 信号
  redstone_wire: '红石粉', repeater: '红石中继器', comparator: '红石比较器', lever: '拉杆',
  piston: '活塞', sticky_piston: '粘性活塞', piston_head: '活塞头', moving_piston: '移动的活塞',
  observer: '侦测器', hopper: '漏斗', dropper: '投掷器', dispenser: '发射器',
  target: '标靶', note_block: '音符盒', daylight_detector: '阳光探测器',
  sculk_sensor: '幽匿感测体', calibrated_sculk_sensor: '校频幽匿感测体', sculk: '幽匿块',
  sculk_vein: '幽匿脉络', sculk_catalyst: '幽匿催发体', sculk_shrieker: '幽匿尖啸体',
  rail: '铁轨', powered_rail: '动力铁轨', detector_rail: '探测铁轨', activator_rail: '激活铁轨',
  stone_button: '石头按钮', polished_blackstone_button: '磨制黑石按钮',
  stone_pressure_plate: '石质压力板', polished_blackstone_pressure_plate: '磨制黑石压力板',
  light_weighted_pressure_plate: '轻质测重压力板', heavy_weighted_pressure_plate: '重质测重压力板',
  tripwire: '绊线', tripwire_hook: '绊线钩', crafter: '合成器', copper_bulb: '铜灯',
  bell: '钟', lectern: '讲台', jukebox: '唱片机', composter: '堆肥桶', cauldron: '炼药锅',
  water_cauldron: '装水的炼药锅', lava_cauldron: '装熔岩的炼药锅',
  powder_snow_cauldron: '装细雪的炼药锅', brewing_stand: '酿造台',
  enchanting_table: '附魔台', grindstone: '砂轮', stonecutter: '切石机', loom: '织布机',
  smithing_table: '锻造台', cartography_table: '制图台', fletching_table: '制箭台',
  beehive: '蜂箱', bee_nest: '蜂巢', chiseled_bookshelf: '雕纹书架', bookshelf: '书架',
  decorated_pot: '装饰陶罐',
  slime_block: '粘液块', honey_block: '蜂蜜块', honeycomb_block: '蜜脾块',
  scaffolding: '脚手架', ladder: '梯子', cobweb: '蜘蛛网', snow: '雪', snow_layer: '雪层',
  powder_snow: '细雪', ice: '冰', packed_ice: '浮冰', blue_ice: '蓝冰', frosted_ice: '霜冰',
  water: '水', lava: '熔岩', fire: '火', soul_fire: '灵魂火',

  // 容器 / 储物
  chest: '箱子', trapped_chest: '陷阱箱', ender_chest: '末影箱', barrel: '木桶',
  furnace: '熔炉', blast_furnace: '高炉', smoker: '烟熏炉', shulker_box: '潜影盒',

  // 其他建筑 / 装饰
  sponge: '海绵', wet_sponge: '湿海绵', hay_block: '干草块', dried_kelp_block: '干海带块',
  bone_block: '骨块', nether_wart: '下界疣', netherrack: '下界岩',
  soul_sand: '灵魂沙', soul_soil: '灵魂土', magma_block: '岩浆块',
  obsidian: '黑曜石', crying_obsidian: '哭泣的黑曜石', bedrock: '基岩',
  farmland: '耕地', dirt_path: '土径', grass_path: '土径', rooted_dirt: '缠根泥土',
  podzol: '灰化土', sand: '沙子', red_sand: '红沙', gravel: '沙砾', clay: '粘土',
  dirt: '泥土', coarse_dirt: '砂土', grass_block: '草方块', mycelium: '菌丝体',
  pointed_dripstone: '滴水石锥', dripstone_block: '滴水石块',
  azalea: '杜鹃花丛', flowering_azalea: '盛开的杜鹃花丛',

  // 台阶/楼梯/墙 中“给定词条”的补充（非表格可生成的特例）
  smooth_stone_slab: '平滑石头台阶', smooth_stone_stairs: undefined,
};

// 清理上表中值为 undefined 的占位（不应导出）
for (const k of Object.keys(MANUAL_ZH)) if (MANUAL_ZH[k] === undefined) delete MANUAL_ZH[k];

// ── 组装最终表 ──────────────────────────────────────────────────────────────
const _zh = { ...MANUAL_ZH };

// 1) 木质形状（12 木材 × 形状）
for (const [w, wZh] of WOOD_TYPES) {
  for (const [shape, shapeZh] of WOOD_SHAPES) {
    if (shape === 'planks' && w === 'crimson') { _zh[`${w}_planks`] = '绯红木板'; continue; }
    if (shape === 'planks' && w === 'warped') { _zh[`${w}_planks`] = '诡异木板'; continue; }
    // 与 66 色板 BLOCK_MAP 的既有中文名保持一致（Phase 3 断言：重叠 id 名称须与 BLOCK_MAP 相同）
    if (shape === 'planks' && w === 'spruce') { _zh[`${w}_planks`] = '云杉木板'; continue; }
    if (shape === 'planks' && w === 'birch') { _zh[`${w}_planks`] = '白桦木板'; continue; }
    _zh[`${w}_${shape}`] = shapeZh.startsWith('@WALL@') ? ('墙上的' + wZh + shapeZh.slice(6)) : (wZh + shapeZh);
  }
}
// 竹没有“竹木木板/竹木栅栏”之类叫法，统一用“竹木板”等（已在上面生成 `竹木板`）；
// 竹的 hanging_sign 官方叫「竹制悬挂式告示牌」—— 仍可用统一规则近似，做特例覆盖。
_zh.bamboo_hanging_sign = '竹制悬挂式告示牌';
_zh.bamboo_wall_hanging_sign = '墙上的竹制悬挂式告示牌';
_zh.crimson_hanging_sign = '绯红木悬挂式告示牌';
_zh.crimson_wall_hanging_sign = '墙上的绯红木悬挂式告示牌';
_zh.warped_hanging_sign = '诡异木悬挂式告示牌';
_zh.warped_wall_hanging_sign = '墙上的诡异木悬挂式告示牌';

// 2) 原木 / 木头 / 去皮
for (const w of WOOD_LOGS) {
  const wZh = WOOD_TYPES.find((x) => x[0] === w)[1];
  _zh[`${w}_log`] = `${wZh}原木`;
  _zh[`stripped_${w}_log`] = `去皮${wZh}原木`;
  _zh[`${w}_wood`] = `${wZh}木头`;
  _zh[`stripped_${w}_wood`] = `去皮${wZh}木头`;
  _zh[`${w}_sapling`] = `${wZh}树苗`;
}

// 3) 染料色 × 染色形状
for (const [color, colorZh] of DYE_COLORS) {
  for (const [shape, shapeZh] of DYE_SHAPES) {
    _zh[`${color}_${shape}`] = `${colorZh}${shapeZh}`;
  }
}
// 无染色前缀的基础形状
_zh.terracotta = '陶瓦';
_zh.shulker_box = '潜影盒';
_zh.candle = '蜡烛';
_zh.white_bed = '白色床';
_zh.bed = '白色床';

// 4) 石材 / 砖材 / 铜材 家族
for (const [base, baseZh] of STONE_BASES) {
  _zh[base] = baseZh;
  if (base.endsWith('_brick')) _zh[`${base}s`] = baseZh;
  if (base.endsWith('_tile')) _zh[`${base}s`] = baseZh;
}
_zh.bricks = '红砖块';
_zh.stone_bricks = '石砖';
_zh.mossy_stone_bricks = '苔石砖';
_zh.deepslate_bricks = '深板岩砖';
_zh.deepslate_tiles = '深板岩瓦';
_zh.tuff_bricks = '凝灰岩砖';
_zh.mud_bricks = '泥砖';
_zh.nether_bricks = '下界砖块';
_zh.red_nether_bricks = '红色下界砖块';
_zh.end_stone_bricks = '末地石砖';
_zh.polished_blackstone_bricks = '磨制黑石砖';
_zh.prismarine_bricks = '海晶石砖';
// 石砖系补齐 stone_brick / mossy_stone_brick
_zh.stone_brick = '石砖';
_zh.mossy_stone_brick = '苔石砖';

for (const [base] of STONE_BASES) {
  const baseZh = _zh[base];
  if (!baseZh) continue;
  if (STAIRS_BASES.has(base)) {
    _zh[`${base}_stairs`] = `${baseZh}楼梯`;
    _zh[`${base}_slab`] = `${baseZh}台阶`;
  }
  if (WALL_BASES.has(base)) {
    _zh[`${base}_wall`] = `${baseZh}墙`;
  }
}
// 补齐几个不在 STONE_BASES 但存在的组合
_zh.stone_stairs = '石头楼梯';
_zh.stone_slab = '石台阶';
_zh.smooth_stone_slab = '平滑石头台阶';
_zh.smooth_stone_stairs = undefined; // 原版不存在，确保不导出
_zh.smooth_sandstone_stairs = '平滑砂岩楼梯';
_zh.smooth_sandstone_slab = '平滑砂岩台阶';
_zh.smooth_red_sandstone_stairs = '平滑红砂岩楼梯';
_zh.smooth_red_sandstone_slab = '平滑红砂岩台阶';
_zh.cut_sandstone_slab = '切制砂岩台阶';
_zh.cut_red_sandstone_slab = '切制红砂岩台阶';
_zh.cut_red_sandstone = '切制红砂岩';
_zh.petrified_oak_slab = '硬化橡木台阶';
// 1.21.4+ 树脂家族（真实原版方块）
_zh.resin_brick = '树脂砖';
_zh.resin_brick_stairs = '树脂砖楼梯';
_zh.resin_brick_slab = '树脂砖台阶';
_zh.resin_brick_wall = '树脂砖墙';
_zh.chiseled_resin_brick = '雕纹树脂砖';
_zh.resin_block = '树脂块';
_zh.resin_clump = '树脂团';
_zh.quartz_stairs = '石英楼梯';
_zh.quartz_slab = '石英台阶';
_zh.smooth_quartz_stairs = '平滑石英楼梯';
_zh.smooth_quartz_slab = '平滑石英台阶';
_zh.purpur_stairs = '紫珀楼梯';
_zh.purpur_slab = '紫珀台阶';
_zh.brick_stairs = '红砖楼梯';
_zh.brick_slab = '红砖台阶';
_zh.brick_wall = '红砖墙';
_zh.mud_brick_stairs = '泥砖楼梯';
_zh.mud_brick_slab = '泥砖台阶';
_zh.mud_brick_wall = '泥砖墙';
_zh.nether_brick_stairs = '下界砖楼梯';
_zh.nether_brick_slab = '下界砖台阶';
_zh.nether_brick_wall = '下界砖墙';
_zh.nether_brick_fence = '下界砖栅栏';
_zh.red_nether_brick_stairs = '红色下界砖楼梯';
_zh.red_nether_brick_slab = '红色下界砖台阶';
_zh.red_nether_brick_wall = '红色下界砖墙';
_zh.polished_blackstone_stairs = '磨制黑石楼梯';
_zh.polished_blackstone_slab = '磨制黑石台阶';
_zh.polished_blackstone_wall = '磨制黑石墙';
_zh.polished_blackstone_brick_stairs = '磨制黑石砖楼梯';
_zh.polished_blackstone_brick_slab = '磨制黑石砖台阶';
_zh.polished_blackstone_brick_wall = '磨制黑石砖墙';
_zh.blackstone_stairs = '黑石楼梯';
_zh.blackstone_slab = '黑石台阶';
_zh.blackstone_wall = '黑石墙';
_zh.tuff_stairs = '凝灰岩楼梯';
_zh.tuff_slab = '凝灰岩台阶';
_zh.tuff_wall = '凝灰岩墙';
_zh.polished_tuff_stairs = '磨制凝灰岩楼梯';
_zh.polished_tuff_slab = '磨制凝灰岩台阶';
_zh.polished_tuff_wall = '磨制凝灰岩墙';
_zh.tuff_brick_stairs = '凝灰岩砖楼梯';
_zh.tuff_brick_slab = '凝灰岩砖台阶';
_zh.tuff_brick_wall = '凝灰岩砖墙';
_zh.deepslate_tile_stairs = '深板岩瓦楼梯';
_zh.deepslate_tile_slab = '深板岩瓦台阶';
_zh.deepslate_tile_wall = '深板岩瓦墙';
_zh.deepslate_brick_stairs = '深板岩砖楼梯';
_zh.deepslate_brick_slab = '深板岩砖台阶';
_zh.deepslate_brick_wall = '深板岩砖墙';
_zh.polished_deepslate_stairs = '磨制深板岩楼梯';
_zh.polished_deepslate_slab = '磨制深板岩台阶';
_zh.polished_deepslate_wall = '磨制深板岩墙';
_zh.cobbled_deepslate_stairs = '深板岩圆石楼梯';
_zh.cobbled_deepslate_slab = '深板岩圆石台阶';
_zh.cobbled_deepslate_wall = '深板岩圆石墙';
_zh.prismarine_stairs = '海晶石楼梯';
_zh.prismarine_slab = '海晶石台阶';
_zh.prismarine_wall = '海晶石墙';
_zh.prismarine_brick_stairs = '海晶石砖楼梯';
_zh.prismarine_brick_slab = '海晶石砖台阶';
_zh.dark_prismarine_stairs = '暗海晶石楼梯';
_zh.dark_prismarine_slab = '暗海晶石台阶';
_zh.granite_stairs = '花岗岩楼梯';
_zh.granite_slab = '花岗岩台阶';
_zh.granite_wall = '花岗岩墙';
_zh.polished_granite_stairs = '磨制花岗岩楼梯';
_zh.polished_granite_slab = '磨制花岗岩台阶';
_zh.diorite_stairs = '闪长岩楼梯';
_zh.diorite_slab = '闪长岩台阶';
_zh.diorite_wall = '闪长岩墙';
_zh.polished_diorite_stairs = '磨制闪长岩楼梯';
_zh.polished_diorite_slab = '磨制闪长岩台阶';
_zh.andesite_stairs = '安山岩楼梯';
_zh.andesite_slab = '安山岩台阶';
_zh.andesite_wall = '安山岩墙';
_zh.polished_andesite_stairs = '磨制安山岩楼梯';
_zh.polished_andesite_slab = '磨制安山岩台阶';
_zh.cobblestone_stairs = '圆石楼梯';
_zh.cobblestone_slab = '圆石台阶';
_zh.cobblestone_wall = '圆石墙';
_zh.mossy_cobblestone_stairs = '苔石楼梯';
_zh.mossy_cobblestone_slab = '苔石台阶';
_zh.mossy_cobblestone_wall = '苔石墙';
_zh.mossy_stone_brick_stairs = '苔石砖楼梯';
_zh.mossy_stone_brick_slab = '苔石砖台阶';
_zh.mossy_stone_brick_wall = '苔石砖墙';
_zh.stone_brick_stairs = '石砖楼梯';
_zh.stone_brick_slab = '石砖台阶';
_zh.stone_brick_wall = '石砖墙';
_zh.end_stone_brick_stairs = '末地石砖楼梯';
_zh.end_stone_brick_slab = '末地石砖台阶';
_zh.end_stone_brick_wall = '末地石砖墙';

// 5) 铜氧化态 × 形状（门/活板门/灯/格栅/切制系列）
for (const [prefix, prefixZh] of COPPER_STATES) {
  _zh[`${prefix}copper_door`] = `${prefixZh}门`;
  _zh[`${prefix}copper_trapdoor`] = `${prefixZh}活板门`;
  _zh[`${prefix}copper_bulb`] = `${prefixZh}灯`;
  _zh[`${prefix}copper_grate`] = `${prefixZh}格栅`;
  _zh[`${prefix}cut_copper`] = `${prefixZh.replace('铜', '')}切制铜块`;
  _zh[`${prefix}cut_copper_stairs`] = `${prefixZh.replace('铜', '')}切制铜楼梯`;
  _zh[`${prefix}cut_copper_slab`] = `${prefixZh.replace('铜', '')}切制铜台阶`;
  _zh[`${prefix}chiseled_copper`] = `${prefixZh.replace('铜', '')}雕纹铜块`;
}
// 校正上面循环里被覆盖的“铜块/铜门”等无前缀项
_zh.copper_door = '铜门';
_zh.copper_trapdoor = '铜活板门';
_zh.copper_bulb = '铜灯';
_zh.copper_grate = '铜格栅';
_zh.cut_copper = '切制铜块';
_zh.cut_copper_stairs = '切制铜楼梯';
_zh.cut_copper_slab = '切制铜台阶';
_zh.chiseled_copper = '雕纹铜块';
_zh.exposed_cut_copper = '斑驳的切制铜块';
_zh.weathered_cut_copper = '风化的切制铜块';
_zh.oxidized_cut_copper = '氧化的切制铜块';
_zh.waxed_cut_copper = '涂蜡切制铜块';
_zh.waxed_exposed_cut_copper = '涂蜡的斑驳切制铜块';
_zh.waxed_weathered_cut_copper = '涂蜡的风化切制铜块';
_zh.waxed_oxidized_cut_copper = '涂蜡的氧化切制铜块';
_zh.exposed_cut_copper_stairs = '斑驳的切制铜楼梯';
_zh.weathered_cut_copper_stairs = '风化的切制铜楼梯';
_zh.oxidized_cut_copper_stairs = '氧化的切制铜楼梯';
_zh.waxed_cut_copper_stairs = '涂蜡切制铜楼梯';
_zh.waxed_exposed_cut_copper_stairs = '涂蜡的斑驳切制铜楼梯';
_zh.waxed_weathered_cut_copper_stairs = '涂蜡的风化切制铜楼梯';
_zh.waxed_oxidized_cut_copper_stairs = '涂蜡的氧化切制铜楼梯';
_zh.exposed_cut_copper_slab = '斑驳的切制铜台阶';
_zh.weathered_cut_copper_slab = '风化的切制铜台阶';
_zh.oxidized_cut_copper_slab = '氧化的切制铜台阶';
_zh.waxed_cut_copper_slab = '涂蜡切制铜台阶';
_zh.waxed_exposed_cut_copper_slab = '涂蜡的斑驳切制铜台阶';
_zh.waxed_weathered_cut_copper_slab = '涂蜡的风化切制铜台阶';
_zh.waxed_oxidized_cut_copper_slab = '涂蜡的氧化切制铜台阶';

// 6) 清理无效 undefined（不会导出）
for (const k of Object.keys(_zh)) if (_zh[k] === undefined) delete _zh[k];

export const MC_ZH_NAMES = Object.freeze(_zh);

// ─────────────────────────────────────────────────────────────────────────────
// Phase 6 · 动态注入 Mojang 官方 zh_cn.json 译名
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 运行时外部官方译名表（可写 Map，短 ID → 中文名）。
 * 由 `registerExternalZhNames()` 写入，优先级高于静态 `MC_ZH_NAMES`；
 * **不会**改动已冻结的 `MC_ZH_NAMES` / `BLOCKS` 常量。
 * @type {Map<string, string>}
 */
const externalZhNames = new Map();

/**
 * 注入外部官方中文译名表（来自后端 `GET /api/assets/zh-names` 读取的 Minecraft `zh_cn.json`）。
 *
 * - 接受 `{ [shortId]: chineseName }` 对象（支持 `minecraft:` 前缀，会自动 `normalizeBlockId`）。
 * - 忽略非字符串 / 空字符串 / 空白值。
 * - 存入模块内部 `externalZhNames`，不破坏冻结的 `MC_ZH_NAMES` 与 `BLOCKS`。
 *
 * @param {Record<string, unknown>} nameMap
 * @returns {number} 当前已注入的外部译名总数
 */
export function registerExternalZhNames(nameMap) {
  if (nameMap && typeof nameMap === 'object' && !Array.isArray(nameMap)) {
    for (const [rawId, rawName] of Object.entries(nameMap)) {
      if (typeof rawName !== 'string') continue;
      const zh = rawName.trim();
      if (!zh) continue;
      if (typeof rawId !== 'string') continue;
      const id = normalizeBlockId(rawId);
      if (!id) continue;
      externalZhNames.set(id, zh);
    }
  }
  return externalZhNames.size;
}

/**
 * 返回所有已知方块条目（去重后的 `{ id, name }` 数组）：
 *   1. 先 `BLOCKS`（66 个核心调色板，使用其既有中文名）
 *   2. 再 `MC_ZH_NAMES`（静态真实译名库）
 *   3. 最后 `externalZhNames`（外部注入的官方译名；非调色板条目优先使用官方译名）
 *
 * 若外部译名对非 `BLOCKS` 条目有官方译名，则使用官方译名覆盖 `name`（顺序仍按首次出现）。
 *
 * @returns {Array<{ id: string, name: string }>}
 */
export function getAllKnownBlockEntries() {
  /** @type {Map<string, string>} */
  const result = new Map();
  // 1) 66 色板（名称以 BLOCK_MAP 为准，外部译名不覆盖核心调色板）
  for (const b of BLOCKS) result.set(b.id, b.name);
  // 2) 静态 MC_ZH_NAMES（不覆盖已在 BLOCKS 中的）
  for (const id of Object.keys(MC_ZH_NAMES)) {
    if (!result.has(id)) result.set(id, MC_ZH_NAMES[id]);
  }
  // 3) 外部注入译名：对非调色板条目优先使用官方译名（覆盖 MC_ZH_NAMES 的旧译名）
  for (const [id, name] of externalZhNames.entries()) {
    if (BLOCK_MAP[id]) continue; // 核心调色板保持自身名称
    result.set(id, name);
  }
  return Array.from(result.entries()).map(([id, name]) => ({ id, name }));
}

/**
 * 清空已注入的外部译名（便于测试隔离 / 重新加载新的 `zh_cn.json`）。
 * 不会影响静态 `MC_ZH_NAMES` 与 `BLOCKS`。
 * @returns {number} 清空后剩余外部译名数（恒为 0）
 */
export function clearExternalZhNames() {
  externalZhNames.clear();
  return externalZhNames.size;
}

// 模块加载期自检：任何一条元数据违反契约（颜色非 #rrggbb、pattern 非法、id 重复）都会立刻暴露。
{
  const seen = new Set();
  const categoryIds = new Set(BLOCK_CATEGORIES.map((c) => c.id));
  for (const b of BLOCKS) {
    if (seen.has(b.id)) throw new Error(`[blocks.js] 重复的方块 id: ${b.id}`);
    seen.add(b.id);
    for (const key of ['color', 'topColor', 'bottomColor']) {
      if (!HEX_COLOR_RE.test(b[key])) throw new Error(`[blocks.js] ${b.id}.${key} 不是 6 位 #rrggbb: ${b[key]}`);
    }
    if (!BLOCK_PATTERNS.includes(b.pattern)) throw new Error(`[blocks.js] ${b.id} 使用了未知 pattern: ${b.pattern}`);
    if (!categoryIds.has(b.category)) throw new Error(`[blocks.js] ${b.id} 使用了未知分类: ${b.category}`);
    if (!b.mcId.startsWith('minecraft:')) throw new Error(`[blocks.js] ${b.id} 的 mcId 缺少命名空间: ${b.mcId}`);
  }
}

/**
 * 把任意方块 ID 规整为“短 ID”：
 *   - `'minecraft:stone_bricks'` → `'stone_bricks'`
 *   - 模组命名空间（非 `minecraft:`，如 `'create:gear'`）保留原样
 *   - 空值 / 非字符串 → `'stone'`
 *
 * @param {unknown} rawId
 * @returns {string}
 */
export function normalizeBlockId(rawId) {
  if (typeof rawId !== 'string') return 'stone';
  let id = rawId.trim();
  if (!id) return 'stone';
  if (id.startsWith('minecraft:')) {
    id = id.slice('minecraft:'.length);
    return id || 'stone';
  }
  // 其它模组命名空间（含 `:`）保持完整
  return id;
}

/**
 * 未知/冷门方块的兜底元数据对象（每次返回新对象，调用方可自由读写）。
 * 若 `MC_ZH_NAMES` 收录了该 id（Phase 3），则使用真实中文名，并附带 `textureHint`。
 */
function makeUnknownBlockInfo(id, mcId) {
  // Phase 6：外部官方译名优先（用户本机 zh_cn.json），离线无服务端时回退 MC_ZH_NAMES
  const externalZh = externalZhNames.get(id);
  const baseZh = Object.prototype.hasOwnProperty.call(MC_ZH_NAMES, id) ? MC_ZH_NAMES[id] : null;
  const zhName = externalZh || baseZh || null;
  const info = {
    id,
    mcId,
    name: zhName || id,
    category: 'other',
    color: UNKNOWN_COLOR,
    topColor: UNKNOWN_COLOR,
    bottomColor: UNKNOWN_COLOR,
    pattern: 'noise',
    transparent: false,
    emissive: false,
    unknown: true,
  };
  if (zhName) {
    // 真实原版方块（非调色板）：供 UI 显示官方 PNG 贴图 `assets/minecraft/textures/block/<id>.png`
    info.textureHint = `block/${id}`;
    info.zhName = zhName;
  }
  return info;
}

/**
 * 解析方块元数据：已知方块返回 `BLOCK_MAP` 里的条目；未知/冷门方块返回优雅兜底对象。
 *
 * 兜底结果：`{ id, mcId, name, category: 'other', color: '#7d8ba1', topColor: '#7d8ba1',
 *             bottomColor: '#7d8ba1', pattern: 'noise', transparent: false, emissive: false, unknown: true }`
 *
 * Phase 3：若该未知方块被 `MC_ZH_NAMES` 收录（真实生电投影里的原版方块），
 * `name` 使用官方简体中文译名，并补充 `textureHint: 'block/<id>'` 供 UI 显示官方贴图。
 *
 * @param {unknown} blockIdOrMcId
 * @param {{type?: string}} [properties]
 * @returns {{ id: string, mcId: string, name: string, category: string, color: string,
 *   topColor: string, bottomColor: string, pattern: string, transparent: boolean, emissive: boolean, unknown?: boolean }}
 */
export function resolveBlockInfo(blockIdOrMcId, properties) {
  const normalized = normalizeBlockId(blockIdOrMcId);
  const known = BLOCK_MAP[normalized];
  if (known && !properties) return known;

  // 模组命名空间（如 create:gear）保留完整 id，mcId 也保持原样
  const isModded = normalized.includes(':');
  const mcId = isModded
    ? normalized
    : normalized.startsWith('minecraft:')
      ? normalized
      : `minecraft:${normalized}`;
  const info = known || makeUnknownBlockInfo(normalized, mcId);
  if ((properties?.type === 'left' || properties?.type === 'right') &&
      /^(?:chest|trapped_chest|(?:waxed_)?(?:exposed_|weathered_|oxidized_)?copper_chest)$/.test(normalized)) {
    return { ...info, name: '大' + info.name };
  }
  return info;
}

/**
 * 取得方块对应的 `minecraft:...` 命名空间 ID；未知或非法输入回退为 `minecraft:stone`。
 * 同时接受短 ID（`glass`）与已带命名空间的 ID（`minecraft:glass`）。
 *
 * @param {string} blockId
 * @returns {string}
 */
export function getBlockMcId(blockId) {
  if (typeof blockId !== 'string') return FALLBACK_MC_ID;
  const key = normalizeBlockId(blockId);
  const entry = BLOCK_MAP[key];
  return entry ? entry.mcId : FALLBACK_MC_ID;
}

/** 1 组 = 64 个；1 潜影盒 = 27 组 = 1728 个 */
export const STACK_SIZE = 64;
export const SHULKER_CAPACITY = 27 * STACK_SIZE;

/**
 * 统计体素数组的材料清单。
 * 使用 `resolveBlockInfo` 命名解析，所以导入投影里的未知/冷门 MC 方块也能正确显示名称与 mcId。
 *
 * @param {Array<{block?: string, id?: string}>} voxels
 * @returns {{ totalBlocks: number, uniqueTypes: number, totalStacks: number, totalShulkers: number,
 *   items: Array<{ id: string, mcId: string, name: string, color: string, count: number, stacks: number, remainder: number, shulkers: number }> }}
 */
export function computeMaterialList(voxels) {
  const counts = new Map();
  const halves = new Map();
  if (Array.isArray(voxels)) {
    for (const voxel of voxels) {
      if (!voxel || typeof voxel !== 'object') continue;
      const raw = typeof voxel.block === 'string' ? voxel.block : typeof voxel.id === 'string' ? voxel.id : null;
      if (!raw) continue;
      const id = normalizeBlockId(raw);
      counts.set(id, (counts.get(id) || 0) + 1);
      if (voxel.properties?.type === 'left' || voxel.properties?.type === 'right') {
        halves.set(id, (halves.get(id) || 0) + 1);
      }
    }
  }

  const items = [];
  for (const [id, count] of counts.entries()) {
    const info = resolveBlockInfo(id);
    const large = halves.has(id) ? resolveBlockInfo(id, { type: 'left' }).name : info.name;
    const name = large === info.name || halves.get(id) === count ? large : info.name + '（含' + large + '）';
    items.push({
      id,
      mcId: info.mcId,
      name,
      color: info.color,
      count,
      stacks: Math.floor(count / STACK_SIZE),
      remainder: count % STACK_SIZE,
      shulkers: Number((count / SHULKER_CAPACITY).toFixed(2)),
    });
  }

  // 按数量降序（稳定排序：数量相同时按 id 字典序）
  items.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let totalBlocks = 0;
  let totalStacks = 0;
  let totalShulkers = 0;
  for (const item of items) {
    totalBlocks += item.count;
    totalStacks += item.stacks;
    totalShulkers += item.shulkers;
  }

  return {
    totalBlocks,
    uniqueTypes: items.length,
    totalStacks,
    totalShulkers: Number(totalShulkers.toFixed(2)),
    items,
  };
}

/** 转义 Markdown 表格单元格中的竖线与换行 */
function escapeMdCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** 将高度映射为 ▁▂▃▄▅▆▇█ 迷你条形图（视觉调色板） */
function renderBar(value, max) {
  const ramp = '▁▂▃▄▅▆▇█';
  if (!max || value <= 0) return '';
  const level = Math.max(1, Math.min(ramp.length, Math.ceil((value / max) * ramp.length)));
  return ramp[level - 1].repeat(1);
}

/**
 * 生成美观的 Markdown 备料清单表格。
 * @param {ReturnType<typeof computeMaterialList>} materialList
 * @param {string} [title='我的世界建筑']
 * @returns {string}
 */
export function formatMaterialMarkdown(materialList, title = '我的世界建筑') {
  const list = materialList && typeof materialList === 'object' ? materialList : { totalBlocks: 0, uniqueTypes: 0, totalStacks: 0, totalShulkers: 0, items: [] };
  const items = Array.isArray(list.items) ? list.items : [];
  const safeTitle = typeof title === 'string' && title.trim() ? title.trim() : '我的世界建筑';
  const totalBlocks = Number.isFinite(list.totalBlocks) ? list.totalBlocks : 0;
  const uniqueTypes = Number.isFinite(list.uniqueTypes) ? list.uniqueTypes : items.length;
  const totalStacks = Number.isFinite(list.totalStacks) ? list.totalStacks : 0;
  const totalShulkers = Number.isFinite(list.totalShulkers) ? list.totalShulkers : 0;
  const maxCount = items.reduce((m, it) => Math.max(m, Number(it && it.count) || 0), 0);

  const lines = [];
  lines.push(`# 🧱 ${safeTitle} · 材料清单`);
  lines.push('');
  lines.push(`> **方块总数**：${totalBlocks} 个 · **方块种类**：${uniqueTypes} 种 · **整组**：${totalStacks} 组 · **潜影盒**：${totalShulkers} 盒`);
  lines.push('');
  lines.push('| 方块名称 | 命名空间 ID | 总数 | 整组 | 潜影盒 |');
  lines.push('| :--- | :--- | ---: | ---: | ---: |');

  if (items.length === 0) {
    lines.push('| _（空清单）_ | — | 0 | 0 | 0 |');
  } else {
    for (const it of items) {
      const name = typeof it.name === 'string' ? it.name : String(it.id ?? '');
      const mcId = typeof it.mcId === 'string' ? it.mcId : getBlockMcId(it.id);
      const count = Number(it.count) || 0;
      const stacks = Number.isFinite(it.stacks) ? it.stacks : Math.floor(count / STACK_SIZE);
      const shulkers = Number.isFinite(it.shulkers) ? it.shulkers : Number((count / SHULKER_CAPACITY).toFixed(2));
      const bar = renderBar(count, maxCount);
      lines.push(
        `| ${escapeMdCell(name)} ${bar} | \`${escapeMdCell(mcId)}\` | ${count} | ${stacks} | ${shulkers} |`
      );
    }
  }

  lines.push('');
  lines.push(
    `_换算基准：1 组 = ${STACK_SIZE} 个 · 1 潜影盒 = 27 组 = ${SHULKER_CAPACITY} 个；潜影盒数为向下取整到整盒的参考值。_`
  );
  lines.push('');
  return lines.join('\n');
}

export default {
  BLOCK_CATEGORIES,
  BLOCKS,
  BLOCK_MAP,
  BLOCK_PATTERNS,
  MC_ZH_NAMES,
  registerExternalZhNames,
  getAllKnownBlockEntries,
  clearExternalZhNames,
  normalizeBlockId,
  resolveBlockInfo,
  getBlockMcId,
  computeMaterialList,
  formatMaterialMarkdown,
};
