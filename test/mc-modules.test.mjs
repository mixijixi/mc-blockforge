/**
 * BlockForge Studio · mc-modules 单元测试
 * 运行：node --test test/mc-modules.test.mjs
 *
 * 覆盖范围：
 *   blocks.js     → 66 方块完整性与元数据、6 分类、透明/发光标记、normalizeBlockId/resolveBlockInfo、
 *                   材料清单 64/1728 换算、Markdown 输出
 *   block-recommender.js → 性质分类、红石安全推荐、建筑换肤推荐、批量替换纯函数
 *   generators.js → 7 种生成器输出非空、无重复坐标、y >= 0、方块 ID 合法、包围盒与居中
 *   mc-tools.js   → 下界正反换算（含负坐标）、区块与 .mca、堆叠拆分、铁砧最优顺序
 *   pixel-converter.js → CIEDE2000、区域平均降采样、带抖动/浮雕/朝向的图片转体素引擎
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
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
  STACK_SIZE,
  SHULKER_CAPACITY,
} from '../public/modules/blocks.js';

import {
  PROPERTY_GROUPS,
  classifyBlockProperties,
  recommendReplacements,
  applyBlockReplacement,
} from '../public/modules/block-recommender.js';

import {
  rgbToLab,
  ciede2000,
  resampleImageArea,
  applyUnsharpMask,
  convertRgbaToVoxels,
} from '../public/modules/pixel-converter.js';

import {
  GENERATOR_PRESETS,
  generateSphere,
  generateDome,
  generateCylinder,
  generatePyramid,
  generateWatchtower,
  generateNetherShrine,
  generateCreeperStatue,
  generateByPreset,
} from '../public/modules/generators.js';

import {
  convertNetherCoords,
  getStackBreakdown,
  optimizeAnvilOrder,
  ANVIL_TOO_EXPENSIVE,
} from '../public/modules/mc-tools.js';

// ─────────────────────────────────────────────────────────────────────────────
// 通用断言辅助
// ─────────────────────────────────────────────────────────────────────────────

const GEN_ID = /^[a-z0-9_]+$/;
const MC_ID = /^minecraft:[a-z0-9_]+$/;
const HEX6 = /^#[0-9a-f]{6}$/;

/** 生成器输出必须满足的通用不变量 */
function assertVoxelInvariants(blueprint, label) {
  assert.ok(blueprint && typeof blueprint === 'object', `${label}: 返回值应为对象`);
  assert.equal(typeof blueprint.id, 'string', `${label}: id 应为字符串`);
  assert.equal(typeof blueprint.name, 'string', `${label}: name 应为字符串`);
  assert.equal(typeof blueprint.description, 'string', `${label}: description 应为字符串`);
  assert.ok(Array.isArray(blueprint.voxels), `${label}: voxels 应为数组`);
  assert.ok(blueprint.voxels.length > 0, `${label}: voxels 不应为空`);

  const seen = new Set();
  let minY = Infinity;
  for (const v of blueprint.voxels) {
    assert.equal(typeof v, 'object', `${label}: 体素应为对象`);
    assert.ok(Number.isInteger(v.x) && Number.isInteger(v.y) && Number.isInteger(v.z),
      `${label}: 坐标必须为整数，收到 (${v.x}, ${v.y}, ${v.z})`);
    assert.ok(v.y >= 0, `${label}: 必须 y >= 0，收到 ${v.y}`);
    assert.ok(Object.prototype.hasOwnProperty.call(BLOCK_MAP, v.block),
      `${label}: 方块 ${JSON.stringify(v.block)} 不在 BLOCK_MAP 中`);
    const key = `${v.x},${v.y},${v.z}`;
    assert.ok(!seen.has(key), `${label}: 坐标重复 (${key})`);
    seen.add(key);
    if (v.y < minY) minY = v.y;
  }
  assert.equal(minY, 0, `${label}: 最小 y 应为 0，收到 ${minY}（保证落地）`);
}

/** 计算一组体素中某方块的数量 */
function countBlock(voxels, block) {
  let n = 0;
  for (const v of voxels) if (v.block === block) n++;
  return n;
}

