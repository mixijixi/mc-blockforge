import { resolveBlockInfo } from './blocks.js';

export const PALETTE_MODES = Object.freeze(['balanced', 'cheap', 'quality']);

export const MODE_WEIGHTS = Object.freeze({
  balanced: Object.freeze({ acquisition: 0.45, fidelity: 0.55 }),
  cheap: Object.freeze({ acquisition: 0.82, fidelity: 0.18 }),
  quality: Object.freeze({ acquisition: 0.16, fidelity: 0.84 }),
});

const MODE_LABELS = Object.freeze({
  balanced: '均衡',
  cheap: '低成本',
  quality: '高还原',
});

const MODE_HINTS = Object.freeze({
  balanced: '均衡：兼顾获取成本与还原效果',
  cheap: '低成本：优先常见、易得的生存方块',
  quality: '高还原：优先纹理均匀、还原更稳定的方块',
});

const GROUP_LABELS = Object.freeze({
  clean: '素色建材 羊毛 混凝土 陶瓦',
  wood: '木材 木料 木板',
  stone: '石材 深板岩 砖块',
  other: '其他 自然方块',
});

const UNOBTAINABLE_IDS = new Set([
  'bedrock',
  'barrier',
  'light',
  'command_block',
  'chain_command_block',
  'repeating_command_block',
  'structure_block',
  'structure_void',
  'jigsaw',
  'spawner',
  'trial_spawner',
  'vault',
  'reinforced_deepslate',
  'budding_amethyst',
  'end_portal_frame',
  'end_portal',
  'end_gateway',
  'nether_portal',
  'moving_piston',
  'petrified_oak_slab',
  'debug_stick',
]);

const COMMON_BLOCK_COSTS = new Map([
  ['cobblestone', 8],
  ['mossy_cobblestone', 14],
  ['stone', 10],
  ['smooth_stone', 12],
  ['stone_bricks', 16],
  ['mossy_stone_bricks', 20],
  ['cracked_stone_bricks', 18],
  ['chiseled_stone_bricks', 18],
  ['dirt', 8],
  ['coarse_dirt', 12],
  ['rooted_dirt', 22],
  ['grass_block', 14],
  ['podzol', 28],
  ['mycelium', 32],
  ['sand', 8],
  ['red_sand', 10],
  ['gravel', 8],
  ['clay', 12],
  ['deepslate', 14],
  ['cobbled_deepslate', 10],
  ['polished_deepslate', 14],
  ['deepslate_bricks', 16],
  ['cracked_deepslate_bricks', 18],
  ['deepslate_tiles', 16],
  ['cracked_deepslate_tiles', 18],
  ['chiseled_deepslate', 18],
  ['tuff', 12],
  ['polished_tuff', 14],
  ['tuff_bricks', 16],
  ['chiseled_tuff', 18],
  ['sandstone', 16],
  ['red_sandstone', 18],
  ['smooth_sandstone', 18],
  ['cut_sandstone', 18],
  ['chiseled_sandstone', 18],
  ['smooth_red_sandstone', 20],
  ['cut_red_sandstone', 20],
  ['chiseled_red_sandstone', 20],
  ['bricks', 24],
  ['mud', 14],
  ['packed_mud', 20],
  ['mud_bricks', 24],
  ['moss_block', 22],
  ['pale_moss_block', 22],
  ['terracotta', 16],
  ['snow_block', 10],
  ['ice', 16],
  ['packed_ice', 40],
  ['blue_ice', 72],
  ['furnace', 18],
  ['crafting_table', 18],
  ['chest', 18],
  ['trapped_chest', 24],
  ['barrel', 20],
  ['bookshelf', 30],
  ['target', 32],
  ['hay_block', 20],
  ['dried_kelp_block', 34],
  ['honeycomb_block', 34],
  ['melon', 18],
  ['pumpkin', 16],
  ['carved_pumpkin', 18],
  ['jack_o_lantern', 20],
  ['copper_block', 30],
  ['cut_copper', 31],
  ['chiseled_copper', 32],
  ['copper_grate', 32],
  ['copper_bulb', 34],
  ['lightning_rod', 28],
  ['netherrack', 32],
  ['basalt', 34],
  ['smooth_basalt', 35],
  ['polished_basalt', 35],
  ['blackstone', 34],
  ['polished_blackstone', 35],
  ['polished_blackstone_bricks', 37],
  ['chiseled_polished_blackstone', 38],
  ['nether_bricks', 38],
  ['end_stone', 42],
  ['end_stone_bricks', 44],
]);

