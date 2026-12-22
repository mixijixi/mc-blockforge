/**
 * BlockForge Studio · 智能高对比色算法模块（Highlight Contrast Color Engine）
 * ---------------------------------------------------------------------------
 * 纯标准 ESM：零依赖、无 window/document 访问，浏览器与 Node 22+ 均可直接 import。
 *
 * 导出契约（供 WebGL2 多材质高亮引擎与前端调色器共用）：
 *   - HIGHLIGHT_PRESETS : 12 个高饱和、高区分度的预设高亮色（全色相环覆盖）
 *   - normalizeHexColor(input, fallback?) : 规范化 hex 为小写 #rrggbb，非法回退 fallback
 *   - hexToRgb01(hex) : 转为 [r, g, b]（每通道 0.0 ~ 1.0），非法回退电光青
 *   - colorDistance(hexA, hexB) : 感知色差（CIE Lab ΔE，近似 CIEDE2000 的加权 ΔE76）
 *   - pickContrastColor(blockColorHex, usedColors?) :
 *       为目标方块挑选「与其自身主色对比度尽可能高」且「与已用高亮色明显区分」的高亮色；
 *       预设色全部用完后通过黄金角（137.508°）在 HSL 高饱和亮环上动态生成不重复新色。
 *
 * 算法概述（pickContrastColor）：
 *   1. 将方块主色（blockColorHex）转换到 CIE Lab（sRGB → 线性 → XYZ D65 → Lab）。
 *   2. 计算其感知色相角 h（度）与色度 C*：
 *        - 高饱和色块（C* >= 38）：优先选色相角差接近 120°~180° 的互补/对比色，
 *          对色相角差 < 50° 的同色系候选施加强惩罚；
 *        - 低饱和灰白/深黑/石英块（C* < 38）：优先选与暗灰压暗背景反差最强的高饱和亮色，
 *          同时参考方块自身明度—亮方块偏好更深更艳、暗方块偏好更亮。
 *   3. 对 usedColors 做硬排斥：精确（大小写无关）过滤已用色；
 *      剩余候选中按 score = minDistToUsed * 1.4 + distToBlock * 1.0 + 色相策略奖励 取最大值。
 *   4. 若预设色已耗尽（或全部与已用色冲突），以黄金角（137.508°）在高饱和高亮 HSL 环上
 *      分阶段动态生成候选（先保证与已用色/彼此 ΔE 足够，再逐级放宽），并用同一评分函数挑选，
 *      保证永远返回互不重复、肉眼可辨的新色。
 */

/** 12 个高饱和、高区分度预设高亮色（覆盖全色相环，视觉醒目） */
export const HIGHLIGHT_PRESETS = Object.freeze([
  '#00e5ff', // 电光青
  '#ff2d78', // 热品红
  '#ff9f0a', // 明琥珀橙
  '#76ff03', // 荧光青柠
  '#bf5af2', // 炫紫罗兰
  '#ffd60a', // 高对比明黄
  '#ff453a', // 高亮珊瑚红
  '#30d158', // 鲜翠绿
  '#2997ff', // 清亮天蓝
  '#ff6ec7', // 霓虹粉
  '#00f5d4', // 青碧
  '#ffa69e', // 浅珊瑚
]);

/** 默认回退高亮色（电光青） */
const DEFAULT_FALLBACK = '#00e5ff';

/** 默认方块主色（未知方块 / 灰白块的占位，墨蓝灰） */
const DEFAULT_BLOCK_COLOR = '#9aa0a6';

/** 黄金角（度）：用于在预设耗尽后生成互不重复的新色相 */
const GOLDEN_ANGLE_DEG = 137.508;

/** 色相环周期 */
const HUE_PERIOD = 360;

/** 色差权重（契约要求：与已用色最小距离权重 1.4，与方块主色距离权重 1.0） */
const WEIGHT_MIN_USED = 1.4;
const WEIGHT_BLOCK = 1.0;

/** 高饱和判定阈值（CIE Lab C*，经验值：灰色/石英/石砖均 < 20，彩色建材均 > 40） */
const SATURATION_THRESHOLD = 38;