/** 判断一个坐标是否被占用 */
function hasVoxel(voxels, x, y, z, block) {
  return voxels.some((v) => v.x === x && v.y === y && v.z === z && (!block || v.block === block));
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. blocks.js —— 方块词典
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · 方块词典', () => {
  it('BLOCK_CATEGORIES 恰好包含契约要求的 6 个分类（含 Phase 2 的 redstone）', () => {
    assert.equal(BLOCK_CATEGORIES.length, 6);
    assert.deepEqual(
      BLOCK_CATEGORIES.map((c) => c.id),
      ['basic', 'nature', 'ore', 'decor', 'color', 'redstone']
    );
    const redstone = BLOCK_CATEGORIES.find((c) => c.id === 'redstone');
    assert.equal(redstone.name, '红石与机械');
    for (const c of BLOCK_CATEGORIES) {
      assert.equal(typeof c.name, 'string');
      assert.ok(c.name.length > 0, `分类 ${c.id} 应有中文名`);
    }
  });

  it('BLOCKS 恰好 66 种（42 Phase 1 + 24 Phase 2），且含全部核心 ID', () => {
    const REQUIRED = [
      // Phase 1 的 42 种
      'grass_block', 'dirt', 'stone', 'cobblestone', 'stone_bricks', 'deepslate_bricks', 'bricks',
      'quartz_block', 'obsidian', 'sandstone', 'oak_log', 'oak_planks', 'spruce_planks', 'birch_planks',
      'dark_oak_planks', 'oak_leaves', 'glass', 'water', 'glowstone', 'sea_lantern', 'redstone_lamp',
      'lantern', 'iron_block', 'gold_block', 'diamond_block', 'emerald_block', 'amethyst_block',
      'copper_block', 'bookshelf', 'crafting_table', 'tnt', 'nether_bricks', 'white_concrete',
      'black_concrete', 'red_concrete', 'green_concrete', 'blue_concrete', 'yellow_concrete',
      'orange_concrete', 'purple_concrete', 'cyan_concrete', 'lime_concrete',
      // Phase 2 的 24 种
      'redstone_block', 'redstone_wire', 'repeater', 'comparator', 'piston', 'sticky_piston',
      'observer', 'hopper', 'dropper', 'dispenser', 'slime_block', 'honey_block', 'target',
      'smooth_stone', 'stone_slab', 'polished_deepslate', 'white_wool', 'red_wool', 'blue_wool',
      'yellow_wool', 'furnace', 'chest', 'oak_stairs', 'stone_brick_stairs',
    ];
    assert.equal(REQUIRED.length, 66);
    assert.equal(BLOCKS.length, 66, 'BLOCKS 长度应为 66');
    const ids = new Set(BLOCKS.map((b) => b.id));
    assert.equal(ids.size, 66, '方块 id 不应重复');
    for (const id of REQUIRED) {
      assert.ok(ids.has(id), `缺少核心方块: ${id}`);
    }
  });

  it('每种方块的元数据字段完整且格式合法', () => {
    const categoryIds = new Set(BLOCK_CATEGORIES.map((c) => c.id));
    for (const b of BLOCKS) {
      assert.ok(GEN_ID.test(b.id), `id 不合法: ${b.id}`);
      assert.ok(MC_ID.test(b.mcId), `mcId 不合法: ${b.mcId}`);
      assert.equal(b.mcId, `minecraft:${b.id}`, `${b.id} 的 mcId 应为 minecraft:${b.id}`);
      assert.ok(typeof b.name === 'string' && b.name.length > 0, `${b.id} 缺少中文名`);
      assert.ok(categoryIds.has(b.category), `${b.id} 的分类 ${b.category} 不在 BLOCK_CATEGORIES 中`);
      for (const key of ['color', 'topColor', 'bottomColor']) {
        assert.ok(HEX6.test(b[key]), `${b.id}.${key} 必须是 6 位 #rrggbb，收到 ${b[key]}`);
      }
      assert.ok(BLOCK_PATTERNS.includes(b.pattern), `${b.id} 的 pattern 非法: ${b.pattern}`);
      assert.equal(typeof b.transparent, 'boolean');
      assert.equal(typeof b.emissive, 'boolean');
    }
  });

  it('每个分类都有足够的方块（至少 2 个）', () => {
    for (const cat of BLOCK_CATEGORIES) {
      const n = BLOCKS.filter((b) => b.category === cat.id).length;
      assert.ok(n >= 2, `分类 ${cat.id} 只有 ${n} 个方块`);
    }
  });

  it('transparent 仅 glass / water / slime_block / honey_block 为 true', () => {
    const transparent = BLOCKS.filter((b) => b.transparent).map((b) => b.id).sort();
    assert.deepEqual(transparent, ['glass', 'honey_block', 'slime_block', 'water']);
    assert.equal(BLOCK_MAP.glass.transparent, true);
    assert.equal(BLOCK_MAP.water.transparent, true);
    assert.equal(BLOCK_MAP.slime_block.transparent, true);
    assert.equal(BLOCK_MAP.honey_block.transparent, true);
    assert.equal(BLOCK_MAP.stone.transparent, false);
    assert.equal(BLOCK_MAP.obsidian.transparent, false);
    // 红石元件 / 非完整方块不能设为 transparent（避免破坏渲染面剔除）
    for (const id of ['stone_slab', 'redstone_wire', 'repeater', 'comparator', 'hopper', 'stone_brick_stairs', 'oak_stairs']) {
      assert.equal(BLOCK_MAP[id].transparent, false, `${id} 不应设为 transparent`);
    }
  });

  it('emissive 仅 glowstone / sea_lantern / redstone_lamp / lantern 为 true', () => {
    const emissive = BLOCKS.filter((b) => b.emissive).map((b) => b.id).sort();
    assert.deepEqual(emissive, ['glowstone', 'lantern', 'redstone_lamp', 'sea_lantern']);
    assert.equal(BLOCK_MAP.obsidian.emissive, false);
    assert.equal(BLOCK_MAP.quartz_block.emissive, false);
  });

  it('BLOCK_MAP 按 id 映射到对应方块对象', () => {
    assert.equal(Object.keys(BLOCK_MAP).length, BLOCKS.length);
    for (const b of BLOCKS) {
      assert.equal(BLOCK_MAP[b.id], b, `BLOCK_MAP[${b.id}] 应指向同一对象`);
    }
    assert.equal(BLOCK_MAP.grass_block.name, '草方块');
    assert.equal(BLOCK_MAP.stone_bricks.mcId, 'minecraft:stone_bricks');
  });

  it('getBlockMcId 返回命名空间 ID，未知时回退 minecraft:stone', () => {
    assert.equal(getBlockMcId('glass'), 'minecraft:glass');
    assert.equal(getBlockMcId('minecraft:glass'), 'minecraft:glass');
    assert.equal(getBlockMcId('totally_unknown_block'), 'minecraft:stone');
    assert.equal(getBlockMcId(''), 'minecraft:stone');
    assert.equal(getBlockMcId(null), 'minecraft:stone');
    assert.equal(getBlockMcId(undefined), 'minecraft:stone');
    assert.equal(getBlockMcId(123), 'minecraft:stone');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1.1 blocks.js —— 材料清单统计
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · computeMaterialList', () => {
  it('常量：1 组 = 64，1 潜影盒 = 1728', () => {
    assert.equal(STACK_SIZE, 64);
    assert.equal(SHULKER_CAPACITY, 1728);
  });

  it('空数组与非法输入返回零值结构', () => {
    for (const bad of [[], null, undefined, 'oops', 42]) {
      const list = computeMaterialList(bad);
      assert.deepEqual(
        { totalBlocks: list.totalBlocks, uniqueTypes: list.uniqueTypes, totalStacks: list.totalStacks, totalShulkers: list.totalShulkers },
        { totalBlocks: 0, uniqueTypes: 0, totalStacks: 0, totalShulkers: 0 }
      );
      assert.deepEqual(list.items, []);
    }
  });

  it('统计数量、整组、余数与潜影盒（64 / 1728 换算）', () => {
    const voxels = [];
    // 200 个 stone_bricks → 3 组余 8，3008 潜影盒换算 = 0.12
    for (let i = 0; i < 200; i++) voxels.push({ x: i, y: 0, z: 0, block: 'stone_bricks' });
    // 1728 个 glass → 27 组整，1 盒
    for (let i = 0; i < 1728; i++) voxels.push({ x: i, y: 1, z: 0, block: 'glass' });
    // 70 个 oak_planks → 1 组余 6
    for (let i = 0; i < 70; i++) voxels.push({ x: i, y: 2, z: 0, block: 'oak_planks' });

    const list = computeMaterialList(voxels);
    assert.equal(list.totalBlocks, 200 + 1728 + 70);
    assert.equal(list.uniqueTypes, 3);
    assert.equal(list.totalStacks, 3 + 27 + 1);
    assert.equal(list.totalShulkers, Number(((200 + 1728 + 70) / 1728).toFixed(2)));

    // 按 count 降序
    assert.deepEqual(list.items.map((i) => i.id), ['glass', 'stone_bricks', 'oak_planks']);

    const glass = list.items.find((i) => i.id === 'glass');
    assert.equal(glass.count, 1728);
    assert.equal(glass.stacks, 27);
    assert.equal(glass.remainder, 0);
    assert.equal(glass.shulkers, 1);
    assert.equal(glass.mcId, 'minecraft:glass');
    assert.equal(glass.name, '玻璃');

    const bricks = list.items.find((i) => i.id === 'stone_bricks');
    assert.equal(bricks.count, 200);
    assert.equal(bricks.stacks, 3);
    assert.equal(bricks.remainder, 8);
    assert.equal(bricks.shulkers, Number((200 / 1728).toFixed(2))); // 0.12

    const planks = list.items.find((i) => i.id === 'oak_planks');
    assert.equal(planks.stacks, 1);
    assert.equal(planks.remainder, 6);
  });

  it('数量恰好为 64 / 1728 边界时余数正确', () => {
    const mk = (n, block) => Array.from({ length: n }, (_, i) => ({ x: i, y: 0, z: 0, block }));
    const l64 = computeMaterialList(mk(64, 'stone'));
    assert.equal(l64.items[0].stacks, 1);
    assert.equal(l64.items[0].remainder, 0);
    const l1728 = computeMaterialList(mk(1728, 'stone'));
    assert.equal(l1728.items[0].stacks, 27);
    assert.equal(l1728.items[0].remainder, 0);
    assert.equal(l1728.items[0].shulkers, 1);
    const l1729 = computeMaterialList(mk(1729, 'stone'));
    assert.equal(l1729.items[0].remainder, 1);
    assert.equal(l1729.items[0].shulkers, Number((1729 / 1728).toFixed(2)));
  });

  it('未知方块 ID 仍被统计并回退到合法命名空间 ID', () => {
    const list = computeMaterialList([{ x: 0, y: 0, z: 0, block: 'mystery_block' }]);
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, 'mystery_block');
    // Phase 2 起 computeMaterialList 使用 resolveBlockInfo：
    // 未知方块保留自身命名空间（minecraft:mystery_block），不再一律回退 stone。
    assert.equal(list.items[0].mcId, 'minecraft:mystery_block');
    assert.equal(list.items[0].name, 'mystery_block');
    assert.equal(list.items[0].color, '#7d8ba1', '未知方块使用兜底色');
  });

  it('忽略数组中的非对象 / 缺少 block 字段的元素', () => {
    const list = computeMaterialList([null, undefined, 42, 'str', {}, { block: null }, { block: 'stone' }]);
    assert.equal(list.totalBlocks, 1);
    assert.equal(list.items[0].id, 'stone');
  });

  it('按 count 降序排列（并列时稳定）', () => {
    const voxels = [];
    const push = (n, block) => { for (let i = 0; i < n; i++) voxels.push({ x: i, y: 0, z: 0, block }); };
    push(5, 'dirt');
    push(9, 'stone');
    push(3, 'glass');
    push(9, 'sand');
    const list = computeMaterialList(voxels);
    const counts = list.items.map((i) => i.count);
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
    assert.equal(list.items[0].count, 9);
    assert.equal(list.items[list.items.length - 1].count, 3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1.2 blocks.js —— Markdown 备料清单
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · formatMaterialMarkdown', () => {
  it('输出含标题、表头与每种方块的表格行', () => {
    const voxels = [
      ...Array.from({ length: 130 }, () => ({ x: 0, y: 0, z: 0, block: 'stone_bricks' })),
      ...Array.from({ length: 64 }, () => ({ x: 0, y: 1, z: 0, block: 'glass' })),
    ];
    const list = computeMaterialList(voxels);
    const md = formatMaterialMarkdown(list, '测试城堡');

    assert.equal(typeof md, 'string');
    assert.ok(md.includes('测试城堡'), '应包含自定义标题');
    assert.ok(md.includes('方块名称'));
    assert.ok(md.includes('命名空间 ID'));
    assert.ok(md.includes('总数'));
    assert.ok(md.includes('潜影盒'));
    assert.ok(md.includes('| :--- |'), '应含 Markdown 表格分隔行');

    // 每项都应有对应行
    for (const item of list.items) {
      assert.ok(md.includes(item.name), `应包含方块名 ${item.name}`);
      assert.ok(md.includes(item.mcId), `应包含命名空间 ID ${item.mcId}`);
    }
    // 表格分隔行数量：表头 1 + 数据行 list.items.length
    const tableRows = md.split('\n').filter((l) => l.startsWith('|') && !l.startsWith('| :') && !l.startsWith('| 方块名称'));
    assert.equal(tableRows.length, list.items.length);
  });

  it('默认标题回退为“我的世界建筑”，空清单也输出合法表格', () => {
    const md = formatMaterialMarkdown({ totalBlocks: 0, uniqueTypes: 0, totalStacks: 0, totalShulkers: 0, items: [] });
    assert.ok(md.includes('我的世界建筑'));
    assert.ok(md.includes('空清单'));
    assert.ok(md.includes('方块总数'));
    // 对 null 也不抛错
    const md2 = formatMaterialMarkdown(null, '');
    assert.ok(typeof md2 === 'string' && md2.includes('我的世界建筑'));
  });

  it('统计摘要数字与 materialList 一致', () => {
    const voxels = Array.from({ length: 1728 + 64 + 1 }, () => ({ x: 0, y: 0, z: 0, block: 'stone' }));
    const list = computeMaterialList(voxels);
    const md = formatMaterialMarkdown(list, 'Summary');
    assert.ok(md.includes(String(list.totalBlocks)));
    assert.ok(md.includes(String(list.totalStacks)));
    assert.ok(md.includes(String(list.totalShulkers)));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1.3 Phase 2 · blocks.js —— normalizeBlockId / resolveBlockInfo
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · normalizeBlockId（Phase 2）', () => {
  it('去掉 minecraft: 前缀，返回短 ID', () => {
    assert.equal(normalizeBlockId('minecraft:stone_bricks'), 'stone_bricks');
    assert.equal(normalizeBlockId('minecraft:glass'), 'glass');
    assert.equal(normalizeBlockId('stone_bricks'), 'stone_bricks');
  });

  it('非 minecraft 模组命名空间保留原样', () => {
    assert.equal(normalizeBlockId('create:gear'), 'create:gear');
    assert.equal(normalizeBlockId('create:cogwheel'), 'create:cogwheel');
    assert.equal(normalizeBlockId('mekanism:steel_block'), 'mekanism:steel_block');
  });

  it('空值 / 非字符串回退 stone', () => {
    assert.equal(normalizeBlockId(''), 'stone');
    assert.equal(normalizeBlockId('   '), 'stone');
    assert.equal(normalizeBlockId(null), 'stone');
    assert.equal(normalizeBlockId(undefined), 'stone');
    assert.equal(normalizeBlockId(123), 'stone');
    assert.equal(normalizeBlockId({}), 'stone');
    assert.equal(normalizeBlockId('minecraft:'), 'stone');
  });
});

describe('blocks.js · resolveBlockInfo（Phase 2）', () => {
  it('已知方块返回 BLOCK_MAP 中的条目', () => {
    assert.equal(resolveBlockInfo('stone_bricks'), BLOCK_MAP.stone_bricks);
    assert.equal(resolveBlockInfo('minecraft:piston'), BLOCK_MAP.piston);
    assert.equal(resolveBlockInfo('minecraft:redstone_lamp'), BLOCK_MAP.redstone_lamp);
    assert.equal(resolveBlockInfo('glass').name, '玻璃');
  });

  it('未知方块返回优雅兜底元数据（含 unknown 标记）', () => {
    // Phase 5 起染色玻璃已收录入 MC_ZH_NAMES，这里用一个真正未收录的未知 id
    const info = resolveBlockInfo('minecraft:totally_unknown_block');
    assert.equal(info.id, 'totally_unknown_block');
    assert.equal(info.mcId, 'minecraft:totally_unknown_block');
    assert.equal(info.name, 'totally_unknown_block');
    assert.equal(info.category, 'other');
    assert.equal(info.color, '#7d8ba1');
    assert.equal(info.topColor, '#7d8ba1');
    assert.equal(info.bottomColor, '#7d8ba1');
    assert.equal(info.pattern, 'noise');
    assert.equal(info.transparent, false);
    assert.equal(info.emissive, false);
    assert.equal(info.unknown, true);
  });

  it('模组方块保留完整命名空间作为 id 与 mcId', () => {
    const info = resolveBlockInfo('create:gear');
    assert.equal(info.id, 'create:gear');
    assert.equal(info.mcId, 'create:gear');
    assert.equal(info.unknown, true);
    assert.equal(info.category, 'other');
  });

  it('空的 / 非字符串输入回退为已知的 stone（normalizeBlockId 契约）', () => {
    for (const bad of [null, undefined, '', '   ', 42, {}]) {
      const info = resolveBlockInfo(bad);
      assert.equal(info.id, 'stone');
      assert.equal(info.mcId, 'minecraft:stone');
      assert.equal(info.name, '石头');
      assert.equal(info.unknown, undefined);
    }
  });
});

describe('blocks.js · computeMaterialList 使用 resolveBlockInfo（Phase 2）', () => {
  it('投影导入中的未知/冷门方块也能正确显示名称与 mcId（不抛错）', () => {
    const voxels = [
      { block: 'minecraft:totally_unknown_block' },
      { block: 'minecraft:totally_unknown_block' },
      { block: 'minecraft:cherry_planks' },
      { block: 'minecraft:stone_bricks' },
      { block: 'create:gear' },
    ];
    const list = computeMaterialList(voxels);
    assert.equal(list.totalBlocks, 5);
    assert.equal(list.uniqueTypes, 4);

    const glass = list.items.find((i) => i.id === 'totally_unknown_block');
    assert.equal(glass.mcId, 'minecraft:totally_unknown_block');
    assert.equal(glass.name, 'totally_unknown_block');
    assert.equal(glass.count, 2);
    assert.equal(glass.color, '#7d8ba1');

    const cherry = list.items.find((i) => i.id === 'cherry_planks');
    assert.equal(cherry.mcId, 'minecraft:cherry_planks');

    const gear = list.items.find((i) => i.id === 'create:gear');
    assert.equal(gear.mcId, 'create:gear', '模组命名空间应原样保留');
    assert.equal(gear.count, 1);
  });

  it('已知新方块（Phase 2）按已知名称统计', () => {
    const list = computeMaterialList([
      { block: 'repeater' },
      { block: 'sticky_piston' },
      { block: 'redstone_wire' },
    ]);
    assert.equal(list.items.find((i) => i.id === 'repeater').name, '红石中继器');
    assert.equal(list.items.find((i) => i.id === 'sticky_piston').name, '粘性活塞');
    assert.equal(list.items.find((i) => i.id === 'redstone_wire').name, '红石粉');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. generators.js
// ─────────────────────────────────────────────────────────────────────────────

describe('generators.js · 元数据', () => {
  it('GENERATOR_PRESETS 恰好 7 项且字段完整', () => {
    assert.equal(GENERATOR_PRESETS.length, 7);
    const ids = new Set();
    for (const p of GENERATOR_PRESETS) {
      assert.ok(typeof p.id === 'string' && p.id.length > 0, 'preset.id 缺失');
      assert.ok(!ids.has(p.id), `preset.id 重复: ${p.id}`);
      ids.add(p.id);
      for (const key of ['name', 'subtitle', 'icon', 'category']) {
        assert.ok(typeof p[key] === 'string' && p[key].length > 0, `preset ${p.id} 缺少 ${key}`);
      }
      assert.ok(p.icon.includes('<svg'), `preset ${p.id} 的 icon 应为内联 SVG`);
      assert.equal(typeof p.defaults, 'object');
      assert.ok(Array.isArray(p.params));
    }
  });

  it('generateByPreset 按 id 分发并应用默认参数', () => {
    for (const p of GENERATOR_PRESETS) {
      const bp = generateByPreset(p.id);
      assertVoxelInvariants(bp, `preset:${p.id}`);
      assert.equal(typeof bp.id, 'string');
    }
    // 未知 id 回退到球体（不抛错）
    const fallback = generateByPreset('does_not_exist');
    assertVoxelInvariants(fallback, 'fallback');
  });
});

describe('generators.js · generateSphere', () => {
  it('默认参数产出非空、无重复、y >= 0、ID 合法的空心球', () => {
    const bp = generateSphere();
    assertVoxelInvariants(bp, 'sphere:default');
    assert.equal(bp.id, 'sphere');
    assert.ok(bp.voxels.length > 100, '默认球体应足够大');
    // 默认空心：球心（x=0,z=0，y=球体中心）应为空腔
    const centerY = (bp.bounds.minY + bp.bounds.maxY) / 2;
    assert.equal(hasVoxel(bp.voxels, 0, centerY, 0), false, '空心球心不应被填充');
  });

  it('半径被限制在 2..16', () => {
    const tiny = generateSphere({ radius: 0 });
    const tiny2 = generateSphere({ radius: 1 });
    assertVoxelInvariants(tiny, 'sphere:radius0');
    assertVoxelInvariants(tiny2, 'sphere:radius1');
    assert.ok(tiny.voxels.length > 0);
    // radius=1 被钳到 2：直径 = 2r+1 = 5（含边界层）
    assert.deepEqual([tiny2.bounds.sizeX, tiny2.bounds.sizeY, tiny2.bounds.sizeZ], [5, 5, 5]);

    const huge = generateSphere({ radius: 999 });
    assertVoxelInvariants(huge, 'sphere:radius999');
    // radius=16 被钳到 16：直径 33
    assert.equal(huge.bounds.sizeX, 33);
    assert.equal(huge.bounds.sizeZ, 33);
    assert.equal(huge.bounds.sizeY, 33, 'radius=16 的空心球高度应为 33（2r+1）');
  });

  it('半径 2..16 每个取值的空心球壳都闭合、无破洞（BF 连通性验证）', () => {
    for (let r = 2; r <= 16; r++) {
      const bp = generateSphere({ radius: r, hollow: true });
      assertVoxelInvariants(bp, `sphere:r${r}`);
      // 球心 y 为 (minY + maxY) / 2（球体在 y 方向上下对称，壳层以半整数为中心，故球心本身不一定是方块）
      const centerY = (bp.bounds.minY + bp.bounds.maxY) / 2;
      // 空心球：球心应为空腔（未被填充）
      const inner = hasVoxel(bp.voxels, 0, centerY, 0);
      assert.equal(inner, false, `radius=${r}: 球心 (0,${centerY},0) 应为空腔`);
      // 破洞检测：把包围盒外扩 1 格当作有界空间，从外部起点做 6 邻域泛洪；
      // 若能流到“某个被围住的空腔格”，说明壳层有缺口。空腔用“外部不可达的空格数量”刻画。
      const occupied = new Set(bp.voxels.map((v) => `${v.x},${v.y},${v.z}`));
      const B = Math.max(bp.bounds.maxX, bp.bounds.maxY, bp.bounds.maxZ) + 1;
      const lo = -B;
      const hi = B;
      const inBox = (x, y, z) => x >= lo && x <= hi && y >= lo && y <= hi && z >= lo && z <= hi;
      const outside = new Set();
      const q = [[lo, lo, lo]];
      outside.add(`${lo},${lo},${lo}`);
      while (q.length) {
        const [cx, cy, cz] = q.pop();
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const nx = cx + dx, ny = cy + dy, nz = cz + dz;
          if (!inBox(nx, ny, nz)) continue;
          const k = `${nx},${ny},${nz}`;
          if (occupied.has(k) || outside.has(k)) continue;
          outside.add(k);
          q.push([nx, ny, nz]);
        }
      }
      // 统计被壳层包住、外部空气无法到达的空格（= 密封内腔）
      let sealed = 0;
      for (let x = bp.bounds.minX; x <= bp.bounds.maxX; x++) {
        for (let y = bp.bounds.minY; y <= bp.bounds.maxY; y++) {
          for (let z = bp.bounds.minZ; z <= bp.bounds.maxZ; z++) {
            const k = `${x},${y},${z}`;
            if (!occupied.has(k) && !outside.has(k)) sealed++;
          }
        }
      }
      assert.ok(sealed > 0, `radius=${r}: 空心球必须存在被壳层密封的内腔（无内腔说明壳有破洞）`);
      // 平衡壳的“厚度”不应大到把内腔填满：密封内腔体积应明显小于整个包围盒
      const bboxVolume = (bp.bounds.sizeX) * (bp.bounds.sizeY) * (bp.bounds.sizeZ);
      assert.ok(sealed < bboxVolume, `radius=${r}: 内腔不应占满包围盒`);
      // 壳层连通性：从任意壳体出发做 6 邻域 BFS，应覆盖全部体素（无游离碎片）
      const key = (v) => `${v.x},${v.y},${v.z}`;
      const all = new Map(bp.voxels.map((v) => [key(v), v]));
      const start = bp.voxels[0];
      const shellQueue = [start];
      const visited = new Set([key(start)]);
      while (shellQueue.length) {
        const cur = shellQueue.pop();
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const nk = `${cur.x + dx},${cur.y + dy},${cur.z + dz}`;
          if (all.has(nk) && !visited.has(nk)) {
            visited.add(nk);
            shellQueue.push(all.get(nk));
          }
        }
      }
      assert.equal(visited.size, bp.voxels.length, `radius=${r}: 球壳应为单一连通体（发现 ${bp.voxels.length - visited.size} 个游离方块）`);
    }
  });

  it('实心球会填满内部，且体素更多', () => {
    const hollow = generateSphere({ radius: 5, hollow: true });
    const solid = generateSphere({ radius: 5, hollow: false });
    assertVoxelInvariants(solid, 'sphere:solid');
    assert.ok(solid.voxels.length > hollow.voxels.length, '实心球应比空心球方块更多');
    const centerY = (solid.bounds.minY + solid.bounds.maxY) / 2;
    assert.equal(hasVoxel(solid.voxels, 0, centerY, 0), true, '实心球心应被填充');
  });

  it('自定义方块生效', () => {
    const bp = generateSphere({ radius: 3, block: 'emerald_block' });
    assertVoxelInvariants(bp, 'sphere:emerald');
    assert.ok(bp.voxels.every((v) => v.block === 'emerald_block'));
  });
});

describe('generators.js · generateDome', () => {
  it('默认参数：玻璃穹顶 + 石砖环形基座，无重复、y >= 0', () => {
    const bp = generateDome();
    assertVoxelInvariants(bp, 'dome:default');
    assert.equal(bp.id, 'dome');
    assert.ok(bp.voxels.length > 200);
    assert.ok(countBlock(bp.voxels, 'glass') > 0, '应使用玻璃');
    assert.ok(countBlock(bp.voxels, 'stone_bricks') > 0, '应使用石砖基座');
    // 基座在 y=0、y=1 层，穹顶从 y=2 起
    assert.ok(bp.voxels.some((v) => v.y === 0 && v.block === 'stone_bricks'));
    assert.ok(bp.voxels.every((v) => v.y < 2 || v.block === 'glass'), 'y>=2 应为穹顶玻璃');
  });

  it('基座为环形（中心镂空），穹顶为半球（只有上半球）', () => {
    const bp = generateDome({ radius: 5 });
    assertVoxelInvariants(bp, 'dome:r5');
    // 中心点基座层应为空（镂空成环）
    assert.equal(hasVoxel(bp.voxels, 0, 0, 0), false, '基座中心应镂空');
    assert.equal(hasVoxel(bp.voxels, 1, 0, 0), false, '基座中心应镂空');
    // 外环应有石砖
    assert.equal(hasVoxel(bp.voxels, 5, 0, 0, 'stone_bricks'), true, '外环应有石砖');
    // 半球：穹顶不含负 y（y>=0 已保证），且最高点在中心正上方
    const topY = Math.max(...bp.voxels.map((v) => v.y));
    assert.ok(topY > 2, '穹顶应有一定高度');
  });

  it('半径限制在 3..16', () => {
    const lo = generateDome({ radius: 1 });
    assertVoxelInvariants(lo, 'dome:r1');
    // radius=1 被钳到 3：基座外径 r+1=4 → 直径 2*4+1 = 9
    assert.equal(lo.bounds.sizeX, 9, 'radius=1 被钳到 3 → 基座外径 4 → 直径 9');
    assert.equal(lo.bounds.sizeZ, 9);
    const hi = generateDome({ radius: 100 });
    assertVoxelInvariants(hi, 'dome:r100');
    // 半径上限 16 → 基座外径 17 → 直径 35
    assert.equal(hi.bounds.sizeX, 35, '半径上限 16 → 基座直径 35');
    assert.equal(hi.bounds.sizeZ, 35);
  });

  it('自定义 rimBlock / block 生效', () => {
    const bp = generateDome({ radius: 4, block: 'water', rimBlock: 'quartz_block' });
    assertVoxelInvariants(bp, 'dome:custom');
    assert.ok(countBlock(bp.voxels, 'water') > 0);
    assert.ok(countBlock(bp.voxels, 'quartz_block') > 0);
    assert.equal(countBlock(bp.voxels, 'glass'), 0);
  });
});

describe('generators.js · generateCylinder', () => {
  it('默认空心圆柱：非空、无重复、y >= 0、高度正确', () => {
    const bp = generateCylinder();
    assertVoxelInvariants(bp, 'cylinder:default');
    assert.equal(bp.id, 'cylinder');
    assert.equal(bp.bounds.sizeY, 10, '默认高度应为 10');
    assert.equal(bp.bounds.sizeX, 11, '半径 5 直径 11');
    assert.equal(bp.bounds.sizeZ, 11);
    // 空心：内腔为空
    assert.equal(hasVoxel(bp.voxels, 0, 5, 0), false, '空心圆柱中心应镂空');
    // 顶底面仍然封盖
    assert.equal(hasVoxel(bp.voxels, 0, 0, 0), true, '底面应封盖');
    assert.equal(hasVoxel(bp.voxels, 0, 9, 0), true, '顶面应封盖');
  });

  it('实心圆柱中心被填充且方块更多', () => {
    const hollow = generateCylinder({ radius: 4, height: 8, hollow: true });
    const solid = generateCylinder({ radius: 4, height: 8, hollow: false });
    assertVoxelInvariants(solid, 'cylinder:solid');
    assert.equal(hasVoxel(solid.voxels, 0, 4, 0), true);
    assert.ok(solid.voxels.length > hollow.voxels.length);
  });

  it('半径 2..16 与高度 2..48 都被钳制', () => {
    const lo = generateCylinder({ radius: 0, height: 0 });
    assertVoxelInvariants(lo, 'cylinder:lo');
    assert.equal(lo.bounds.sizeY, 2, '高度下限 2');
    assert.equal(lo.bounds.sizeX, 5, '半径下限 2 → 直径 5');
    const hi = generateCylinder({ radius: 999, height: 999 });
    assertVoxelInvariants(hi, 'cylinder:hi');
    assert.equal(hi.bounds.sizeY, 48, '高度上限 48');
    assert.equal(hi.bounds.sizeX, 33, '半径上限 16 → 直径 33');
  });

  it('自定义方块生效', () => {
    const bp = generateCylinder({ radius: 3, height: 5, block: 'deepslate_bricks' });
    assertVoxelInvariants(bp, 'cylinder:custom');
    assert.ok(bp.voxels.every((v) => v.block === 'deepslate_bricks'));
  });
});

describe('generators.js · generatePyramid', () => {
  it('默认参数：阶梯金字塔 + 金块塔尖', () => {
    const bp = generatePyramid();
    assertVoxelInvariants(bp, 'pyramid:default');
    assert.equal(bp.id, 'pyramid');
    assert.equal(bp.bounds.sizeX, 13, '底边 13');
    assert.equal(bp.bounds.sizeZ, 13);
    assert.equal(bp.bounds.sizeY, 7, '层数 = (13+1)/2 = 7');
    assert.equal(countBlock(bp.voxels, 'gold_block'), 1, '塔尖应为 1 个金块');
    assert.equal(countBlock(bp.voxels, 'sandstone'), bp.voxels.length - 1);
    // 塔尖位于最高层 (0, 6, 0)
    assert.equal(hasVoxel(bp.voxels, 0, 6, 0, 'gold_block'), true);
  });

  it('每层边长逐层减 2，层数正确', () => {
    const bp = generatePyramid({ baseSize: 7 });
    assertVoxelInvariants(bp, 'pyramid:7');
    assert.equal(bp.bounds.sizeY, 4);
    // y=0 层应有 7×7=49 个方块
    const layer0 = bp.voxels.filter((v) => v.y === 0).length;
    const layer1 = bp.voxels.filter((v) => v.y === 1).length;
    const layer2 = bp.voxels.filter((v) => v.y === 2).length;
    const layer3 = bp.voxels.filter((v) => v.y === 3).length;
    assert.deepEqual([layer0, layer1, layer2, layer3], [49, 25, 9, 1]);
  });

  it('偶数底边自动规整为奇数以严格居中；极小/极大值被钳制', () => {
    const even = generatePyramid({ baseSize: 10 });
    assertVoxelInvariants(even, 'pyramid:10');
    assert.equal(even.bounds.sizeX, 9, '偶数 10 应回退为 9 以保证居中');
    assert.equal(even.bounds.minX, -even.bounds.maxX, 'X 方向应居中');
    assert.equal(even.bounds.minZ, -even.bounds.maxZ, 'Z 方向应居中');

    const lo = generatePyramid({ baseSize: 1 });
    assertVoxelInvariants(lo, 'pyramid:1');
    assert.equal(lo.bounds.sizeX, 3, '底边下限 3');
    assert.equal(lo.bounds.sizeY, 2);

    const hi = generatePyramid({ baseSize: 999 });
    assertVoxelInvariants(hi, 'pyramid:999');
    assert.equal(hi.bounds.sizeX, 33, '底边上限 33');
    assert.equal(hi.bounds.sizeY, 17);
  });

  it('自定义方块生效', () => {
    const bp = generatePyramid({ baseSize: 5, block: 'quartz_block', capBlock: 'emerald_block' });
    assertVoxelInvariants(bp, 'pyramid:custom');
    assert.equal(countBlock(bp.voxels, 'emerald_block'), 1);
    assert.equal(countBlock(bp.voxels, 'quartz_block'), bp.voxels.length - 1);
  });
});

describe('generators.js · generateWatchtower', () => {
  it('默认高度产出完整瞭望塔（石砖 + 原木 + 玻璃 + 木板 + 海晶灯）', () => {
    const bp = generateWatchtower();
    assertVoxelInvariants(bp, 'tower:default');
    assert.equal(bp.id, 'watchtower');
    assert.ok(bp.voxels.length > 200);

    assert.ok(countBlock(bp.voxels, 'stone_bricks') > 0, '应有石砖墙');
    assert.ok(countBlock(bp.voxels, 'oak_log') > 0, '应有橡木原木角柱');
    assert.ok(countBlock(bp.voxels, 'glass') > 0, '应有玻璃观察窗');
    assert.ok(countBlock(bp.voxels, 'oak_planks') > 0, '应有木板平台');
    assert.ok(countBlock(bp.voxels, 'sea_lantern') > 0, '应有海晶灯照明');
    assert.ok(bp.voxels.every((v) => BLOCK_MAP[v.block]), '所有方块必须合法');
  });

  it('高度参数决定塔高（出错的房间：顶部平台/垛口随高度上移）', () => {
    const h8 = generateWatchtower({ height: 8 });
    const h14 = generateWatchtower({ height: 14 });
    const h40 = generateWatchtower({ height: 40 });
    assertVoxelInvariants(h8, 'tower:8');
    assertVoxelInvariants(h14, 'tower:14');
    assertVoxelInvariants(h40, 'tower:40');
    assert.equal(h14.bounds.sizeY, 14, '高度 14 应为 14 层（含垛口）');
    assert.equal(h8.bounds.sizeY, 8);
    assert.equal(h40.bounds.sizeY, 40);
    assert.ok(h40.voxels.length > h14.voxels.length && h14.voxels.length > h8.voxels.length);
  });

  it('四面都有玻璃观察窗，门口在 y=1..2 镂空', () => {
    const bp = generateWatchtower({ height: 14 });
    const glass = bp.voxels.filter((v) => v.block === 'glass');
    const hasPosX = glass.some((v) => v.x === 3);
    const hasNegX = glass.some((v) => v.x === -3);
    const hasPosZ = glass.some((v) => v.z === 3);
    const hasNegZ = glass.some((v) => v.z === -3);
    assert.ok(hasPosX && hasNegX && hasPosZ && hasNegZ, '四面都应有观察窗');
    // 南面 (+Z) 门口：y=1..2 的中央格被挖空
    assert.equal(hasVoxel(bp.voxels, 0, 1, 3), false, '门口 y=1 应镂空');
    assert.equal(hasVoxel(bp.voxels, 0, 2, 3), false, '门口 y=2 应镂空');
  });

  it('高度被限制在 8..40', () => {
    const lo = generateWatchtower({ height: 0 });
    assertVoxelInvariants(lo, 'tower:0');
    assert.equal(lo.bounds.sizeY, 8, '高度下限 8');
    const hi = generateWatchtower({ height: 999 });
    assertVoxelInvariants(hi, 'tower:999');
    assert.equal(hi.bounds.sizeY, 40, '高度上限 40');
  });
});

describe('generators.js · generateNetherShrine', () => {
  it('产出完整神殿：黑曜石传送门 + 深板岩 + 石砖 + 紫水晶 + 灯笼', () => {
    const bp = generateNetherShrine();
    assertVoxelInvariants(bp, 'shrine');
    assert.equal(bp.id, 'nether_shrine');
    assert.ok(bp.voxels.length > 100);

    assert.ok(countBlock(bp.voxels, 'obsidian') > 0, '应有黑曜石传送门框');
    assert.ok(countBlock(bp.voxels, 'deepslate_bricks') > 0, '应有深板岩基座');
    assert.ok(countBlock(bp.voxels, 'stone_bricks') > 0, '应有石砖');
    assert.ok(countBlock(bp.voxels, 'amethyst_block') > 0, '应有紫水晶');
    assert.ok(countBlock(bp.voxels, 'lantern') > 0, '应有灯笼');
  });

  it('4×5 黑曜石传送门框架完整，门内为紫水晶', () => {
    const bp = generateNetherShrine();
    // 框架：x∈[-2,1], y∈[3,7], z=0 的边框 14 个黑曜石
    const frameSet = new Set();
    for (let x = -2; x <= 1; x++) {
      for (let y = 3; y <= 7; y++) {
        const isEdge = x === -2 || x === 1 || y === 3 || y === 7;
        if (isEdge) frameSet.add(`${x},${y},0`);
      }
    }
    assert.equal(frameSet.size, 14, '4×5 框的边应为 14 格');
    for (const k of frameSet) {
      const [x, y, z] = k.split(',').map(Number);
      assert.equal(hasVoxel(bp.voxels, x, y, z, 'obsidian'), true, `框架格 (${k}) 应为黑曜石`);
    }
    // 门内 2×3 = 6 格紫水晶
    let inner = 0;
    for (let x = -1; x <= 0; x++) {
      for (let y = 4; y <= 6; y++) {
        if (hasVoxel(bp.voxels, x, y, 0, 'amethyst_block')) inner++;
      }
    }
    assert.equal(inner, 6, '门内应恰好 6 格紫水晶');
  });

  it('四角有紫水晶柱与灯笼', () => {
    const bp = generateNetherShrine();
    for (const [x, z] of [[3, 3], [-3, 3], [3, -3], [-3, -3]]) {
      assert.equal(hasVoxel(bp.voxels, x, 2, z, 'amethyst_block'), true, `角柱 (${x},2,${z}) 应为紫水晶`);
      assert.equal(hasVoxel(bp.voxels, x, 3, z, 'amethyst_block'), true);
      assert.equal(hasVoxel(bp.voxels, x, 4, z, 'amethyst_block'), true);
      assert.equal(hasVoxel(bp.voxels, x, 5, z, 'lantern'), true, `角柱顶 (${x},5,${z}) 应为灯笼`);
    }
  });
});

describe('generators.js · generateCreeperStatue', () => {
  it('产出完整苦力怕：绿/黄绿斑驳皮肤 + 黑色五官', () => {
    const bp = generateCreeperStatue();
    assertVoxelInvariants(bp, 'creeper');
    assert.equal(bp.id, 'creeper_statue');
    assert.ok(bp.voxels.length > 500);

    const green = countBlock(bp.voxels, 'green_concrete');
    const lime = countBlock(bp.voxels, 'lime_concrete');
    const black = countBlock(bp.voxels, 'black_concrete');
    assert.ok(green > 0, '应有绿色混凝土');
    assert.ok(lime > 0, '应有黄绿色混凝土');
    assert.ok(black > 0, '应有黑色混凝土五官');
    // 斑驳配色：两种绿都应占相当比例
    assert.ok(green > black && lime > black, '绿色皮肤应多于黑色五官');
    // 总方块数应等于三类之和（没有杂色）
    assert.equal(green + lime + black, bp.voxels.length);
  });

  it('具有四足、躯干、头部三段式结构', () => {
    const bp = generateCreeperStatue();
    const byY = new Map();
    for (const v of bp.voxels) byY.set(v.y, (byY.get(v.y) || 0) + 1);

    // 四足：y ∈ [0, 5]，每条足 3×4=12 → 4 条 48
    const legY = Math.max(...[...byY.keys()].filter((y) => y <= 5));
    assert.equal(legY, 5, '腿部应到 y=5');
    assert.equal(byY.get(0), 4 * 3 * 4, 'y=0 层应为四条 3×4 的足');

    // 躯干：y ∈ [6, 17]，每层 6×4=24
    assert.equal(byY.get(6), 24, '躯干第一层应为 6 深 × 4');
    assert.equal(byY.get(17), 24, '躯干顶层应为 6 深 × 4');

    // 头部：y ∈ [18, 25]，每层 8×8=64（正面五官覆盖了黑块，仍是 64）
    assert.equal(byY.get(18), 64, '头部底层应为 8×8');
    const maxY = Math.max(...byY.keys());
    assert.equal(maxY, 25, '头顶应为 y=25');
  });

  it('正面有两只黑色方眼与哭丧嘴', () => {
    const bp = generateCreeperStatue();
    const faceZ = 3;
    // 左眼 x=-4..-2, y=22..23
    for (let x = -4; x <= -2; x++) {
      assert.equal(hasVoxel(bp.voxels, x, 22, faceZ, 'black_concrete'), true, `左眼 (${x},22,${faceZ}) 应为黑色`);
      assert.equal(hasVoxel(bp.voxels, x, 23, faceZ, 'black_concrete'), true, `左眼 (${x},23,${faceZ}) 应为黑色`);
    }
    // 右眼 x=1..3, y=22..23
    for (let x = 1; x <= 3; x++) {
      assert.equal(hasVoxel(bp.voxels, x, 22, faceZ, 'black_concrete'), true, `右眼 (${x},22,${faceZ}) 应为黑色`);
      assert.equal(hasVoxel(bp.voxels, x, 23, faceZ, 'black_concrete'), true, `右眼 (${x},23,${faceZ}) 应为黑色`);
    }
    // 嘴部中央竖条 y=19..21，x=-1..0
    for (let y = 19; y <= 21; y++) {
      assert.equal(hasVoxel(bp.voxels, -1, y, faceZ, 'black_concrete'), true, `嘴部竖条 (-1,${y}) 应为黑色`);
      assert.equal(hasVoxel(bp.voxels, 0, y, faceZ, 'black_concrete'), true, `嘴部竖条 (0,${y}) 应为黑色`);
    }
    // 两侧嘴角 y=19
    for (const x of [-3, -2, 1, 2]) {
      assert.equal(hasVoxel(bp.voxels, x, 19, faceZ, 'black_concrete'), true, `嘴角 (${x},19) 应为黑色`);
    }
  });

  it('X/Z 大致居中（最小/最大坐标接近对称）', () => {
    const bp = generateCreeperStatue();
    assert.ok(Math.abs(bp.bounds.minX + bp.bounds.maxX) <= 1, 'X 方向应基本居中');
    assert.ok(Math.abs(bp.bounds.minZ + bp.bounds.maxZ) <= 1, 'Z 方向应基本居中');
  });
});

describe('generators.js · 全部生成器通用不变量', () => {
  const cases = [
    ['sphere', () => generateSphere()],
    ['dome', () => generateDome()],
    ['cylinder', () => generateCylinder()],
    ['pyramid', () => generatePyramid()],
    ['watchtower', () => generateWatchtower()],
    ['nether_shrine', () => generateNetherShrine()],
    ['creeper_statue', () => generateCreeperStatue()],
  ];

  it('7 个生成器全部返回非空蓝图，无重复坐标，y >= 0，方块 ID 全部存在于 BLOCK_MAP', () => {
    for (const [label, fn] of cases) {
      const bp = fn();
      assertVoxelInvariants(bp, label);
    }
  });

  it('每种生成器的体素总数与包围盒一致（无越界坐标）', () => {
    for (const [label, fn] of cases) {
      const bp = fn();
      const b = bp.bounds;
      for (const v of bp.voxels) {
        assert.ok(v.x >= b.minX && v.x <= b.maxX, `${label}: x 越界`);
        assert.ok(v.z >= b.minZ && v.z <= b.maxZ, `${label}: z 越界`);
        assert.ok(v.y >= b.minY && v.y <= b.maxY, `${label}: y 越界`);
      }
      assert.equal(b.sizeX > 0 && b.sizeY > 0 && b.sizeZ > 0, true);
    }
  });

  it('所有生成器在 X/Z 方向大致居中（中心偏移不超过 1 格）', () => {
    for (const [label, fn] of cases) {
      const bp = fn();
      const b = bp.bounds;
      assert.ok(Math.abs((b.minX + b.maxX) / 2) <= 1, `${label}: X 未居中 (${b.minX}..${b.maxX})`);
      assert.ok(Math.abs((b.minZ + b.maxZ) / 2) <= 1, `${label}: Z 未居中 (${b.minZ}..${b.maxZ})`);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. mc-tools.js —— 下界坐标换算
// ─────────────────────────────────────────────────────────────────────────────

describe('mc-tools.js · convertNetherCoords', () => {
  it('主世界 → 下界：floor(x/8), y, floor(z/8)', () => {
    const r = convertNetherCoords({ x: 800, y: 64, z: 160, from: 'overworld' });
    assert.equal(r.from, 'overworld');
    assert.equal(r.targetDimension, 'nether');
    assert.deepEqual(r.input, { x: 800, y: 64, z: 160 });
    assert.deepEqual(r.output, { x: 100, y: 64, z: 20 });
  });

  it('下界 → 主世界：x*8, y, z*8', () => {
    const r = convertNetherCoords({ x: 10, y: 70, z: -5, from: 'nether' });
    assert.equal(r.from, 'nether');
    assert.equal(r.targetDimension, 'overworld');
    assert.deepEqual(r.input, { x: 10, y: 70, z: -5 });
    assert.deepEqual(r.output, { x: 80, y: 70, z: -40 });
  });

  it('负坐标 -100：主世界 → 下界为 -13（Math.floor(-12.5)）', () => {
    const r = convertNetherCoords({ x: -100, y: 64, z: -100, from: 'overworld' });
    assert.equal(r.output.x, -13, 'floor(-100/8) = -13');
    assert.equal(r.output.z, -13);
    assert.equal(r.output.y, 64);
    // 区块：floor(-100/16) = -7
    assert.deepEqual(r.chunk, { x: -7, z: -7 });
    // 区域：floor(-7/32) = -1
    assert.equal(r.regionFile, 'r.-1.-1.mca');
    assert.equal(typeof r.portalLinkTip, 'string');
    assert.ok(r.portalLinkTip.length > 0, '应有传送门配对建议');
  });

  it('负坐标 -100：下界 → 主世界为 -800', () => {
    const r = convertNetherCoords({ x: -100, y: 64, z: -100, from: 'nether' });
    assert.deepEqual(r.output, { x: -800, y: 64, z: -800 });
    assert.equal(r.chunk.x, -7);
    assert.equal(r.chunk.z, -7);
    assert.equal(r.regionFile, 'r.-1.-1.mca');
  });

  it('默认参数：主世界原点 (0, 64, 0)', () => {
    const r = convertNetherCoords();
    assert.deepEqual(r.input, { x: 0, y: 64, z: 0 });
    assert.deepEqual(r.output, { x: 0, y: 64, z: 0 });
    assert.deepEqual(r.chunk, { x: 0, z: 0 });
    assert.equal(r.regionFile, 'r.0.0.mca');
    assert.equal(r.from, 'overworld');
    assert.equal(r.targetDimension, 'nether');
  });

  it('区块与区域文件名：跨区块/跨区域边界', () => {
    // x=0..15 → chunk 0；x=16 → chunk 1
    assert.deepEqual(convertNetherCoords({ x: 15, z: 0 }).chunk, { x: 0, z: 0 });
    assert.deepEqual(convertNetherCoords({ x: 16, z: 0 }).chunk, { x: 1, z: 0 });
    // 区块 31 → 区域 0；区块 32 → 区域 1
    assert.equal(convertNetherCoords({ x: 31 * 16 }).regionFile, 'r.0.0.mca');
    assert.equal(convertNetherCoords({ x: 32 * 16 }).regionFile, 'r.1.0.mca');
    // 正负混合
    const r = convertNetherCoords({ x: 500, y: 64, z: -500 });
    assert.deepEqual(r.chunk, { x: Math.floor(500 / 16), z: Math.floor(-500 / 16) });
    assert.equal(r.regionFile, `r.${Math.floor(r.chunk.x / 32)}.${Math.floor(r.chunk.z / 32)}.mca`);
  });

  it('非法输入不抛错（NaN 回退到默认值）', () => {
    const r = convertNetherCoords({ x: 'abc', y: undefined, z: NaN, from: 'weird' });
    assert.equal(r.from, 'overworld', '未知 from 按 overworld 处理');
    assert.deepEqual(r.input, { x: 0, y: 64, z: 0 });
    assert.deepEqual(r.output, { x: 0, y: 64, z: 0 });
    assert.equal(r.regionFile, 'r.0.0.mca');
  });

  it('正向换算结果按 8 倍放大可还原（整数可回环）', () => {
    const overworld = { x: 96, y: 80, z: -64 };
    const nether = convertNetherCoords({ ...overworld, from: 'overworld' }).output;
    const back = convertNetherCoords({ ...nether, from: 'nether' }).output;
    assert.deepEqual(back, overworld, '能被 8 整除的坐标应完美往返');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3.1 mc-tools.js —— 堆叠拆分
// ─────────────────────────────────────────────────────────────────────────────

describe('mc-tools.js · getStackBreakdown', () => {
  it('1 潜影盒 = 1728 = 27 组 = 1 盒', () => {
    const r = getStackBreakdown(1728);
    assert.deepEqual(
      { shulkers: r.shulkers, stacks: r.stacks, items: r.items, total: r.total },
      { shulkers: 1, stacks: 0, items: 0, total: 1728 }
    );
    assert.equal(r.text, '1 盒');
  });

  it('复合拆分：1728 + 3*64 + 12 = 1932 → 1 盒 3 组 12 个', () => {
    const r = getStackBreakdown(1932);
    assert.equal(r.shulkers, 1);
    assert.equal(r.stacks, 3);
    assert.equal(r.items, 12);
    assert.equal(r.text, '1 盒 3 组 12 个');
  });

  it('2 组 8 个', () => {
    const r = getStackBreakdown(2 * 64 + 8);
    assert.equal(r.shulkers, 0);
    assert.equal(r.stacks, 2);
    assert.equal(r.items, 8);
    assert.equal(r.text, '2 组 8 个');
  });

  it('边界：0、63、64、65、1727、3456', () => {
    assert.equal(getStackBreakdown(0).text, '0 个');
    assert.equal(getStackBreakdown(63).text, '63 个');
    assert.equal(getStackBreakdown(64).text, '1 组');
    assert.equal(getStackBreakdown(65).text, '1 组 1 个');
    const r1727 = getStackBreakdown(1727);
    assert.deepEqual([r1727.shulkers, r1727.stacks, r1727.items], [0, 26, 63]);
    const r3456 = getStackBreakdown(3456);
    assert.deepEqual([r3456.shulkers, r3456.stacks, r3456.items], [2, 0, 0]);
    assert.equal(r3456.text, '2 盒');
  });

  it('负数与非法值按 0 处理', () => {
    assert.equal(getStackBreakdown(-5).text, '0 个');
    assert.equal(getStackBreakdown('oops').text, '0 个');
    assert.equal(getStackBreakdown(NaN).text, '0 个');
  });

  it('拆分总量守恒', () => {
    for (const n of [1, 17, 64, 200, 1727, 1728, 5000, 123456]) {
      const r = getStackBreakdown(n);
      assert.equal(r.shulkers * 1728 + r.stacks * 64 + r.items, n, `n=${n} 不守恒`);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3.2 mc-tools.js —— 铁砧最优附魔顺序
// ─────────────────────────────────────────────────────────────────────────────

describe('mc-tools.js · optimizeAnvilOrder', () => {
  const GOD_SWORD = [
    { name: '锋利 V', cost: 5 },
    { name: '经验修补', cost: 2 },
    { name: '耐久 III', cost: 3 },
    { name: '抢夺 III', cost: 3 },
    { name: '击退 II', cost: 2 },
    { name: '火焰附加 II', cost: 2 },
    { name: '消失诅咒', cost: 1 },
  ];

  it('7 附魔神剑：总等级低于线性合并，且单步不超过 39（成功规避“过于昂贵”）', () => {
    const r = optimizeAnvilOrder('钻石剑', GOD_SWORD);
    assert.equal(r.baseItem, '钻石剑');
    assert.ok(r.totalLevels < r.linearTotalLevels, `最优 ${r.totalLevels} 应小于线性 ${r.linearTotalLevels}`);
    assert.equal(r.savedLevels, r.linearTotalLevels - r.totalLevels);
    assert.ok(r.maxStepCost <= ANVIL_TOO_EXPENSIVE, `最大单步 ${r.maxStepCost} 应 <= 39`);
    assert.equal(r.tooExpensive, false);
    assert.equal(r.steps.length, GOD_SWORD.length, '7 本书应恰好 7 次合并');
    // 步骤编号从 1 递增
    r.steps.forEach((s, i) => assert.equal(s.step, i + 1, 'step 应递增'));
  });

  it('结果的工作次数满足 workCount = max(left, right) + 1', () => {
    const r = optimizeAnvilOrder('钻石剑', GOD_SWORD);
    // 重放整棵树来校验 workCount 逻辑
    const nodes = new Map();
    nodes.set('钻石剑', { workCount: 0, penalty: 0 });
    for (const e of GOD_SWORD) nodes.set(e.name, { workCount: 0, penalty: 0 });
    for (const step of r.steps) {
      const left = nodes.get(step.left);
      const right = nodes.get(step.right);
      assert.ok(left, `步骤 ${step.step} 的左项 ${step.left} 不存在`);
      assert.ok(right, `步骤 ${step.step} 的右项 ${step.right} 不存在`);
      const expectWork = Math.max(left.workCount, right.workCount) + 1;
      assert.equal(step.resultingWorkCount, expectWork, `步骤 ${step.step} 的 resultingWorkCount 不符`);
      nodes.set(step.left + ' + ' + step.right, { workCount: expectWork, penalty: (1 << expectWork) - 1 });
    }
  });

  it('6 附魔书本同样能规避“过于昂贵”', () => {
    const six = GOD_SWORD.slice(0, 6);
    const r = optimizeAnvilOrder('钻石镐', six);
    assert.equal(r.steps.length, 6);
    assert.ok(r.totalLevels < r.linearTotalLevels);
    assert.ok(r.maxStepCost <= ANVIL_TOO_EXPENSIVE);
    assert.equal(r.tooExpensive, false);
  });

  it('线性合并确实会超过 39（证明对比场景真实存在）', () => {
    const r = optimizeAnvilOrder('钻石剑', GOD_SWORD);
    // 顺序把 7 本书逐本敲上去：penalty 逐次累积，最后一步远超 39
    let work = 0;
    let total = 0;
    let last = 0;
    for (const e of GOD_SWORD) {
      const cost = ((1 << work) - 1) + e.cost;
      total += cost;
      last = cost;
      work += 1;
    }
    assert.equal(r.linearTotalLevels, total, 'linearTotalLevels 应与顺序逐本合并一致');
    assert.ok(last > ANVIL_TOO_EXPENSIVE, `顺序合并最后一步 ${last} 应超过 39`);
  });

  it('两本书：单次合并即为最优', () => {
    const r = optimizeAnvilOrder('铁剑', [
      { name: '锋利 V', cost: 5 },
      { name: '耐久 III', cost: 3 },
    ]);
    assert.equal(r.steps.length, 2);
    assert.ok(r.totalLevels < r.linearTotalLevels);
    assert.ok(r.maxStepCost <= 39);
  });

  it('空数组与单本书的边界处理', () => {
    const empty = optimizeAnvilOrder('木棍', []);
    assert.equal(empty.totalLevels, 0);
    assert.equal(empty.maxStepCost, 0);
    assert.equal(empty.tooExpensive, false);
    assert.equal(empty.linearTotalLevels, 0);
    assert.equal(empty.savedLevels, 0);
    assert.deepEqual(empty.steps, []);

    const one = optimizeAnvilOrder('木棍', [{ name: '经验修补', cost: 2 }]);
    assert.equal(one.totalLevels, 2);
    assert.equal(one.maxStepCost, 2);
    assert.equal(one.tooExpensive, false);
    assert.equal(one.savedLevels, 0);
    assert.deepEqual(one.steps, []);
  });

  it('极端大量附魔时 tooExpensive 标记可能为 true（阈值边界 39/40）', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ name: `附魔${i}`, cost: 8 }));
    const r = optimizeAnvilOrder('钻石剑', many);
    assert.ok(Number.isInteger(r.totalLevels));
    assert.equal(r.tooExpensive, r.maxStepCost > 39, 'tooExpensive 应严格等于 maxStepCost > 39');
    assert.ok(r.maxStepCost > 39, '20 个高代价附魔应触发过于昂贵');
  });

  it('缺少 baseItemName 或非法附魔项时不抛错', () => {
    const r = optimizeAnvilOrder(null, [null, { name: '锋利', cost: 'x' }, 42, { cost: 3 }]);
    assert.equal(typeof r.baseItem, 'string');
    assert.ok(r.steps.length >= 2);
    // 非法附魔项被忽略 → 2 个有效项
    assert.equal(r.steps.length, 2);
    assert.ok(r.totalLevels > 0);
  });

  it('不同附魔块（6 本）都满足 totalLevels < linearTotalLevels', () => {
    const blocks = [
      [{ name: 'A', cost: 7 }, { name: 'B', cost: 7 }, { name: 'C', cost: 1 }, { name: 'D', cost: 1 }, { name: 'E', cost: 4 }, { name: 'F', cost: 4 }],
      [5, 2, 3, 3, 2, 2].map((c, i) => ({ name: 'E' + i, cost: c })),
      [1, 1, 1, 1, 1, 9].map((c, i) => ({ name: 'Z' + i, cost: c })),
    ];
    for (const list of blocks) {
      const r = optimizeAnvilOrder('武器', list);
      assert.ok(r.totalLevels < r.linearTotalLevels, `${list.map((e) => e.cost).join(',')}: ${r.totalLevels} vs ${r.linearTotalLevels}`);
      assert.equal(r.steps.length, list.length);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. block-recommender.js（Phase 2）
// ─────────────────────────────────────────────────────────────────────────────

const ALL_SAFE_OR_CAUTION = new Set(['safe', 'caution']);

/** 断言一个推荐项结构完整 */
function assertRecommendationItem(item, label) {
  assert.equal(typeof item, 'object', `${label}: 推荐项应为对象`);
  assert.equal(typeof item.id, 'string', `${label}: id 应为字符串`);
  assert.equal(typeof item.mcId, 'string', `${label}: mcId 应为字符串`);
  assert.equal(typeof item.name, 'string', `${label}: name 应为字符串`);
  assert.ok(HEX6.test(item.color), `${label}: color 应为 #rrggbb，收到 ${item.color}`);
  assert.ok(ALL_SAFE_OR_CAUTION.has(item.safety), `${label}: safety 非法 ${item.safety}`);
  assert.equal(typeof item.reason, 'string', `${label}: reason 应为字符串`);
  assert.ok(item.reason.length > 0, `${label}: reason 不应为空`);
  assert.equal(typeof item.preserveProperties, 'boolean', `${label}: preserveProperties 应为布尔值`);
}

describe('block-recommender.js · PROPERTY_GROUPS', () => {
  it('包含契约要求的 9 大性质分组 + Phase 2/3 + Phase 5 的多材质家族分组', () => {
    assert.equal(typeof PROPERTY_GROUPS, 'object');
    const ids = Object.keys(PROPERTY_GROUPS).sort();
    assert.deepEqual(ids, [
      'bed', 'button', 'coral_fan', 'door', 'fence', 'fence_gate', 'full_conductive', 'glass_pane',
      'ice', 'immovable', 'leaves', 'light_source', 'other', 'pressure_plate', 'redstone_component',
      'shulker_box', 'sign', 'slab', 'slime_honey', 'stairs', 'transparent_non_conductive', 'trapdoor',
      'wall', 'wood_log', 'wood_planks',
    ]);
  });

  it('每个分组都带完整元数据（id / label / badge / note / 三个布尔位）', () => {
    for (const [key, g] of Object.entries(PROPERTY_GROUPS)) {
      assert.equal(g.id, key, `分组 ${key} 的 id 应与键一致`);
      assert.ok(typeof g.label === 'string' && g.label.length > 0);
      assert.ok(typeof g.badge === 'string' && g.badge.length > 0);
      assert.ok(typeof g.note === 'string' && g.note.length > 0);
      assert.equal(typeof g.conductive, 'boolean');
      assert.equal(typeof g.movable, 'boolean');
      assert.equal(typeof g.transparent, 'boolean');
    }
  });
});

describe('block-recommender.js · classifyBlockProperties', () => {
  it('完整实体可充能方块', () => {
    for (const id of ['stone_bricks', 'stone', 'cobblestone', 'smooth_stone', 'white_concrete', 'white_wool', 'iron_block', 'gold_block', 'diamond_block', 'emerald_block']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'full_conductive', `${id} 应为 full_conductive`);
      assert.equal(c.conductive, true, `${id} 应可充能`);
      assert.equal(c.movable, true, `${id} 应可推动`);
      assert.equal(c.transparent, false, `${id} 不应透明`);
      assert.equal(c.badge, '⚡ 可充能实体');
      assert.equal(c.groupLabel, PROPERTY_GROUPS.full_conductive.label);
      assert.ok(typeof c.redstoneNote === 'string' && c.redstoneNote.length > 0);
    }
    // 木板单独成组 wood_planks，但仍是“完整实体可充能”性质（导电、不透明、可推动）
    for (const id of ['oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'wood_planks', `${id} 应归 wood_planks`);
      assert.equal(c.conductive, true, `${id} 应可充能`);
      assert.equal(c.transparent, false, `${id} 不应透明`);
    }
  });

  it('玻璃归透明非充能、树叶归 leaves；石台阶归 slab 但同样非充能透明', () => {
    for (const id of ['glass']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'transparent_non_conductive', `${id} 应为 transparent_non_conductive`);
      assert.equal(c.conductive, false, `${id} 不应可充能`);
      assert.equal(c.badge, '💎 透明防截断');
    }
    // Phase 5：树叶独立成 leaves 组（同样透明非充能）
    {
      const c = classifyBlockProperties('oak_leaves');
      assert.equal(c.propertyGroup, 'leaves', 'oak_leaves 应归 leaves');
      assert.equal(c.conductive, false);
      assert.equal(c.transparent, true);
    }
    // 石台阶：ARCHITECTURE 的 slab 分组，但同样是“非充能、不截断红石”的透明非完整块
    const slab = classifyBlockProperties('stone_slab');
    assert.equal(slab.propertyGroup, 'slab');
    assert.equal(slab.conductive, false);
    assert.equal(slab.transparent, true);
    assert.equal(classifyBlockProperties('glass').transparent, true);
    assert.equal(classifyBlockProperties('oak_leaves').transparent, true);
    // 萤石 / 海晶灯：同时满足“透明非充能”与“光源”，归 light_source 组但物理性质一致
    for (const id of ['glowstone', 'sea_lantern']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.conductive, false, `${id} 不应可充能`);
      assert.equal(c.transparent, true, `${id} 应透明（玻璃罩式照明）`);
      assert.equal(c.propertyGroup, 'light_source', `${id} 应归 light_source`);
    }
  });

  it('黑曜石 / 熔炉 / 箱子 / 漏斗 / 投掷器 / 发射器 归为不可推动', () => {
    for (const id of ['obsidian', 'furnace', 'chest', 'hopper']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'immovable', `${id} 应为 immovable`);
      assert.equal(c.movable, false, `${id} 应不可推动`);
      assert.equal(c.badge, '🔒 不可推动');
    }
  });

  it('粘液块 / 蜂蜜块 归为粘性联动', () => {
    for (const id of ['slime_block', 'honey_block']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'slime_honey', `${id} 应为 slime_honey`);
      assert.equal(c.transparent, true, `${id} 应透明`);
      assert.equal(c.conductive, false, `${id} 不应可充能`);
      assert.equal(c.badge, '🟢 粘性方块');
    }
  });

  it('红石元件（活塞/粘性活塞/侦测器/中继器/比较器/红石块/标靶）归为 redstone_component', () => {
    for (const id of ['piston', 'sticky_piston', 'observer', 'repeater', 'comparator', 'redstone_block', 'redstone_wire', 'target']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'redstone_component', `${id} 应为 redstone_component`);
      assert.equal(c.conductive, false, `${id} 不应可充能`);
      assert.equal(c.badge, '⚙ 红石元件');
    }
  });

  it('光源：萤石 / 海晶灯 / 灯笼 / 红石灯 归为 light_source', () => {
    for (const id of ['glowstone', 'sea_lantern', 'lantern', 'redstone_lamp']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'light_source', `${id} 应为 light_source`);
      assert.equal(c.badge, '💡 发光光源');
    }
  });

  it('楼梯归为 stairs，半砖归为 slab', () => {
    for (const id of ['oak_stairs', 'stone_brick_stairs']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'stairs', `${id} 应为 stairs`);
      assert.equal(c.badge, '📐 定向楼梯');
    }
    const slab = classifyBlockProperties('stone_slab');
    assert.equal(slab.propertyGroup, 'slab');
    assert.equal(slab.badge, '▤ 半砖台阶');
  });

  it('木板家族归为 wood_planks', () => {
    for (const id of ['oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'wood_planks', `${id} 应为 wood_planks`);
    }
  });

  it('名称启发式：冷门命名空间 / 模组 / 未收录方块也能判断', () => {
    // 透明类
    assert.equal(classifyBlockProperties('minecraft:blue_stained_glass').propertyGroup, 'transparent_non_conductive');
    assert.equal(classifyBlockProperties('minecraft:white_stained_glass').propertyGroup, 'transparent_non_conductive');
    assert.equal(classifyBlockProperties('mekanism:steel_leaves').propertyGroup, 'leaves'); // Phase 5：树叶独立成组
    // 完整可充能（材质后缀）
    assert.equal(classifyBlockProperties('minecraft:cherry_planks').propertyGroup, 'wood_planks'); // Phase 5：木板独立成组
    assert.equal(classifyBlockProperties('minecraft:black_concrete').propertyGroup, 'full_conductive'); // 已知
    assert.equal(classifyBlockProperties('minecraft:terracotta').propertyGroup, 'full_conductive'); // Phase 5：陶瓦家族
    assert.equal(classifyBlockProperties('minecraft:red_terracotta').propertyGroup, 'full_conductive'); // 含 _terracotta 后缀
    assert.equal(classifyBlockProperties('minecraft:cherry_wool').propertyGroup, 'full_conductive');
    assert.equal(classifyBlockProperties('minecraft:cherry_bricks').propertyGroup, 'full_conductive');
    assert.equal(classifyBlockProperties('minecraft:cherry_stone').propertyGroup, 'full_conductive');
    // 楼梯 / 半砖
    assert.equal(classifyBlockProperties('minecraft:cherry_stairs').propertyGroup, 'stairs');
    assert.equal(classifyBlockProperties('minecraft:cherry_slab').propertyGroup, 'slab');
    // 光源 / 红石元件
    assert.equal(classifyBlockProperties('minecraft:soul_lantern').propertyGroup, 'light_source');
    assert.equal(classifyBlockProperties('minecraft:sea_pickle_lamp').propertyGroup, 'light_source');
    assert.equal(classifyBlockProperties('minecraft:birch_door').propertyGroup, 'door'); // Phase 5：门独立成组
    assert.equal(classifyBlockProperties('minecraft:cherry_button').propertyGroup, 'button'); // Phase 5：按钮独立成组
    // 模组完全未知 -> other
    assert.equal(classifyBlockProperties('create:gear').propertyGroup, 'other');
    assert.equal(classifyBlockProperties('create:cogwheel').propertyGroup, 'other');
    const other = classifyBlockProperties('create:gear');
    assert.equal(other.badge, '📦 其他');
    assert.equal(other.id, 'create:gear');
  });

  it('返回字段完整且 id/mcId 规范化正确', () => {
    const c = classifyBlockProperties('minecraft:stone_bricks');
    assert.equal(c.id, 'stone_bricks');
    assert.equal(c.mcId, 'minecraft:stone_bricks');
    assert.equal(c.name, '石砖');
    for (const key of ['propertyGroup', 'groupLabel', 'badge', 'redstoneNote']) {
      assert.equal(typeof c[key], 'string', `${key} 应为字符串`);
      assert.ok(c[key].length > 0, `${key} 不应为空`);
    }
    for (const key of ['conductive', 'movable', 'transparent']) {
      assert.equal(typeof c[key], 'boolean', `${key} 应为布尔值`);
    }
  });
});

describe('block-recommender.js · recommendReplacements（redstone 模式）', () => {
  it('完整可充能方块：推荐里绝不把玻璃/半砖/黑曜石标为 safe', () => {
    for (const self of ['stone_bricks', 'stone', 'cobblestone', 'white_concrete', 'oak_planks', 'smooth_stone']) {
      const list = recommendReplacements(self, { mode: 'redstone', limit: 50 });
      assert.ok(list.length > 0, `${self} 应有推荐`);
      for (const item of list) {
        assertRecommendationItem(item, `${self} -> ${item.id}`);
        if (['glass', 'stone_slab', 'obsidian', 'glowstone', 'sea_lantern', 'oak_leaves', 'slime_block', 'honey_block'].includes(item.id)) {
          assert.notEqual(item.safety, 'safe', `${self} 不应把 ${item.id} 标为 safe`);
        }
        assert.notEqual(item.id, self, '推荐不应包含自身');
      }
      // 至少有一个 safe 的完整实体可充能推荐
      const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
      assert.ok(safeIds.length > 0, `${self} 应有 safe 推荐`);
      for (const id of safeIds) {
        const c = classifyBlockProperties(id);
        assert.ok(c.propertyGroup === 'full_conductive' || c.propertyGroup === 'wood_planks',
          `${self} 的 safe 推荐 ${id} 应为完整实体可充能（实际 ${c.propertyGroup}）`);
        assert.equal(c.conductive, true, `${self} 的 safe 推荐 ${id} 应可充能`);
        assert.equal(c.transparent, false, `${self} 的 safe 推荐 ${id} 不应透明`);
      }
      // 首推应为廉价高辨识度建筑块之一
      // Phase 5：wool/concrete/planks 等家族成员优先推同材质家族其他颜色/木种
      const familyFirst = {
        white_concrete: /_concrete$/,
        oak_planks: /_planks$/,
      }[self];
      if (familyFirst) {
        assert.ok(familyFirst.test(list[0].id), `${self} 首推 ${list[0].id} 应为同材质家族`);
      } else {
        assert.ok(['smooth_stone', 'white_concrete', 'cobblestone', 'stone_bricks', 'stone', 'oak_planks',
          'spruce_planks', 'birch_planks', 'dark_oak_planks'].includes(list[0].id),
          `${self} 首推 ${list[0].id} 应为廉价建筑块`);
      }
    }
  });

  it('透明非充能方块：玻璃族（glass ↔ 16 色染色玻璃 safe，遮光玻璃 caution）', () => {
    const list = recommendReplacements('glass', { mode: 'redstone', limit: 50 });
    assert.ok(list.length > 0);
    const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
    // Phase 5：glass 与 16 色染色玻璃互推 safe
    assert.ok(safeIds.length >= 16, `glass 应推荐 16 色染色玻璃，实际 ${safeIds.length}`);
    assert.ok(safeIds.includes('white_stained_glass'));
    assert.ok(safeIds.includes('red_stained_glass'));
    assert.ok(safeIds.includes('black_stained_glass'));
    for (const id of safeIds) {
      const c = classifyBlockProperties(id);
      assert.equal(c.conductive, false, `glass 的 safe 推荐 ${id} 应不可充能`);
      assert.equal(c.transparent, true, `glass 的 safe 推荐 ${id} 应透明`);
    }
    // 遮光玻璃：跨族 caution（阻挡光线传播）
    const tinted = list.find((i) => i.id === 'tinted_glass');
    assert.ok(tinted, 'glass 应推荐 tinted_glass');
    assert.equal(tinted.safety, 'caution');
    assert.ok(/光|遮光/.test(tinted.reason));
    for (const item of list) assert.ok(item.reason.length > 0);
  });

  it('不可推动方块：推荐其它不可推动的止推限位块', () => {
    const list = recommendReplacements('obsidian', { mode: 'redstone', limit: 50 });
    const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
    for (const expect of ['furnace', 'chest', 'hopper']) {
      assert.ok(safeIds.includes(expect), `黑曜石应推荐 ${expect} 为 safe`);
    }
    for (const id of safeIds) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'immovable', `${id} 应为不可推动`);
      assert.equal(classifyBlockProperties(id).movable, false);
    }
    assert.ok(list.every((i) => i.id !== 'obsidian'));
    // reason 应提及“止推 / 限位”
    const furnaceItem = list.find((i) => i.id === 'furnace');
    assert.ok(/止推|限位|推动/.test(furnaceItem.reason));
  });

  it('粘液块 ↔ 蜂蜜块：唯一 safe 互推，标注互不粘连', () => {
    const fromSlime = recommendReplacements('slime_block', { mode: 'redstone' });
    const honey = fromSlime.find((i) => i.id === 'honey_block');
    assert.ok(honey, '粘液块应推荐蜂蜜块');
    assert.equal(honey.safety, 'safe');
    assert.ok(/粘|互不粘连|飞行器/.test(honey.reason));
    assert.equal(fromSlime.filter((i) => i.safety === 'safe').length, 1, '粘液块只应有一个 safe 推荐（蜂蜜块）');

    const fromHoney = recommendReplacements('honey_block', { mode: 'redstone' });
    const slime = fromHoney.find((i) => i.id === 'slime_block');
    assert.ok(slime);
    assert.equal(slime.safety, 'safe');
  });

  it('红石元件：针对性替代全部为 caution 且说明差异', () => {
    const piston = recommendReplacements('piston', { mode: 'redstone' });
    const sticky = piston.find((i) => i.id === 'sticky_piston');
    assert.ok(sticky, '活塞应推荐粘性活塞');
    assert.equal(sticky.safety, 'caution');
    assert.ok(/拉回|粘回|粘性/.test(sticky.reason));

    const stickyReverse = recommendReplacements('sticky_piston', { mode: 'redstone' }).find((i) => i.id === 'piston');
    assert.ok(stickyReverse);
    assert.equal(stickyReverse.safety, 'caution');

    const dropper = recommendReplacements('dropper', { mode: 'redstone' }).find((i) => i.id === 'dispenser');
    assert.ok(dropper, '投掷器应推荐发射器');
    assert.equal(dropper.safety, 'caution');
    assert.ok(/发射|射箭|投掷/.test(dropper.reason));

    const dispenser = recommendReplacements('dispenser', { mode: 'redstone' }).find((i) => i.id === 'dropper');
    assert.ok(dispenser);
    assert.equal(dispenser.safety, 'caution');

    const redBlock = recommendReplacements('redstone_block', { mode: 'redstone' }).find((i) => i.id === 'target');
    assert.ok(redBlock, '红石块应推荐标靶');
    assert.equal(redBlock.safety, 'caution');
    assert.ok(/信号|常亮|击中/.test(redBlock.reason));

    // 红石元件绝不能有 safe 推荐（行为会变）
    for (const comp of ['piston', 'sticky_piston', 'dropper', 'dispenser', 'redstone_block', 'target', 'repeater', 'comparator', 'observer', 'redstone_wire']) {
      const list = recommendReplacements(comp, { mode: 'redstone' });
      assert.ok(list.length > 0, `${comp} 应有推荐`);
      assert.ok(list.every((i) => i.safety === 'caution'), `${comp} 的推荐应全部为 caution`);
    }
  });

  it('红石灯需要信号，与常亮光源互换须标 caution', () => {
    const lampRecs = recommendReplacements('redstone_lamp', { mode: 'redstone' });
    assert.ok(lampRecs.length > 0);
    for (const item of lampRecs) {
      assert.equal(item.safety, 'caution', `红石灯 -> ${item.id} 应标 caution（常亮与红石控制差异）`);
    }
    assert.ok(/信号|常亮|控制/.test(lampRecs[0].reason));

    const glowRecs = recommendReplacements('glowstone', { mode: 'redstone' });
    const sea = glowRecs.find((i) => i.id === 'sea_lantern');
    assert.ok(sea);
    assert.equal(sea.safety, 'safe', '萤石 → 海晶灯 同为常亮光源应为 safe');
    const lampFromGlow = glowRecs.find((i) => i.id === 'redstone_lamp');
    assert.ok(lampFromGlow);
    assert.equal(lampFromGlow.safety, 'caution', '萤石 → 红石灯 应标 caution');
  });

  it('楼梯：推荐同为楼梯且 preserveProperties=true', () => {
    // Phase 5：木楼梯先推其他 11 种木楼梯，再推石楼梯（同材质就近），故需更大 limit 才能看到石砖楼梯
    const list = recommendReplacements('oak_stairs', { mode: 'redstone', limit: 60 });
    const brick = list.find((i) => i.id === 'stone_brick_stairs');
    assert.ok(brick, '橡木楼梯应推荐石砖楼梯');
    assert.equal(brick.safety, 'safe');
    assert.equal(brick.preserveProperties, true, '楼梯互换必须保留 properties');
    // Phase 3：楼梯族扩充到真实楼梯（圆石/石英/深板岩…），但全部都是楼梯且保留 properties
    assert.ok(list.length >= 1, '楼梯应至少推荐一个替代楼梯');
    for (const item of list) {
      const c = classifyBlockProperties(item.id);
      assert.equal(c.propertyGroup, 'stairs', `${item.id} 应为楼梯`);
      assert.equal(item.preserveProperties, true, `${item.id} 应保留 properties`);
    }
    assert.ok(list.some((i) => i.id === 'stone_brick_stairs'));
    assert.ok(list.some((i) => i.id === 'cobblestone_stairs'), '真实生电楼梯 cobblestone_stairs 也应被推荐');

    const reverse = recommendReplacements('stone_brick_stairs', { mode: 'redstone', limit: 60 });
    assert.ok(reverse.some((i) => i.id === 'oak_stairs'));
    assert.equal(reverse[0].preserveProperties, true);
  });

  it('推荐长度受 limit 限制，且绝不包含自身', () => {
    const list3 = recommendReplacements('stone_bricks', { mode: 'redstone', limit: 3 });
    assert.equal(list3.length, 3);
    const list1 = recommendReplacements('stone_bricks', { mode: 'redstone', limit: 1 });
    assert.equal(list1.length, 1);
    for (const item of recommendReplacements('stone_bricks', { mode: 'redstone', limit: 100 })) {
      assert.notEqual(item.id, 'stone_bricks');
    }
    // limit 0 -> 空
    assert.deepEqual(recommendReplacements('stone_bricks', { limit: 0 }), []);
  });

  it('返回项结构完整、安全项排在 caution 之前', () => {
    for (const self of ['stone_bricks', 'glass', 'obsidian', 'piston', 'glowstone', 'oak_stairs', 'redstone_block']) {
      const list = recommendReplacements(self, { mode: 'redstone', limit: 100 });
      for (const item of list) assertRecommendationItem(item, `${self} -> ${item.id}`);
      // 排序：safe 全部在 caution 之前
      let seenCaution = false;
      for (const item of list) {
        if (item.safety === 'caution') seenCaution = true;
        else assert.equal(seenCaution, false, `${self} 的 safe 项不应排在 caution 之后`);
      }
      // 无重复
      assert.equal(new Set(list.map((i) => i.id)).size, list.length, `${self} 推荐不应重复`);
    }
  });
});

describe('block-recommender.js · recommendReplacements（aesthetic 模式）', () => {
  it('同分类优先推荐（如彩色混凝土→同分类彩色建材）', () => {
    const list = recommendReplacements('white_concrete', { mode: 'aesthetic', limit: 10 });
    assert.ok(list.length > 0);
    assert.ok(list[0].safety === 'safe');
    assert.notEqual(list[0].id, 'white_concrete');
    for (const item of list) {
      assertRecommendationItem(item, `white_concrete -> ${item.id}`);
      assert.notEqual(item.id, 'white_concrete');
    }
    // 首推应属于同分类（color）
    assert.equal(classifyBlockProperties(list[0].id).propertyGroup === 'other', false);
    assert.ok(list.some((i) => i.id.includes('concrete') || i.id.includes('wool')));
  });

  it('全部分类都能给出非空 aesthetic 推荐（含 limit 截断）', () => {
    const BLOCK_LIST = ['stone_bricks', 'dirt', 'glass', 'oak_planks', 'red_concrete', 'redstone_block', 'piston', 'furnace'];
    for (const self of BLOCK_LIST) {
      const list = recommendReplacements(self, { mode: 'aesthetic', limit: 5 });
      assert.ok(Array.isArray(list));
      assert.ok(list.length <= 5);
      for (const item of list) assertRecommendationItem(item, `${self} aesthetic -> ${item.id}`);
    }
  });

  it('不同模式返回不同强调的推荐（aesthetic 偏向同材质家族）', () => {
    const redstone = recommendReplacements('stone_bricks', { mode: 'redstone', limit: 50 });
    const aesthetic = recommendReplacements('stone_bricks', { mode: 'aesthetic', limit: 50 });
    // aesthetic 里应能出现同分类下的砖石家族（如 deepslate_bricks）
    const aestheticIds = aesthetic.map((i) => i.id);
    assert.ok(aestheticIds.includes('deepslate_bricks'), 'aesthetic 应推荐同分类的石砖家族');
    assert.ok(aestheticIds.every((id) => id !== 'stone_bricks'));
    // redstone 的 safe 项必须全是可充能实体
    for (const item of redstone.filter((i) => i.safety === 'safe')) {
      const c = classifyBlockProperties(item.id);
      assert.ok(c.propertyGroup === 'full_conductive' || c.propertyGroup === 'wood_planks',
        `redstone safe ${item.id} 应为可充能实体`);
      assert.equal(c.conductive, true);
      assert.equal(c.transparent, false);
    }
  });

  it('未知方块也安全返回数组（不抛错）', () => {
    for (const bad of ['minecraft:blue_stained_glass', 'create:gear', null, undefined, '']) {
      const list = recommendReplacements(bad, { mode: 'aesthetic', limit: 5 });
      assert.ok(Array.isArray(list));
    }
  });
});

describe('block-recommender.js · applyBlockReplacement', () => {
  const makeVoxels = () => [
    { x: 0, y: 0, z: 0, block: 'oak_stairs', properties: { facing: 'east', half: 'top', shape: 'straight' } },
    { x: 1, y: 0, z: 0, block: 'stone_bricks' },
    { x: 2, y: 0, z: 0, block: 'minecraft:oak_stairs', properties: { facing: 'west', half: 'bottom' } },
    { x: 3, y: 0, z: 0, block: 'glass' },
    { x: 4, y: 0, z: 0, block: 'oak_stairs' }, // 无 properties
  ];

  it('批量替换计数正确，匹配同时支持短 ID 与 minecraft: 前缀', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_brick_stairs' });
    assert.equal(r.replacedCount, 3, '3 个 oak_stairs（含 minecraft: 前缀那个）应被替换');
    assert.equal(r.voxels.length, voxels.length);
    assert.equal(r.voxels.filter((v) => v.block === 'stone_brick_stairs').length, 3);
    assert.equal(r.voxels.find((v) => v.x === 1).block, 'stone_bricks', '其它方块不应被替换');
    assert.equal(r.voxels.find((v) => v.x === 3).block, 'glass');
  });

  it('fromBlock 使用 minecraft: 前缀也能匹配短 ID 体素', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, { fromBlock: 'minecraft:oak_stairs', toBlock: 'minecraft:oak_planks' });
    assert.equal(r.replacedCount, 3);
    assert.ok(r.voxels.filter((v) => v.block === 'oak_planks').length === 3);
  });

  it('不修改原数组与原体素对象（纯函数）', () => {
    const voxels = makeVoxels();
    const snapshot = JSON.stringify(voxels);
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_brick_stairs' });
    assert.notEqual(r.voxels, voxels, '应返回新数组');
    assert.equal(JSON.stringify(voxels), snapshot, '原数组内容不应被改动');
    assert.equal(voxels[0].block, 'oak_stairs', '原体素对象不应被改动');
    // 未命中的体素是同一引用，命中的是新对象
    assert.equal(r.voxels[1], voxels[1], '未命中的体素可保持原引用');
    assert.notEqual(r.voxels[0], voxels[0], '命中的体素应为新对象');
  });

  it('楼梯 ↔ 楼梯 保留 properties', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_brick_stairs' });
    const first = r.voxels.find((v) => v.x === 0);
    assert.deepEqual(first.properties, { facing: 'east', half: 'top', shape: 'straight' });
    const third = r.voxels.find((v) => v.x === 2);
    assert.deepEqual(third.properties, { facing: 'west', half: 'bottom' });
    // 无 properties 的楼梯仍是 undefined
    const fifth = r.voxels.find((v) => v.x === 4);
    assert.equal(fifth.properties, undefined);
    // 保留的 properties 应为浅拷贝（不是同一对象引用）
    assert.notEqual(first.properties, voxels[0].properties);
  });

  it('楼梯 → 石砖：清除 properties（防止非法状态）', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_bricks' });
    assert.equal(r.replacedCount, 3);
    for (const v of r.voxels) {
      if (v.block === 'stone_bricks') {
        assert.equal(v.properties, undefined, '不兼容家族替换必须清除 properties');
        assert.equal('properties' in v, false, '不应保留空的 properties 键');
      }
    }
  });

  it('preserveCompatibleProperties: false 时楼梯互换也清除 properties', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, {
      fromBlock: 'oak_stairs',
      toBlock: 'stone_brick_stairs',
      preserveCompatibleProperties: false,
    });
    assert.equal(r.replacedCount, 3);
    for (const v of r.voxels) {
      if (v.block === 'stone_brick_stairs') {
        assert.equal(v.properties, undefined);
      }
    }
  });

  it('活塞 ↔ 粘性活塞、投掷器 ↔ 发射器 保留 properties', () => {
    const voxels = [
      { x: 0, y: 0, z: 0, block: 'piston', properties: { facing: 'north' } },
      { x: 1, y: 0, z: 0, block: 'dropper', properties: { facing: 'east' } },
      { x: 2, y: 0, z: 0, block: 'dispenser', properties: { facing: 'south' } },
      { x: 3, y: 0, z: 0, block: 'stone' },
    ];
    const piston = applyBlockReplacement(voxels, { fromBlock: 'piston', toBlock: 'sticky_piston' });
    assert.deepEqual(piston.voxels[0].properties, { facing: 'north' });
    assert.equal(piston.voxels[0].block, 'sticky_piston');

    const dropper = applyBlockReplacement(voxels, { fromBlock: 'dropper', toBlock: 'dispenser' });
    assert.deepEqual(dropper.voxels[1].properties, { facing: 'east' });
    assert.equal(dropper.voxels[1].block, 'dispenser');

    const dispenser = applyBlockReplacement(voxels, { fromBlock: 'dispenser', toBlock: 'dropper' });
    assert.deepEqual(dispenser.voxels[2].properties, { facing: 'south' });
    assert.equal(dispenser.voxels[2].block, 'dropper');
  });

  it('没有任何匹配时 replacedCount 为 0 且体素保持不变', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, { fromBlock: 'piston', toBlock: 'sticky_piston' });
    assert.equal(r.replacedCount, 0);
    assert.deepEqual(r.voxels.map((v) => v.block), voxels.map((v) => v.block));
  });

  it('缺省 fromBlock / toBlock 时安全返回（不抛错、不替换）', () => {
    const voxels = makeVoxels();
    const r = applyBlockReplacement(voxels, {});
    assert.equal(r.replacedCount, 0);
    assert.equal(r.voxels.length, voxels.length);
    const r2 = applyBlockReplacement(voxels);
    assert.equal(r2.replacedCount, 0);
    assert.deepEqual(applyBlockReplacement(null, { fromBlock: 'stone', toBlock: 'glass' }), { voxels: [], replacedCount: 0 });
    const r3 = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: null });
    assert.equal(r3.replacedCount, 0);
  });

  it('非对象元素与无 properties 的体素不会导致崩溃', () => {
    const voxels = [null, undefined, 42, 'str', { block: 'oak_stairs' }, { x: 1, y: 0, z: 0, block: 'minecraft:oak_stairs' }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_brick_stairs' });
    assert.equal(r.replacedCount, 2);
    assert.equal(r.voxels.length, 6);
    assert.equal(r.voxels[0], null);
    assert.equal(r.voxels[2], 42);
    assert.equal(r.voxels[4].block, 'stone_brick_stairs');
    assert.equal(r.voxels[5].block, 'stone_brick_stairs');
  });

  it('返回体素的 x/y/z 与其它字段保持原样', () => {
    const voxels = [{ x: 7, y: 3, z: -2, block: 'oak_stairs', properties: { facing: 'north' }, extra: 'keep' }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'stone_brick_stairs' });
    assert.equal(r.voxels[0].x, 7);
    assert.equal(r.voxels[0].y, 3);
    assert.equal(r.voxels[0].z, -2);
    assert.equal(r.voxels[0].extra, 'keep');
    assert.equal(r.voxels[0].block, 'stone_brick_stairs');
    assert.deepEqual(r.voxels[0].properties, { facing: 'north' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Phase 3 · 真实生电方块译名库 + 推荐引擎强化
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · MC_ZH_NAMES（Phase 3 真实译名库）', () => {
  it('导出 180+ 条官方简体中文方块译名，键为短 ID、值为非空中文', () => {
    assert.equal(typeof MC_ZH_NAMES, 'object');
    const keys = Object.keys(MC_ZH_NAMES);
    assert.ok(keys.length >= 180, `MC_ZH_NAMES 应至少 180 条，收到 ${keys.length}`);
    for (const k of keys) {
      assert.ok(GEN_ID.test(k), `键应为合法短 ID: ${k}`);
      assert.equal(typeof MC_ZH_NAMES[k], 'string');
      assert.ok(MC_ZH_NAMES[k].length > 0, `${k} 的中文名不应为空`);
      // 中文名不应与英文 id 相同（说明确实译了）
      assert.notEqual(MC_ZH_NAMES[k], k, `${k} 应有中文译名`);
    }
  });

  it('覆盖任务列出的真实生电方块译名样本', () => {
    const samples = {
      smooth_stone_slab: '平滑石头台阶',
      stone_brick_slab: '石砖台阶',
      cobblestone_slab: '圆石台阶',
      oak_slab: '橡木台阶',
      deepslate_brick_slab: '深板岩砖台阶',
      stone_brick_wall: '石砖墙',
      cobblestone_wall: '圆石墙',
      deepslate_brick_wall: '深板岩砖墙',
      oak_fence: '橡木栅栏',
      oak_fence_gate: '橡木栅栏门',
      cobblestone_stairs: '圆石楼梯',
      quartz_stairs: '石英楼梯',
      deepslate_brick_stairs: '深板岩砖楼梯',
      rail: '铁轨',
      powered_rail: '动力铁轨',
      detector_rail: '探测铁轨',
      activator_rail: '激活铁轨',
      piston_head: '活塞头',
      lever: '拉杆',
      redstone_torch: '红石火把',
      repeater: undefined, // 不在译名库（在 BLOCK_MAP 调色板中）
      daylight_detector: '阳光探测器',
      sculk_sensor: '幽匿感测体',
      calibrated_sculk_sensor: '校频幽匿感测体',
      note_block: '音符盒',
      crafter: '合成器',
      copper_bulb: '铜灯',
      lightning_rod: '避雷针',
      bell: '钟',
      lectern: '讲台',
      oak_trapdoor: '橡木活板门',
      iron_trapdoor: '铁活板门',
      oak_door: '橡木门',
      iron_door: '铁门',
      oak_wall_sign: '墙上的橡木告示牌',
      white_carpet: '白色地毯',
      moss_carpet: '覆地苔藓',
      barrel: '木桶',
      blast_furnace: '高炉',
      smoker: '烟熏炉',
      composter: '堆肥桶',
      brewing_stand: '酿造台',
      enchanting_table: '附魔台',
      anvil: '铁砧',
      grindstone: '砂轮',
      stonecutter: '切石机',
      netherrack: '下界岩',
      soul_sand: '灵魂沙',
      magma_block: '岩浆块',
      blue_ice: '蓝冰',
      packed_ice: '浮冰',
      scaffolding: '脚手架',
      iron_bars: '铁栏杆',
      glass_pane: '玻璃板',
      tinted_glass: '遮光玻璃',
      dead_tube_coral_wall_fan: '失活的管珊瑚扇',
      cactus: '仙人掌',
      bamboo: '竹子',
      sugar_cane: '甘蔗',
      gravel: '沙砾',
      clay: '粘土',
      hay_block: '干草块',
      bedrock: '基岩',
      end_rod: '末地烛',
      cobweb: '蜘蛛网',
      ladder: '梯子',
      moss_block: '苔藓块',
      deepslate: '深板岩',
      cobbled_deepslate: '深板岩圆石',
      andesite: '安山岩',
      blackstone: '黑石',
      basalt: '玄武岩',
      tuff: '凝灰岩',
      shroomlight: '菌光体',
    };
    for (const [id, expected] of Object.entries(samples)) {
      if (expected === undefined) {
        // 不在译名库：由 BLOCK_MAP 提供中文名
        assert.ok(BLOCK_MAP[id], `${id} 应在 BLOCK_MAP 中`);
        continue;
      }
      assert.equal(MC_ZH_NAMES[id], expected, `MC_ZH_NAMES.${id} 应为 ${expected}`);
    }
  });

  it('与 66 色板重合的条目（stone_slab / deepslate_bricks）名称与 BLOCK_MAP 一致', () => {
    for (const id of Object.keys(MC_ZH_NAMES).filter((k) => BLOCK_MAP[k])) {
      assert.equal(MC_ZH_NAMES[id], BLOCK_MAP[id].name, `${id} 译名应与 BLOCK_MAP 一致`);
    }
  });
});

describe('blocks.js · resolveBlockInfo 使用 MC_ZH_NAMES（Phase 3）', () => {
  it('不在 66 色板但被译名库收录的方块返回真实中文名 + textureHint', () => {
    for (const id of ['smooth_stone_slab', 'powered_rail', 'stone_brick_wall', 'oak_trapdoor', 'barrel', 'blue_ice']) {
      const info = resolveBlockInfo(`minecraft:${id}`);
      assert.equal(info.id, id);
      assert.equal(info.mcId, `minecraft:${id}`);
      assert.equal(info.name, MC_ZH_NAMES[id], `${id} 应显示真实中文名`);
      assert.equal(info.textureHint, `block/${id}`, `${id} 应带官方贴图提示`);
      assert.equal(info.unknown, true);
    }
    assert.equal(resolveBlockInfo('minecraft:smooth_stone_slab').name, '平滑石头台阶');
    assert.equal(resolveBlockInfo('smooth_stone_slab').textureHint, 'block/smooth_stone_slab');
  });

  it('不在译名库也不在色板的冷门/模组方块仍回退（无 textureHint）', () => {
    // Phase 5 起项目已把染色玻璃收录入 MC_ZH_NAMES，这里用真正未收录的未知 id
    const info = resolveBlockInfo('minecraft:totally_unknown_block');
    assert.equal(info.name, 'totally_unknown_block');
    assert.equal(info.textureHint, undefined);
    const mod = resolveBlockInfo('create:gear');
    assert.equal(mod.name, 'create:gear');
    assert.equal(mod.textureHint, undefined);
  });

  it('已收录 66 色板方块仍返回 BLOCK_MAP 原生对象（不被译名库覆盖）', () => {
    assert.equal(resolveBlockInfo('stone_bricks'), BLOCK_MAP.stone_bricks);
    assert.equal(resolveBlockInfo('stone_slab'), BLOCK_MAP.stone_slab);
    assert.equal(resolveBlockInfo('stone_slab').textureHint, undefined);
  });
});

describe('block-recommender.js · Phase 3 真实生电方块分类', () => {
  it('*_slab 归 slab，*_wall 归 wall，*_trapdoor 归 trapdoor，*_rail 归 redstone_component，冰归 ice', () => {
    for (const id of ['smooth_stone_slab', 'stone_brick_slab', 'cobblestone_slab', 'oak_slab', 'deepslate_brick_slab']) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'slab', `${id} → slab`);
      assert.equal(classifyBlockProperties(id).conductive, false, `${id} 非充能`);
    }
    for (const id of ['stone_brick_wall', 'cobblestone_wall', 'deepslate_brick_wall']) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'wall', `${id} → wall`);
    }
    for (const id of ['oak_trapdoor', 'spruce_trapdoor', 'iron_trapdoor']) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'trapdoor', `${id} → trapdoor`);
    }
    for (const id of ['rail', 'powered_rail', 'detector_rail', 'activator_rail']) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'redstone_component', `${id} → redstone_component`);
    }
    for (const id of ['ice', 'packed_ice', 'blue_ice']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'ice', `${id} → ice`);
      // Phase 7：Minecraft Java 版中 ice / packed_ice / blue_ice 均可被活塞推动（不是止推块）
      assert.equal(c.movable, true, `${id} 应可被活塞推动（Java 版冰类可推动）`);
    }
  });

  it('地毯（white_carpet / moss_carpet）归 transparent_non_conductive（不阻挡红石）', () => {
    for (const id of ['white_carpet', 'red_carpet', 'moss_carpet']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'transparent_non_conductive', `${id} 应透明非充能`);
      assert.equal(c.conductive, false);
      assert.equal(c.transparent, true);
    }
  });

  it('熔炉家族 / 木桶 / 箱子 / 黑曜石 归 immovable（不可推动止推块）', () => {
    for (const id of ['furnace', 'blast_furnace', 'smoker', 'barrel', 'chest', 'obsidian']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'immovable', `${id} → immovable`);
      assert.equal(c.movable, false, `${id} 不可推动`);
    }
  });

  it('真实生电方块返回中文名（来自 MC_ZH_NAMES）', () => {
    assert.equal(classifyBlockProperties('smooth_stone_slab').name, '平滑石头台阶');
    assert.equal(classifyBlockProperties('powered_rail').name, '动力铁轨');
    assert.equal(classifyBlockProperties('stone_brick_wall').name, '石砖墙');
    assert.equal(classifyBlockProperties('barrel').name, '木桶');
    assert.equal(classifyBlockProperties('blue_ice').name, '蓝冰');
    // 新组也有 badge / redstoneNote
    assert.ok(classifyBlockProperties('stone_brick_wall').badge.includes('墙'));
    assert.ok(classifyBlockProperties('oak_trapdoor').badge.includes('活板门'));
    assert.ok(classifyBlockProperties('blue_ice').badge.includes('冰'));
    assert.ok(classifyBlockProperties('blue_ice').redstoneNote.includes('滑'));
  });
});

