/**
 * BlockForge Studio · 智能高对比色模块测试（highlight-colors.js）
 * ---------------------------------------------------------------------------
 * 覆盖契约：
 *   - HIGHLIGHT_PRESETS：12 个合法小写 #rrggbb、互不重复
 *   - normalizeHexColor：合法/简写/空白/大小写/非法回退
 *   - hexToRgb01：合法 → [0..1] 浮点；非法回退电光青
 *   - colorDistance：同色为 0、互补色显著大于相近色、对称性
 *   - pickContrastColor：灰白（平滑石头）/红（红砖）/绿（绿宝石）/蓝（青金石）块
 *     均返回高对比且非同色系颜色；连续分配 12+ 种材质互不重复；超出预设后动态生成不重复新色
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HIGHLIGHT_PRESETS,
  normalizeHexColor,
  hexToRgb01,
  colorDistance,
  pickContrastColor,
  hexToLabColor,
} from '../public/modules/highlight-colors.js';
import { VoxelWorldEngine } from '../public/engine/voxel-renderer.js';
import { BLOCKS } from '../public/modules/blocks.js';

/** 被测方块主色（取自 blocks.js 真实方块色） */
const BLOCK_COLORS = {
  smoothStone: '#9d9d9f', // 平滑石头（灰白）
  stone: '#8a8a8e', // 石头
  stoneBricks: '#7e7e82', // 石砖
  obsidian: '#140d1c', // 黑曜石（深黑）
  quartz: '#ebe6dc', // 石英块（亮白）
  bricks: '#9c4e3d', // 红砖块（红）
  emerald: '#2fd36a', // 绿宝石块（绿）
  lapis: '#1f4fa8', // 青金石块（蓝）
  gold: '#f6d13a', // 金块（黄）
  redstone: '#b3261e', // 红石块（红）
  diamond: '#4fe0e0', // 钻石块（青）
  oakPlanks: '#b8945a', // 橡木木板（棕橙）
  iron: '#dcdcdc', // 铁块（浅灰）
};

const HEX6 = /^#[0-9a-f]{6}$/;

/** 色相角差（两颜色 Lab 色相角的最小夹角，0~180） */
function hueGap(a, b) {
  let d = Math.abs(hexToLabColor(a).h - hexToLabColor(b).h);
  if (d > 180) d = 360 - d;
  return d;
}

test('HIGHLIGHT_PRESETS：12 个合法小写 hex 且互不重复', () => {
  assert.ok(Array.isArray(HIGHLIGHT_PRESETS));
  assert.ok(HIGHLIGHT_PRESETS.length >= 10 && HIGHLIGHT_PRESETS.length <= 12, `预设数量应为 10~12，实际 ${HIGHLIGHT_PRESETS.length}`);
  for (const c of HIGHLIGHT_PRESETS) assert.match(c, HEX6, `非法预设色 ${c}`);
  assert.equal(new Set(HIGHLIGHT_PRESETS).size, HIGHLIGHT_PRESETS.length, '预设色存在重复');
});