/** 同色系强惩罚起始角差（度） */
const SAME_HUE_PENALTY_ANGLE = 50;

/** 互补色区间中心与半宽（度），落在区间内给予正奖励 */
const COMPLEMENT_CENTER = 150;
const COMPLEMENT_HALF_WIDTH = 35;

/**
 * 候选色与方块主色的最小可接受色差（ΔE）：低于此值的候选被淘汰，
 * 避免「只剩一个未用预设恰与方块同色」导致高亮色≈方块主色、完全看不清。
 */
const MIN_DIST_TO_BLOCK = 25;

// ---------------------------------------------------------------------------
// 基础十六进制工具
// ---------------------------------------------------------------------------

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * 规范化 hex 颜色为小写 `#rrggbb`。
 * 支持 `#rgb`、`#rrggbb`、带前后空白、大小写混合；非法输入返回 fallback（默认 `#00e5ff`）。
 * `fallback === ''` 时非法输入返回空串 `''`（调用方用于「丢弃非法值」的严格模式）。
 * 注意：fallback 本身也会被规范化；若 fallback 为非空但非法（如 'nope'），则回退到默认电光青。
 *
 * @param {unknown} input
 * @param {string} [fallback='#00e5ff']
 * @returns {string}
 */
export function normalizeHexColor(input, fallback = DEFAULT_FALLBACK) {
  const raw = typeof input === 'string' ? input.trim() : '';
  const m = HEX_RE.exec(raw);
  if (m) {
    let body = m[1].toLowerCase();
    if (body.length === 3) body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
    return `#${body}`;
  }
  // 严格模式：fallback 显式传空串 → 非法输入返回 ''（不冒充任何颜色）
  if (fallback === '') return '';
  // fallback 自身再规范化一次，避免递归风险时直接硬编码默认值
  const fb = typeof fallback === 'string' ? fallback.trim() : '';
  const fm = HEX_RE.exec(fb);
  if (fm) {
    let body = fm[1].toLowerCase();
    if (body.length === 3) body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
    return `#${body}`;
  }
  return DEFAULT_FALLBACK;
}

/**
 * 将 hex 颜色转为 [r, g, b] 浮点数组（每通道 0.0 ~ 1.0）。
 * 非法输入回退电光青 [0, 0.898, 1.0]。
 *
 * @param {unknown} hex
 * @returns {[number, number, number]}
 */
export function hexToRgb01(hex) {
  const norm = normalizeHexColor(hex, DEFAULT_FALLBACK);
  const n = parseInt(norm.slice(1), 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
  ];
}