describe('block-recommender.js · Phase 3 真实生电方块推荐', () => {
  it('半砖：推荐其他真实半砖且 preserveProperties=true', () => {
    // Phase 5：石材半砖先推其他石半砖，再接 12 种木半砖（同材质就近）
    const list = recommendReplacements('smooth_stone_slab', { mode: 'redstone', limit: 80 });
    assert.ok(list.length > 0);
    const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
    for (const expect of ['stone_brick_slab', 'cobblestone_slab', 'oak_slab', 'deepslate_brick_slab']) {
      assert.ok(safeIds.includes(expect), `smooth_stone_slab 应推荐 ${expect} 为 safe`);
    }
    // 石材半砖排在前（木半砖在后）
    const first20 = list.slice(0, 20).map((i) => i.id);
    assert.ok(first20.every((id) => !/_oak_|^oak_slab$|_cherry_slab$/.test(id) || id === 'petrified_oak_slab'),
      '石材半砖前 20 名应先为石材半砖');
    for (const item of list.filter((i) => i.safety === 'safe')) {
      assert.equal(classifyBlockProperties(item.id).propertyGroup, 'slab', `${item.id} 应为 half-slab`);
      assert.equal(item.preserveProperties, true, `${item.id} 应保留 type=top/bottom/double`);
    }
    // 完整方块/玻璃不在同半砖家族中，不应被推荐
    for (const item of list) {
      assert.notEqual(item.id, 'stone_bricks');
      assert.notEqual(item.id, 'glass');
    }
  });

  it('墙类：推荐同为墙类且 preserveProperties=true', () => {
    const list = recommendReplacements('stone_brick_wall', { mode: 'redstone', limit: 20 });
    const safe = list.filter((i) => i.safety === 'safe');
    assert.ok(safe.some((i) => i.id === 'cobblestone_wall'));
    assert.ok(safe.some((i) => i.id === 'deepslate_brick_wall'));
    for (const item of safe) {
      assert.equal(classifyBlockProperties(item.id).propertyGroup, 'wall', `${item.id} 应为 wall`);
      assert.equal(item.preserveProperties, true, `${item.id} 应保留连接状态`);
    }
  });

  it('活板门：木质活板门 safe，铁活板门 caution（提示需红石信号）', () => {
    const wood = recommendReplacements('oak_trapdoor', { mode: 'redstone', limit: 20 });
    const spruce = wood.find((i) => i.id === 'spruce_trapdoor');
    assert.ok(spruce);
    assert.equal(spruce.safety, 'safe');
    assert.equal(spruce.preserveProperties, true);
    const iron = wood.find((i) => i.id === 'iron_trapdoor');
    assert.ok(iron, '橡木活板门应推荐铁活板门');
    assert.equal(iron.safety, 'caution');
    assert.ok(/红石|信号|徒手/.test(iron.reason), '铁活板门 reason 应提示需红石信号');
    // 铁活板门自身：木质替代为 caution（可徒手 vs 需信号）
    const ironSelf = recommendReplacements('iron_trapdoor', { mode: 'redstone', limit: 20 });
    assert.ok(ironSelf.length > 0);
    assert.ok(ironSelf.every((i) => i.safety === 'caution'), '铁活板门 → 木质 应为 caution');
  });

  it('铁轨：全部 caution 且保留 shape 属性', () => {
    for (const [self, expect] of [
      ['rail', ['powered_rail', 'detector_rail', 'activator_rail']],
      ['powered_rail', ['rail', 'detector_rail', 'activator_rail']],
      ['detector_rail', ['rail', 'powered_rail', 'activator_rail']],
      ['activator_rail', ['rail', 'powered_rail', 'detector_rail']],
    ]) {
      const list = recommendReplacements(self, { mode: 'redstone', limit: 10 });
      const ids = list.map((i) => i.id);
      for (const e of expect) assert.ok(ids.includes(e), `${self} 应推荐 ${e}`);
      for (const item of list) {
        assert.equal(item.safety, 'caution', `${self}→${item.id} 应为 caution`);
        assert.equal(item.preserveProperties, true, `${self}→${item.id} 应保留 shape`);
      }
      assert.ok(list.every((i) => i.reason.length > 0));
    }
  });

  it('地毯：推荐其他地毯（16 色 + 苔藓地毯，safe，不阻挡红石）', () => {
    const list = recommendReplacements('white_carpet', { mode: 'redstone', limit: 30 });
    const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
    assert.ok(safeIds.includes('red_carpet'));
    assert.ok(safeIds.includes('moss_carpet'));
    assert.ok(safeIds.includes('pale_moss_carpet'));
    // Phase 5：同属地毯家族的全部颜色互推 safe（不再是半砖）
    assert.equal(safeIds.length, 17, 'white_carpet 应推荐其余 15 色 + moss + pale_moss = 17 个地毯');
    for (const id of safeIds) {
      assert.equal(classifyBlockProperties(id).propertyGroup, 'transparent_non_conductive', `${id} 应为透明非充能`);
    }
    for (const item of list) assert.ok(item.reason.length > 0);
  });

  it('冰类：蓝冰最滑、浮冰不融化、普通冰会融化——reason 准确指出', () => {
    const fromIce = recommendReplacements('ice', { mode: 'redstone', limit: 10 });
    const packed = fromIce.find((i) => i.id === 'packed_ice');
    const blue = fromIce.find((i) => i.id === 'blue_ice');
    assert.ok(packed, '普通冰应推荐浮冰');
    assert.ok(blue, '普通冰应推荐蓝冰');
    assert.ok(/融化/.test(packed.reason), '浮冰 reason 应提到不融化');
    assert.ok(/最滑|滑/.test(blue.reason), '蓝冰 reason 应提到最滑');

    const fromBlue = recommendReplacements('blue_ice', { mode: 'redstone', limit: 10 });
    const p2 = fromBlue.find((i) => i.id === 'packed_ice');
    assert.ok(p2);
    assert.equal(p2.safety, 'caution', '蓝冰→浮冰 滑度下降应为 caution');
    assert.ok(/滑/.test(p2.reason));
  });

  it('熔炉家族 / 木桶 → 推荐纯止推块 obsidian / furnace（附无漏斗副作用说明）', () => {
    for (const self of ['furnace', 'blast_furnace', 'smoker', 'barrel', 'chest']) {
      const list = recommendReplacements(self, { mode: 'redstone', limit: 20 });
      const safeIds = list.filter((i) => i.safety === 'safe').map((i) => i.id);
      assert.ok(safeIds.includes('obsidian'), `${self} 应推荐黑曜石（纯止推）`);
      // 自身不能推荐自己：furnace 自身时改由 obsidian/blast_furnace 等承担“纯止推”
      if (self !== 'furnace') assert.ok(safeIds.includes('furnace'), `${self} 应推荐熔炉`);
      for (const item of list.filter((i) => i.safety === 'safe')) {
        assert.equal(classifyBlockProperties(item.id).movable, false, `${item.id} 应为不可推动`);
      }
    }
    const obs = recommendReplacements('furnace', { mode: 'redstone' }).find((i) => i.id === 'obsidian');
    assert.ok(/无.*漏斗|不.*漏斗|纯止推/.test(obs.reason), '黑曜石 reason 应说明无漏斗吸取副作用');
  });

  it('smooth_stone 红石模式推荐前 3 名不再出现 white_concrete', () => {
    const top3 = recommendReplacements('smooth_stone', { mode: 'redstone', limit: 3 });
    assert.equal(top3.length, 3);
    const ids = top3.map((i) => i.id);
    assert.ok(!ids.includes('white_concrete'), `smooth_stone 前 3 不应出现 white_concrete，实际 ${ids.join(',')}`);
    // 首推仍是经典廉价建材
    assert.ok(['stone_bricks', 'cobblestone', 'stone', 'polished_deepslate'].includes(ids[0]),
      `首推应为经典建材，实际 ${ids[0]}`);
    // 白混凝土仍在推荐池里（只是后移，作配色可选）
    const full = recommendReplacements('smooth_stone', { mode: 'redstone', limit: 60 }).map((i) => i.id);
    assert.ok(full.includes('white_concrete'), '白混凝土应仍在推荐池（后排）');
    const idxConcrete = full.indexOf('white_concrete');
    assert.ok(idxConcrete >= 10, `白混凝土应排在后排（>=10），实际 ${idxConcrete}`);
  });

  it('各类 real 方块推荐结构完整（字段 + color 合法）', () => {
    for (const self of ['smooth_stone_slab', 'stone_brick_wall', 'oak_trapdoor', 'powered_rail', 'white_carpet', 'blue_ice', 'barrel']) {
      const list = recommendReplacements(self, { mode: 'redstone', limit: 20 });
      for (const item of list) assertRecommendationItem(item, `${self} → ${item.id}`);
    }
  });
});