test('normalizeHexColor：支持 #rgb / #rrggbb / 空白 / 大小写，非法回退 fallback', () => {
  // 合法 6 位
  assert.equal(normalizeHexColor('#00e5ff'), '#00e5ff');
  assert.equal(normalizeHexColor('#00E5FF'), '#00e5ff');
  assert.equal(normalizeHexColor('  #FF2D78  '), '#ff2d78');
  // 合法 3 位简写展开
  assert.equal(normalizeHexColor('#abc'), '#aabbcc');
  assert.equal(normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(normalizeHexColor(' #f0a '), '#ff00aa');
  // 非法 → 默认 fallback（电光青）
  assert.equal(normalizeHexColor(''), '#00e5ff');
  assert.equal(normalizeHexColor('not-a-color'), '#00e5ff');
  assert.equal(normalizeHexColor('#12'), '#00e5ff');
  assert.equal(normalizeHexColor('#12345'), '#00e5ff');
  assert.equal(normalizeHexColor('#1234567'), '#00e5ff');
  assert.equal(normalizeHexColor('#gggggg'), '#00e5ff');
  assert.equal(normalizeHexColor(null), '#00e5ff');
  assert.equal(normalizeHexColor(undefined), '#00e5ff');
  assert.equal(normalizeHexColor(123456), '#00e5ff');
  // 自定义 fallback（同样会被规范化）
  assert.equal(normalizeHexColor('bad', '#FF9F0A'), '#ff9f0a');
  assert.equal(normalizeHexColor('bad', '#abc'), '#aabbcc');
  assert.equal(normalizeHexColor('bad', 'also-bad'), '#00e5ff');
});

test('hexToRgb01：合法返回 0..1 浮点，非法回退 [0, 0.898, 1.0]', () => {
  const cyan = hexToRgb01('#00e5ff');
  assert.deepEqual(cyan.map((v) => Number(v.toFixed(3))), [0, 0.898, 1]);
  for (const v of cyan) assert.ok(v >= 0 && v <= 1, `通道越界 ${v}`);

  assert.deepEqual(hexToRgb01('#ff0000'), [1, 0, 0]);
  assert.deepEqual(hexToRgb01('#00ff00'), [0, 1, 0]);
  assert.deepEqual(hexToRgb01('#0000ff'), [0, 0, 1]);
  assert.deepEqual(hexToRgb01('#fff'), [1, 1, 1]);
  assert.deepEqual(hexToRgb01('#000'), [0, 0, 0]);

  // 非法回退电光青 [0, 0.898..., 1]
  for (const bad of ['', 'nope', '#gggggg', null, undefined, 42]) {
    const fb = hexToRgb01(bad);
    assert.equal(fb.length, 3);
    assert.deepEqual(fb.map((v) => Number(v.toFixed(3))), [0, 0.898, 1], `非法输入 ${String(bad)} 应回退电光青`);
  }
});

test('colorDistance：同色为 0、对称、互补色显著大于相近色、支持简写', () => {
  assert.equal(colorDistance('#ff2d78', '#ff2d78'), 0);
  assert.equal(colorDistance('#ABC', '#aabbcc'), 0, '简写与全写应视为同色');
  assert.equal(colorDistance('#000000', '#000000'), 0);

  // 对称
  assert.equal(colorDistance('#ff2d78', '#76ff03'), colorDistance('#76ff03', '#ff2d78'));

  // 相近色（同色系小幅偏移）显著小于互补色
  const nearSameHue = colorDistance('#ff2d78', '#ff6ec7'); // 同属红/品红
  const nearLight = colorDistance('#ff2d78', '#ff453a'); // 同属红
  const complement = colorDistance('#ff2d78', '#30d158'); // 品红 vs 绿（互补）
  assert.ok(complement > 100, `互补色差应显著，实际 ${complement}`);
  assert.ok(complement > nearSameHue * 2.5, `互补(${complement.toFixed(1)}) 应远大于相近色(${nearSameHue.toFixed(1)})`);
  assert.ok(complement > nearLight * 2.5, `互补(${complement.toFixed(1)}) 应远大于相近色(${nearLight.toFixed(1)})`);

  // 灰白 vs 高饱和亮色 明显大于 灰白 vs 灰白
  const gray = colorDistance('#9d9d9f', '#8a8a8e');
  const grayToVivid = colorDistance('#9d9d9f', '#76ff03');
  assert.ok(grayToVivid > 80 && grayToVivid > gray * 5);
});

test('pickContrastColor：灰白块（平滑石头）返回高对比高饱和亮色', () => {
  const pick = pickContrastColor(BLOCK_COLORS.smoothStone, []);
  assert.match(pick, HEX6);
  assert.ok(HIGHLIGHT_PRESETS.includes(pick), '首次应从预设中挑选');
  assert.ok(colorDistance(BLOCK_COLORS.smoothStone, pick) > 80, `与平滑石头色差应很高，实际 ${colorDistance(BLOCK_COLORS.smoothStone, pick).toFixed(1)}`);
  const lab = hexToLabColor(pick);
  assert.ok(lab.C > 40, `灰白块的高亮色应为高饱和色，实际 C*=${lab.C.toFixed(1)}`);
  // 同色系灰白/浅色不应被选中
  assert.notEqual(pick, BLOCK_COLORS.smoothStone);
  assert.ok(hueGap(pick, BLOCK_COLORS.smoothStone) > 15 || lab.C > 60, '不能与灰白方块同色系');
});

test('pickContrastColor：红块（红砖）返回非同色系高对比色', () => {
  const block = BLOCK_COLORS.bricks;
  const pick = pickContrastColor(block, []);
  assert.match(pick, HEX6);
  assert.ok(colorDistance(block, pick) > 80, `与红砖块色差应很高，实际 ${colorDistance(block, pick).toFixed(1)}`);
  // 不能落入同色系（色相角差 < 50°）的红/橙/粉候选
  const gap = hueGap(block, pick);
  assert.ok(gap >= 50, `红块高亮色不应同色系，色相角差仅 ${gap.toFixed(1)}° (pick=${pick})`);
  // 红砖（CIE h≈39°）的对比区间应落在青/绿/蓝紫系（角差 ≥ 85°）
  assert.ok(gap >= 85, `应显著偏离红/橙色系，实际角差 ${gap.toFixed(1)}° (pick=${pick})`);
});

test('pickContrastColor：绿块（绿宝石）返回非同色系高对比色（紫色系优先）', () => {
  const block = BLOCK_COLORS.emerald;
  const pick = pickContrastColor(block, []);
  assert.match(pick, HEX6);
  const d = colorDistance(block, pick);
  assert.ok(d > 100, `与绿宝石块色差应很高，实际 ${d.toFixed(1)}`);
  const gap = hueGap(block, pick);
  assert.ok(gap >= 100, `绿块高亮色应接近互补色系，实际角差 ${gap.toFixed(1)}° (pick=${pick})`);
  // 不能选与绿宝石相近的绿色/青柠预设
  assert.ok(!['#76ff03', '#30d158', '#00f5d4'].includes(pick), `绿块不应选同色系 ${pick}`);
});

test('pickContrastColor：蓝块（青金石）返回非同色系高对比色', () => {
  const block = BLOCK_COLORS.lapis;
  const pick = pickContrastColor(block, []);
  assert.match(pick, HEX6);
  const d = colorDistance(block, pick);
  assert.ok(d > 100, `与青金石块色差应很高，实际 ${d.toFixed(1)}`);
  const gap = hueGap(block, pick);
  assert.ok(gap >= 90, `蓝块高亮色应偏离蓝色系，实际角差 ${gap.toFixed(1)}° (pick=${pick})`);
  // 不能选天蓝/电光青/紫罗兰这类蓝紫邻近色
  assert.ok(!['#2997ff', '#bf5af2'].includes(pick), `蓝块不应选邻近蓝色系 ${pick}`);
});

test('pickContrastColor：深黑/亮白/金块/钻石块均返回显著高对比色', () => {
  const checks = [
    ['obsidian', BLOCK_COLORS.obsidian, 60],
    ['quartz', BLOCK_COLORS.quartz, 80],
    ['gold', BLOCK_COLORS.gold, 80],
    ['redstone', BLOCK_COLORS.redstone, 80],
    ['diamond', BLOCK_COLORS.diamond, 80],
    ['oakPlanks', BLOCK_COLORS.oakPlanks, 70],
    ['iron', BLOCK_COLORS.iron, 80],
    ['stone', BLOCK_COLORS.stone, 80],
    ['stoneBricks', BLOCK_COLORS.stoneBricks, 80],
  ];
  for (const [name, color, minDist] of checks) {
    const pick = pickContrastColor(color, []);
    const d = colorDistance(color, pick);
    assert.match(pick, HEX6, `${name} 返回非法 hex ${pick}`);
    assert.ok(d >= minDist, `${name}(${color}) -> ${pick} 色差 ${d.toFixed(1)} < ${minDist}`);
  }
  // 金块（黄）的互补色应落在蓝紫区间
  const goldPick = pickContrastColor(BLOCK_COLORS.gold, []);
  const goldGap = hueGap(BLOCK_COLORS.gold, goldPick);
  assert.ok(goldGap >= 90, `金块应选蓝紫互补色，实际角差 ${goldGap.toFixed(1)}° (${goldPick})`);
  // 钻石块（青）的互补色应落在红/橙区间
  const diaPick = pickContrastColor(BLOCK_COLORS.diamond, []);
  const diaGap = hueGap(BLOCK_COLORS.diamond, diaPick);
  assert.ok(diaGap >= 80, `钻石块应选红/橙互补色，实际角差 ${diaGap.toFixed(1)}° (${diaPick})`);
});

test('pickContrastColor：非法/缺省方块色也能返回合法预设色', () => {
  for (const bad of [undefined, null, '', 'not-a-color', '#12']) {
    const pick = pickContrastColor(bad, []);
    assert.match(pick, HEX6);
    assert.ok(HIGHLIGHT_PRESETS.includes(pick));
  }
});

test('pickContrastColor：连续为 12 种材质分配，互不重复（覆盖全部预设）', () => {
  const order = [
    'smoothStone', 'bricks', 'emerald', 'lapis', 'gold', 'redstone',
    'diamond', 'obsidian', 'quartz', 'oakPlanks', 'iron', 'stoneBricks',
  ];
  const used = [];
  for (const name of order) {
    const pick = pickContrastColor(BLOCK_COLORS[name], used);
    assert.match(pick, HEX6);
    assert.ok(!used.includes(pick), `第 ${used.length + 1} 个材质 ${name} 与已用色重复：${pick}`);
    // 与每个已用色都要有明显区分（ΔE ≥ 25）
    for (const prev of used) {
      const d = colorDistance(pick, prev);
      assert.ok(d >= 25, `${name} 的高亮色 ${pick} 与已用色 ${prev} 区分不足（ΔE=${d.toFixed(1)}）`);
    }
    used.push(pick);
  }
  assert.equal(used.length, 12);
  assert.equal(new Set(used).size, 12);
  // 12 个预设应全部用满且各一次
  assert.deepEqual([...used].sort(), [...HIGHLIGHT_PRESETS].sort());
});

test('pickContrastColor：已用色精确过滤（大小写无关），且不因大小写重复', () => {
  const used = ['#76FF03', '#76ff03', '#00e5ff'];
  const pick = pickContrastColor(BLOCK_COLORS.smoothStone, used);
  assert.notEqual(pick.toLowerCase(), '#76ff03');
  assert.notEqual(pick.toLowerCase(), '#00e5ff');
  assert.match(pick, HEX6);
});

test('pickContrastColor：超过 12 个预设后通过黄金角动态生成新色且不重复（15+ 个）', () => {
  const used = [];
  // 连续为同一个灰白方块分配 20 次，模拟 20 种材质都用同一主色
  for (let i = 0; i < 20; i++) {
    const pick = pickContrastColor(BLOCK_COLORS.smoothStone, used);
    assert.match(pick, HEX6, `第 ${i + 1} 次生成非法色 ${pick}`);
    assert.ok(!used.includes(pick), `第 ${i + 1} 次生成重复色 ${pick}`);
    used.push(pick);
  }
  assert.equal(new Set(used).size, 20);
  // 前 12 个（预设耗尽前）必须是预设色
  assert.deepEqual([...used.slice(0, 12)].sort(), [...HIGHLIGHT_PRESETS].sort());
  // 第 13 个起为动态生成色，且不在预设中
  const dynamic = used.slice(12);
  assert.ok(dynamic.length >= 8, '应至少动态生成 8 个新色');
  for (const c of dynamic) {
    assert.ok(!HIGHLIGHT_PRESETS.includes(c), `动态色 ${c} 不应与预设重复`);
  }
  // 动态色之间两两仍有可感知区分（ΔE ≥ 18）
  for (let i = 0; i < dynamic.length; i++) {
    for (let j = i + 1; j < dynamic.length; j++) {
      const d = colorDistance(dynamic[i], dynamic[j]);
      assert.ok(d >= 18, `动态色 ${dynamic[i]} 与 ${dynamic[j]} 区分不足（ΔE=${d.toFixed(1)}）`);
    }
  }
});

test('pickContrastColor：多材质 >12（15 种不同方块）连续分配同样不重复', () => {
  const blocks = [
    '#9d9d9f', '#9c4e3d', '#2fd36a', '#1f4fa8', '#f6d13a', '#b3261e',
    '#4fe0e0', '#140d1c', '#ebe6dc', '#b8945a', '#dcdcdc', '#7e7e82',
    '#8d6e63', '#e8b57c', '#3d6f99',
  ];
  const used = [];
  for (const col of blocks) {
    const pick = pickContrastColor(col, used);
    assert.match(pick, HEX6);
    assert.ok(!used.includes(pick), `重复色：${pick}`);
    used.push(pick);
  }
  assert.equal(new Set(used).size, 15);
  assert.ok(used.slice(12).every((c) => !HIGHLIGHT_PRESETS.includes(c)), '第 13+ 个应为动态生成色');
});

test('pickContrastColor：传入全部预设色作为 usedColors 时必定动态生成', () => {
  const pick = pickContrastColor(BLOCK_COLORS.smoothStone, [...HIGHLIGHT_PRESETS]);
  assert.match(pick, HEX6);
  assert.ok(!HIGHLIGHT_PRESETS.includes(pick), `应动态生成新色，实际 ${pick}`);
});

// ---------------------------------------------------------------------------
// R2 回归测试：配色近撞（R2a）· 单预设剩余对比下限（R2b）· 极端 usedColors 兜底（R2c）
// ---------------------------------------------------------------------------

test('R2a：灰色方块连续 40 次分配，两两 ΔE ≥ 10 且第 27 色不与更早的色近撞', () => {
  const used = [];
  for (let i = 0; i < 40; i++) {
    const pick = pickContrastColor(BLOCK_COLORS.smoothStone, used);
    assert.match(pick, HEX6, `第 ${i + 1} 次返回非法色 ${pick}`);
    assert.ok(!used.includes(pick), `第 ${i + 1} 次重复色 ${pick}`);
    used.push(pick);
  }
  assert.equal(new Set(used).size, 40);
  // 全局两两最小 ΔE：旧实现第 27 色最近仅 7.73；现在任意两色 ≥ 10
  let minAll = Infinity;
  let pairAll = '';
  for (let i = 0; i < used.length; i++) {
    for (let j = i + 1; j < used.length; j++) {
      const d = colorDistance(used[i], used[j]);
      if (d < minAll) { minAll = d; pairAll = `${used[i]} / ${used[j]}`; }
    }
  }
  assert.ok(minAll >= 10, `40 色两两最小 ΔE=${minAll.toFixed(2)} < 10（${pairAll}）`);
  // 前 27 个（12 预设 + 15 动态）尤其要拉开：旧实现第 27 色 7.73 → 现在 ≥ 12
  let min27 = Infinity;
  let pair27 = '';
  for (let i = 0; i < 27; i++) {
    for (let j = i + 1; j < 27; j++) {
      const d = colorDistance(used[i], used[j]);
      if (d < min27) { min27 = d; pair27 = `${used[i]} / ${used[j]}`; }
    }
  }
  assert.ok(min27 >= 12, `27 色两两最小 ΔE=${min27.toFixed(2)} < 12（${pair27}）`);
  // 前 12 个仍是预设色
  assert.deepEqual([...used.slice(0, 12)].sort(), [...HIGHLIGHT_PRESETS].sort());
  // 第 13 个起为动态生成色，不在预设中
  for (const c of used.slice(12)) assert.ok(!HIGHLIGHT_PRESETS.includes(c), `动态色 ${c} 不应与预设重复`);
});

test('R2b：仅剩 1 个未用预设且与方块主色相同 → 淘汰该预设，改用动态高对比色', () => {
  // 逐个把「唯一剩余预设」设成与方块主色相同（ΔE=0），旧实现会返回该色导致完全看不清
  for (const near of HIGHLIGHT_PRESETS) {
    const usedPresets = HIGHLIGHT_PRESETS.filter((p) => p !== near);
    const pick = pickContrastColor(near, usedPresets);
    assert.match(pick, HEX6, `方块色 ${near} 返回非法色 ${pick}`);
    assert.ok(!usedPresets.includes(pick), `方块色 ${near} 返回了已用预设 ${pick}`);
    const d = colorDistance(near, pick);
    assert.ok(d >= 25, `方块色 ${near} 的高亮色 ${pick} 对比不足（ΔE=${d.toFixed(1)} < 25）`);
    assert.ok(!HIGHLIGHT_PRESETS.includes(pick), `应改用动态色而不是剩余预设，实际 ${pick}`);
  }
  // 单点对照：方块色=电光青，已用=其余 11 个预设 → 不得返回电光青
  const onlyCyan = HIGHLIGHT_PRESETS.filter((p) => p !== '#00e5ff');
  const pick = pickContrastColor('#00e5ff', onlyCyan);
  assert.notEqual(pick, '#00e5ff');
  assert.ok(colorDistance('#00e5ff', pick) >= 25);
});

test('R2c：极端 usedColors（1840 个 + 全部预设）仍返回不在已用集合中的合法 hex', () => {
  // 构造 1840 个「看似用尽」的 usedColors
  const big = [];
  for (let i = 0; i < 1840; i++) {
    big.push(`#${((Math.imul(i, 2654435761) >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`);
  }
  const usedSet = new Set(big);
  for (const list of [big, [...HIGHLIGHT_PRESETS, ...big]]) {
    const set = new Set(list.map((c) => normalizeHexColor(c)));
    const pick = pickContrastColor(BLOCK_COLORS.smoothStone, list);
    assert.match(pick, HEX6, `极端 used 下返回非法色 ${pick}`);
    assert.ok(!set.has(pick), `极端 used 下返回了已用色 ${pick}`);
    assert.notEqual(pick, '#00e5ff', '不得退化为 DEFAULT_FALLBACK（若它已被占用）');
  }
  // 即使 DEFAULT_FALLBACK 本身也在 usedColors 中，也不得重复返回它
  const withFallback = [...HIGHLIGHT_PRESETS, '#00e5ff', ...big];
  const pick2 = pickContrastColor(BLOCK_COLORS.smoothStone, withFallback);
  assert.notEqual(pick2, '#00e5ff');
  assert.ok(!withFallback.includes(pick2));
  // 规模合理的调用不应被拖慢（< 2s）
  const t0 = performance.now();
  pickContrastColor(BLOCK_COLORS.smoothStone, big);
  assert.ok(performance.now() - t0 < 2000, '极端 usedColors 调用耗时异常');
});

test('R3：非法 usedColors 项被丢弃，不占用颜色，也不影响结果', () => {
  const pick = pickContrastColor(BLOCK_COLORS.smoothStone, ['#zzz', 'not-a-color', '', '   ', null, 42, undefined]);
  assert.match(pick, HEX6);
  // 非法项被丢弃后，等价于空 usedColors → 应命中某个预设
  assert.ok(HIGHLIGHT_PRESETS.includes(pick), `非法 used 不应占用颜色，实际 ${pick}`);
  assert.equal(pick, pickContrastColor(BLOCK_COLORS.smoothStone, []));
});

test('R3：normalizeHexColor 严格模式（fallback=""）非法输入返回空串', () => {
  assert.equal(normalizeHexColor('bad', ''), '');
  assert.equal(normalizeHexColor('', ''), '');
  assert.equal(normalizeHexColor(null, ''), '');
  assert.equal(normalizeHexColor('#abc', ''), '#aabbcc');
  // 默认 fallback 行为保持不变
  assert.equal(normalizeHexColor('bad'), '#00e5ff');
});

// ---------------------------------------------------------------------------
// R1 回归测试：引擎单材质改色 / 选择状态去重 / ID 规范化对齐
// （不需要 WebGL 上下文：用 Object.create(prototype) 构造最小引擎实例）
// ---------------------------------------------------------------------------

function makeMinimalEngine() {
  const r = Object.create(VoxelWorldEngine.prototype);
  r.entities = [{ id: 'armor_stand' }, { id: 'armor_stand' }, { id: 'armor_stand' }];
  r.highlights = new Map();
  r.selectedEntityIndex = -1;
  r.selectedBlockPos = null;
  r.selectedEntityType = null;
  r.meshDirty = false;
  r.needsRender = false;
  r.blockMap = {
    smooth_stone: { id: 'smooth_stone', color: '#9d9d9f' },
    stone_bricks: { id: 'stone_bricks', color: '#7e7e82' },
  };
  return r;
}

test('R1.1：setHighlightColor 只原地改色，不重建 Map；同色/未知 id 提前返回且不置脏', () => {
  const r = makeMinimalEngine();
  r.setHighlights({ smooth_stone: '#ff2d78', stone_bricks: '#76ff03' });
  const mapRef = r.highlights;
  r.meshDirty = false; r.needsRender = false;

  // 改色：原地更新，不重建 Map，其他高亮项不动，置脏一次
  const changed = r.setHighlightColor('smooth_stone', '#00E5FF');
  assert.equal(changed, true);
  assert.equal(r.highlights, mapRef, '不应重建 Map 引用');
  assert.deepEqual(r.getHighlights(), [
    { block: 'smooth_stone', color: '#00e5ff' },
    { block: 'stone_bricks', color: '#76ff03' },
  ]);
  assert.equal(r.meshDirty, true);
  assert.equal(r.needsRender, true);

  // 同色（大小写不同也算同色）：提前返回，不置脏
  r.meshDirty = false; r.needsRender = false;
  assert.equal(r.setHighlightColor('smooth_stone', '#00e5ff'), false);
  assert.equal(r.setHighlightColor('smooth_stone', '#00E5FF'), false);
  assert.equal(r.meshDirty, false);
  assert.equal(r.needsRender, false);

  // 未高亮的 blockId：不改动集合
  r.meshDirty = false; r.needsRender = false;
  assert.equal(r.setHighlightColor('bricks', '#ff9f0a'), false);
  assert.equal(r.meshDirty, false);
  assert.deepEqual(r.getHighlights().map((h) => h.block), ['smooth_stone', 'stone_bricks']);
});

test('R1.2：setSelectedEntityIndex / setSelectedBlockPos 值未变时提前返回，不置脏', () => {
  const r = makeMinimalEngine();
  // 实体索引：-1 → 1 变；1 → 1 不变；1 → 越界(99) 归 -1 变；再 99 仍 -1 不变
  r.setSelectedEntityIndex(1);
  assert.equal(r.selectedEntityIndex, 1);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false; r.needsRender = false;
  r.setSelectedEntityIndex(1);
  assert.equal(r.meshDirty, false);
  assert.equal(r.needsRender, false);
  r.setSelectedEntityIndex(0);
  assert.equal(r.selectedEntityIndex, 0);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false;
  r.setSelectedEntityIndex(99);
  assert.equal(r.selectedEntityIndex, -1);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false; r.needsRender = false;
  r.setSelectedEntityIndex(99); // clamped 仍是 -1 → 不变
  assert.equal(r.selectedEntityIndex, -1);
  assert.equal(r.meshDirty, false);
  assert.equal(r.needsRender, false);

  // 方块坐标：同一个坐标（含小数舍入后相同）不置脏
  r.setSelectedBlockPos([1, 2, 3]);
  assert.deepEqual(r.selectedBlockPos, [1, 2, 3]);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false; r.needsRender = false;
  r.setSelectedBlockPos([1, 2, 3]);
  assert.equal(r.meshDirty, false);
  r.setSelectedBlockPos([1.2, 2.4, 3.4]);
  assert.equal(r.meshDirty, false);
  r.setSelectedBlockPos([5, 2, 3]);
  assert.deepEqual(r.selectedBlockPos, [5, 2, 3]);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false;
  r.setSelectedBlockPos(null);
  assert.equal(r.selectedBlockPos, null);
  assert.equal(r.meshDirty, true);
  r.meshDirty = false;
  r.setSelectedBlockPos(null);
  assert.equal(r.meshDirty, false);
});

test('R1.3：_normalizeId 与 blocks.js 的 normalizeBlockId 行为对齐', () => {
  const r = makeMinimalEngine();
  const cases = [
    ['minecraft:', 'stone'],
    ['minecraft:   ', 'stone'],
    ['   ', 'stone'],
    ['', 'stone'],
    [null, 'stone'],
    [undefined, 'stone'],
    [42, 'stone'],
    ['minecraft:stone', 'stone'],
    [' minecraft:smooth_stone ', 'smooth_stone'],
    ['mod:block', 'mod:block'],
    ['stone_bricks', 'stone_bricks'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(r._normalizeId(input), expected, `_normalizeId(${JSON.stringify(input)})`);
  }
});

test('R3：setHighlightBlock 重复选中同一方块时配色稳定、不重复置脏', () => {
  const r = makeMinimalEngine();
  r.setHighlightBlock('smooth_stone');
  const first = r.getHighlights();
  assert.equal(first.length, 1);
  assert.equal(first[0].block, 'smooth_stone');
  r.meshDirty = false; r.needsRender = false;
  r.setHighlightBlock('smooth_stone');
  assert.deepEqual(r.getHighlights(), first, '重复选择同一方块不得变色');
  assert.equal(r.meshDirty, false, '重复选择同一方块不得脏');
  assert.equal(r.needsRender, false);
  // 显式指定颜色仍可改
  r.setHighlightBlock('smooth_stone', '#123456');
  assert.deepEqual(r.getHighlights(), [{ block: 'smooth_stone', color: '#123456' }]);
  // 清空
  r.setHighlightBlock(null);
  assert.deepEqual(r.getHighlights(), []);
});

test('R1.4：setHighlights 相同内容提前返回不置脏；setHighlights 缺省 color 自动挑对比色', () => {
  const r = makeMinimalEngine();
  r.setHighlights({ smooth_stone: '#ff2d78' });
  r.meshDirty = false; r.needsRender = false;
  r.setHighlights({ smooth_stone: '#FF2D78' }); // 规范化后相同
  assert.equal(r.meshDirty, false);
  assert.equal(r.needsRender, false);
  r.setHighlights(new Map([['smooth_stone', '#ff2d78']]));
  assert.equal(r.meshDirty, false);
  // 缺省 color → 自动挑与方块主色对比的高饱和色，且不与已用色冲突
  r.setHighlights([{ block: 'smooth_stone' }, { block: 'stone_bricks' }]);
  const list = r.getHighlights();
  assert.equal(list.length, 2);
  for (const { block, color } of list) {
    assert.match(color, HEX6);
    assert.ok(HIGHLIGHT_PRESETS.includes(color), `${block} 自动色应为预设高饱和色，实际 ${color}`);
  }
  assert.notEqual(list[0].color, list[1].color);
});