const EXPENSIVE_BLOCK_COSTS = new Map([
  ['iron_block', 62],
  ['gold_block', 78],
  ['diamond_block', 95],
  ['emerald_block', 95],
  ['lapis_block', 66],
  ['coal_block', 55],
  ['redstone_block', 54],
  ['amethyst_block', 50],
  ['raw_iron_block', 68],
  ['raw_gold_block', 80],
  ['raw_copper_block', 46],
  ['netherite_block', 98],
  ['ancient_debris', 98],
  ['obsidian', 55],
  ['crying_obsidian', 68],
  ['quartz_block', 50],
  ['smooth_quartz', 52],
  ['chiseled_quartz_block', 52],
  ['quartz_pillar', 52],
  ['quartz_bricks', 52],
  ['glowstone', 58],
  ['sea_lantern', 68],
  ['shroomlight', 56],
  ['ochre_froglight', 56],
  ['verdant_froglight', 56],
  ['pearlescent_froglight', 56],
  ['sponge', 72],
  ['wet_sponge', 78],
  ['prismarine', 44],
  ['prismarine_bricks', 48],
  ['dark_prismarine', 50],
  ['purpur_block', 54],
  ['purpur_pillar', 54],
  ['bone_block', 40],
  ['lodestone', 65],
  ['respawn_anchor', 82],
  ['enchanting_table', 68],
  ['anvil', 64],
  ['chipped_anvil', 64],
  ['damaged_anvil', 64],
  ['beacon', 98],
  ['conduit', 88],
  ['ender_chest', 72],
  ['daylight_detector', 42],
]);

const EXTRA_ZH_NAMES = Object.freeze({
  snow_block: '雪块',
  chiseled_tuff: '雕纹凝灰岩',
  polished_basalt: '磨制玄武岩',
  chiseled_deepslate: '雕纹深板岩',
  reinforced_deepslate: '强化深板岩',
  cracked_deepslate_tiles: '裂纹深板岩瓦',
  chiseled_stone_bricks: '雕纹石砖',
  raw_gold_block: '粗金块',
  cinnabar: '朱砂块',
  polished_cinnabar: '磨制朱砂块',
  cinnabar_bricks: '朱砂砖',
  sulfur: '硫磺块',
  polished_sulfur: '磨制硫磺块',
  sulfur_bricks: '硫磺砖',
  melon: '西瓜',
  pumpkin: '南瓜',
});

const COLOR_ZH = Object.freeze({
  white: '白色',
  orange: '橙色',
  magenta: '品红色',
  light_blue: '淡蓝色',
  yellow: '黄色',
  lime: '黄绿色',
  pink: '粉红色',
  gray: '灰色',
  light_gray: '淡灰色',
  cyan: '青色',
  purple: '紫色',
  blue: '蓝色',
  brown: '棕色',
  green: '绿色',
  red: '红色',
  black: '黑色',
});

const COLOR_SUFFIX_ZH = Object.freeze({
  wool: '羊毛',
  concrete: '混凝土',
  concrete_powder: '混凝土粉末',
  terracotta: '陶瓦',
  stained_glass: '染色玻璃',
  glazed_terracotta: '带釉陶瓦',
});

const WOOD_ZH = Object.freeze({
  oak: '橡木',
  spruce: '云杉木',
  birch: '白桦木',
  jungle: '丛林木',
  acacia: '金合欢木',
  dark_oak: '深色橡木',
  mangrove: '红树木',
  cherry: '樱花木',
  bamboo: '竹',
  pale_oak: '苍白橡木',
  crimson: '绯红木',
  warped: '诡异木',
});

const WOOD_SHAPE_ZH = Object.freeze({
  planks: '木板',
  mosaic: '马赛克',
  log: '原木',
  wood: '木',
  stem: '菌柄',
  hyphae: '菌核',
  slab: '台阶',
  stairs: '楼梯',
  fence: '栅栏',
  fence_gate: '栅栏门',
  door: '门',
  trapdoor: '活板门',
  button: '按钮',
  pressure_plate: '压力板',
  sign: '告示牌',
  wall_sign: '墙上告示牌',
});