describe('block-recommender.js · Phase 3 applyBlockReplacement 属性保留', () => {
  it('半砖 ↔ 半砖 保留 type 属性', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'smooth_stone_slab', properties: { type: 'top' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'smooth_stone_slab', toBlock: 'stone_brick_slab' });
    assert.equal(r.replacedCount, 1);
    assert.equal(r.voxels[0].block, 'stone_brick_slab');
    assert.deepEqual(r.voxels[0].properties, { type: 'top' });
  });

  it('墙 ↔ 墙 保留连接属性', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'stone_brick_wall', properties: { north: 'low', east: 'tall', up: 'true' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'stone_brick_wall', toBlock: 'cobblestone_wall' });
    assert.equal(r.replacedCount, 1);
    assert.deepEqual(r.voxels[0].properties, { north: 'low', east: 'tall', up: 'true' });
  });

  it('活板门 ↔ 活板门 保留 facing/half/open', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'oak_trapdoor', properties: { facing: 'east', half: 'top', open: 'true' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_trapdoor', toBlock: 'spruce_trapdoor' });
    assert.deepEqual(r.voxels[0].properties, { facing: 'east', half: 'top', open: 'true' });
  });

  it('铁轨 ↔ 铁轨 保留 shape / powered', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'powered_rail', properties: { shape: 'ascending_east', powered: 'true' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'powered_rail', toBlock: 'detector_rail' });
    assert.equal(r.replacedCount, 1);
    assert.deepEqual(r.voxels[0].properties, { shape: 'ascending_east', powered: 'true' });
  });

  it('楼梯 ↔ 楼梯（含真实楼梯）保留状态', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'oak_stairs', properties: { facing: 'west', half: 'bottom', shape: 'inner_left' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_stairs', toBlock: 'cobblestone_stairs' });
    assert.deepEqual(r.voxels[0].properties, { facing: 'west', half: 'bottom', shape: 'inner_left' });
  });

  it('跨家族替换（墙→完整方块）清除 properties，避免非法方块状态', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'stone_brick_wall', properties: { north: 'low' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'stone_brick_wall', toBlock: 'stone_bricks' });
    assert.equal(r.replacedCount, 1);
    assert.equal(r.voxels[0].block, 'stone_bricks');
    assert.equal(r.voxels[0].properties, undefined);
  });

  it('半砖→完整方块 清除 properties（保留会写出非法 type 状态）', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'smooth_stone_slab', properties: { type: 'double' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'smooth_stone_slab', toBlock: 'smooth_stone' });
    assert.equal(r.voxels[0].properties, undefined);
  });

  it('批量替换：混合同族/异族属性体素各自正确处理且不改原数组', () => {
    const voxels = [
      { x: 0, y: 0, z: 0, block: 'minecraft:stone_brick_slab', properties: { type: 'top' } },
      { x: 1, y: 0, z: 0, block: 'stone_brick_slab' },
      { x: 2, y: 0, z: 0, block: 'stone_bricks' },
    ];
    const snapshot = JSON.stringify(voxels);
    const r = applyBlockReplacement(voxels, { fromBlock: 'stone_brick_slab', toBlock: 'cobblestone_slab' });
    assert.equal(r.replacedCount, 2);
    assert.deepEqual(r.voxels[0].properties, { type: 'top' });
    assert.equal(r.voxels[1].properties, undefined);
    assert.equal(r.voxels[2].block, 'stone_bricks');
    assert.equal(JSON.stringify(voxels), snapshot, '原数组不应被修改');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Phase 4 · pixel-converter.js（高保真图片 → 像素画 / 3D 浮雕）
// ─────────────────────────────────────────────────────────────────────────────

/** 构造一张纯色 RGBA 图 */
function solidRgba(w, h, r, g, b, a = 255) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = a;
  }
  return buf;
}

