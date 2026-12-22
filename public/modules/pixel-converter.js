import { MAX_BLOCKS, MAX_SIDE } from './limits.js';
/**
 * BlockForge Studio · 图片 → 我的世界像素画 / 3D 浮雕 高保真转换引擎（Phase 4）
 * ---------------------------------------------------------------------------
 * 纯 ESM 模块：不依赖 window / document / 任何第三方库（全部为纯数值 / TypedArray 计算），
 * 浏览器与 Node.js 均可直接运行。
 *
 * 管线：
 *   1. sRGB → 线性 RGB → XYZ(D65) → CIE L*a*b*
 *   2. 标准 CIEDE2000（ΔE₀₀）色差（含 C' / h' / G / T / SL / SC / SH / RT 旋转项）
 *   3. Box / Area-Averaging 精确面积加权降采样（预乘 Alpha 防黑边）+ 轻量 Unsharp Mask
 *   4. 蛇形双向扫描（Serpentine）可控强度 Floyd–Steinberg 误差扩散
 *   5. 输出 voxels（extrude 加厚 / relief 亮度浮雕；vertical 立式墙面 / horizontal 平铺地图）
 *      与 previewRgba（所选方块真实 RGB 的二维预览）
 */

// ─────────────────────────────────────────────────────────────────────────────
// 1. 色彩空间：sRGB → CIE L*a*b*（D65）
// ─────────────────────────────────────────────────────────────────────────────

/** sRGB 单通道线性化（0..255 → 0..1 线性） */
function srgbToLinear(channel) {
  let v = Number(channel);
  if (!Number.isFinite(v)) v = 0;
  v = v < 0 ? 0 : v > 255 ? 255 : v;
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** CIE L*a*b* 的 f(t) 分段函数 */
function labF(t) {
  return t > 0.008856451679035631 ? Math.cbrt(t) : 7.787037037037037 * t + 16 / 116;
}

/**
 * sRGB (0..255) → CIE L*a*b*（D65 白点）。
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {[number, number, number]} `[L, a, b]`
 */
export function rgbToLab(r, g, b) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  // sRGB → XYZ (D65)
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.0721750 * lb) / 1.0;
  const z = (0.0193339 * lr + 0.1191920 * lg + 0.9503041 * lb) / 1.08883;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. CIEDE2000（ΔE₀₀）色差
// ─────────────────────────────────────────────────────────────────────────────

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const POW25_7 = Math.pow(25, 7); // 6103515625

/**
 * 标准 CIEDE2000（ΔE₀₀）色差，权重 kL = kC = kH = 1。
 * 完整实现 C' / h' / G / T / ΔH' / SL / SC / SH / RT 旋转项，最贴近人眼色彩感知。
 *
 * @param {[number, number, number]} lab1
 * @param {[number, number, number]} lab2
 * @returns {number} ΔE₀₀（0 表示完全相同）
 */