const STYLE = `
.ppui {
  --ppui-bg: var(--glass-panel, linear-gradient(155deg, #282b34, #17191f));
  --ppui-border: var(--line, rgba(255, 255, 255, 0.16));
  --ppui-text: var(--text-main, #f4f2ed);
  --ppui-muted: var(--text-muted, rgba(244, 242, 237, 0.68));
  --ppui-dim: var(--text-dim, rgba(244, 242, 237, 0.5));
  --ppui-input-bg: var(--glass-input-bg, rgba(0, 0, 0, 0.24));
  --ppui-item-bg: var(--glass-slot, rgba(255, 255, 255, 0.05));
  --ppui-item-hover: var(--glass-slot-hover, rgba(255, 255, 255, 0.11));
  --ppui-control-bg: var(--glass-btn, rgba(255, 255, 255, 0.08));
  --ppui-control-hover: var(--glass-btn-hover, rgba(255, 255, 255, 0.16));
  --ppui-active-bg: var(--glass-active-bg, linear-gradient(145deg, #e5b66c, #b6843d));
  --ppui-active-text: var(--glass-active-text, #21170a);
  --ppui-accent: var(--brass, #d9a657);
  --ppui-accent-line: var(--brass-line, rgba(217, 166, 87, 0.58));
  --ppui-focus: var(--verdigris, #4db8a8);
  box-sizing: border-box;
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--ppui-border);
  border-radius: 10px;
  background: var(--ppui-bg);
  color: var(--ppui-text);
  box-shadow: 0 5px 16px rgba(0, 0, 0, 0.16);
  color-scheme: dark;
  font: 12px/1.4 var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif);
}
.ppui *, .ppui *::before, .ppui *::after { box-sizing: border-box; }
.ppui [hidden] { display: none !important; }
.ppui button, .ppui input { font: inherit; }
.ppui-head {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 6px 9px;
  border: 0;
  border-bottom: 1px solid var(--ppui-border);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ppui[data-collapsed="true"] .ppui-head { border-bottom-color: transparent; }
.ppui-head:hover { background: var(--ppui-item-bg); }
.ppui-head:focus-visible, .ppui button:focus-visible, .ppui input:focus-visible, .ppui-item:has(input:focus-visible) {
  outline: 2px solid var(--ppui-focus);
  outline-offset: 1px;
}
.ppui-title { font-weight: 700; letter-spacing: 0.01em; white-space: nowrap; }
.ppui-summary {
  min-width: 0;
  overflow: hidden;
  color: var(--ppui-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ppui-chevron { width: 12px; height: 12px; display: grid; place-items: center; color: var(--ppui-muted); }
.ppui-chevron::before {
  content: "";
  display: block;
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 0.15s ease;
}
.ppui-head[aria-expanded="true"] .ppui-chevron::before { transform: rotate(45deg) translate(-1px, -1px); }
.ppui-body {
  display: grid;
  gap: 7px;
  padding: 8px 9px 9px;
}
.ppui-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 5px;
}
.ppui-search {
  min-width: 0;
  height: 27px;
  padding: 0 8px;
  border: 1px solid var(--ppui-border);
  border-radius: 6px;
  background: var(--ppui-input-bg);
  color: var(--ppui-text);
}
.ppui-search::placeholder { color: var(--ppui-dim); }
.ppui-search:focus { border-color: var(--ppui-accent-line); }
.ppui-actions, .ppui-modes, .ppui-options { display: flex; align-items: center; gap: 5px; }
.ppui-modes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ppui-btn {
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--ppui-border);
  border-radius: 6px;
  background: var(--ppui-control-bg);
  color: var(--ppui-text);
  white-space: nowrap;
  cursor: pointer;
}
.ppui-btn:hover:not(:disabled) { background: var(--ppui-control-hover); }
.ppui-btn:disabled { opacity: 0.45; cursor: default; }
.ppui-mode { width: 100%; }
.ppui-mode[aria-pressed="true"] {
  border-color: var(--ppui-accent-line);
  background: var(--ppui-active-bg);
  color: var(--ppui-active-text);
  font-weight: 700;
}
.ppui-options { justify-content: space-between; flex-wrap: wrap; }
.ppui-easy {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ppui-text);
  cursor: pointer;
  user-select: none;
}
.ppui-easy input, .ppui-box { margin: 0; accent-color: var(--ppui-accent); }
.ppui-mode-desc { color: var(--ppui-muted); font-size: 11px; }
.ppui-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(164px, 1fr));
  gap: 4px;
  max-height: 196px;
  overflow: auto;
  padding: 2px;
  scrollbar-width: thin;
}
.ppui-item {
  display: grid;
  grid-template-columns: auto 14px minmax(0, 1fr);
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--ppui-item-bg);
  cursor: pointer;
}
.ppui-item:hover { background: var(--ppui-item-hover); border-color: var(--ppui-border); }
.ppui-item:has(input:checked) { border-color: var(--ppui-accent-line); }
.ppui-swatch {
  width: 14px;
  height: 14px;
  border: 1px solid rgba(128, 128, 128, 0.55);
  border-radius: 3px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
.ppui-item-text { min-width: 0; display: grid; gap: 1px; }
.ppui-item-name { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.ppui-item-sub {
  overflow: hidden;
  color: var(--ppui-muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ppui-empty { grid-column: 1 / -1; padding: 16px 8px; color: var(--ppui-muted); text-align: center; }
@media (prefers-color-scheme: light) {
  .ppui {
    --ppui-bg: var(--glass-panel, linear-gradient(155deg, #ffffff, #edf2f8));
    --ppui-border: var(--line, rgba(74, 103, 137, 0.22));
    --ppui-text: var(--text-main, #1f2c3d);
    --ppui-muted: var(--text-muted, rgba(31, 44, 61, 0.68));
    --ppui-dim: var(--text-dim, rgba(31, 44, 61, 0.48));
    --ppui-input-bg: var(--glass-input-bg, rgba(255, 255, 255, 0.72));
    --ppui-item-bg: var(--glass-slot, rgba(255, 255, 255, 0.48));
    --ppui-item-hover: var(--glass-slot-hover, rgba(255, 255, 255, 0.84));
    --ppui-control-bg: var(--glass-btn, rgba(255, 255, 255, 0.66));
    --ppui-control-hover: var(--glass-btn-hover, rgba(255, 255, 255, 0.92));
    --ppui-active-bg: var(--glass-active-bg, linear-gradient(145deg, #3f7894, #2f6179));
    --ppui-active-text: var(--glass-active-text, #ffffff);
    --ppui-accent: var(--brass, #2f6f89);
    --ppui-accent-line: var(--brass-line, rgba(47, 111, 137, 0.55));
    --ppui-focus: var(--verdigris, #2f8088);
    box-shadow: 0 5px 16px rgba(43, 62, 84, 0.12);
    color-scheme: light;
  }
}
body[data-theme="pearl-glass"] .ppui, [data-theme="light"] .ppui, .ppui[data-theme="light"] {
  --ppui-bg: var(--glass-panel, linear-gradient(155deg, #ffffff, #edf2f8));
  --ppui-border: var(--line, rgba(74, 103, 137, 0.22));
  --ppui-text: var(--text-main, #1f2c3d);
  --ppui-muted: var(--text-muted, rgba(31, 44, 61, 0.68));
  --ppui-dim: var(--text-dim, rgba(31, 44, 61, 0.48));
  --ppui-input-bg: var(--glass-input-bg, rgba(255, 255, 255, 0.72));
  --ppui-item-bg: var(--glass-slot, rgba(255, 255, 255, 0.48));
  --ppui-item-hover: var(--glass-slot-hover, rgba(255, 255, 255, 0.84));
  --ppui-control-bg: var(--glass-btn, rgba(255, 255, 255, 0.66));
  --ppui-control-hover: var(--glass-btn-hover, rgba(255, 255, 255, 0.92));
  --ppui-active-bg: var(--glass-active-bg, linear-gradient(145deg, #3f7894, #2f6179));
  --ppui-active-text: var(--glass-active-text, #ffffff);
  --ppui-accent: var(--brass, #2f6f89);
  --ppui-accent-line: var(--brass-line, rgba(47, 111, 137, 0.55));
  --ppui-focus: var(--verdigris, #2f8088);
  color-scheme: light;
}
@media (max-width: 520px) {
  .ppui-toolbar { grid-template-columns: 1fr; }
  .ppui-list { grid-template-columns: 1fr; max-height: 220px; }
}
`;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function hasCjk(value) {
  return /[\u3400-\u9fff]/.test(value);
}