/** 构造一张横向线性渐变 RGBA 图（用于抖动/浮雕测试） */
function gradientRgba(w, h, from, to) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = w <= 1 ? 0 : x / (w - 1);
      const i = (y * w + x) * 4;
      buf[i] = Math.round(from[0] + (to[0] - from[0]) * t);
      buf[i + 1] = Math.round(from[1] + (to[1] - from[1]) * t);
      buf[i + 2] = Math.round(from[2] + (to[2] - from[2]) * t);
      buf[i + 3] = 255;
    }
  }
  return buf;
}

/** 测试用的迷你色板（12 种纯色 + hex） */
const TEST_PALETTE = [
  { id: 'white_concrete', color: '#e3e3e3' },
  { id: 'red_concrete', color: '#a12722' },
  { id: 'blue_concrete', color: '#2c2f97' },
  { id: 'green_concrete', color: '#4d7a1e' },
  { id: 'black_concrete', color: '#08080a' },
  { id: 'yellow_concrete', color: '#e6b419' },
  { id: 'stone', color: '#8a8a8e' },
  { id: 'glowstone', color: '#c68d40' },
  { id: 'diamond_block', color: '#4fe0e0' },
  { id: 'gold_block', color: '#f6d13a' },
  { id: 'obsidian', color: '#140d1c' },
  { id: 'glass', color: '#cfe8ef' },
];

describe('pixel-converter.js · rgbToLab', () => {
  it('白色 → [100, ~0, ~0]，黑色 → [0, 0, 0]', () => {
    const white = rgbToLab(255, 255, 255);
    assert.ok(Math.abs(white[0] - 100) < 0.01, `白 L=${white[0]}`);
    assert.ok(Math.abs(white[1]) < 0.01 && Math.abs(white[2]) < 0.01);
    const black = rgbToLab(0, 0, 0);
    assert.deepEqual(black.map((v) => +v.toFixed(3)), [0, 0, 0]);
  });

  it('纯红/纯绿/纯蓝 的 L*a*b* 与标准值一致', () => {
    // D65 标准值：红 (53.24, 80.09, 67.20)；绿 (87.73, -86.18, 83.18)；蓝 (32.30, 79.19, -107.86)
    const red = rgbToLab(255, 0, 0).map((v) => +v.toFixed(2));
    assert.deepEqual(red, [53.24, 80.09, 67.2]);
    const green = rgbToLab(0, 255, 0).map((v) => +v.toFixed(2));
    assert.deepEqual(green, [87.73, -86.18, 83.18]);
    const blue = rgbToLab(0, 0, 255).map((v) => +v.toFixed(2));
    assert.deepEqual(blue, [32.3, 79.19, -107.86]);
  });

  it('处理非法输入不抛错（NaN 通道按 0 处理）', () => {
    const lab = rgbToLab(NaN, 255, 255);
    assert.ok(lab.every(Number.isFinite));
    const lab2 = rgbToLab(999, -5, 128);
    assert.ok(lab2.every(Number.isFinite));
  });
});

describe('pixel-converter.js · ciede2000（ΔE₀₀）', () => {
  it('相同颜色 ΔE = 0', () => {
    assert.equal(ciede2000([50, 25, -10], [50, 25, -10]), 0);
    assert.equal(ciede2000(rgbToLab(120, 60, 200), rgbToLab(120, 60, 200)), 0);
  });

  it('对称性：ΔE(a,b) === ΔE(b,a)', () => {
    const pairs = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485]],
      [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864]],
      [[20, 40, -30], [80, -10, 60]],
    ];
    for (const [a, b] of pairs) {
      assert.ok(Math.abs(ciede2000(a, b) - ciede2000(b, a)) < 1e-9, 'ΔE₀₀ 应对称');
    }
  });

  it('近色小于远色：同色系渐变 < 跨色相', () => {
    const red = rgbToLab(200, 30, 30);
    const nearRed = rgbToLab(180, 35, 40);
    const blue = rgbToLab(30, 30, 200);
    assert.ok(ciede2000(red, nearRed) < ciede2000(red, blue), '近色 ΔE 应小于远色');
    assert.ok(ciede2000(red, blue) > 20, '红 vs 蓝 ΔE 应很大');
  });

  it('不同色相正确区分（红-绿-蓝两两距离）', () => {
    const r = rgbToLab(255, 0, 0);
    const g = rgbToLab(0, 255, 0);
    const b = rgbToLab(0, 0, 255);
    assert.ok(ciede2000(r, g) > 20);
    assert.ok(ciede2000(g, b) > 20);
    assert.ok(ciede2000(r, b) > 20);
  });

  it('Sharma 等人标准参考对（ΔE₀₀）精确到小数点后 4 位', () => {
    const TABLE = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
      [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
      [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
      [[50, -1.1848, -84.8006], [50, 0, -82.7485], 1.0],
      [[50, -0.9009, -85.5211], [50, 0, -82.7485], 1.0],
      [[50, 0, 0], [50, -1, 2], 2.3669],
      [[50, -1, 2], [50, 0, 0], 2.3669],
      [[50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
      [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
      [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
    ];
    for (const [a, b, expected] of TABLE) {
      const got = ciede2000(a, b);
      assert.ok(Math.abs(got - expected) < 0.0005, `ΔE₀₀(${a}, ${b}) = ${got}, 期望 ${expected}`);
    }
  });

  it('高彩度/低彩度与环绕色相（Δh′ 跨 360°）不产生异常', () => {
    // h' 跨越 0/360 附近（±角度微差应很小）
    const a = ciede2000([50, 1, 0.1], [50, 1, -0.1]);
    assert.ok(a < 2, `小色相差应很小，收到 ${a}`);
    // 灰阶（C=0）与任意色：只比较亮度
    const gray = ciede2000([50, 0, 0], [50, 0, 0]);
    assert.equal(gray, 0);
    const grayToColor = ciede2000([50, 0, 0], [50, 40, 0]);
    assert.ok(grayToColor > 5);
  });
});

describe('pixel-converter.js · resampleImageArea', () => {
  it('同尺寸直接还原（像素一一对应）', () => {
    const w = 4, h = 3;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = (i * 37) % 256; src[i * 4 + 1] = (i * 91) % 256;
      src[i * 4 + 2] = (i * 53) % 256; src[i * 4 + 3] = 255;
    }
    const out = resampleImageArea(src, w, h, w, h);
    assert.equal(out.length, w * h * 4);
    for (let i = 0; i < src.length; i++) assert.equal(out[i], src[i], `像素 ${i} 应一致`);
  });

  it('2×2 纯红 → 1×1 纯红', () => {
    const src = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    assert.deepEqual([...resampleImageArea(src, 2, 2, 1, 1)], [255, 0, 0, 255]);
  });

  it('精确面积平均：黑白各半 → 中灰', () => {
    const src = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    assert.deepEqual([...resampleImageArea(src, 2, 1, 1, 1)], [128, 128, 128, 255]);
  });

  it('非整数倍缩放：按精确交集面积加权（加权平均而非最近邻）', () => {
    // 3 像素宽 [0, 0, 255] → 2 像素宽：
    //   目标像素 0 覆盖 [0, 1.5)：src0 [0,1) 权重 1（黑） + src1 [1,2) 权重 0.5（黑） → 全黑
    //   目标像素 1 覆盖 [1.5, 3)：src1 交集 0.5（黑） + src2 交集 1.0（白） → (0*0.5 + 255*1)/1.5 = 170
    const src = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
    const out = resampleImageArea(src, 3, 1, 2, 1);
    assert.equal(out[0], 0, '第一格应全黑');
    assert.ok(Math.abs(out[4] - 170) <= 2, `第二格应为 (0×0.5 + 255×1)/1.5 ≈ 170（精确交集面积加权），收到 ${out[4]}`);
  });

  it('半透明预乘 Alpha：红(255,0,0,a=255) + 黑(0,0,0,a=0) → 仍为红（alpha=128），不出现黑边', () => {
    const src = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0]);
    const out = resampleImageArea(src, 2, 1, 1, 1);
    assert.equal(out[0], 255, '预乘后颜色应保持红（不被透明黑拉黑）');
    assert.equal(out[1], 0);
    assert.equal(out[2], 0);
    assert.ok(Math.abs(out[3] - 128) <= 1, `alpha 应为 ~128，收到 ${out[3]}`);
  });

  it('全透明区域输出全透明（alpha = 0）', () => {
    const src = new Uint8ClampedArray(4 * 4 * 4); // 全 0
    const out = resampleImageArea(src, 4, 4, 2, 2);
    for (let i = 0; i < out.length; i++) assert.equal(out[i], 0);
  });

  it('返回值为 Uint8ClampedArray 且长度 = dstW * dstH * 4', () => {
    const src = solidRgba(4, 4, 10, 20, 30);
    const out = resampleImageArea(src, 4, 4, 7, 5);
    assert.ok(out instanceof Uint8ClampedArray);
    assert.equal(out.length, 7 * 5 * 4);
    // 纯色缩放后每格仍是同一颜色
    for (let i = 0; i < 7 * 5; i++) {
      assert.deepEqual([out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3]], [10, 20, 30, 255]);
    }
  });

  it('源数据不足 / 非法尺寸不抛错', () => {
    assert.deepEqual([...resampleImageArea(null, 4, 4, 2, 2)], new Array(16).fill(0));
    const short = new Uint8ClampedArray(4);
    assert.equal(resampleImageArea(short, 4, 4, 2, 2).length, 16);
  });
});