export function ciede2000(lab1, lab2) {
  const L1 = lab1[0], a1 = lab1[1], b1 = lab1[2];
  const L2 = lab2[0], a2 = lab2[1], b2 = lab2[2];

  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const meanC = (C1 + C2) / 2;

  // G：a* 轴校正（让低彩度区域更符合感知）
  const meanC7 = Math.pow(meanC, 7);
  const G = 0.5 * (1 - Math.sqrt(meanC7 / (meanC7 + POW25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;

  const C1p = Math.sqrt(a1p * a1p + b1 * b1);
  const C2p = Math.sqrt(a2p * a2p + b2 * b2);

  // h'（度，0..360）
  const hpOf = (bb, ap) => {
    if (bb === 0 && ap === 0) return 0;
    const deg = Math.atan2(bb, ap) * RAD2DEG;
    return deg >= 0 ? deg : deg + 360;
  };
  const h1p = hpOf(b1, a1p);
  const h2p = hpOf(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  // Δh'（度，-180..180）
  let dhp;
  if (C1p * C2p === 0) {
    dhp = 0;
  } else if (Math.abs(h2p - h1p) <= 180) {
    dhp = h2p - h1p;
  } else if (h2p - h1p > 180) {
    dhp = h2p - h1p - 360;
  } else {
    dhp = h2p - h1p + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * DEG2RAD);

  // 平均 L' / C'
  const meanCp = (C1p + C2p) / 2;
  const meanLp = (L1 + L2) / 2;

  // 平均 h'（特殊处理环绕与零彩度）
  let meanHp;
  if (C1p * C2p === 0) {
    meanHp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    meanHp = (h1p + h2p) / 2;
  } else if (h1p + h2p < 360) {
    meanHp = (h1p + h2p + 360) / 2;
  } else {
    meanHp = (h1p + h2p - 360) / 2;
  }

  // 权重函数 T
  const T =
    1 -
    0.17 * Math.cos((meanHp - 30) * DEG2RAD) +
    0.24 * Math.cos(2 * meanHp * DEG2RAD) +
    0.32 * Math.cos((3 * meanHp + 6) * DEG2RAD) -
    0.20 * Math.cos((4 * meanHp - 63) * DEG2RAD);

  // 旋转角 Δθ / RC
  const dThetaDeg = 30 * Math.exp(-Math.pow((meanHp - 275) / 25, 2));
  const meanCp7 = Math.pow(meanCp, 7);
  const RC = 2 * Math.sqrt(meanCp7 / (meanCp7 + POW25_7));

  // 明度 / 彩度 / 色相 权重函数
  const meanLpMinus50Sq = (meanLp - 50) * (meanLp - 50);
  const SL = 1 + (0.015 * meanLpMinus50Sq) / Math.sqrt(20 + meanLpMinus50Sq);
  const SC = 1 + 0.045 * meanCp;
  const SH = 1 + 0.015 * meanCp * T;

  // 旋转项
  const RT = -Math.sin(2 * dThetaDeg * DEG2RAD) * RC;

  const termL = dLp / SL;
  const termC = dCp / SC;
  const termH = dHp / SH;

  const dL2 = termL * termL;
  const dC2 = termC * termC;
  const dH2 = termH * termH;

  return Math.sqrt(dL2 + dC2 + dH2 + RT * termC * termH);
}

/** 快速欧氏 ΔE76（用于粗筛，避免全量 CIEDE2000 的开销） */
function deltaE76(lab1, lab2) {
  const dL = lab1[0] - lab2[0];
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  return dL * dL + da * da + db * db;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 颜色解析 / 色板条目预处理
// ─────────────────────────────────────────────────────────────────────────────

/** 解析 `#rgb` / `#rrggbb` / `rgb(...)` / `[r,g,b]` 为 `[r,g,b]`；失败返回 null */
function parseColorToRgb(value) {
  if (Array.isArray(value) && value.length >= 3) {
    const r = Number(value[0]), g = Number(value[1]), b = Number(value[2]);
    if ([r, g, b].every(Number.isFinite)) return [clamp255(r), clamp255(g), clamp255(b)];
    return null;
  }
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) return [clamp255(Number(m[1])), clamp255(Number(m[2])), clamp255(Number(m[3]))];
  return null;
}

/** 钳制到 0..255 的整数 */
function clamp255(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

/** 解析色板条目的展示/匹配颜色（按 orientation 决定 side/top 优先） */
function resolveEntryRgb(entry, orientation) {
  const tryFields = orientation === 'horizontal'
    ? [entry.topRgb, entry.sideRgb, entry.rgb, entry.color]
    : [entry.sideRgb, entry.topRgb, entry.rgb, entry.color];
  for (const f of tryFields) {
    const parsed = parseColorToRgb(f);
    if (parsed) return parsed;
  }
  return [128, 128, 128];
}

/** 方形波纹理方差估计（供 variance 过滤；0..1 附近） */
function defaultVarianceOf(entry) {
  if (Number.isFinite(entry.variance)) return entry.variance;
  return 0;
}

/**
 * 预处理色板：按 orientation / paletteGroup / maxVariance 过滤，并预计算 Lab。
 * 过滤后若 < 8 种则自动放宽回退到全部可用色板（保证永不为空）。
 *
 * @param {Array<{id: string, sideRgb?: any, topRgb?: any, rgb?: any, color?: any, variance?: number, group?: string}>} palette
 * @param {string} orientation
 * @param {string} paletteGroup
 * @param {number} maxVariance
 * @returns {Array<{ id: string, rgb: number[], lab: number[] }>}
 */
function preparePalette(palette, orientation, paletteGroup, maxVariance) {
  const src = Array.isArray(palette) ? palette : [];
  const all = [];
  for (const entry of src) {
    if (!entry || typeof entry.id !== 'string') continue;
    // 半透明/透明方块（玻璃/水等）不作为像素画主色
    const rgb = resolveEntryRgb(entry, orientation);
    all.push({
      id: entry.id,
      rgb,
      lab: rgbToLab(rgb[0], rgb[1], rgb[2]),
      variance: defaultVarianceOf(entry),
      penalty: Number.isFinite(entry.penalty) ? entry.penalty : 0,
      group: typeof entry.group === 'string' ? entry.group : null,
    });
  }
  if (all.length === 0) return all;

  const groupOk = (e) => {
    if (paletteGroup === 'clean') {
      if (e.group) return e.group === 'clean';
      // 无 group 字段时按常见浅色/纯色 id 关键词近似
      return /(concrete|wool|terracotta|quartz|snow|white|black)/.test(e.id);
    }
    if (paletteGroup === 'natural') {
      // Phase 7：后端 mc-assets.mjs 的像素调色板 group 为 clean|wood|stone|other，
      // 也兼容直接调用方传入的 'natural'，三者都属“木石自然建材”。
      if (e.group) return e.group === 'natural' || e.group === 'wood' || e.group === 'stone';
      // 木石自然建材（排除 redstone_*/redstone_lamp 这类红石元件）
      if (/redstone/.test(e.id)) return false;
      return /(plank|log|stone|cobblestone|deepslate|sand|dirt|grass|wood|brick|copper|granite|andesite|diorite|tuff|basalt|calcite)/.test(e.id);
    }
    return true; // all
  };

  const varianceOk = (e) => (maxVariance >= 999 ? true : e.variance <= maxVariance);

  let filtered = all.filter((e) => groupOk(e) && varianceOk(e));
  if (filtered.length < 8) {
    // Phase 7 放宽链：先只放宽 variance（**仍保留 group 过滤**，不因自然建材不足而混入 clean/other）；
    // 只有当 group 过滤本身为空（例如调用方根本没给任何匹配的 group）时才回退到全色板。
    const groupOnly = all.filter(groupOk);
    if (groupOnly.length > 0) {
      filtered = groupOnly;
    } else {
      filtered = all.filter(varianceOk);
      if (filtered.length < 8) filtered = all;
    }
  }
  return filtered;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 区域平均降采样（Box / Area-Averaging）+ 预乘 Alpha
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 精确 Box / Area-Averaging 降采样：对每个目标像素，计算其覆盖的原图浮点区间
 * `[x0..x1] × [y0..y1]` 与每个源像素的精确交集面积，面积加权平均 RGBA。
 * 对半透明像素使用预乘 Alpha（Alpha 加权）避免缩放黑边。
 *
 * @param {Uint8ClampedArray|Uint8Array|Array<number>} srcRgba 源 RGBA（srcW*srcH*4）
 * @param {number} srcW
 * @param {number} srcH
 * @param {number} dstW
 * @param {number} dstH
 * @returns {Uint8ClampedArray} dstW*dstH*4
 */
export function resampleImageArea(srcRgba, srcW, srcH, dstW, dstH) {
  const sw = Math.max(1, Math.trunc(Number(srcW) || 0));
  const sh = Math.max(1, Math.trunc(Number(srcH) || 0));
  const dw = Math.max(1, Math.trunc(Number(dstW) || 0));
  const dh = Math.max(1, Math.trunc(Number(dstH) || 0));
  const out = new Uint8ClampedArray(dw * dh * 4);
  if (!srcRgba || srcRgba.length < sw * sh * 4) {
    // 源数据不足：返回透明
    return out;
  }

  const scaleX = sw / dw;
  const scaleY = sh / dh;

  for (let y = 0; y < dh; y++) {
    const sy0 = y * scaleY;
    const sy1 = sy0 + scaleY;
    const yStart = Math.max(0, Math.floor(sy0));
    const yEnd = Math.min(sh, Math.ceil(sy1));
    for (let x = 0; x < dw; x++) {
      const sx0 = x * scaleX;
      const sx1 = sx0 + scaleX;
      const xStart = Math.max(0, Math.floor(sx0));
      const xEnd = Math.min(sw, Math.ceil(sx1));

      let areaSum = 0;
      let aSum = 0;
      let rSum = 0, gSum = 0, bSum = 0;
      let rPremul = 0, gPremul = 0, bPremul = 0;

      for (let sy = yStart; sy < yEnd; sy++) {
        const oy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (oy <= 0) continue;
        for (let sx = xStart; sx < xEnd; sx++) {
          const ox = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (ox <= 0) continue;
          const w = ox * oy;
          const idx = (sy * sw + sx) * 4;
          const a = srcRgba[idx + 3] / 255;
          const r = srcRgba[idx];
          const g = srcRgba[idx + 1];
          const b = srcRgba[idx + 2];
          areaSum += w;
          aSum += a * w;
          // 非预乘（用于完全不透明区域精确还原）
          rSum += r * w; gSum += g * w; bSum += b * w;
          // 预乘（用于半透明区域防止黑边）
          rPremul += r * a * w; gPremul += g * a * w; bPremul += b * a * w;
        }
      }

      const oIdx = (y * dw + x) * 4;
      if (areaSum <= 0) {
        out[oIdx] = out[oIdx + 1] = out[oIdx + 2] = out[oIdx + 3] = 0;
        continue;
      }
      const alpha = aSum / areaSum;
      const alphaByte = Math.round(alpha * 255);
      let r, g, b;
      if (aSum > 1e-6) {
        // 预乘加权平均 → 反预乘
        r = rPremul / aSum;
        g = gPremul / aSum;
        b = bPremul / aSum;
      } else {
        r = rSum / areaSum;
        g = gSum / areaSum;
        b = bSum / areaSum;
      }
      out[oIdx] = clamp255(r);
      out[oIdx + 1] = clamp255(g);
      out[oIdx + 2] = clamp255(b);
      out[oIdx + 3] = clamp255(alphaByte);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 轻量 Unsharp Mask（仅增强亮度 / 轮廓，不破坏色相）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 轻量 Unsharp Mask：在 L*a*b* 的 L 通道上做 3×3 高斯模糊并回加差值，
 * 只增强亮度与轮廓清晰度，不改变 a/b（色相），避免色彩偏移。
 *
 * @param {Uint8ClampedArray|Float32Array} rgba 就地修改的 RGBA 缓冲
 * @param {number} w
 * @param {number} h
 * @param {number} amount 0..1
 */
export function applyUnsharpMask(rgba, w, h, amount = 0.15) {
  const amt = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0));
  if (amt <= 0 || !rgba || w < 3 || h < 3) return rgba;

  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const lab = rgbToLab(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
    L[i] = lab[0];
    A[i] = lab[1];
    B[i] = lab[2];
  }

  // 3×3 高斯核 [1 2 1; 2 4 2; 1 2 1] / 16
  const blurL = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      let wsum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const k = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
          acc += L[yy * w + xx] * k;
          wsum += k;
        }
      }
      blurL[y * w + x] = acc / wsum;
    }
  }

  // 在 Lab 上回加差值（仅 L），然后 Lab → XYZ → sRGB
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const a = rgba[idx + 3];
    if (a === 0) continue;
    const newL = Math.max(0, Math.min(100, L[i] + (L[i] - blurL[i]) * amt * 1.6));
    const [r, g, b] = labToRgb(newL, A[i], B[i]);
    rgba[idx] = clamp255(r);
    rgba[idx + 1] = clamp255(g);
    rgba[idx + 2] = clamp255(b);
  }
  return rgba;
}

/** CIE L*a*b* → sRGB（0..255 浮点） */
function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t) => {
    const t3 = t * t * t;
    return t3 > 0.008856451679035631 ? t3 : (t - 16 / 116) / 7.787037037037037;
  };
  const x = inv(fx) * 0.95047;
  const y = inv(fy) * 1.0;
  const z = inv(fz) * 1.08883;

  let lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  let lg = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  let lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  const gamma = (c) => {
    if (c <= 0) return 0;
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  };
  return [clamp255(gamma(lr) * 255), clamp255(gamma(lg) * 255), clamp255(gamma(lb) * 255)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. 核心转换引擎
// ─────────────────────────────────────────────────────────────────────────────

/** 将浮点 RGB 钳制到 0..255 */
function clampFinite(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 图片 → 我的世界像素画 / 3D 浮雕 体素转换。
 *
 * @param {object} options
 * @param {Uint8ClampedArray|Uint8Array|number[]} options.rgba 源 RGBA（srcWidth*srcHeight*4）
 * @param {number} options.srcWidth
 * @param {number} options.srcHeight
 * @param {Array<{id:string, sideRgb?:any, topRgb?:any, rgb?:any, color?:any, variance?:number, group?:string}>} options.palette
 * @param {number} [options.width=48]
 * @param {number} [options.height=48]
 * @param {number} [options.depth=1]
 * @param {'extrude'|'relief'} [options.depthMode='extrude']
 * @param {'vertical'|'horizontal'} [options.orientation='vertical']
 * @param {number} [options.ditherStrength=0.35]
 * @param {number} [options.sharpen=0.15]
 * @param {number} [options.maxVariance=42]
 * @param {'all'|'clean'|'natural'} [options.paletteGroup='all']
 * @param {number} [options.alphaThreshold=96]
 * @param {number} [options.maxVoxels=MAX_BLOCKS]
 * @returns {{ width:number, height:number, depth:number, orientation:string, depthMode:string,
 *   voxels:Array<{x:number,y:number,z:number,block:string}>, previewRgba:Uint8ClampedArray,
 *   totalBlocks:number, uniqueBlocks:number, truncated:boolean }}
 */
export function convertRgbaToVoxels(options = {}) {
  const {
    rgba,
    srcWidth,
    srcHeight,
    palette,
    width = 48,
    height = 48,
    depth = 1,
    depthMode = 'extrude',
    orientation = 'vertical',
    ditherStrength = 0.35,
    sharpen = 0.15,
    maxVariance = 42,
    paletteGroup = 'all',
    alphaThreshold = 96,
    maxVoxels = MAX_BLOCKS,
  } = options;

  const w = Math.max(8, Math.min(options.largeCanvas ? MAX_SIDE : 192, Math.round(Number(width) || 48)));
  const h = Math.max(8, Math.min(options.largeCanvas ? MAX_SIDE : 192, Math.round(Number(height) || 48)));
  const d = Math.max(1, Math.min(16, Math.round(Number(depth) || 1)));
  const mode = depthMode === 'relief' ? 'relief' : 'extrude';
  const orient = orientation === 'horizontal' ? 'horizontal' : 'vertical';

  const sw = Math.max(1, Math.round(Number(srcWidth) || 1));
  const sh = Math.max(1, Math.round(Number(srcHeight) || 1));

  if (!rgba || rgba.length < sw * sh * 4) {
    // 非法输入：返回空结果
    return {
      width: w, height: h, depth: d, orientation: orient, depthMode: mode,
      voxels: [], previewRgba: new Uint8ClampedArray(w * h * 4),
      totalBlocks: 0, uniqueBlocks: 0, truncated: false,
    };
  }

  // 1) 色板预处理
  const entries = preparePalette(palette, orient, paletteGroup, maxVariance);
  if (entries.length === 0) {
    return {
      width: w, height: h, depth: d, orientation: orient, depthMode: mode,
      voxels: [], previewRgba: new Uint8ClampedArray(w * h * 4),
      totalBlocks: 0, uniqueBlocks: 0, truncated: false,
    };
  }

  // 2) 降采样（Area-Averaging）+ 轻量锐化
  const sampled = resampleImageArea(rgba, sw, sh, w, h);
  const sharpenAmount = Math.max(0, Math.min(0.6, Number.isFinite(sharpen) ? sharpen : 0.15));
  if (sharpenAmount > 0) applyUnsharpMask(sampled, w, h, sharpenAmount);

  // 3) 蛇形双向 Floyd–Steinberg 误差扩散
  const buf = new Float32Array(w * h * 3);
  for (let i = 0, p = 0; i < w * h; i++, p++) {
    const idx = i * 4;
    buf[p * 3] = sampled[idx];
    buf[p * 3 + 1] = sampled[idx + 1];
    buf[p * 3 + 2] = sampled[idx + 2];
  }

  const strength = Math.max(0, Math.min(1, Number.isFinite(ditherStrength) ? ditherStrength : 0.35));
  const alphaFloor = Number.isFinite(alphaThreshold) ? alphaThreshold : 96;
  const previewRgba = new Uint8ClampedArray(w * h * 4);
  const chosen = new Int32Array(w * h).fill(-1); // chosen entry index per pixel
  const pixelL = new Float32Array(w * h); // 记录每个像素原始 Lab L（用于 relief）

  const MAX_ERR = 48;
  // 复用缓冲区（避免逐像素分配）
  const nEntries = entries.length;
  const coarseIdx = new Int32Array(nEntries);
  const coarseDe = new Float32Array(nEntries);
  const REFINE_N = Math.min(nEntries, 24);
  const addErr = (px, py, er, eg, eb, factor) => {
    if (px < 0 || px >= w || py < 0 || py >= h) return;
    const p = (py * w + px) * 3;
    buf[p] += clampFinite(er * factor, -MAX_ERR, MAX_ERR);
    buf[p + 1] += clampFinite(eg * factor, -MAX_ERR, MAX_ERR);
    buf[p + 2] += clampFinite(eb * factor, -MAX_ERR, MAX_ERR);
  };

  for (let py = 0; py < h; py++) {
    const leftToRight = (py & 1) === 0;
    const xStart = leftToRight ? 0 : w - 1;
    const xEnd = leftToRight ? w : -1;
    const xStep = leftToRight ? 1 : -1;

    for (let px = xStart; px !== xEnd; px += xStep) {
      const i = py * w + px;
      const sIdx = i * 4;
      const alpha = sampled[sIdx + 3];
      if (alpha < alphaFloor) continue; // 透明像素跳过

      const p = i * 3;
      let r = buf[p], g = buf[p + 1], b = buf[p + 2];
      r = clampFinite(r, 0, 255);
      g = clampFinite(g, 0, 255);
      b = clampFinite(b, 0, 255);

      const pixelLab = rgbToLab(r, g, b);
      pixelL[i] = pixelLab[0];

      // 找最近方块：先用 ΔE76 粗筛候选（只用索引数组，避免逐像素分配对象），再 CIEDE2000 精算
      let bestIdx = 0;
      let bestDist = Infinity;
      if (nEntries <= 24) {
        // 小色板：直接全量 CIEDE2000，无需粗筛
        for (let e = 0; e < nEntries; e++) {
          const dist = ciede2000(pixelLab, entries[e].lab) + entries[e].penalty;
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = e;
          }
        }
      } else {
        // Keep the nearest 24 in order in one pass instead of rescanning
        // the entire palette for each candidate.
        coarseDe.fill(Infinity, 0, REFINE_N);
        for (let e = 0; e < nEntries; e++) {
          const score = Math.fround(deltaE76(pixelLab, entries[e].lab) + entries[e].penalty);
          if (score >= coarseDe[REFINE_N - 1]) continue;
          let k = REFINE_N - 1;
          while (k > 0 && score < coarseDe[k - 1]) {
            coarseDe[k] = coarseDe[k - 1];
            coarseIdx[k] = coarseIdx[k - 1];
            k--;
          }
          coarseDe[k] = score;
          coarseIdx[k] = e;
        }
        for (let k = 0; k < REFINE_N; k++) {
          const entry = entries[coarseIdx[k]];
          // The chroma/hue quadratic form is nonnegative, so the weighted
          // lightness difference alone is a lower bound on CIEDE2000.
          const meanOffset = (pixelLab[0] + entry.lab[0]) * .5 - 50;
          const sq = meanOffset * meanOffset;
          const lightness = Math.abs(pixelLab[0] - entry.lab[0]) / (1 + .015 * sq / Math.sqrt(20 + sq));
          if (lightness + entry.penalty >= bestDist) continue;
          const dist = ciede2000(pixelLab, entry.lab) + entry.penalty;
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = coarseIdx[k];
          }
        }
      }
      const best = entries[bestIdx];
      chosen[i] = bestIdx;

      const er = r - best.rgb[0];
      const eg = g - best.rgb[1];
      const eb = b - best.rgb[2];
      if (strength > 0) {
        const f = strength;
        const dl = -xStep, dr = xStep;
        // 蛇形：按扫描方向镜像权重（左/右相对当前方向）
        addErr(px + dr, py, er, eg, eb, (7 / 16) * f);
        addErr(px + dl, py + 1, er, eg, eb, (3 / 16) * f);
        addErr(px, py + 1, er, eg, eb, (5 / 16) * f);
        addErr(px + dr, py + 1, er, eg, eb, (1 / 16) * f);
      }
    }
  }

  // 4) 生成 previewRgba + voxels
  const voxels = [];
  const halfW = Math.floor(w / 2);
  const halfH = Math.floor(h / 2);
  const uniqueSet = new Set();
  let truncated = false;
  const maxV = Number.isFinite(Number(maxVoxels)) ? Math.max(0, Math.floor(Number(maxVoxels))) : MAX_BLOCKS;

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const i = py * w + px;
      const sIdx = i * 4;
      const alpha = sampled[sIdx + 3];
      if (alpha < alphaFloor) continue; // 透明像素：preview 处 alpha=0
      const entryIdx = chosen[i];
      if (entryIdx < 0) continue;
      const entry = entries[entryIdx];

      // preview：写入所选方块真实 RGB
      const oIdx = i * 4;
      previewRgba[oIdx] = entry.rgb[0];
      previewRgba[oIdx + 1] = entry.rgb[1];
      previewRgba[oIdx + 2] = entry.rgb[2];
      previewRgba[oIdx + 3] = 255;

      // 层数
      let layers;
      if (mode === 'relief') {
        const L = pixelL[i] || 0;
        layers = Math.max(1, Math.min(d, Math.round((L / 100) * d) || 1));
      } else {
        layers = d;
      }

      uniqueSet.add(entry.id);
      for (let dz = 0; dz < layers; dz++) {
        let x, y, z;
        if (orient === 'horizontal') {
          x = px - halfW;
          z = py - halfH;
          y = dz;
        } else {
          x = px - halfW;
          y = h - 1 - py;
          z = dz;
        }
        if (maxV > 0 && voxels.length >= maxV) {
          truncated = true;
          break;
        }
        voxels.push({ x, y, z, block: entry.id });
      }
    }
  }

  return {
    width: w,
    height: h,
    depth: d,
    orientation: orient,
    depthMode: mode,
    voxels,
    previewRgba,
    totalBlocks: voxels.length,
    uniqueBlocks: uniqueSet.size,
    truncated,
  };
}

export default {
  rgbToLab,
  ciede2000,
  resampleImageArea,
  applyUnsharpMask,
  convertRgbaToVoxels,
};