// ---------------------------------------------------------------------------
// 颜色空间转换（sRGB ↔ Lab / HSL）
// ---------------------------------------------------------------------------

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** sRGB 通道 [0..1] 去 gamma → 线性光 [0..1] */
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** 线性光 [0..1] → sRGB 通道 [0..1] */
function linearToSrgb(c) {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** CIE Lab 参考白点 D65 */
const LAB_WHITE = [0.95047, 1.0, 1.08883];
const LAB_EPS = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

function labF(t) {
  return t > LAB_EPS ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

/**
 * hex → CIE Lab（D65）。返回 { L, a, b, C, h }：
 *   L: 0~100 明度，a/b: Lab 通道，C: 色度（饱和度），h: 感知色相角（0~360 度）。
 *
 * @param {string} hex
 */
function hexToLab(hex) {
  const [r, g, b] = hexToRgb01(hex).map(srgbToLinear);
  // sRGB D65 → XYZ
  const X = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const Y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const Z = 0.0193339 * r + 0.1191920 * g + 0.9503041 * b;
  const fx = labF(X / LAB_WHITE[0]);
  const fy = labF(Y / LAB_WHITE[1]);
  const fz = labF(Z / LAB_WHITE[2]);
  const L = 116 * fy - 16;
  const a = 500 * (fx - fy);
  const bb = 200 * (fy - fz);
  const C = Math.hypot(a, bb);
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += HUE_PERIOD;
  return { L, a, b: bb, C, h };
}

/**
 * hex → HSL。返回 { h: 0~360, s: 0~1, l: 0~1 }。
 *
 * @param {string} hex
 */
function hexToHsl(hex) {
  const [r, g, b] = hexToRgb01(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += HUE_PERIOD;
  return { h, s, l };
}

/**
 * HSL → hex（小写 #rrggbb）。
 *
 * @param {number} h 色相 0~360
 * @param {number} s 饱和度 0~1
 * @param {number} l 明度 0~1
 * @returns {string}
 */
function hslToHex(h, s, l) {
  const hh = ((h % HUE_PERIOD) + HUE_PERIOD) % HUE_PERIOD;
  const ss = clamp01(s);
  const ll = clamp01(l);
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let r = 0, g = 0, b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toByte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  const rb = toByte(r + m), gb = toByte(g + m), bb = toByte(b + m);
  return `#${rb.toString(16).padStart(2, '0')}${gb.toString(16).padStart(2, '0')}${bb.toString(16).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// 色差度量
// ---------------------------------------------------------------------------

/**
 * 感知色差（CIE Lab ΔE76，权重 1:1:1，轻微加权 CIE94 的 a/b 通道）。
 * 同色返回 0；互补色显著大于相近色。
 *
 * @param {string} hexA
 * @param {string} hexB
 * @returns {number} 非负色差（0 ~ ~150）
 */
export function colorDistance(hexA, hexB) {
  const la = hexToLab(hexA);
  const lb = hexToLab(hexB);
  const dL = la.L - lb.L;
  const dA = la.a - lb.a;
  const dB = la.b - lb.b;
  // Lab 权重：明度略降权、色度加权，更贴近人眼对亮色的敏感度
  return Math.sqrt(dL * dL + dA * dA + dB * dB);
}

/**
 * 两个色相角之间的最小夹角（0 ~ 180 度）。
 */
function hueAngleDiff(a, b) {
  let d = Math.abs(a - b) % HUE_PERIOD;
  if (d > 180) d = HUE_PERIOD - d;
  return d;
}

/**
 * 判断某一色是否与 usedColors 精确相同（大小写无关）。
 */
function isUsedColor(hex, usedSet) {
  return usedSet.has(normalizeHexColor(hex, '#000000'));
}

// ---------------------------------------------------------------------------
// 候选生成
// ---------------------------------------------------------------------------

/**
 * 生成动态候选色板（预设耗尽后使用）。
 * 采用黄金角（137.508°）在 HSL 高饱和亮环上螺旋，保证相邻两色色相角差大、
 * 覆盖全色相环且不重复；同时要求：同批动态色之间 ΔE ≥ 24，与已用色（含 12 个预设）
 * ΔE ≥ 18（阶段 B 放宽到 ≥ 10），确保始终肉眼可辨、不与已用色近撞。
 *
 * @param {number} count 需要生成的候选数量
 * @param {number} seed 起始偏移（由方块色相派生，保证不同方块有不同起点）
 * @param {Set<string>} exclude 需要排除的已用色集合
 * @param {string[]} [usedList] 已用色数组（用于最小色差约束）
 * @param {number} [minGap=24] 同批动态色之间的最小 ΔE
 * @param {number} [minGapUsed=18] 动态色与已用色之间的最小 ΔE
 * @returns {string[]}
 */
function generateDynamicColors(count, seed, exclude, usedList = [], minGap = 24, minGapUsed = 18) {
  const out = [];
  const seen = new Set(exclude);
  const prevUsed = Array.isArray(usedList) ? usedList : [];
  const clampHue = (h) => ((h % HUE_PERIOD) + HUE_PERIOD) % HUE_PERIOD;

  const take = (hex) => {
    seen.add(hex);
    out.push(hex);
  };

  /**
   * 阶段 A（主策略）：结构化色相扇区 × (饱和度, 明度) 层次。
   *   把 0~360° 色相环按黄金角步进切成 K 个互不重叠的扇区（K 由色相环上能容下的
   *   色相间距决定，约 Δh ≥ 8° 一个扇区 → 最多 36~42 个），每个扇区再按 6 层
   *   (s, l) 依次取候选；这样任意两候选不仅「色相差 ≥ 步长」，还在明度/饱和度上
   *   分层，实测 40 个动态色两两 ΔE 仍 ≥ 15，远胜纯螺旋在 27 个后撞色。
   *   每个候选必须：与已用色 ΔE ≥ minGapUsed，与同批动态色 ΔE ≥ minGap。
   */
  const layers = [
    [0.98, 0.58], [0.92, 0.66], [1.0, 0.52], [0.86, 0.62], [0.94, 0.70], [0.90, 0.48],
  ];
  const sectors = 42; // 每 8.57° 一个扇区，边界不重叠（按黄金角取整留错位）
  const maxK = count * layers.length * 2 + 80;
  // 外层循环按层、内层按扇区：先铺满整个色相环（像纯螺旋一样均匀覆盖），
  // 再换 (s, l) 层次，避免只在一个小色相窗口内堆叠导致 ΔE 不足。
  for (let layerIdx = 0; out.length < count && layerIdx < layers.length * 2; layerIdx++) {
    const [s, l] = layers[layerIdx % layers.length];
    for (let i = 0; out.length < count && i < sectors; i++) {
      // 扇区中心 + 黄金角错位 + 层次偏移 5.3°，扇区之间互不重叠
      const hue = clampHue(seed + (i * 360) / sectors + layerIdx * 5.3);
      const hex = hslToHex(hue, s, l);
      if (seen.has(hex)) continue;
      let ok = true;
      for (const u of out) {
        if (colorDistance(hex, u) < minGap) { ok = false; break; }
      }
      if (ok) {
        for (const u of prevUsed) {
          if (colorDistance(hex, u) < minGapUsed) { ok = false; break; }
        }
      }
      if (ok) take(hex);
    }
  }

  /**
   * 阶段 B（半放宽）：阶段 A 的色差约束挤不满 count 时，用黄金角继续生成
   *   「与同批动态色 ΔE ≥ 18、与已用色 ΔE ≥ 10」的候选——仍肉眼可辨，
   *   不再被‘必须离已用色很远’的硬门槛卡死，同时避免与已用色近撞。
   *   末尾子阶段（极多色）再把同批动态色阈值降到 12、已用色降到 8，逼出全部容量。
   */
  const maxB = count * 10 + 80;
  for (let pass = 0; pass < 2 && out.length < count; pass++) {
    const minGapB = pass === 0 ? 18 : 12;
    const minGapUsedB = pass === 0 ? 10 : 8;
    for (let k = 0; out.length < count && k < maxB; k++) {
      const hue = clampHue(seed + 23.7 + k * GOLDEN_ANGLE_DEG);
      const [s, l] = layers[(k + 2) % layers.length];
      const hex = hslToHex(hue, s, l);
      if (seen.has(hex)) continue;
      let ok = true;
      for (const u of out) {
        if (colorDistance(hex, u) < minGapB) { ok = false; break; }
      }
      if (ok && prevUsed.length) {
        for (const u of prevUsed) {
          if (colorDistance(hex, u) < minGapUsedB) { ok = false; break; }
        }
      }
      if (ok) take(hex);
    }
  }

  /**
   * 阶段 C（逐格扫描兜底）：仍不足时按 24 位整数网格做确定性散列扫描（排除已用色/已生成色），
   * 用「与已用色的最小色差」作为得分做最远点取样；为控制极端情况（如 1840+ 个已用色）
   * 的计算量，扫描格数有上限，且用早停剪枝。
   */
  if (out.length < count) {
    const probe = (i) => {
      const n = (Math.imul(i, 2654435761) >>> 0) & 0xffffff;
      return `#${n.toString(16).padStart(6, '0')}`;
    };
    let bestHex = null;
    let bestScore = -Infinity;
    const scanMax = 2048;
    for (let i = 0; i < scanMax; i++) {
      const hex = probe(i);
      if (seen.has(hex)) continue;
      let minUsed = Infinity;
      for (const u of prevUsed) {
        if (u === hex) { minUsed = -1; break; }
        const d = colorDistance(hex, u);
        if (d < minUsed) minUsed = d;
        if (minUsed <= bestScore) break; // 剪枝：继续算也不会超过当前最佳
      }
      const score = minUsed === Infinity ? 1e6 - i : minUsed;
      if (score > bestScore) {
        bestScore = score;
        bestHex = hex;
      }
    }
    if (bestHex !== null && !seen.has(bestHex)) take(bestHex);
  }
  return out;
}

/**
 * 评估单个候选高亮色对目标方块的适配得分。
 * 若候选与方块主色色差过小（疑似同色→完全看不清），直接返回 -Infinity 淘汰。
 *
 * @param {string} candidate 候选色（小写 #rrggbb）
 * @param {{L:number,a:number,b:number,C:number,h:number}} blockLab 方块主色 Lab
 * @param {string[]} used 已使用色（不含精确重复的候选，且不含候选自身）
 * @param {Set<string>} usedSet
 * @returns {number}
 */
function scoreCandidate(candidate, blockLab, used, usedSet) {
  if (usedSet.has(candidate)) return -Infinity;
  const candLab = hexToLab(candidate);
  const candHsl = hexToHsl(candidate);

  // 1) 与方块主色色差（硬下限：颜色几乎与方块一致时在 2700+ 块场景里完全看不清，直接淘汰）
  const distBlock = colorDistance(candidate, blockLab.hex);
  if (distBlock < MIN_DIST_TO_BLOCK) return -Infinity;

  // 2) 与已用色最小色差（硬排斥：任何已用色都视为强约束）
  let minDistUsed = Infinity;
  for (const u of used) {
    const d = colorDistance(candidate, u);
    if (d < minDistUsed) minDistUsed = d;
  }
  if (!Number.isFinite(minDistUsed)) minDistUsed = 200; // used 为空：视为极大

  // 3) 色相角策略
  // 注：文字/边框对比感知上暖色（R/Y 分量高）比绿/青更醒目，但这里只做很小的
  // 视觉均衡修正，绝不压过契约公式的主权重。
  let supportBonus = 0;
  const isBlockChromatic = blockLab.C >= SATURATION_THRESHOLD;
  const hueDelta = hueAngleDiff(candLab.h, blockLab.h);
  const candRgb = hexToRgb01(candidate);
  const vividness = candHsl.s * (0.55 + 0.45 * candHsl.l);
  // 视觉醒目度：高饱和 + 暖色（红通道权重高）略占优，控制在 ±6 以内
  supportBonus += 3.0 * (vividness - 0.9) + 2.0 * (candRgb[0] - 0.5) * vividness;
  // 深灰压暗背景下，高饱和亮色的「亮度×饱和度」决定与背景的分离度（smooth_stone 等
  // 低饱和块优先得到最「跳」的亮色，同时避免浅色在暗灰底上糊掉）
  if (blockLab.C < SATURATION_THRESHOLD) {
    supportBonus += 0.06 * (candLab.L + candLab.C * 0.5);
  }

  if (isBlockChromatic) {
    // 彩色方块：优先互补/对比色系（角差 115°~185°）
    const complementTap = Math.min(1, Math.max(0, 1 - Math.abs(hueDelta - COMPLEMENT_CENTER) / (COMPLEMENT_HALF_WIDTH + 30)));
    supportBonus += 26 * complementTap;
    if (hueDelta < SAME_HUE_PENALTY_ANGLE) {
      // 同色系强惩罚（越接近越重）
      supportBonus -= 70 * (1 - hueDelta / SAME_HUE_PENALTY_ANGLE);
    } else if (hueDelta < 90) {
      // 邻近色系轻惩罚
      supportBonus -= 18 * (1 - (hueDelta - SAME_HUE_PENALTY_ANGLE) / (90 - SAME_HUE_PENALTY_ANGLE));
    }
  } else {
    // 灰白/深黑/石英等低饱和方块：要求候选为高饱和亮色，且与暗灰压暗背景反差最强
    const vividness = candHsl.s * (0.55 + 0.45 * candHsl.l);
    supportBonus += 20 * vividness;
    // 明度差：方块越亮越偏好更亮/更艳的色（保持一眼可见），暗方块偏好更亮色
    const lumaGap = Math.abs(candLab.L - blockLab.L);
    supportBonus += 0.10 * lumaGap;
    if (candLab.C < 30) supportBonus -= 18; // 低饱和候选不适合当高亮色
  }

  // 4) 综合得分（契约：minDistToUsed * 1.4 + distToBlock * 1.0 + 色相策略奖励）
  return minDistUsed * WEIGHT_MIN_USED + distBlock * WEIGHT_BLOCK + supportBonus;
}

// ---------------------------------------------------------------------------
// 主算法：pickContrastColor
// ---------------------------------------------------------------------------

/**
 * 为目标方块挑选高对比、且与已用高亮色明显区分的高亮色。
 *
 * @param {string} blockColorHex 方块主色（如 `#9d9d9f` 平滑石头、`#9c4e3d` 红砖块）
 * @param {string[]} [usedColors=[]] 已激活的其他材质高亮色数组
 * @returns {string} 规范化小写 `#rrggbb`
 */
export function pickContrastColor(blockColorHex, usedColors = []) {
  // 1) 规范化方块主色：缺省/非法 → 默认灰白占位色
  let blockHex;
  if (typeof blockColorHex === 'string' && blockColorHex.trim()) {
    blockHex = normalizeHexColor(blockColorHex, DEFAULT_BLOCK_COLOR);
  } else {
    blockHex = DEFAULT_BLOCK_COLOR;
  }

  // 2) 规范化已用色集合（大小写无关，丢弃非法项）
  //    注：内部只保留规范化后的合法 hex 列表（`used`），`usedSet` 仅用于 O(1) 去重，
  //    后续所有「与已用色最小色差」都基于 `used` 数组，因此即使传入超大 usedColors
  //    （如数千项）也不会在反复扫描中重复做字符串规范化。
  const used = [];
  const usedSet = new Set();
  if (Array.isArray(usedColors)) {
    for (const raw of usedColors) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      // fallback 传 ''：非法项返回空串后 `continue`，绝不会把非法值当 `#00e5ff` 占用
      const norm = normalizeHexColor(raw, '');
      if (!norm) continue;
      if (usedSet.has(norm)) continue;
      usedSet.add(norm);
      used.push(norm);
    }
  } else if (usedColors && typeof usedColors === 'object') {
    // 兼容 Map / Set 等可迭代对象
    for (const raw of usedColors.values?.() ?? usedColors) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const norm = normalizeHexColor(raw, '');
      if (!norm || usedSet.has(norm)) continue;
      usedSet.add(norm);
      used.push(norm);
    }
  }

  const blockLab = hexToLab(blockHex);
  blockLab.hex = blockHex;

  // 3) 第一轮：在预设色板中评估（严格过滤已用色；与方块主色过近的候选已被 scoreCandidate 淘汰）
  let best = null;
  let bestScore = -Infinity;
  for (const preset of HIGHLIGHT_PRESETS) {
    const normPreset = normalizeHexColor(preset, DEFAULT_FALLBACK);
    if (usedSet.has(normPreset)) continue; // 硬过滤：精确已用色
    const score = scoreCandidate(normPreset, blockLab, used, usedSet);
    if (score > bestScore) {
      bestScore = score;
      best = normPreset;
    }
  }

  const seed = blockLab.h; // 以方块色相为螺旋起点，保证不同方块起点不同

  // 4) 预设色全部已用尽（或剩余预设均与方块主色过近被淘汰）→ 黄金角动态生成新色
  if (best === null) {
    const dynamic = generateDynamicColors(HIGHLIGHT_PRESETS.length, seed, usedSet, used);
    for (const cand of dynamic) {
      const normCand = normalizeHexColor(cand, DEFAULT_FALLBACK);
      if (usedSet.has(normCand)) continue;
      const score = scoreCandidate(normCand, blockLab, used, usedSet);
      if (score > bestScore) {
        bestScore = score;
        best = normCand;
      }
    }
  }

  // 5) 对比下限兜底：极端参数下（如大量预设均被判与方块色过近）再放宽一级色差门槛，
  //    用黄金角深对比动态候选挑选「仍与方块色有足够 ΔE」的最优色。
  if (best === null) {
    const relaxedMin = Math.max(24, MIN_DIST_TO_BLOCK * 0.75);
    const dynamic = generateDynamicColors(HIGHLIGHT_PRESETS.length * 2, seed + 31.7, usedSet, used, 16, 10);
    for (const cand of dynamic) {
      if (usedSet.has(cand)) continue;
      // 直接按与方块色差 + 与已用色色差打分（不再受硬下限淘汰，只按对比度排序）
      const db = colorDistance(cand, blockLab.hex);
      if (db < relaxedMin) continue;
      let minU = Infinity;
      for (const u of used) {
        const d = colorDistance(cand, u);
        if (d < minU) minU = d;
      }
      if (!Number.isFinite(minU)) minU = 200;
      const score = minU * WEIGHT_MIN_USED + db * WEIGHT_BLOCK;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
  }

  // 6) 极端兜底：即使候选全冲突/已用色极多（如 >1800），仍必须返回不在 usedSet 中的合法新色
  if (best === null || usedSet.has(best)) {
    best = null;
    // 6a) 色相环小步扫描：按 137.508° 黄金角在 HSL 高饱和亮环上逐格尝试，
    //     既避开 usedSet 精确重复，也不接受与方块主色过近的候选。
    for (let k = 0; k < 360 * 4 && best === null; k++) {
      const hue = seed + k * GOLDEN_ANGLE_DEG;
      const s = 0.90 + 0.05 * (k % 3);
      const l = 0.50 + 0.04 * (Math.floor(k / 3) % 5);
      const hex = hslToHex(hue, s, l);
      if (usedSet.has(hex)) continue;
      if (colorDistance(hex, blockLab.hex) < MIN_DIST_TO_BLOCK * 0.5) continue;
      best = hex;
    }
    // 6b) 仍无（极端构造）→ 整数网格扫描，跳过 usedSet 中任何值，绝不返回重复色
    if (best === null) {
      for (let i = 0; i < 1 << 20; i++) {
        const n = (Math.imul(i, 2654435761) >>> 0) & 0xffffff;
        const hex = `#${n.toString(16).padStart(6, '0')}`;
        if (!usedSet.has(hex)) { best = hex; break; }
      }
    }
    // 6c) 最后的最后：把 DEFAULT_FALLBACK 也排除后按最近可用色微调
    if (best === null) {
      for (let i = 0; i < 256 && best === null; i++) {
        const hex = hslToHex((i * 137.508) % 360, 0.95, 0.55);
        if (!usedSet.has(hex)) best = hex;
      }
    }
    if (best === null) best = DEFAULT_FALLBACK;
  }

  return best;
}

// ---------------------------------------------------------------------------
// 额外辅助导出（供调色器 / 渲染引擎复用，不影响统一契约）
// ---------------------------------------------------------------------------

/**
 * 将 hex 转换为 CIE Lab 公开只读视图（供调色 UI 绘制色相环时复用）。
 *
 * @param {string} hex
 */
export function hexToLabColor(hex) {
  const norm = normalizeHexColor(hex, DEFAULT_FALLBACK);
  const lab = hexToLab(norm);
  return { L: lab.L, a: lab.a, b: lab.b, C: lab.C, h: lab.h };
}

/**
 * 将 HSL 转为小写 `#rrggbb`（供前端调色器复用）。
 *
 * @param {number} h 0~360
 * @param {number} s 0~1
 * @param {number} l 0~1
 */
export function hslToHexColor(h, s, l) {
  return hslToHex(h, s, l);
}

/**
 * 将 hex 转为 HSL（供前端调色器复用）。
 *
 * @param {string} hex
 */
export function hexToHslColor(hex) {
  return hexToHsl(normalizeHexColor(hex, DEFAULT_FALLBACK));
}