describe('pixel-converter.js · applyUnsharpMask', () => {
  it('amount=0 时原样返回（不改变任何像素）', () => {
    const buf = gradientRgba(8, 8, [0, 0, 0], [255, 255, 255]);
    const snapshot = [...buf];
    applyUnsharpMask(buf, 8, 8, 0);
    assert.deepEqual([...buf], snapshot);
  });

  it('增强边缘对比（渐变图锐化后相邻差增大），且不破坏色相（红绿蓝关系保持）', () => {
    // 左黑右白的硬边缘（红通道为主）
    const w = 8, h = 8;
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x < 4) { buf[i] = 60; buf[i + 1] = 20; buf[i + 2] = 20; }
        else { buf[i] = 220; buf[i + 1] = 80; buf[i + 2] = 80; }
        buf[i + 3] = 255;
      }
    }
    const before = [...buf];
    applyUnsharpMask(buf, w, h, 0.5);
    // 边缘两侧的差异应更大
    const edgeBefore = before[(3) * 4] - before[(4) * 4];
    const edgeAfter = buf[(3 * 4)] - buf[(4 * 4)];
    assert.ok(Math.abs(edgeAfter) > Math.abs(edgeBefore), '锐化后边缘对比应增强');
    // 色相关系：r > g === b 依旧成立
    for (let i = 0; i < w * h; i++) {
      if (buf[i * 4 + 3] === 0) continue;
      assert.ok(buf[i * 4] >= buf[i * 4 + 1], 'r 应仍 ≥ g');
      assert.ok(Math.abs(buf[i * 4 + 1] - buf[i * 4 + 2]) <= 3, 'g 与 b 应保持接近（不破坏色相）');
    }
  });

  it('透明像素不被锐化写入（alpha 保持 0）', () => {
    const w = 4, h = 4;
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) { buf[i * 4] = 100; buf[i * 4 + 1] = 100; buf[i * 4 + 2] = 100; buf[i * 4 + 3] = i === 0 ? 0 : 255; }
    applyUnsharpMask(buf, w, h, 0.4);
    assert.equal(buf[3], 0, '第 0 像素 alpha 应保持 0');
  });
});

describe('pixel-converter.js · convertRgbaToVoxels 基础结构', () => {
  it('16×12×1 立式：voxels 数 = 192，坐标范围正确，y 自底向上', () => {
    const rgba = solidRgba(16, 12, 0xa1, 0x27, 0x22);
    const res = convertRgbaToVoxels({
      rgba, srcWidth: 16, srcHeight: 12, palette: TEST_PALETTE,
      width: 16, height: 12, depth: 1, orientation: 'vertical', ditherStrength: 0,
    });
    assert.equal(res.width, 16);
    assert.equal(res.height, 12);
    assert.equal(res.depth, 1);
    assert.equal(res.orientation, 'vertical');
    assert.equal(res.depthMode, 'extrude');
    assert.equal(res.voxels.length, 16 * 12);
    assert.equal(res.totalBlocks, 16 * 12);
    assert.equal(res.truncated, false);
    assert.equal(res.uniqueBlocks, 1);
    assert.equal(res.voxels[0].block, 'red_concrete');

    // x 范围 [-8, 7]，y 范围 [0, 11]，z = 0
    const xs = res.voxels.map((v) => v.x);
    const ys = res.voxels.map((v) => v.y);
    const zs = res.voxels.map((v) => v.z);
    assert.equal(Math.min(...xs), -8);
    assert.equal(Math.max(...xs), 7);
    assert.equal(Math.min(...ys), 0);
    assert.equal(Math.max(...ys), 11);
    assert.deepEqual([...new Set(zs)], [0]);

    // 每个 (x,y) 唯一
    const keys = new Set(res.voxels.map((v) => `${v.x},${v.y},${v.z}`));
    assert.equal(keys.size, res.voxels.length, '体素坐标不应重复');

    // 坐标全为整数
    for (const v of res.voxels) {
      assert.ok(Number.isInteger(v.x) && Number.isInteger(v.y) && Number.isInteger(v.z));
    }
  });

  it('立式：图像顶部（py=0）对应 y = height-1，底部对应 y = 0', () => {
    // 顶行纯红、底行纯蓝
    const w = 8, h = 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const top = y < h / 2;
      rgba[i] = top ? 161 : 44; rgba[i + 1] = top ? 39 : 47; rgba[i + 2] = top ? 34 : 151; rgba[i + 3] = 255;
    }
    const res = convertRgbaToVoxels({ rgba, srcWidth: w, srcHeight: h, palette: TEST_PALETTE, width: 8, height: 8, ditherStrength: 0 });
    const topVox = res.voxels.find((v) => v.y === 7);
    const bottomVox = res.voxels.find((v) => v.y === 0);
    assert.equal(topVox.block, 'red_concrete', '顶行（y=7）应为红');
    assert.equal(bottomVox.block, 'blue_concrete', '底行（y=0）应为蓝');
  });

  it('10×8×3 extrude：每像素 3 层，z ∈ [0,2]', () => {
    const rgba = solidRgba(10, 8, 44, 47, 151);
    const res = convertRgbaToVoxels({
      rgba, srcWidth: 10, srcHeight: 8, palette: TEST_PALETTE,
      width: 10, height: 8, depth: 3, depthMode: 'extrude', ditherStrength: 0,
    });
    assert.equal(res.voxels.length, 10 * 8 * 3);
    assert.equal(res.depth, 3);
    const zs = new Set(res.voxels.map((v) => v.z));
    assert.deepEqual([...zs].sort((a, b) => a - b), [0, 1, 2]);
    // 同一 (x,y) 有 3 个不同 z
    const byXY = new Map();
    for (const v of res.voxels) {
      const k = `${v.x},${v.y}`;
      if (!byXY.has(k)) byXY.set(k, new Set());
      byXY.get(k).add(v.z);
    }
    assert.equal(byXY.size, 80);
    for (const s of byXY.values()) assert.equal(s.size, 3);
  });

  it('12×10×4 relief：层数随亮度 ∈ [1..4]，亮部更厚、暗部更薄', () => {
    // 垂直渐变：顶部白（亮）→ 底部黑（暗）
    const w = 12, h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = Math.round(255 * (1 - y / (h - 1)));
      rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255;
    }
    const res = convertRgbaToVoxels({
      rgba, srcWidth: w, srcHeight: h, palette: TEST_PALETTE,
      width: 12, height: 10, depth: 4, depthMode: 'relief', ditherStrength: 0,
    });
    assert.equal(res.depthMode, 'relief');
    assert.equal(res.width, 12);
    assert.equal(res.height, 10);
    const byXY = new Map();
    for (const v of res.voxels) {
      const k = `${v.x},${v.y}`;
      if (!byXY.has(k)) byXY.set(k, new Set());
      byXY.get(k).add(v.z);
    }
    // 每像素层数 1..4
    for (const s of byXY.values()) {
      assert.ok(s.size >= 1 && s.size <= 4, `relief 层数应在 1..4，收到 ${s.size}`);
    }
    // 顶行（最亮，y=9）应比底行（最暗，y=0）层数多
    const layersAtY = (y) => [...byXY.entries()].filter(([k]) => k.endsWith(`,${y}`)).map(([, s]) => s.size);
    const topLayers = layersAtY(9);
    const bottomLayers = layersAtY(0);
    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
    assert.ok(avg(topLayers) > avg(bottomLayers), `亮部层数(${avg(topLayers)}) 应大于暗部(${avg(bottomLayers)})`);
    assert.ok(Math.max(...topLayers) >= 3, '最亮处应接近满层');
  });

  it('horizontal 平铺地图：x 居中、z 居中、y = 0..depth-1', () => {
    const w = 12, h = 10;
    const rgba = solidRgba(w, h, 44, 47, 151);
    const res = convertRgbaToVoxels({
      rgba, srcWidth: w, srcHeight: h, palette: TEST_PALETTE,
      width: 12, height: 10, depth: 2, orientation: 'horizontal', ditherStrength: 0,
    });
    assert.equal(res.orientation, 'horizontal');
    assert.equal(res.voxels.length, 12 * 10 * 2);
    const xs = res.voxels.map((v) => v.x);
    const ys = res.voxels.map((v) => v.y);
    const zs = res.voxels.map((v) => v.z);
    assert.equal(Math.min(...xs), -6);
    assert.equal(Math.max(...xs), 5);
    assert.equal(Math.min(...zs), -5);
    assert.equal(Math.max(...zs), 4);
    assert.deepEqual([...new Set(ys)].sort((a, b) => a - b), [0, 1]);
  });

  it('previewRgba 尺寸 = width*height*4，写入所选方块真实 RGB', () => {
    const rgba = solidRgba(8, 8, 161, 39, 34);
    const res = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette: TEST_PALETTE, width: 8, height: 8, ditherStrength: 0 });
    assert.ok(res.previewRgba instanceof Uint8ClampedArray);
    assert.equal(res.previewRgba.length, 8 * 8 * 4);
    for (let i = 0; i < 8 * 8; i++) {
      assert.deepEqual([res.previewRgba[i * 4], res.previewRgba[i * 4 + 1], res.previewRgba[i * 4 + 2], res.previewRgba[i * 4 + 3]], [161, 39, 34, 255]);
    }
  });

  it('透明像素（alpha < alphaThreshold）不生成体素、preview alpha = 0', () => {
    const w = 8, h = 8;
    const rgba = solidRgba(w, h, 161, 39, 34, 255);
    // 右半边全透明
    for (let y = 0; y < h; y++) for (let x = 4; x < w; x++) rgba[(y * w + x) * 4 + 3] = 20;
    const res = convertRgbaToVoxels({ rgba, srcWidth: w, srcHeight: h, palette: TEST_PALETTE, width: 8, height: 8, ditherStrength: 0 });
    assert.equal(res.totalBlocks, 32, '只应保留左半边 4×8 = 32 像素');
    assert.ok(res.voxels.every((v) => v.x < 0), '右半边（x>=0）不应出现体素');
    for (let y = 0; y < h; y++) for (let x = 4; x < w; x++) {
      assert.equal(res.previewRgba[(y * w + x) * 4 + 3], 0, '透明像素 preview alpha 应为 0');
    }
  });
});

describe('pixel-converter.js · 抖动与还原精度', () => {
  it('ditherStrength=0：纯色精确还原为唯一方块', () => {
    const rgba = solidRgba(16, 16, 44, 47, 151); // 接近 blue_concrete
    for (const dither of [0, 0.35]) {
      const res = convertRgbaToVoxels({
        rgba, srcWidth: 16, srcHeight: 16, palette: TEST_PALETTE,
        width: 16, height: 16, ditherStrength: dither, sharpen: 0,
      });
      assert.equal(res.uniqueBlocks, 1, `纯色图（dither=${dither}）应只用一个方块`);
      assert.equal(res.voxels[0].block, 'blue_concrete');
    }
  });

  it('ditherStrength=0.4 对渐变增加色阶多样性（抖动有效）', () => {
    const rgba = gradientRgba(48, 48, [30, 20, 150], [240, 200, 60]);
    const noDither = convertRgbaToVoxels({
      rgba, srcWidth: 48, srcHeight: 48, palette: TEST_PALETTE,
      width: 48, height: 48, ditherStrength: 0, sharpen: 0,
    });
    const dithered = convertRgbaToVoxels({
      rgba, srcWidth: 48, srcHeight: 48, palette: TEST_PALETTE,
      width: 48, height: 48, ditherStrength: 0.4, sharpen: 0,
    });
    assert.ok(dithered.uniqueBlocks >= noDither.uniqueBlocks, '抖动不应减少色阶多样性');
    assert.ok(dithered.uniqueBlocks > 2, '渐变应使用多种方块');
    // 抖动矩阵内应该出现更丰富的过渡色
    assert.ok(dithered.previewRgba.length === 48 * 48 * 4);
    // 两种模式都应有完整像素数
    assert.equal(noDither.totalBlocks, 48 * 48);
    assert.equal(dithered.totalBlocks, 48 * 48);
  });

  it('抖动误差被钳制：高反差边缘不产生离谱的噪点', () => {
    // 左黑右白硬边界
    const w = 16, h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const white = x >= 8;
      rgba[i] = white ? 255 : 0; rgba[i + 1] = white ? 255 : 0; rgba[i + 2] = white ? 255 : 0; rgba[i + 3] = 255;
    }
    const res = convertRgbaToVoxels({ rgba, srcWidth: w, srcHeight: h, palette: TEST_PALETTE, width: 16, height: 16, ditherStrength: 0.8, sharpen: 0 });
    // 黑侧应仍主要落在深色块、白侧主要落在浅色块
    let darkLeft = 0, lightLeft = 0;
    for (const v of res.voxels) {
      if (v.x < 0) {
        if (['black_concrete', 'obsidian', 'blue_concrete'].includes(v.block)) darkLeft++;
        else lightLeft++;
      }
    }
    assert.ok(darkLeft > lightLeft, `左黑侧应仍以深色块为主（dark=${darkLeft}, light=${lightLeft}）`);
    assert.equal(res.totalBlocks, 16 * 16, '抖动不应改变像素数');
  });
});

describe('pixel-converter.js · 边界与保护', () => {
  it('maxVoxels 触发截断：truncated=true 且体素数 <= maxVoxels', () => {
    const rgba = solidRgba(32, 32, 44, 47, 151);
    const res = convertRgbaToVoxels({
      rgba, srcWidth: 32, srcHeight: 32, palette: TEST_PALETTE,
      width: 192, height: 192, depth: 4, maxVoxels: 1000, ditherStrength: 0,
    });
    assert.equal(res.truncated, true, '超出 maxVoxels 应标记 truncated');
    assert.ok(res.totalBlocks <= 1000, `体素数应 <= 1000，收到 ${res.totalBlocks}`);
    assert.equal(res.totalBlocks, res.voxels.length);
  });

  it('正常尺寸不触发截断', () => {
    const rgba = solidRgba(16, 12, 44, 47, 151);
    const res = convertRgbaToVoxels({ rgba, srcWidth: 16, srcHeight: 12, palette: TEST_PALETTE, width: 16, height: 12, ditherStrength: 0 });
    assert.equal(res.truncated, false);
  });

  it('尺寸钳制在 8..192 与 depth 1..16', () => {
    const rgba = solidRgba(8, 8, 44, 47, 151);
    const tiny = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette: TEST_PALETTE, width: 1, height: 1, depth: 0, ditherStrength: 0 });
    assert.equal(tiny.width, 8);
    assert.equal(tiny.height, 8);
    assert.equal(tiny.depth, 1);
    const big = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette: TEST_PALETTE, width: 999, height: 999, depth: 99, maxVoxels: 500000, ditherStrength: 0 });
    assert.equal(big.width, 192);
    assert.equal(big.height, 192);
    assert.equal(big.depth, 16);
  });

  it('空 / 非法输入返回空结果而不抛错', () => {
    const empty = convertRgbaToVoxels({});
    assert.equal(empty.totalBlocks, 0);
    assert.deepEqual(empty.voxels, []);
    assert.ok(empty.previewRgba instanceof Uint8ClampedArray);
    assert.equal(empty.previewRgba.length, 48 * 48 * 4, '默认 48×48 的 previewRgba 尺寸应为 48*48*4');
    const badRgba = convertRgbaToVoxels({ rgba: new Uint8ClampedArray(4), srcWidth: 100, srcHeight: 100, palette: TEST_PALETTE });
    assert.equal(badRgba.totalBlocks, 0);
    const noPalette = convertRgbaToVoxels({ rgba: solidRgba(8, 8, 1, 2, 3), srcWidth: 8, srcHeight: 8, palette: [] });
    assert.equal(noPalette.totalBlocks, 0);
  });

  it('paletteGroup=clean 只使用纯色建材；不足 8 种时先放宽 variance 但保留 group 过滤（Phase 7）', () => {
    const rgba = gradientRgba(32, 32, [30, 20, 150], [240, 200, 60]);
    // 给的 clean 纯色方块 ≥ 8 个，过滤不会触发回退
    const cleanPalette = [
      { id: 'white_concrete', color: '#e3e3e3' }, { id: 'red_concrete', color: '#a12722' },
      { id: 'blue_concrete', color: '#2c2f97' }, { id: 'green_concrete', color: '#4d7a1e' },
      { id: 'black_concrete', color: '#08080a' }, { id: 'yellow_concrete', color: '#e6b419' },
      { id: 'orange_concrete', color: '#e1701e' }, { id: 'purple_concrete', color: '#6a2c98' },
      { id: 'cyan_concrete', color: '#157a8a' }, { id: 'white_wool', color: '#eef0f2' },
      { id: 'stone', color: '#8a8a8e' }, { id: 'glowstone', color: '#c68d40' },
    ];
    const clean = convertRgbaToVoxels({
      rgba, srcWidth: 32, srcHeight: 32, palette: cleanPalette,
      width: 32, height: 32, paletteGroup: 'clean', ditherStrength: 0,
    });
    // 无 group 字段 → 走 id 正则；clean 只应选到 concrete/wool 等
    const used = new Set(clean.voxels.map((v) => v.block));
    assert.ok(used.size > 0, 'clean 组应产出体素');
    for (const id of used) {
      assert.ok(/concrete|wool|terracotta|quartz|snow|white|black/.test(id), `clean 组不应使用 ${id}`);
      assert.notEqual(id, 'stone', 'clean 组不应选中 stone');
    }
    // 仅 1 个 clean 方块时：Phase 7 新回退链 —— 先只放宽 variance，仍保留 group 过滤（不混入 stone 等非 clean 方块）
    const tinyPal = [{ id: 'stone', color: '#8a8a8e' }, { id: 'red_concrete', color: '#a12722' }];
    const fb = convertRgbaToVoxels({ rgba, srcWidth: 32, srcHeight: 32, palette: tinyPal, width: 16, height: 16, paletteGroup: 'clean', ditherStrength: 0 });
    assert.ok(fb.totalBlocks > 0, '过滤后不足 8 种仍应能产出（保留 group 过滤）');
    const fbUsed = new Set(fb.voxels.map((v) => v.block));
    assert.ok(fbUsed.has('red_concrete'), '应保留 clean 组的 red_concrete');
    assert.ok(!fbUsed.has('stone'), '不得因放宽而混入非 clean 组的 stone');
  });

  it('palette 条目支持 sideRgb/topRgb 数组色与 rgb/color hex', () => {
    const palette = [
      ...TEST_PALETTE,
      { id: 'side_red', sideRgb: [255, 0, 0], topRgb: [0, 255, 0] },
    ];
    const rgba = solidRgba(8, 8, 250, 5, 5);
    const vertical = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette, width: 8, height: 8, ditherStrength: 0 });
    // 立式（vertical）优先 sideRgb → side_red 的 sideRgb 纯红，最贴近源图红色
    assert.ok(vertical.voxels.every((v) => v.block === 'side_red'), 'vertical 应优先 sideRgb');
    const horizontal = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette, width: 8, height: 8, orientation: 'horizontal', ditherStrength: 0 });
    // 平铺（horizontal）优先 topRgb → side_red 变成绿色（远离源红），应改选红色系色板
    assert.ok(horizontal.voxels.every((v) => v.block !== 'side_red'), 'horizontal 下 side_red 显示为绿(topRgb)，不应再被红源选中');
    assert.ok(horizontal.voxels.every((v) => v.block === 'red_concrete'), 'horizontal 应选中 red_concrete');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Phase 5 · 多材质全家族互换 + 真实中文名全覆盖
// ─────────────────────────────────────────────────────────────────────────────