export function normalizeMode(mode) {
  return PALETTE_MODES.includes(mode) ? mode : 'balanced';
}

export function paletteBlockId(block) {
  let raw = '';
  if (typeof block === 'string') raw = block;
  else if (block && typeof block === 'object') {
    raw = block.id ?? block.mcId ?? block.block ?? '';
  }
  if (typeof raw !== 'string') return '';
  const id = raw.trim().toLowerCase();
  return id.startsWith('minecraft:') ? id.slice('minecraft:'.length) : id;
}

export function isSurvivalObtainable(block) {
  if (block && typeof block === 'object') {
    if (block.creativeOnly === true || block.survivalObtainable === false) return false;
  }
  const id = paletteBlockId(block);
  if (!id) return true;
  if (UNOBTAINABLE_IDS.has(id)) return false;
  return !/^infested_|^light_block_/.test(id);
}

function explicitAcquisitionCost(block) {
  if (!block || typeof block !== 'object') return null;
  for (const key of ['survivalCost', 'acquisitionCost', 'cost']) {
    if (Object.prototype.hasOwnProperty.call(block, key)) {
      const value = finiteNumber(block[key]);
      if (value !== null) return clamp(value, 0, 100);
    }
  }
  return null;
}

function baseAcquisitionCost(id, block) {
  if (COMMON_BLOCK_COSTS.has(id)) return COMMON_BLOCK_COSTS.get(id);
  if (EXPENSIVE_BLOCK_COSTS.has(id)) return EXPENSIVE_BLOCK_COSTS.get(id);

  if (id.startsWith('waxed_')) {
    const unwaxed = id.slice(6);
    if (COMMON_BLOCK_COSTS.has(unwaxed)) return COMMON_BLOCK_COSTS.get(unwaxed) + 1;
    if (EXPENSIVE_BLOCK_COSTS.has(unwaxed)) return EXPENSIVE_BLOCK_COSTS.get(unwaxed) + 1;
  }

  if (/copper/.test(id) && !/^raw_copper/.test(id)) {
    let cost = 30;
    if (/oxidized/.test(id)) cost += 8;
    else if (/weathered/.test(id)) cost += 4;
    else if (/exposed/.test(id)) cost += 2;
    if (id.startsWith('waxed_')) cost += 1;
    return cost;
  }
  if (/_glazed_terracotta$/.test(id)) return 44;
  if (/_terracotta$/.test(id)) return 18;
  if (/_concrete_powder$/.test(id)) return 24;
  if (/_concrete$/.test(id)) return 20;
  if (/_wool$/.test(id)) return 12;
  if (/_stained_glass$/.test(id)) return 18;
  if (/^(?:crimson|warped)_/.test(id)) return 32;
  if (/(?:planks|mosaic)$/.test(id)) return 14;
  if (/(?:log|wood|stem|hyphae)$/.test(id)) return 18;
  if (/_leaves$/.test(id)) return 16;
  if (/_bricks$/.test(id)) return 26;
  if (/_ore$/.test(id)) return 45;
  if (/^raw_/.test(id)) return 62;
  if (/quartz/.test(id)) return 52;
  if (/^(?:glass|tinted_glass)$/.test(id)) return 16;
  if (id === 'water') return 4;
  if (id === 'lava') return 12;

  const group = block && typeof block === 'object' ? block.group : '';
  if (group === 'clean') return 20;
  if (group === 'wood') return 22;
  if (group === 'stone') return 28;
  if (group === 'other') return 38;
  return 48;
}

export function estimateBlockCost(block) {
  if (!paletteBlockId(block)) return 55;
  if (!isSurvivalObtainable(block)) return 100;

  const explicit = explicitAcquisitionCost(block);
  const id = paletteBlockId(block);
  let cost = explicit;
  if (cost === null) {
    cost = baseAcquisitionCost(id, block);
    if ((block && typeof block === 'object' && block.gravity === true) || id.endsWith('_concrete_powder')) {
      cost += 6;
    }
  }

  if (block && typeof block === 'object' && block.survivalEasy === false) cost = Math.max(cost, 60);
  if (block && typeof block === 'object' && block.survivalEasy === true) cost = Math.min(cost, 35);
  return round2(clamp(cost, 0, 100));
}

export function isSurvivalEasy(block) {
  if (!isSurvivalObtainable(block)) return false;
  if (block && typeof block === 'object' && typeof block.survivalEasy === 'boolean') return block.survivalEasy;
  return estimateBlockCost(block) <= 36;
}

export function textureFidelity(block) {
  if (block && typeof block === 'object') {
    const explicit = finiteNumber(block.fidelity);
    if (explicit !== null) return round2(clamp(explicit, 0, 100));
  }

  let variance = 12;
  if (block && typeof block === 'object') {
    const mainVariance = finiteNumber(block.variance);
    if (mainVariance !== null) {
      variance = mainVariance;
    } else {
      const parts = [];
      const sideVariance = finiteNumber(block.sideVariance);
      const topVariance = finiteNumber(block.topVariance);
      if (sideVariance !== null) parts.push(sideVariance);
      if (topVariance !== null) parts.push(topVariance);
      if (parts.length) variance = parts.reduce((sum, value) => sum + value, 0) / parts.length;
    }
  }

  let score = 100 - clamp((clamp(variance, 0, 128) / 48) * 80, 0, 80);
  if (block && typeof block === 'object') {
    if (block.transparent === true) score -= 25;
    if (block.gravity === true) score -= 8;
  }
  return round2(clamp(score, 0, 100));
}