describe('Phase 5 · blocks.js · MC_ZH_NAMES 全家族与 ID 正确性', () => {
  it('MC_ZH_NAMES 规模 >= 450 条，且清除了错误 ID（bricks_slab / smooth_stone_stairs）', () => {
    const keys = Object.keys(MC_ZH_NAMES);
    assert.ok(keys.length >= 450, `MC_ZH_NAMES 应 >= 450 条，实际 ${keys.length}`);
    assert.equal('bricks_slab' in MC_ZH_NAMES, false, '不应存在错误 ID bricks_slab（真 ID 是 brick_slab）');
    assert.equal('smooth_stone_stairs' in MC_ZH_NAMES, false, '不应存在原版不存在的 smooth_stone_stairs');
    assert.equal(MC_ZH_NAMES.brick_slab, '红砖台阶');
    assert.equal(MC_ZH_NAMES.stone_stairs, '石头楼梯');
    for (const k of keys) {
      assert.ok(GEN_ID.test(k), `键应为合法短 ID: ${k}`);
      assert.ok(typeof MC_ZH_NAMES[k] === 'string' && MC_ZH_NAMES[k].length > 0, `${k} 中文名不应为空`);
    }
  });

  it('12 种木材 × 形状全覆盖（planks/slab/stairs/fence/fence_gate/trapdoor/door/button/pressure_plate/sign/wall_sign/hanging_sign）', () => {
    const woods = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'bamboo', 'pale_oak', 'crimson', 'warped'];
    const shapes = ['planks', 'slab', 'stairs', 'fence', 'fence_gate', 'trapdoor', 'door', 'button',
      'pressure_plate', 'sign', 'wall_sign', 'hanging_sign', 'wall_hanging_sign'];
    for (const w of woods) {
      for (const s of shapes) {
        const id = `${w}_${s}`;
        assert.ok(MC_ZH_NAMES[id], `缺少 ${id} 的中文名`);
        assert.ok(MC_ZH_NAMES[id].includes('木') || w === 'bamboo' || w === 'crimson' || w === 'warped',
          `${id} 中文名应含“木”：${MC_ZH_NAMES[id]}`);
      }
    }
    // 代表样本
    assert.equal(MC_ZH_NAMES.oak_fence_gate, '橡木栅栏门');
    assert.equal(MC_ZH_NAMES.spruce_fence_gate, '云杉木栅栏门');
    assert.equal(MC_ZH_NAMES.crimson_fence_gate, '绯红木栅栏门');
    assert.equal(MC_ZH_NAMES.warped_fence_gate, '诡异木栅栏门');
    assert.equal(MC_ZH_NAMES.cherry_door, '樱花木门');
    assert.equal(MC_ZH_NAMES.pale_oak_button, '苍白橡木按钮');
    assert.equal(MC_ZH_NAMES.bamboo_planks, '竹木板');
    assert.equal(MC_ZH_NAMES.mangrove_trapdoor, '红树木活板门');
    assert.equal(MC_ZH_NAMES.jungle_pressure_plate, '丛林木压力板');
  });

  it('原木/去皮/木头/菌杆/菌核/竹块/树叶全家族', () => {
    for (const id of ['oak_log', 'stripped_oak_log', 'oak_wood', 'stripped_oak_wood', 'cherry_log',
      'crimson_stem', 'stripped_crimson_stem', 'crimson_hyphae', 'stripped_warped_hyphae',
      'bamboo_block', 'stripped_bamboo_block', 'bamboo_mosaic', 'bamboo_mosaic_stairs', 'bamboo_mosaic_slab',
      'oak_leaves', 'spruce_leaves', 'cherry_leaves', 'pale_oak_leaves', 'azalea_leaves', 'flowering_azalea_leaves']) {
      assert.ok(MC_ZH_NAMES[id], `缺少 ${id}`);
    }
    assert.equal(MC_ZH_NAMES.stripped_oak_log, '去皮橡木原木');
    assert.equal(MC_ZH_NAMES.crimson_hyphae, '绯红菌核');
    assert.equal(MC_ZH_NAMES.bamboo_mosaic, '竹马赛克');
  });

  it('16 染料色 × 8 类染色形状 全覆盖', () => {
    const colors = ['white', 'light_gray', 'gray', 'black', 'brown', 'red', 'orange', 'yellow',
      'lime', 'green', 'cyan', 'light_blue', 'blue', 'purple', 'magenta', 'pink'];
    const shapes = ['wool', 'concrete', 'concrete_powder', 'terracotta', 'glazed_terracotta',
      'carpet', 'stained_glass', 'stained_glass_pane', 'shulker_box', 'bed', 'candle'];
    for (const c of colors) for (const s of shapes) {
      assert.ok(MC_ZH_NAMES[`${c}_${s}`], `缺少 ${c}_${s}`);
    }
    for (const base of ['terracotta', 'shulker_box', 'candle', 'bed']) assert.ok(MC_ZH_NAMES[base], `缺少 ${base}`);
    assert.equal(MC_ZH_NAMES.white_glazed_terracotta, '白色带釉陶瓦');
    assert.equal(MC_ZH_NAMES.red_shulker_box, '红色潜影盒');
    assert.equal(MC_ZH_NAMES.light_gray_stained_glass, '淡灰色染色玻璃');
    assert.equal(MC_ZH_NAMES.green_concrete_powder, '绿色混凝土粉末');
  });

  it('石材/砖材/铜材 家族 stairs/slab/wall 与铜氧化变种', () => {
    for (const id of ['stone_stairs', 'stone_slab', 'stone_brick_stairs', 'stone_brick_slab', 'stone_brick_wall',
      'brick_stairs', 'brick_slab', 'brick_wall', 'deepslate_brick_stairs', 'deepslate_brick_slab',
      'quartz_stairs', 'quartz_slab', 'sandstone_stairs', 'sandstone_slab', 'sandstone_wall',
      'blackstone_stairs', 'polished_blackstone_brick_wall', 'tuff_brick_stairs', 'tuff_brick_wall',
      'cut_copper_stairs', 'cut_copper_slab', 'exposed_cut_copper_stairs', 'waxed_oxidized_cut_copper_slab',
      'copper_door', 'exposed_copper_door', 'waxed_oxidized_copper_door',
      'copper_trapdoor', 'waxed_copper_trapdoor', 'copper_bulb', 'oxidized_copper_bulb',
      'waxed_exposed_copper_grate', 'chiseled_copper']) {
      assert.ok(MC_ZH_NAMES[id], `缺少 ${id}`);
    }
    assert.equal(MC_ZH_NAMES.brick_slab, '红砖台阶');
    assert.equal(MC_ZH_NAMES.brick_wall, '红砖墙');
    assert.equal(MC_ZH_NAMES.polished_deepslate_wall, '磨制深板岩墙');
  });

  it('珊瑚扇 5 种 × 存活/失活 × 墙/地面，及按钮/压力板/容器/工作站', () => {
    const corals = ['tube', 'brain', 'bubble', 'fire', 'horn'];
    for (const c of corals) {
      assert.ok(MC_ZH_NAMES[`${c}_coral_wall_fan`], `缺少 ${c}_coral_wall_fan`);
      assert.ok(MC_ZH_NAMES[`dead_${c}_coral_wall_fan`], `缺少 dead_${c}_coral_wall_fan`);
    }
    assert.equal(MC_ZH_NAMES.dead_tube_coral_wall_fan, '失活的管珊瑚扇');
    for (const id of ['stone_button', 'polished_blackstone_button', 'stone_pressure_plate',
      'polished_blackstone_pressure_plate', 'light_weighted_pressure_plate', 'heavy_weighted_pressure_plate',
      'lectern', 'composter', 'jukebox', 'beehive', 'bee_nest', 'cauldron', 'loom', 'smithing_table',
      'cartography_table', 'fletching_table', 'chiseled_bookshelf', 'decorated_pot', 'beacon']) {
      assert.ok(MC_ZH_NAMES[id], `缺少 ${id}`);
    }
  });

  it('resolveBlockInfo 为 Phase 5 新方块返回真实中文名 + textureHint', () => {
    for (const id of ['oak_fence_gate', 'spruce_trapdoor', 'white_stained_glass_pane', 'dead_tube_coral_wall_fan', 'white_shulker_box', 'red_wool', 'oak_log']) {
      const info = resolveBlockInfo(`minecraft:${id}`);
      assert.equal(info.name, MC_ZH_NAMES[id], `${id} 应显示真实中文名`);
      // oak_log/red_wool 在 66 色板 BLOCK_MAP 中（沿用既有对象）；check 其余带 textureHint
      if (!BLOCK_MAP[id]) assert.equal(info.textureHint, `block/${id}`);
    }
    assert.equal(resolveBlockInfo('minecraft:oak_fence_gate').name, '橡木栅栏门');
    assert.equal(resolveBlockInfo('minecraft:white_shulker_box').name, '白色潜影盒');
  });
});

describe('Phase 5 · block-recommender.js · 多材质家族分类', () => {
  it('栅栏门/栅栏/门/按钮/压力板/告示牌/玻璃板/树叶/原木/潜影盒/床/珊瑚扇 新分组齐全', () => {
    const cases = {
      oak_fence_gate: 'fence_gate', oak_fence: 'fence', oak_door: 'door', oak_button: 'button',
      oak_pressure_plate: 'pressure_plate', oak_wall_sign: 'sign', glass_pane: 'glass_pane',
      oak_leaves: 'leaves', oak_log: 'wood_log', white_shulker_box: 'shulker_box',
      white_bed: 'bed', dead_tube_coral_wall_fan: 'coral_fan',
    };
    for (const [id, g] of Object.entries(cases)) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, g, `${id} 应归 ${g}，实际 ${c.propertyGroup}`);
      assert.ok(c.badge.length > 0);
      assert.ok(c.redstoneNote.length > 0);
    }
    // 物理性质
    assert.equal(classifyBlockProperties('oak_fence_gate').conductive, false);
    assert.equal(classifyBlockProperties('oak_fence_gate').transparent, true);
    assert.equal(classifyBlockProperties('oak_log').conductive, true);
    assert.equal(classifyBlockProperties('oak_log').transparent, false);
    assert.equal(classifyBlockProperties('white_shulker_box').movable, false);
    assert.equal(classifyBlockProperties('oak_leaves').transparent, true);
    assert.equal(classifyBlockProperties('glass_pane').transparent, true);
  });

  it('讲台/堆肥桶/唱片机/蜂箱/炼药锅 等容器工作站归 immovable（不再显示为 other）', () => {
    for (const id of ['lectern', 'composter', 'jukebox', 'beehive', 'bee_nest', 'cauldron',
      'enchanting_table', 'stonecutter', 'loom', 'smithing_table', 'anvil', 'grindstone', 'decorated_pot']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'immovable', `${id} 应归 immovable，实际 ${c.propertyGroup}`);
      assert.equal(c.movable, false);
    }
    // 容器之间可互推
    const recs = recommendReplacements('lectern', { mode: 'redstone', limit: 10 });
    assert.ok(recs.length > 0, '讲台应推荐其他容器/工作站');
    assert.ok(recs.some((r) => ['composter', 'jukebox', 'beehive', 'bee_nest'].includes(r.id)));
  });
});

describe('Phase 5 · block-recommender.js · 栅栏门 / 门 / 活板门 / 栅栏 / 告示牌', () => {
  it('oak_fence_gate 归 fence_gate、推荐其余 11 种木栅栏门全 safe、绝不含 piston', () => {
    const list = recommendReplacements('oak_fence_gate', { mode: 'redstone', limit: 30 });
    assert.equal(classifyBlockProperties('oak_fence_gate').propertyGroup, 'fence_gate');
    const gates = list.filter((x) => x.id.endsWith('_fence_gate'));
    assert.equal(gates.length, 11, '应推荐其余 11 种木栅栏门');
    for (const g of gates) {
      assert.equal(g.safety, 'safe', `${g.id} 应为 safe`);
      assert.equal(g.preserveProperties, true, `${g.id} 应保留 facing/open/in_wall/powered`);
    }
    assert.ok(!list.some((x) => x.id === 'piston'), '不得再推荐活塞');
    assert.ok(list.every((x) => x.id !== 'oak_fence_gate'));
    // 绯红/诡异木注明下界防火木
    const crimson = gates.find((g) => g.id === 'crimson_fence_gate');
    assert.ok(/防火|不燃/.test(crimson.reason), '绯红木栅栏门应注明下界防火木');
  });

  it('oak_fence_gate 替换保留 facing/open/in_wall 属性', () => {
    const voxels = [{ x: 0, y: 0, z: 0, block: 'oak_fence_gate', properties: { facing: 'north', open: 'true', in_wall: 'false', powered: 'false' } }];
    const r = applyBlockReplacement(voxels, { fromBlock: 'oak_fence_gate', toBlock: 'spruce_fence_gate' });
    assert.equal(r.replacedCount, 1);
    assert.deepEqual(r.voxels[0].properties, { facing: 'north', open: 'true', in_wall: 'false', powered: 'false' });
  });

  it('oak_trapdoor：木质互推 safe、waxed_copper_trapdoor safe、铜活板门 caution、iron caution', () => {
    const list = recommendReplacements('oak_trapdoor', { mode: 'redstone', limit: 40 });
    const woods = list.filter((x) => x.id.endsWith('_trapdoor') && !/copper|iron/.test(x.id));
    assert.equal(woods.length, 11, '应推荐其余 11 种木活板门');
    assert.ok(woods.every((x) => x.safety === 'safe' && x.preserveProperties));
    const waxed = list.find((x) => x.id === 'waxed_copper_trapdoor');
    assert.ok(waxed, '应推荐 waxed_copper_trapdoor');
    assert.equal(waxed.safety, 'safe');
    const copperPlain = list.find((x) => x.id === 'copper_trapdoor');
    assert.ok(copperPlain, '应推荐未涂蜡 copper_trapdoor');
    assert.equal(copperPlain.safety, 'caution');
    assert.ok(/氧化/.test(copperPlain.reason), '未涂蜡铜活板门应注明会氧化');
    const iron = list.find((x) => x.id === 'iron_trapdoor');
    assert.ok(iron);
    assert.equal(iron.safety, 'caution');
    assert.ok(/红石|信号|徒手/.test(iron.reason));
  });

  it('iron_trapdoor / copper_trapdoor 互推安全性区分', () => {
    const ironRecs = recommendReplacements('iron_trapdoor', { mode: 'redstone', limit: 30 });
    assert.ok(ironRecs.length > 0);
    assert.ok(ironRecs.every((x) => x.safety === 'caution'), '铁活板门替代均为 caution');
    assert.ok(ironRecs.some((x) => x.id === 'oak_trapdoor'));
    const copperRecs = recommendReplacements('copper_trapdoor', { mode: 'redstone', limit: 30 });
    const safeCopper = copperRecs.filter((x) => x.id.includes('copper_trapdoor') && x.safety === 'safe');
    assert.ok(safeCopper.length >= 6, '铜活板门氧化/涂蜡变种应互推 safe');
    assert.ok(copperRecs.some((x) => x.id === 'iron_trapdoor' && x.safety === 'caution'));
  });

  it('oak_door 与 iron_door：木门互推 safe，跨铁门/铜门 caution', () => {
    const oak = recommendReplacements('oak_door', { mode: 'redstone', limit: 40 });
    const woods = oak.filter((x) => x.id.endsWith('_door') && !/iron|copper/.test(x.id));
    assert.equal(woods.length, 11);
    assert.ok(woods.every((x) => x.safety === 'safe' && x.preserveProperties));
    const iron = oak.find((x) => x.id === 'iron_door');
    assert.ok(iron && iron.safety === 'caution');
    const copper = oak.find((x) => x.id === 'copper_door');
    assert.ok(copper && copper.safety === 'caution');
    const ironSelf = recommendReplacements('iron_door', { mode: 'redstone', limit: 30 });
    assert.ok(ironSelf.length > 0);
    assert.ok(ironSelf.every((x) => x.safety === 'caution'));
    assert.ok(ironSelf.some((x) => x.id === 'oak_door'));
  });

  it('oak_fence：木栅栏互推 safe，跨 nether_brick_fence 标 caution（彼此不连接）', () => {
    const list = recommendReplacements('oak_fence', { mode: 'redstone', limit: 30 });
    const woods = list.filter((x) => x.id.endsWith('_fence') && x.id !== 'nether_brick_fence');
    assert.equal(woods.length, 11);
    assert.ok(woods.every((x) => x.safety === 'safe' && x.preserveProperties));
    const nbf = list.find((x) => x.id === 'nether_brick_fence');
    assert.ok(nbf, '应推荐 nether_brick_fence');
    assert.equal(nbf.safety, 'caution');
    assert.ok(/不连接|栅栏类型/.test(nbf.reason));
    const reverse = recommendReplacements('nether_brick_fence', { mode: 'redstone', limit: 30 });
    assert.ok(reverse.length > 0);
    assert.ok(reverse.every((x) => x.safety === 'caution' || x.id === 'nether_brick_fence'));
    assert.ok(reverse.some((x) => x.id === 'oak_fence'));
  });

  it('oak_wall_sign 只推荐 *_wall_sign（不推站立 sign），并保留 facing', () => {
    const list = recommendReplacements('oak_wall_sign', { mode: 'redstone', limit: 30 });
    assert.ok(list.length > 0);
    for (const item of list) {
      assert.ok(item.id.endsWith('_wall_sign'), `不应推荐非墙挂告示牌 ${item.id}`);
      assert.ok(!/_hanging_/.test(item.id));
    }
    assert.ok(list.every((x) => x.safety === 'safe' && x.preserveProperties));
    const r = applyBlockReplacement(
      [{ x: 0, y: 0, z: 0, block: 'oak_wall_sign', properties: { facing: 'north', waterlogged: 'false' } }],
      { fromBlock: 'oak_wall_sign', toBlock: 'birch_wall_sign' }
    );
    assert.deepEqual(r.voxels[0].properties, { facing: 'north', waterlogged: 'false' });
    // sign 与 wall_sign 不兼容 → 清空属性
    const r2 = applyBlockReplacement(
      [{ x: 0, y: 0, z: 0, block: 'oak_wall_sign', properties: { facing: 'north' } }],
      { fromBlock: 'oak_wall_sign', toBlock: 'birch_sign' }
    );
    assert.equal(r2.voxels[0].properties, undefined);
  });

  it('oak_sign 只推荐 *_sign（不推 wall_sign/hanging_sign）', () => {
    const list = recommendReplacements('oak_sign', { mode: 'redstone', limit: 30 });
    assert.ok(list.length > 0);
    for (const item of list) {
      assert.ok(item.id.endsWith('_sign') && !item.id.endsWith('_wall_sign') && !item.id.includes('hanging'),
        `oak_sign 不应推荐 ${item.id}`);
    }
  });
});

describe('Phase 5 · block-recommender.js · 按钮 / 压力板', () => {
  it('oak_button 15gt 木按钮互推 safe；stone_button/polished_blackstone_button 标 caution（10gt 差异）', () => {
    const list = recommendReplacements('oak_button', { mode: 'redstone', limit: 30 });
    const woods = list.filter((x) => x.id.endsWith('_button') && !['stone_button', 'polished_blackstone_button'].includes(x.id));
    assert.equal(woods.length, 11);
    assert.ok(woods.every((x) => x.safety === 'safe' && x.preserveProperties));
    for (const sid of ['stone_button', 'polished_blackstone_button']) {
      const it = list.find((x) => x.id === sid);
      assert.ok(it, `应推荐 ${sid}`);
      assert.equal(it.safety, 'caution');
      assert.ok(/10 刻|15 刻|脉冲/.test(it.reason), '应说明脉冲时长差异');
    }
  });

  it('stone_button ↔ polished_blackstone_button 互推 safe；跨木按钮 caution', () => {
    const list = recommendReplacements('stone_button', { mode: 'redstone', limit: 30 });
    const pb = list.find((x) => x.id === 'polished_blackstone_button');
    assert.ok(pb);
    assert.equal(pb.safety, 'safe');
    assert.equal(pb.preserveProperties, true);
    const woodRec = list.find((x) => x.id === 'oak_button');
    assert.ok(woodRec);
    assert.equal(woodRec.safety, 'caution');
    assert.ok(/15 刻|10 刻|箭/.test(woodRec.reason));
  });

  it('oak_pressure_plate 木压力板互推 safe；石/测重压力板 caution', () => {
    const list = recommendReplacements('oak_pressure_plate', { mode: 'redstone', limit: 40 });
    const woods = list.filter((x) => x.id.endsWith('_pressure_plate') && !/weighted|stone|polished/.test(x.id));
    assert.equal(woods.length, 11);
    assert.ok(woods.every((x) => x.safety === 'safe' && x.preserveProperties));
    for (const id of ['stone_pressure_plate', 'heavy_weighted_pressure_plate']) {
      const it = list.find((x) => x.id === id);
      assert.ok(it, `应推荐 ${id}`);
      assert.equal(it.safety, 'caution');
    }
  });

  it('stone_pressure_plate ↔ polished_blackstone_pressure_plate 互推 safe；测重压力板机制不同', () => {
    const list = recommendReplacements('stone_pressure_plate', { mode: 'redstone', limit: 40 });
    const pb = list.find((x) => x.id === 'polished_blackstone_pressure_plate');
    assert.ok(pb && pb.safety === 'safe');
    const weighted = list.find((x) => x.id === 'heavy_weighted_pressure_plate');
    assert.ok(weighted && weighted.safety === 'caution');
    const woodRec = list.find((x) => x.id === 'oak_pressure_plate');
    assert.ok(woodRec && woodRec.safety === 'caution');
  });
});

describe('Phase 5 · block-recommender.js · 玻璃 / 树叶 / 珊瑚 / 潜影盒 / 羊毛 / 原木', () => {
  it('glass / white_stained_glass 互推 16 色染色玻璃 safe，tinted_glass caution', () => {
    const g1 = recommendReplacements('glass', { mode: 'redstone', limit: 30 });
    const safeGlass = g1.filter((x) => x.id.endsWith('_stained_glass') && x.safety === 'safe');
    assert.equal(safeGlass.length, 16);
    const tinted = g1.find((x) => x.id === 'tinted_glass');
    assert.ok(tinted && tinted.safety === 'caution');
    // white_stained_glass 同理
    const ws = recommendReplacements('white_stained_glass', { mode: 'redstone', limit: 30 });
    assert.ok(ws.filter((x) => x.id.endsWith('_stained_glass') && x.safety === 'safe').length >= 15);
    assert.ok(ws.some((x) => x.id === 'glass' && x.safety === 'safe'));
  });

  it('glass_pane ↔ 16 色染色玻璃板（preserveProperties）+ iron_bars caution', () => {
    const list = recommendReplacements('glass_pane', { mode: 'redstone', limit: 30 });
    const panes = list.filter((x) => x.id.endsWith('_stained_glass_pane') && x.safety === 'safe');
    assert.equal(panes.length, 16);
    assert.ok(panes.every((x) => x.preserveProperties === true));
    const bars = list.find((x) => x.id === 'iron_bars');
    assert.ok(bars && bars.safety === 'caution');
    // 白色染色玻璃板 ↔ 玻璃板 也可互推
    const wp = recommendReplacements('white_stained_glass_pane', { mode: 'redstone', limit: 30 });
    assert.ok(wp.some((x) => x.id === 'glass_pane' && x.safety === 'safe'));
  });

  it('oak_leaves 推荐 10 种其他树叶全 safe 且 preserveProperties', () => {
    const list = recommendReplacements('oak_leaves', { mode: 'redstone', limit: 30 });
    const leaves = list.filter((x) => x.id.endsWith('_leaves'));
    assert.equal(leaves.length, 10, '共 11 种树叶，除去自身应推荐 10 种');
    assert.ok(leaves.every((x) => x.safety === 'safe' && x.preserveProperties === true));
    assert.ok(leaves.some((x) => x.id === 'cherry_leaves'));
    assert.ok(leaves.some((x) => x.id === 'flowering_azalea_leaves'));
  });

  it('dead_tube_coral_wall_fan ↔ 其他失活珊瑚扇 safe（保留 facing/waterlogged），存活为 caution', () => {
    const dead = recommendReplacements('dead_tube_coral_wall_fan', { mode: 'redstone', limit: 30 });
    const deadSafes = dead.filter((x) => x.id.startsWith('dead_') && x.safety === 'safe');
    assert.equal(deadSafes.length, 4, '应推荐其余 4 种失活珊瑚扇');
    assert.ok(deadSafes.every((x) => x.id.endsWith('_coral_wall_fan') && x.preserveProperties === true));
    assert.ok(dead.some((x) => x.id === 'tube_coral_wall_fan' && x.safety === 'caution'));
    const live = recommendReplacements('tube_coral_wall_fan', { mode: 'redstone', limit: 30 });
    assert.ok(live.filter((x) => !x.id.startsWith('dead_') && x.safety === 'safe').length === 4);
  });

  it('white_shulker_box 推荐其余 16 种潜影盒，保留 facing；movable=false（活塞会破坏）', () => {
    const list = recommendReplacements('white_shulker_box', { mode: 'redstone', limit: 30 });
    const boxes = list.filter((x) => x.id.endsWith('shulker_box'));
    assert.ok(boxes.length >= 15, `应推荐其它颜色潜影盒，实际 ${boxes.length}`);
    assert.ok(boxes.every((x) => x.safety === 'safe' && x.preserveProperties === true));
    const c = classifyBlockProperties('white_shulker_box');
    assert.equal(c.movable, false);
    assert.ok(/破坏|活塞/.test(c.redstoneNote), '注记应说明活塞推动会破坏掉落');
    const r = applyBlockReplacement(
      [{ x: 0, y: 0, z: 0, block: 'white_shulker_box', properties: { facing: 'up' } }],
      { fromBlock: 'white_shulker_box', toBlock: 'red_shulker_box' }
    );
    assert.deepEqual(r.voxels[0].properties, { facing: 'up' });
  });

  it('red_wool 优先推荐其余 15 色羊毛 safe（而不是先推混凝土/石材）', () => {
    const list = recommendReplacements('red_wool', { mode: 'redstone', limit: 30 });
    const wools = list.filter((x) => x.id.endsWith('_wool'));
    assert.equal(wools.length, 15);
    assert.ok(wools.every((x) => x.safety === 'safe'));
    assert.ok(list[0].id.endsWith('_wool'), `red_wool 首推应为羊毛，实际 ${list[0].id}`);
    // 不把玻璃/黑曜石标 safe
    for (const it of list) {
      if (['glass', 'obsidian', 'stone_slab'].includes(it.id)) assert.notEqual(it.safety, 'safe');
    }
  });

  it('oak_log 原木按同形态互推（log↔log，保留 axis），curated 推荐不应是 plank/其他形状', () => {
    const list = recommendReplacements('oak_log', { mode: 'redstone', limit: 30 });
    const logs = list.filter((x) => x.id.endsWith('_log') && !x.id.startsWith('stripped_'));
    // 非下界木的 9 种 (oak/spruce/birch/jungle/acacia/dark_oak/mangrove/cherry/pale_oak) 去掉自身 = 8
    assert.ok(logs.length >= 8, `oak_log 应互推同形态原木，实际 ${logs.length}`);
    assert.ok(logs.every((x) => x.safety === 'safe' && x.preserveProperties === true));
    // 绯红/诡异为 stem（同形态原木柱体）
    assert.ok(list.some((x) => x.id === 'crimson_stem'));
    assert.ok(list.some((x) => x.id === 'warped_stem'));
    // 不含 stairs/planks 之类
    assert.ok(!list.some((x) => x.id.endsWith('_planks') || x.id.endsWith('_stairs') || x.id.endsWith('_slab')));
    // 替换保留 axis
    const r = applyBlockReplacement(
      [{ x: 0, y: 0, z: 0, block: 'oak_log', properties: { axis: 'y' } }],
      { fromBlock: 'oak_log', toBlock: 'spruce_log' }
    );
    assert.deepEqual(r.voxels[0].properties, { axis: 'y' });
  });

  it('stone_brick_wall / stone_brick_slab / stone_brick_stairs 的石材家族保持同族优先', () => {
    const wall = recommendReplacements('stone_brick_wall', { mode: 'redstone', limit: 30 });
    assert.ok(wall.length > 0);
    assert.ok(wall.every((x) => x.id.endsWith('_wall')));
    const slab = recommendReplacements('stone_brick_slab', { mode: 'redstone', limit: 60 });
    assert.ok(slab[0].id.endsWith('_slab'));
    assert.ok(slab.some((x) => x.id === 'smooth_stone_slab'));
    const stairs = recommendReplacements('stone_brick_stairs', { mode: 'redstone', limit: 30 });
    assert.ok(stairs[0].id.endsWith('_stairs'));
  });
});