export function blockCost(block, mode = 'balanced') {
  const weights = MODE_WEIGHTS[normalizeMode(mode)];
  const acquisition = estimateBlockCost(block);
  const fidelityGap = 100 - textureFidelity(block);
  let score = acquisition * weights.acquisition + fidelityGap * weights.fidelity;
  if (!isSurvivalObtainable(block)) score += 35;
  return round2(score);
}

export function rankBlocks(blocks, mode = 'balanced', options = {}) {
  if (!Array.isArray(blocks)) return [];
  const survivalOnly = Boolean(options && (options.survivalOnly ?? options.easyOnly));
  const normalizedMode = normalizeMode(mode);
  return blocks
    .map((block, index) => ({ block, index, score: blockCost(block, normalizedMode) }))
    .filter(({ block }) => !survivalOnly || isSurvivalEasy(block))
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map(({ block }) => block);
}

function generatedChineseName(id) {
  if (EXTRA_ZH_NAMES[id]) return EXTRA_ZH_NAMES[id];

  const colorMatch = id.match(/^(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_(wool|concrete_powder|concrete|terracotta|stained_glass|glazed_terracotta)$/);
  if (colorMatch) return COLOR_ZH[colorMatch[1]] + COLOR_SUFFIX_ZH[colorMatch[2]];

  const woodMatch = id.match(/^(stripped_)?(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|pale_oak|crimson|warped)_(planks|mosaic|log|wood|stem|hyphae|slab|stairs|fence|fence_gate|door|trapdoor|button|pressure_plate|sign|wall_sign)$/);
  if (woodMatch) {
    const prefix = woodMatch[1] ? '去皮' : '';
    return prefix + WOOD_ZH[woodMatch[2]] + WOOD_SHAPE_ZH[woodMatch[3]];
  }
  return '';
}

export function getPaletteBlockName(block) {
  const id = paletteBlockId(block);
  let explicit = '';
  if (block && typeof block === 'object') {
    for (const key of ['name', 'zhName', 'label']) {
      if (typeof block[key] === 'string' && block[key].trim()) {
        explicit = block[key].trim();
        if (hasCjk(explicit)) return explicit;
      }
    }
  }
  if (id) {
    const info = resolveBlockInfo(id);
    if (info && typeof info.name === 'string' && info.name.trim() && info.name !== id) return info.name;
    const generated = generatedChineseName(id);
    if (generated) return generated;
  }
  return explicit || id || '未知方块';
}

function normalizeRgb(value) {
  if (!Array.isArray(value) || value.length < 3) return null;
  const channels = value.slice(0, 3).map(finiteNumber);
  if (channels.some((channel) => channel === null)) return null;
  return `rgb(${channels.map((channel) => clamp(Math.round(channel), 0, 255)).join(', ')})`;
}

function blockSwatch(block, id) {
  if (block && typeof block === 'object') {
    for (const key of ['sideRgb', 'topRgb', 'rgb']) {
      const rgb = normalizeRgb(block[key]);
      if (rgb) return rgb;
    }
    if (typeof block.color === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(block.color.trim())) {
      return block.color.trim();
    }
  }
  if (id) {
    const info = resolveBlockInfo(id);
    if (info && typeof info.color === 'string') return info.color;
  }
  return '#7d8ba1';
}

function resolveTarget(host) {
  if (typeof host === 'string') {
    if (typeof document === 'undefined') throw new TypeError('mountPalette: 当前环境没有 document');
    const found = document.querySelector(host);
    if (!found) throw new TypeError(`mountPalette: 未找到挂载节点 ${host}`);
    return found;
  }
  if (!host || typeof host.appendChild !== 'function') {
    throw new TypeError('mountPalette: host 必须是 DOM 元素');
  }
  return host;
}

function resolveDocument(host) {
  if (host.ownerDocument) return host.ownerDocument;
  if (typeof host.createElement === 'function') return host;
  if (typeof document !== 'undefined') return document;
  throw new TypeError('mountPalette: 找不到可用的 document');
}

function appendChildren(parent, children) {
  for (const child of children) parent.appendChild(child);
  return parent;
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function mountPalette(host, onChange) {
  const target = resolveTarget(host);
  const doc = resolveDocument(target);
  const notify = typeof onChange === 'function' ? onChange : () => {};
  const state = {
    mode: 'balanced',
    survivalOnly: false,
    query: '',
    collapsed: false,
    blocks: [],
    entries: [],
  };
  const selection = new Map();

  const root = doc.createElement('section');
  root.className = 'ppui';
  root.setAttribute('data-collapsed', 'false');
  root.setAttribute('data-mode', state.mode);
  root.setAttribute('aria-label', '像素画方块范围');

  const style = doc.createElement('style');
  style.setAttribute('data-ppui-style', '');
  style.textContent = STYLE;

  const head = doc.createElement('button');
  head.type = 'button';
  head.className = 'ppui-head';
  head.setAttribute('aria-expanded', 'true');

  const title = doc.createElement('span');
  title.className = 'ppui-title';
  title.textContent = '像素画方块范围';

  const summary = doc.createElement('span');
  summary.className = 'ppui-summary';
  summary.textContent = '尚未载入方块';

  const chevron = doc.createElement('span');
  chevron.className = 'ppui-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  appendChildren(head, [title, summary, chevron]);

  const body = doc.createElement('div');
  body.className = 'ppui-body';

  const toolbar = doc.createElement('div');
  toolbar.className = 'ppui-toolbar';

  const search = doc.createElement('input');
  search.type = 'search';
  search.className = 'ppui-search';
  search.placeholder = '搜索中文名或 ID';
  search.setAttribute('aria-label', '搜索像素画方块');

  const actions = doc.createElement('div');
  actions.className = 'ppui-actions';

  const selectAllButton = doc.createElement('button');
  selectAllButton.type = 'button';
  selectAllButton.className = 'ppui-btn';
  selectAllButton.textContent = '全选';

  const invertButton = doc.createElement('button');
  invertButton.type = 'button';
  invertButton.className = 'ppui-btn';
  invertButton.textContent = '反选';

  appendChildren(actions, [selectAllButton, invertButton]);
  appendChildren(toolbar, [search, actions]);

  const modes = doc.createElement('div');
  modes.className = 'ppui-modes';
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', '像素画方案');
  const modeButtons = new Map();
  for (const mode of PALETTE_MODES) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ppui-btn ppui-mode';
    button.setAttribute('data-mode', mode);
    button.setAttribute('aria-pressed', mode === state.mode ? 'true' : 'false');
    button.title = MODE_LABELS[mode];
    button.textContent = MODE_LABELS[mode];
    button.addEventListener('click', () => {
      if (state.mode === mode) return;
      state.mode = mode;
      syncMode();
      notify();
    });
    modeButtons.set(mode, button);
    modes.appendChild(button);
  }

  const options = doc.createElement('div');
  options.className = 'ppui-options';

  const easyLabel = doc.createElement('label');
  easyLabel.className = 'ppui-easy';
  const easyInput = doc.createElement('input');
  easyInput.type = 'checkbox';
  easyInput.setAttribute('data-role', 'survival-easy');
  const easyText = doc.createElement('span');
  easyText.textContent = '生存易得';
  appendChildren(easyLabel, [easyInput, easyText]);

  const modeDescription = doc.createElement('span');
  modeDescription.className = 'ppui-mode-desc';
  appendChildren(options, [easyLabel, modeDescription]);

  const list = doc.createElement('div');
  list.className = 'ppui-list';
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '像素画方块列表');

  appendChildren(body, [toolbar, modes, options, list]);
  appendChildren(root, [style, head, body]);
  clearChildren(target);
  target.appendChild(root);

  function isSelected(entry) {
    return selection.has(entry.key) ? selection.get(entry.key) : true;
  }

  function getActiveEntries() {
    return state.survivalOnly
      ? state.entries.filter((entry) => entry.survivalEasy)
      : state.entries;
  }

  function getVisibleEntries() {
    const terms = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const active = getActiveEntries();
    if (!terms.length) return active;
    return active.filter((entry) => terms.every((term) => entry.searchText.includes(term)));
  }

  function syncMode() {
    root.setAttribute('data-mode', state.mode);
    for (const [mode, button] of modeButtons) {
      button.setAttribute('aria-pressed', mode === state.mode ? 'true' : 'false');
    }
    modeDescription.textContent = MODE_HINTS[state.mode];
  }

  function updateSummary() {
    if (!state.entries.length) {
      summary.textContent = '尚未载入方块';
      return;
    }
    const active = getActiveEntries();
    const visible = getVisibleEntries();
    const picked = active.filter(isSelected).length;
    const matchNote = visible.length !== active.length ? ` · 匹配 ${visible.length}` : '';
    summary.textContent = `${picked}/${active.length} 已选${matchNote}`;
    selectAllButton.disabled = visible.length === 0;
    invertButton.disabled = visible.length === 0;
  }

  function createEntry(block, index, occurrences) {
    const id = paletteBlockId(block);
    const baseKey = id || `__unknown_${index}`;
    const occurrence = occurrences.get(baseKey) || 0;
    occurrences.set(baseKey, occurrence + 1);
    const key = occurrence ? `${baseKey}#${occurrence}` : baseKey;
    const name = getPaletteBlockName(block);
    const mcId = block && typeof block === 'object' && typeof block.mcId === 'string'
      ? block.mcId
      : (id ? (id.includes(':') ? id : `minecraft:${id}`) : '');
    const group = block && typeof block === 'object' && typeof block.group === 'string' ? block.group : '';
    const groupLabel = GROUP_LABELS[group] || '';
    return {
      key,
      block,
      id: id || '未知方块',
      mcId,
      name,
      groupLabel,
      searchText: [name, id, mcId, groupLabel].join(' ').toLowerCase(),
      swatch: blockSwatch(block, id),
      cost: estimateBlockCost(block),
      fidelity: textureFidelity(block),
      survivalEasy: isSurvivalEasy(block),
    };
  }

  function renderList() {
    clearChildren(list);
    const visible = getVisibleEntries();
    if (!visible.length) {
      const empty = doc.createElement('div');
      empty.className = 'ppui-empty';
      empty.textContent = state.entries.length ? '没有匹配的方块' : '等待载入方块';
      list.appendChild(empty);
      updateSummary();
      return;
    }

    for (const entry of visible) {
      const item = doc.createElement('label');
      item.className = 'ppui-item';
      item.title = `${entry.name} · ${entry.mcId || entry.id}`;

      const checkbox = doc.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'ppui-box';
      checkbox.checked = isSelected(entry);
      checkbox.setAttribute('data-block-key', entry.key);
      checkbox.setAttribute('aria-label', entry.name);

      const swatch = doc.createElement('span');
      swatch.className = 'ppui-swatch';
      swatch.style.backgroundColor = entry.swatch;
      swatch.setAttribute('aria-hidden', 'true');

      const text = doc.createElement('span');
      text.className = 'ppui-item-text';
      const name = doc.createElement('span');
      name.className = 'ppui-item-name';
      name.textContent = entry.name;
      const meta = doc.createElement('span');
      meta.className = 'ppui-item-sub';
      meta.textContent = `${entry.id} · 成本 ${Math.round(entry.cost)} · 还原 ${Math.round(entry.fidelity)}`;
      appendChildren(text, [name, meta]);
      appendChildren(item, [checkbox, swatch, text]);
      list.appendChild(item);
    }
    updateSummary();
  }

  function applyBulk(kind) {
    const visible = getVisibleEntries();
    if (!visible.length) return;
    for (const entry of visible) {
      selection.set(entry.key, kind === 'all' ? true : !isSelected(entry));
    }
    renderList();
    notify();
  }

  head.addEventListener('click', () => {
    state.collapsed = !state.collapsed;
    body.hidden = state.collapsed;
    root.setAttribute('data-collapsed', state.collapsed ? 'true' : 'false');
    head.setAttribute('aria-expanded', state.collapsed ? 'false' : 'true');
  });

  search.addEventListener('input', () => {
    state.query = String(search.value || '');
    renderList();
  });

  selectAllButton.addEventListener('click', () => applyBulk('all'));
  invertButton.addEventListener('click', () => applyBulk('invert'));

  easyInput.addEventListener('change', () => {
    state.survivalOnly = Boolean(easyInput.checked);
    renderList();
    notify();
  });

  root.addEventListener('change', (event) => {
    const input = event && event.target;
    if (!input || typeof input.getAttribute !== 'function') return;
    const key = input.getAttribute('data-block-key');
    if (!key) return;
    selection.set(key, Boolean(input.checked));
    updateSummary();
    notify();
  });

  function filter(blocks) {
    const source = Array.isArray(blocks) ? blocks.slice() : [];
    // Retain the focused checkbox and scroll position during live preview updates.
    if (source.length !== state.blocks.length || source.some((block,i) => state.blocks[i] !== block)) {
      state.blocks = source;
      const occurrences = new Map();
      state.entries = source.map((block, index) => createEntry(block, index, occurrences));
      renderList();
    }
    const result = [];
    for (const entry of state.entries) {
      if (!isSelected(entry)) continue;
      if (state.survivalOnly && !entry.survivalEasy) continue;
      result.push(entry.block);
    }
    return result;
  }

  function mode() {
    return state.mode;
  }

  syncMode();
  renderList();
  return { filter, mode };
}