describe('Phase 5 · applyBlockReplacement 家族属性兼容', () => {
  const rep = (voxels, fromBlock, toBlock) => applyBlockReplacement(voxels, { fromBlock, toBlock });

  it('栅栏门/门/活板门/按钮/压力板/告示牌 同族保留属性；跨族清除', () => {
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'spruce_fence_gate', properties: { facing: 'east', open: 'true' } }], 'spruce_fence_gate', 'birch_fence_gate').voxels[0].properties,
      { facing: 'east', open: 'true' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'birch_door', properties: { facing: 'north', half: 'upper', hinge: 'left' } }], 'birch_door', 'cherry_door').voxels[0].properties,
      { facing: 'north', half: 'upper', hinge: 'left' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'cherry_button', properties: { face: 'wall', facing: 'north', powered: 'false' } }], 'cherry_button', 'oak_button').voxels[0].properties,
      { face: 'wall', facing: 'north', powered: 'false' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'oak_pressure_plate', properties: { powered: 'true' } }], 'oak_pressure_plate', 'spruce_pressure_plate').voxels[0].properties,
      { powered: 'true' });
    // 跨族：按钮 → 完整方块 清除
    assert.equal(rep([{ x: 0, y: 0, z: 0, block: 'oak_button', properties: { face: 'ceiling' } }], 'oak_button', 'oak_planks').voxels[0].properties, undefined);
  });

  it('玻璃板/树叶/原木/潜影盒/床/珊瑚扇/铜灯 同族保留属性', () => {
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'glass_pane', properties: { north: 'true', south: 'false' } }], 'glass_pane', 'red_stained_glass_pane').voxels[0].properties,
      { north: 'true', south: 'false' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'oak_leaves', properties: { distance: '1', persistent: 'true' } }], 'oak_leaves', 'cherry_leaves').voxels[0].properties,
      { distance: '1', persistent: 'true' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'oak_log', properties: { axis: 'x' } }], 'oak_log', 'birch_log').voxels[0].properties, { axis: 'x' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'red_shulker_box', properties: { facing: 'down' } }], 'red_shulker_box', 'blue_shulker_box').voxels[0].properties,
      { facing: 'down' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'red_bed', properties: { facing: 'east', part: 'head' } }], 'red_bed', 'blue_bed').voxels[0].properties,
      { facing: 'east', part: 'head' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'brain_coral_wall_fan', properties: { facing: 'west' } }], 'brain_coral_wall_fan', 'fire_coral_wall_fan').voxels[0].properties,
      { facing: 'west' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'copper_bulb', properties: { lit: 'true', powered: 'true' } }], 'copper_bulb', 'exposed_copper_bulb').voxels[0].properties,
      { lit: 'true', powered: 'true' });
  });

  it('wall_sign ↔ wall_sign 保留 facing；wall_sign ↔ sign 不兼容（清空）', () => {
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'spruce_wall_sign', properties: { facing: 'south' } }], 'spruce_wall_sign', 'cherry_wall_sign').voxels[0].properties,
      { facing: 'south' });
    assert.equal(rep([{ x: 0, y: 0, z: 0, block: 'spruce_wall_sign', properties: { facing: 'south' } }], 'spruce_wall_sign', 'cherry_sign').voxels[0].properties, undefined);
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'oak_sign', properties: { rotation: '4' } }], 'oak_sign', 'spruce_sign').voxels[0].properties, { rotation: '4' });
  });

  it('铜灯氧化/涂蜡变种互推保留属性；glazed_terracotta 保留 facing', () => {
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'waxed_copper_bulb', properties: { lit: 'false' } }], 'waxed_copper_bulb', 'oxidized_copper_bulb').voxels[0].properties,
      { lit: 'false' });
    assert.deepEqual(rep([{ x: 0, y: 0, z: 0, block: 'white_glazed_terracotta', properties: { facing: 'north' } }], 'white_glazed_terracotta', 'red_glazed_terracotta').voxels[0].properties,
      { facing: 'north' });
  });
});

describe('Phase 5 · recommendReplacements（aesthetic 模式）也走家族互换', () => {
  it('oak_fence_gate / oak_log / white_stained_glass_pane 的 aesthetic 推荐同样是家族成员', () => {
    const fg = recommendReplacements('oak_fence_gate', { mode: 'aesthetic', limit: 30 });
    assert.ok(fg.length >= 11);
    assert.ok(fg.every((x) => x.id.endsWith('_fence_gate')));
    const log = recommendReplacements('oak_log', { mode: 'aesthetic', limit: 30 });
    assert.ok(log.length > 0 && log.every((x) => x.id.endsWith('_log') || x.id.endsWith('_wood') || x.id.includes('stem')));
    const pane = recommendReplacements('white_stained_glass_pane', { mode: 'aesthetic', limit: 30 });
    assert.ok(pane.length > 0 && pane.every((x) => x.id.endsWith('_stained_glass_pane') || x.id === 'glass_pane' || x.id === 'iron_bars'));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Phase 6 · Mojang 官方 zh_cn.json 动态译名注入
// ─────────────────────────────────────────────────────────────────────────────

describe('blocks.js · Phase 6 · registerExternalZhNames / getAllKnownBlockEntries', () => {
  // 每个用例结束后清空外部注入，确保测试注入的假 ID 不影响其它测试
  afterEach(() => { clearExternalZhNames(); });

  it('registerExternalZhNames 注入新原版方块中文名并返回当前外部译名总数', () => {
    assert.equal(clearExternalZhNames(), 0);
    const n1 = registerExternalZhNames({
      'minecraft:phase6_test_block_a': '测试方块甲',
      phase6_test_block_b: '测试方块乙',
    });
    assert.equal(n1, 2, '应返回当前已注入的外部译名总数');
    const n2 = registerExternalZhNames({ 'minecraft:phase6_test_block_c': '测试方块丙' });
    assert.equal(n2, 3, '再次注入应累加');
  });

  it('忽略非字符串/空值/空白值，并自动 normalizeBlockId 规范键名', () => {
    const n = registerExternalZhNames({
      'minecraft:phase6_norm_block': '规范化方块',
      phase6_bad_num: 42,
      phase6_bad_null: null,
      phase6_bad_undef: undefined,
      phase6_bad_empty: '',
      phase6_bad_space: '   ',
      phase6_bad_obj: { zh: 'x' },
    });
    assert.equal(n, 1, '只有合法字符串条目会被注入');
    // 用 minecraft: 前缀与短 ID 都能查到同一名称
    assert.equal(resolveBlockInfo('phase6_norm_block').name, '规范化方块');
    assert.equal(resolveBlockInfo('minecraft:phase6_norm_block').name, '规范化方块');
    assert.equal(resolveBlockInfo('phase6_bad_num').name, 'phase6_bad_num', '非法值不应注入');
    // 非对象 / 数组 / 空值类型输入不抛错、不改变计数
    assert.equal(registerExternalZhNames(null), 1);
    assert.equal(registerExternalZhNames(undefined), 1);
    assert.equal(registerExternalZhNames('not-an-object'), 1);
    assert.equal(registerExternalZhNames([1, 2, 3]), 1);
  });

  it('resolveBlockInfo 立刻识别注入的官方译名（含 unknown/textureHint/zhName 契约）', () => {
    registerExternalZhNames({
      'minecraft:phase6_official_tuff_slab': '官方：凝灰岩台阶',
    });
    const info = resolveBlockInfo('phase6_official_tuff_slab');
    assert.equal(info.id, 'phase6_official_tuff_slab');
    assert.equal(info.mcId, 'minecraft:phase6_official_tuff_slab');
    assert.equal(info.name, '官方：凝灰岩台阶');
    assert.equal(info.zhName, '官方：凝灰岩台阶');
    assert.equal(info.textureHint, 'block/phase6_official_tuff_slab');
    assert.equal(info.unknown, true);
    assert.equal(info.category, 'other');
    assert.equal(info.color, '#7d8ba1');
  });

  it('外部官方译名优先于静态 MC_ZH_NAMES；离线无注入时无缝回退 MC_ZH_NAMES', () => {
    const id = 'oak_fence_gate';
    assert.equal(resolveBlockInfo(id).name, MC_ZH_NAMES[id], '未注入前回退 MC_ZH_NAMES');
    registerExternalZhNames({ [id]: '官方 zh_cn：橡木栅栏门' });
    assert.equal(resolveBlockInfo(id).name, '官方 zh_cn：橡木栅栏门', '注入后官方译名优先');
    // 冻结常量不被破坏
    assert.equal(MC_ZH_NAMES[id], '橡木栅栏门');
    clearExternalZhNames();
    assert.equal(resolveBlockInfo(id).name, MC_ZH_NAMES[id], '清空后回退 MC_ZH_NAMES');
  });

  it('注入的方块被 computeMaterialList 识别（名称来自外部官方译名）', () => {
    registerExternalZhNames({ 'phase6_mat_test': '外部材料方块' });
    const list = computeMaterialList([
      { x: 0, y: 0, z: 0, block: 'phase6_mat_test' },
      { x: 1, y: 0, z: 0, block: 'minecraft:phase6_mat_test' },
      { x: 2, y: 0, z: 0, block: 'stone' },
    ]);
    const item = list.items.find((i) => i.id === 'phase6_mat_test');
    assert.ok(item, '应统计注入的方块');
    assert.equal(item.count, 2, '短 ID 与 minecraft: 前缀应合计');
    assert.equal(item.name, '外部材料方块');
    assert.equal(item.mcId, 'minecraft:phase6_mat_test');
  });

  it('getAllKnownBlockEntries 去重且包含 BLOCKS + MC_ZH_NAMES + 外部注入条目', () => {
    const before = getAllKnownBlockEntries();
    const beforeIds = new Set(before.map((e) => e.id));
    // 去重
    assert.equal(before.length, beforeIds.size, '不应有重复 id');
    // 含全部 BLOCKS（排在最前 66 个）
    for (const b of BLOCKS) assert.ok(beforeIds.has(b.id), `缺少核心方块 ${b.id}`);
    assert.deepEqual(before.slice(0, BLOCKS.length).map((e) => e.id), BLOCKS.map((b) => b.id), 'BLOCKS 应排在最前');
    // 含全部 MC_ZH_NAMES
    for (const id of Object.keys(MC_ZH_NAMES)) assert.ok(beforeIds.has(id), `缺少 MC_ZH_NAMES 条目 ${id}`);
    // 注入外部新条目
    registerExternalZhNames({ 'phase6_entries_new': '新注入条目' });
    const after = getAllKnownBlockEntries();
    assert.equal(after.length, before.length + 1, '应多一个外部新条目');
    assert.ok(after.some((e) => e.id === 'phase6_entries_new' && e.name === '新注入条目'));
  });

  it('getAllKnownBlockEntries：外部译名覆盖非调色板条目名称，但不覆盖 66 核心调色板', () => {
    registerExternalZhNames({
      'stone_bricks': '核心调色板不应被覆盖',
      'oak_fence_gate': '官方：橡木栅栏门',
    });
    const entries = getAllKnownBlockEntries();
    const bricks = entries.find((e) => e.id === 'stone_bricks');
    assert.equal(bricks.name, BLOCK_MAP.stone_bricks.name, '核心调色板名称保持不变');
    assert.equal(bricks.name, '石砖');
    const gate = entries.find((e) => e.id === 'oak_fence_gate');
    assert.equal(gate.name, '官方：橡木栅栏门', '非调色板条目采用外部官方译名');
  });

  it('clearExternalZhNames 清空注入，getAllKnownBlockEntries 恢复原样', () => {
    const originalLen = getAllKnownBlockEntries().length;
    registerExternalZhNames({ 'phase6_temp_a': '临时甲', 'phase6_temp_b': '临时乙' });
    assert.equal(getAllKnownBlockEntries().length, originalLen + 2);
    assert.equal(clearExternalZhNames(), 0);
    assert.equal(getAllKnownBlockEntries().length, originalLen);
    assert.equal(resolveBlockInfo('phase6_temp_a').name, 'phase6_temp_a', '清空后无中文名回退 id');
  });

  it('测试注入的假 ID 在 afterEach 清理后不影响其它测试', () => {
    // 上一用例结束后已清空；此处验证不残留
    assert.equal(resolveBlockInfo('phase6_mat_test').name, 'phase6_mat_test');
    assert.ok(!getAllKnownBlockEntries().some((e) => e.id === 'phase6_mat_test'));
    assert.equal(resolveBlockInfo('oak_fence_gate').name, MC_ZH_NAMES.oak_fence_gate);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Phase 7 · 像素画分组修复 + 红石机制准确性 + 推荐对称性回归
// ─────────────────────────────────────────────────────────────────────────────

describe('Phase 7 · pixel-converter · paletteGroup natural（后端 group 口径）', () => {
  /** 构造后端 mc-assets.mjs 风格的像素调色板（group: clean|wood|stone|other） */
  function groupedPalette() {
    const groups = ['clean', 'wood', 'stone', 'other'];
    const cols = {
      clean: ['#e3e3e3', '#a12722', '#2c2f97', '#4d7a1e'],
      wood: ['#b8945a', '#7a5a34', '#d7c38c', '#4a3218'],
      stone: ['#8a8a8e', '#45444a', '#7e7e82', '#9d9d9f'],
      other: ['#b9342b', '#4a8a2e', '#3a6fd8', '#f6d13a'],
    };
    const pal = [];
    for (const g of groups) cols[g].forEach((color, i) => pal.push({ id: `${g}_${i}`, color, group: g }));
    return pal;
  }

  it('paletteGroup=natural（group: wood|stone）只选 wood/stone，绝不选出 clean 或 other', () => {
    const pal = groupedPalette();
    // 混合源图：左石色灰、中木色棕、右 clean 白，铺满多行多色避免单一色偏
    const W = 12, H = 4;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        let c;
        if (x < 4) c = [138, 138, 142];
        else if (x < 8) c = [184, 148, 90];
        else c = [200, 200, 200];
        rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255;
      }
    }
    for (const ditherStrength of [0, 0.4]) {
      const res = convertRgbaToVoxels({ rgba, srcWidth: W, srcHeight: H, palette: pal, width: W, height: H, paletteGroup: 'natural', ditherStrength });
      assert.ok(res.totalBlocks > 0);
      const used = new Set(res.voxels.map((v) => v.block));
      assert.ok(used.size > 0);
      assert.ok([...used].some((id) => id.startsWith('wood_') || id.startsWith('stone_')), '应选出 wood/stone');
      for (const id of used) {
        assert.ok(id.startsWith('wood_') || id.startsWith('stone_'), `natural 不应选出 ${id}（clean/other 混入）`);
      }
    }
  });

  it('paletteGroup=native/clean 仍只选 clean（双向验证 group 过滤未被破坏）', () => {
    const pal = groupedPalette();
    const rgba = solidRgba(8, 8, 200, 200, 200);
    const res = convertRgbaToVoxels({ rgba, srcWidth: 8, srcHeight: 8, palette: pal, width: 8, height: 8, paletteGroup: 'clean', ditherStrength: 0 });
    const used = new Set(res.voxels.map((v) => v.block));
    assert.ok(used.size > 0);
    for (const id of used) assert.ok(id.startsWith('clean_'), `clean 不应选出 ${id}`);
  });

  it('natural 过滤后 < 8 时先放宽 variance 但保留 group，不混入 clean/other', () => {
    // 仅 2 个 wood + 2 个 stone + 4 个 clean（natural 只有 4 个 < 8）
    const pal = [
      { id: 'oak_planks', color: '#b8945a', group: 'wood' },
      { id: 'spruce_planks', color: '#7a5a34', group: 'wood' },
      { id: 'stone', color: '#8a8a8e', group: 'stone' },
      { id: 'deepslate_bricks', color: '#45444a', group: 'stone' },
      { id: 'white_concrete', color: '#e3e3e3', group: 'clean' },
      { id: 'red_concrete', color: '#a12722', group: 'clean' },
      { id: 'blue_concrete', color: '#2c2f97', group: 'clean' },
      { id: 'black_concrete', color: '#08080a', group: 'clean' },
    ];
    const rgba = solidRgba(6, 6, 200, 200, 200); // 接近白/clean
    const res = convertRgbaToVoxels({ rgba, srcWidth: 6, srcHeight: 6, palette: pal, width: 6, height: 6, paletteGroup: 'natural', ditherStrength: 0 });
    assert.ok(res.totalBlocks > 0, '应仍能产出体素');
    const used = new Set(res.voxels.map((v) => v.block));
    for (const id of used) {
      assert.ok(['oak_planks', 'spruce_planks', 'stone', 'deepslate_bricks'].includes(id), `natural 放宽后不应混入 non-natural ${id}`);
    }
  });

  it('natural 且 group 过滤后为空时才回退全色板（不崩溃）', () => {
    // 只有 clean 组方块：natural 无任何匹配 → 回退全色板仍产出
    const pal = [
      { id: 'white_concrete', color: '#e3e3e3', group: 'clean' },
      { id: 'red_concrete', color: '#a12722', group: 'clean' },
      { id: 'blue_concrete', color: '#2c2f97', group: 'clean' },
    ];
    const rgba = solidRgba(4, 4, 200, 200, 200);
    const res = convertRgbaToVoxels({ rgba, srcWidth: 4, srcHeight: 4, palette: pal, width: 4, height: 4, paletteGroup: 'natural', ditherStrength: 0 });
    assert.ok(res.totalBlocks > 0, 'group 全空时应回退全色板，仍产出');
  });
});

describe('Phase 7 · block-recommender · 玻璃/铁栏杆 对称性', () => {
  it('tinted_glass ↔ glass / 染色玻璃 双向均为 caution', () => {
    const fromTinted = recommendReplacements('tinted_glass', { mode: 'redstone', limit: 40 });
    const glassFromTinted = fromTinted.find((x) => x.id === 'glass');
    assert.ok(glassFromTinted, 'tinted_glass 应推荐 glass');
    assert.equal(glassFromTinted.safety, 'caution', 'tinted_glass → glass 必须 caution');
    assert.ok(/遮光|透光|光线/.test(glassFromTinted.reason));

    const fromGlass = recommendReplacements('glass', { mode: 'redstone', limit: 40 });
    const tintedFromGlass = fromGlass.find((x) => x.id === 'tinted_glass');
    assert.ok(tintedFromGlass, 'glass 应推荐 tinted_glass');
    assert.equal(tintedFromGlass.safety, 'caution', 'glass → tinted_glass 必须 caution');

    const ws = recommendReplacements('white_stained_glass', { mode: 'redstone', limit: 40 });
    const tintedFromWs = ws.find((x) => x.id === 'tinted_glass');
    assert.ok(tintedFromWs && tintedFromWs.safety === 'caution');
    const tintedToWs = fromTinted.find((x) => x.id === 'white_stained_glass');
    assert.ok(tintedToWs && tintedToWs.safety === 'caution');
    // 正常染色玻璃之间仍为 safe（不被误伤）
    assert.ok(fromGlass.filter((x) => x.id.endsWith('_stained_glass') && x.safety === 'safe').length === 16);
    assert.ok(fromTinted.every((x) => x.safety === 'caution'), 'tinted_glass 的全部推荐应为 caution');
  });

  it('iron_bars ↔ glass_pane / 染色玻璃板 双向均为 caution', () => {
    const fromBars = recommendReplacements('iron_bars', { mode: 'redstone', limit: 40 });
    const paneFromBars = fromBars.find((x) => x.id === 'glass_pane');
    assert.ok(paneFromBars, 'iron_bars 应推荐 glass_pane');
    assert.equal(paneFromBars.safety, 'caution', 'iron_bars → glass_pane 必须 caution');
    assert.ok(/铁栏杆|金属/.test(paneFromBars.reason));
    const paneFromBars2 = fromBars.find((x) => x.id === 'white_stained_glass_pane');
    assert.ok(paneFromBars2 && paneFromBars2.safety === 'caution');
    assert.ok(fromBars.every((x) => x.safety === 'caution'), 'iron_bars 的全部推荐应为 caution');

    const fromPane = recommendReplacements('glass_pane', { mode: 'redstone', limit: 40 });
    const barsFromPane = fromPane.find((x) => x.id === 'iron_bars');
    assert.ok(barsFromPane && barsFromPane.safety === 'caution', 'glass_pane → iron_bars 必须 caution');
    // 玻璃板同类之间仍 safe
    assert.ok(fromPane.filter((x) => x.id.endsWith('_stained_glass_pane') && x.safety === 'safe').length === 16);
  });

  it('全量扫描无 safety 不对称（除文档化的冰道滑度提示外）', () => {
    const ids = getAllKnownBlockEntries().map((e) => e.id);
    const recMap = new Map();
    for (const id of ids) recMap.set(id, new Map(recommendReplacements(id, { limit: 24 }).map((x) => [x.id, x.safety])));
    const unexpected = [];
    for (const id of ids) {
      const rm = recMap.get(id);
      if (!rm) continue;
      for (const [to, saf] of rm) {
        const back = recMap.get(to);
        if (!back) continue;
        if (saf === 'safe' && back.get(id) !== undefined && back.get(id) !== 'safe') unexpected.push(`${id}->${to}`);
      }
    }
    // 冰道滑度（ice → packed_ice/blue_ice 为 safe，反向为 caution）是刻意设计的单向提示
    const nonIce = unexpected.filter((p) => !/^(ice->packed_ice|ice->blue_ice|packed_ice->blue_ice)$/.test(p));
    assert.deepEqual(nonIce, [], `不应存在意外的 safety 不对称: ${nonIce.join(', ')}`);
  });
});

describe('Phase 7 · block-recommender · 光源 SOUL_PAIRS 不再吞掉原有推荐', () => {
  it('lantern 同时推荐 soul_lantern 与 glowstone / sea_lantern / redstone_lamp', () => {
    const list = recommendReplacements('lantern', { mode: 'redstone', limit: 20 });
    const ids = list.map((x) => x.id);
    for (const expect of ['soul_lantern', 'glowstone', 'sea_lantern', 'redstone_lamp']) {
      assert.ok(ids.includes(expect), `lantern 应推荐 ${expect}，实际 ${ids.join(',')}`);
    }
    assert.ok(list.length >= 4, 'lantern 应有 >= 4 条推荐（不再只剩 1 条）');
    // soul 配对为 caution 并注明亮度/驱赶猪灵差异
    const soul = list.find((x) => x.id === 'soul_lantern');
    assert.equal(soul.safety, 'caution');
    assert.ok(/亮度|猪灵|变体/.test(soul.reason));
    // 无重复 id
    assert.equal(new Set(ids).size, ids.length);
  });

  it('soul_lantern 也合并光源规则（反向也可用）；torch/campfire 等仍有 soul 配对且为 caution', () => {
    const soul = recommendReplacements('soul_lantern', { mode: 'redstone', limit: 20 });
    const soulIds = soul.map((x) => x.id);
    assert.ok(soulIds.includes('lantern'));
    assert.ok(soulIds.includes('glowstone') && soulIds.includes('sea_lantern'));
    assert.equal(soul.find((x) => x.id === 'lantern').safety, 'caution');

    for (const [a, b] of [['torch', 'soul_torch'], ['wall_torch', 'soul_wall_torch'], ['campfire', 'soul_campfire']]) {
      const ra = recommendReplacements(a, { mode: 'redstone', limit: 20 });
      const rb = recommendReplacements(b, { mode: 'redstone', limit: 20 });
      const hitA = ra.find((x) => x.id === b);
      const hitB = rb.find((x) => x.id === a);
      assert.ok(hitA && hitA.safety === 'caution', `${a}→${b} 应为 caution`);
      assert.ok(hitB && hitB.safety === 'caution', `${b}→${a} 应为 caution`);
    }
  });

  it('aesthetic 模式 lantern 也不再只剩 1 条，且 soul 配对为 caution', () => {
    const list = recommendReplacements('lantern', { mode: 'aesthetic', limit: 20 });
    assert.ok(list.length >= 2, 'aesthetic lantern 应有多条推荐');
    const soul = list.find((x) => x.id === 'soul_lantern');
    assert.ok(soul, 'aesthetic lantern 仍应推荐 soul_lantern');
    assert.equal(soul.safety, 'caution');
    assert.ok(list.some((x) => x.id === 'glowstone' || x.id === 'sea_lantern'), 'aesthetic 应保留同 pattern 光源推荐');
  });
});

describe('Phase 7 · block-recommender · 冰类可被活塞推动（Java 版机制）', () => {
  it('ice / packed_ice / blue_ice 的 movable 为 true（非止推块），且 redstoneNote 说明可推动', () => {
    for (const id of ['ice', 'packed_ice', 'blue_ice']) {
      const c = classifyBlockProperties(id);
      assert.equal(c.propertyGroup, 'ice', `${id} 应为 ice 组`);
      assert.equal(c.movable, true, `${id} 在 Java 版可被活塞推动`);
      assert.equal(c.conductive, false);
      assert.equal(c.transparent, true);
      assert.ok(/推动/.test(c.redstoneNote), `${id} redstoneNote 应说明可被推动`);
      assert.ok(/滑/.test(c.redstoneNote), `${id} redstoneNote 应说明滑度`);
    }
    assert.equal(PROPERTY_GROUPS.ice.movable, true, 'PROPERTY_GROUPS.ice.movable 应为 true');
    assert.ok(/推动/.test(PROPERTY_GROUPS.ice.note));
  });
});
