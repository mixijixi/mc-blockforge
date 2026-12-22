// BlockForge Studio · Phase 9 全量原版生物 3D 模型库
// 纯 ESM，零第三方依赖；严格遵循 ARCHITECTURE.md Phase 9 契约：
//   - 单位 1/16 方块（MC 像素），水平居中 x=0, z=0，脚底接地 y=0，+Y 向上
//   - +Z (south) 为生物正面朝向，-X 为右侧，+X 为左侧，-Z 为背面
//   - Mojang Java ModelPart -> 世界坐标：x = [x0, x1], y = [24 - y1, 24 - y0], z = [-z1, -z0]
//   - UV 输出 0..16 归一化（u_norm = px * 16 / atlasW）
//
// 贴图路径同时兼容 1.21.5+/26.x 分目录布局与旧版 1.20/1.21.4 扁平布局。
// 幼体：villager/cow/pig/sheep/chicken/wolf/cat/horse/rabbit/fox 使用 26.3 独立 Baby*Model 几何与原始 UV；
//       其余仍带 isBaby 的模型在 26.3 亦有独立 Baby*Model，本库暂明确降级为「成年几何 × 0.5」并在各构建器标注。


// ---------------------------------------------------------------------------
// 基础常量与工具
// ---------------------------------------------------------------------------

// 原版贴图布局与归一化（0..16）换算用的辅助函数
// 我们生成的世界坐标单位为「模型像素」（1 = 1/16 方块，脚底 y=0，头顶 y≈24）。
// 贴图 UV 输出 0..16 归一化坐标：u_norm = 贴图像素 * 16 / atlas 像素宽。

/** 规范化实体 ID：去 minecraft:、转小写、去空白 */
function normId(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(Math.trunc(raw))
  if (typeof raw !== 'string') return ''
  let id = raw.trim().toLowerCase()
  if (id.startsWith('minecraft:')) id = id.slice(10)
  return id
}

/** 四舍五入到 1e-6，避免浮点噪声 */
function r6(n) {
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : 0
}

/**
 * 在候选贴图路径中按顺序选择：优先 `hasTex(c)` 为 true 的第一个；全部缺失（如离线测试）回退首项。
 * @param {(relPath: string) => boolean} hasTex
 * @param {string[]} candidates
 * @returns {string}
 */
export function pickTex(hasTex, candidates) {
  const list = Array.isArray(candidates) ? candidates.filter(c => typeof c === 'string' && c.length) : []
  if (!list.length) return ''
  const probe = typeof hasTex === 'function' ? hasTex : null
  if (probe) {
    for (const c of list) {
      try {
        if (probe(c)) return c
      } catch { /* ignore */ }
    }
  }
  return list[0]
}

/**
 * 读取贴图真实尺寸：[w, h]（px）；若 `getTexSize` 返回非法值则回退默认尺寸。
 * @param {string} path
 * @param {[number, number]} defaultSize
 * @param {((relPath: string) => [number, number] | null) | undefined} getTexSize
 * @returns {[number, number]}
 */
export function texSize(path, defaultSize, getTexSize) {
  const fallback = Array.isArray(defaultSize) && defaultSize.length === 2 &&
    Number.isFinite(defaultSize[0]) && defaultSize[0] > 0 &&
    Number.isFinite(defaultSize[1]) && defaultSize[1] > 0
    ? [defaultSize[0], defaultSize[1]]
    : [64, 32]
  if (typeof getTexSize === 'function' && typeof path === 'string' && path) {
    try {
      const got = getTexSize(path)
      if (Array.isArray(got) && got.length === 2 &&
        Number.isFinite(got[0]) && got[0] > 0 && Number.isFinite(got[1]) && got[1] > 0) {
        return [got[0], got[1]]
      }
    } catch { /* ignore */ }
  }
  return fallback
}

const FACE_KEYS = Object.freeze(['west', 'south', 'east', 'north', 'up', 'down'])

// ---------------------------------------------------------------------------
// 染色（16 种染料颜色，索引与 NBT Color / CollarColor 数值 0..15 一致）
// ---------------------------------------------------------------------------

/** 染色颜色名（索引 0..15 对应 NBT Color / CollarColor / DyeColor） */
const DYE_COLORS = Object.freeze([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
])

/** 染料 RGB（0..1，供 shader 的 vTint 使用；与 shader 的 tex.rgb * vTint 一致） */
const DYE_TINTS = Object.freeze({
  white: [0xF9 / 255, 0xFF / 255, 0xFE / 255],
  orange: [0xF9 / 255, 0x80 / 255, 0x1D / 255],
  magenta: [0xC7 / 255, 0x4E / 255, 0xBD / 255],
  light_blue: [0x3A / 255, 0xB3 / 255, 0xDA / 255],
  yellow: [0xFE / 255, 0xD8 / 255, 0x3D / 255],
  lime: [0x80 / 255, 0xC7 / 255, 0x1F / 255],
  pink: [0xF3 / 255, 0x8B / 255, 0xAA / 255],
  gray: [0x47 / 255, 0x4F / 255, 0x52 / 255],
  light_gray: [0x9D / 255, 0x9D / 255, 0x97 / 255],
  cyan: [0x16 / 255, 0x9C / 255, 0x9C / 255],
  purple: [0x89 / 255, 0x32 / 255, 0xB8 / 255],
  blue: [0x3C / 255, 0x44 / 255, 0xAA / 255],
  brown: [0x83 / 255, 0x54 / 255, 0x32 / 255],
  green: [0x5E / 255, 0x7C / 255, 0x16 / 255],
  red: [0xB0 / 255, 0x2E / 255, 0x26 / 255],
  black: [0x1D / 255, 0x1D / 255, 0x21 / 255],
})

/**
 * 把 NBT Color / CollarColor 数值（0..15，16 表示默认无色）或颜色名统一成颜色名。
 * 非法输入返回 ''；16 / 'default' 返回 'default'。
 */
export function toDyeColor(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const i = Math.trunc(raw)
    if (i >= 0 && i < 16) return DYE_COLORS[i]
    if (i === 16) return 'default'
    return ''
  }
  let s = String(raw ?? '').trim().toLowerCase().replace(/^minecraft:/, '')
  if (!s) return ''
  if (/^\d+$/.test(s)) {
    const i = Number(s)
    if (i >= 0 && i < 16) return DYE_COLORS[i]
    if (i === 16) return 'default'
    return ''
  }
  if (s === 'default') return 'default'
  return DYE_COLORS.includes(s) ? s : ''
}

/** 颜色名 -> 0..1 染色 RGB；非法或 default 返回 null */
function dyeTint(raw, fallback = null) {
  const key = toDyeColor(raw)
  if (key && key !== 'default' && DYE_TINTS[key]) return DYE_TINTS[key].slice()
  if (fallback && DYE_TINTS[fallback]) return DYE_TINTS[fallback].slice()
  return null
}

/**
 * Mojang 标准立方体 UV 布局（模型像素），转换为归一化 0..16 坐标。
 * @param {string} texture
 * @param {[number, number, number]} from
 * @param {[number, number, number]} to
 * @param {[number, number]} atlasSize [atlasW, atlasH]
 * @param {number} u
 * @param {number} v
 * @param {{ mirror?: boolean, tint?: number[] | null, inflate?: number, faces?: string[] | null, uv?: { u?: number, v?: number, w?: number, h?: number, d?: number } | null }} [options]
 */
export function mobBox(texture, from, to, atlasSize, u, v, options = {}) {
  if (!Array.isArray(from) || !Array.isArray(to) || from.length !== 3 || to.length !== 3) {
    throw new TypeError('mobBox: from/to 必须是长度为 3 的数值数组')
  }
  const atlas = Array.isArray(atlasSize) && atlasSize.length === 2 &&
    Number.isFinite(atlasSize[0]) && atlasSize[0] > 0 && Number.isFinite(atlasSize[1]) && atlasSize[1] > 0
    ? atlasSize : [64, 32]
  const atlasW = atlas[0]
  const atlasH = atlas[1]
  const { mirror = false, tint = null, inflate = 0, emissive = false, faces: faceFilter = null } = options || {}
  const uvOverride = options?.uv ?? null

  let x0 = Math.min(from[0], to[0])
  let y0 = Math.min(from[1], to[1])
  let z0 = Math.min(from[2], to[2])
  let x1 = Math.max(from[0], to[0])
  let y1 = Math.max(from[1], to[1])
  let z1 = Math.max(from[2], to[2])

  const w = uvOverride?.w ?? (x1 - x0)
  const h = uvOverride?.h ?? (y1 - y0)
  const d = uvOverride?.d ?? (z1 - z0)
  const uu = uvOverride?.u ?? u
  const vv = uvOverride?.v ?? v

  const inf = Number(inflate) || 0
  if (inf !== 0) {
    x0 -= inf; y0 -= inf; z0 -= inf
    x1 += inf; y1 += inf; z1 += inf
  }

  // Mojang 标准面 UV（模型像素）
  const px = {
    west: [uu, vv + d, uu + d, vv + d + h],
    south: [uu + d, vv + d, uu + d + w, vv + d + h],
    east: [uu + d + w, vv + d, uu + 2 * d + w, vv + d + h],
    north: [uu + 2 * d + w, vv + d, uu + 2 * d + 2 * w, vv + d + h],
    up: [uu + d, vv, uu + d + w, vv + d],
    down: [uu + d + w, vv + d, uu + d + 2 * w, vv],
  }
  const px2 = { ...px }
  if (mirror) {
    [px2.west, px2.east] = [px.east, px.west]
    for (const k of FACE_KEYS) {
      const f = px2[k]
      px2[k] = [f[2], f[1], f[0], f[3]]
    }
  }

  const allow = Array.isArray(faceFilter) && faceFilter.length
    ? new Set(faceFilter)
    : null

  const faces = {}
  for (const key of FACE_KEYS) {
    if (allow && !allow.has(key)) continue
    const [a, b, c, e] = px2[key]
    faces[key] = {
      texture: texture || '',
      uv: [r6((a * 16) / atlasW), r6((b * 16) / atlasH), r6((c * 16) / atlasW), r6((e * 16) / atlasH)],
      tint: tint ?? null,
    }
  }
  return {
    from: [r6(x0), r6(y0), r6(z0)],
    to: [r6(x1), r6(y1), r6(z1)],
    rotation: null,
    emissive: Boolean(emissive),
    faces,
  }
}

// ---------------------------------------------------------------------------
// UV 安全处理：只做 0..16 clamp，绝不移动/拉伸落在范围内的 UV
// （旧版 sanitizeFaceUv 会把 UV 重定位到最近不透明区域，属于掩盖错误，已删除）
// ---------------------------------------------------------------------------

function clampUvValue(v) {
  return Math.min(16, Math.max(0, Number.isFinite(v) ? v : 0))
}

function applySafeUv(el) {
  for (const face of Object.values(el.faces)) {
    face.uv = face.uv.map(clampUvValue)
  }
  return el
}

// ---------------------------------------------------------------------------
// 部件 / 模型构建器
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 部件 / 模型构建器
// ---------------------------------------------------------------------------

/**
 * 轻量部件收集器：负责坐标转换、贴图尺寸解析、枢轴/偏移、边界统计。
 */
function makeModel(id) {
  const parts = []
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity

  function grow(el) {
    minX = Math.min(minX, el.from[0], el.to[0])
    maxX = Math.max(maxX, el.from[0], el.to[0])
    minY = Math.min(minY, el.from[1], el.to[1])
    maxY = Math.max(maxY, el.from[1], el.to[1])
    minZ = Math.min(minZ, el.from[2], el.to[2])
    maxZ = Math.max(maxZ, el.from[2], el.to[2])
  }

  /**
   * 添加一个部件。
   * @param {string} name
   * @param {Array} elements
   * @param {{ pivot?: number[], rotation?: number[], scale?: number[], offset?: number[], emissive?: boolean, transparent?: boolean, cutout?: boolean, doubleSided?: boolean, layer?: string }} [meta]
   */
  function addPart(name, elements, meta = {}) {
    const clean = (Array.isArray(elements) ? elements : []).filter(Boolean)
    if (!clean.length) return null
    for (const el of clean) grow(el)
    const anyElementEmissive = clean.some(el => el.emissive === true)
    const part = {
      name,
      pivot: meta.pivot ? meta.pivot.map(r6) : [0, 0, 0],
      rotation: meta.rotation ? meta.rotation.map(r6) : [0, 0, 0],
      scale: meta.scale ? meta.scale.map(r6) : [1, 1, 1],
      offset: meta.offset ? meta.offset.map(r6) : [0, 0, 0],
      emissive: Boolean(meta.emissive) || anyElementEmissive,
      transparent: Boolean(meta.transparent),
      cutout: meta.cutout !== false,
      elements: clean,
    }
    if (meta.layer) part.layer = meta.layer
    parts.push(part)
    return part
  }

  function finish(extra = {}) {
    if (!Number.isFinite(minX)) {
      return { id, bounds: [-0.25, 0, -0.25, 0.25, 0.5, 0.25], parts: [], ...extra }
    }
    return {
      id,
      bounds: [r6(minX / 16), r6(minY / 16), r6(minZ / 16), r6(maxX / 16), r6(maxY / 16), r6(maxZ / 16)],
      parts,
      ...extra,
    }
  }

  return { id, addPart, finish, parts, grow }
}

/**
 * 构建贴图解析上下文（负责 pickTex + texSize + 默认 atlas）。
 */
function makeCtx(hasTex, options) {
  const getTexSize = options?.getTexSize
  function tex(candidates, defaultSize = [64, 32], opts = {}) {
    const list = Array.isArray(candidates) ? candidates : [candidates]
    const path = pickTex(hasTex, list)
    const staticSize = TEX_SIZES[path]
    const fallback = staticSize || (opts.atlas || defaultSize)
    const size = texSize(path, fallback, getTexSize)
    return { path, size }
  }
  return { tex, getTexSize }
}

/**
 * 便捷：用原版 [x0..x1] 盒体坐标（y 已是世界坐标 0=脚底、24=模型顶）构建一个 box。
 * 注意：原版模型通常以 24 为头顶参考，y 世界坐标即 `24 - javaY`。
 */
function box(texture, atlas, x0, y0, z0, x1, y1, z1, u, v, opts = {}) {
  const el = mobBox(texture, [x0, y0, z0], [x1, y1, z1], atlas, u, v, opts)
  return applySafeUv(el)
}

// LayerDefinitions 26.3, [x0, y0, z0, x1, y1, z1, u, v, options?].
// Bake parent transforms into pivots and dimensions. The renderer reverses yaw,
// so Java XYZ angles become [rx, ry, -rz] after the Y and Z coordinate flips.
// Planes use a thin carrier with the two non-degenerate faces and original UV dimensions.
const MOB_LAYER_SPECS = {
  "wither#main": [
    ["shoulders", { pivot: [0, 24, 0] }, [
      [-10, 17.1, -0.5, 10, 20.1, 2.5, 0, 16],
    ]],
    ["ribcage", { pivot: [-2, 17.1, -0.5], rotation: [11.699798, 0, 0] }, [
      [-2, 7.1, -0.5, 1, 17.1, 2.5, 0, 22],
      [-6, 13.6, 0, 5, 15.6, 2, 24, 22],
      [-6, 11.1, 0, 5, 13.1, 2, 24, 22],
      [-6, 8.6, 0, 5, 10.6, 2, 24, 22],
    ]],
    ["tail", { pivot: [-2, 7.30759, 1.52701], rotation: [47.699882, 0, 0] }, [
      [-2, 1.30759, 1.52701, 1, 7.30759, 4.52701, 12, 22],
    ]],
    ["left_head", { pivot: [10, 20, 0] }, [
      [6, 18, -4, 12, 24, 2, 32, 0],
    ]],
    ["right_head", { pivot: [-8, 20, 0] }, [
      [-12, 18, -4, -6, 24, 2, 32, 0],
    ]],
    ["center_head", { pivot: [0, 24, 0] }, [
      [-4, 20, -4, 4, 28, 4, 0, 0],
    ]],
  ],
  "armadillo#main": [
    ["right_front_leg", { pivot: [-2, 3, -4] }, [
      [-3, 0, -5, -1, 3, -3, 51, 43],
    ]],
    ["right_hind_leg", { pivot: [-2, 3, 4] }, [
      [-3, 0, 3, -1, 3, 5, 51, 31],
    ]],
    ["left_hind_leg", { pivot: [2, 3, 4] }, [
      [1, 0, 3, 3, 3, 5, 42, 31],
    ]],
    ["cube", { pivot: [0, 0, 0] }, [
      [-5, 0, -6, 5, 10, 4, 0, 0],
    ]],
    ["body", { pivot: [0, 3, 4] }, [
      [-4.3, 1.7, -6.3, 4.3, 10.3, 6.3, 0, 20, { uv: { w: 8, h: 8, d: 12 } }],
      [-4, 2, -6, 4, 10, 6, 0, 40],
    ]],
    ["head_cube", { pivot: [0, 5, -7], rotation: [-22.500053, 0, 0] }, [
      [-1.5, 1, -8, 1.5, 6, -6, 43, 15],
    ]],
    ["right_ear_cube", { pivot: [-1.5, 6, -7.6], rotation: [10.805984, -22.139089, 4.113837] }, [
      [-3.5, 4, -7.601, -1.5, 9, -7.599, 43, 10, { uv: { w: 2, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_ear_cube", { pivot: [1.5, 6, -7.6], rotation: [10.805984, 22.139089, -4.113837] }, [
      [1.5, 4, -7.601, 3.5, 9, -7.599, 47, 10, { uv: { w: 2, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["tail", { pivot: [0, 6, 5], rotation: [28.997394, 0, 0] }, [
      [-0.5, 0.0865, 5.0933, 0.5, 6.0865, 6.0933, 44, 53],
    ]],
    ["left_front_leg", { pivot: [2, 3, -4] }, [
      [1, 0, -5, 3, 3, -3, 42, 43],
    ]],
  ],
  "armadillo_baby#main": [
    ["right_front_leg", { pivot: [1.5, 2, -1.5] }, [
      [0.5, 0, -2.5, 2.5, 2, -0.5, 20, 23],
    ]],
    ["right_hind_leg", { pivot: [-1.5, 2, 2.5] }, [
      [-2.5, 0, 1.5, -0.5, 2, 3.5, 20, 27, { mirror: true }],
    ]],
    ["left_hind_leg", { pivot: [1.5, 2, 2.5] }, [
      [0.5, 0, 1.5, 2.5, 2, 3.5, 20, 27],
    ]],
    ["cube", { pivot: [0, 3.3, 0.5] }, [
      [-3.3, 0, -2.8, 3.3, 6.6, 3.8, 0, 25, { uv: { w: 6, h: 6, d: 6 } }],
    ]],
    ["body", { pivot: [0, 4, 0.5] }, [
      [-2.8, 1.7, -3.3, 2.8, 6.3, 4.3, 0, 0, { uv: { w: 5, h: 4, d: 7 } }],
      [-2.5, 2, -2.5, 2.5, 6, 3.5, 0, 11],
    ]],
    ["head_cube", { pivot: [0, 4, -2.7], rotation: [42.499717, 0, 0] }, [
      [-1, 4, -6.7, 1, 6, -2.7, 20, 17],
    ]],
    ["right_ear", { pivot: [-1, 5.271885, -4.272357], rotation: [17.802815, -6.810493, 2.197845] }, [
      [-2.8, 4.271885, -4.273357, -0.8, 7.271885, -4.271357, 28, 8, { uv: { w: 2, h: 3, d: 0 }, mirror: true, faces: ['south', 'north'] }],
    ]],
    ["left_ear", { pivot: [1, 5.271885, -4.272357], rotation: [17.802815, 6.810493, -2.197845] }, [
      [0.8, 4.271885, -4.273357, 2.8, 7.271885, -4.271357, 28, 8, { uv: { w: 2, h: 3, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_ear_cube", { pivot: [0, 2.5, 4.9], rotation: [-60.00014, 0, 0] }, [
      [-0.5, 2, 2.9, 0.5, 3, 6.9, 22, 11],
    ]],
    ["left_front_leg", { pivot: [-1.5, 2, -1.5] }, [
      [-2.5, 0, -2.5, -0.5, 2, -0.5, 24, 0, { mirror: true }],
    ]],
  ],
  "axolotl#main": [
    ["body", { pivot: [0, 4.5, 5] }, [
      [-4, 2.5, -4, 4, 6.5, 6, 0, 11],
      [-0.001, 2.5, -3, 0.001, 7.5, 6, 2, 17, { uv: { w: 0, h: 5, d: 9 }, faces: ['west', 'east'] }],
    ]],
    ["head", { pivot: [0, 4.5, -4] }, [
      [-4.001, 2.499, -9.001, 4.001, 7.501, -3.999, 0, 1, { uv: { w: 8, h: 5, d: 5 } }],
    ]],
    ["top_gills", { pivot: [0, 7.5, -5] }, [
      [-4.001, 7.499, -5.001, 4.001, 10.501, -4.999, 3, 37, { uv: { w: 8, h: 3, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_gills", { pivot: [-4, 4.5, -5] }, [
      [-7.001, 2.499, -5.001, -3.999, 9.501, -4.999, 0, 40, { uv: { w: 3, h: 7, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_gills", { pivot: [4, 4.5, -5] }, [
      [3.999, 2.499, -5.001, 7.001, 9.501, -4.999, 11, 40, { uv: { w: 3, h: 7, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_front_leg", { pivot: [-3.5, 3.5, -3] }, [
      [-5.501, -1.501, -3.001, -2.499, 3.501, -2.999, 2, 13, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_hind_leg", { pivot: [-3.5, 3.5, 4] }, [
      [-5.501, -1.501, 3.999, -2.499, 3.501, 4.001, 2, 13, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["tail", { pivot: [0, 4.5, 6] }, [
      [-0.001, 2.5, 6, 0.001, 7.5, 18, 2, 19, { uv: { w: 0, h: 5, d: 12 }, faces: ['west', 'east'] }],
    ]],
    ["left_hind_leg", { pivot: [3.5, 3.5, 4] }, [
      [2.499, -1.501, 3.999, 5.501, 3.501, 4.001, 2, 13, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_front_leg", { pivot: [3.5, 3.5, -3] }, [
      [2.499, -1.501, -3.001, 5.501, 3.501, -2.999, 2, 13, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
  ],
  "axolotl_baby#main": [
    ["body", { pivot: [0, 1.25, 1.75] }, [
      [-2, 0, -1, 2, 2, 5, 0, 0],
      [-0.001, 0, -1, 0.001, 3, 4, 0, 12, { uv: { w: 0, h: 3, d: 5 }, faces: ['west', 'east'] }],
    ]],
    ["head", { pivot: [0, 1, -1] }, [
      [-3, 0, -5, 3, 3, -1, 0, 8],
    ]],
    ["top_gills", { pivot: [0, 3, -3] }, [
      [-3, 3, -3.001, 3, 6, -2.999, 20, 0, { uv: { w: 6, h: 3, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_gills", { pivot: [3, 1.5, -3] }, [
      [3, 0, -3.001, 6, 5, -2.999, 20, 8, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_gills", { pivot: [-3, 1.5, -3] }, [
      [-6, 0, -3.001, -3, 5, -2.999, 20, 3, { uv: { w: 3, h: 5, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_front_leg", { pivot: [-2, 1, 0.5] }, [
      [-5, 0.999, 0, -2, 1.001, 1, 20, 16, { uv: { w: 3, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["right_leg_r1", { pivot: [-2, 1, 3.5], rotation: [0, -0.00021, 179.99979] }, [
      [-2, 0.999, 3, 1, 1.001, 4, 20, 14, { uv: { w: 3, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["tail", { pivot: [0, 1.5, 5] }, [
      [-0.001, 0, 4, 0.001, 3, 12, 10, 9, { uv: { w: 0, h: 3, d: 8 }, faces: ['west', 'east'] }],
    ]],
    ["left_hind_leg", { pivot: [2, 1, 3.5] }, [
      [2, 0.999, 3, 5, 1.001, 4, 20, 14, { uv: { w: 3, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["left_front_leg", { pivot: [2, 1, 0.5] }, [
      [2, 0.999, 0, 5, 1.001, 1, 20, 13, { uv: { w: 3, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
  ],
  "bee#main": [
    ["front_legs", { pivot: [1.5, 2, -2] }, [
      [-3.5, 0, -2.001, 3.5, 2, -1.999, 26, 1, { uv: { w: 7, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_wing", { pivot: [-1.5, 9, -3], rotation: [0, -15.000035, 0] }, [
      [-10.501, 8.999, -3.001, -1.499, 9.001, 3.001, 0, 18, { uv: { w: 9, h: 0, d: 6 }, faces: ['up', 'down'] }],
    ]],
    ["left_wing", { pivot: [1.5, 9, -3], rotation: [0, 15.000035, 0] }, [
      [1.499, 8.999, -3.001, 10.501, 9.001, 3.001, 0, 18, { uv: { w: 9, h: 0, d: 6 }, mirror: true, faces: ['up', 'down'] }],
    ]],
    ["middle_legs", { pivot: [1.5, 2, 0] }, [
      [-3.5, 0, -0.001, 3.5, 2, 0.001, 26, 3, { uv: { w: 7, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 5, 0] }, [
      [-3.5, 2, -5, 3.5, 9, 5, 0, 0],
    ]],
    ["right_antenna", { pivot: [0, 7, -5] }, [
      [-2.5, 7, -8, -1.5, 9, -5, 2, 3],
    ]],
    ["stinger", { pivot: [0, 5, 0] }, [
      [-0.001, 5, 5, 0.001, 6, 7, 26, 7, { uv: { w: 0, h: 1, d: 2 }, faces: ['west', 'east'] }],
    ]],
    ["left_antenna", { pivot: [0, 7, -5] }, [
      [1.5, 7, -8, 2.5, 9, -5, 2, 0],
    ]],
    ["back_legs", { pivot: [1.5, 2, 2] }, [
      [-3.5, 0, 1.999, 3.5, 2, 2.001, 26, 5, { uv: { w: 7, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
  ],
  "bee_baby#main": [
    ["bone", { pivot: [0, 4.3333, -1.8567] }, [
      [1, 4, -4.02, 2, 6, -2.02, 6, 12],
      [-2, 4, -4.05, -1, 6, -2.05, 0, 12],
    ]],
    ["front_legs", { pivot: [0, 1, 0] }, [
      [-1.5, 0, -0.001, 1.5, 1, 0.001, 13, 0, { uv: { w: 3, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_wing", { pivot: [-1, 5, -1], rotation: [12.501939, 20.001957, 0] }, [
      [-4, 4.999, -1, -1, 5.001, 2, 3, 9, { uv: { w: 3, h: 0, d: 3 }, faces: ['up', 'down'] }],
    ]],
    ["left_wing", { pivot: [1, 5, -1], rotation: [12.501939, -20.001957, 0] }, [
      [1, 4.999, -1, 4, 5.001, 2, -3, 9, { uv: { w: 3, h: 0, d: 3 }, mirror: true, faces: ['up', 'down'] }],
    ]],
    ["middle_legs", { pivot: [0, 1, 1] }, [
      [-1.5, 0, 0.999, 1.5, 1, 1.001, 13, 1, { uv: { w: 3, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 3, 0.5] }, [
      [-2, 1, -2, 2, 5, 3, 0, 0],
    ]],
    ["stinger", { pivot: [0, 2.5, 3] }, [
      [-0.001, 2, 3, 0.001, 3, 4, 13, 2, { uv: { w: 0, h: 1, d: 1 }, faces: ['west', 'east'] }],
    ]],
    ["back_legs", { pivot: [0, 1, 2] }, [
      [-1.5, 0, 1.999, 1.5, 1, 2.001, 13, 2, { uv: { w: 3, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
  ],
  "camel#main": [
    ["right_front_leg", { pivot: [-4.9, 23, -10.5] }, [
      [-7.4, 0, -13, -2.4, 21, -8, 0, 26],
    ]],
    ["right_hind_leg", { pivot: [-4.9, 23, 9.5] }, [
      [-7.4, 0, 7, -2.4, 21, 12, 94, 16],
    ]],
    ["left_hind_leg", { pivot: [4.9, 23, 9.5] }, [
      [2.4, 0, 7, 7.4, 21, 12, 58, 16],
    ]],
    ["body", { pivot: [0, 20, 9.5] }, [
      [-7.5, 20, -14, 7.5, 32, 13, 0, 25],
    ]],
    ["head", { pivot: [0, 23, -10] }, [
      [-3.5, 22, -25, 3.5, 30, -6, 60, 24],
      [-3.5, 30, -25, 3.5, 44, -18, 21, 0],
      [-2.5, 39, -31, 2.5, 44, -25, 50, 0],
    ]],
    ["right_ear", { pivot: [-2.5, 44, -19.5] }, [
      [-5, 42.5, -20.5, -2, 43.5, -18.5, 67, 0],
    ]],
    ["left_ear", { pivot: [2.5, 44, -19.5] }, [
      [2, 42.5, -20.5, 5, 43.5, -18.5, 45, 0],
    ]],
    ["hump", { pivot: [0, 32, -0.5] }, [
      [-4.5, 32, -6, 4.5, 37, 5, 74, 0],
    ]],
    ["tail", { pivot: [0, 29, 13] }, [
      [-1.5, 15, 12.999, 1.5, 29, 13.001, 122, 0, { uv: { w: 3, h: 14, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_front_leg", { pivot: [4.9, 23, -10.5] }, [
      [2.4, 0, -13, 7.4, 21, -8, 0, 0],
    ]],
  ],
  "camel_baby#main": [
    ["right_front_leg", { pivot: [-3, 12.5, -5.5] }, [
      [-4.5, 0, -7, -1.5, 13, -4, 36, 14],
    ]],
    ["right_hind_leg", { pivot: [-3, 12.5, 5.5] }, [
      [-4.5, 0, 4, -1.5, 13, 7, 0, 38],
    ]],
    ["left_hind_leg", { pivot: [3, 12.5, 5.5] }, [
      [1.5, 0, 4, 4.5, 13, 7, 12, 38],
    ]],
    ["body", { pivot: [0, 17, 0] }, [
      [-4.5, 13, -8, 4.5, 21, 8, 0, 14],
    ]],
    ["head", { pivot: [0, 16, -7.5] }, [
      [-2.5, 14, -15, 2.5, 19, -8, 20, 0],
      [-2.5, 19, -15, 2.5, 28, -10, 0, 0],
      [-2.5, 24, -18, 2.5, 28, -15, 0, 14],
    ]],
    ["right_ear", { pivot: [-2.5, 27, -11.5] }, [
      [-5.5, 26.5, -12.5, -2.5, 27.5, -10.5, 37, 0],
    ]],
    ["left_ear", { pivot: [2.5, 27, -11.5] }, [
      [2.5, 26.5, -12.5, 5.5, 27.5, -10.5, 47, 0],
    ]],
    ["tail", { pivot: [0, 18.5, 8.05] }, [
      [-1.5, 10, 8.049, 1.5, 19, 8.051, 50, 38, { uv: { w: 3, h: 9, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_front_leg", { pivot: [3, 12.5, -5.5] }, [
      [1.5, 0, -7, 4.5, 13, -4, 48, 14],
    ]],
  ],
  "cod#main": [
    ["head", { pivot: [0, 2, 0] }, [
      [-1, 0, -3, 1, 4, 0, 11, 0],
    ]],
    ["nose", { pivot: [0, 2, -3] }, [
      [-1, 1, -4, 1, 4, -3, 0, 0],
    ]],
    ["left_fin", { pivot: [1, 1, 0], rotation: [0, 0, -45.000105] }, [
      [1, 0.999, -1, 3, 1.001, 1, 22, 4, { uv: { w: 2, h: 0, d: 2 }, faces: ['up', 'down'] }],
    ]],
    ["top_fin", { pivot: [0, 4, 0] }, [
      [-0.001, 4, -1, 0.001, 5, 5, 20, -6, { uv: { w: 0, h: 1, d: 6 }, faces: ['west', 'east'] }],
    ]],
    ["right_fin", { pivot: [-1, 1, 0], rotation: [0, 0, 45.000105] }, [
      [-3, 0.999, -1, -1, 1.001, 1, 22, 1, { uv: { w: 2, h: 0, d: 2 }, faces: ['up', 'down'] }],
    ]],
    ["body", { pivot: [0, 2, 0] }, [
      [-1, 0, 0, 1, 4, 7, 0, 0],
    ]],
    ["tail_fin", { pivot: [0, 2, 7] }, [
      [-0.001, 0, 7, 0.001, 4, 11, 22, 3, { uv: { w: 0, h: 4, d: 4 }, faces: ['west', 'east'] }],
    ]],
  ],
  "dolphin#main": [
    ["body", { pivot: [0, 2, -5] }, [
      [-4, 2, -5, 4, 9, 8, 22, 0],
    ]],
    ["head", { pivot: [0, 6, -8] }, [
      [-4, 2, -11, 4, 9, -5, 0, 0],
    ]],
    ["nose", { pivot: [0, 6, -8] }, [
      [-1, 2, -15, 1, 4, -11, 0, 13],
    ]],
    ["left_fin", { pivot: [2, 4, -1], rotation: [60.00014, 0, -120.000281] }, [
      [1.5, 4, -1, 2.5, 8, 6, 48, 20, { mirror: true }],
    ]],
    ["right_fin", { pivot: [-2, 4, -1], rotation: [60.00014, 0, 120.000281] }, [
      [-2.5, 4, -1, -1.5, 8, 6, 48, 20],
    ]],
    ["tail", { pivot: [0, 4.5, 6], rotation: [-6.000014, 0, 0] }, [
      [-2, 2, 6, 2, 7, 17, 0, 19],
    ]],
    ["tail_fin", { pivot: [0, 3.559242, 14.950697], rotation: [-6.000014, 0, 0] }, [
      [-5, 3.059242, 14.950697, 5, 4.059242, 20.950697, 19, 20],
    ]],
    ["back_fin", { pivot: [0, 2, -5], rotation: [60.00014, 0, 0] }, [
      [-0.5, -2, 3, 0.5, 2, 8, 51, 0],
    ]],
  ],
  "dolphin_baby#main": [
    ["body", { pivot: [0, 2.5, 0] }, [
      [-3, 0, -4, 3, 5, 4, 20, 0],
    ]],
    ["head", { pivot: [0, 1.5, -4] }, [
      [-3, 0, -8, 3, 5, -4, 0, 0],
    ]],
    ["nose", { pivot: [0, 1, -8] }, [
      [-1, 0, -10, 1, 2, -8, 0, 9],
    ]],
    ["left_fin", { pivot: [1.8, 1.65, -2.6], rotation: [50.002027, 0, -97.500228] }, [
      [1.3, 0.15, -3.1, 2.3, 3.15, 2.9, 34, 18],
    ]],
    ["right_fin", { pivot: [-1.8, 1.65, -2.6], rotation: [50.002027, 0, 97.500228] }, [
      [-2.3, 0.15, -3.1, -1.3, 3.15, 2.9, 48, 18, { mirror: true }],
    ]],
    ["tail", { pivot: [0, 1.5, 4] }, [
      [-2, 0, 4, 2, 3, 11, 0, 13],
    ]],
    ["tail_fin", { pivot: [0, 1.5, 10] }, [
      [-4, 1, 9, 4, 2, 13, 22, 13],
    ]],
    ["back_fin", { pivot: [0, 3.5, -2.7], rotation: [50.002027, 0, 0] }, [
      [-0.5, 1.5, -1.7, 0.5, 4.5, 2.3, 42, 0],
    ]],
  ],
  "goat#main": [
    ["head", { pivot: [1, 10, 0] }, [
      [-5, 19, -10, -2, 21, -9, 2, 61],
      [3, 19, -10, 6, 21, -9, 2, 61, { mirror: true }],
      [0.499, 6, -14, 0.501, 13, -9, 23, 52, { uv: { w: 0, h: 7, d: 5 }, mirror: true, faces: ['west', 'east'] }],
    ]],
    ["nose", { pivot: [1, 18, -8], rotation: [54.998219, 0, 0] }, [
      [-2, 15, -16, 3, 22, -6, 34, 46],
    ]],
    ["right_horn", { pivot: [1, 10, 0] }, [
      [-1.99, 19, -10, 0.01, 26, -8, 12, 55],
    ]],
    ["left_horn", { pivot: [1, 10, 0] }, [
      [0.99, 19, -10, 2.99, 26, -8, 12, 55],
    ]],
    ["right_front_leg", { pivot: [-3, 10, -6] }, [
      [-3, 0, -6, 0, 10, -3, 35, 2],
    ]],
    ["right_hind_leg", { pivot: [-3, 10, 4] }, [
      [-3, 0, 4, 0, 6, 7, 49, 29],
    ]],
    ["left_hind_leg", { pivot: [1, 10, 4] }, [
      [1, 0, 4, 4, 6, 7, 36, 29],
    ]],
    ["body", { pivot: [0, 0, 0] }, [
      [-4, 6, -7, 5, 17, 9, 1, 1],
      [-5, 4, -8, 6, 18, 3, 0, 28],
    ]],
    ["left_front_leg", { pivot: [1, 10, -6] }, [
      [1, 0, -6, 4, 10, -3, 49, 2],
    ]],
  ],
  "goat_baby#main": [
    ["head", { pivot: [0, 8.5, -3], rotation: [24.998149, 0, 0] }, [
      [-2, 8.3126, -8.1548, 2, 12.3126, -2.1548, 0, 0],
    ]],
    ["right_horn", { pivot: [-1.5, 9.436893, -4.540205], rotation: [2.498096, 0, 0] }, [
      [-1.5, 11.936893, -4.540205, -0.5, 13.936893, -3.540205, 24, 0, { mirror: true }],
    ]],
    ["left_horn", { pivot: [-1.5, 9.436893, -4.540205], rotation: [2.498096, 0, 0] }, [
      [0.5, 11.936893, -4.540205, 1.5, 13.936893, -3.540205, 24, 0, { mirror: true }],
    ]],
    ["HeadMain", { pivot: [0, 9.201632, -4.60131], rotation: [24.998149, 0, 0] }, [
      [-2, 7.701632, -8.60131, 2, 11.701632, -2.60131, 0, 0],
    ]],
    ["right_ear", { pivot: [-1.7, 10.657319, -3.845681], rotation: [28.298052, -26.946716, 13.711293] }, [
      [-3.7, 10.157319, -4.345681, -1.7, 11.157319, -3.345681, 0, 12, { mirror: true }],
    ]],
    ["left_ear", { pivot: [1.7, 10.657319, -3.845681], rotation: [28.298052, 26.946716, -13.711293] }, [
      [1.7, 10.157319, -4.345681, 3.7, 11.157319, -3.345681, 0, 12],
    ]],
    ["right_front_leg", { pivot: [-1.5, 4.5, -2] }, [
      [-2.5, 0, -3, -0.5, 5, -1, 21, 5],
    ]],
    ["right_hind_leg", { pivot: [-1.5, 4.5, 3] }, [
      [-2.5, 0, 2, -0.5, 5, 4, 21, 12],
    ]],
    ["left_hind_leg", { pivot: [1.5, 4.5, 3] }, [
      [0.5, 0, 2, 2.5, 5, 4, 29, 12],
    ]],
    ["body", { pivot: [0, 6.2, 0] }, [
      [-3, 3.5, -4.5, 3, 8.5, 4.5, 0, 10],
      [-2.5, 4.4, -4, 2.5, 8.4, 4, 0, 24],
    ]],
    ["left_front_leg", { pivot: [1.5, 4.5, -2] }, [
      [0.5, 0, -3, 2.5, 5, -1, 29, 5],
    ]],
  ],
  "hoglin#main": [
    ["head", { pivot: [0, 22, -12], rotation: [49.999735, 0, 0] }, [
      [-7, 19, -31, 7, 25, -12, 61, 1],
    ]],
    ["right_horn", { pivot: [-7, 11.52192, -18.181411], rotation: [49.999735, 0, 0] }, [
      [-8, 11.52192, -19.181411, -6, 22.52192, -17.181411, 10, 13],
    ]],
    ["left_horn", { pivot: [7, 11.52192, -18.181411], rotation: [49.999735, 0, 0] }, [
      [6, 11.52192, -19.181411, 8, 22.52192, -17.181411, 1, 13],
    ]],
    ["right_ear", { pivot: [-6, 20.987458, -15.460456], rotation: [42.393859, 29.498513, 28.340824] }, [
      [-12, 20.987458, -17.460456, -6, 21.987458, -13.460456, 1, 1],
    ]],
    ["left_ear", { pivot: [6, 20.987458, -15.460456], rotation: [42.393859, -29.498513, -28.340824] }, [
      [6, 20.987458, -17.460456, 12, 21.987458, -13.460456, 1, 6],
    ]],
    ["right_front_leg", { pivot: [-4, 14, -8.5] }, [
      [-7, 0, -11.5, -1, 14, -5.5, 66, 42],
    ]],
    ["right_hind_leg", { pivot: [-5, 11, 10] }, [
      [-7.5, 0, 7.5, -2.5, 11, 12.5, 21, 45],
    ]],
    ["left_hind_leg", { pivot: [5, 11, 10] }, [
      [2.5, 0, 7.5, 7.5, 11, 12.5, 0, 45],
    ]],
    ["body", { pivot: [0, 17, 0] }, [
      [-8, 10, -13, 8, 24, 13, 1, 1],
    ]],
    ["mane", { pivot: [0, 31, -7] }, [
      [-0.001, 20.999, -16.001, 0.001, 31.001, 3.001, 90, 33, { uv: { w: 0, h: 10, d: 19 }, faces: ['west', 'east'] }],
    ]],
    ["left_front_leg", { pivot: [4, 14, -8.5] }, [
      [1, 0, -11.5, 7, 14, -5.5, 41, 42],
    ]],
  ],
  "hoglin_baby#main": [
    ["head", { pivot: [0, 11, -7], rotation: [50.002027, 0, 0] }, [
      [-5, 9.2605, -17.547, 5, 13.2605, -5.547, 0, 0],
      [-7, 10.0981, -15.4879, -5, 15.0981, -13.4879, 44, 29],
      [5, 10.0981, -15.4879, 7, 15.0981, -13.4879, 52, 29],
    ]],
    ["right_ear", { pivot: [-5, 10.49366, -8.730208], rotation: [37.454541, 35.934423, 37.454541] }, [
      [-10.1, 9.99366, -10.730208, -4.1, 10.99366, -6.730208, 32, 5],
    ]],
    ["left_ear", { pivot: [5, 10.49366, -8.730208], rotation: [37.454541, -35.934423, -37.454541] }, [
      [4.1, 9.99366, -10.730208, 10.1, 10.99366, -6.730208, 32, 0, { mirror: true }],
    ]],
    ["right_front_leg", { pivot: [-2.5, 6, -4.5] }, [
      [-4, 0, -6, -1, 6, -3, 0, 38],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 6, 4.5] }, [
      [-4, 0, 3, -1, 6, 6, 0, 47],
    ]],
    ["left_hind_leg", { pivot: [2.5, 6, 4.5] }, [
      [1, 0, 3, 4, 6, 6, 12, 47],
    ]],
    ["body", { pivot: [0, 0, 0] }, [
      [-4.02, 5.98, -7.02, 4.02, 14.02, 7.02, 0, 16, { uv: { w: 8, h: 8, d: 14 } }],
      [-0.02, 11.98, -8.02, 0.02, 18.02, 3.02, 24, 39, { uv: { w: 0, h: 6, d: 11 }, faces: ['west', 'east'] }],
    ]],
    ["left_front_leg", { pivot: [2.5, 6, -4.5] }, [
      [1, 0, -6, 4, 6, -3, 12, 38],
    ]],
  ],
  "llama#decor": [
    ["head", { pivot: [0, 17, -6] }, [
      [-2.5, 26.5, -16.5, 2.5, 31.5, -6.5, 0, 0, { uv: { w: 4, h: 4, d: 9 } }],
      [-4.5, 14.5, -12.5, 4.5, 33.5, -5.5, 0, 14, { uv: { w: 8, h: 18, d: 6 } }],
      [-4.5, 32.5, -10.5, -0.5, 36.5, -7.5, 17, 0, { uv: { w: 3, h: 3, d: 2 } }],
      [0.5, 32.5, -10.5, 4.5, 36.5, -7.5, 17, 0, { uv: { w: 3, h: 3, d: 2 } }],
    ]],
    ["right_front_leg", { pivot: [-3.5, 14, -5] }, [
      [-6, -0.5, -7.5, -1, 14.5, -2.5, 29, 29, { uv: { w: 4, h: 14, d: 4 } }],
    ]],
    ["right_hind_leg", { pivot: [-3.5, 14, 6] }, [
      [-6, -0.5, 3.5, -1, 14.5, 8.5, 29, 29, { uv: { w: 4, h: 14, d: 4 } }],
    ]],
    ["right_chest", { pivot: [-8.5, 21, 3], rotation: [180, 89.99979, -180] }, [
      [-12, 12.5, 2.5, -3, 21.5, 6.5, 45, 28, { uv: { w: 8, h: 8, d: 3 } }],
    ]],
    ["left_hind_leg", { pivot: [3.5, 14, 6] }, [
      [1, -0.5, 3.5, 6, 14.5, 8.5, 29, 29, { uv: { w: 4, h: 14, d: 4 } }],
    ]],
    ["body", { pivot: [0, 19, 2], rotation: [90.00021, 0, 0] }, [
      [-6.5, 10.5, -5.5, 6.5, 29.5, 5.5, 29, 0, { uv: { w: 12, h: 18, d: 10 } }],
    ]],
    ["left_front_leg", { pivot: [3.5, 14, -5] }, [
      [1, -0.5, -7.5, 6, 14.5, -2.5, 29, 29, { uv: { w: 4, h: 14, d: 4 } }],
    ]],
    ["left_chest", { pivot: [5.5, 21, 3], rotation: [180, 89.99979, -180] }, [
      [2, 12.5, 2.5, 11, 21.5, 6.5, 45, 41, { uv: { w: 8, h: 8, d: 3 } }],
    ]],
  ],
  "llama#main": [
    ["head", { pivot: [0, 17, -6] }, [
      [-2, 27, -16, 2, 31, -7, 0, 0],
      [-4, 15, -12, 4, 33, -6, 0, 14],
      [-4, 33, -10, -1, 36, -8, 17, 0],
      [1, 33, -10, 4, 36, -8, 17, 0],
    ]],
    ["right_front_leg", { pivot: [-3.5, 14, -5] }, [
      [-5.5, 0, -7, -1.5, 14, -3, 29, 29],
    ]],
    ["right_hind_leg", { pivot: [-3.5, 14, 6] }, [
      [-5.5, 0, 4, -1.5, 14, 8, 29, 29],
    ]],
    ["right_chest", { pivot: [-8.5, 21, 3], rotation: [180, 89.99979, -180] }, [
      [-11.5, 13, 3, -3.5, 21, 6, 45, 28],
    ]],
    ["left_hind_leg", { pivot: [3.5, 14, 6] }, [
      [1.5, 0, 4, 5.5, 14, 8, 29, 29],
    ]],
    ["body", { pivot: [0, 19, 2], rotation: [90.00021, 0, 0] }, [
      [-6, 11, -5, 6, 29, 5, 29, 0],
    ]],
    ["left_front_leg", { pivot: [3.5, 14, -5] }, [
      [1.5, 0, -7, 5.5, 14, -3, 29, 29],
    ]],
    ["left_chest", { pivot: [5.5, 21, 3], rotation: [180, 89.99979, -180] }, [
      [2.5, 13, 3, 10.5, 21, 6, 45, 41],
    ]],
  ],
  "llama_baby#decor": [
    ["head", { pivot: [0, 12, -4] }, [
      [-3.2, 9.8, -8.2, 3.2, 21.2, -3.8, 0, 0, { uv: { w: 6, h: 11, d: 4 } }],
      [-1.7, 15.8, -11.2, 1.7, 19.2, -7.8, 0, 15, { uv: { w: 3, h: 3, d: 3 } }],
      [0.3, 20.8, -7.2, 2.7, 23.2, -4.8, 20, 4, { uv: { w: 2, h: 2, d: 2 } }],
      [-2.7, 20.8, -7.2, -0.3, 23.2, -4.8, 20, 0, { uv: { w: 2, h: 2, d: 2 } }],
    ]],
    ["right_front_leg", { pivot: [-2.5, 7.5, -3.5] }, [
      [-4.1, -0.2, -5.2, -0.7, 8.2, -1.8, 0, 34, { uv: { w: 3, h: 8, d: 3 } }],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 7.5, 4.5] }, [
      [-4.1, -0.2, 2.8, -0.7, 8.2, 6.2, 0, 45, { uv: { w: 3, h: 8, d: 3 } }],
    ]],
    ["right_chest", { pivot: [-8.5, 20, 3], rotation: [180, 89.99979, -180] }, [
      [-11.7, 11.8, 2.8, -3.3, 20.2, 6.2, 45, 28, { uv: { w: 8, h: 8, d: 3 } }],
    ]],
    ["left_hind_leg", { pivot: [2.5, 7.5, 4.5] }, [
      [0.7, -0.2, 2.8, 4.1, 8.2, 6.2, 12, 45, { uv: { w: 3, h: 8, d: 3 } }],
    ]],
    ["body", { pivot: [0, 10, 2.5] }, [
      [-4.2, 6.8, -6.2, 4.2, 13.2, 7.2, 0, 15, { uv: { w: 8, h: 6, d: 13 } }],
    ]],
    ["left_front_leg", { pivot: [2.5, 7.5, -3.5] }, [
      [0.7, -0.2, -5.2, 4.1, 8.2, -1.8, 12, 34, { uv: { w: 3, h: 8, d: 3 } }],
    ]],
    ["left_chest", { pivot: [5.5, 20, 3], rotation: [180, 89.99979, -180] }, [
      [2.3, 11.8, 2.8, 10.7, 20.2, 6.2, 45, 41, { uv: { w: 8, h: 8, d: 3 } }],
    ]],
  ],
  "llama_baby#main": [
    ["head", { pivot: [0, 12, -4] }, [
      [-3, 10, -8, 3, 21, -4, 0, 0],
      [-1.5, 16, -11, 1.5, 19, -8, 0, 15],
      [0.5, 21, -7, 2.5, 23, -5, 20, 4],
      [-2.5, 21, -7, -0.5, 23, -5, 20, 0],
    ]],
    ["right_front_leg", { pivot: [-2.5, 7.5, -3.5] }, [
      [-3.9, 0, -5, -0.9, 8, -2, 0, 34],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 7.5, 4.5] }, [
      [-3.9, 0, 3, -0.9, 8, 6, 0, 45],
    ]],
    ["right_chest", { pivot: [-8.5, 20, 3], rotation: [180, 89.99979, -180] }, [
      [-11.5, 12, 3, -3.5, 20, 6, 45, 28],
    ]],
    ["left_hind_leg", { pivot: [2.5, 7.5, 4.5] }, [
      [0.9, 0, 3, 3.9, 8, 6, 12, 45],
    ]],
    ["body", { pivot: [0, 10, 2.5] }, [
      [-4, 7, -6, 4, 13, 7, 0, 15],
    ]],
    ["left_front_leg", { pivot: [2.5, 7.5, -3.5] }, [
      [0.9, 0, -5, 3.9, 8, -2, 12, 34],
    ]],
    ["left_chest", { pivot: [5.5, 20, 3], rotation: [180, 89.99979, -180] }, [
      [2.5, 12, 3, 10.5, 20, 6, 45, 41],
    ]],
  ],
  "zombie_nautilus#corals": [
    ["yellow_coral_second", { pivot: [8, 14.5, 4], rotation: [0, -45.000105, 0] }, [
      [3.5, 10, 3.999, 9.5, 18, 4.001, 0, 85, { uv: { w: 6, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["yellow_coral_first", { pivot: [8, 14.5, 2], rotation: [0, 45.000105, 0] }, [
      [3.5, 10, 1.999, 9.5, 18, 2.001, 0, 85, { uv: { w: 6, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["red_coral_second", { pivot: [7.5, 4.5, -7.5], rotation: [0, -47.498201, 0] }, [
      [5, 0, -7.501, 9, 10, -7.499, 0, 112, { uv: { w: 4, h: 10, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["red_coral_first", { pivot: [8, 3.5, -9], rotation: [0, 45.000105, 0] }, [
      [3.5, -1, -9.001, 9.5, 9, -8.999, 0, 112, { uv: { w: 6, h: 10, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["blue_second", { pivot: [-6, 3.5, -5.5], rotation: [0, 45.000105, 0] }, [
      [-9.5, -1, -5.501, -4.5, 9, -5.499, 0, 102, { uv: { w: 5, h: 10, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["blue_first", { pivot: [-6, 3.5, -3.5], rotation: [0, -45.000105, 0] }, [
      [-9.5, -1, -3.501, -4.5, 9, -3.499, 0, 102, { uv: { w: 5, h: 10, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["pink_coral", { pivot: [-4.5, 21.5, 2] }, [
      [-9, 16.999, 2, -3, 17.001, 10, -8, 94, { uv: { w: 6, h: 0, d: 8 }, faces: ['up', 'down'] }],
    ]],
    ["pink_coral_second", { pivot: [-6, 17, 6], rotation: [0, 0, -90.00021] }, [
      [-9, 16.999, 2, -3, 17.001, 10, -8, 94, { uv: { w: 6, h: 0, d: 8 }, faces: ['up', 'down'] }],
    ]],
  ],
  "nautilus#main": [
    ["shell", { pivot: [0, 8, -1] }, [
      [-7, 8, -8, 7, 18, 8, 0, 0],
      [-7, 0, -8, 7, 8, 12, 0, 26],
      [-7, 0, 4.999, 7, 8, 5.001, 48, 26, { uv: { w: 14, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 3.5, 6.3] }, [
      [-5, 0.01, 3.3, 5, 8.01, 17.3, 0, 54],
      [-5, 0.01, 13.299, 5, 8.01, 13.301, 0, 76, { uv: { w: 10, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["lower_mouth", { pivot: [0, 2.01, 13.3] }, [
      [-4.999, -0.009, 13.301, 4.999, 3.989, 17.299, 54, 62, { uv: { w: 10, h: 4, d: 4 } }],
    ]],
    ["upper_mouth", { pivot: [0, 6.01, 13.3] }, [
      [-4.999, 4.011, 13.301, 4.999, 8.009, 17.299, 54, 54, { uv: { w: 10, h: 4, d: 4 } }],
    ]],
    ["inner_mouth", { pivot: [0, 4.01, 13.8] }, [
      [-3, 2.01, 13.3, 3, 6.01, 17.3, 54, 70],
    ]],
  ],
  "nautilus_baby#main": [
    ["shell", { pivot: [2.5, 4, -2.5] }, [
      [-3.5, 4, -3.5, 3.5, 8, 3.5, 0, 0],
      [-3.5, 0, -3.5, 3.5, 4, 5.5, 0, 11],
      [-3.5, 0, 2.499, 3.5, 4, 2.501, 23, 11, { uv: { w: 7, h: 4, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 1, 2.5] }, [
      [-2.5, 0.01, 1.5, 2.5, 4.01, 8.5, 0, 24],
      [-2.5, 0.01, 6.599, 2.5, 4.01, 6.601, 0, 35, { uv: { w: 5, h: 4, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["lower_mouth", { pivot: [0, 1.01, 6.4] }, [
      [-2.499, 0.011, 6.401, 2.499, 2.009, 8.399, 24, 28, { uv: { w: 5, h: 2, d: 2 } }],
    ]],
    ["upper_mouth", { pivot: [0, 3.01, 6.4] }, [
      [-2.499, 2.011, 6.401, 2.499, 4.009, 8.399, 24, 24, { uv: { w: 5, h: 2, d: 2 } }],
    ]],
    ["inner_mouth", { pivot: [0, 2.01, 7.4] }, [
      [-1.5, 1.01, 6.4, 1.5, 3.01, 8.4, 24, 32],
    ]],
  ],
  "panda#main": [
    ["head", { pivot: [0, 12.5, -17] }, [
      [-6.5, 7.5, -21, 6.5, 17.5, -12, 0, 6],
      [-3.5, 7.5, -23, 3.5, 12.5, -21, 45, 16],
      [3.5, 16.5, -18, 8.5, 20.5, -17, 52, 25],
      [-8.5, 16.5, -18, -3.5, 20.5, -17, 52, 25],
    ]],
    ["right_front_leg", { pivot: [-5.5, 9, -9] }, [
      [-8.5, 0, -12, -2.5, 9, -6, 40, 0],
    ]],
    ["right_hind_leg", { pivot: [-5.5, 9, 9] }, [
      [-8.5, 0, 6, -2.5, 9, 12, 40, 0],
    ]],
    ["left_hind_leg", { pivot: [5.5, 9, 9] }, [
      [2.5, 0, 6, 8.5, 9, 12, 40, 0],
    ]],
    ["body", { pivot: [0, 14, 0], rotation: [90.00021, 0, 0] }, [
      [-9.5, 1, -6.5, 9.5, 27, 6.5, 0, 25],
    ]],
    ["left_front_leg", { pivot: [5.5, 9, -9] }, [
      [2.5, 0, -12, 8.5, 9, -6, 40, 0],
    ]],
  ],
  "panda_baby#main": [
    ["head", { pivot: [0, 5, -3] }, [
      [-3.5, 2, -8, 3.5, 8, -3, 0, 0],
      [-2, 2, -9, 2, 4, -8, 24, 6],
      [-4.5, 6, -6.5, -1.5, 9, -5.5, 24, 0],
      [1.5, 6, -6.5, 4.5, 9, -5.5, 33, 0],
    ]],
    ["right_front_leg", { pivot: [-3, 2, -1.5] }, [
      [-4.5, 0, -3, -1.5, 2, 0, 0, 29],
    ]],
    ["right_hind_leg", { pivot: [-3, 2, 6.5] }, [
      [-4.5, 0, 5, -1.5, 2, 8, 0, 34],
    ]],
    ["left_hind_leg", { pivot: [3, 2, 6.5] }, [
      [1.5, 0, 5, 4.5, 2, 8, 12, 34],
    ]],
    ["body", { pivot: [0, 5.5, 2.5] }, [
      [-4.5, 2, -3, 4.5, 9, 8, 0, 11],
    ]],
    ["left_front_leg", { pivot: [3, 2, -1.5] }, [
      [1.5, 0, -3, 4.5, 2, 0, 12, 29],
    ]],
  ],
  "polar_bear#main": [
    ["head", { pivot: [0, 16.8032, -19.2] }, [
      [-4.2, 12.0032, -22.8, 4.2, 20.4032, -14.4, 0, 0, { uv: { w: 7, h: 7, d: 7 } }],
      [-3, 12.0032, -26.4, 3, 15.6032, -22.8, 0, 44, { uv: { w: 5, h: 3, d: 3 } }],
      [-5.4, 19.2032, -20.4, -3, 21.6032, -19.2, 26, 0, { uv: { w: 2, h: 2, d: 1 } }],
      [3, 19.2032, -20.4, 5.4, 21.6032, -19.2, 26, 0, { uv: { w: 2, h: 2, d: 1 }, mirror: true }],
    ]],
    ["right_front_leg", { pivot: [-4.2, 12.0032, -9.6] }, [
      [-6.6, 0.0032, -12, -1.8, 12.0032, -4.8, 50, 40, { uv: { w: 4, h: 10, d: 6 } }],
    ]],
    ["right_hind_leg", { pivot: [-5.4, 12.0032, 7.2] }, [
      [-7.8, 0.0032, 4.8, -3, 12.0032, 14.4, 50, 22, { uv: { w: 4, h: 10, d: 8 } }],
    ]],
    ["left_hind_leg", { pivot: [5.4, 12.0032, 7.2] }, [
      [3, 0.0032, 4.8, 7.8, 12.0032, 14.4, 50, 22, { uv: { w: 4, h: 10, d: 8 } }],
    ]],
    ["body", { pivot: [-2.4, 18.0032, 14.4], rotation: [90.00021, 0, 0] }, [
      [-8.4, 16.8032, 6, 8.4, 33.6032, 19.2, 0, 19, { uv: { w: 14, h: 14, d: 11 } }],
      [-7.2, 33.6032, 6, 7.2, 48.0032, 18, 39, 0, { uv: { w: 12, h: 12, d: 10 } }],
    ]],
    ["left_front_leg", { pivot: [4.2, 12.0032, -9.6] }, [
      [1.8, 0.0032, -12, 6.6, 12.0032, -4.8, 50, 40, { uv: { w: 4, h: 10, d: 6 } }],
    ]],
  ],
  "polar_bear_baby#main": [
    ["head", { pivot: [0, 5.375, -5.75] }, [
      [-3, 3, -10, 3, 8, -6, 0, 0],
      [-2, 3, -12, 2, 5, -10, 20, 3],
      [-4, 7, -8.5, -2, 9, -7.5, 20, 0],
      [2, 7, -8.5, 4, 9, -7.5, 26, 0],
    ]],
    ["right_front_leg", { pivot: [-2.5, 2.5, -4.5] }, [
      [-4, 0, -6, -1, 3, -3, 0, 28],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 2.5, 4.5] }, [
      [-4, 0, 3, -1, 3, 6, 0, 34],
    ]],
    ["left_hind_leg", { pivot: [2.5, 2.5, 4.5] }, [
      [1, 0, 3, 4, 3, 6, 12, 34],
    ]],
    ["body", { pivot: [0, 6.5, 0] }, [
      [-4, 3, -6, 4, 10, 6, 0, 9],
    ]],
    ["left_front_leg", { pivot: [2.5, 2.5, -4.5] }, [
      [1, 0, -6, 4, 3, -3, 12, 28],
    ]],
  ],
  "pufferfish_big#main": [
    ["left_blue_fin", { pivot: [4, 9, -2] }, [
      [4, 8, -3, 6, 9, -1, 24, 3],
    ]],
    ["top_back_fin", { pivot: [0, 10, 4], rotation: [-45.000105, 0, 0] }, [
      [-4, 10, 3.999, 4, 11, 4.001, 23, 18, { uv: { w: 8, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["top_middle_fin", { pivot: [0, 10, 0] }, [
      [-4, 10, 0, 4, 11, 1, 14, 16],
    ]],
    ["bottom_front_fin", { pivot: [0, 2, -4], rotation: [-45.000105, 0, 0] }, [
      [-4, 1, -4.001, 4, 2, -3.999, 15, 20, { uv: { w: 8, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_front_fin", { pivot: [-4, 2, -4], rotation: [0, -45.000105, 0] }, [
      [-5, 2, -4.001, -4, 10, -3.999, 5, 17, { uv: { w: 1, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 2, 0] }, [
      [-4, 2, -4, 4, 10, 4, 0, 0],
    ]],
    ["bottom_back_fin", { pivot: [0, 2, 4], rotation: [45.000105, 0, 0] }, [
      [-4, 1, 3.999, 4, 2, 4.001, 15, 20, { uv: { w: 8, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_blue_fin", { pivot: [-4, 9, -2] }, [
      [-6, 8, -3, -4, 9, -1, 24, 0],
    ]],
    ["left_front_fin", { pivot: [4, 2, -4], rotation: [0, 45.000105, 0] }, [
      [4, 2, -4.001, 5, 10, -3.999, 1, 17, { uv: { w: 1, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["bottom_middle_fin", { pivot: [0, 2, 0] }, [
      [-4, 1, -0.001, 4, 2, 0.001, 15, 20, { uv: { w: 8, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["left_back_fin", { pivot: [4, 2, 4], rotation: [0, -45.000105, 0] }, [
      [4, 2, 3.999, 5, 10, 4.001, 9, 17, { uv: { w: 1, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["right_back_fin", { pivot: [-4, 2, 4], rotation: [0, 45.000105, 0] }, [
      [-5, 2, 3.999, -4, 10, 4.001, 9, 17, { uv: { w: 1, h: 8, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["top_front_fin", { pivot: [0, 10, -4], rotation: [45.000105, 0, 0] }, [
      [-4, 10, -4.001, 4, 11, -3.999, 15, 17, { uv: { w: 8, h: 1, d: 0 }, faces: ['south', 'north'] }],
    ]],
  ],
  "salmon#main": [
    ["head", { pivot: [0, 4, -7.2] }, [
      [-1, 2, -10.2, 1, 6, -7.2, 22, 0],
    ]],
    ["left_fin", { pivot: [1.5, 2.5, -7.2], rotation: [0, 0, -45.000105] }, [
      [1.5, 2.499, -7.2, 3.5, 2.501, -5.2, 0, 0, { uv: { w: 2, h: 0, d: 2 }, faces: ['up', 'down'] }],
    ]],
    ["body_back", { pivot: [0, 4, 0.8] }, [
      [-1.5, 1.5, 0.8, 1.5, 6.5, 8.8, 0, 13],
    ]],
    ["top_back_fin", { pivot: [0, 8.5, -0.2] }, [
      [-0.001, 6.5, -0.2, 0.001, 8.5, 3.8, 0, 2, { uv: { w: 0, h: 2, d: 4 }, faces: ['west', 'east'] }],
    ]],
    ["back_fin", { pivot: [0, 4, 8.8] }, [
      [-0.001, 1.5, 8.8, 0.001, 6.5, 14.8, 20, 10, { uv: { w: 0, h: 5, d: 6 }, faces: ['west', 'east'] }],
    ]],
    ["right_fin", { pivot: [-1.5, 2.5, -7.2], rotation: [0, 0, 45.000105] }, [
      // texOffs(-4, 0) puts up at U [-2, 0] outside the atlas. Only down has nonzero in-atlas area.
      [-3.5, 2.499, -7.2, -1.5, 2.501, -5.2, -4, 0, { uv: { w: 2, h: 0, d: 2 }, faces: ['down'] }],
    ]],
    ["body_front", { pivot: [0, 4, -7.2] }, [
      [-1.5, 1.5, -7.2, 1.5, 6.5, 0.8, 0, 0],
    ]],
    ["top_front_fin", { pivot: [0, 8.5, -2.2] }, [
      [-0.001, 6.5, -2.2, 0.001, 8.5, 0.8, 2, 1, { uv: { w: 0, h: 2, d: 3 }, faces: ['west', 'east'] }],
    ]],
  ],
  "sniffer#main": [
    ["right_front_leg", { pivot: [-7.5, 9, -15] }, [
      [-11, 0, -19, -4, 10, -11, 32, 87],
    ]],
    ["right_hind_leg", { pivot: [-7.5, 9, 15] }, [
      [-11, 0, 11, -4, 10, 19, 32, 123],
    ]],
    ["right_mid_leg", { pivot: [-7.5, 9, 0] }, [
      [-11, 0, -4, -4, 10, 4, 32, 105],
    ]],
    ["left_hind_leg", { pivot: [7.5, 9, 15] }, [
      [4, 0, 11, 11, 10, 19, 0, 123],
    ]],
    ["body", { pivot: [0, 19, 0] }, [
      [-12.5, 4, -20, 12.5, 33, 20, 62, 68],
      [-13, 8.5, -20.5, 13, 33.5, 20.5, 62, 0, { uv: { w: 25, h: 24, d: 40 } }],
      [-12.5, 6.999, -20, 12.5, 7.001, 20, 87, 68, { uv: { w: 25, h: 0, d: 40 }, faces: ['up', 'down'] }],
    ]],
    ["head", { pivot: [0, 12.5, -19.48] }, [
      [-6.5, 2, -30.98, 6.5, 20, -19.98, 8, 15],
      [-6.5, 4.999, -30.98, 6.5, 5.001, -19.98, 8, 4, { uv: { w: 13, h: 0, d: 11 }, faces: ['up', 'down'] }],
    ]],
    ["nose", { pivot: [0, 17, -30.98] }, [
      [-6.5, 17, -39.98, 6.5, 19, -30.98, 10, 45],
    ]],
    ["lower_beak", { pivot: [0, 10, -31.98] }, [
      [-6.5, 5, -39.98, 6.5, 17, -30.98, 10, 57],
    ]],
    ["right_ear", { pivot: [-6.51, 20, -23.99] }, [
      [-7.51, 1, -26.99, -6.51, 20, -19.99, 48, 0],
    ]],
    ["left_ear", { pivot: [6.51, 20, -23.99] }, [
      [6.51, 1, -26.99, 7.51, 20, -19.99, 2, 0],
    ]],
    ["left_mid_leg", { pivot: [7.5, 9, 0] }, [
      [4, 0, -4, 11, 10, 4, 0, 105],
    ]],
    ["left_front_leg", { pivot: [7.5, 9, -15] }, [
      [4, 0, -19, 11, 10, -11, 0, 87],
    ]],
  ],
  "sniffer_baby#main": [
    ["right_front_leg", { pivot: [-4, 4, -7] }, [
      [-6, 0, -9, -2, 5, -5, 0, 69],
    ]],
    ["right_hind_leg", { pivot: [-4, 4, 7] }, [
      [-6, 0, 5, -2, 5, 9, 0, 87],
    ]],
    ["right_mid_leg", { pivot: [-4, 4, 0] }, [
      [-6, 0, -2, -2, 5, 2, 0, 78],
    ]],
    ["left_hind_leg", { pivot: [4, 4, 7] }, [
      [2, 0, 5, 6, 5, 9, 16, 87],
    ]],
    ["body", { pivot: [6, 3, -9.5] }, [
      [-7.25, 2.75, -10.25, 7.25, 17.25, 10.25, 0, 35, { uv: { w: 14, h: 14, d: 20 } }],
      [-7, 2, -10, 7, 17, 10, 0, 0],
      [-7, 2.999, -10, 7, 3.001, 10, 68, 0, { uv: { w: 14, h: 0, d: 20 }, faces: ['up', 'down'] }],
    ]],
    ["head", { pivot: [0, 7.75, -9.5] }, [
      [-5, 3, -17, 5, 12, -8, 68, 20],
      [-5, 3.999, -17, 5, 4.001, -8, 88, 20, { uv: { w: 10, h: 0, d: 9 }, faces: ['up', 'down'] }],
    ]],
    ["nose", { pivot: [0, 9, -19] }, [
      [-5, 9, -21, 5, 12, -17, 68, 47],
    ]],
    ["lower_beak", { pivot: [0, 6.5, -19] }, [
      [-5, 4, -21, 5, 9, -17, 68, 38],
    ]],
    ["right_ear", { pivot: [-5, 12, -11] }, [
      [-6, 1, -13, -5, 12, -10, 96, 38],
    ]],
    ["left_ear", { pivot: [5, 12, -11] }, [
      [5, 1, -13, 6, 12, -10, 104, 38],
    ]],
    ["left_mid_leg", { pivot: [4, 4, 0] }, [
      [2, 0, -2, 6, 5, 2, 16, 78],
    ]],
    ["left_front_leg", { pivot: [4, 4, -7] }, [
      [2, 0, -9, 6, 5, -5, 16, 69],
    ]],
  ],
  "tadpole#main": [
    ["tail", { pivot: [0, 2, 0] }, [
      [-0.001, 1, 0, 0.001, 3, 7, 0, 0, { uv: { w: 0, h: 2, d: 7 }, faces: ['west', 'east'] }],
    ]],
    ["body", { pivot: [0, 2, -3] }, [
      [-1.5, 1, -3, 1.5, 3, 0, 0, 0],
    ]],
  ],
  "tropical_fish_large#main": [
    ["left_fin", { pivot: [1, 4, 0], rotation: [0, -45.000105, 0] }, [
      [1, 2, -0.001, 3, 4, 0.001, 2, 12, { uv: { w: 2, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["top_fin", { pivot: [0, 8, -3] }, [
      [-0.001, 8, -3, 0.001, 12, 3, 20, 11, { uv: { w: 0, h: 4, d: 6 }, faces: ['west', 'east'] }],
    ]],
    ["tail", { pivot: [0, 5, 3] }, [
      [-0.001, 2, 3, 0.001, 8, 8, 21, 16, { uv: { w: 0, h: 6, d: 5 }, faces: ['west', 'east'] }],
    ]],
    ["right_fin", { pivot: [-1, 4, 0], rotation: [0, 45.000105, 0] }, [
      [-3, 2, -0.001, -1, 4, 0.001, 2, 16, { uv: { w: 2, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 5, 0] }, [
      [-1, 2, -3, 1, 8, 3, 0, 20],
    ]],
    ["bottom_fin", { pivot: [0, 2, -3] }, [
      [-0.001, -2, -3, 0.001, 2, 3, 20, 21, { uv: { w: 0, h: 4, d: 6 }, faces: ['west', 'east'] }],
    ]],
  ],
  "tropical_fish_small#main": [
    ["left_fin", { pivot: [1, 1.5, 0], rotation: [0, -45.000105, 0] }, [
      [1, 0.5, -0.001, 3, 2.5, 0.001, 2, 12, { uv: { w: 2, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["top_fin", { pivot: [0, 3.5, -3] }, [
      [-0.001, 3.5, -3, 0.001, 6.5, 3, 10, -5, { uv: { w: 0, h: 3, d: 6 }, faces: ['west', 'east'] }],
    ]],
    ["tail", { pivot: [0, 2, 3] }, [
      [-0.001, 0.5, 3, 0.001, 3.5, 9, 22, -6, { uv: { w: 0, h: 3, d: 6 }, faces: ['west', 'east'] }],
    ]],
    ["right_fin", { pivot: [-1, 1.5, 0], rotation: [0, 45.000105, 0] }, [
      [-3, 0.5, -0.001, -1, 2.5, 0.001, 2, 16, { uv: { w: 2, h: 2, d: 0 }, faces: ['south', 'north'] }],
    ]],
    ["body", { pivot: [0, 2, 0] }, [
      [-1, 0.5, -3, 1, 3.5, 3, 0, 0],
    ]],
  ],
  "turtle#main": [
    ["head", { pivot: [0, 5, -10] }, [
      [-3, 1, -13, 3, 6, -7, 3, 0],
    ]],
    ["right_front_leg", { pivot: [-5, 3, -4] }, [
      [-18, 2, -6, -5, 3, -1, 27, 30],
    ]],
    ["right_hind_leg", { pivot: [-3.5, 2, 11] }, [
      [-5.5, 1, 11, -1.5, 2, 21, 1, 23],
    ]],
    ["egg_belly", { pivot: [0, 13, -10], rotation: [90.00021, 0, 0] }, [
      [-4.5, -8, -24, 4.5, 10, -23, 70, 33],
    ]],
    ["left_hind_leg", { pivot: [3.5, 2, 11] }, [
      [1.5, 1, 11, 5.5, 2, 21, 1, 12],
    ]],
    ["body", { pivot: [0, 13, -10], rotation: [90.00021, 0, 0] }, [
      [-9.5, -10, -20, 9.5, 10, -14, 7, 37],
      [-5.5, -8, -23, 5.5, 10, -20, 31, 1],
    ]],
    ["left_front_leg", { pivot: [5, 3, -4] }, [
      [5, 2, -6, 18, 3, -1, 27, 24],
    ]],
  ],
  "turtle_baby#main": [
    ["head", { pivot: [0, 1.1, -1] }, [
      [-1.5, 0.1, -4, 1.5, 3.1, -1, 0, 6],
    ]],
    ["right_front_leg", { pivot: [-2, 0.1, -0.5] }, [
      [-4, 0.099, -1, -2, 0.101, 0, 8, 6, { uv: { w: 2, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["right_hind_leg", { pivot: [-2, 0.1, 2.5] }, [
      [-4, 0.099, 2, -2, 0.101, 3, -1, 0, { uv: { w: 2, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["left_hind_leg", { pivot: [2, 0.1, 2.5] }, [
      [2, 0.099, 2, 4, 0.101, 3, -1, 1, { uv: { w: 2, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
    ["body", { pivot: [0, 1.1, 1] }, [
      [-2, 0.1, -1, 2, 2.1, 3, 0, 0],
    ]],
    ["left_front_leg", { pivot: [2, 0.1, -0.5] }, [
      [2, 0.099, -1, 4, 0.101, 0, 8, 7, { uv: { w: 2, h: 0, d: 1 }, faces: ['up', 'down'] }],
    ]],
  ],
  "zoglin#main": [
    ["head", { pivot: [0, 22, -12], rotation: [49.999735, 0, 0] }, [
      [-7, 19, -31, 7, 25, -12, 61, 1],
    ]],
    ["right_horn", { pivot: [-7, 11.52192, -18.181411], rotation: [49.999735, 0, 0] }, [
      [-8, 11.52192, -19.181411, -6, 22.52192, -17.181411, 10, 13],
    ]],
    ["left_horn", { pivot: [7, 11.52192, -18.181411], rotation: [49.999735, 0, 0] }, [
      [6, 11.52192, -19.181411, 8, 22.52192, -17.181411, 1, 13],
    ]],
    ["right_ear", { pivot: [-6, 20.987458, -15.460456], rotation: [42.393859, 29.498513, 28.340824] }, [
      [-12, 20.987458, -17.460456, -6, 21.987458, -13.460456, 1, 1],
    ]],
    ["left_ear", { pivot: [6, 20.987458, -15.460456], rotation: [42.393859, -29.498513, -28.340824] }, [
      [6, 20.987458, -17.460456, 12, 21.987458, -13.460456, 1, 6],
    ]],
    ["right_front_leg", { pivot: [-4, 14, -8.5] }, [
      [-7, 0, -11.5, -1, 14, -5.5, 66, 42],
    ]],
    ["right_hind_leg", { pivot: [-5, 11, 10] }, [
      [-7.5, 0, 7.5, -2.5, 11, 12.5, 21, 45],
    ]],
    ["left_hind_leg", { pivot: [5, 11, 10] }, [
      [2.5, 0, 7.5, 7.5, 11, 12.5, 0, 45],
    ]],
    ["body", { pivot: [0, 17, 0] }, [
      [-8, 10, -13, 8, 24, 13, 1, 1],
    ]],
    ["mane", { pivot: [0, 31, -7] }, [
      [-0.001, 20.999, -16.001, 0.001, 31.001, 3.001, 90, 33, { uv: { w: 0, h: 10, d: 19 }, faces: ['west', 'east'] }],
    ]],
    ["left_front_leg", { pivot: [4, 14, -8.5] }, [
      [1, 0, -11.5, 7, 14, -5.5, 41, 42],
    ]],
  ],
  "zoglin_baby#main": [
    ["head", { pivot: [0, 11, -7], rotation: [50.002027, 0, 0] }, [
      [-5, 9.2605, -17.547, 5, 13.2605, -5.547, 0, 0],
      [-7, 10.0981, -15.4879, -5, 15.0981, -13.4879, 44, 29],
      [5, 10.0981, -15.4879, 7, 15.0981, -13.4879, 52, 29],
    ]],
    ["right_ear", { pivot: [-5, 10.49366, -8.730208], rotation: [37.454541, 35.934423, 37.454541] }, [
      [-10.1, 9.99366, -10.730208, -4.1, 10.99366, -6.730208, 32, 5],
    ]],
    ["left_ear", { pivot: [5, 10.49366, -8.730208], rotation: [37.454541, -35.934423, -37.454541] }, [
      [4.1, 9.99366, -10.730208, 10.1, 10.99366, -6.730208, 32, 0, { mirror: true }],
    ]],
    ["right_front_leg", { pivot: [-2.5, 6, -4.5] }, [
      [-4, 0, -6, -1, 6, -3, 0, 38],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 6, 4.5] }, [
      [-4, 0, 3, -1, 6, 6, 0, 47],
    ]],
    ["left_hind_leg", { pivot: [2.5, 6, 4.5] }, [
      [1, 0, 3, 4, 6, 6, 12, 47],
    ]],
    ["body", { pivot: [0, 0, 0] }, [
      [-4.02, 5.98, -7.02, 4.02, 14.02, 7.02, 0, 16, { uv: { w: 8, h: 8, d: 14 } }],
      [-0.02, 11.98, -8.02, 0.02, 18.02, 3.02, 24, 39, { uv: { w: 0, h: 6, d: 11 }, faces: ['west', 'east'] }],
    ]],
    ["left_front_leg", { pivot: [2.5, 6, -4.5] }, [
      [1, 0, -6, 4, 6, -3, 12, 38],
    ]],
  ],
  "copper_golem#main": [
    ["left_leg", { pivot: [0, 5, 0] }, [
      [0, 0, -2, 4, 5, 2, 16, 27],
    ]],
    ["right_leg", { pivot: [0, 5, 0] }, [
      [-4, 0, -2, 0, 5, 2, 0, 27],
    ]],
    ["body", { pivot: [0, 5, 0] }, [
      [-4, 5, -3, 4, 11, 3, 0, 15],
    ]],
    ["head", { pivot: [0, 11, 0] }, [
      [-4.015, 10.985, -5.015, 4.015, 16.015, 5.015, 0, 0, { uv: { w: 8, h: 5, d: 10 } }],
      [-1, 10, -6, 1, 13, -4, 56, 0],
      [-0.985, 16.015, -0.985, 0.985, 19.985, 0.985, 37, 8, { uv: { w: 2, h: 4, d: 2 } }],
      [-1.985, 20.015, -1.985, 1.985, 23.985, 1.985, 37, 0, { uv: { w: 4, h: 4, d: 4 } }],
    ]],
    ["right_arm", { pivot: [-4, 11, 0] }, [
      [-7, 2, -2, -4, 12, 2, 36, 16],
    ]],
    ["left_arm", { pivot: [4, 11, 0] }, [
      [4, 2, -2, 7, 12, 2, 50, 16],
    ]],
  ],
  "copper_golem#eyes": [
  ],
  "snow_golem#main": [
    ["head", { pivot: [0, 20, 0] }, [
      [-3.5, 20.5, -3.5, 3.5, 27.5, 3.5, 0, 0, { uv: { w: 8, h: 8, d: 8 } }],
    ]],
    ["right_arm", { pivot: [-5, 18, -1], rotation: [0, 180, 57.29578] }, [
      [-5.5, 16.5, -1.5, 5.5, 17.5, -0.5, 32, 0, { uv: { w: 12, h: 2, d: 2 } }],
    ]],
    ["upper_body", { pivot: [0, 11, 0] }, [
      [-4.5, 11.5, -4.5, 4.5, 20.5, 4.5, 0, 16, { uv: { w: 10, h: 10, d: 10 } }],
    ]],
    ["left_arm", { pivot: [5, 18, 1], rotation: [0, 0, -57.29578] }, [
      [4.5, 16.5, 0.5, 15.5, 17.5, 1.5, 32, 0, { uv: { w: 12, h: 2, d: 2 } }],
    ]],
    ["lower_body", {  }, [
      [-5.5, 0.5, -5.5, 5.5, 11.5, 5.5, 0, 36, { uv: { w: 12, h: 12, d: 12 } }],
    ]],
  ],
  "enderman#main": [
    ["head", { pivot: [0, 37, 0] }, [
      [-4, 37, -4, 4, 45, 4, 0, 0, { faces: ['west', 'south', 'east', 'north', 'up'] }],
    ]],
    ["hat", { pivot: [0, 37, 0] }, [
      [-3.5, 37.5, -3.5, 3.5, 44.5, 3.5, 0, 16, { uv: { w: 8, h: 8, d: 8 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["right_arm", { pivot: [-5, 36, 0] }, [
      [-6, 8, -1, -4, 38, 1, 56, 0],
    ]],
    ["left_leg", { pivot: [2, 29, 0] }, [
      [1, -1, -1, 3, 29, 1, 56, 0, { mirror: true }],
    ]],
    ["left_arm", { pivot: [5, 36, 0] }, [
      [4, 8, -1, 6, 38, 1, 56, 0, { mirror: true }],
    ]],
    ["right_leg", { pivot: [-2, 29, 0] }, [
      [-3, -1, -1, -1, 29, 1, 56, 0],
    ]],
    ["body", { pivot: [0, 38, 0] }, [
      [-4, 26, -2, 4, 38, 2, 32, 16],
    ]],
  ],
  "phantom#main": [
    ["body", { pivot: [0, 24, 0], rotation: [-5.73, 0, 0] }, [
      [-3, 23, -8, 2, 26, 1, 0, 8],
    ]],
    ["head", { pivot: [0, 23.7038, -7.0649], rotation: [5.73, 0, 0] }, [
      [-4, 22.7038, -12.0649, 3, 25.7038, -7.0649, 0, 0],
    ]],
    ["right_wing_base", { pivot: [-3, 26.7887, -7.7604], rotation: [-5.701, 0.571, 5.701] }, [
      [-9, 24.7887, -7.7604, -3, 26.7887, 1.2396, 23, 12, { mirror: true }],
    ]],
    ["right_wing_tip", { pivot: [-8.97, 26.1927, -7.8202], rotation: [-5.616, 1.137, 11.403] }, [
      [-21.97, 25.1927, -7.8202, -8.97, 26.1927, 1.1798, 16, 24, { mirror: true, faces: ['west', 'south', 'east', 'up', 'down'] }],
    ]],
    ["tail_base", { pivot: [0, 25.8902, 1.1947], rotation: [-5.73, 0, 0] }, [
      [-2, 23.8902, 1.1947, 1, 25.8902, 7.1947, 3, 20],
    ]],
    ["tail_tip", { pivot: [0, 24.7937, 7.1148], rotation: [-5.73, 0, 0] }, [
      [-1, 23.7937, 7.1148, 0, 24.7937, 13.1148, 4, 29],
    ]],
    ["left_wing_base", { pivot: [2, 26.7887, -7.7604], rotation: [-5.701, -0.571, -5.701] }, [
      [2, 24.7887, -7.7604, 8, 26.7887, 1.2396, 23, 12],
    ]],
    ["left_wing_tip", { pivot: [7.97, 26.1927, -7.8202], rotation: [-5.616, -1.136, -11.403] }, [
      [7.97, 25.1927, -7.8202, 20.97, 26.1927, 1.1798, 16, 24, { faces: ['west', 'south', 'east', 'up', 'down'] }],
    ]],
  ],
  "creaking#main": [
    ["head", { pivot: [-4, 30, 0] }, [
      [-7, 30, -3, -1, 40, 3, 0, 0],
      [-7, 40, -3, -1, 43, 3, 28, 31, { faces: ['west', 'south', 'east', 'north'] }],
      [-1, 29, -0.01, 8, 43, 0.01, 12, 40, { uv: { w: 9, h: 14, d: 0 }, faces: ['south'] }],
      [-16, 30, -0.01, -7, 44, 0.01, 34, 12, { uv: { w: 9, h: 14, d: 0 }, faces: ['south'] }],
    ]],
    ["right_arm", { pivot: [-8, 28.5, 1.5] }, [
      [-10, 9, 0, -7, 30, 3, 22, 13],
      [-10, 5, 0, -7, 9, 3, 46, 0, { faces: ['west', 'south', 'east', 'north'] }],
    ]],
    ["left_arm", { pivot: [5, 28, 0.5] }, [
      [5, 13, -1, 8, 29, 2, 30, 40],
      [5, 29, -1, 8, 33, 2, 52, 12, { faces: ['west', 'south', 'east', 'north'] }],
      [5, 9, -1, 8, 13, 2, 52, 19, { faces: ['west', 'south', 'east', 'north'] }],
    ]],
    ["body", { pivot: [-1, 26, 1] }, [
      [-1, 16, -2, 5, 29, 3, 0, 16],
      [-7, 23, -2, -1, 30, 3, 24, 0],
    ]],
    ["left_leg", { pivot: [1.5, 16, 0.5] }, [
      [0, 0, -1, 3, 16, 2, 42, 40],
      [0, 0.29, -4, 5, 0.31, 5, 45, 55, { uv: { w: 5, h: 0, d: 9 }, faces: ['up'] }],
    ]],
    ["right_leg", { pivot: [-1, 17.5, 0.5] }, [
      [-4, 0, -1, -1, 19, 2, 0, 34],
      [-6, 0.29, -4, -1, 0.31, 5, 45, 46, { uv: { w: 5, h: 0, d: 9 }, faces: ['up'] }],
      [-4, 19, -1, -1, 22, 2, 12, 34, { faces: ['west', 'south', 'north'] }],
    ]],
  ],
  "creaking#eyes": [
    ["head", { pivot: [-4, 30, 0] }, [
      [-7, 30, -3, -1, 40, 3, 0, 0, { faces: ['south'] }],
    ]],
  ],
  "breeze#main": [
    ["head", { pivot: [0, 20, 0] }, [
      [-5, 22, -4.2, 5, 25, -0.2, 4, 24, { faces: ['west', 'south', 'east'] }],
      [-4, 20, -4, 4, 28, 4, 0, 0],
    ]],
    ["eyes", { pivot: [0, 20, 0] }, [
      [-5, 22, -4.2, 5, 25, -0.2, 4, 24, { faces: ['west', 'south', 'east'] }],
      [-4, 20, -4, 4, 28, 4, 0, 0],
    ]],
    ["rod_2", { pivot: [-2.5981, 19, 1.5], rotation: [-157.5, -60, 180] }, [
      [-3.5981, 11, -1.5, -1.5981, 19, 0.5, 0, 17],
    ]],
    ["rod_3", { pivot: [0, 19, -3], rotation: [22.5, 0, 0] }, [
      [-1, 11, -6, 1, 19, -4, 0, 17],
    ]],
    ["rod_1", { pivot: [2.5981, 19, 1.5], rotation: [-157.5, 60, 180] }, [
      [1.5981, 11, -1.5, 3.5981, 19, 0.5, 0, 17],
    ]],
  ],
  "breeze#eyes": [
    ["eyes", { pivot: [0, 20, 0] }, [
      [-5, 22, -4.2, 5, 25, -0.2, 4, 24, { faces: ['west', 'south', 'east'] }],
      [-4, 20, -4, 4, 28, 4, 0, 0, { faces: ['west', 'south', 'east'] }],
    ]],
  ],
  "ravager#main": [
    ["right_front_leg", { pivot: [-8, 37, -5] }, [
      [-12, 0, -9, -4, 37, -1, 64, 0],
    ]],
    ["right_hind_leg", { pivot: [-8, 37, 18] }, [
      [-12, 0, 14, -4, 37, 22, 96, 0],
    ]],
    ["left_hind_leg", { pivot: [8, 37, 18] }, [
      [4, 0, 14, 12, 37, 22, 96, 0, { mirror: true }],
    ]],
    ["neck", { pivot: [0, 31, 5.5] }, [
      [-5, 22, -12.5, 5, 32, 5.5, 68, 73],
    ]],
    ["head", { pivot: [0, 15, -11.5] }, [
      [-8, 15, -25.5, 8, 35, -9.5, 0, 0, { faces: ['west', 'south', 'east', 'north', 'up'] }],
      [-2, 13, -29.5, 2, 21, -25.5, 0, 0],
    ]],
    ["right_horn", { pivot: [-10, 29, -19.5], rotation: [63, 0, 0] }, [
      [-10, 29, -21.5, -8, 43, -17.5, 74, 55],
    ]],
    ["mouth", { pivot: [0, 17, -9.5] }, [
      [-8, 14, -25.5, 8, 17, -9.5, 0, 36, { faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["left_horn", { pivot: [8, 29, -19.5], rotation: [63, 0, 0] }, [
      [8, 29, -21.5, 10, 43, -17.5, 74, 55, { mirror: true }],
    ]],
    ["body", { pivot: [0, 23, 2], rotation: [90, 0, 0] }, [
      [-7, 17, -5, 7, 33, 15, 0, 55],
      [-6, 4, -5, 6, 17, 13, 0, 91],
    ]],
    ["left_front_leg", { pivot: [8, 37, -5] }, [
      [4, 0, -9, 12, 37, -1, 64, 0, { mirror: true }],
    ]],
  ],
  "shulker#main": [
    ["head", { pivot: [0, 12, 0] }, [
      [-3, 6, -3, 3, 12, 3, 0, 52],
    ]],
    ["lid", {  }, [
      [-8, 4, -8, 8, 16, 8, 0, 0],
    ]],
    ["base", {  }, [
      [-8, 0, -8, 8, 8, 8, 0, 28],
    ]],
  ],
  "slime#main": [
    ["right_eye", { pivot: [0, 24, 0] }, [
      [-3.25, 4, -3.5, -1.25, 6, -1.5, 32, 0],
    ]],
    ["mouth", { pivot: [0, 24, 0] }, [
      [0, 2, -3.5, 1, 3, -2.5, 32, 8],
    ]],
    ["left_eye", { pivot: [0, 24, 0] }, [
      [1.25, 4, -3.5, 3.25, 6, -1.5, 32, 4],
    ]],
    ["cube", { pivot: [0, 24, 0] }, [
      [-3, 1, -3, 3, 7, 3, 0, 16],
    ]],
  ],
  "slime#outer": [
    ["cube", { pivot: [0, 24, 0] }, [
      [-4, 0, -4, 4, 8, 4, 0, 0],
    ]],
  ],
  "ghast#main": [
    ["tentacle0", { pivot: [-16.875, -2.644, -22.5] }, [
      [-21.375, -38.644, -27, -12.375, -2.644, -18, 0, 0, { uv: { w: 2, h: 8, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle1", { pivot: [5.625, -2.644, -22.5] }, [
      [1.125, -61.144, -27, 10.125, -2.644, -18, 0, 0, { uv: { w: 2, h: 13, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle8", { pivot: [28.125, -2.644, 22.5] }, [
      [23.625, -56.644, 18, 32.625, -2.644, 27, 0, 0, { uv: { w: 2, h: 12, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle6", { pivot: [-16.875, -2.644, 22.5] }, [
      [-21.375, -56.644, 18, -12.375, -2.644, 27, 0, 0, { uv: { w: 2, h: 12, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle7", { pivot: [5.625, -2.644, 22.5] }, [
      [1.125, -43.144, 18, 10.125, -2.644, 27, 0, 0, { uv: { w: 2, h: 9, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["body", { pivot: [0, 28.856, 0] }, [
      [-36, -7.144, -36, 36, 64.856, 36, 0, 0, { uv: { w: 16, h: 16, d: 16 }, faces: ['west', 'east', 'north', 'down'] }],
    ]],
    ["tentacle4", { pivot: [-5.625, -2.644, 0] }, [
      [-10.125, -52.144, -4.5, -1.125, -2.644, 4.5, 0, 0, { uv: { w: 2, h: 11, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle5", { pivot: [16.875, -2.644, 0] }, [
      [12.375, -47.644, -4.5, 21.375, -2.644, 4.5, 0, 0, { uv: { w: 2, h: 10, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle2", { pivot: [28.125, -2.644, -22.5] }, [
      [23.625, -43.144, -27, 32.625, -2.644, -18, 0, 0, { uv: { w: 2, h: 9, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle3", { pivot: [-28.125, -2.644, 0] }, [
      [-32.625, -52.144, -4.5, -23.625, -2.644, 4.5, 0, 0, { uv: { w: 2, h: 11, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
  ],
  "happy_ghast#main": [
    ["body", { pivot: [0, 32.048, 0] }, [
      [-32, 0.048, -32, 32, 64.048, 32, 0, 0, { uv: { w: 16, h: 16, d: 16 }, faces: ['west', 'east', 'north', 'down'] }],
    ]],
    ["tentacle0", { pivot: [-15, 4.048, -20] }, [
      [-19, -15.952, -24, -11, 4.048, -16, 0, 0, { uv: { w: 2, h: 5, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle1", { pivot: [5, 4.048, -20] }, [
      [1, -23.952, -24, 9, 4.048, -16, 0, 0, { uv: { w: 2, h: 7, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle8", { pivot: [25, 4.048, 20] }, [
      [21, -15.952, 16, 29, 4.048, 24, 0, 0, { uv: { w: 2, h: 5, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle6", { pivot: [-15, 4.048, 20] }, [
      [-19, -27.952, 16, -11, 4.048, 24, 0, 0, { uv: { w: 2, h: 8, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle7", { pivot: [5, 4.048, 20] }, [
      [1, -27.952, 16, 9, 4.048, 24, 0, 0, { uv: { w: 2, h: 8, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle4", { pivot: [-5, 4.048, 0] }, [
      [-9, -15.952, -4, -1, 4.048, 4, 0, 0, { uv: { w: 2, h: 5, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle5", { pivot: [15, 4.048, 0] }, [
      [11, -23.952, -4, 19, 4.048, 4, 0, 0, { uv: { w: 2, h: 7, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle2", { pivot: [25, 4.048, -20] }, [
      [21, -11.952, -24, 29, 4.048, -16, 0, 0, { uv: { w: 2, h: 4, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["tentacle3", { pivot: [-25, 4.048, 0] }, [
      [-29, -15.952, -4, -21, 4.048, 4, 0, 0, { uv: { w: 2, h: 5, d: 2 }, faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
  ],
  "happy_ghast_baby#main": [
    ["body", { pivot: [0, 7.5992, 0] }, [
      [-7.6, -0.0008, -7.6, 7.6, 15.1992, 7.6, 0, 0, { uv: { w: 16, h: 16, d: 16 } }],
    ]],
    ["tentacle0", { pivot: [-3.5625, 0.9492, -4.75] }, [
      [-4.5125, -3.8008, -5.7, -2.6125, 0.9492, -3.8, 0, 0, { uv: { w: 2, h: 5, d: 2 } }],
    ]],
    ["tentacle1", { pivot: [1.1875, 0.9492, -4.75] }, [
      [0.2375, -5.7008, -5.7, 2.1375, 0.9492, -3.8, 0, 0, { uv: { w: 2, h: 7, d: 2 } }],
    ]],
    ["inner_body", { pivot: [0, -0.0008, 0] }, [
      [-7.125, 0.4742, -7.125, 7.125, 14.7242, 7.125, 0, 32, { uv: { w: 16, h: 16, d: 16 } }],
    ]],
    ["tentacle8", { pivot: [5.9375, 0.9492, 4.75] }, [
      [4.9875, -3.8008, 3.8, 6.8875, 0.9492, 5.7, 0, 0, { uv: { w: 2, h: 5, d: 2 } }],
    ]],
    ["tentacle6", { pivot: [-3.5625, 0.9492, 4.75] }, [
      [-4.5125, -6.6508, 3.8, -2.6125, 0.9492, 5.7, 0, 0, { uv: { w: 2, h: 8, d: 2 } }],
    ]],
    ["tentacle7", { pivot: [1.1875, 0.9492, 4.75] }, [
      [0.2375, -6.6508, 3.8, 2.1375, 0.9492, 5.7, 0, 0, { uv: { w: 2, h: 8, d: 2 } }],
    ]],
    ["tentacle4", { pivot: [-1.1875, 0.9492, 0] }, [
      [-2.1375, -3.8008, -0.95, -0.2375, 0.9492, 0.95, 0, 0, { uv: { w: 2, h: 5, d: 2 } }],
    ]],
    ["tentacle5", { pivot: [3.5625, 0.9492, 0] }, [
      [2.6125, -5.7008, -0.95, 4.5125, 0.9492, 0.95, 0, 0, { uv: { w: 2, h: 7, d: 2 } }],
    ]],
    ["tentacle2", { pivot: [5.9375, 0.9492, -4.75] }, [
      [4.9875, -2.8508, -5.7, 6.8875, 0.9492, -3.8, 0, 0, { uv: { w: 2, h: 4, d: 2 } }],
    ]],
    ["tentacle3", { pivot: [-5.9375, 0.9492, 0] }, [
      [-6.8875, -3.8008, -0.95, -4.9875, 0.9492, 0.95, 0, 0, { uv: { w: 2, h: 5, d: 2 } }],
    ]],
  ],
  "guardian#main": [
    ["head", { pivot: [0, 24, 0] }, [
      [-6, 2, -8, 6, 14, 8, 0, 0],
      [-8, 2, -6, -6, 14, 6, 0, 28],
      [6, 2, -6, 8, 14, 6, 0, 28, { mirror: true }],
      [-6, 14, -6, 6, 16, 6, 16, 40],
      [-6, 0, -6, 6, 2, 6, 16, 40],
    ]],
    ["spike10", { pivot: [7.9329, 0.0671, 0], rotation: [0, 0, -135] }, [
      [6.9329, -4.4329, -1, 8.9329, 4.5671, 1, 0, 0],
    ]],
    ["spike11", { pivot: [-8.0003, -0.0004, 0], rotation: [0, 0, 135] }, [
      [-9.0003, -4.5004, -1, -7.0003, 4.4996, 1, 0, 0],
    ]],
    ["spike6", { pivot: [8.0768, 8, 8.0768], rotation: [-90, 45, -180] }, [
      [7.0768, 3.5, 7.0768, 9.0768, 12.5, 9.0768, 0, 0],
    ]],
    ["spike7", { pivot: [-8.0603, 8, 8.0603], rotation: [-90, -45, -180] }, [
      [-9.0603, 3.5, 7.0603, -7.0603, 12.5, 9.0603, 0, 0],
    ]],
    ["spike8", { pivot: [0, 0.0116, 7.9884], rotation: [-135, 0, 0] }, [
      [-1, -4.4884, 6.9884, 1, 4.5116, 8.9884, 0, 0],
    ]],
    ["spike9", { pivot: [0, 0.0729, -7.9271], rotation: [135, 0, 0] }, [
      [-1, -4.4271, -8.9271, 1, 4.5729, -6.9271, 0, 0],
    ]],
    ["eye", { pivot: [0, 24, -8.25] }, [
      [-1, 7, -8.25, 1, 9, -7.25, 8, 0],
    ]],
    ["tail0", { pivot: [0, 24, 0] }, [
      [-2, 6, 7, 2, 10, 15, 40, 0],
    ]],
    ["tail1", { pivot: [-1.5, 23.5, 14] }, [
      [-1.5, 6.5, 14, 1.5, 9.5, 21, 0, 54],
    ]],
    ["tail2", { pivot: [-1, 23, 20] }, [
      [-1, 7, 20, 1, 9, 26, 41, 32],
      [0, 3.5, 23, 1, 12.5, 32, 25, 19, { faces: ['west'] }],
    ]],
    ["spike0", { pivot: [0, 16.08, 8.08], rotation: [-45, 0, 0] }, [
      [-1, 11.58, 7.08, 1, 20.58, 9.08, 0, 0],
    ]],
    ["spike1", { pivot: [0, 16.0432, -8.0432], rotation: [45, 0, 0] }, [
      [-1, 11.5432, -9.0432, 1, 20.5432, -7.0432, 0, 0],
    ]],
    ["spike2", { pivot: [7.9667, 15.9667, 0], rotation: [0, 0, -45] }, [
      [6.9667, 11.4667, -1, 8.9667, 20.4667, 1, 0, 0],
    ]],
    ["spike3", { pivot: [-7.9208, 15.9208, 0], rotation: [0, 0, 45] }, [
      [-8.9208, 11.4208, -1, -6.9208, 20.4208, 1, 0, 0],
    ]],
    ["spike4", { pivot: [-7.9477, 8, -7.9477], rotation: [90, -45, 0] }, [
      [-8.9477, 3.5, -8.9477, -6.9477, 12.5, -6.9477, 0, 0],
    ]],
    ["spike5", { pivot: [8.0227, 8, -8.0227], rotation: [90, 45, 0] }, [
      [7.0227, 3.5, -9.0227, 9.0227, 12.5, -7.0227, 0, 0],
    ]],
  ],
  "elder_guardian#main": [
    ["head", { pivot: [0, 56.4216, 0] }, [
      [-14.1, 4.7216, -18.8, 14.1, 32.9216, 18.8, 0, 0, { uv: { w: 12, h: 12, d: 16 } }],
      [-18.8, 4.7216, -14.1, -14.1, 32.9216, 14.1, 0, 28, { uv: { w: 2, h: 12, d: 12 } }],
      [14.1, 4.7216, -14.1, 18.8, 32.9216, 14.1, 0, 28, { uv: { w: 2, h: 12, d: 12 }, mirror: true }],
      [-14.1, 32.9216, -14.1, 14.1, 37.6216, 14.1, 16, 40, { uv: { w: 12, h: 2, d: 12 } }],
      [-14.1, 0.0216, -14.1, 14.1, 4.7216, 14.1, 16, 40, { uv: { w: 12, h: 2, d: 12 } }],
    ]],
    ["spike10", { pivot: [18.6422, 0.1794, 0], rotation: [0, 0, -135] }, [
      [16.2922, -10.3956, -2.35, 20.9922, 10.7544, 2.35, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike11", { pivot: [-18.8008, 0.0208, 0], rotation: [0, 0, 135] }, [
      [-21.1508, -10.5542, -2.35, -16.4508, 10.5958, 2.35, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike6", { pivot: [18.9805, 18.8216, 18.9805], rotation: [-90, 45, -180] }, [
      [16.6305, 8.2466, 16.6305, 21.3305, 29.3966, 21.3305, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike7", { pivot: [-18.9417, 18.8216, 18.9418], rotation: [-90, -45, -180] }, [
      [-21.2917, 8.2466, 16.5918, -16.5917, 29.3966, 21.2918, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike8", { pivot: [0, 0.049, 18.7726], rotation: [-135, 0, 0] }, [
      [-2.35, -10.526, 16.4226, 2.35, 10.624, 21.1226, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike9", { pivot: [0, 0.1929, -18.6287], rotation: [135, 0, 0] }, [
      [-2.35, -10.3821, -20.9787, 2.35, 10.7679, -16.2787, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["eye", { pivot: [0, 56.4216, -19.3875] }, [
      [-2.35, 16.4716, -19.3875, 2.35, 21.1716, -17.0375, 8, 0, { uv: { w: 2, h: 2, d: 1 } }],
    ]],
    ["tail0", { pivot: [0, 56.4216, 0] }, [
      [-4.7, 14.1216, 16.45, 4.7, 23.5216, 35.25, 40, 0, { uv: { w: 4, h: 4, d: 8 } }],
    ]],
    ["tail1", { pivot: [-3.525, 55.2466, 32.9] }, [
      [-3.525, 15.2966, 32.9, 3.525, 22.3466, 49.35, 0, 54, { uv: { w: 3, h: 3, d: 7 } }],
    ]],
    ["tail2", { pivot: [-2.35, 54.0716, 47] }, [
      [-2.35, 16.4716, 47, 2.35, 21.1716, 61.1, 41, 32, { uv: { w: 2, h: 2, d: 6 } }],
      [0, 8.2466, 54.05, 2.35, 29.3966, 75.2, 25, 19, { uv: { w: 1, h: 9, d: 9 }, faces: ['west'] }],
    ]],
    ["spike0", { pivot: [0, 37.8096, 18.988], rotation: [-45, 0, 0] }, [
      [-2.35, 27.2346, 16.638, 2.35, 48.3846, 21.338, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike1", { pivot: [0, 37.7232, -18.9016], rotation: [45, 0, 0] }, [
      [-2.35, 27.1482, -21.2516, 2.35, 48.2982, -16.5516, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike2", { pivot: [18.7218, 37.5434, 0], rotation: [0, 0, -45] }, [
      [16.3718, 26.9684, -2.35, 21.0718, 48.1184, 2.35, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike3", { pivot: [-18.6139, 37.4355, 0], rotation: [0, 0, 45] }, [
      [-20.9639, 26.8605, -2.35, -16.2639, 48.0105, 2.35, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike4", { pivot: [-18.6771, 18.8216, -18.6771], rotation: [90, -45, 0] }, [
      [-21.0271, 8.2466, -21.0271, -16.3271, 29.3966, -16.3271, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
    ["spike5", { pivot: [18.8533, 18.8216, -18.8533], rotation: [90, 45, 0] }, [
      [16.5033, 8.2466, -21.2033, 21.2033, 29.3966, -16.5033, 0, 0, { uv: { w: 2, h: 9, d: 2 } }],
    ]],
  ],
  // Keep the outer legs at 45 degrees. Match their vertical reach with the
  // middle legs at yaw 22.5: (15 cos yaw + sin yaw) sin roll + cos roll = 8 + sqrt(0.5).
  "spider#main": [
    ["head", { pivot: [0, 9, -3] }, [
      [-4, 5, -11, 4, 13, -3, 32, 4],
    ]],
    ["right_front_leg", { pivot: [-4, 9, -1], rotation: [0, -45, 45] }, [
      [-19, 8, -2, -3, 10, 0, 18, 0],
    ]],
    ["right_hind_leg", { pivot: [-4, 9, 2], rotation: [0, 45, 45] }, [
      [-19, 8, 1, -3, 10, 3, 18, 0],
    ]],
    ["left_middle_front_leg", { pivot: [4, 9, 0], rotation: [0, 22.5, -33.566591] }, [
      [3, 8, -1, 19, 10, 1, 18, 0, { mirror: true }],
    ]],
    ["body0", { pivot: [0, 9, 0] }, [
      [-3, 6, -3, 3, 12, 3, 0, 0],
    ]],
    ["body1", { pivot: [0, 9, 9] }, [
      [-5, 5, 3, 5, 13, 15, 0, 12],
    ]],
    ["left_hind_leg", { pivot: [4, 9, 2], rotation: [0, -45, -45] }, [
      [3, 8, 1, 19, 10, 3, 18, 0, { mirror: true }],
    ]],
    ["right_middle_hind_leg", { pivot: [-4, 9, 1], rotation: [0, 22.5, 33.566591] }, [
      [-19, 8, 0, -3, 10, 2, 18, 0],
    ]],
    ["right_middle_front_leg", { pivot: [-4, 9, 0], rotation: [0, -22.5, 33.566591] }, [
      [-19, 8, -1, -3, 10, 1, 18, 0],
    ]],
    ["left_middle_hind_leg", { pivot: [4, 9, 1], rotation: [0, -22.5, -33.566591] }, [
      [3, 8, 0, 19, 10, 2, 18, 0, { mirror: true }],
    ]],
    ["left_front_leg", { pivot: [4, 9, -1], rotation: [0, 45, -45] }, [
      [3, 8, -2, 19, 10, 0, 18, 0, { mirror: true }],
    ]],
  ],
  "cave_spider#main": [
    ["head", { pivot: [0, 6.2952, -2.1] }, [
      [-2.8, 3.4952, -7.7, 2.8, 9.0952, -2.1, 32, 4, { uv: { w: 8, h: 8, d: 8 } }],
    ]],
    ["right_front_leg", { pivot: [-2.8, 6.2952, -0.7], rotation: [0, -45, 45] }, [
      [-13.3, 5.5952, -1.4, -2.1, 6.9952, 0, 18, 0, { uv: { w: 16, h: 2, d: 2 } }],
    ]],
    ["right_hind_leg", { pivot: [-2.8, 6.2952, 1.4], rotation: [0, 45, 45] }, [
      [-13.3, 5.5952, 0.7, -2.1, 6.9952, 2.1, 18, 0, { uv: { w: 16, h: 2, d: 2 } }],
    ]],
    ["left_middle_front_leg", { pivot: [2.8, 6.2952, 0], rotation: [0, 22.5, -33.566591] }, [
      [2.1, 5.5952, -0.7, 13.3, 6.9952, 0.7, 18, 0, { uv: { w: 16, h: 2, d: 2 }, mirror: true }],
    ]],
    ["body0", { pivot: [0, 6.2952, 0] }, [
      [-2.1, 4.1952, -2.1, 2.1, 8.3952, 2.1, 0, 0, { uv: { w: 6, h: 6, d: 6 } }],
    ]],
    ["body1", { pivot: [0, 6.2952, 6.3] }, [
      [-3.5, 3.4952, 2.1, 3.5, 9.0952, 10.5, 0, 12, { uv: { w: 10, h: 8, d: 12 } }],
    ]],
    ["left_hind_leg", { pivot: [2.8, 6.2952, 1.4], rotation: [0, -45, -45] }, [
      [2.1, 5.5952, 0.7, 13.3, 6.9952, 2.1, 18, 0, { uv: { w: 16, h: 2, d: 2 }, mirror: true }],
    ]],
    ["right_middle_hind_leg", { pivot: [-2.8, 6.2952, 0.7], rotation: [0, 22.5, 33.566591] }, [
      [-13.3, 5.5952, 0, -2.1, 6.9952, 1.4, 18, 0, { uv: { w: 16, h: 2, d: 2 } }],
    ]],
    ["right_middle_front_leg", { pivot: [-2.8, 6.2952, 0], rotation: [0, -22.5, 33.566591] }, [
      [-13.3, 5.5952, -0.7, -2.1, 6.9952, 0.7, 18, 0, { uv: { w: 16, h: 2, d: 2 } }],
    ]],
    ["left_middle_hind_leg", { pivot: [2.8, 6.2952, 0.7], rotation: [0, -22.5, -33.566591] }, [
      [2.1, 5.5952, 0, 13.3, 6.9952, 1.4, 18, 0, { uv: { w: 16, h: 2, d: 2 }, mirror: true }],
    ]],
    ["left_front_leg", { pivot: [2.8, 6.2952, -0.7], rotation: [0, 45, -45] }, [
      [2.1, 5.5952, -1.4, 13.3, 6.9952, 0, 18, 0, { uv: { w: 16, h: 2, d: 2 }, mirror: true }],
    ]],
  ],
  "chicken#main": [
    ["head", { pivot: [0, 9, -4] }, [
      [-2, 9, -6, 2, 15, -3, 0, 0],
    ]],
    ["beak", { pivot: [0, 9, -4] }, [
      [-2, 11, -8, 2, 13, -6, 14, 0],
    ]],
    ["red_thing", { pivot: [0, 9, -4] }, [
      [-1, 9, -7, 1, 11, -5, 14, 4],
    ]],
    ["left_leg", { pivot: [1, 5, 1] }, [
      [0, 0, -2, 3, 5, 1, 26, 0, { faces: ['north', 'down'] }],
    ]],
    ["right_leg", { pivot: [-2, 5, 1] }, [
      [-3, 0, -2, 0, 5, 1, 26, 0, { faces: ['north', 'down'] }],
    ]],
    ["right_wing", { pivot: [-4, 11, 0] }, [
      [-4, 7, -3, -3, 11, 3, 24, 13],
    ]],
    ["left_wing", { pivot: [4, 11, 0] }, [
      [3, 7, -3, 4, 11, 3, 24, 13],
    ]],
    ["body", { pivot: [0, 8, 0], rotation: [90, 0, 0] }, [
      [-3, 4, -3, 3, 12, 3, 0, 9],
    ]],
  ],
  "chicken_baby#main": [
    ["left_leg", { pivot: [1, 2, 0.5] }, [
      [0.5, 0, 0.49, 1.5, 2, 0.51, 2, 2, { uv: { w: 1, h: 2, d: 0 }, faces: ['south'] }],
      [0.5, -0.01, -0.5, 1.5, 0.01, 0.5, 0, 1, { uv: { w: 1, h: 0, d: 1 }, faces: ['up'] }],
    ]],
    ["right_leg", { pivot: [-1, 2, 0.5] }, [
      [-1.5, 0, 0.49, -0.5, 2, 0.51, 0, 2, { uv: { w: 1, h: 2, d: 0 }, faces: ['south'] }],
      [-1.5, -0.01, -0.5, -0.5, 0.01, 0.5, 0, 0, { uv: { w: 1, h: 0, d: 1 }, faces: ['up'] }],
    ]],
    ["right_wing", { pivot: [2, 4, 0] }, [
      [2, 3.99, -1, 3, 4.01, 1, 6, 8, { uv: { w: 1, h: 0, d: 2 }, faces: ['up'] }],
    ]],
    ["left_wing", { pivot: [-2, 4, 0] }, [
      [-3, 3.99, -1, -2, 4.01, 1, 4, 8, { uv: { w: 1, h: 0, d: 2 }, faces: ['up'] }],
    ]],
    ["body", { pivot: [0, 3.75, -1.25] }, [
      [-2, 2, -2, 2, 6, 2, 0, 0],
      [-1, 3, -3, 1, 4, -2, 10, 8],
    ]],
  ],
  "allay#main": [
    ["head", { pivot: [0, 4.49, 0] }, [
      [-2.5, 4.49, -2.5, 2.5, 9.49, 2.5, 0, 0],
    ]],
    ["body", { pivot: [0, 4.5, 0] }, [
      [-1.5, 0.5, -1, 1.5, 4.5, 1, 0, 10, { faces: ['west', 'south', 'east', 'north', 'up'] }],
      [-1.3, -0.3, -0.8, 1.3, 4.3, 0.8, 0, 16, { uv: { w: 3, h: 5, d: 2 }, faces: ['west', 'south', 'east', 'north'] }],
    ]],
    ["right_arm", { pivot: [-1.75, 4, 0] }, [
      [-2.49, 0.51, -0.99, -1.51, 4.49, 0.99, 23, 0, { uv: { w: 1, h: 4, d: 2 } }],
    ]],
    ["left_arm", { pivot: [1.75, 4, 0] }, [
      [1.51, 0.51, -0.99, 2.49, 4.49, 0.99, 23, 6, { uv: { w: 1, h: 4, d: 2 } }],
    ]],
    ["right_wing", { pivot: [-0.5, 4.5, 0.6] }, [
      [-0.51, -1.5, 0.6, -0.49, 3.5, 8.6, 16, 14, { uv: { w: 0, h: 5, d: 8 }, faces: ['west'] }],
    ]],
    ["left_wing", { pivot: [0.5, 4.5, 0.6] }, [
      [0.49, -1.5, 0.6, 0.51, 3.5, 8.6, 16, 14, { uv: { w: 0, h: 5, d: 8 }, faces: ['west'] }],
    ]],
  ],
  "strider#main": [
    ["left_leg", { pivot: [4, 16, 0] }, [
      [2, 0, -2, 6, 16, 2, 0, 55],
    ]],
    ["right_leg", { pivot: [-4, 16, 0] }, [
      [-6, 0, -2, -2, 16, 2, 0, 32],
    ]],
    ["body", { pivot: [0, 23, 0] }, [
      [-8, 15, -8, 8, 29, 8, 0, 0],
    ]],
    ["right_top_bristle", { pivot: [-8, 28, -8], rotation: [0, 0, 50] }, [
      [-20, 27.99, -8, -8, 28.01, 8, 16, 33, { uv: { w: 12, h: 0, d: 16 }, mirror: true, faces: ['up'] }],
    ]],
    ["right_bottom_bristle", { pivot: [-8, 19, -8], rotation: [0, 0, 70] }, [
      [-20, 18.99, -8, -8, 19.01, 8, 16, 65, { uv: { w: 12, h: 0, d: 16 }, mirror: true, faces: ['up'] }],
    ]],
    ["left_top_bristle", { pivot: [8, 29, -8], rotation: [0, 0, -50] }, [
      [8, 28.99, -8, 20, 29.01, 8, 16, 33, { uv: { w: 12, h: 0, d: 16 }, faces: ['up'] }],
    ]],
    ["left_bottom_bristle", { pivot: [8, 20, -8], rotation: [0, 0, -70] }, [
      [8, 19.99, -8, 20, 20.01, 8, 16, 65, { uv: { w: 12, h: 0, d: 16 }, faces: ['up'] }],
    ]],
    ["right_middle_bristle", { pivot: [-8, 24, -8], rotation: [0, 0, 65] }, [
      [-20, 23.99, -8, -8, 24.01, 8, 16, 49, { uv: { w: 12, h: 0, d: 16 }, mirror: true, faces: ['up'] }],
    ]],
    ["left_middle_bristle", { pivot: [8, 25, -8], rotation: [0, 0, -65] }, [
      [8, 24.99, -8, 20, 25.01, 8, 16, 49, { uv: { w: 12, h: 0, d: 16 }, faces: ['up'] }],
    ]],
  ],
  "strider_baby#main": [
    ["left_leg", { pivot: [1.5, 4, 0] }, [
      [0.5, 0, -1, 2.5, 4, 1, 8, 24],
    ]],
    ["right_leg", { pivot: [-1.5, 4, 0] }, [
      [-2.5, 0, -1, -0.5, 4, 1, 0, 24],
    ]],
    ["body", { pivot: [0, 7.25, 0] }, [
      [-3.5, 4, -4, 3.5, 11, 4, 0, 0],
    ]],
    ["bristle0", { pivot: [0, 11.5, 2] }, [
      [-3.5, 11, 1.99, 3.5, 14, 2.01, 0, 21, { uv: { w: 7, h: 3, d: 0 }, faces: ['south'] }],
    ]],
    ["bristle2", { pivot: [0, 11.5, -2] }, [
      [-3.5, 11, -2.01, 3.5, 14, -1.99, 0, 15, { uv: { w: 7, h: 3, d: 0 }, faces: ['south'] }],
    ]],
    ["bristle1", { pivot: [0, 11.5, 0] }, [
      [-3.5, 11, -0.01, 3.5, 14, 0.01, 0, 18, { uv: { w: 7, h: 3, d: 0 }, faces: ['south'] }],
    ]],
  ],
  "cow#main": [
    ["head", { pivot: [0, 20, -8] }, [
      [-4, 16, -14, 4, 24, -8, 0, 0],
      [-3, 16, -15, 3, 19, -14, 1, 33],
      [-5, 22, -13, -4, 25, -12, 22, 0],
      [4, 22, -13, 5, 25, -12, 22, 0],
    ]],
    ["right_front_leg", { pivot: [-4, 12, -5] }, [
      [-6, 0, -7, -2, 12, -3, 0, 16],
    ]],
    ["right_hind_leg", { pivot: [-4, 12, 7] }, [
      [-6, 0, 5, -2, 12, 9, 0, 16],
    ]],
    ["left_hind_leg", { pivot: [4, 12, 7] }, [
      [2, 0, 5, 6, 12, 9, 0, 16, { mirror: true }],
    ]],
    ["body", { pivot: [0, 19, 2], rotation: [90, 0, 0] }, [
      [-6, 11, -5, 6, 29, 5, 18, 4],
      [-2, 11, -6, 2, 17, -5, 52, 0, { faces: ['west', 'south', 'east', 'up', 'down'] }],
    ]],
    ["left_front_leg", { pivot: [4, 12, -5] }, [
      [2, 0, -7, 6, 12, -3, 0, 16, { mirror: true }],
    ]],
  ],
  "cow_baby#main": [
    ["head", { pivot: [0, 10.431, -5.1667] }, [
      [-3, 9, -10, 3, 15, -5, 0, 18],
      [3, 14, -9, 4, 16, -8, 8, 29],
      [-4, 14, -9, -3, 16, -8, 4, 29, { mirror: true }],
      [-2, 9, -11, 2, 12, -10, 12, 29],
    ]],
    ["right_front_leg", { pivot: [-2.5, 6, -3.5] }, [
      [-4, 0, -5, -1, 6, -2, 22, 18],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 6, 3.5] }, [
      [-4, 0, 2, -1, 6, 5, 22, 27],
    ]],
    ["left_hind_leg", { pivot: [2.5, 6, 3.5] }, [
      [1, 0, 2, 4, 6, 5, 34, 27],
    ]],
    ["body", { pivot: [3, 5, -5] }, [
      [-4, 6, -6, 4, 12, 6, 0, 0],
    ]],
    ["left_front_leg", { pivot: [2.5, 6, -3.5] }, [
      [1, 0, -5, 4, 6, -2, 34, 18],
    ]],
  ],
  "mooshroom#main": [
    ["head", { pivot: [0, 20, -8] }, [
      [-4, 16, -14, 4, 24, -8, 0, 0],
      [-3, 16, -15, 3, 19, -14, 1, 33],
      [-5, 22, -13, -4, 25, -12, 22, 0],
      [4, 22, -13, 5, 25, -12, 22, 0],
    ]],
    ["right_front_leg", { pivot: [-4, 12, -5] }, [
      [-6, 0, -7, -2, 12, -3, 0, 16],
    ]],
    ["right_hind_leg", { pivot: [-4, 12, 7] }, [
      [-6, 0, 5, -2, 12, 9, 0, 16],
    ]],
    ["left_hind_leg", { pivot: [4, 12, 7] }, [
      [2, 0, 5, 6, 12, 9, 0, 16, { mirror: true }],
    ]],
    ["body", { pivot: [0, 19, 2], rotation: [90, 0, 0] }, [
      [-6, 11, -5, 6, 29, 5, 18, 4],
      [-2, 11, -6, 2, 17, -5, 52, 0, { faces: ['west', 'south', 'east', 'up', 'down'] }],
    ]],
    ["left_front_leg", { pivot: [4, 12, -5] }, [
      [2, 0, -7, 6, 12, -3, 0, 16, { mirror: true }],
    ]],
  ],
  "mooshroom_baby#main": [
    ["head", { pivot: [0, 10.431, -5.1667] }, [
      [-3, 9, -10, 3, 15, -5, 0, 18],
      [3, 14, -9, 4, 16, -8, 8, 29],
      [-4, 14, -9, -3, 16, -8, 4, 29, { mirror: true }],
      [-2, 9, -11, 2, 12, -10, 12, 29],
    ]],
    ["right_front_leg", { pivot: [-2.5, 6, -3.5] }, [
      [-4, 0, -5, -1, 6, -2, 22, 18],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 6, 3.5] }, [
      [-4, 0, 2, -1, 6, 5, 22, 27],
    ]],
    ["left_hind_leg", { pivot: [2.5, 6, 3.5] }, [
      [1, 0, 2, 4, 6, 5, 34, 27],
    ]],
    ["body", { pivot: [3, 5, -5] }, [
      [-4, 6, -6, 4, 12, 6, 0, 0],
    ]],
    ["left_front_leg", { pivot: [2.5, 6, -3.5] }, [
      [1, 0, -5, 4, 6, -2, 34, 18],
    ]],
  ],
  "pig#main": [
    ["head", { pivot: [0, 12, -6] }, [
      [-4, 8, -14, 4, 16, -6, 0, 0],
      [-2, 9, -15, 2, 12, -14, 16, 16, { faces: ['west', 'south', 'east', 'up', 'down'] }],
    ]],
    ["right_front_leg", { pivot: [-3, 6, -5] }, [
      [-5, 0, -7, -1, 6, -3, 0, 16],
    ]],
    ["right_hind_leg", { pivot: [-3, 6, 7] }, [
      [-5, 0, 5, -1, 6, 9, 0, 16],
    ]],
    ["left_hind_leg", { pivot: [3, 6, 7] }, [
      [1, 0, 5, 5, 6, 9, 0, 16, { mirror: true }],
    ]],
    ["body", { pivot: [0, 13, 2], rotation: [90, 0, 0] }, [
      [-5, 7, -5, 5, 23, 3, 28, 8],
    ]],
    ["left_front_leg", { pivot: [3, 6, -5] }, [
      [1, 0, -7, 5, 6, -3, 0, 16, { mirror: true }],
    ]],
  ],
  "pig_baby#main": [
    ["head", { pivot: [0, 5, -2] }, [
      [-3.525, 3.975, -7.025, 3.525, 10.025, -0.975, 0, 15, { uv: { w: 7, h: 6, d: 6 } }],
      [-1.515, 4.96, -8.015, 1.515, 6.99, -6.985, 6, 27, { uv: { w: 3, h: 2, d: 1 } }],
    ]],
    ["right_front_leg", { pivot: [-2.5, 2, -3] }, [
      [-3.5, 0, -4, -1.5, 2, -2, 23, 0],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 2, 4] }, [
      [-3.5, 0, 3, -1.5, 2, 5, 23, 4],
    ]],
    ["left_hind_leg", { pivot: [2.5, 2, 4] }, [
      [1.5, 0, 3, 3.5, 2, 5, 0, 4],
    ]],
    ["body", { pivot: [0, 5, 0.5] }, [
      [-3.5, 2, -4, 3.5, 8, 5, 0, 0],
    ]],
    ["left_front_leg", { pivot: [2.5, 2, -3] }, [
      [1.5, 0, -4, 3.5, 2, -2, 0, 0],
    ]],
  ],
  "sheep#main": [
    ["head", { pivot: [0, 18, -8] }, [
      [-3, 16, -14, 3, 22, -6, 0, 0],
    ]],
    ["right_front_leg", { pivot: [-3, 12, -5] }, [
      [-5, 0, -7, -1, 12, -3, 0, 16, { mirror: true }],
    ]],
    ["right_hind_leg", { pivot: [-3, 12, 7] }, [
      [-5, 0, 5, -1, 12, 9, 0, 16, { mirror: true }],
    ]],
    ["left_hind_leg", { pivot: [3, 12, 7] }, [
      [1, 0, 5, 5, 12, 9, 0, 16],
    ]],
    ["body", { pivot: [0, 19, 2], rotation: [90, 0, 0] }, [
      [-4, 13, -5, 4, 29, 1, 28, 8],
    ]],
    ["left_front_leg", { pivot: [3, 12, -5] }, [
      [1, 0, -7, 5, 12, -3, 0, 16],
    ]],
  ],
  "sheep_baby#main": [
    ["head", { pivot: [0, 8.5, -2.5] }, [
      [-2.5, 8, -6, 2.5, 13, -1, 0, 0],
    ]],
    ["right_front_leg", { pivot: [-2, 5, -2] }, [
      [-3, 0, -3, -1, 5, -1, 8, 23],
    ]],
    ["right_hind_leg", { pivot: [-2, 5, 3] }, [
      [-3, 0, 2, -1, 5, 4, 0, 23],
    ]],
    ["left_hind_leg", { pivot: [2, 5, 3] }, [
      [1, 0, 2, 3, 5, 4, 24, 12],
    ]],
    ["body", { pivot: [0, 7, 0.5] }, [
      [-3, 5, -4, 3, 9, 5, 0, 10],
    ]],
    ["left_front_leg", { pivot: [2, 5, -2] }, [
      [1, 0, -3, 3, 5, -1, 24, 5],
    ]],
  ],
  "wolf#main": [
    ["real_head", { pivot: [-1, 10.5, -7] }, [
      [-3, 7.5, -9, 3, 13.5, -5, 0, 0],
      [-3, 13.5, -7, -1, 15.5, -6, 16, 14],
      [1, 13.5, -7, 3, 15.5, -6, 16, 14],
      [-1.5, 7.501, -12, 1.5, 10.501, -8, 0, 10],
    ]],
    ["right_front_leg", { pivot: [-2.5, 8, -4] }, [
      [-2.5, 0, -5, -0.5, 8, -3, 0, 18, { mirror: true }],
    ]],
    ["right_hind_leg", { pivot: [-2.5, 8, 7] }, [
      [-2.5, 0, 6, -0.5, 8, 8, 0, 18, { mirror: true }],
    ]],
    ["upper_body", { pivot: [-1, 10, -3], rotation: [90, 0, 0] }, [
      [-4, 7, -6, 4, 13, 1, 21, 0],
    ]],
    ["real_tail", { pivot: [-1, 12, 8], rotation: [36, 0, 0] }, [
      [-1, 4, 7, 1, 12, 9, 9, 18],
    ]],
    ["left_hind_leg", { pivot: [0.5, 8, 7] }, [
      [0.5, 0, 6, 2.5, 8, 8, 0, 18],
    ]],
    ["body", { pivot: [0, 10, 2], rotation: [90, 0, 0] }, [
      [-3, 3, -1, 3, 12, 5, 18, 14, { faces: ['west', 'south', 'east', 'north', 'down'] }],
    ]],
    ["left_front_leg", { pivot: [0.5, 8, -4] }, [
      [0.5, 0, -5, 2.5, 8, -3, 0, 18],
    ]],
  ],
  "wolf_baby#main": [
    ["head", { pivot: [0, 5.75, -4] }, [
      [-3.015, 3.975, -7.025, 3.035, 9.025, -1.975, 0, 12, { uv: { w: 6, h: 5, d: 5 } }],
      [-1.5, 3.99, -9, 1.5, 5.99, -7, 17, 12],
    ]],
    ["right_ear", { pivot: [-2, 10, -4.5] }, [
      [-3, 9, -5, -1, 11, -4, 0, 5],
    ]],
    ["left_ear", { pivot: [2, 10, -4.5] }, [
      [1, 9, -5, 3, 11, -4, 20, 5],
    ]],
    ["right_front_leg", { pivot: [-1.5, 3, -3] }, [
      [-2.5, 0, -4, -0.5, 3, -2, 0, 0],
    ]],
    ["right_hind_leg", { pivot: [-1.5, 3, 3] }, [
      [-2.5, 0, 2, -0.5, 3, 4, 0, 22],
    ]],
    ["tail_r1", { pivot: [0, 5.4196, 3.4732], rotation: [152.383, 0, 0] }, [
      [-1, 5.1196, 2.4732, 1, 11.1196, 4.4732, 22, 16],
    ]],
    ["left_hind_leg", { pivot: [1.5, 3, 3] }, [
      [0.5, 0, 2, 2.5, 3, 4, 8, 22],
    ]],
    ["body", { pivot: [0, 5, 0] }, [
      [-3, 3, -4, 3, 7, 4, 0, 0],
    ]],
    ["left_front_leg", { pivot: [1.5, 3, -3] }, [
      [0.5, 0, -4, 2.5, 3, -2, 20, 0],
    ]],
  ],
  "cat#main": [
    ["head", { pivot: [0, 7.1968, -7.2] }, [
      [-2, 5.5968, -9.6, 2, 8.7968, -5.6, 0, 0, { uv: { w: 5, h: 4, d: 5 } }],
      [-1.2, 5.5976, -10.4, 1.2, 7.1976, -8.8, 0, 24, { uv: { w: 3, h: 2, d: 2 }, faces: ['west', 'south', 'east', 'up', 'down'] }],
      [-1.6, 8.7968, -7.2, -0.8, 9.5968, -5.6, 0, 10, { uv: { w: 1, h: 1, d: 2 } }],
      [0.8, 8.7968, -7.2, 1.6, 9.5968, -5.6, 6, 10, { uv: { w: 1, h: 1, d: 2 } }],
    ]],
    ["tail1", { pivot: [0, 7.1968, 6.4], rotation: [51.566, 0, 0] }, [
      [-0.4, 0.7968, 6.4, 0.4, 7.1968, 7.2, 0, 15, { uv: { w: 1, h: 8, d: 1 } }],
    ]],
    ["right_front_leg", { pivot: [-0.96, 7.9168, -4] }, [
      [-1.76, -0.0832, -4, -0.16, 7.9168, -2.4, 40, 0, { uv: { w: 2, h: 10, d: 2 } }],
    ]],
    ["tail2", { pivot: [0, 3.1968, 11.2] }, [
      [-0.384, -3.1872, 11.216, 0.384, 3.1808, 11.984, 4, 15, { uv: { w: 1, h: 8, d: 1 } }],
    ]],
    ["right_hind_leg", { pivot: [-0.88, 4.7968, 4] }, [
      [-1.68, -0.0032, 4.8, -0.08, 4.7968, 6.4, 8, 13, { uv: { w: 2, h: 6, d: 2 } }],
    ]],
    ["left_hind_leg", { pivot: [0.88, 4.7968, 4] }, [
      [0.08, -0.0032, 4.8, 1.68, 4.7968, 6.4, 8, 13, { uv: { w: 2, h: 6, d: 2 } }],
    ]],
    ["body", { pivot: [0, 9.5968, -8], rotation: [90, 0, 0] }, [
      [-1.6, -5.6032, -14.4, 1.6, 7.1968, -9.6, 20, 0, { uv: { w: 4, h: 16, d: 6 } }],
    ]],
    ["left_front_leg", { pivot: [0.96, 7.9168, -4] }, [
      [0.16, -0.0832, -4, 1.76, 7.9168, -2.4, 40, 0, { uv: { w: 2, h: 10, d: 2 } }],
    ]],
  ],
  "cat_baby#main": [
    ["head", { pivot: [0, 4, -3.125] }, [
      [-2.5, 3, -6, 2.5, 7, -2, 0, 0],
      [-2, 7, -4, -1, 8, -2, 18, 0],
      [1, 7, -4, 2, 8, -2, 24, 0],
      [-1.5, 3, -7, 1.5, 5, -6, 18, 3],
    ]],
    ["right_front_leg", { pivot: [-1, 2, -1.5] }, [
      [-1.5, 0, -2.5, -0.5, 2, -0.5, 12, 18],
    ]],
    ["tail1", { pivot: [0, 4.893, 3.9151], rotation: [-32.5, 0, 0] }, [
      [-0.5, 4, 4, 0.5, 5, 9, 0, 18],
    ]],
    ["right_hind_leg", { pivot: [-1, 2, 2.5] }, [
      [-1.5, 0, 1.5, -0.5, 2, 3.5, 12, 22],
    ]],
    ["left_hind_leg", { pivot: [1, 2, 2.5] }, [
      [0.5, 0, 1.5, 1.5, 2, 3.5, 18, 22],
    ]],
    ["body", { pivot: [0, 3.5, 0.5] }, [
      [-2, 2, -3, 2, 5, 4, 0, 8],
    ]],
    ["left_front_leg", { pivot: [1, 2, -1.5] }, [
      [0.5, 0, -2.5, 1.5, 2, -0.5, 18, 18],
    ]],
  ],
  "ocelot#main": [
    ["head", { pivot: [0, 9, -9] }, [
      [-2.5, 7, -12, 2.5, 11, -7, 0, 0],
      [-1.5, 7.001, -13, 1.5, 9.001, -11, 0, 24, { faces: ['west', 'south', 'east', 'up', 'down'] }],
      [-2, 11, -9, -1, 12, -7, 0, 10],
      [1, 11, -9, 2, 12, -7, 6, 10],
    ]],
    ["tail1", { pivot: [0, 9, 8], rotation: [51.566, 0, 0] }, [
      [-0.5, 1, 8, 0.5, 9, 9, 0, 15],
    ]],
    ["right_front_leg", { pivot: [-1.2, 9.9, -5] }, [
      [-2.2, -0.1, -5, -0.2, 9.9, -3, 40, 0],
    ]],
    ["tail2", { pivot: [0, 4, 14] }, [
      [-0.48, -3.98, 14.02, 0.48, 3.98, 14.98, 4, 15, { uv: { w: 1, h: 8, d: 1 } }],
    ]],
    ["right_hind_leg", { pivot: [-1.1, 6, 5] }, [
      [-2.1, 0, 6, -0.1, 6, 8, 8, 13],
    ]],
    ["left_hind_leg", { pivot: [1.1, 6, 5] }, [
      [0.1, 0, 6, 2.1, 6, 8, 8, 13],
    ]],
    ["body", { pivot: [0, 12, -10], rotation: [90, 0, 0] }, [
      [-2, -7, -18, 2, 9, -12, 20, 0],
    ]],
    ["left_front_leg", { pivot: [1.2, 9.9, -5] }, [
      [0.2, -0.1, -5, 2.2, 9.9, -3, 40, 0],
    ]],
  ],
  "ocelot_baby#main": [
    ["head", { pivot: [0, 4, -3.125] }, [
      [-2.5, 3, -6, 2.5, 7, -2, 0, 0],
      [-2, 7, -4, -1, 8, -2, 18, 0],
      [1, 7, -4, 2, 8, -2, 24, 0],
      [-1.5, 3, -7, 1.5, 5, -6, 18, 3],
    ]],
    ["right_front_leg", { pivot: [-1, 2, -1.5] }, [
      [-1.5, 0, -2.5, -0.5, 2, -0.5, 12, 18],
    ]],
    ["tail1", { pivot: [0, 4.893, 3.9151], rotation: [-32.5, 0, 0] }, [
      [-0.5, 4, 4, 0.5, 5, 9, 0, 18],
    ]],
    ["right_hind_leg", { pivot: [-1, 2, 2.5] }, [
      [-1.5, 0, 1.5, -0.5, 2, 3.5, 12, 22],
    ]],
    ["left_hind_leg", { pivot: [1, 2, 2.5] }, [
      [0.5, 0, 1.5, 1.5, 2, 3.5, 18, 22],
    ]],
    ["body", { pivot: [0, 3.5, 0.5] }, [
      [-2, 2, -3, 2, 5, 4, 0, 8],
    ]],
    ["left_front_leg", { pivot: [1, 2, -1.5] }, [
      [0.5, 0, -2.5, 1.5, 2, -0.5, 18, 18],
    ]],
  ],
  "enderman#eyes": [
    ["head", { pivot: [0, 37, 0] }, [
      [-4, 37, -4, 4, 45, 4, 0, 0, { faces: ['south'] }],
    ]],
  ],
  "phantom#eyes": [
    ["head", { pivot: [0, 23.7038, -7.0649], rotation: [5.73, 0, 0] }, [
      [-4, 22.7038, -12.0649, 3, 25.7038, -7.0649, 0, 0, { faces: ['south'] }],
    ]],
  ],
  "spider#eyes": [
    ["head", { pivot: [0, 9, -3] }, [
      [-4, 5, -11, 4, 13, -3, 32, 4, { faces: ['west', 'south', 'east'] }],
    ]],
  ],
  "cave_spider#eyes": [
    ["head", { pivot: [0, 6.2952, -2.1] }, [
      [-2.8, 3.4952, -7.7, 2.8, 9.0952, -2.1, 32, 4, { uv: { w: 8, h: 8, d: 8 }, faces: ['west', 'south', 'east'] }],
    ]],
  ],
}

// These layers were rebuilt independently from 26.3 LayerDefinitions and
// retain every Cube.polygons face, including degenerate faces of 0-thickness
// cuboids. The geometry fix must not drop Java polygons just because their
// texture region has no area.
const P1_FULL_FACE_LAYER_SPECS = {
  "creeper#main": [
    ["head", { pivot: [0, 18, 0] }, [
      [-4, 18, -4, 4, 26, 4, 0, 0],
    ]],
    ["right_front_leg", { pivot: [-2, 6, -4] }, [
      [-4, 0, -6, 0, 6, -2, 0, 16],
    ]],
    ["right_hind_leg", { pivot: [-2, 6, 4] }, [
      [-4, 0, 2, 0, 6, 6, 0, 16],
    ]],
    ["left_hind_leg", { pivot: [2, 6, 4] }, [
      [0, 0, 2, 4, 6, 6, 0, 16],
    ]],
    ["body", { pivot: [0, 18, 0] }, [
      [-4, 6, -2, 4, 18, 2, 16, 16],
    ]],
    ["left_front_leg", { pivot: [2, 6, -4] }, [
      [0, 0, -6, 4, 6, -2, 0, 16],
    ]],
  ],
  "zombie_nautilus_coral#main": [
    ["shell", { pivot: [0, 8, -1] }, [
      [-7, 8, -8, 7, 18, 8, 0, 0],
      [-7, 0, -8, 7, 8, 12, 0, 26],
      [-7, 0, 4.99, 7, 8, 5.01, 48, 26, { uv: { w: 14, h: 8, d: 0 } }],
    ]],
    ["yellow_coral_second", { pivot: [8, 14.5, 4], rotation: [0, -45, 0] }, [
      [3.5, 10, 3.99, 9.5, 18, 4.01, 0, 85, { uv: { w: 6, h: 8, d: 0 } }],
    ]],
    ["yellow_coral_first", { pivot: [8, 14.5, 2], rotation: [0, 45, 0] }, [
      [3.5, 10, 1.99, 9.5, 18, 2.01, 0, 85, { uv: { w: 6, h: 8, d: 0 } }],
    ]],
    ["red_coral_second", { pivot: [7.5, 4.5, -7.5], rotation: [0, -47.498, 0] }, [
      [5, 0, -7.51, 9, 10, -7.49, 0, 112, { uv: { w: 4, h: 10, d: 0 } }],
    ]],
    ["red_coral_first", { pivot: [8, 3.5, -9], rotation: [0, 45, 0] }, [
      [3.5, -1, -9.01, 9.5, 9, -8.99, 0, 112, { uv: { w: 6, h: 10, d: 0 } }],
    ]],
    ["blue_second", { pivot: [-6, 3.5, -5.5], rotation: [0, 45, 0] }, [
      [-9.5, -1, -5.51, -4.5, 9, -5.49, 0, 102, { uv: { w: 5, h: 10, d: 0 } }],
    ]],
    ["blue_first", { pivot: [-6, 3.5, -3.5], rotation: [0, -45, 0] }, [
      [-9.5, -1, -3.51, -4.5, 9, -3.49, 0, 102, { uv: { w: 5, h: 10, d: 0 } }],
    ]],
    ["pink_coral", { pivot: [-4.5, 21.5, 2] }, [
      [-9, 16.99, 2, -3, 17.01, 10, -8, 94, { uv: { w: 6, h: 0, d: 8 } }],
    ]],
    ["pink_coral_second", { pivot: [-6, 17, 6], rotation: [0, 0, -90] }, [
      [-9, 16.99, 2, -3, 17.01, 10, -8, 94, { uv: { w: 6, h: 0, d: 8 } }],
    ]],
    ["body", { pivot: [0, 3.5, 6.3] }, [
      [-5, 0.01, 3.3, 5, 8.01, 17.3, 0, 54],
      [-5, 0.01, 13.29, 5, 8.01, 13.31, 0, 76, { uv: { w: 10, h: 8, d: 0 } }],
    ]],
    ["lower_mouth", { pivot: [0, 2.01, 13.3] }, [
      [-4.999, -0.009, 13.301, 4.999, 3.989, 17.299, 54, 62, { uv: { w: 10, h: 4, d: 4 } }],
    ]],
    ["upper_mouth", { pivot: [0, 6.01, 13.3] }, [
      [-4.999, 4.011, 13.301, 4.999, 8.009, 17.299, 54, 54, { uv: { w: 10, h: 4, d: 4 } }],
    ]],
    ["inner_mouth", { pivot: [0, 4.01, 13.8] }, [
      [-3, 2.01, 13.3, 3, 6.01, 17.3, 54, 70],
    ]],
  ],
  "silverfish#main": [
    ["segment2", { pivot: [0, 4, 1] }, [
      [-3, 0, -0.5, 3, 4, 2.5, 0, 9],
    ]],
    ["segment1", { pivot: [0, 3, -1.5] }, [
      [-2, 0, -2.5, 2, 3, -0.5, 0, 4],
    ]],
    ["segment0", { pivot: [0, 2, -3.5] }, [
      [-1.5, 0, -4.5, 1.5, 2, -2.5, 0, 0],
    ]],
    ["layer0", { pivot: [0, 8, 1] }, [
      [-5, 0, -0.5, 5, 8, 2.5, 20, 0],
    ]],
    ["layer1", { pivot: [0, 4, 7] }, [
      [-3, 0, 5.5, 3, 4, 8.5, 20, 11],
    ]],
    ["layer2", { pivot: [0, 5, -1.5] }, [
      [-3, 0, -3, 3, 5, -1, 20, 18],
    ]],
    ["segment6", { pivot: [0, 1, 11.5] }, [
      [-0.5, 0, 10.5, 0.5, 1, 12.5, 13, 4],
    ]],
    ["segment5", { pivot: [0, 1, 9.5] }, [
      [-1, 0, 8.5, 1, 1, 10.5, 11, 0],
    ]],
    ["segment4", { pivot: [0, 2, 7] }, [
      [-1, 0, 5.5, 1, 2, 8.5, 0, 22],
    ]],
    ["segment3", { pivot: [0, 3, 4] }, [
      [-1.5, 0, 2.5, 1.5, 3, 5.5, 0, 16],
    ]],
  ],
  "endermite#main": [
    ["segment2", { pivot: [0, 3, 3] }, [
      [-1.5, 0, 2.5, 1.5, 3, 3.5, 0, 14],
    ]],
    ["segment1", { pivot: [0, 4, 0] }, [
      [-3, 0, -2.5, 3, 4, 2.5, 0, 5],
    ]],
    ["segment0", { pivot: [0, 3, -3.5] }, [
      [-2, 0, -4.5, 2, 3, -2.5, 0, 0],
    ]],
    ["segment3", { pivot: [0, 2, 4] }, [
      [-0.5, 0, 3.5, 0.5, 2, 4.5, 0, 18],
    ]],
  ],
  "magma_cube#main": [
    ["cube0", { pivot: [0, 24, 0] }, [
      [-4, 7, -4, 4, 8, 4, 0, 0],
    ]],
    ["cube2", { pivot: [0, 24, 0] }, [
      [-4, 5, -4, 4, 6, 4, 0, 18],
    ]],
    ["cube1", { pivot: [0, 24, 0] }, [
      [-4, 6, -4, 4, 7, 4, 0, 9],
    ]],
    ["cube4", { pivot: [0, 24, 0] }, [
      [-4, 3, -4, 4, 4, 4, 32, 0],
    ]],
    ["cube3", { pivot: [0, 24, 0] }, [
      [-4, 4, -4, 4, 5, 4, 0, 27],
    ]],
    ["cube6", { pivot: [0, 24, 0] }, [
      [-4, 1, -4, 4, 2, 4, 32, 18],
    ]],
    ["cube5", { pivot: [0, 24, 0] }, [
      [-4, 2, -4, 4, 3, 4, 32, 9],
    ]],
    ["cube7", { pivot: [0, 24, 0] }, [
      [-4, 0, -4, 4, 1, 4, 32, 27],
    ]],
    ["inside_cube", { pivot: [0, 24, 0] }, [
      [-2, 2, -2, 2, 6, 2, 24, 40],
    ]],
  ],
  "blaze#main": [
    ["part0", { pivot: [9, 25, 0] }, [
      [9, 17, 0, 11, 25, 2, 0, 16],
    ]],
    ["part1", { pivot: [0, 25.1224, 9] }, [
      [0, 17.1224, 9, 2, 25.1224, 11, 0, 16],
    ]],
    ["part2", { pivot: [-9, 25.4597, 0] }, [
      [-9, 17.4597, 0, -7, 25.4597, 2, 0, 16],
    ]],
    ["head", { pivot: [0, 24, 0] }, [
      [-4, 20, -4, 4, 28, 4, 0, 0],
    ]],
    ["part3", { pivot: [0, 25.9292, -9] }, [
      [0, 17.9292, -9, 2, 25.9292, -7, 0, 16],
    ]],
    ["part11", { pivot: [2.2699, 13.3857, -4.4551] }, [
      [2.2699, 5.3857, -4.4551, 4.2699, 13.3857, -2.4551, 0, 16],
    ]],
    ["part4", { pivot: [4.9498, 22.4161, 4.9498] }, [
      [4.9498, 14.4161, 4.9498, 6.9498, 22.4161, 6.9498, 0, 16],
    ]],
    ["part10", { pivot: [-4.4551, 12.6533, -2.2699] }, [
      [-4.4551, 4.6533, -2.2699, -2.4551, 12.6533, -0.2699, 0, 16],
    ]],
    ["part5", { pivot: [-4.9497, 22.8011, 4.9498] }, [
      [-4.9497, 14.8011, 4.9498, -2.9497, 22.8011, 6.9498, 0, 16],
    ]],
    ["part6", { pivot: [-4.9497, 22.99, -4.9497] }, [
      [-4.9497, 14.99, -4.9497, -2.9497, 22.99, -2.9497, 0, 16],
    ]],
    ["part7", { pivot: [4.9498, 22.9365, -4.9497] }, [
      [4.9498, 14.9365, -4.9497, 6.9498, 22.9365, -2.9497, 0, 16],
    ]],
    ["part8", { pivot: [4.4551, 12.0398, 2.2699] }, [
      [4.4551, 4.0398, 2.2699, 6.4551, 12.0398, 4.2699, 0, 16],
    ]],
    ["part9", { pivot: [-2.2699, 12.107, 4.4551] }, [
      [-2.2699, 4.107, 4.4551, -0.2699, 12.107, 6.4551, 0, 16],
    ]],
  ],
  "bat#main": [
    ["head", { pivot: [0, 7, 0] }, [
      [-2, 7, -1, 2, 10, 1, 0, 7],
    ]],
    ["right_ear", { pivot: [-1.5, 9, 0] }, [
      [-4, 8, -0.01, -1, 13, 0.01, 1, 15, { uv: { w: 3, h: 5, d: 0 } }],
    ]],
    ["left_ear", { pivot: [1.1, 10, 0] }, [
      [1, 8, -0.01, 4, 13, 0.01, 8, 15, { uv: { w: 3, h: 5, d: 0 } }],
    ]],
    ["body", { pivot: [0, 7, 0] }, [
      [-1.5, 2, -1, 1.5, 7, 1, 0, 0],
    ]],
    ["feet", { pivot: [0, 2, 0] }, [
      [-1.5, 0, -0.01, 1.5, 2, 0.01, 16, 16, { uv: { w: 3, h: 2, d: 0 } }],
    ]],
    ["right_wing", { pivot: [-1.5, 7, 0] }, [
      [-3.5, 2, -0.01, -1.5, 9, 0.01, 12, 0, { uv: { w: 2, h: 7, d: 0 } }],
    ]],
    ["right_wing_tip", { pivot: [-3.5, 7, 0] }, [
      [-9.5, 1, -0.01, -3.5, 9, 0.01, 16, 0, { uv: { w: 6, h: 8, d: 0 } }],
    ]],
    ["left_wing", { pivot: [1.5, 7, 0] }, [
      [1.5, 2, -0.01, 3.5, 9, 0.01, 12, 7, { uv: { w: 2, h: 7, d: 0 } }],
    ]],
    ["left_wing_tip", { pivot: [3.5, 7, 0] }, [
      [3.5, 1, -0.01, 9.5, 9, 0.01, 16, 8, { uv: { w: 6, h: 8, d: 0 } }],
    ]],
  ],
  "parrot#main": [
    ["head", { pivot: [0, 8.31, -2.76] }, [
      [-1, 6.81, -3.76, 1, 9.81, -1.76, 2, 2],
    ]],
    ["beak1", { pivot: [0, 8.81, -4.26] }, [
      [-0.5, 7.81, -4.76, 0.5, 9.81, -3.76, 11, 7],
    ]],
    ["beak2", { pivot: [0, 10.06, -5.21] }, [
      [-0.5, 8.06, -5.71, 0.5, 10.06, -4.71, 16, 7],
    ]],
    ["feather", { pivot: [0, 10.46, -2.61], rotation: [-12.685, 0, 0] }, [
      [-0.01, 9.46, -4.61, 0.01, 14.46, -0.61, 2, 18, { uv: { w: 0, h: 5, d: 4 } }],
    ]],
    ["head2", { pivot: [0, 10.31, -3.76] }, [
      [-1, 9.81, -5.76, 1, 10.81, -1.76, 10, 0],
    ]],
    ["left_leg", { pivot: [1, 2, -1.05], rotation: [-1.713, 0, 0] }, [
      [0.5, 0, -1.55, 1.5, 2, -0.55, 14, 18],
    ]],
    ["right_wing", { pivot: [-1.5, 7.06, -2.76], rotation: [140.002, 0, -180] }, [
      [-2, 2.06, -4.26, -1, 7.06, -1.26, 19, 8],
    ]],
    ["right_leg", { pivot: [-1, 2, -1.05], rotation: [-1.713, 0, 0] }, [
      [-1.5, 0, -1.55, -0.5, 2, -0.55, 14, 18],
    ]],
    ["tail", { pivot: [0, 2.93, 1.16], rotation: [58.155, 0, 0] }, [
      [-1.5, -0.07, 0.16, 1.5, 3.93, 1.16, 22, 1],
    ]],
    ["left_wing", { pivot: [1.5, 7.06, -2.76], rotation: [140.002, 0, -180] }, [
      [1, 2.06, -4.26, 2, 7.06, -1.26, 19, 8],
    ]],
    ["body", { pivot: [0, 7.5, -3], rotation: [28.287, 0, 0] }, [
      [-1.5, 1.5, -4.5, 1.5, 7.5, -1.5, 2, 8],
    ]],
  ],
  "phantom#main": [
    ["body", { pivot: [0, 24, 0], rotation: [-5.73, 0, 0] }, [
      [-3, 23, -8, 2, 26, 1, 0, 8],
    ]],
    ["head", { pivot: [0, 23.7038, -7.0649], rotation: [5.73, 0, 0] }, [
      [-4, 22.7038, -12.0649, 3, 25.7038, -7.0649, 0, 0],
    ]],
    ["right_wing_base", { pivot: [-3, 26.7887, -7.7604], rotation: [-5.701, -0.571, 5.701] }, [
      [-9, 24.7887, -7.7604, -3, 26.7887, 1.2396, 23, 12, { mirror: true }],
    ]],
    ["right_wing_tip", { pivot: [-8.97, 26.1927, -7.8202], rotation: [-5.616, -1.137, 11.403] }, [
      [-21.97, 25.1927, -7.8202, -8.97, 26.1927, 1.1798, 16, 24, { mirror: true }],
    ]],
    ["tail_base", { pivot: [0, 25.8902, 1.1947], rotation: [-5.73, 0, 0] }, [
      [-2, 23.8902, 1.1947, 1, 25.8902, 7.1947, 3, 20],
    ]],
    ["tail_tip", { pivot: [0, 24.7937, 7.1148], rotation: [-5.73, 0, 0] }, [
      [-1, 23.7937, 7.1148, 0, 24.7937, 13.1148, 4, 29],
    ]],
    ["left_wing_base", { pivot: [2, 26.7887, -7.7604], rotation: [-5.701, 0.571, -5.701] }, [
      [2, 24.7887, -7.7604, 8, 26.7887, 1.2396, 23, 12],
    ]],
    ["left_wing_tip", { pivot: [7.97, 26.1927, -7.8202], rotation: [-5.616, 1.136, -11.403] }, [
      [7.97, 25.1927, -7.8202, 20.97, 26.1927, 1.1798, 16, 24],
    ]],
  ],
  "frog#main": [
    ["left_leg", { pivot: [3.5, 3, 4] }, [
      [2.5, 0, 2, 5.5, 3, 6, 14, 25],
    ]],
    ["left_foot", { pivot: [5.5, 0, 4] }, [
      [1.5, -0.02, 0, 9.5, 0, 8, 2, 32, { uv: { w: 8, h: 0, d: 8 } }],
    ]],
    ["right_leg", { pivot: [-3.5, 3, 4] }, [
      [-5.5, 0, 2, -2.5, 3, 6, 0, 25],
    ]],
    ["right_foot", { pivot: [-5.5, 0, 4] }, [
      [-9.5, -0.02, 0, -1.5, 0, 8, 18, 32, { uv: { w: 8, h: 0, d: 8 } }],
    ]],
    ["body", { pivot: [0, 2, 4] }, [
      [-3.5, 1, -4, 3.5, 4, 5, 3, 1],
      [-3.5, 2.99, -4, 3.5, 3.01, 5, 23, 22, { uv: { w: 7, h: 0, d: 9 } }],
    ]],
    ["head", { pivot: [0, 4, 3] }, [
      [-3.5, 4.99, -4, 3.5, 5.01, 5, 23, 13, { uv: { w: 7, h: 0, d: 9 } }],
      [-3.5, 3, -4, 3.5, 6, 5, 0, 13],
    ]],
    ["right_eye", { pivot: [-2, 7, -1.5] }, [
      [-3.5, 6, -3, -0.5, 8, 0, 0, 0],
    ]],
    ["left_eye", { pivot: [2, 7, -1.5] }, [
      [0.5, 6, -3, 3.5, 8, 0, 0, 5],
    ]],
    ["right_arm", { pivot: [-4, 3, -2.5] }, [
      [-5, 0, -3.5, -3, 3, -0.5, 0, 38],
    ]],
    ["right_hand", { pivot: [-4, 0, -2.5] }, [
      [-8, -0.02, -7.5, 0, 0, 0.5, 2, 40, { uv: { w: 8, h: 0, d: 8 } }],
    ]],
    ["tongue", { pivot: [0, 3.01, 5] }, [
      [-2, 3, -2.1, 2, 3.02, 4.9, 17, 13, { uv: { w: 4, h: 0, d: 7 } }],
    ]],
    ["left_arm", { pivot: [4, 3, -2.5] }, [
      [3, 0, -3.5, 5, 3, -0.5, 0, 32],
    ]],
    ["left_hand", { pivot: [4, 0, -3.5] }, [
      [0, -0.02, -7.5, 8, 0, 0.5, 18, 40, { uv: { w: 8, h: 0, d: 8 } }],
    ]],
    ["croaking_body", { pivot: [0, 3, -1] }, [
      [-3.4, 1.2, -3.8, 3.4, 3, -1, 26, 5, { uv: { w: 7, h: 2, d: 3 } }],
    ]],
  ],
  "turtle#main": [
    ["head", { pivot: [0, 5, -10] }, [
      [-3, 1, -13, 3, 6, -7, 3, 0],
    ]],
    ["right_front_leg", { pivot: [-5, 3, -4] }, [
      [-18, 2, -6, -5, 3, -1, 27, 30],
    ]],
    ["right_hind_leg", { pivot: [-3.5, 2, 11] }, [
      [-5.5, 1, 11, -1.5, 2, 21, 1, 23],
    ]],
    ["egg_belly", { pivot: [0, 13, -10], rotation: [90, 0, 0] }, [
      [-4.5, -8, -24, 4.5, 10, -23, 70, 33],
    ]],
    ["left_hind_leg", { pivot: [3.5, 2, 11] }, [
      [1.5, 1, 11, 5.5, 2, 21, 1, 12],
    ]],
    ["body", { pivot: [0, 13, -10], rotation: [90, 0, 0] }, [
      [-9.5, -10, -20, 9.5, 10, -14, 7, 37],
      [-5.5, -8, -23, 5.5, 10, -20, 31, 1],
    ]],
    ["left_front_leg", { pivot: [5, 3, -4] }, [
      [5, 2, -6, 18, 3, -1, 27, 24],
    ]],
  ],
}

/**
 * 按 26.3 LayerDefinitions 数据添加部件。
 * boxes 每项：[x0, y0, z0, x1, y1, z1, u, v, opts?]（世界坐标，y 向上，正面 -Z；
 * 0.9375 等根缩放的模型 from/to 已是缩放后坐标，opts.uv 给出原始尺寸以保留原版贴图布局）。
 */
function addBoxParts(m, skin, defs) {
  for (const [name, meta, boxes] of defs) {
    const els = boxes.map(b => box(skin.path, skin.size, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8] || {}))
    m.addPart(name, els, meta || {})
  }
}

const MOB_LEG_RENAME = {
  right_front_leg: 'leg_rightFront', left_front_leg: 'leg_leftFront',
  right_hind_leg: 'leg_rightBack', left_hind_leg: 'leg_leftBack',
}
const MOB_ARM_RENAME = {
  right_arm: 'rightArm', left_arm: 'leftArm', right_leg: 'rightLeg', left_leg: 'leftLeg',
}

function addLayerParts(m, skin, key, opts = {}) {
  const parts = P1_FULL_FACE_LAYER_SPECS[key] || MOB_LAYER_SPECS[key]
  if (!parts) throw new Error('missing 26.3 mob layer spec: ' + key)
  const { rename = null, skip = null, partMeta = null, transparent = null, emissive = null } = opts
  for (const [name, pmeta, boxes] of parts) {
    if (skip && skip.includes(name)) continue
    const mapped = rename && Object.hasOwn(rename, name) ? rename[name] : name
    const els = boxes.map(b => box(skin.path, skin.size, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8] || {}))
    const pm = { ...pmeta, ...(partMeta || {}) }
    if (transparent !== null) pm.transparent = transparent
    if (emissive !== null) pm.emissive = emissive
    m.addPart(mapped, els, pm)
  }
}

// 标准缩放（幼年 / 大型变体）
function scaleModel(model, k) {
  if (!model || k === 1) return model
  const parts = model.parts.map(p => ({
    ...p,
    pivot: p.pivot.map(v => r6(v * k)),
    offset: p.offset.map(v => r6(v * k)),
    // part.scale 保持 1：几何、pivot、offset 已按 k 缩放；渲染器会再乘 part.scale，
    // 若此处也乘 k 会形成 k² 双重缩放并使脚底离地。
    elements: p.elements.map(el => ({
      ...el,
      from: el.from.map(v => r6(v * k)),
      to: el.to.map(v => r6(v * k)),
      rotation: el.rotation
        ? {
            origin: el.rotation.origin.map(v => r6(v * k)),
            axis: el.rotation.axis,
            angle: el.rotation.angle,
          }
        : null,
    })),
  }))
  const b = model.bounds.map(v => r6(v * k))
  return { ...model, bounds: b, parts }
}

/**
 * 模型级 z -> -z 翻转：各构建器按「-Z 为正面」书写几何与正面 UV（south 面取正面贴图），
 * 统一翻转后正面特征落在 +Z。翻转只改变几何与 pivot/offset/旋转原点的 z；
 * 原版 Cube 的 UV 角点顺序在 z 翻转后保持不变，west/east 的 U 与 up/down 的 V
 * 绝不能再交换，否则与 26.3 客户端烘焙的贴图方向（镜像）不一致。
 * rotation 的分量保持构建器书写值（角度制）。
 */
function flipZModel(model) {
  if (!model) return model
  const parts = model.parts.map(p => ({
    ...p,
    pivot: [p.pivot[0], p.pivot[1], r6(-p.pivot[2])],
    offset: [p.offset[0], p.offset[1], r6(-p.offset[2])],
    elements: p.elements.map(el => {
      const from = [el.from[0], el.from[1], r6(-el.to[2])]
      const to = [el.to[0], el.to[1], r6(-el.from[2])]
      const faces = {}
      for (const [key, face] of Object.entries(el.faces)) {
        faces[key] = { ...face }
      }
      const rotation = el.rotation
        ? {
            ...el.rotation,
            origin: [el.rotation.origin[0], el.rotation.origin[1], r6(-el.rotation.origin[2])],
          }
        : null
      return { ...el, from, to, faces, rotation }
    }),
  }))
  const b = model.bounds
  const bounds = [b[0], b[1], r6(-b[5]), b[3], b[4], r6(-b[2])]
  return { ...model, bounds, parts }
}

/** 与 voxel-renderer.js rotateEulerXYZ 一致：角度制 XYZ 欧拉旋转 */
function rotateEulerDeg(v, rxDeg, ryDeg, rzDeg) {
  let [x, y, z] = v
  if (rxDeg) {
    const a = (rxDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const ny = y * c - z * s
    const nz = y * s + z * c
    y = ny; z = nz
  }
  if (ryDeg) {
    const a = (ryDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const nx = x * c - z * s
    const nz = x * s + z * c
    x = nx; z = nz
  }
  if (rzDeg) {
    const a = (rzDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const nx = x * c - y * s
    const ny = x * s + y * c
    x = nx; y = ny
  }
  return [x, y, z]
}

/**
 * 按渲染器的 part 变换（pivot / scale / rotation / offset，角度制）计算真实包围盒，
 * 将其作为 bounds 并保证脚底 minY = 0（只做 Y 向平移，几何与 pivot 同步平移）。
 */
function finalizeModelBounds(model) {
  if (!model || !model.parts.length) return model
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  const visit = (part, fn) => {
    const pv = part.pivot
    const off = part.offset
    const sc = part.scale
    const hasScale = sc[0] !== 1 || sc[1] !== 1 || sc[2] !== 1
    const [rx, ry, rz] = part.rotation
    const hasRot = Boolean(rx || ry || rz)
    for (const el of part.elements) fn(el, pv, off, sc, hasScale, rx, ry, rz, hasRot)
  }
  const transformPoint = (p, pv, off, sc, hasScale, rx, ry, rz, hasRot) => {
    if (hasScale || hasRot) {
      let q = [p[0] - pv[0], p[1] - pv[1], p[2] - pv[2]]
      if (hasScale) q = [q[0] * sc[0], q[1] * sc[1], q[2] * sc[2]]
      if (hasRot) q = rotateEulerDeg(q, rx, ry, rz)
      return [q[0] + pv[0] + off[0], q[1] + pv[1] + off[1], q[2] + pv[2] + off[2]]
    }
    return [p[0] + off[0], p[1] + off[1], p[2] + off[2]]
  }
  for (const part of model.parts) {
    visit(part, (el, pv, off, sc, hasScale, rx, ry, rz, hasRot) => {
      for (const x of [el.from[0], el.to[0]]) {
        for (const y of [el.from[1], el.to[1]]) {
          for (const z of [el.from[2], el.to[2]]) {
            const q = transformPoint([x, y, z], pv, off, sc, hasScale, rx, ry, rz, hasRot)
            if (q[0] < minX) minX = q[0]
            if (q[0] > maxX) maxX = q[0]
            if (q[1] < minY) minY = q[1]
            if (q[1] > maxY) maxY = q[1]
            if (q[2] < minZ) minZ = q[2]
            if (q[2] > maxZ) maxZ = q[2]
          }
        }
      }
    })
  }
  let placed = model
  const dy = Math.abs(minY) > 1e-9 ? -minY : 0
  if (dy) {
    const move = arr => [arr[0], r6(arr[1] + dy), arr[2]]
    placed = {
      ...model,
      parts: model.parts.map(p => ({
        ...p,
        pivot: move(p.pivot),
        elements: p.elements.map(el => ({
          ...el,
          from: move(el.from),
          to: move(el.to),
          rotation: el.rotation ? { ...el.rotation, origin: move(el.rotation.origin) } : null,
        })),
      })),
    }
  }
  const bounds = [
    r6(minX / 16), 0, r6(minZ / 16),
    r6(maxX / 16), r6((maxY - minY) / 16), r6(maxZ / 16),
  ]
  return { ...placed, bounds }
}

// ---------------------------------------------------------------------------
// 贴图目录（1.21.5+ 分目录 <=> 旧版扁平路径）
// ---------------------------------------------------------------------------

const T = {
  // 人形
  villager: ['entity/villager/villager'],
  villagerBaby: ['entity/villager/villager_baby', 'entity/villager/villager'],
  villagerType: id => [`entity/villager/type/${id}`],
  villagerProf: id => [`entity/villager/profession/${id}`],
  villagerBabyType: id => [`entity/villager/baby/${id}`],
  wanderingTrader: ['entity/wandering_trader/wandering_trader'],
  zombie: ['entity/zombie/zombie'],
  zombieBaby: ['entity/zombie/zombie_baby', 'entity/zombie/zombie'],
  husk: ['entity/zombie/husk'],
  huskBaby: ['entity/zombie/husk_baby', 'entity/zombie/husk'],
  drowned: ['entity/zombie/drowned'],
  drownedOuter: ['entity/zombie/drowned_outer_layer'],
  drownedBaby: ['entity/zombie/drowned_baby', 'entity/zombie/drowned'],
  drownedBabyOuter: ['entity/zombie/drowned_outer_layer_baby', 'entity/zombie/drowned_outer_layer'],
  zombieVillager: ['entity/zombie_villager/zombie_villager'],
  zombieVillagerBaby: ['entity/zombie_villager/zombie_villager_baby', 'entity/zombie_villager/zombie_villager'],
  zombieVillagerType: id => [`entity/zombie_villager/type/${id}`],
  zombieVillagerBabyType: id => [`entity/zombie_villager/baby/${id}`, `entity/zombie_villager/type/${id}`],
  zombieVillagerProf: id => [`entity/zombie_villager/profession/${id}`],
  skeleton: ['entity/skeleton/skeleton'],
  witherSkeleton: ['entity/skeleton/wither_skeleton'],
  stray: ['entity/skeleton/stray'],
  strayOverlay: ['entity/skeleton/stray_overlay'],
  bogged: ['entity/skeleton/bogged'],
  boggedOverlay: ['entity/skeleton/bogged_overlay'],
  parched: ['entity/skeleton/parched'],
  piglin: ['entity/piglin/piglin'],
  piglinBaby: ['entity/piglin/piglin_baby', 'entity/piglin/piglin'],
  piglinBrute: ['entity/piglin/piglin_brute'],
  zombifiedPiglin: ['entity/piglin/zombified_piglin'],
  zombifiedPiglinBaby: ['entity/piglin/zombified_piglin_baby', 'entity/piglin/zombified_piglin'],
  witch: ['entity/witch/witch', 'entity/witch'],
  pillager: ['entity/illager/pillager'],
  vindicator: ['entity/illager/vindicator'],
  evoker: ['entity/illager/evoker'],
  illusioner: ['entity/illager/illusioner'],
  vex: ['entity/illager/vex'],
  ravager: ['entity/illager/ravager'],
  enderman: ['entity/enderman/enderman'],
  endermanEyes: ['entity/enderman/enderman_eyes'],
  // 经典敌对
  creeper: ['entity/creeper/creeper'],
  creeperCharged: ['entity/creeper/creeper_armor'],
  spider: ['entity/spider/spider'],
  spiderEyes: ['entity/spider/spider_eyes'],
  caveSpider: ['entity/spider/cave_spider'],
  caveSpiderEyes: ['entity/spider/spider_eyes'],
  ironGolem: ['entity/iron_golem/iron_golem'],
  snowGolem: ['entity/snow_golem/snow_golem', 'entity/snow_golem'],
  copperGolem: ['entity/copper_golem/copper_golem'],
  copperGolemEyes: ['entity/copper_golem/copper_golem_eyes'],
  shulker: color => [color ? `entity/shulker/shulker_${color}` : 'entity/shulker/shulker'],
  blaze: ['entity/blaze/blaze', 'entity/blaze'],
  ghast: ['entity/ghast/ghast', 'entity/ghast/ghast_shooting'],
  happyGhast: ['entity/ghast/happy_ghast', 'entity/happy_ghast/happy_ghast'],
  happyGhastBaby: ['entity/ghast/happy_ghast_baby', 'entity/ghast/happy_ghast', 'entity/happy_ghast/happy_ghast'],
  slime: ['entity/slime/slime'],
  slimeOuter: ['entity/slime/slime'],
  magmaCube: ['entity/slime/magmacube', 'entity/slime/magma_cube'],
  guardian: ['entity/guardian/guardian', 'entity/guardian'],
  guardianBeam: ['entity/guardian/guardian_beam', 'entity/guardian_beam'],
  elderGuardian: ['entity/guardian/guardian_elder', 'entity/elder_guardian/elder_guardian', 'entity/elder_guardian'],
  phantom: ['entity/phantom/phantom', 'entity/phantom'],
  phantomEyes: ['entity/phantom/phantom_eyes', 'entity/phantom_eyes'],
  hoglin: ['entity/hoglin/hoglin'],
  zoglin: ['entity/hoglin/zoglin'],
  silverfish: ['entity/silverfish/silverfish', 'entity/silverfish'],
  endermite: ['entity/endermite/endermite', 'entity/endermite'],
  warden: ['entity/warden/warden'],
  wardenEyes: ['entity/warden/warden_bioluminescent_layer', 'entity/warden/warden_pulsating_spots_1', 'entity/warden/warden_eyes'],
  wardenHeart: ['entity/warden/warden_heart'],
  breeze: ['entity/breeze/breeze'],
  breezeEyes: ['entity/breeze/breeze_eyes'],
  breezeWind: ['entity/breeze/breeze_wind', 'entity/breeze/wind'],
  creaking: ['entity/creaking/creaking'],
  creakingEyes: ['entity/creaking/creaking_eyes'],
  wither: ['entity/wither/wither'],
  enderDragon: ['entity/enderdragon/dragon'],
  enderDragonEyes: ['entity/enderdragon/dragon_eyes'],
  endCrystal: ['entity/end_crystal/end_crystal', 'entity/end_portal/end_crystal'],
  // 友好 / 中立
  cow: ['entity/cow/cow_temperate', 'entity/cow/temperate_cow', 'entity/cow/cow'],
  cowBaby: ['entity/cow/cow_temperate_baby', 'entity/cow/cow_baby', 'entity/cow/cow_temperate', 'entity/cow/temperate_cow_baby', 'entity/cow/temperate_cow', 'entity/cow/cow'],
  cowCold: ['entity/cow/cow_cold', 'entity/cow/cold_cow', 'entity/cow/cow'],
  cowColdBaby: ['entity/cow/cow_cold_baby', 'entity/cow/cow_cold', 'entity/cow/cow_temperate_baby', 'entity/cow/cow'],
  cowWarm: ['entity/cow/cow_warm', 'entity/cow/warm_cow', 'entity/cow/cow'],
  cowWarmBaby: ['entity/cow/cow_warm_baby', 'entity/cow/cow_warm', 'entity/cow/cow_temperate_baby', 'entity/cow/cow'],
  mooshroom: ['entity/cow/mooshroom_red', 'entity/cow/red_mooshroom', 'entity/cow/mooshroom'],
  mooshroomBrown: ['entity/cow/mooshroom_brown', 'entity/cow/brown_mooshroom', 'entity/cow/mooshroom'],
  mooshroomBaby: ['entity/cow/mooshroom_red_baby', 'entity/cow/mooshroom_red', 'entity/cow/cow_temperate_baby'],
  mooshroomBrownBaby: ['entity/cow/mooshroom_brown_baby', 'entity/cow/mooshroom_brown', 'entity/cow/cow_temperate_baby'],
  pig: ['entity/pig/pig_temperate', 'entity/pig/temperate_pig', 'entity/pig/pig'],
  pigBaby: ['entity/pig/pig_temperate_baby', 'entity/pig/pig_baby', 'entity/pig/pig_temperate', 'entity/pig/temperate_pig_baby', 'entity/pig/temperate_pig', 'entity/pig/pig'],
  pigCold: ['entity/pig/pig_cold', 'entity/pig/cold_pig', 'entity/pig/pig'],
  pigColdBaby: ['entity/pig/pig_cold_baby', 'entity/pig/pig_cold', 'entity/pig/pig_temperate_baby', 'entity/pig/pig'],
  pigWarm: ['entity/pig/pig_warm', 'entity/pig/warm_pig', 'entity/pig/pig'],
  pigWarmBaby: ['entity/pig/pig_warm_baby', 'entity/pig/pig_warm', 'entity/pig/pig_temperate_baby', 'entity/pig/pig'],
  sheep: ['entity/sheep/sheep'],
  sheepWool: ['entity/sheep/sheep_wool'],
  sheepBaby: ['entity/sheep/sheep_baby', 'entity/sheep/sheep'],
  sheepWoolBaby: ['entity/sheep/sheep_wool_baby', 'entity/sheep/sheep_wool'],
  chicken: ['entity/chicken/chicken_temperate', 'entity/chicken/chicken'],
  chickenBaby: ['entity/chicken/chicken_temperate_baby', 'entity/chicken/chicken_baby', 'entity/chicken/chicken_temperate', 'entity/chicken/temperate_chicken_baby', 'entity/chicken/temperate_chicken', 'entity/chicken/chicken'],
  chickenCold: ['entity/chicken/chicken_cold', 'entity/chicken/chicken'],
  chickenColdBaby: ['entity/chicken/chicken_cold_baby', 'entity/chicken/chicken_cold', 'entity/chicken/chicken_temperate_baby', 'entity/chicken/chicken'],
  chickenWarm: ['entity/chicken/chicken_warm', 'entity/chicken/chicken'],
  chickenWarmBaby: ['entity/chicken/chicken_warm_baby', 'entity/chicken/chicken_warm', 'entity/chicken/chicken_temperate_baby', 'entity/chicken/chicken'],
  wolf: ['entity/wolf/wolf', 'entity/wolf/wolf_tame'],
  wolfAngry: ['entity/wolf/wolf_angry', 'entity/wolf/wolf'],
  wolfCollar: ['entity/wolf/wolf_collar'],
  wolfCollarBaby: ['entity/wolf/wolf_collar_baby', 'entity/wolf/wolf_collar'],
  wolfBaby: ['entity/wolf/wolf_baby', 'entity/wolf/wolf'],
  cat: ['entity/cat/cat_tabby', 'entity/cat/cat'],
  catBaby: ['entity/cat/cat_tabby_baby', 'entity/cat/cat_baby', 'entity/cat/cat_tabby', 'entity/cat/cat'],
  catCollar: ['entity/cat/cat_collar'],
  ocelot: ['entity/cat/ocelot'],
  ocelotBaby: ['entity/cat/ocelot_baby', 'entity/cat/ocelot'],
  fox: ['entity/fox/fox'],
  foxBaby: ['entity/fox/fox_baby', 'entity/fox/fox'],
  foxSleep: ['entity/fox/fox_sleep', 'entity/fox/fox'],
  foxSnow: ['entity/fox/fox_snow'],
  rabbit: ['entity/rabbit/rabbit_brown', 'entity/rabbit/rabbit'],
  rabbitBaby: ['entity/rabbit/rabbit_brown_baby', 'entity/rabbit/rabbit_baby', 'entity/rabbit/rabbit_brown', 'entity/rabbit/rabbit'],
  horse: ['entity/horse/horse_brown', 'entity/horse/horse'],
  horseBaby: ['entity/horse/horse_brown_baby', 'entity/horse/horse_baby', 'entity/horse/horse_brown', 'entity/horse/horse'],
  donkey: ['entity/horse/donkey'],
  donkeyBaby: ['entity/horse/donkey_baby', 'entity/horse/donkey'],
  mule: ['entity/horse/mule'],
  muleBaby: ['entity/horse/mule_baby', 'entity/horse/mule'],
  skeletonHorse: ['entity/horse/horse_skeleton', 'entity/horse/horse'],
  zombieHorse: ['entity/horse/horse_zombie', 'entity/horse/horse'],
  llama: ['entity/llama/llama_brown'],
  llamaBaby: ['entity/llama/llama_brown_baby', 'entity/llama/llama_brown'],
  llamaGray: ['entity/llama/llama_gray'],
  llamaCreamy: ['entity/llama/llama_creamy'],
  llamaWhite: ['entity/llama/llama_white'],
  traderLlamaDecor: ['entity/equipment/llama_body/trader_llama', 'entity/llama/decor/trader_llama_decor', 'entity/llama/trader_llama_decor'],
  camel: ['entity/camel/camel'],
  camelBaby: ['entity/camel/camel_baby', 'entity/camel/camel'],
  goat: ['entity/goat/goat'],
  goatBaby: ['entity/goat/goat_baby', 'entity/goat/goat'],
  panda: ['entity/panda/panda'],
  pandaBaby: ['entity/panda/panda_baby', 'entity/panda/panda'],
  polarBear: ['entity/bear/polarbear', 'entity/polar_bear/polar_bear', 'entity/polar_bear'],
  polarBearBaby: ['entity/bear/polarbear_baby', 'entity/polar_bear/polar_bear_baby', 'entity/polar_bear_baby', 'entity/bear/polarbear', 'entity/polar_bear/polar_bear'],
  bee: ['entity/bee/bee'],
  beeBaby: ['entity/bee/bee_baby', 'entity/bee/bee'],
  bat: ['entity/bat/bat', 'entity/bat'],
  parrot: ['entity/parrot/parrot_red_blue', 'entity/parrot/parrot'],
  turtle: ['entity/turtle/turtle'],
  turtleBaby: ['entity/turtle/turtle_baby', 'entity/turtle/turtle'],
  dolphin: ['entity/dolphin/dolphin', 'entity/dolphin'],
  dolphinBaby: ['entity/dolphin/dolphin_baby', 'entity/dolphin_baby', 'entity/dolphin/dolphin', 'entity/dolphin'],
  squid: ['entity/squid/squid'],
  glowSquid: ['entity/squid/glow_squid'],
  cod: ['entity/fish/cod'],
  salmon: ['entity/fish/salmon'],
  pufferfish: ['entity/fish/pufferfish'],
  tropicalFish: ['entity/fish/tropical_a', 'entity/fish/tropical_b'],
  tadpole: ['entity/tadpole/tadpole'],
  nautilus: ['entity/nautilus/nautilus'],
  axolotl: ['entity/axolotl/axolotl_lucy', 'entity/axolotl/axolotl'],
  axolotlBaby: ['entity/axolotl/axolotl_lucy_baby', 'entity/axolotl/axolotl_baby', 'entity/axolotl/axolotl_lucy', 'entity/axolotl/axolotl'],
  frog: ['entity/frog/frog_temperate', 'entity/frog/temperate_frog', 'entity/frog/frog'],
  frogBaby: ['entity/frog/frog_temperate', 'entity/frog/frog_baby', 'entity/frog/temperate_frog', 'entity/frog/frog'],
  frogCold: ['entity/frog/frog_cold', 'entity/frog/frog_temperate', 'entity/frog/frog'],
  frogWarm: ['entity/frog/frog_warm', 'entity/frog/frog_temperate', 'entity/frog/frog'],
  allay: ['entity/allay/allay'],
  sniffer: ['entity/sniffer/sniffer'],
  snifferBaby: ['entity/sniffer/snifflet', 'entity/sniffer/sniffer_baby', 'entity/sniffer/sniffer'],
  armadillo: ['entity/armadillo/armadillo', 'entity/armadillo'],
  armadilloBaby: ['entity/armadillo/armadillo_baby', 'entity/armadillo_baby', 'entity/armadillo/armadillo', 'entity/armadillo'],
  strider: ['entity/strider/strider'],
  striderCold: ['entity/strider/strider_cold', 'entity/strider/strider'],
  striderBaby: ['entity/strider/strider_baby', 'entity/strider/strider'],
}

/** 全部受支持的原版生物 ID（冻结） */
export const SUPPORTED_MOB_IDS = Object.freeze([
  // 人形 / 村民 / 灾厄 / 猪灵
  'villager', 'wandering_trader',
  'zombie', 'husk', 'drowned', 'zombie_villager',
  'skeleton', 'wither_skeleton', 'stray', 'bogged', 'parched',
  'piglin', 'piglin_brute', 'zombified_piglin',
  'witch', 'pillager', 'vindicator', 'evoker', 'illusioner', 'vex', 'ravager', 'enderman',
  // 经典敌对 / 下界 / 末地 / 深暗 / 试炼
  'creeper', 'spider', 'cave_spider', 'iron_golem', 'snow_golem', 'copper_golem', 'shulker',
  'blaze', 'ghast', 'happy_ghast', 'slime', 'magma_cube', 'sulfur_cube',
  'guardian', 'elder_guardian', 'phantom', 'hoglin', 'zoglin',
  'silverfish', 'endermite', 'warden', 'breeze', 'creaking', 'wither', 'ender_dragon',
  // 友好 / 中立 / 宠物 / 坐骑 / 水生 / 新版
  'cow', 'mooshroom', 'pig', 'sheep', 'chicken',
  'wolf', 'cat', 'ocelot', 'fox', 'rabbit',
  'horse', 'donkey', 'mule', 'skeleton_horse', 'zombie_horse',
  'llama', 'trader_llama', 'camel', 'camel_husk', 'goat',
  'panda', 'polar_bear',
  'bee', 'bat', 'parrot',
  'turtle', 'dolphin', 'squid', 'glow_squid',
  'cod', 'salmon', 'pufferfish', 'tropical_fish', 'tadpole', 'nautilus', 'zombie_nautilus',
  'axolotl', 'frog', 'allay', 'sniffer', 'armadillo', 'strider',
])

const MOB_ID_SET = new Set(SUPPORTED_MOB_IDS)

// ---------------------------------------------------------------------------
// 生物模型构建器
// ---------------------------------------------------------------------------

/**
 * 原版僵尸/骷髅通用（含前举双臂）。
 */
function buildZombieLike(id, ctx, opts = {}) {
  const {
    tex, atlas = [64, 64], armPitch = -90, armZ = -2,
    headSize = 8, bodyH = 12, bodyW = 8, bodyD = 4,
    armWidth = 4, armDepth = 4, armHeight = 12,
    armU = 40, armV = 16, legU = 0, legV = 16,
    armULeft = armU, armVLeft = armV, armMirrorLeft = true,
    legWidth = bodyW / 2, legDepth = bodyD, legX = bodyW / 4,
    legULeft = legU, legVLeft = legV, legMirrorLeft = true,
    overlay = null, overlayAtlas = [64, 64], overlayTint = null,
    overlayHeadGrow = 0.25, overlayBodyGrow = 0.25,
    armTex = null, armAtlas = null,
    holdRight = true, legs = true, arms = true,
    headU = 0, headV = 0, bodyU = 16, bodyV = 16,
  } = opts

  const m = makeModel(id)
  const skin = ctx.tex(tex, atlas)
  const A = skin.size
  const armSkin = armTex ? ctx.tex(armTex, armAtlas || skin.size) : skin

  // 头（脚底 y=0，头顶 = bodyH*2 + headSize）
  const hs = headSize
  const hy0 = bodyH * 2
  const hy1 = hy0 + hs
  m.addPart('head', [box(skin.path, A, -hs / 2, hy0, -hs / 2, hs / 2, hy1, hs / 2, headU, headV)],
    { pivot: [0, hy0, 0] })

  // 身体
  const by0 = bodyH
  const by1 = by0 + bodyH
  m.addPart('body', [box(skin.path, A, -bodyW / 2, by0, -bodyD / 2, bodyW / 2, by1, bodyD / 2, bodyU, bodyV)],
    { pivot: [0, by1, 0] })

  // 前举双臂（原版僵尸姿势：绕 X 轴 -90°）
  if (arms) {
    const xOut = bodyW / 2 + armWidth
    const armY1 = bodyH * 2
    const armY0 = armY1 - armHeight
    m.addPart('rightArm', [box(armSkin.path, armSkin.size, -xOut, armY0, -armDepth / 2 + armZ,
      -bodyW / 2, armY1, armDepth / 2 + armZ, armU, armV)],
    { pivot: [-bodyW / 2 - 1, armY1 - 2, armZ], rotation: holdRight ? [armPitch, 0, 0] : [0, 0, 0] })
    m.addPart('leftArm', [box(armSkin.path, armSkin.size, bodyW / 2, armY0, -armDepth / 2 + armZ,
      xOut, armY1, armDepth / 2 + armZ, armULeft, armVLeft,
      { mirror: armMirrorLeft })],
    { pivot: [bodyW / 2 + 1, armY1 - 2, armZ], rotation: holdRight ? [armPitch, 0, 0] : [0, 0, 0] })
  }

  // 双腿
  if (legs) {
    const ly0 = 0
    const ly1 = bodyH
    const lxR0 = -legX - legWidth / 2, lxR1 = -legX + legWidth / 2
    const lxL0 = legX - legWidth / 2, lxL1 = legX + legWidth / 2
    m.addPart('rightLeg', [box(skin.path, A, lxR0, ly0, -legDepth / 2, lxR1, ly1, legDepth / 2, legU, legV)],
      { pivot: [-legX, ly1, 0] })
    m.addPart('leftLeg', [box(skin.path, A, lxL0, ly0, -legDepth / 2, lxL1, ly1, legDepth / 2, legULeft, legVLeft,
      { mirror: legMirrorLeft })],
      { pivot: [legX, ly1, 0] })
  }

  // 外层（溺水者/流浪者/沼骸）
  if (overlay) {
    const ov = ctx.tex(overlay, overlayAtlas)
    const OA = ov.size
    m.addPart('overlay', [
      box(ov.path, OA, -hs / 2, hy0, -hs / 2, hs / 2, hy1, hs / 2,
        headU, headV, { inflate: overlayHeadGrow, tint: overlayTint }),
      box(ov.path, OA, -bodyW / 2, by0, -bodyD / 2, bodyW / 2, by1, bodyD / 2,
        bodyU, bodyV, { inflate: overlayBodyGrow, tint: overlayTint }),
    ], { transparent: true })
  }

  return m.finish()
}

/**
 * 26.3 BabyZombieModel / BabyHuskModel / BabyDrownedModel 独立幼体几何
 * （不是成人骨骼的等比 0.5：头 6³@(3,3)、臂 2×5×2@(36,16)/(28,16)、腿 2×4×2@(8,16)/(0,16)、身 4×5×2@(16,16)）。
 */
function buildBabyZombieLike(id, ctx, opts = {}) {
  const { tex, armPitch = -90, overlay = null, overlayAtlas = [64, 64] } = opts
  const m = makeModel(id)
  const skin = ctx.tex(tex, [64, 64])
  if (!skin.path.endsWith('_baby')) {
    return scaleModel(BUILDERS[id](ctx, { isBaby: false }), 0.5)
  }
  // Both meshes include the recessed second head cube. The outer mesh expands
  // the body and limbs but keeps the same head coordinates and shoulder pose.
  function addMesh(texture, outer) {
    const { path, size } = texture
    const inflate = outer ? 0.25 : 0
    const prefix = outer ? 'overlay_' : ''
    const meta = { transparent: outer }
    m.addPart(outer ? 'overlay' : 'head', [
      box(path, size, -3, 9, -3, 3, 15, 3, 3, 3),
      box(path, size, -3, 8.9, -3, 3, 14.9, 3, 35, 3, { inflate: 0.25 }),
    ], { ...meta, pivot: [0, 8.75, 0] })
    m.addPart(prefix + 'body', [box(path, size, -2, 4, -1, 2, 9, 1, 16, 16, { inflate })],
      { ...meta, pivot: [0, 6.5, 0] })
    for (const [side, x, armU, legU] of [['right', -1, 36, 8], ['left', 1, 28, 0]]) {
      m.addPart(prefix + side + 'Arm', [box(path, size, 3 * x - 1, 4, -1, 3 * x + 1, 9, 1, armU, 16, { inflate })],
        { ...meta, pivot: [3 * x, 8.5, 0], rotation: [armPitch, 0, 0] })
      m.addPart(prefix + side + 'Leg', [box(path, size, x - 1, 0, -1, x + 1, 4, 1, legU, 16, { inflate })],
        { ...meta, pivot: [x, 4, 0] })
    }
  }
  addMesh(skin, false)
  if (overlay) addMesh(ctx.tex(overlay, overlayAtlas), true)
  return m.finish()
}

// ---- 1. 人形 / 村民 / 灾厄 / 猪灵家族 ----

/** 26.3 VillagerModel / BabyVillagerModel 的扁平移植；biome/profession 用独立 transparent 覆盖层。 */
function buildVillager(id, ctx, o) {
  const m = makeModel(id)
  const isBaby = Boolean(o.isBaby)
  const typeId = normId(o.villagerType) || 'plains'
  const profId = normId(o.villagerProfession) || ''
  const addDefs = (skin, defs, opts = {}) => {
    const prefix = opts.prefix || ''
    const transparent = Boolean(opts.transparent)
    defs.forEach((def, idx) => {
      const partName = !prefix ? def.name : (idx === 0 ? prefix : prefix + '_' + def.name)
      const els = def.boxes.map(b => box(skin.path, skin.size, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8] || {})).filter(Boolean)
      if (els.length) m.addPart(partName, els, { pivot: def.pivot, rotation: def.rotation || [0, 0, 0], transparent })
    })
  }
  if (isBaby) {
    // 26.3 BabyVillagerModel.createBodyModel（64x64 图集）
    const base = ctx.tex(T.villagerBaby, [64, 64])
    const babyAll = [
      { name: 'head', pivot: [0, 8, 0], boxes: [[-4, 8, -3.5, 4, 16, 3.5, 0, 0]] },
      { name: 'hat', pivot: [0, 12, 0], boxes: [[-4, 8, -3.5, 4, 16, 3.5, 0, 30, { inflate: 0.3 }]] },
      { name: 'hat_rim', pivot: [0, 12.5, 0], boxes: [[-7, 12, -6, 7, 13, 6, 0, 45]] },
      { name: 'nose', pivot: [0, 10, -4], boxes: [[-1, 8, -4.5, 1, 10, -3.5, 23, 0]] },
      { name: 'body', pivot: [0, 5.25, 0], boxes: [[-2, 3, -1.5, 2, 8, 1.5, 0, 15]] },
      { name: 'bb_main', pivot: [0.5, 0, 0], boxes: [[-2, 2, -1.5, 2, 8, 1.5, 16, 21, { inflate: 0.2 }]] },
      { name: 'right_hand', pivot: [-3, 5.0975, -0.9599], rotation: [-60, 0, 0], boxes: [[-4, 3.59, -2.8, -2, 7.59, -0.8, 36, 15], [2, 3.59, -2.8, 4, 7.59, -0.8, 16, 15]] },
      { name: 'middlearm_r1', pivot: [0, 5.5976, -1.8175], rotation: [-60, 0, 0], boxes: [[-2, 4.59, -2.8, 2, 6.59, -0.8, 24, 17]] },
      { name: 'right_leg', pivot: [-1, 2.5, 0], boxes: [[-2, 0, -1, 0, 3, 1, 8, 23]] },
      { name: 'left_leg', pivot: [1, 2.5, 0], boxes: [[0, 0, -1, 2, 3, 1, 0, 23]] },
    ]
    // 原版 villager_baby 底图不含帽子像素（帽/帽檐仅由覆盖层贴图提供），底图层不含稀疏透明帽件
    const babyBase = babyAll.filter(d => d.name !== 'hat' && d.name !== 'hat_rim' && d.name !== 'bb_main')
    addDefs(base, babyBase)
    // 幼年村民覆盖层 = entity/villager/baby/<type>（稀疏服装），底图仍为 villager_baby；原版幼年不渲染职业层
    const babyOverlay = ctx.tex(T.villagerBabyType(typeId), [64, 64])
    addDefs(babyOverlay, babyAll, { prefix: 'biome', transparent: true })
    return m.finish()
  }
  // 26.3 VillagerModel.createBodyModel（64x64 图集）
  const base = ctx.tex(T.villager, [64, 64])
  const adultAll = [
    { name: 'head', pivot: [0, 24, 0], boxes: [[-4, 24, -4, 4, 34, 4, 0, 0]] },
    { name: 'hat', pivot: [0, 24, 0], boxes: [[-4, 24, -4, 4, 34, 4, 32, 0, { inflate: 0.51 }]] },
    { name: 'hat_rim', pivot: [0, 24, 0], rotation: [-90, 0, 0], boxes: [[-8, 16, -6, 8, 32, -5, 30, 47]] },
    { name: 'nose', pivot: [0, 26, 0], boxes: [[-1, 23, -6, 1, 27, -4, 24, 0]] },
    { name: 'body', pivot: [0, 24, 0], boxes: [[-4, 12, -3, 4, 24, 3, 16, 20]] },
    { name: 'jacket', pivot: [0, 24, 0], boxes: [[-4, 4, -3, 4, 24, 3, 0, 38, { inflate: 0.5 }]] },
    {
      name: 'arms', pivot: [0, 21, -1], rotation: [-42.972, 0, 0],
      boxes: [
        [-8, 15, -3, -4, 23, 1, 44, 22],
        [4, 15, -3, 8, 23, 1, 44, 22, { mirror: true }],
        [-4, 15, -3, 4, 19, 1, 40, 38],
      ],
    },
    {
      name: 'legs', pivot: [0, 12, 0],
      boxes: [
        [-4, 0, -2, 0, 12, 2, 0, 22],
        [0, 0, -2, 4, 12, 2, 0, 22, { mirror: true }],
      ],
    },
  ]
  // 原版 villager.png 的 hat/hat_rim/jacket UV 区域无像素（由群系/职业层着色），底图层不重复绘制全透明衣帽
  const adultBase = adultAll.filter(d => d.name !== 'hat' && d.name !== 'hat_rim' && d.name !== 'jacket')
  addDefs(base, adultBase)
  const typeTex = ctx.tex(T.villagerType(typeId), [64, 64])
  addDefs(typeTex, adultAll, { prefix: 'biome', transparent: true })
  if (profId) {
    const profTex = ctx.tex(T.villagerProf(profId), [64, 64])
    addDefs(profTex, adultAll, { prefix: 'profession', transparent: true })
  }
  return m.finish()
}

function buildWanderingTrader(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.wanderingTrader, [64, 64])
  const A = skin.size
  // 26.3 WanderingTraderModel：根缩放 0.9375（坐标已缩放；UV 仍按原始尺寸布局）
  const U = (w, h, d) => ({ uv: { w, h, d } })
  m.addPart('head', [box(skin.path, A, -3.75, 22.499, -3.75, 3.75, 31.874, 3.75, 0, 0, U(8, 10, 8))],
    { pivot: [0, 22.499, 0] })
  m.addPart('nose', [box(skin.path, A, -0.9375, 21.5615, -5.625, 0.9375, 25.3115, -3.75, 24, 0, U(2, 4, 2))],
    { pivot: [0, 24.374, 0] })
  // 兜帽（8×10×8 外扩 0.45）：仅四侧有像素
  m.addPart('hat', [box(skin.path, A, -4.2281, 22.0209, -4.2281, 4.2281, 32.3521, 4.2281, 32, 0,
    { uv: { w: 8, h: 10, d: 8 }, faces: ['west', 'south', 'east', 'north'] })], { pivot: [0, 22.499, 0] })
  m.addPart('body', [box(skin.path, A, -3.75, 11.249, -2.8125, 3.75, 22.499, 2.8125, 16, 20, U(8, 12, 6))],
    { pivot: [0, 22.499, 0] })
  m.addPart('jacket', [box(skin.path, A, -4.2187, 3.2802, -3.2812, 4.2188, 22.9678, 3.2813, 0, 38,
    U(8, 20, 6))], { pivot: [0, 22.499, 0] })
  m.addPart('arms', [
    box(skin.path, A, -7.5, 14.0615, -2.8125, -3.75, 21.5615, 0.9375, 44, 22, U(4, 8, 4)),
    box(skin.path, A, 3.75, 14.0615, -2.8125, 7.5, 21.5615, 0.9375, 44, 22, { uv: { w: 4, h: 8, d: 4 }, mirror: true }),
    box(skin.path, A, -3.75, 14.0615, -2.8125, 3.75, 17.8115, 0.9375, 40, 38, U(8, 4, 4)),
  ], { pivot: [0, 19.6865, -0.9375], rotation: [-42.9718, 0, 0] })
  m.addPart('legs', [
    box(skin.path, A, -3.75, -0.001, -1.875, 0, 11.249, 1.875, 0, 22, U(4, 12, 4)),
    box(skin.path, A, 0, -0.001, -1.875, 3.75, 11.249, 1.875, 0, 22, { uv: { w: 4, h: 12, d: 4 }, mirror: true }),
  ], { pivot: [0, 11.249, 0] })
  return m.finish()
}

function buildZombie(id, ctx, o) {
  if (o.isBaby) return buildBabyZombieLike(id, ctx, { tex: T.zombieBaby, armPitch: -90 })
  return buildZombieLike(id, ctx, { tex: T.zombie, atlas: [64, 64], armPitch: -90, armZ: 0, legX: 1.9 })
}

function buildHusk(id, ctx, o) {
  if (o.isBaby) return buildBabyZombieLike(id, ctx, { tex: T.huskBaby, armPitch: -90 })
  // 26.3 HuskModel 层 = 僵尸几何 ×1.0625 根缩放（UV 仍按原始尺寸布局）
  return scaleModel(buildZombieLike(id, ctx, {
    tex: T.husk, atlas: [64, 64], armPitch: -90, armZ: 0, legX: 1.9,
  }), 1.0625)
}

function buildDrowned(id, ctx, o) {
  if (o.isBaby) {
    return buildBabyZombieLike(id, ctx, {
      tex: T.drownedBaby, armPitch: -90,
      overlay: T.drownedBabyOuter, overlayAtlas: [64, 64],
    })
  }
  // 26.3 DrownedModel：左臂 @(32,48)、左腿 @(16,48) 有独立贴图区域（非镜像复用）
  return buildZombieLike(id, ctx, {
    tex: T.drowned, atlas: [64, 64], armPitch: -90, armZ: 0, legX: 1.9,
    armULeft: 32, armVLeft: 48, armMirrorLeft: false,
    legULeft: 16, legVLeft: 48, legMirrorLeft: false,
    overlay: T.drownedOuter, overlayAtlas: [64, 64],
  })
}

function buildZombieVillager(id, ctx, o) {
  const m = makeModel(id)
  const isBaby = Boolean(o.isBaby)
  const base = ctx.tex(isBaby ? T.zombieVillagerBaby : T.zombieVillager, [64, 64])
  const A = base.size
  const typeId = normId(o.villagerType) || 'plains'
  const profId = normId(o.villagerProfession) || ''
  const typeTex = ctx.tex(isBaby ? T.zombieVillagerBabyType(typeId) : T.zombieVillagerType(typeId), [64, 64])
  const profTex = profId ? ctx.tex(T.zombieVillagerProf(profId), [64, 64]) : null

  if (isBaby) {
    // 26.3 ZombieVillagerModel（BabyVillager 独立几何）：头 8×8×7@(0,0)、鼻 2×2×1@(23,0)、
    // 身 4×5×3@(0,15) + 外层 4×6×3@(16,22)、臂 2×5×2@(24,15)/(16,15)、腿 2×3×2@(8,23)/(0,23)
    m.addPart('head', [
      box(base.path, A, -4, 8, -3.5, 4, 16, 3.5, 0, 0),
      box(base.path, A, -1, 8, -4.5, 1, 10, -3.5, 23, 0),
    ], { pivot: [0, 8, 0] })
    m.addPart('body', [
      box(base.path, A, -2, 3, -1.5, 2, 8, 1.5, 0, 15),
      box(base.path, A, -2, 2, -1.5, 2, 8, 1.5, 16, 22, { inflate: 0.1, faces: ['west', 'south', 'east', 'north'] }),
    ], { pivot: [0, 5.25, 0] })
    m.addPart('rightArm', [box(base.path, A, -4, 4, -1, -2, 9, 1, 24, 15)],
      { pivot: [-3, 8.5, 0], rotation: [-90, 0, 0] })
    m.addPart('leftArm', [box(base.path, A, 2, 4, -1, 4, 9, 1, 16, 15)],
      { pivot: [3, 8.5, 0], rotation: [-90, 0, 0] })
    m.addPart('legs', [
      box(base.path, A, -2, 0, -1, 0, 3, 1, 8, 23),
      box(base.path, A, 0, 0, -1, 2, 3, 1, 0, 23),
    ], { pivot: [0, 2.5, 0] })
    // 群系覆盖（幼年无职业层）：同头部/躯干 UV 布局
    m.addPart('biome', [
      box(typeTex.path, typeTex.size, -4, 8, -3.5, 4, 16, 3.5, 0, 0, { inflate: 0.02 }),
      box(typeTex.path, typeTex.size, -1, 8, -4.5, 1, 10, -3.5, 23, 0, { inflate: 0.02 }),
      box(typeTex.path, typeTex.size, -2, 3, -1.5, 2, 8, 1.5, 0, 15, { inflate: 0.02 }),
    ], { pivot: [0, 5.25, 0], transparent: true })
    return m.finish()
  }

  // 26.3 ZombieVillagerModel（成人 1:1）：头 8×10×8@(0,0) + 鼻 2×4×2@(24,0)（y 23..27 偏低）、
  // 身 8×12×6@(16,20)、臂 4×12×4@(44,22)（左右同区、左镜像）、腿 4×12×4@(0,22)
  m.addPart('head', [
    box(base.path, A, -4, 24, -4, 4, 34, 4, 0, 0),
    box(base.path, A, -1, 23, -6, 1, 27, -4, 24, 0),
  ], { pivot: [0, 24, 0] })
  m.addPart('body', [box(base.path, A, -4, 12, -3, 4, 24, 3, 16, 20)], { pivot: [0, 24, 0] })
  m.addPart('rightArm', [box(base.path, A, -8, 12, -2, -4, 24, 2, 44, 22)], { pivot: [-5, 22, 0], rotation: [-90, 0, 0] })
  m.addPart('leftArm', [box(base.path, A, 4, 12, -2, 8, 24, 2, 44, 22, { mirror: true })], { pivot: [5, 22, 0], rotation: [-90, 0, 0] })
  m.addPart('legs', [
    box(base.path, A, -4, 0, -2, 0, 12, 2, 0, 22),
    box(base.path, A, 0, 0, -2, 4, 12, 2, 0, 22, { mirror: true }),
  ], { pivot: [0, 12, 0] })

  // 群系 + 职业覆盖（transparent 稀疏层）
  const biome = [
    box(typeTex.path, typeTex.size, -4, 24, -4, 4, 34, 4, 0, 0, { inflate: 0.02 }),
    box(typeTex.path, typeTex.size, -4, 12, -3, 4, 24, 3, 16, 20, { inflate: 0.02 }),
  ]
  m.addPart('biome', biome, { pivot: [0, 24, 0], transparent: true })
  if (profTex) {
    m.addPart('profession', [
      box(profTex.path, profTex.size, -4, 24, -4, 4, 34, 4, 0, 0, { inflate: 0.04 }),
      box(profTex.path, profTex.size, -4, 12, -3, 4, 24, 3, 16, 20, { inflate: 0.04 }),
    ], { pivot: [0, 24, 0], transparent: true })
  }
  return m.finish()
}

function buildSkeleton(id, ctx, o, opts = {}) {
  const { tex, armPitch = -90, overlay = null, overlayHeadGrow = 0.25, overlayBodyGrow = 0.25 } = opts
  return buildZombieLike(id, ctx, {
    tex, atlas: [64, 32], armPitch,
    armZ: 0, armWidth: 2, armHeight: 12, armDepth: 2,
    armU: 40, armV: 16, legU: 0, legV: 16,
    // 26.3 骷髅四肢 2×12×2（左肢镜像），躯干 8×12×4（顶面在贴图中天然透明）
    legWidth: 2, legDepth: 2, legX: 2,
    overlay, overlayAtlas: [64, 32],
    overlayHeadGrow, overlayBodyGrow,
  })
}

function buildWitherSkeleton(id, ctx, o) {
  const res = buildZombieLike(id, ctx, {
    tex: T.witherSkeleton, atlas: [64, 32],
    armPitch: 0, armZ: 0, armWidth: 2, armHeight: 12, armDepth: 2,
    armU: 40, armV: 16, holdRight: false,
    legU: 0, legV: 16, legWidth: 2, legDepth: 2, legX: 2,
  })
  // 26.3 wither_skeleton 层 1.2 倍根缩放
  return scaleModel(res, 1.2)
}

function buildParched(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.parched, [64, 64])
  const A = skin.size
  // 26.3 ParchedModel：骷髅基底 + 头罩(0.2)/躯干包裹(0.025)/臂套/腿套
  const wrap = { faces: ['west', 'south', 'east', 'north', 'up'] }
  addBoxParts(m, skin, [
    ['head', { pivot: [0, 24, 0] }, [
      [-4, 24, -4, 4, 32, 4, 0, 0],
      [-4, 24, -4, 4, 32, 4, 0, 32, { inflate: 0.2 }],
    ]],
    ['body', { pivot: [0, 24, 0] }, [
      [-4, 12, -2, 4, 24, 2, 16, 16, { faces: ['west', 'south', 'east', 'north', 'down'] }],
      [-4, 13, -2, 4, 14, 2, 28, 0, { faces: ['up', 'down'] }],
      [-4, 12, -2, 4, 24, 2, 16, 48, { inflate: 0.025, ...wrap }],
    ]],
    ['right_arm', { pivot: [-5.5, 22, 0] }, [
      [-6.5, 12.025, -1, -4.5, 24.025, 1, 40, 16, { faces: ['west', 'south', 'east', 'north', 'down'] }],
      [-7.05, 12.025, -1.5, -4.05, 24.025, 1.5, 42, 33, wrap],
    ]],
    ['left_arm', { pivot: [5.5, 22, 0] }, [
      [4.5, 12.025, -1, 6.5, 24.025, 1, 56, 16],
      [4.05, 12.025, -1.5, 7.05, 24.025, 1.5, 40, 48, wrap],
    ]],
    ['right_leg', { pivot: [-2, 12, 0] }, [
      [-3, 0, -1, -1, 12, 1, 0, 16],
      [-3.5, 0, -1.5, -0.5, 12, 1.5, 0, 49, wrap],
    ]],
    ['left_leg', { pivot: [2, 12, 0] }, [
      [1, 0, -1, 3, 12, 1, 0, 16],
      [0.5, 0, -1.5, 3.5, 12, 1.5, 4, 49, { faces: ['west', 'south', 'east', 'north'] }],
    ]],
  ])
  return m.finish()
}

/**
 * 26.3 猪灵系通用几何。
 * adult: PiglinModel（头 10×8×8@(0,0)+鼻 4×4×1@(31,1)+双獠牙、耳 1×5×4 旋转 ∓30°、
 *        臂 4×12×4@(40,16)/(32,48)、腿 4×12×4@(0,16)/(16,48)）。
 * baby:  BabyPiglinModel（头 9×6×7@(0,0)+鼻 3×3×1@(21,30)、耳 1×6×4∓35°、
 *        臂 2×5×3、腿 3×4×3、身 6×5×3@(0,13)）。
 */
function buildPiglinLike(id, ctx, opts) {
  const { tex, isBaby = false, armPitch = -22.9,
    pants = null, jacket = false } = opts
  const m = makeModel(id)
  const skin = ctx.tex(tex, [64, 64])
  const A = skin.size
  if (isBaby && !skin.path.endsWith('_baby')) {
    return scaleModel(BUILDERS[id](ctx, { isBaby: false }), 0.5)
  }
  if (isBaby) {
    m.addPart('head', [
      box(skin.path, A, -4.5, 9, -3.5, 4.5, 15, 3.5, 0, 0),
      box(skin.path, A, -1.5, 9, -4.5, 1.5, 12, -3.5, 21, 30),
    ], { pivot: [0, 9, 0] })
    m.addPart('right_ear', [box(skin.path, A, -5.7, 8.25, -2, -4.7, 14.25, 2, 18, 13)],
      { pivot: [-5.2, 11.25, 0], rotation: [0, 0, -35] })
    m.addPart('left_ear', [box(skin.path, A, 4.7, 8.25, -2, 5.7, 14.25, 2, 0, 21)],
      { pivot: [5.2, 11.25, 0], rotation: [0, 0, 35] })
    m.addPart('body', [box(skin.path, A, -3, 4, -1.5, 3, 9, 1.5, 0, 13)], { pivot: [0, 6, -0.5] })
    m.addPart('rightArm', [box(skin.path, A, -5, 4, -1.5, -3, 9, 1.5, 10, 30)],
      { pivot: [-4, 9, 0], rotation: [armPitch, 0, 0] })
    m.addPart('leftArm', [box(skin.path, A, 3, 4, -1.5, 5, 9, 1.5, 28, 13)],
      { pivot: [4, 9, 0], rotation: [armPitch, 0, 0] })
    m.addPart('rightLeg', [box(skin.path, A, -3, 0, -1.5, 0, 4, 1.5, 22, 23)], { pivot: [-1.5, 4, 0] })
    m.addPart('leftLeg', [box(skin.path, A, 0, 0, -1.5, 3, 4, 1.5, 10, 23)], { pivot: [1.5, 4, 0] })
    return m.finish()
  }
  // 26.3 AdultPiglinModel（含僵尸猪灵/蛮兵共用的成人骨架）
  m.addPart('head', [
    box(skin.path, A, -5, 24, -4, 5, 32, 4, 0, 0),
    box(skin.path, A, -2, 24, -5, 2, 28, -4, 31, 1),  // 猪鼻
    box(skin.path, A, 2, 24, -5, 3, 26, -4, 2, 4),    // 左獠牙
    box(skin.path, A, -3, 24, -5, -2, 26, -4, 2, 0),  // 右獠牙
  ], { pivot: [0, 24, 0] })
  m.addPart('right_ear', [box(skin.path, A, -5.5, 25, -2, -4.5, 30, 2, 39, 6)],
    { pivot: [-4.5, 30, 0], rotation: [0, 0, -30] })
  m.addPart('left_ear', [box(skin.path, A, 4.5, 25, -2, 5.5, 30, 2, 51, 6)],
    { pivot: [4.5, 30, 0], rotation: [0, 0, 30] })
  m.addPart('body', [box(skin.path, A, -4, 12, -2, 4, 24, 2, 16, 16)], { pivot: [0, 24, 0] })
  m.addPart('rightArm', [box(skin.path, A, -8, 12, -2, -4, 24, 2, 40, 16)],
    { pivot: [-5, 22, 0], rotation: [armPitch, 0, 0] })
  m.addPart('leftArm', [box(skin.path, A, 4, 12, -2, 8, 24, 2, 32, 48)],
    { pivot: [5, 22, 0], rotation: [armPitch, 0, 0] })
  m.addPart('rightLeg', [box(skin.path, A, -3.9, 0, -2, 0.1, 12, 2, 0, 16)], { pivot: [-1.9, 12, 0] })
  m.addPart('leftLeg', [box(skin.path, A, -0.1, 0, -2, 3.9, 12, 2, 16, 48)], { pivot: [1.9, 12, 0] })
  if (pants) {
    m.addPart('right_pants', [box(skin.path, A, -3.9, 0, -2, 0.1, 12, 2, 0, 32,
      { inflate: 0.25, faces: pants === 'brute' ? ['west', 'south', 'east', 'north', 'up'] : ['west', 'south', 'north'] })],
    { pivot: [-1.9, 12, 0] })
    m.addPart('left_pants', [box(skin.path, A, -0.1, 0, -2, 3.9, 12, 2, 0, 48,
      { inflate: 0.25, faces: pants === 'brute' ? ['west', 'south', 'east', 'north', 'up'] : ['south', 'east', 'north'] })],
    { pivot: [1.9, 12, 0] })
  }
  if (jacket) {
    m.addPart('jacket', [box(skin.path, A, -4, 12, -2, 4, 24, 2, 16, 32,
      { inflate: 0.25, faces: ['west', 'south', 'east', 'north'] })], { pivot: [0, 24, 0] })
  }
  return m.finish()
}

function buildPiglin(id, ctx, o, opts = {}) {
  const { tex = null } = opts
  return buildPiglinLike(id, ctx, {
    tex: tex || (o.isBaby ? T.piglinBaby : T.piglin), isBaby: Boolean(o.isBaby), armPitch: -22.9,
  })
}

function buildPiglinBrute(id, ctx, o) {
  // 26.3 piglin_brute：成人猪灵几何 + 外套/裤层（无独立幼体层，幼体按成人 ×0.5 呈现）
  const res = buildPiglinLike(id, ctx, {
    tex: T.piglinBrute, isBaby: false, armPitch: -22.9, pants: 'brute', jacket: true,
  })
  return o.isBaby ? scaleModel(res, 0.5) : res
}

function buildZombifiedPiglin(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  return buildPiglinLike(id, ctx, {
    tex: isBaby ? T.zombifiedPiglinBaby : T.zombifiedPiglin,
    isBaby, armPitch: -90,
    pants: isBaby ? null : 'zombified',
  })
}

function buildWitch(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.witch, [64, 128])
  const A = skin.size
  // 26.3 WitchModel（根缩放 0.9375；四段尖帽逐节倾斜）：头 8×10×8@(0,0)、鼻 2×4×2@(24,0)、
  // 痣 1×1×1@(0,0)、帽檐/帽身/帽尖/顶 10×2×10@(0,64)、7×4×7@(0,76)、4×4×4@(0,87)、1×2×1@(0,95)
  const U = (w, h, d) => ({ uv: { w, h, d } })
  m.addPart('head', [
    box(skin.path, A, -3.75, 22.499, -3.75, 3.75, 31.874, 3.75, 0, 0, U(8, 10, 8)),
    box(skin.path, A, -0.9375, 21.5615, -5.625, 0.9375, 25.3115, -3.75, 24, 0, U(2, 4, 2)),
    box(skin.path, A, 0.2344, 22.7334, -6.0937, 0.7031, 23.2021, -5.625, 0, 0, U(1, 1, 1)),
  ], { pivot: [0, 22.499, 0] })
  m.addPart('hat', [box(skin.path, A, -4.6875, 30.0283, -4.6875, 4.6875, 31.9033, 4.6875, 0, 64, U(10, 2, 10))],
    { pivot: [-4.6875, 31.9033, -4.6875] })
  // WitchModel replaces the villager hat, inheriting its hat_rim child.
  m.addPart('hat_rim', [box(skin.path, A, -12.1875, 24.4033, -10.3125, 2.8125, 39.4033, -9.375, 30, 47, U(16, 16, 1))],
    { pivot: [-4.6875, 31.9033, -4.6875], rotation: [-90, 0, 0] })
  m.addPart('hat2', [box(skin.path, A, -3.0469, 31.9033, -2.8125, 3.5156, 35.6533, 3.75, 0, 76, U(7, 4, 7))],
    { pivot: [-3.0469, 35.6533, -2.8125], rotation: [-3, 0, -1.5] })
  m.addPart('hat3', [box(skin.path, A, -1.3114, 35.5058, -0.7438, 2.4386, 39.2558, 3.0062, 0, 87, U(4, 4, 4))],
    { pivot: [-1.3114, 39.2558, -0.7438], rotation: [-8.9959, 0.1569, -4.4959] })
  m.addPart('hat4', [box(skin.path, A, 0.2179, 38.5713, 1.1624, 1.6241, 40.9151, 2.5687, 0, 95, U(1, 2, 1))],
    { pivot: [0.4523, 40.6807, 1.3968], rotation: [-20.9313, 1.0926, -10.4229] })
  m.addPart('body', [box(skin.path, A, -3.75, 11.249, -2.8125, 3.75, 22.499, 2.8125, 16, 20, U(8, 12, 6))],
    { pivot: [0, 22.499, 0] })
  m.addPart('jacket', [box(skin.path, A, -4.2187, 3.2802, -3.2812, 4.2188, 22.9678, 3.2813, 0, 38,
    U(8, 20, 6))], { pivot: [0, 22.499, 0] })
  m.addPart('arms', [
    box(skin.path, A, -7.5, 14.0615, -2.8125, -3.75, 21.5615, 0.9375, 44, 22, U(4, 8, 4)),
    box(skin.path, A, 3.75, 14.0615, -2.8125, 7.5, 21.5615, 0.9375, 44, 22, { uv: { w: 4, h: 8, d: 4 }, mirror: true }),
    box(skin.path, A, -3.75, 14.0615, -2.8125, 3.75, 17.8115, 0.9375, 40, 38, U(8, 4, 4)),
  ], { pivot: [0, 19.6865, -0.9375], rotation: [-42.9718, 0, 0] })
  m.addPart('legs', [
    box(skin.path, A, -3.75, -0.001, -1.875, 0, 11.249, 1.875, 0, 22, U(4, 12, 4)),
    box(skin.path, A, 0, -0.001, -1.875, 3.75, 11.249, 1.875, 0, 22, { uv: { w: 4, h: 12, d: 4 }, mirror: true }),
  ], { pivot: [0, 11.249, 0] })
  return m.finish()
}

function buildIllager(id, ctx, o, tex, opts = {}) {
  const m = makeModel(id)
  const skin = ctx.tex(tex, [64, 64])
  const A = skin.size
  const U = (w, h, d) => ({ uv: { w, h, d } })
  if (id === 'vex') {
    // 26.3 VexModel（32×32 贴图）：头 5×5×5@(0,0)、身 3×4×2@(0,10)+3×5×2@(0,16)、
    // 臂 2×4×2@(23,0)/(23,6)、薄翼 0×5×8@(16,14)
    m.addPart('head', [box(skin.path, A, -2.5, 6.5, -2.5, 2.5, 11.5, 2.5, 0, 0)], { pivot: [0, 6.5, 0] })
    m.addPart('body', [
      box(skin.path, A, -1.5, 2.5, -1, 1.5, 6.5, 1, 0, 10, { faces: ['west', 'south', 'east', 'north', 'up'] }),
      box(skin.path, A, -1.3, 0.7, -0.8, 1.3, 5.3, 0.8, 0, 16, { faces: ['west', 'south', 'east', 'north'] }),
    ], { pivot: [0, 6.5, 0] })
    m.addPart('rightArm', [box(skin.path, A, -2.9, 2.85, -0.9, -1.1, 6.65, 0.9, 23, 0)], { pivot: [-1.75, 6.25, 0] })
    m.addPart('leftArm', [box(skin.path, A, 1.1, 2.85, -0.9, 2.9, 6.65, 0.9, 23, 6)], { pivot: [1.75, 6.25, 0] })
    m.addPart('wings', [
      box(skin.path, A, -0.51, 0.5, 1, -0.49, 5.5, 9, 16, 14, { uv: { w: 0, h: 5, d: 8 }, faces: ['west'] }),
      box(skin.path, A, 0.49, 0.5, 1, 0.51, 5.5, 9, 16, 14, { uv: { w: 0, h: 5, d: 8 }, mirror: true, faces: ['west'] }),
    ], { pivot: [0, 5.5, 1], transparent: true })
    return m.finish()
  }
  // 26.3 IllagerModel（根缩放 0.9375）：头 8×10×8@(0,0)、鼻 2×4×2@(24,0)、
  // 身 8×12×6@(16,20) + 外套 8×20×6@(0,38)、腿 4×12×4@(0,22)
  m.addPart('head', [
    box(skin.path, A, -3.75, 22.499, -3.75, 3.75, 31.874, 3.75, 0, 0, U(8, 10, 8)),
    box(skin.path, A, -0.9375, 21.5615, -5.625, 0.9375, 25.3115, -3.75, 24, 0, U(2, 4, 2)),
  ], { pivot: [0, 22.499, 0] })
  if (id === 'illusioner') {
    // 幻术师帽（8×12×8 外扩 0.45 @(32,0)，仅四侧有像素）
    m.addPart('hat', [box(skin.path, A, -4.1719, 20.2021, -4.1719, 4.1719, 32.2959, 4.1719, 32, 0,
      { uv: { w: 8, h: 12, d: 8 }, faces: ['west', 'south', 'east', 'north'] })], { pivot: [0, 22.499, 0] })
  }
  m.addPart('body', [
    box(skin.path, A, -3.75, 11.249, -2.8125, 3.75, 22.499, 2.8125, 16, 20, U(8, 12, 6)),
    box(skin.path, A, -4.2187, 3.2802, -3.2812, 4.2188, 22.9678, 3.2813, 0, 38,
      { uv: { w: 8, h: 20, d: 6 }, faces: id === 'pillager' ? ['west', 'south', 'east', 'north'] : ['west', 'south', 'east', 'north', 'up'] }),
  ], { pivot: [0, 22.499, 0] })
  if (id === 'pillager') {
    // 掠夺者贴图无抱臂层像素：使用两侧垂臂（4×12×4 @(40,46)）
    m.addPart('rightArm', [box(skin.path, A, -7.5, 11.249, -1.875, -3.75, 22.499, 1.875, 40, 46, U(4, 12, 4))],
      { pivot: [-4.6875, 20.624, 0] })
    m.addPart('leftArm', [box(skin.path, A, 3.75, 11.249, -1.875, 7.5, 22.499, 1.875, 40, 46, { uv: { w: 4, h: 12, d: 4 }, mirror: true })],
      { pivot: [4.6875, 20.624, 0] })
  } else {
    // 卫道士/唤魔者/幻术师：抱臂层（臂 4×8×4@(44,22) + 横臂 8×4×4@(40,38)，旋转 -42.97°）
    m.addPart('arms', [
      box(skin.path, A, -7.5, 14.0615, -2.8125, -3.75, 21.5615, 0.9375, 44, 22, U(4, 8, 4)),
      box(skin.path, A, 3.75, 14.0615, -2.8125, 7.5, 21.5615, 0.9375, 44, 22, { uv: { w: 4, h: 8, d: 4 }, mirror: true }),
      box(skin.path, A, -3.75, 14.0615, -2.8125, 3.75, 17.8115, 0.9375, 40, 38, U(8, 4, 4)),
    ], { pivot: [0, 19.6865, -0.9375], rotation: [-42.9718, 0, 0] })
  }
  m.addPart('legs', [
    box(skin.path, A, -3.75, -0.001, -1.875, 0, 11.249, 1.875, 0, 22, U(4, 12, 4)),
    box(skin.path, A, 0, -0.001, -1.875, 3.75, 11.249, 1.875, 0, 22, { uv: { w: 4, h: 12, d: 4 }, mirror: true }),
  ], { pivot: [0, 11.249, 0] })
  return m.finish()
}

function buildRavager(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.ravager, [128, 128])
  // 26.3 RavagerModel.createBodyLayer（含 root 缩放/部件旋转/真实 alpha 面掩码）
  addLayerParts(m, skin, 'ravager#main', {
    rename: {
      right_front_leg: 'rightFrontLeg', left_front_leg: 'leftFrontLeg',
      right_hind_leg: 'rightBackLeg', left_hind_leg: 'leftBackLeg',
    },
  })
  return m.finish()
}

function buildEnderman(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.enderman, [64, 32])
  const eyes = ctx.tex(T.endermanEyes, [64, 32])
  addLayerParts(m, skin, 'enderman#main', { rename: MOB_ARM_RENAME })
  // 发光眼层：原版同几何 + enderman_eyes 贴图（仅保留贴图有像素的南面）
  addLayerParts(m, eyes, 'enderman#eyes', {
    rename: { ...MOB_ARM_RENAME, head: 'eyes' },
    partMeta: { emissive: true, transparent: true },
  })
  return m.finish()
}

// ---- 2. 经典敌对 / 下界 / 末地 / 深暗 / 试炼 ----

function buildCreeper(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.creeper, [64, 32])
  addLayerParts(m, skin, 'creeper#main')
  if (o.charged) {
    const armor = ctx.tex(T.creeperCharged, [64, 32])
    m.addPart('armor', [
      box(armor.path, armor.size, -4, 18, -4, 4, 26, 4, 0, 0, { inflate: 0.04 }),
      box(armor.path, armor.size, -4, 6, -2, 4, 18, 2, 16, 16, { inflate: 0.04 }),
    ], { transparent: true, emissive: true })
  }
  return m.finish()
}

function buildSpider(id, ctx, o, opts = {}) {
  const { tex = T.spider, eyesTex = T.spiderEyes } = opts
  const m = makeModel(id)
  const skin = ctx.tex(tex, [64, 32])
  const eyes = ctx.tex(eyesTex, [64, 32])
  // 26.3 SpiderModel：body0 6³@(0,0)、body1 10×8×12@(0,12)、头 8³@(32,4)、8 条 16×2×2 斜腿 (0,18)
  // cave_spider 层自带 0.7 根缩放，无需再缩放。
  const rename = {
    right_front_leg: 'rightLeg0', right_hind_leg: 'rightLeg1',
    right_middle_front_leg: 'rightLeg2', right_middle_hind_leg: 'rightLeg3',
    left_front_leg: 'leftLeg0', left_hind_leg: 'leftLeg1',
    left_middle_front_leg: 'leftLeg2', left_middle_hind_leg: 'leftLeg3',
  }
  addLayerParts(m, skin, id + '#main', { rename })
  addLayerParts(m, eyes, id + '#eyes', {
    rename: { ...rename, head: 'eyes' },
    partMeta: { emissive: true, transparent: true },
  })
  return m.finish()
}

function buildIronGolem(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.ironGolem, [128, 128])
  const A = skin.size
  // 26.3 IronGolemModel.createBodyLayer：
  //   head 8×10×8 @(0,0) + nose 2×4×2 @(24,0)
  //   body 18×12×11 @(0,40) + waist 9×5×6 @(0,70) inflate 0.5
  //   arm 4×30×6 @(60,21)/(60,58)；leg 6×16×5 @(37,0)/(60,0)
  m.addPart('head', [
    box(skin.path, A, -4, 33, -7.5, 4, 43, 0.5, 0, 0),
    box(skin.path, A, -1, 32, -9.5, 1, 36, -7.5, 24, 0),
  ], { pivot: [0, 31, -2] })
  m.addPart('body', [
    box(skin.path, A, -9, 21, -6, 9, 33, 5, 0, 40),
    box(skin.path, A, -4.5, 16, -3, 4.5, 21, 3, 0, 70, { inflate: 0.5 }),
  ], { pivot: [0, 31, 0] })
  m.addPart('rightArm', [box(skin.path, A, -13, 3.5, -3, -9, 33.5, 3, 60, 21)], { pivot: [0, 31, 0] })
  m.addPart('leftArm', [box(skin.path, A, 9, 3.5, -3, 13, 33.5, 3, 60, 58)], { pivot: [0, 31, 0] })
  m.addPart('rightLeg', [box(skin.path, A, -7.5, 0, -3, -1.5, 16, 2, 37, 0)], { pivot: [-4, 13, 0] })
  m.addPart('leftLeg', [box(skin.path, A, 1.5, 0, -3, 7.5, 16, 2, 60, 0, { mirror: true })], { pivot: [5, 13, 0] })
  return m.finish()
}

function buildSnowGolem(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.snowGolem, [64, 64])
  // 26.3 SnowGolemModel：head 8³@(0,0)、upper_body 10³@(0,16)、lower_body 12³@(0,36)、
  // 木棍臂 12×2×2@(32,0)（右臂 (0,180,-57.3°)、左臂 (0,0,57.3°) 层姿态）
  addLayerParts(m, skin, 'snow_golem#main', { rename: { right_arm: 'rightArm', left_arm: 'leftArm' } })
  return m.finish()
}

function buildCopperGolem(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.copperGolem, [64, 64])
  const eyes = ctx.tex(T.copperGolemEyes, [64, 64])
  // 26.3 CopperGolemModel（含避雷针头饰与身体细节盒）
  addLayerParts(m, skin, 'copper_golem#main', { rename: MOB_ARM_RENAME })
  // 发光眼层：头部主盒同 UV @(0,0) 的南面（copper_golem_eyes）
  m.addPart('eyes', [
    box(eyes.path, eyes.size, -4.01, 10.99, -5.01, 4.01, 16.02, 5.01, 0, 0,
      { uv: { w: 8, h: 5, d: 10 }, faces: ['south'] }),
  ], { pivot: [0, 11, 0], emissive: true, transparent: true })
  return m.finish()
}

const SHULKER_COLORS = Object.freeze([
  'default', 'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink',
  'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
])

function buildShulker(id, ctx, o) {
  const m = makeModel(id)
  // 支持颜色名与 NBT Color 数值 0..15（16 / default 为默认无色）
  const colorKey = toDyeColor(o.shulkerColor)
  const color = colorKey && colorKey !== 'default' && SHULKER_COLORS.includes(colorKey) ? colorKey : ''
  const skin = ctx.tex(T.shulker(color), [64, 64])
  // 26.3 ShulkerModel：base 16×8×16@(0,28)、lid 16×12×16@(0,0)、head 6³@(0,52)
  addLayerParts(m, skin, 'shulker#main')
  return m.finish()
}

function buildBlaze(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.blaze, [64, 32])
  addLayerParts(m, skin, 'blaze#main')
  for (const part of m.parts) {
    if (part.name !== 'head') part.emissive = true
  }
  return m.finish()
}

function buildGhast(id, ctx, o, opts = {}) {
  const m = makeModel(id)
  if (id === 'happy_ghast') {
    // 26.3 HappyGhastModel（成人/幼体独立层；根缩放与触手盒均在层数据内）
    const skin = ctx.tex(opts.tex || (o.isBaby ? T.happyGhastBaby : T.happyGhast), [128, 128])
    addLayerParts(m, skin, o.isBaby ? 'happy_ghast_baby#main' : 'happy_ghast#main')
  } else {
    // 26.3 GhastModel：根缩放 4.5 的大身躯 + 9 条触手
    const skin = ctx.tex(T.ghast, [128, 64])
    addLayerParts(m, skin, 'ghast#main')
  }
  return m.finish()
}

function buildSlime(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.slime, [64, 32])
  // 26.3 SlimeModel：内盒 6³@(0,16) + 双眼/嘴 @(32,0)/(32,4)/(32,8)
  addLayerParts(m, skin, 'slime#main')
  // 半透明外盒 8³@(0,0)（slime#outer 层）
  const outer = ctx.tex(T.slimeOuter, [64, 32])
  addLayerParts(m, outer, 'slime#outer', { partMeta: { transparent: true } })
  return m.finish()
}

function buildSulfurCube(id, ctx, o) {
  const m = makeModel(id)
  const suffix = o.isBaby ? '_small' : ''
  const atlas = o.isBaby ? [64, 64] : [128, 128]
  const inner = ctx.tex('entity/sulfur_cube/sulfur_cube_inner' + suffix, atlas)
  const outer = ctx.tex('entity/sulfur_cube/sulfur_cube_outer' + suffix, atlas)
  const r = o.isBaby ? 4 : 8
  const shell = r + 1
  m.addPart('inner', [
    box(inner.path, inner.size, -r, -r, -r, r, r, r, 0, o.isBaby ? 20 : 36),
  ], { transparent: true })
  m.addPart('cube', [
    box(outer.path, outer.size, -shell, -shell, -shell, shell, shell, shell, 0, 0),
  ], { transparent: true })
  return m.finish()
}

function buildMagmaCube(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.magmaCube, [64, 32])
  addLayerParts(m, skin, 'magma_cube#main', { partMeta: { emissive: true } })
  return m.finish()
}

function buildGuardian(id, ctx, o, opts = {}) {
  const { tex = T.guardian } = opts
  const m = makeModel(id)
  const skin = ctx.tex(tex, [64, 64])
  // 26.3 GuardianModel / ElderGuardianModel（斗篷/尖刺/尾鳍逐件含层旋转；长者层自带放大与 UV 覆盖）
  addLayerParts(m, skin, id + '#main')
  return m.finish()
}

function buildPhantom(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.phantom, [64, 64])
  const eyes = ctx.tex(T.phantomEyes, [64, 64])
  // 26.3 PhantomModel：body/head/双翼（基座+尖）/尾（基座+尖），层内含飞行姿态小旋转
  addLayerParts(m, skin, 'phantom#main')
  addLayerParts(m, eyes, 'phantom#eyes', {
    rename: { head: 'eyes' },
    partMeta: { emissive: true, transparent: true },
  })
  return m.finish()
}

// Older packs can supply only an adult skin. Keep its UV layout when scaling it down.
function finishAgeLayer(m, skin, isBaby, options = {}) {
  const babyLayer = isBaby && /(_baby|\/snifflet)$/.test(skin.path)
  const key = m.id + (babyLayer ? '_baby' : '') + '#main'
  addLayerParts(m, skin, key, { rename: MOB_LEG_RENAME, ...options })
  return isBaby && !babyLayer ? scaleModel(m.finish(), 0.5) : m.finish()
}

function buildHoglin(id, ctx, o, tex) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? [tex[0] + '_baby', ...tex] : tex, [128, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildSilverfish(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.silverfish, [64, 32])
  addLayerParts(m, skin, 'silverfish#main')
  return m.finish()
}

function buildEndermite(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.endermite, [64, 32])
  addLayerParts(m, skin, 'endermite#main')
  return m.finish()
}

function buildWarden(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.warden, [128, 128])
  const A = skin.size
  const heart = ctx.tex(T.wardenHeart, [128, 128])
  // 26.3 WardenModel.createBodyLayer（bone/body 嵌套已扁平化到预翻转坐标）
  //   body 18×21×11 @(0,0)（前端 z=+4 翻转到正面），ribcage 平面 9×21 @(90,11)×2
  //   head 16×16×10 @(0,32)，tendril 平面 16×16 @(52,32)/(58,0)
  //   arm 8×28×8 @(44,50)/(0,58)，leg 6×13×6 @(76,48)/(76,76)
  m.addPart('body', [box(skin.path, A, -9, 13, -4, 9, 34, 7, 0, 0)], { pivot: [0, 21, 0] })
  m.addPart('right_ribcage', [box(skin.path, A, -9, 13, -4.15, 0, 34, -4.05, 90, 11,
    { faces: ['south'], uv: { u: 90, v: 11, w: 9, h: 21, d: 0 } })], { pivot: [-7, 23, -4] })
  m.addPart('left_ribcage', [box(skin.path, A, 0, 13, -4.15, 9, 34, -4.05, 90, 11,
    { mirror: true, faces: ['south'], uv: { u: 90, v: 11, w: 9, h: 21, d: 0 } })], { pivot: [7, 23, -4] })
  m.addPart('head', [box(skin.path, A, -8, 34, -5, 8, 50, 5, 0, 32)], { pivot: [0, 34, 0] })
  m.addPart('tendrils', [
    box(skin.path, A, -24, 43, -0.05, -8, 59, 0.05, 52, 32,
      { faces: ['south'], uv: { u: 52, v: 32, w: 16, h: 16, d: 0 } }),
    box(skin.path, A, 8, 43, -0.05, 24, 59, 0.05, 58, 0,
      { faces: ['south'], uv: { u: 58, v: 0, w: 16, h: 16, d: 0 } }),
  ], { pivot: [0, 46, 0] })
  m.addPart('rightArm', [box(skin.path, A, -17, 6, -3, -9, 34, 5, 44, 50)], { pivot: [-13, 34, 1] })
  m.addPart('leftArm', [box(skin.path, A, 9, 6, -3, 17, 34, 5, 0, 58)], { pivot: [13, 34, 1] })
  m.addPart('rightLeg', [box(skin.path, A, -9, 0, -3, -3, 13, 3, 76, 48)], { pivot: [-5.9, 13, 0] })
  m.addPart('leftLeg', [box(skin.path, A, 3, 0, -3, 9, 13, 3, 76, 76)], { pivot: [5.9, 13, 0] })
  // 26.3 WardenModel.createHeartLayer：仅保留 body 几何，使用 warden_heart @ texOffs(0,0)，心口像素位于 body south 面 (11..29,11..32)
  m.addPart('heart', [box(heart.path, heart.size, -9, 13, -4, 9, 34, 7, 0, 0, { emissive: true, faces: ['south'] })],
    { pivot: [0, 21, 0], emissive: true, transparent: true })
  return m.finish()
}

function buildBreeze(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.breeze, [64, 64])
  const eyes = ctx.tex(T.breezeEyes, [64, 64])
  const wind = ctx.tex(T.breezeWind, [64, 64])
  // 26.3 BreezeModel：头/身躯/3 根旋转风棒；主层里同 UV 的 eyes 子盒改由独立眼睛层表示以避免重叠
  addLayerParts(m, skin, 'breeze#main', { skip: ['eyes'] })
  addLayerParts(m, eyes, 'breeze#eyes', { partMeta: { emissive: true, transparent: true } })
  // 风旋环（发射体素）
  m.addPart('windRing', [
    box(wind.path, wind.size, -9, 10, -9, 9, 12, 9, 0, 0, { inflate: 0 }),
  ], { pivot: [0, 11, 0], transparent: true, emissive: true })
  return m.finish()
}

function buildCreaking(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.creaking, [64, 64])
  const eyes = ctx.tex(T.creakingEyes, [64, 64])
  // 26.3 CreakingModel：歪斜的分段木干躯体和手臂（含深色木纹分区与薄板）
  addLayerParts(m, skin, 'creaking#main', { rename: MOB_ARM_RENAME })
  addLayerParts(m, eyes, 'creaking#eyes', {
    rename: { head: 'eyes' },
    partMeta: { emissive: true, transparent: true },
  })
  return m.finish()
}

function buildWither(id, ctx) {
  const m = makeModel(id)
  addLayerParts(m, ctx.tex(T.wither, [64, 64]), 'wither#main')
  return m.finish()
}

function buildEnderDragon(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.enderDragon, [256, 256])
  const A = skin.size
  const eyes = ctx.tex(T.enderDragonEyes, [256, 256])
  const EA = eyes.size
  // 26.3 EnderDragonModel.createBodyLayer (256x256)：逐盒对齐 26.3 texOffs
  m.addPart('head', [
    box(skin.path, A, -6, 0, -86, 6, 5, -70, 176, 44), // upperlip
    box(skin.path, A, -8, -4, -72, 8, 12, -56, 112, 30), // upperhead
    box(skin.path, A, -5, 12, -66, -3, 16, -60, 0, 0, { mirror: true }),
    box(skin.path, A, -5, 5, -84, -3, 7, -80, 112, 0, { mirror: true }),
    box(skin.path, A, 3, 12, -66, 5, 16, -60, 0, 0, { mirror: true }),
    box(skin.path, A, 3, 5, -84, 5, 7, -80, 112, 0, { mirror: true }),
  ], { pivot: [0, 4, -62] })
  // 26.3 dragon_eyes 由同一模型几何 + dragon_eyes 贴图渲染；仅保留含不透明眼像素的原始面/texOffs
  m.addPart('eyes', [
    box(eyes.path, EA, -8, -4, -72, 8, 12, -56, 112, 30, { emissive: true, faces: ['south'] }),
    box(eyes.path, EA, -6, 0, -86, 6, 5, -70, 176, 44, { emissive: true, faces: ['down'] }),
    box(eyes.path, EA, -6, -4, -86, 6, 0, -70, 176, 65, { emissive: true, faces: ['up'] }),
  ], { pivot: [0, 4, -62], emissive: true, transparent: true })
  m.addPart('jaw', [box(skin.path, A, -6, -4, -86, 6, 0, -70, 176, 65)], { pivot: [0, 0, -70] })
  for (let i = 0; i < 5; i++) {
    const z = -10 * i
    m.addPart('neck' + (i + 1), [
      box(skin.path, A, -5, -1, -17 + z, 5, 9, -7 + z, 192, 104),
      box(skin.path, A, -1, 9, -15 + z, 1, 13, -9 + z, 48, 0),
    ], { pivot: [0, 4, -12 + z] })
  }
  for (let i = 0; i < 12; i++) {
    const z = 10 * i
    m.addPart('tail' + (i + 1), [
      box(skin.path, A, -5, 9, 55 + z, 5, 19, 65 + z, 192, 104),
      box(skin.path, A, -1, 19, 57 + z, 1, 23, 63 + z, 48, 0),
    ], { pivot: [0, 14, 60 + z] })
  }
  m.addPart('body', [
    box(skin.path, A, -12, -4, -8, 12, 20, 56, 0, 0),
    box(skin.path, A, -1, 20, -2, 1, 26, 10, 220, 53),
    box(skin.path, A, -1, 20, 18, 1, 26, 30, 220, 53),
    box(skin.path, A, -1, 20, 38, 1, 26, 50, 220, 53),
  ], { pivot: [0, 4, 8] })
  // 翼膜为原版零厚度平面（w=56,h=0,d=56，texOffs(-56,88)/(-56,144)）；仅 up 面有不透明像素
  const flatSkin = (x0, x1, u, v, mirror) => box(skin.path, A, x0, 18.95, 4, x1, 19.05, 60, u, v,
    { mirror, faces: ['up'], uv: { u, v, w: 56, h: 0, d: 56 } })
  m.addPart('wingRight', [
    box(skin.path, A, -68, 15, -2, -12, 23, 6, 112, 88),
    flatSkin(-68, -12, -56, 88, false),
  ], { pivot: [-12, 19, 2] })
  m.addPart('wingLeft', [
    box(skin.path, A, 12, 15, -2, 68, 23, 6, 112, 88, { mirror: true }),
    flatSkin(12, 68, -56, 88, true),
  ], { pivot: [12, 19, 2] })
  m.addPart('wingRightTip', [
    box(skin.path, A, -124, 17, 0, -68, 21, 4, 112, 136),
    flatSkin(-124, -68, -56, 144, false),
  ], { pivot: [-68, 19, 2] })
  m.addPart('wingLeftTip', [
    box(skin.path, A, 68, 17, 0, 124, 21, 4, 112, 136, { mirror: true }),
    flatSkin(68, 124, -56, 144, true),
  ], { pivot: [68, 19, 2] })
  // 四肢（26.3 含 tip/foot 分段与原始旋转）
  m.addPart('rightFrontLeg', [box(skin.path, A, -16, -16, -2, -8, 8, 6, 112, 104)], { pivot: [-12, 4, 2], rotation: [74.485, 0, 0] })
  m.addPart('rightFrontLegTip', [box(skin.path, A, -15, -25.3135, 18.0037, -9, -1.3135, 24.0037, 226, 138)], { pivot: [-12, -2.3135, 21.0037], rotation: [45.837, 0, 0] })
  m.addPart('rightFrontFoot', [box(skin.path, A, -16, -22.3378, 25.5029, -8, -18.3378, 41.5029, 144, 104)], { pivot: [-12, -18.3378, 37.5029], rotation: [88.808, 0, 0] })
  m.addPart('leftFrontLeg', [box(skin.path, A, 8, -16, -2, 16, 8, 6, 112, 104)], { pivot: [12, 4, 2], rotation: [74.485, 0, 0] })
  m.addPart('leftFrontLegTip', [box(skin.path, A, 9, -25.3135, 18.0037, 15, -1.3135, 24.0037, 226, 138)], { pivot: [12, -2.3135, 21.0037], rotation: [45.837, 0, 0] })
  m.addPart('leftFrontFoot', [box(skin.path, A, 8, -22.3378, 25.5029, 16, -18.3378, 41.5029, 144, 104)], { pivot: [12, -18.3378, 37.5029], rotation: [88.808, 0, 0] })
  m.addPart('rightHindLeg', [box(skin.path, A, -24, -20, 34, -8, 12, 50, 0, 0)], { pivot: [-16, 8, 42], rotation: [57.296, 0, 0] })
  m.addPart('rightHindLegTip', [box(skin.path, A, -22, -42.6556, 66.7659, -10, -10.6556, 78.7659, 196, 0)], { pivot: [-16, -12.6556, 66.7659], rotation: [85.944, 0, 0] })
  m.addPart('rightHindFoot', [box(skin.path, A, -25, -16.8584, 77.9712, -7, -10.8584, 101.9712, 112, 0)], { pivot: [-16, -10.8584, 97.9712], rotation: [128.916, 0, 0] })
  m.addPart('leftHindLeg', [box(skin.path, A, 8, -20, 34, 24, 12, 50, 0, 0)], { pivot: [16, 8, 42], rotation: [57.296, 0, 0] })
  m.addPart('leftHindLegTip', [box(skin.path, A, 10, -42.6556, 66.7659, 22, -10.6556, 78.7659, 196, 0)], { pivot: [16, -12.6556, 66.7659], rotation: [85.944, 0, 0] })
  m.addPart('leftHindFoot', [box(skin.path, A, 7, -16.8584, 77.9712, 25, -10.8584, 101.9712, 112, 0)], { pivot: [16, -10.8584, 97.9712], rotation: [128.916, 0, 0] })
  return m.finish()
}

// ---- 3. 友好 / 中立 / 宠物 / 坐骑 / 水生 / 新版 ----

/**
 * 牛 / 蘑菇牛（26.3 javap 对齐）。
 * 成年：CowModel/ColdCowModel/WarmCowModel.createBaseCowModel（腿 4 条，前腿 z=-5、后腿 z=7）
 * 幼年：独立 BabyCowModel.createBodyLayer（头 6×6×5@(0,18)、耳@(8,29)/(4,29)、鼻 4×3×1@(12,29)、腿 3×6×3）
 */
function buildBovine(id, ctx, o, kind) {
  const isBaby = Boolean(o.isBaby)
  const variant = normId(o.variant)
  const brown = kind === 'mooshroom' && variant === 'brown'
  let adultCandidates, babyCandidates
  if (kind === 'mooshroom') {
    adultCandidates = brown ? T.mooshroomBrown : T.mooshroom
    babyCandidates = brown ? T.mooshroomBrownBaby : T.mooshroomBaby
  } else {
    adultCandidates = variant === 'cold' ? T.cowCold : variant === 'warm' ? T.cowWarm : T.cow
    babyCandidates = variant === 'cold' ? T.cowColdBaby : variant === 'warm' ? T.cowWarmBaby : T.cowBaby
  }
  const m = makeModel(id)
  if (isBaby) {
    const skin = ctx.tex(babyCandidates, [64, 64])
    const A = skin.size
    m.addPart('head', [
      box(skin.path, A, -3, 9, -10, 3, 15, -5, 0, 18),
      box(skin.path, A, 3, 14, -9, 4, 16, -8, 8, 29),
      box(skin.path, A, -4, 14, -9, -3, 16, -8, 4, 29, { mirror: true }),
    ], { pivot: [0, 10.431, -5.1667] })
    m.addPart('nose', [box(skin.path, A, -2, 9, -11, 2, 12, -10, 12, 29)],
      { pivot: [0, 10.431, -5.1667] })
    m.addPart('body', [box(skin.path, A, -4, 6, -6, 4, 12, 6, 0, 0)], { pivot: [3, 5, -5] })
    m.addPart('leg1', [box(skin.path, A, -4, 0, -5, -1, 6, -2, 22, 18)], { pivot: [-2.5, 6, -3.5] })
    m.addPart('leg2', [box(skin.path, A, 1, 0, -5, 4, 6, -2, 34, 18)], { pivot: [2.5, 6, -3.5] })
    m.addPart('leg3', [box(skin.path, A, -4, 0, 2, -1, 6, 5, 22, 27)], { pivot: [-2.5, 6, 3.5] })
    m.addPart('leg4', [box(skin.path, A, 1, 0, 2, 4, 6, 5, 34, 27)], { pivot: [2.5, 6, 3.5] })
    return m.finish()
  }
  const skin = ctx.tex(adultCandidates, [64, 64])
  const A = skin.size
  const cold = kind === 'cow' && variant === 'cold'
  const warm = kind === 'cow' && variant === 'warm'
  // 头：8×8×6 @(0,0)；鼻：6×3×1 @(1,33)（cold 为 @(9,33)）
  const headEls = [box(skin.path, A, -4, 16, -14, 4, 24, -8, 0, 0)]
  if (warm) {
    // 26.3 WarmCowModel 额外耳/角簇
    headEls.push(
      box(skin.path, A, -8, 21, -13, -4, 23, -11, 27, 0),
      box(skin.path, A, -8, 23, -13, -6, 25, -11, 39, 0),
      box(skin.path, A, 4, 21, -13, 8, 23, -11, 27, 0, { mirror: true }),
      box(skin.path, A, 6, 23, -13, 8, 25, -11, 39, 0, { mirror: true }),
    )
  }
  m.addPart('head', headEls, { pivot: [0, 20, -8] })
  m.addPart('nose', [box(skin.path, A, -3, 16, -15, 3, 19, -14, cold ? 9 : 1, 33)],
    { pivot: [0, 20, -8] })
  if (!warm) {
    if (cold) {
      m.addPart('right_horn', [box(skin.path, A, -6, 21, -12, -4, 27, -10, 0, 40)],
        { pivot: [-4.5, 22.5, -11.5], rotation: [90, 0, 0] })
      m.addPart('left_horn', [box(skin.path, A, 4, 19.5, -13.5, 6, 25.5, -11.5, 0, 32)],
        { pivot: [5.5, 22.5, -13], rotation: [90, 0, 0] })
    } else {
      m.addPart('horns', [
        box(skin.path, A, -5, 22, -13, -4, 25, -12, 22, 0),
        box(skin.path, A, 4, 22, -13, 5, 25, -12, 22, 0),
      ], { pivot: [0, 20, -8] })
    }
  }
  const bodyEls = []
  if (cold) bodyEls.push(box(skin.path, A, -6, 11, -5, 6, 29, 5, 20, 32, { inflate: 0.5 }))
  bodyEls.push(
    box(skin.path, A, -6, 11, -5, 6, 29, 5, 18, 4),
    // 乳房盒 4×6×1 @(52,0)：贴图北面无像素
    box(skin.path, A, -2, 11, -6, 2, 17, -5, 52, 0, { faces: ['west', 'south', 'east', 'up', 'down'] }),
  )
  m.addPart('body', bodyEls, { pivot: [0, 19, 2], rotation: [90, 0, 0] })
  m.addPart('leg1', [box(skin.path, A, -6, 0, -7, -2, 12, -3, 0, 16)], { pivot: [-4, 12, -5] })
  m.addPart('leg2', [box(skin.path, A, 2, 0, -7, 6, 12, -3, 0, 16, { mirror: true })], { pivot: [4, 12, -5] })
  m.addPart('leg3', [box(skin.path, A, -6, 0, 5, -2, 12, 9, 0, 16)], { pivot: [-4, 12, 7] })
  m.addPart('leg4', [box(skin.path, A, 2, 0, 5, 6, 12, 9, 0, 16, { mirror: true })], { pivot: [4, 12, 7] })
  return m.finish()
}

function buildCow(id, ctx, o) {
  return buildBovine(id, ctx, o, 'cow')
}

function buildMooshroom(id, ctx, o) {
  return buildBovine(id, ctx, o, 'mooshroom')
}

function buildPig(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const variant = normId(o.variant)
  const tex = isBaby
    ? (variant === 'cold' ? T.pigColdBaby : variant === 'warm' ? T.pigWarmBaby : T.pigBaby)
    : (variant === 'cold' ? T.pigCold : variant === 'warm' ? T.pigWarm : T.pig)
  const m = makeModel(id)
  if (isBaby) {
    // 26.3 BabyPigModel.createBodyLayer (32x32)
    const skin = ctx.tex(tex, [32, 32])
    const A = skin.size
    m.addPart('body', [box(skin.path, A, -3.5, 2, -4, 3.5, 8, 5, 0, 0)], { pivot: [0, 5, 0.5] })
    m.addPart('head', [box(skin.path, A, -3.5, 4, -7, 3.5, 10, -1, 0, 15, { inflate: 0.025 })],
      { pivot: [0, 5, -2] })
    m.addPart('nose', [box(skin.path, A, -1.5, 4.975, -8, 1.5, 6.975, -7, 6, 27, { inflate: 0.015 })],
      { pivot: [0, 5, -2] })
    m.addPart('leg1', [box(skin.path, A, -3.5, 0, -4, -1.5, 2, -2, 23, 0)], { pivot: [-2.5, 2, -3] })
    m.addPart('leg2', [box(skin.path, A, 1.5, 0, -4, 3.5, 2, -2, 0, 0)], { pivot: [2.5, 2, -3] })
    m.addPart('leg3', [box(skin.path, A, -3.5, 0, 3, -1.5, 2, 5, 23, 4)], { pivot: [-2.5, 2, 4] })
    m.addPart('leg4', [box(skin.path, A, 1.5, 0, 3, 3.5, 2, 5, 0, 4)], { pivot: [2.5, 2, 4] })
    return m.finish()
  }
  // 26.3 PigModel.createBasePigModel: head 8×8×8@(0,0)+鼻 4×3×1@(16,16)，body 10×8×16@(28,8)，腿 4×6×4@(0,16)
  const skin = ctx.tex(tex, [64, 64])
  const A = skin.size
  m.addPart('head', [box(skin.path, A, -4, 8, -14, 4, 16, -6, 0, 0)], { pivot: [0, 12, -6] })
  m.addPart('nose', [box(skin.path, A, -2, 9, -15, 2, 12, -14, 16, 16,
    { faces: ['west', 'south', 'east', 'up', 'down'] })], { pivot: [0, 12, -6] })
  const bodyEls = [box(skin.path, A, -5, 7, -5, 5, 23, 3, 28, 8)]
  if (variant === 'cold') bodyEls.push(box(skin.path, A, -5, 7, -5, 5, 23, 3, 28, 32, { inflate: 0.5 }))
  m.addPart('body', bodyEls, { pivot: [0, 13, 2], rotation: [90, 0, 0] })
  m.addPart('leg1', [box(skin.path, A, -5, 0, -7, -1, 6, -3, 0, 16)], { pivot: [-3, 6, -5] })
  m.addPart('leg2', [box(skin.path, A, 1, 0, -7, 5, 6, -3, 0, 16, { mirror: true })], { pivot: [3, 6, -5] })
  m.addPart('leg3', [box(skin.path, A, -5, 0, 5, -1, 6, 9, 0, 16)], { pivot: [-3, 6, 7] })
  m.addPart('leg4', [box(skin.path, A, 1, 0, 5, 5, 6, 9, 0, 16, { mirror: true })], { pivot: [3, 6, 7] })
  return m.finish()
}

function buildSheep(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.sheepBaby : T.sheep, [64, 32])
  const wool = ctx.tex(isBaby ? T.sheepWoolBaby : T.sheepWool, [64, 32])
  const A = skin.size
  const WA = wool.size
  const tint = dyeTint(o.sheepColor, 'white')
  if (isBaby) {
    // 26.3 BabySheepModel.createBodyLayer + SHEEP_BABY_WOOL（复用同一 BabySheepModel 几何）
    m.addPart('body', [box(skin.path, A, -3, 5, -4, 3, 9, 5, 0, 10)], { pivot: [0, 7, 0.5] })
    m.addPart('head', [box(skin.path, A, -2.5, 8, -6, 2.5, 13, -1, 0, 0)], { pivot: [0, 8.5, -2.5] })
    m.addPart('leg1', [box(skin.path, A, -3, 0, -3, -1, 5, -1, 8, 23)], { pivot: [-2, 5, -2] })
    m.addPart('leg2', [box(skin.path, A, 1, 0, -3, 3, 5, -1, 24, 5)], { pivot: [2, 5, -2] })
    m.addPart('leg3', [box(skin.path, A, -3, 0, 2, -1, 5, 4, 0, 23)], { pivot: [-2, 5, 3] })
    m.addPart('leg4', [box(skin.path, A, 1, 0, 2, 3, 5, 4, 24, 12)], { pivot: [2, 5, 3] })
    m.addPart('wool', [box(wool.path, WA, -3, 5, -4, 3, 9, 5, 0, 10, { tint })], { pivot: [0, 7, 0.5], transparent: false })
    m.addPart('woolHead', [box(wool.path, WA, -2.5, 8, -6, 2.5, 13, -1, 0, 0, { tint })], { pivot: [0, 8.5, -2.5] })
    m.addPart('woolLegs', [
      box(wool.path, WA, -3, 0, -3, -1, 5, -1, 8, 23, { tint }),
      box(wool.path, WA, 1, 0, -3, 3, 5, -1, 24, 5, { tint }),
      box(wool.path, WA, -3, 0, 2, -1, 5, 4, 0, 23, { tint }),
      box(wool.path, WA, 1, 0, 2, 3, 5, 4, 24, 12, { tint }),
    ], { pivot: [0, 5, 0] })
    return m.finish()
  }
  // 26.3 SheepModel.createBodyLayer + SheepFurModel.createFurLayer
  m.addPart('head', [
    box(skin.path, A, -3, 16, -14, 3, 22, -6, 0, 0),
    box(wool.path, WA, -3, 16, -12, 3, 22, -6, 0, 0, { inflate: 0.6, tint }),
  ], { pivot: [0, 18, -8] })
  // 原版绵羊没有独立鼻盒，脸/鼻画在 head 正面；此处用 2×2×1 贴合原版脸部贴图区的小鼻盒承载独立部件 API
  m.addPart('nose', [box(skin.path, A, -1, 16, -15, 1, 18, -14, 8, 11)], { pivot: [0, 18, -8] })
  m.addPart('body', [box(skin.path, A, -4, 13, -5, 4, 29, 1, 28, 8)], { pivot: [0, 19, 2], rotation: [90, 0, 0] })
  m.addPart('wool', [box(wool.path, WA, -4, 13, -5, 4, 29, 1, 28, 8, { inflate: 1.75, tint })], { pivot: [0, 19, 2], rotation: [90, 0, 0] })
  m.addPart('leg_rightFront', [
    box(skin.path, A, -5, 0, -7, -1, 12, -3, 0, 16, { mirror: true }),
    box(wool.path, WA, -5, 6, -7, -1, 12, -3, 0, 16, { inflate: 0.5, tint }),
  ], { pivot: [-3, 12, -5] })
  m.addPart('leg_leftFront', [
    box(skin.path, A, 1, 0, -7, 5, 12, -3, 0, 16),
    box(wool.path, WA, 1, 6, -7, 5, 12, -3, 0, 16, { inflate: 0.5, tint }),
  ], { pivot: [3, 12, -5] })
  m.addPart('leg_rightBack', [
    box(skin.path, A, -5, 0, 5, -1, 12, 9, 0, 16, { mirror: true }),
    box(wool.path, WA, -5, 6, 5, -1, 12, 9, 0, 16, { inflate: 0.5, tint }),
  ], { pivot: [-3, 12, 7] })
  m.addPart('leg_leftBack', [
    box(skin.path, A, 1, 0, 5, 5, 12, 9, 0, 16),
    box(wool.path, WA, 1, 6, 5, 5, 12, 9, 0, 16, { inflate: 0.5, tint }),
  ], { pivot: [3, 12, 7] })
  return m.finish()
}

function buildChicken(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const variant = normId(o.variant)
  const m = makeModel(id)
  if (isBaby) {
    // 26.3 BabyChickenModel.createBodyLayer (16x16 图集)；腿/翼为原版零厚度平面，按 0.05 厚度 + 原 texOffs 承载
    const tex = variant === 'cold' ? T.chickenColdBaby : variant === 'warm' ? T.chickenWarmBaby : T.chickenBaby
    const skin = ctx.tex(tex, [16, 16])
    const A = skin.size
    m.addPart('body', [
      box(skin.path, A, -2, 2, -2, 2, 6, 2, 0, 0),
      box(skin.path, A, -1, 3, -3, 1, 4, -2, 10, 8),
    ], { pivot: [0, 3.75, -1.25] })
    m.addPart('right_leg', [
      box(skin.path, A, -1.5, 0, 0.475, -0.5, 2, 0.525, 0, 2, { faces: ['south'], uv: { u: 0, v: 2, w: 1, h: 2, d: 0 } }),
      box(skin.path, A, -1.5, 0, -0.5, -0.5, 0.05, 0.5, 0, 0, { faces: ['up'], uv: { u: 0, v: 0, w: 1, h: 0, d: 1 } }),
    ], { pivot: [-1, 2, 0.5] })
    m.addPart('left_leg', [
      box(skin.path, A, 0.5, 0, 0.475, 1.5, 2, 0.525, 2, 2, { faces: ['south'], uv: { u: 2, v: 2, w: 1, h: 2, d: 0 } }),
      box(skin.path, A, 0.5, 0, -0.5, 1.5, 0.05, 0.5, 0, 1, { faces: ['up'], uv: { u: 0, v: 1, w: 1, h: 0, d: 1 } }),
    ], { pivot: [1, 2, 0.5] })
    m.addPart('right_wing', [
      box(skin.path, A, 2, 4, -1, 3, 4.05, 1, 6, 8, { faces: ['up'], uv: { u: 6, v: 8, w: 1, h: 0, d: 2 } }),
    ], { pivot: [2, 4, 0] })
    m.addPart('left_wing', [
      box(skin.path, A, -3, 4, -1, -2, 4.05, 1, 4, 8, { faces: ['up'], uv: { u: 4, v: 8, w: 1, h: 0, d: 2 } }),
    ], { pivot: [-2, 4, 0] })
    return m.finish()
  }
  // 26.3 AdultChickenModel / ColdChickenModel.createBodyLayer (64x32)
  const tex = variant === 'cold' ? T.chickenCold : variant === 'warm' ? T.chickenWarm : T.chicken
  const skin = ctx.tex(tex, [64, 32])
  const A = skin.size
  const headEls = [
    box(skin.path, A, -2, 9, -6, 2, 15, -3, 0, 0),
    box(skin.path, A, -2, 11, -8, 2, 13, -6, 14, 0),
    box(skin.path, A, -1, 9, -7, 1, 11, -5, 14, 4),
  ]
  if (variant === 'cold') headEls.push(box(skin.path, A, -3, 13, -6.015, 3, 16, -2.015, 44, 0))
  m.addPart('head', headEls, { pivot: [0, 9, -4] })
  const bodyEls = [box(skin.path, A, -3, 4, -3, 3, 12, 3, 0, 9)]
  if (variant === 'cold') {
    bodyEls.push(box(skin.path, A, -0.05, 2, -1, 0.05, 5, 4, 38, 9, { faces: ['west', 'east'], uv: { u: 38, v: 9, w: 0, h: 3, d: 5 } }))
  }
  m.addPart('body', bodyEls, { pivot: [0, 8, 0], rotation: [90, 0, 0] })
  m.addPart('right_leg', [box(skin.path, A, -3, 0, -2, 0, 5, 1, 26, 0)], { pivot: [-2, 5, 1] })
  m.addPart('left_leg', [box(skin.path, A, 0, 0, -2, 3, 5, 1, 26, 0)], { pivot: [1, 5, 1] })
  m.addPart('right_wing', [box(skin.path, A, -4, 7, -3, -3, 11, 3, 24, 13)], { pivot: [-4, 11, 0] })
  m.addPart('left_wing', [box(skin.path, A, 3, 7, -3, 4, 11, 3, 24, 13)], { pivot: [4, 11, 0] })
  return m.finish()
}

function buildWolf(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const WOLF_VARIANTS = ['pale', 'ashen', 'black', 'chestnut', 'rusty', 'snowy', 'spotted', 'striped', 'woods']
  const variantRaw = normId(o.variant)
  const variant = WOLF_VARIANTS.includes(variantRaw) ? variantRaw : 'pale'
  const base = variant === 'pale' ? 'entity/wolf/wolf' : 'entity/wolf/wolf_' + variant
  const babySuffix = isBaby ? '_baby' : ''
  // 26.3 项圈仅在 Tame=true 时渲染；颜色 CollarColor 缺省 14（红）
  const tamed = Boolean(o.tamed)
  const tint = tamed ? dyeTint(o.collarColor ?? 14, 'red') : null
  let candidates
  if (o.angry) {
    candidates = [base + '_angry' + babySuffix, base + '_angry', base + babySuffix, base, ...T.wolf]
  } else if (tamed) {
    candidates = [base + '_tame' + babySuffix, base + '_tame', base + babySuffix, base, ...T.wolf]
  } else {
    candidates = [base + babySuffix, base, ...T.wolf]
  }
  if (isBaby) {
    // 26.3 BabyWolfModel.createBodyLayer (32x32)
    const skin = ctx.tex(candidates, [32, 32])
    const A = skin.size
    m.addPart('head', [
      box(skin.path, A, -2.99, 4, -7, 3.01, 9, -2, 0, 12, { inflate: 0.025 }),
      box(skin.path, A, -3, 9, -5, -1, 11, -4, 0, 5),
      box(skin.path, A, 1, 9, -5, 3, 11, -4, 20, 5),
    ], { pivot: [0, 5.75, -4] })
    m.addPart('nose', [box(skin.path, A, -1.5, 3.99, -9, 1.5, 5.99, -7, 17, 12)], { pivot: [0, 5.75, -4] })
    m.addPart('body', [box(skin.path, A, -3, 3, -4, 3, 7, 4, 0, 0)], { pivot: [0, 5, 0] })
    m.addPart('leg_rightFront', [box(skin.path, A, -2.5, 0, -4, -0.5, 3, -2, 0, 0)], { pivot: [-1.5, 3, -3] })
    m.addPart('leg_leftFront', [box(skin.path, A, 0.5, 0, -4, 2.5, 3, -2, 20, 0)], { pivot: [1.5, 3, -3] })
    m.addPart('leg_rightBack', [box(skin.path, A, -2.5, 0, 2, -0.5, 3, 4, 0, 22)], { pivot: [-1.5, 3, 3] })
    m.addPart('leg_leftBack', [box(skin.path, A, 0.5, 0, 2, 2.5, 3, 4, 8, 22)], { pivot: [1.5, 3, 3] })
    m.addPart('tail', [box(skin.path, A, -1, 5.1196, 2.4732, 1, 11.1196, 4.4732, 22, 16)],
      { pivot: [0, 5.4196, 3.4732], rotation: [152.383, 0, 0] })
    if (tamed) {
      const collar = ctx.tex(T.wolfCollarBaby, [32, 32])
      m.addPart('collar', [box(collar.path, collar.size, -3, 3, -4, 3, 7, 4, 0, 0,
        { inflate: 0.2, tint, transparent: true, faces: ['west', 'south', 'east', 'up'] })],
      { pivot: [0, 5, 0], transparent: true })
    }
    return m.finish()
  }
  // 26.3 AdultWolfModel.createBodyLayer (64x32)
  const skin = ctx.tex(candidates, [64, 32])
  const A = skin.size
  m.addPart('head', [
    box(skin.path, A, -3, 7.5, -9, 3, 13.5, -5, 0, 0),
    box(skin.path, A, -3, 13.5, -7, -1, 15.5, -6, 16, 14),
    box(skin.path, A, 1, 13.5, -7, 3, 15.5, -6, 16, 14),
  ], { pivot: [-1, 10.5, -7] })
  m.addPart('nose', [box(skin.path, A, -1.5, 7.501, -12, 1.5, 10.501, -8, 0, 10)], { pivot: [-1, 10.5, -7] })
  m.addPart('body', [box(skin.path, A, -3, 3, -1, 3, 12, 5, 18, 14,
    { faces: ['west', 'south', 'east', 'north', 'down'] })], { pivot: [0, 10, 2], rotation: [90, 0, 0] })
  m.addPart('upperBody', [box(skin.path, A, -4, 7, -6, 4, 13, 1, 21, 0)], { pivot: [-1, 10, -3], rotation: [90, 0, 0] })
  m.addPart('leg_rightFront', [box(skin.path, A, -2.5, 0, -5, -0.5, 8, -3, 0, 18, { mirror: true })], { pivot: [-2.5, 8, -4] })
  m.addPart('leg_leftFront', [box(skin.path, A, 0.5, 0, -5, 2.5, 8, -3, 0, 18)], { pivot: [0.5, 8, -4] })
  m.addPart('leg_rightBack', [box(skin.path, A, -2.5, 0, 6, -0.5, 8, 8, 0, 18, { mirror: true })], { pivot: [-2.5, 8, 7] })
  m.addPart('leg_leftBack', [box(skin.path, A, 0.5, 0, 6, 2.5, 8, 8, 0, 18)], { pivot: [0.5, 8, 7] })
  m.addPart('tail', [box(skin.path, A, -1, 4, 7, 1, 12, 9, 9, 18)], { pivot: [-1, 12, 8], rotation: [36, 0, 0] })
  if (tamed) {
    const collar = ctx.tex(T.wolfCollar, [64, 32])
    m.addPart('collar', [box(collar.path, collar.size, -4, 7, -6, 4, 13, 1, 21, 0,
      { inflate: 0.2, tint, transparent: true, faces: ['west', 'south', 'east', 'north', 'up'] })],
    { pivot: [-1, 10, -3], rotation: [90, 0, 0], transparent: true })
  }
  return m.finish()
}

/**
 * 猫 / 豹猫共用的 26.3 猫科模型。
 * 成年：AdultFelineModel.createBodyMesh；猫额外应用 CAT_TRANSFORMER 缩放 0.8（Ocelot 不缩放）
 * 幼年：独立 BabyFelineModel.createBabyLayer（32x32 图集）
 */
function buildFeline(id, ctx, o, opts) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const tamed = Boolean(o.tamed)
  const tint = tamed ? dyeTint(o.collarColor ?? 14, 'red') : null
  if (isBaby) {
    const skin = ctx.tex(opts.babyCandidates, [32, 32])
    const A = skin.size
    m.addPart('head', [
      box(skin.path, A, -2.5, 3, -6, 2.5, 7, -2, 0, 0),
      box(skin.path, A, -2, 7, -4, -1, 8, -2, 18, 0),
      box(skin.path, A, 1, 7, -4, 2, 8, -2, 24, 0),
      box(skin.path, A, -1.5, 3, -7, 1.5, 5, -6, 18, 3),
    ], { pivot: [0, 4, -3.125] })
    m.addPart('body', [box(skin.path, A, -2, 2, -3, 2, 5, 4, 0, 8)], { pivot: [0, 3.5, 0.5] })
    m.addPart('leg_rightFront', [box(skin.path, A, -1.5, 0, -2.5, -0.5, 2, -0.5, 12, 18)], { pivot: [-1, 2, -1.5] })
    m.addPart('leg_leftFront', [box(skin.path, A, 0.5, 0, -2.5, 1.5, 2, -0.5, 18, 18)], { pivot: [1, 2, -1.5] })
    m.addPart('leg_rightBack', [box(skin.path, A, -1.5, 0, 1.5, -0.5, 2, 3.5, 12, 22)], { pivot: [-1, 2, 2.5] })
    m.addPart('leg_leftBack', [box(skin.path, A, 0.5, 0, 1.5, 1.5, 2, 3.5, 18, 22)], { pivot: [1, 2, 2.5] })
    m.addPart('tail', [box(skin.path, A, -0.5, 4, 4, 0.5, 5, 9, 0, 18)], { pivot: [0, 4.893, 3.9151], rotation: [-32.5, 0, 0] })
    if (tamed && opts.isCat) {
      const collar = ctx.tex(opts.collarBabyTex, [32, 32])
      m.addPart('collar', [box(collar.path, collar.size, -2, 2, -3, 2, 5, 4, 0, 8,
        { inflate: 0.03, tint, transparent: true, faces: ['west', 'south', 'east', 'up'] })],
      { pivot: [0, 3.5, 0.5], transparent: true })
    }
    return m.finish()
  }
  const skin = ctx.tex(opts.adultCandidates, [64, 32])
  const A = skin.size
  m.addPart('head', [
    box(skin.path, A, -2.5, 7, -12, 2.5, 11, -7, 0, 0),
    box(skin.path, A, -1.5, 7.001, -13, 1.5, 9.001, -11, 0, 24,
      { faces: ['west', 'south', 'east', 'up', 'down'] }),
    box(skin.path, A, -2, 11, -9, -1, 12, -7, 0, 10),
    box(skin.path, A, 1, 11, -9, 2, 12, -7, 6, 10),
  ], { pivot: [0, 9, -9] })
  m.addPart('body', [box(skin.path, A, -2, -7, -18, 2, 9, -12, 20, 0)], { pivot: [0, 12, -10], rotation: [90, 0, 0] })
  m.addPart('tail', [box(skin.path, A, -0.5, 1, 8, 0.5, 9, 9, 0, 15)], { pivot: [0, 9, 8], rotation: [51.566, 0, 0] })
  m.addPart('tailTip', [box(skin.path, A, -0.5, -4, 14, 0.5, 4, 15, 4, 15, { inflate: -0.02 })], { pivot: [0, 4, 14] })
  m.addPart('leg_rightFront', [box(skin.path, A, -2.2, -0.1, -5, -0.2, 9.9, -3, 40, 0)], { pivot: [-1.2, 9.9, -5] })
  m.addPart('leg_leftFront', [box(skin.path, A, 0.2, -0.1, -5, 2.2, 9.9, -3, 40, 0)], { pivot: [1.2, 9.9, -5] })
  m.addPart('leg_rightBack', [box(skin.path, A, -2.1, 0, 6, -0.1, 6, 8, 8, 13)], { pivot: [-1.1, 6, 5] })
  m.addPart('leg_leftBack', [box(skin.path, A, 0.1, 0, 6, 2.1, 6, 8, 8, 13)], { pivot: [1.1, 6, 5] })
  if (tamed && opts.isCat) {
    const collar = ctx.tex(opts.collarTex, [64, 32])
    m.addPart('collar', [box(collar.path, collar.size, -2, -7, -18, 2, 9, -12, 20, 0,
      { inflate: 0.02, tint, transparent: true, faces: ['west', 'east', 'north', 'up'] })],
    { pivot: [0, 12, -10], rotation: [90, 0, 0], transparent: true })
  }
  const res = m.finish()
  return opts.adultScale && opts.adultScale !== 1 ? scaleModel(res, opts.adultScale) : res
}

function buildCat(id, ctx, o) {
  const CAT_VARIANTS = ['tabby', 'black', 'red', 'siamese', 'british_shorthair', 'calico', 'ragdoll', 'persian', 'white', 'jellie', 'all_black']
  let variant = normId(o.variant)
  if (/^\d+$/.test(variant)) variant = CAT_VARIANTS[Number(variant)] || 'tabby'
  if (!CAT_VARIANTS.includes(variant)) variant = 'tabby'
  const babySuffix = o.isBaby ? '_baby' : ''
  return buildFeline(id, ctx, o, {
    isCat: true,
    adultScale: 0.8,
    adultCandidates: ['entity/cat/cat_' + variant, ...T.cat],
    babyCandidates: ['entity/cat/cat_' + variant + babySuffix, 'entity/cat/cat_' + variant, ...T.catBaby],
    collarTex: T.catCollar,
    collarBabyTex: 'entity/cat/cat_collar_baby',
  })
}

function buildOcelot(id, ctx, o) {
  return buildFeline(id, ctx, o, {
    isCat: false,
    adultScale: 1,
    adultCandidates: T.ocelot,
    babyCandidates: T.ocelotBaby,
  })
}

function buildFox(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const variant = normId(o.variant)
  const snow = variant === 'snow'
  const sleeping = variant === 'sleep' || Boolean(o.sleep)
  const suffix = isBaby ? '_baby' : ''
  let candidates
  if (snow && sleeping) candidates = ['entity/fox/fox_snow_sleep' + suffix, 'entity/fox/fox_snow_sleep', ...(isBaby ? T.foxBaby : T.fox)]
  else if (snow) candidates = ['entity/fox/fox_snow' + suffix, 'entity/fox/fox_snow', ...(isBaby ? T.foxBaby : T.fox)]
  else if (sleeping) candidates = ['entity/fox/fox_sleep' + suffix, 'entity/fox/fox_sleep', ...(isBaby ? T.foxBaby : T.fox)]
  else candidates = isBaby ? T.foxBaby : T.fox
  if (isBaby) {
    // 26.3 BabyFoxModel.createBodyLayer (32x32)
    const skin = ctx.tex(candidates, [32, 32])
    const A = skin.size
    m.addPart('head', [
      box(skin.path, A, -3, 3, -5, 3, 8, 0, 0, 0),
      box(skin.path, A, -3, 8, -4, -1, 10, -3, 22, 8),
      box(skin.path, A, 1, 8, -4, 3, 10, -3, 22, 11),
    ], { pivot: [0, 5.875, 0.125] })
    m.addPart('nose', [box(skin.path, A, -1, 3, -7, 1, 5, -5, 18, 20)], { pivot: [0, 5.875, 0.125] })
    m.addPart('body', [box(skin.path, A, -2.5, 2, -1, 2.5, 6, 5, 0, 10)], { pivot: [0, 4, 2] })
    m.addPart('tail', [box(skin.path, A, -1.5, 2.98, 4, 1.5, 5.98, 10, 0, 20)], { pivot: [0, 4.5, 5] })
    m.addPart('leg_rightFront', [box(skin.path, A, -2.5, 0, -1, -0.5, 2, 1, 22, 4)], { pivot: [-1.5, 2, 0] })
    m.addPart('leg_leftFront', [box(skin.path, A, 0.5, 0, -1, 2.5, 2, 1, 22, 0)], { pivot: [1.5, 2, 0] })
    m.addPart('leg_rightBack', [box(skin.path, A, -2.5, 0, 3, -0.5, 2, 5, 22, 4)], { pivot: [-1.5, 2, 4] })
    m.addPart('leg_leftBack', [box(skin.path, A, 0.5, 0, 3, 2.5, 2, 5, 22, 0)], { pivot: [1.5, 2, 4] })
    return m.finish()
  }
  // 26.3 AdultFoxModel.createBodyLayer (48x32)
  const skin = ctx.tex(candidates, [48, 32])
  const A = skin.size
  m.addPart('head', [
    box(skin.path, A, -4, 3.5, -8, 4, 9.5, -2, 1, 5),
    box(skin.path, A, -4, 9.5, -7, -2, 11.5, -6, 8, 1),
    box(skin.path, A, 2, 9.5, -7, 4, 11.5, -6, 15, 1),
  ], { pivot: [-1, 7.5, -3] })
  m.addPart('nose', [box(skin.path, A, -2, 3.49, -11, 2, 5.49, -8, 6, 18)], { pivot: [-1, 7.5, -3] })
  m.addPart('body', [box(skin.path, A, -3, -6.999, -9.5, 3, 4.001, -3.5, 24, 15)], { pivot: [0, 8, -6], rotation: [90, 0, 0] })
  m.addPart('tail', [box(skin.path, A, -2, -2, 8, 2, 7, 13, 30, 0)], { pivot: [-4, 7, 9], rotation: [87, 0, 0] })
  m.addPart('leg_rightFront', [box(skin.path, A, -3, 0, -1, -1, 6, 1, 13, 24, { inflate: 0.001 })], { pivot: [-5, 6.5, 0] })
  m.addPart('leg_leftFront', [box(skin.path, A, 1, 0, -1, 3, 6, 1, 4, 24, { inflate: 0.001 })], { pivot: [-1, 6.5, 0] })
  m.addPart('leg_rightBack', [box(skin.path, A, -3, 0, 6, -1, 6, 8, 13, 24, { inflate: 0.001 })], { pivot: [-5, 6.5, 7] })
  m.addPart('leg_leftBack', [box(skin.path, A, 1, 0, 6, 3, 6, 8, 4, 24, { inflate: 0.001 })], { pivot: [-1, 6.5, 7] })
  return m.finish()
}

function buildRabbit(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const RABBIT_VARIANTS = ['brown', 'white', 'black', 'gold', 'salt', 'white_splotched', 'caerbannog', 'toast']
  const RABBIT_NUM = ['brown', 'white', 'black', 'gold', 'salt', 'white_splotched']
  let variant = normId(o.variant)
  if (/^\d+$/.test(variant)) variant = Number(variant) === 99 ? 'caerbannog' : (RABBIT_NUM[Number(variant)] || 'brown')
  if (!RABBIT_VARIANTS.includes(variant)) variant = 'brown'
  const suffix = isBaby ? '_baby' : ''
  const candidates = [
    'entity/rabbit/rabbit_' + variant + suffix,
    'entity/rabbit/rabbit_' + variant,
    ...(isBaby ? T.rabbitBaby : T.rabbit),
  ]
  if (isBaby) {
    // 26.3 BabyRabbitModel.createBodyLayer (32x32)
    const skin = ctx.tex(candidates, [32, 32])
    const A = skin.size
    m.addPart('body', [box(skin.path, A, -2, 2, -3, 2, 5, 3, 0, 8)], { pivot: [0, 3, 0], rotation: [-30, 0, 0] })
    m.addPart('tail', [box(skin.path, A, -1.5, 2.2268, 2.5823, 1.5, 5.2268, 5.5823, 0, 21)], { pivot: [-0.1, 3.2, 3.6], rotation: [-30, 0, 0] })
    m.addPart('head', [box(skin.path, A, -2.5, 5, -4, 2.5, 9, 0, 0, 0)], { pivot: [0, 6, -1] })
    m.addPart('ears', [
      box(skin.path, A, -2.5, 9, -2, -0.5, 13, -1, 18, 0),
      box(skin.path, A, 0.5, 9, -2, 2.5, 13, -1, 24, 0),
    ], { pivot: [0, 9.5, -1.5] })
    m.addPart('leg_rightFront', [box(skin.path, A, -1.5, 0.0761, -1.6173, -0.5, 3.0761, -0.6173, 14, 8)], { pivot: [-1, 1.5761, -1.1173] })
    m.addPart('leg_leftFront', [box(skin.path, A, 0.5, 0.0761, -1.6173, 1.5, 3.0761, -0.6173, 18, 8)], { pivot: [1, 1.5761, -1.1173] })
    m.addPart('leg_rightBack', [box(skin.path, A, -4, 0, 3.4, -2, 1, 6.4, 0, 17)], { pivot: [-2, 0.5, 3.4], rotation: [180, 45.001, -180] })
    m.addPart('leg_leftBack', [box(skin.path, A, -1.5, 0, 2, 0.5, 1, 5, 10, 17)], { pivot: [0.5, 0.5, 2], rotation: [180, -45, -180] })
    return m.finish()
  }
  // 26.3 AdultRabbitModel.createBodyLayer (64x64)
  const skin = ctx.tex(candidates, [64, 64])
  const A = skin.size
  m.addPart('body', [box(skin.path, A, -4, 1, -5, 4, 7, 5, 0, 0)], { pivot: [0, 1, 4], rotation: [-22.5, 0, 0] })
  m.addPart('tail', [box(skin.path, A, -2, 4.6153, 4.9093, 2, 8.6153, 8.9093, 20, 16)], { pivot: [0, 5.6069, 5.9218], rotation: [-22.5, 0, 0] })
  m.addPart('head', [box(skin.path, A, -2.5, 6.9979, -5.4776, 2.5, 11.9979, -0.4776, 0, 16)], { pivot: [0, 8.9979, -1.4776] })
  m.addPart('ears', [
    box(skin.path, A, -2.5, 11.9979, -2.4776, -0.5, 16.9979, -1.4776, 26, 0),
    box(skin.path, A, 0.5, 11.9979, -2.4776, 2.5, 16.9979, -1.4776, 32, 0),
  ], { pivot: [0, 12.705, -2.3563] })
  m.addPart('leg_rightFront', [box(skin.path, A, -2.9, -0.0908, -2.5257, -0.9, 3.9092, -0.5257, 36, 18)], { pivot: [-2, 2.9092, -1.6257] })
  m.addPart('leg_leftFront', [box(skin.path, A, 1, -0.1291, -2.5333, 3, 3.8709, -0.5333, 44, 18)], { pivot: [2, 2.8709, -1.5333] })
  m.addPart('leg_rightBack', [box(skin.path, A, -4, 0, -1, -2, 1, 5, 20, 24)], { pivot: [-3, 1, 4], rotation: [0, -22.5, 0] })
  m.addPart('leg_leftBack', [box(skin.path, A, 2, 0, -1, 4, 1, 5, 36, 24)], { pivot: [3, 1, 4], rotation: [0, 22.5, 0] })
  return m.finish()
}

// 26.3 LayerDefinitions 精确几何数据（由本机 26.3 客户端 JAR 反编译数据生成，供马科模型使用）
// 每个盒子: [x0,y0,z0,x1,y1,z1,u,v,opts?]；opts.uv 为原始 UV 布局尺寸（根缩放模型）
// 26.3 LayerDefinitions 精确几何数据（由本机 26.3 客户端 JAR 反编译数据生成，供马科模型使用）
// 每个盒子: [x0,y0,z0,x1,y1,z1,u,v,opts?]；opts.uv 为原始 UV 布局尺寸（根缩放模型）
const EQUINE_SPECS = {
  "horse#main": [
    ['right_front_leg', { pivot: [-4.4, 11.0016, -11] }, [
          [-5.5, 0.0126, -13.09, -1.1, 12.1126, -8.69, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['right_hind_leg', { pivot: [-4.4, 11.0016, 7.7] }, [
          [-5.5, 0.0126, 6.6, -1.1, 12.1126, 11, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['head_parts', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [-2.255, 15.4016, -15.4, 2.145, 28.6016, -7.7, 0, 35, { uv: { w: 4, h: 12, d: 7 } }],
        ]],
    ['head', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [-3.3, 28.6016, -15.4, 3.3, 34.1016, -7.7, 0, 13, { uv: { w: 6, h: 5, d: 7 } }],
        ]],
    ['right_ear', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [-2.8039, 33.0027, -8.7989, -0.6061, 36.3005, -7.7011, 19, 16, { uv: { w: 2, h: 3, d: 1 } }],
        ]],
    ['left_ear', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [0.6061, 33.0027, -8.7989, 2.8039, 36.3005, -7.7011, 19, 16, { uv: { w: 2, h: 3, d: 1 } }],
        ]],
    ['mane', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [-1.1, 16.5016, -7.689, 1.1, 34.1016, -5.489, 56, 36, { uv: { w: 2, h: 16, d: 2 } }],
        ]],
    ['upper_mouth', { pivot: [0, 22.0016, -13.2], rotation: [30, 0, 0] }, [
          [-2.2, 28.6016, -20.9, 2.2, 34.1016, -15.4, 0, 25, { uv: { w: 4, h: 5, d: 5 } }],
        ]],
    ['left_hind_leg', { pivot: [4.4, 11.0016, 7.7] }, [
          [1.1, 0.0126, 6.6, 5.5, 12.1126, 11, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
    ['body', { pivot: [0, 14.3016, 5.5] }, [
          [-5.555, 12.0466, -13.255, 5.555, 23.1566, 11.055, 0, 32, { uv: { w: 10, h: 10, d: 22 } }],
        ]],
    ['tail', { pivot: [0, 19.8016, 7.7], rotation: [30, 0, 0] }, [
          [-1.65, 4.4016, 7.7, 1.65, 19.8016, 12.1, 42, 36, { uv: { w: 3, h: 14, d: 4 }, faces: ['west', 'south', 'east', 'north', 'up'] }],
        ]],
    ['left_front_leg', { pivot: [4.4, 11.0016, -11] }, [
          [1.1, 0.0126, -13.09, 5.5, 12.1126, -8.69, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
  ],
  "horse_baby#main": [
    ['right_front_leg', { pivot: [-2.4, 8, -5.4] }, [
          [-3.9, 0, -6.9, -0.9, 9, -3.9, 0, 34],
        ]],
    ['right_hind_leg', { pivot: [-2.4, 8, 5.4] }, [
          [-3.9, 0, 3.9, -0.9, 9, 6.9, 0, 46],
        ]],
    ['left_hind_leg', { pivot: [2.4, 8, 5.4] }, [
          [0.9, 0, 3.9, 3.9, 9, 6.9, 12, 46],
        ]],
    ['head_parts', { pivot: [0, 14, -6], rotation: [35.002, 0, 0] }, [
          [-2, 12, -8, 2, 20, -4, 30, 0],
        ]],
    ['head', { pivot: [0, 18.7878, -9.713], rotation: [35.002, 0, 0] }, [
          [-3, 18.7362, -16.418, 3, 22.7362, -7.418, 0, 0],
        ]],
    ['right_ear', { pivot: [-2, 23.2114, -10.8024], rotation: [34.074, -8.538, 12.379] }, [
          [-3, 22.7114, -11.3024, -1, 25.7114, -10.3024, 0, 0],
        ]],
    ['left_ear', { pivot: [2, 23.3835, -10.5566], rotation: [34.074, 8.538, -12.379] }, [
          [1, 22.8835, -11.3566, 3, 25.8835, -10.3566, 0, 4],
        ]],
    ['body', { pivot: [0, 11.5, 0] }, [
          [-4, 8, -7, 4, 15, 7, 0, 13],
        ]],
    ['tail', { pivot: [0, 12.5, 7], rotation: [-42.502, 0, 0] }, [
          [-1.5, 11, 6, 1.5, 14, 14, 24, 34, { faces: ['west', 'south', 'east', 'up', 'down'] }],
        ]],
    ['left_front_leg', { pivot: [2.4, 8, -5.4] }, [
          [0.9, 0, -6.9, 3.9, 9, -3.9, 12, 34],
        ]],
  ],
  "donkey#main": [
    ['right_front_leg', { pivot: [-3.48, 8.6979, -8.7] }, [
          [-4.35, 0.0066, -10.353, -0.87, 9.5766, -6.873, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['right_hind_leg', { pivot: [-3.48, 8.6979, 6.09] }, [
          [-4.35, 0.0066, 5.22, -0.87, 9.5766, 8.7, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['head_parts', { pivot: [0, 17.3979, -10.44], rotation: [30, 0, 0] }, [
          [-1.7835, 12.1779, -12.18, 1.6965, 22.6179, -6.09, 0, 35, { uv: { w: 4, h: 12, d: 7 } }],
        ]],
    ['head', { pivot: [0, 17.3979, -10.44], rotation: [30, 0, 0] }, [
          [-2.61, 22.6179, -12.18, 2.61, 26.9679, -6.09, 0, 13, { uv: { w: 6, h: 5, d: 7 } }],
        ]],
    ['right_ear', { pivot: [-1.0875, 26.6723, -11.7762], rotation: [44.148, -7.435, 13.064] }, [
          [-1.9575, 26.6723, -11.7762, -0.2175, 32.7623, -10.9062, 0, 12, { uv: { w: 2, h: 7, d: 1 } }],
        ]],
    ['left_ear', { pivot: [1.0875, 26.6723, -11.7762], rotation: [44.148, 7.436, -13.064] }, [
          [0.2175, 26.6723, -11.7762, 1.9575, 32.7623, -10.9062, 0, 12, { uv: { w: 2, h: 7, d: 1 } }],
        ]],
    ['upper_mouth', { pivot: [0, 17.3979, -10.44], rotation: [30, 0, 0] }, [
          [-1.74, 22.6179, -16.53, 1.74, 26.9679, -12.18, 0, 25, { uv: { w: 4, h: 5, d: 5 } }],
        ]],
    ['left_hind_leg', { pivot: [3.48, 8.6979, 6.09] }, [
          [0.87, 0.0066, 5.22, 4.35, 9.5766, 8.7, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
    ['body', { pivot: [0, 11.3079, 4.35] }, [
          [-4.3935, 9.5244, -10.4835, 4.3935, 18.3114, 8.7435, 0, 32, { uv: { w: 10, h: 10, d: 22 } }],
        ]],
    ['right_chest', { pivot: [-5.22, 18.2679, 4.35], rotation: [180, -90, -180] }, [
          [-8.7, 11.3079, 2.61, -1.74, 18.2679, 5.22, 26, 21, { uv: { w: 8, h: 8, d: 3 } }],
        ]],
    ['tail', { pivot: [0, 15.6579, 6.09], rotation: [30, 0, 0] }, [
          [-1.305, 3.4779, 6.09, 1.305, 15.6579, 9.57, 42, 36, { uv: { w: 3, h: 14, d: 4 }, faces: ['west', 'south', 'east', 'north', 'up'] }],
        ]],
    ['left_chest', { pivot: [5.22, 18.2679, 4.35], rotation: [180, 90, -180] }, [
          [1.74, 11.3079, 2.61, 8.7, 18.2679, 5.22, 26, 21, { uv: { w: 8, h: 8, d: 3 } }],
        ]],
    ['left_front_leg', { pivot: [3.48, 8.6979, -8.7] }, [
          [0.87, 0.0066, -10.353, 4.35, 9.5766, -6.873, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
  ],
  "donkey_baby#main": [
    ['body', { pivot: [1, 10, 0] }, [
          [-4, 7, -7, 4, 13, 7, 0, 13],
        ]],
    ['right_front_leg', { pivot: [-1.4, 6.5, -5.4] }, [
          [-3.9, 0, -6.9, -0.9, 8, -3.9, 0, 33],
        ]],
    ['right_hind_leg', { pivot: [-1.4, 6.5, 5.4] }, [
          [-3.9, 0, 3.9, -0.9, 8, 6.9, 0, 44],
        ]],
    ['tail_r1', { pivot: [1, 11.5, 6.5], rotation: [-42.502, 0, 0] }, [
          [-1.5, 9.5, 6, 1.5, 12.5, 14, 24, 33, { faces: ['west', 'south', 'east', 'up', 'down'] }],
        ]],
    ['left_hind_leg', { pivot: [3.25, 6.5, 5.25] }, [
          [0.75, 0, 3.75, 3.75, 8, 6.75, 12, 44],
        ]],
    ['head_r1', { pivot: [1, 19, -7], rotation: [22.5, 0, 0] }, [
          [-3, 18.6, -15.4, 3, 22.6, -6.4, 0, 0],
        ]],
    ['right_ear', { pivot: [-1, 21.5, -9], rotation: [27.502, 0, 27.502] }, [
          [-3, 21, -9.3, -1, 28, -8.3, 22, 0, { mirror: true }],
        ]],
    ['left_ear', { pivot: [3, 21.5, -9], rotation: [27.502, 0, -27.502] }, [
          [1, 21, -9.3, 3, 28, -8.3, 0, 0],
        ]],
    ['neck_r1', { pivot: [1, 13, -5], rotation: [22.5, 0, 0] }, [
          [-2, 11, -8, 2, 19, -4, 30, 9],
        ]],
    ['left_front_leg', { pivot: [3.4, 6.5, -5.3] }, [
          [0.9, 0, -6.8, 3.9, 8, -3.8, 12, 33],
        ]],
  ],
  "mule#main": [
    ['right_front_leg', { pivot: [-3.68, 9.1987, -9.2] }, [
          [-4.6, 0.0079, -10.948, -0.92, 10.1279, -7.268, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['right_hind_leg', { pivot: [-3.68, 9.1987, 6.44] }, [
          [-4.6, 0.0079, 5.52, -0.92, 10.1279, 9.2, 48, 21, { uv: { w: 4, h: 11, d: 4 } }],
        ]],
    ['head_parts', { pivot: [0, 18.3987, -11.04], rotation: [30, 0, 0] }, [
          [-1.886, 12.8787, -12.88, 1.794, 23.9187, -6.44, 0, 35, { uv: { w: 4, h: 12, d: 7 } }],
        ]],
    ['head', { pivot: [0, 18.3987, -11.04], rotation: [30, 0, 0] }, [
          [-2.76, 23.9187, -12.88, 2.76, 28.5187, -6.44, 0, 13, { uv: { w: 6, h: 5, d: 7 } }],
        ]],
    ['right_ear', { pivot: [-1.15, 28.2062, -12.453], rotation: [44.148, -7.435, 13.064] }, [
          [-2.07, 28.2062, -12.453, -0.23, 34.6462, -11.533, 0, 12, { uv: { w: 2, h: 7, d: 1 } }],
        ]],
    ['left_ear', { pivot: [1.15, 28.2062, -12.453], rotation: [44.148, 7.436, -13.064] }, [
          [0.23, 28.2062, -12.453, 2.07, 34.6462, -11.533, 0, 12, { uv: { w: 2, h: 7, d: 1 } }],
        ]],
    ['upper_mouth', { pivot: [0, 18.3987, -11.04], rotation: [30, 0, 0] }, [
          [-1.84, 23.9187, -17.48, 1.84, 28.5187, -12.88, 0, 25, { uv: { w: 4, h: 5, d: 5 } }],
        ]],
    ['left_hind_leg', { pivot: [3.68, 9.1987, 6.44] }, [
          [0.92, 0.0079, 5.52, 4.6, 10.1279, 9.2, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
    ['body', { pivot: [0, 11.9587, 4.6] }, [
          [-4.646, 10.0727, -11.086, 4.646, 19.3647, 9.246, 0, 32, { uv: { w: 10, h: 10, d: 22 } }],
        ]],
    ['right_chest', { pivot: [-5.52, 19.3187, 4.6], rotation: [180, -90, -180] }, [
          [-9.2, 11.9587, 2.76, -1.84, 19.3187, 5.52, 26, 21, { uv: { w: 8, h: 8, d: 3 } }],
        ]],
    ['tail', { pivot: [0, 16.5587, 6.44], rotation: [30, 0, 0] }, [
          [-1.38, 3.6787, 6.44, 1.38, 16.5587, 10.12, 42, 36, { uv: { w: 3, h: 14, d: 4 }, faces: ['west', 'south', 'east', 'north', 'up'] }],
        ]],
    ['left_chest', { pivot: [5.52, 19.3187, 4.6], rotation: [180, 90, -180] }, [
          [1.84, 11.9587, 2.76, 9.2, 19.3187, 5.52, 26, 21, { uv: { w: 8, h: 8, d: 3 } }],
        ]],
    ['left_front_leg', { pivot: [3.68, 9.1987, -9.2] }, [
          [0.92, 0.0079, -10.948, 4.6, 10.1279, -7.268, 48, 21, { uv: { w: 4, h: 11, d: 4 }, mirror: true }],
        ]],
  ],
  "mule_baby#main": [
    ['body', { pivot: [1, 10, 0] }, [
          [-4, 7, -7, 4, 13, 7, 0, 13],
        ]],
    ['right_front_leg', { pivot: [-1.4, 6.5, -5.4] }, [
          [-3.9, 0, -6.9, -0.9, 8, -3.9, 0, 33],
        ]],
    ['right_hind_leg', { pivot: [-1.4, 6.5, 5.4] }, [
          [-3.9, 0, 3.9, -0.9, 8, 6.9, 0, 44],
        ]],
    ['tail_r1', { pivot: [1, 11.5, 6.5], rotation: [-42.502, 0, 0] }, [
          [-1.5, 9.5, 6, 1.5, 12.5, 14, 24, 33, { faces: ['west', 'south', 'east', 'up', 'down'] }],
        ]],
    ['left_hind_leg', { pivot: [3.25, 6.5, 5.25] }, [
          [0.75, 0, 3.75, 3.75, 8, 6.75, 12, 44],
        ]],
    ['head_r1', { pivot: [1, 19, -7], rotation: [22.5, 0, 0] }, [
          [-3, 18.6, -15.4, 3, 22.6, -6.4, 0, 0],
        ]],
    ['right_ear', { pivot: [-1, 21.5, -9], rotation: [27.502, 0, 27.502] }, [
          [-3, 21, -9.3, -1, 28, -8.3, 22, 0, { mirror: true }],
        ]],
    ['left_ear', { pivot: [3, 21.5, -9], rotation: [27.502, 0, -27.502] }, [
          [1, 21, -9.3, 3, 28, -8.3, 0, 0],
        ]],
    ['neck_r1', { pivot: [1, 13, -5], rotation: [22.5, 0, 0] }, [
          [-2, 11, -8, 2, 19, -4, 30, 9],
        ]],
    ['left_front_leg', { pivot: [3.4, 6.5, -5.3] }, [
          [0.9, 0, -6.8, 3.9, 8, -3.8, 12, 33],
        ]],
  ],
  "skeleton_horse#main": [
    ['right_front_leg', { pivot: [-4, 10, -10] }, [
          [-5, 0.01, -11.9, -1, 11.01, -7.9, 48, 21],
        ]],
    ['right_hind_leg', { pivot: [-4, 10, 7] }, [
          [-5, 0.01, 6, -1, 11.01, 10, 48, 21],
        ]],
    ['head_parts', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-2.05, 14, -14, 1.95, 26, -7, 0, 35, { faces: ['west', 'east', 'north'] }],
        ]],
    ['head', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-3, 26, -14, 3, 31, -7, 0, 13],
        ]],
    ['mane', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-1, 15, -6.99, 1, 31, -4.99, 56, 36, { faces: ['west', 'east'] }],
        ]],
    ['upper_mouth', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-2, 26, -19, 2, 31, -14, 0, 25],
        ]],
    ['left_hind_leg', { pivot: [4, 10, 7] }, [
          [1, 0.01, 6, 5, 11.01, 10, 48, 21, { mirror: true }],
        ]],
    ['body', { pivot: [0, 13, 5] }, [
          [-5.05, 10.95, -12.05, 5.05, 21.05, 10.05, 0, 32, { uv: { w: 10, h: 10, d: 22 } }],
        ]],
    ['left_front_leg', { pivot: [4, 10, -10] }, [
          [1, 0.01, -11.9, 5, 11.01, -7.9, 48, 21, { mirror: true }],
        ]],
  ],
  "skeleton_horse_baby#main": [
    ['right_front_leg', { pivot: [-2.4, 8, -5.4] }, [
          [-3.9, 0, -6.9, -0.9, 9, -3.9, 0, 34],
        ]],
    ['right_hind_leg', { pivot: [-2.4, 8, 5.4] }, [
          [-3.9, 0, 3.9, -0.9, 9, 6.9, 0, 46],
        ]],
    ['left_hind_leg', { pivot: [2.4, 8, 5.4] }, [
          [0.9, 0, 3.9, 3.9, 9, 6.9, 12, 46],
        ]],
    ['head_parts', { pivot: [0, 14, -6], rotation: [35.002, 0, 0] }, [
          [-2, 12, -8, 2, 20, -4, 30, 0, { faces: ['west', 'east', 'north'] }],
        ]],
    ['head', { pivot: [0, 18.7878, -9.713], rotation: [35.002, 0, 0] }, [
          [-3, 18.7362, -16.418, 3, 22.7362, -7.418, 0, 0],
        ]],
    ['body', { pivot: [0, 11.5, 0] }, [
          [-4, 8, -7, 4, 15, 7, 0, 13],
        ]],
    ['left_front_leg', { pivot: [2.4, 8, -5.4] }, [
          [0.9, 0, -6.9, 3.9, 9, -3.9, 12, 34],
        ]],
  ],
  "zombie_horse#main": [
    ['right_front_leg', { pivot: [-4, 10, -10] }, [
          [-5, 0.01, -11.9, -1, 11.01, -7.9, 48, 21],
        ]],
    ['right_hind_leg', { pivot: [-4, 10, 7] }, [
          [-5, 0.01, 6, -1, 11.01, 10, 48, 21],
        ]],
    ['head_parts', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-2.05, 14, -14, 1.95, 26, -7, 0, 35],
        ]],
    ['head', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-3, 26, -14, 3, 31, -7, 0, 13],
        ]],
    ['right_ear', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-2.549, 30.001, -7.999, -0.551, 32.999, -7.001, 19, 16, { uv: { w: 2, h: 3, d: 1 } }],
        ]],
    ['left_ear', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [0.551, 30.001, -7.999, 2.549, 32.999, -7.001, 19, 16, { uv: { w: 2, h: 3, d: 1 } }],
        ]],
    ['mane', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-1, 15, -6.99, 1, 31, -4.99, 56, 36, { faces: ['west', 'south', 'east', 'up'] }],
        ]],
    ['upper_mouth', { pivot: [0, 20, -12], rotation: [30, 0, 0] }, [
          [-2, 26, -19, 2, 31, -14, 0, 25],
        ]],
    ['left_hind_leg', { pivot: [4, 10, 7] }, [
          [1, 0.01, 6, 5, 11.01, 10, 48, 21, { mirror: true }],
        ]],
    ['body', { pivot: [0, 13, 5] }, [
          [-5.05, 10.95, -12.05, 5.05, 21.05, 10.05, 0, 32, { uv: { w: 10, h: 10, d: 22 } }],
        ]],
    ['tail', { pivot: [0, 18, 7], rotation: [30, 0, 0] }, [
          [-1.5, 4, 7, 1.5, 18, 11, 42, 36, { faces: ['west', 'south', 'east', 'north', 'up'] }],
        ]],
    ['left_front_leg', { pivot: [4, 10, -10] }, [
          [1, 0.01, -11.9, 5, 11.01, -7.9, 48, 21, { mirror: true }],
        ]],
  ],
  "zombie_horse_baby#main": [
    ['right_front_leg', { pivot: [-2.4, 8, -5.4] }, [
          [-3.9, 0, -6.9, -0.9, 9, -3.9, 0, 34],
        ]],
    ['right_hind_leg', { pivot: [-2.4, 8, 5.4] }, [
          [-3.9, 0, 3.9, -0.9, 9, 6.9, 0, 46],
        ]],
    ['left_hind_leg', { pivot: [2.4, 8, 5.4] }, [
          [0.9, 0, 3.9, 3.9, 9, 6.9, 12, 46],
        ]],
    ['head_parts', { pivot: [0, 14, -6], rotation: [35.002, 0, 0] }, [
          [-2, 12, -8, 2, 20, -4, 30, 0],
        ]],
    ['head', { pivot: [0, 18.7878, -9.713], rotation: [35.002, 0, 0] }, [
          [-3, 18.7362, -16.418, 3, 22.7362, -7.418, 0, 0],
        ]],
    ['right_ear', { pivot: [-2, 23.2114, -10.8024], rotation: [34.074, -8.538, 12.379] }, [
          [-3, 22.7114, -11.3024, -1, 25.7114, -10.3024, 0, 0],
        ]],
    ['left_ear', { pivot: [2, 23.3835, -10.5566], rotation: [34.074, 8.538, -12.379] }, [
          [1, 22.8835, -11.3566, 3, 25.8835, -10.3566, 0, 4],
        ]],
    ['body', { pivot: [0, 11.5, 0] }, [
          [-4, 8, -7, 4, 15, 7, 0, 13],
        ]],
    ['tail', { pivot: [0, 12.5, 7], rotation: [-42.502, 0, 0] }, [
          [-1.5, 11, 6, 1.5, 14, 14, 24, 34, { faces: ['west', 'south', 'east', 'up', 'down'] }],
        ]],
    ['left_front_leg', { pivot: [2.4, 8, -5.4] }, [
          [0.9, 0, -6.9, 3.9, 9, -3.9, 12, 34],
        ]],
  ],
}

const EQUINE_NAME_MAP = {
  head_parts: 'neck', head_r1: 'head', neck_r1: 'neck', tail_r1: 'tail',
  right_front_leg: 'leg_rightFront', left_front_leg: 'leg_leftFront',
  right_hind_leg: 'leg_rightBack', left_hind_leg: 'leg_leftBack',
}

/** 按 26.3 LayerDefinitions 精确几何装配马科模型（含根缩放与原始 UV 布局）。 */
function addEquineParts(m, skin, key) {
  const parts = EQUINE_SPECS[key]
  if (!parts) throw new Error('missing equine spec ' + key)
  for (const [name, meta, boxes] of parts) {
    m.addPart(EQUINE_NAME_MAP[name] || name,
      boxes.map(b => box(skin.path, skin.size, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8] || {})),
      meta)
  }
}

function buildHorse(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const HORSE_COLORS = ['white', 'creamy', 'chestnut', 'brown', 'black', 'gray', 'darkbrown']
  let variant = normId(o.variant)
  if (/^\d+$/.test(variant)) variant = HORSE_COLORS[Number(variant)] || 'brown'
  if (!HORSE_COLORS.includes(variant)) variant = 'brown'
  const suffix = isBaby ? '_baby' : ''
  const skin = ctx.tex([
    'entity/horse/horse_' + variant + suffix,
    'entity/horse/horse_' + variant,
    ...(isBaby ? T.horseBaby : T.horse),
  ], [64, 64])
  // 26.3 AbstractEquineModel（根缩放 1.1）与 BabyHorseModel（独立幼体几何）
  addEquineParts(m, skin, isBaby ? 'horse_baby#main' : 'horse#main')
  return m.finish()
}

function buildHorseFamily(id, ctx, o, tex, opts = {}) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const BABY_TEX = {
    donkey: ['entity/horse/donkey_baby', 'entity/horse/donkey'],
    mule: ['entity/horse/mule_baby', 'entity/horse/mule'],
    skeleton_horse: ['entity/horse/horse_skeleton_baby', 'entity/horse/horse_skeleton'],
    zombie_horse: ['entity/horse/horse_zombie_baby', 'entity/horse/horse_zombie'],
  }
  const candidates = isBaby && BABY_TEX[id] ? [...BABY_TEX[id], ...tex] : tex
  const skin = ctx.tex(candidates, [64, 64])
  addEquineParts(m, skin, id + (isBaby ? '_baby' : '') + '#main')
  return m.finish()
}

function buildLlama(id, ctx, o, tex, opts = {}) {
  const { decor = false } = opts
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  let texCandidates = tex
  if (id === 'llama' || id === 'trader_llama') {
    const LLAMA_VARIANTS = ['brown', 'creamy', 'gray', 'white']
    let variant = normId(o.variant)
    if (/^\d+$/.test(variant)) variant = LLAMA_VARIANTS[Number(variant)] || 'brown'
    if (!LLAMA_VARIANTS.includes(variant)) variant = 'brown'
    texCandidates = [
      `entity/llama/llama_${variant}${isBaby ? '_baby' : ''}`,
      `entity/llama/llama_${variant}`,
      ...tex,
    ]
  }
  const skin = ctx.tex(texCandidates, [128, 64])
  const babyLayer = isBaby && skin.path.endsWith('_baby')
  const base = babyLayer ? 'llama_baby' : 'llama'
  const skip = ['left_chest', 'right_chest']
  addLayerParts(m, skin, base + '#main', { skip, rename: MOB_LEG_RENAME })
  if (decor) {
    const dec = ctx.tex([
      ...(babyLayer ? ['entity/equipment/llama_body/trader_llama_baby'] : []),
      ...T.traderLlamaDecor,
    ], [128, 64])
    const rename = { head: 'decor_head', body: 'decor' }
    for (const leg of Object.keys(MOB_LEG_RENAME)) rename[leg] = 'decor_' + leg
    addLayerParts(m, dec, base + '#decor', { skip, rename })
  }
  return isBaby && !babyLayer ? scaleModel(m.finish(), 0.5) : m.finish()
}

function buildCamel(id, ctx, o) {
  if (id === 'camel_husk') {
    const m = makeModel(id)
    addLayerParts(m, ctx.tex('entity/camel/camel_husk', [128, 128]), 'camel#main', { rename: MOB_LEG_RENAME })
    return m.finish()
  }
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.camelBaby : T.camel, [128, 128])
  return finishAgeLayer(m, skin, isBaby)
}

function buildGoat(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const skin = ctx.tex(isBaby ? T.goatBaby : T.goat, [64, 64])
  return finishAgeLayer(makeModel(id), skin, isBaby)
}

function buildPanda(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const PANDA_VARIANTS = ['brown', 'aggressive', 'lazy', 'playful', 'weak', 'worried']
  let variant = normId(o.variant)
  if (variant === 'normal' || variant === 'panda') variant = ''
  if (!PANDA_VARIANTS.includes(variant)) variant = ''
  let candidates
  if (isBaby) {
    candidates = variant
      ? [`entity/panda/${variant}_panda_baby`, 'entity/panda/panda_baby', ...T.pandaBaby]
      : [...T.pandaBaby]
  } else {
    candidates = variant
      ? [`entity/panda/panda_${variant}`, 'entity/panda/panda', ...T.panda]
      : [...T.panda]
  }
  const skin = ctx.tex(candidates, [128, 128])
  return finishAgeLayer(m, skin, isBaby)
}

function buildPolarBear(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.polarBearBaby : T.polarBear, [64, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildBee(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.beeBaby : T.bee, [64, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildBat(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.bat, [64, 32])
  addLayerParts(m, skin, 'bat#main')
  return m.finish()
}

function buildParrot(id, ctx, o) {
  const m = makeModel(id)
  const PARROT_VARIANTS = ['red_blue', 'blue', 'green', 'yellow_blue', 'grey']
  let variant = normId(o.variant)
  if (/^\d+$/.test(variant)) variant = PARROT_VARIANTS[Number(variant)] || 'red_blue'
  if (!PARROT_VARIANTS.includes(variant)) variant = 'red_blue'
  const skin = ctx.tex([`entity/parrot/parrot_${variant}`, ...T.parrot], [32, 32])
  addLayerParts(m, skin, 'parrot#main')
  return m.finish()
}

function buildTurtle(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.turtleBaby : T.turtle, [64, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildDolphin(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.dolphinBaby : T.dolphin, [64, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildSquid(id, ctx, o, tex, opts = {}) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const glow = Boolean(opts.glow)
  const candidates = isBaby
    ? [glow ? 'entity/squid/glow_squid_baby' : 'entity/squid/squid_baby', ...tex]
    : tex
  const skin = ctx.tex(candidates, [64, 32])
  const babySkin = isBaby && skin.path === candidates[0]
  const A = babySkin ? [32, 32] : [64, 32]
  const radius = babySkin ? 3 : 5
  const length = babySkin ? 6 : 18
  const half = babySkin ? 4 : 6
  const bottom = babySkin ? 6 : 17
  m.addPart('head', [box(skin.path, A, -half, bottom, -half, half, babySkin ? 16 : 33, half, 0, 0,
    { inflate: babySkin ? 0 : 0.02 })], { pivot: [0, babySkin ? 11 : 25, 0], emissive: glow })
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2
    const x = Math.cos(a) * radius
    const z = Math.sin(a) * radius
    m.addPart('tentacle' + i, [
      box(skin.path, A, x - 1, 0, z - 1, x + 1, length, z + 1,
        babySkin ? 0 : 48, babySkin ? 18 : 0, { emissive: glow }),
    ], { pivot: [x, babySkin ? 5.5 : 18, z], rotation: [0, 90 - 45 * i, 0], emissive: glow })
  }
  const res = m.finish()
  return isBaby && !babySkin ? scaleModel(res, 0.5) : res
}

function buildFish(id, ctx, tex, defaultLayer = id) {
  const m = makeModel(id)
  const skin = ctx.tex(tex, [32, 32])
  const layer = id === 'tropical_fish' && skin.path.endsWith('tropical_b') ? 'tropical_fish_large' : defaultLayer
  addLayerParts(m, skin, layer + '#main')
  return m.finish()
}

function buildTadpole(id, ctx, o) {
  const m = makeModel(id)
  addLayerParts(m, ctx.tex(T.tadpole, [16, 16]), 'tadpole#main')
  return m.finish()
}

function buildNautilus(id, ctx, o) {
  const m = makeModel(id)
  if (id === 'zombie_nautilus') {
    const coral = normId(o.variant) === 'warm'
    const texture = 'entity/nautilus/zombie_nautilus' + (coral ? '_coral' : '')
    const skin = ctx.tex(texture, [128, 128])
    addLayerParts(m, skin, coral ? 'zombie_nautilus_coral#main' : 'nautilus#main')
    return m.finish()
  }
  const skin = ctx.tex(o.isBaby ? ['entity/nautilus/nautilus_baby', ...T.nautilus] : T.nautilus, [128, 128])
  return finishAgeLayer(m, skin, o.isBaby)
}

function buildAxolotl(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const AXOLOTL_VARIANTS = ['lucy', 'wild', 'cyan', 'gold', 'blue']
  let variant = normId(o.variant)
  if (variant === 'pink' || variant === '') variant = 'lucy'
  if (!AXOLOTL_VARIANTS.includes(variant)) variant = 'lucy'
  const suffix = isBaby ? '_baby' : ''
  const skin = ctx.tex([
    `entity/axolotl/axolotl_${variant}${suffix}`,
    `entity/axolotl/axolotl_${variant}`,
    ...(isBaby ? T.axolotlBaby : T.axolotl),
  ], [64, 64])
  return finishAgeLayer(m, skin, isBaby)
}

function buildFrog(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const variant = normId(o.variant)
  const candidates = variant === 'cold' ? T.frogCold : variant === 'warm' ? T.frogWarm : (isBaby ? T.frogBaby : T.frog)
  const skin = ctx.tex(candidates, [64, 64])
  addLayerParts(m, skin, 'frog#main')
  return isBaby ? scaleModel(m.finish(), 0.5) : m.finish()
}

function buildAllay(id, ctx, o) {
  const m = makeModel(id)
  const skin = ctx.tex(T.allay, [32, 32])
  // 26.3 AllayModel：头 5³@(0,0)、身 3×4×2@(0,10)+外扩 3×5×2@(0,16)、臂 1×4×2@(23,0)/(23,6)、薄翼 0×5×8@(16,14)
  addLayerParts(m, skin, 'allay#main', { rename: MOB_ARM_RENAME })
  return m.finish()
}

function buildSniffer(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.snifferBaby : T.sniffer, [128, 128])
  return finishAgeLayer(m, skin, isBaby, { rename: { ...MOB_LEG_RENAME, right_mid_leg: 'leg_rightMiddle', left_mid_leg: 'leg_leftMiddle' } })
}

function buildArmadillo(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const m = makeModel(id)
  const skin = ctx.tex(isBaby ? T.armadilloBaby : T.armadillo, [64, 64])
  return finishAgeLayer(m, skin, isBaby, { skip: ['cube'], rename: { ...MOB_LEG_RENAME, head_cube: 'head' } })
}

function buildStrider(id, ctx, o) {
  const isBaby = Boolean(o.isBaby)
  const cold = normId(o.variant) === 'cold'
  const m = makeModel(id)
  const skin = ctx.tex(
    isBaby
      ? (cold ? ['entity/strider/strider_cold_baby', ...T.striderBaby] : T.striderBaby)
      : (cold ? T.striderCold : T.strider),
    [64, 64],
  )
  // 26.3 AdultStriderModel / BabyStriderModel：身 16³@(0,0)、双长腿 4×16×4、侧向毛须薄板
  addLayerParts(m, skin, isBaby ? 'strider_baby#main' : 'strider#main')
  return m.finish()
}

// ---------------------------------------------------------------------------
// 构建器注册表（id -> (ctx, options) => model）
// ---------------------------------------------------------------------------

// 静态贴图尺寸表（仅宽高，来自 26.3 客户端贴图；不再包含任何不透明区域/重定位数据）
const TEX_SIZES = {
"entity/allay/allay": [32, 32],
  "entity/armadillo/armadillo": [64, 64],
  "entity/armadillo/armadillo_baby": [64, 64],
  "entity/axolotl/axolotl_blue": [64, 64],
  "entity/axolotl/axolotl_blue_baby": [32, 32],
  "entity/axolotl/axolotl_cyan": [64, 64],
  "entity/axolotl/axolotl_cyan_baby": [32, 32],
  "entity/axolotl/axolotl_gold": [64, 64],
  "entity/axolotl/axolotl_gold_baby": [32, 32],
  "entity/axolotl/axolotl_lucy": [64, 64],
  "entity/axolotl/axolotl_lucy_baby": [32, 32],
  "entity/axolotl/axolotl_wild": [64, 64],
  "entity/axolotl/axolotl_wild_baby": [32, 32],
  "entity/bat/bat": [32, 32],
  "entity/bear/polarbear": [128, 64],
  "entity/bear/polarbear_baby": [64, 64],
  "entity/bee/bee": [64, 64],
  "entity/bee/bee_baby": [32, 32],
  "entity/blaze/blaze": [64, 32],
  "entity/breeze/breeze": [32, 32],
  "entity/breeze/breeze_wind": [128, 128],
  "entity/camel/camel": [128, 128],
  "entity/camel/camel_baby": [64, 64],
  "entity/cat/cat_all_black": [64, 32],
  "entity/cat/cat_all_black_baby": [32, 32],
  "entity/cat/cat_black": [64, 32],
  "entity/cat/cat_black_baby": [32, 32],
  "entity/cat/cat_british_shorthair": [64, 32],
  "entity/cat/cat_british_shorthair_baby": [32, 32],
  "entity/cat/cat_calico": [64, 32],
  "entity/cat/cat_calico_baby": [32, 32],
  "entity/cat/cat_collar": [64, 32],
  "entity/cat/cat_collar_baby": [32, 32],
  "entity/cat/cat_jellie": [64, 32],
  "entity/cat/cat_jellie_baby": [32, 32],
  "entity/cat/cat_persian": [64, 32],
  "entity/cat/cat_persian_baby": [32, 32],
  "entity/cat/cat_ragdoll": [64, 32],
  "entity/cat/cat_ragdoll_baby": [32, 32],
  "entity/cat/cat_red": [64, 32],
  "entity/cat/cat_red_baby": [32, 32],
  "entity/cat/cat_siamese": [64, 32],
  "entity/cat/cat_siamese_baby": [32, 32],
  "entity/cat/cat_tabby": [64, 32],
  "entity/cat/cat_tabby_baby": [32, 32],
  "entity/cat/cat_white": [64, 32],
  "entity/cat/cat_white_baby": [32, 32],
  "entity/cat/ocelot": [64, 32],
  "entity/cat/ocelot_baby": [32, 32],
  "entity/chicken/chicken_cold": [64, 32],
  "entity/chicken/chicken_cold_baby": [16, 16],
  "entity/chicken/chicken_temperate": [64, 32],
  "entity/chicken/chicken_temperate_baby": [16, 16],
  "entity/chicken/chicken_warm": [64, 32],
  "entity/chicken/chicken_warm_baby": [16, 16],
  "entity/copper_golem/copper_golem": [64, 64],
  "entity/copper_golem/copper_golem_eyes": [64, 64],
  "entity/cow/cow_cold": [64, 64],
  "entity/cow/cow_cold_baby": [64, 64],
  "entity/cow/cow_temperate": [64, 64],
  "entity/cow/cow_temperate_baby": [64, 64],
  "entity/cow/cow_warm": [64, 64],
  "entity/cow/cow_warm_baby": [64, 64],
  "entity/cow/mooshroom_brown": [64, 64],
  "entity/cow/mooshroom_brown_baby": [64, 64],
  "entity/cow/mooshroom_red": [64, 64],
  "entity/cow/mooshroom_red_baby": [64, 64],
  "entity/creaking/creaking": [64, 64],
  "entity/creaking/creaking_eyes": [64, 64],
  "entity/creeper/creeper": [64, 32],
  "entity/creeper/creeper_armor": [64, 32],
  "entity/dolphin/dolphin": [64, 64],
  "entity/dolphin/dolphin_baby": [64, 64],
  "entity/enderdragon/dragon": [256, 256],
  "entity/enderdragon/dragon_eyes": [256, 256],
  "entity/enderman/enderman": [64, 32],
  "entity/enderman/enderman_eyes": [64, 32],
  "entity/endermite/endermite": [64, 32],
  "entity/equipment/llama_body/trader_llama": [128, 64],
  "entity/equipment/llama_body/trader_llama_baby": [64, 64],
  "entity/fish/cod": [32, 32],
  "entity/fish/pufferfish": [32, 32],
  "entity/fish/salmon": [32, 32],
  "entity/fish/tropical_a": [32, 32],
  "entity/fish/tropical_b": [32, 32],
  "entity/fox/fox": [48, 32],
  "entity/fox/fox_baby": [32, 32],
  "entity/fox/fox_sleep": [48, 32],
  "entity/fox/fox_sleep_baby": [32, 32],
  "entity/fox/fox_snow": [48, 32],
  "entity/fox/fox_snow_baby": [32, 32],
  "entity/frog/frog_cold": [48, 48],
  "entity/frog/frog_temperate": [48, 48],
  "entity/frog/frog_warm": [48, 48],
  "entity/ghast/ghast": [128, 64],
  "entity/ghast/happy_ghast": [128, 128],
  "entity/ghast/happy_ghast_baby": [64, 64],
  "entity/goat/goat": [64, 64],
  "entity/goat/goat_baby": [64, 64],
  "entity/guardian/guardian": [64, 64],
  "entity/guardian/guardian_elder": [64, 64],
  "entity/hoglin/hoglin": [128, 64],
  "entity/hoglin/hoglin_baby": [64, 64],
  "entity/hoglin/zoglin": [128, 64],
  "entity/hoglin/zoglin_baby": [64, 64],
  "entity/horse/donkey": [64, 64],
  "entity/horse/horse_black": [64, 64],
  "entity/horse/horse_black_baby": [64, 64],
  "entity/horse/horse_brown": [64, 64],
  "entity/horse/horse_brown_baby": [64, 64],
  "entity/horse/horse_chestnut": [64, 64],
  "entity/horse/horse_chestnut_baby": [64, 64],
  "entity/horse/horse_creamy": [64, 64],
  "entity/horse/horse_creamy_baby": [64, 64],
  "entity/horse/horse_darkbrown": [64, 64],
  "entity/horse/horse_darkbrown_baby": [64, 64],
  "entity/horse/horse_gray": [64, 64],
  "entity/horse/horse_gray_baby": [64, 64],
  "entity/horse/horse_skeleton": [64, 64],
  "entity/horse/horse_white": [64, 64],
  "entity/horse/horse_white_baby": [64, 64],
  "entity/horse/horse_zombie": [64, 64],
  "entity/horse/mule": [64, 64],
  "entity/illager/evoker": [64, 64],
  "entity/illager/illusioner": [64, 64],
  "entity/illager/pillager": [64, 64],
  "entity/illager/ravager": [128, 128],
  "entity/illager/vex": [32, 32],
  "entity/illager/vindicator": [64, 64],
  "entity/iron_golem/iron_golem": [128, 128],
  "entity/llama/llama_brown": [128, 64],
  "entity/llama/llama_brown_baby": [64, 64],
  "entity/llama/llama_creamy": [128, 64],
  "entity/llama/llama_creamy_baby": [64, 64],
  "entity/llama/llama_gray": [128, 64],
  "entity/llama/llama_gray_baby": [64, 64],
  "entity/llama/llama_white": [128, 64],
  "entity/llama/llama_white_baby": [64, 64],
  "entity/nautilus/nautilus": [128, 128],
  "entity/nautilus/nautilus_baby": [64, 64],
  "entity/panda/aggressive_panda_baby": [64, 64],
  "entity/panda/brown_panda_baby": [64, 64],
  "entity/panda/lazy_panda_baby": [64, 64],
  "entity/panda/panda": [64, 64],
  "entity/panda/panda_aggressive": [64, 64],
  "entity/panda/panda_baby": [64, 64],
  "entity/panda/panda_brown": [64, 64],
  "entity/panda/panda_lazy": [64, 64],
  "entity/panda/panda_playful": [64, 64],
  "entity/panda/panda_weak": [64, 64],
  "entity/panda/panda_worried": [64, 64],
  "entity/panda/playful_panda_baby": [64, 64],
  "entity/panda/weak_panda_baby": [64, 64],
  "entity/panda/worried_panda_baby": [64, 64],
  "entity/parrot/parrot_blue": [32, 32],
  "entity/parrot/parrot_green": [32, 32],
  "entity/parrot/parrot_grey": [32, 32],
  "entity/parrot/parrot_red_blue": [32, 32],
  "entity/parrot/parrot_yellow_blue": [32, 32],
  "entity/phantom/phantom": [64, 64],
  "entity/phantom/phantom_eyes": [64, 64],
  "entity/pig/pig_cold": [64, 64],
  "entity/pig/pig_cold_baby": [32, 32],
  "entity/pig/pig_temperate": [64, 64],
  "entity/pig/pig_temperate_baby": [32, 32],
  "entity/pig/pig_warm": [64, 64],
  "entity/pig/pig_warm_baby": [32, 32],
  "entity/piglin/piglin": [64, 64],
  "entity/piglin/piglin_baby": [64, 64],
  "entity/piglin/piglin_brute": [64, 64],
  "entity/piglin/zombified_piglin": [64, 64],
  "entity/piglin/zombified_piglin_baby": [64, 64],
  "entity/rabbit/rabbit_black": [64, 64],
  "entity/rabbit/rabbit_black_baby": [32, 32],
  "entity/rabbit/rabbit_brown": [64, 64],
  "entity/rabbit/rabbit_brown_baby": [32, 32],
  "entity/rabbit/rabbit_caerbannog": [64, 64],
  "entity/rabbit/rabbit_caerbannog_baby": [32, 32],
  "entity/rabbit/rabbit_gold": [64, 64],
  "entity/rabbit/rabbit_gold_baby": [32, 32],
  "entity/rabbit/rabbit_salt": [64, 64],
  "entity/rabbit/rabbit_salt_baby": [32, 32],
  "entity/rabbit/rabbit_toast": [64, 64],
  "entity/rabbit/rabbit_toast_baby": [32, 32],
  "entity/rabbit/rabbit_white": [64, 64],
  "entity/rabbit/rabbit_white_baby": [32, 32],
  "entity/rabbit/rabbit_white_splotched": [64, 64],
  "entity/rabbit/rabbit_white_splotched_baby": [32, 32],
  "entity/sheep/sheep": [64, 32],
  "entity/sheep/sheep_baby": [64, 32],
  "entity/sheep/sheep_wool": [64, 32],
  "entity/sheep/sheep_wool_baby": [64, 32],
  "entity/shulker/shulker": [64, 64],
  "entity/shulker/shulker_blue": [64, 64],
  "entity/silverfish/silverfish": [64, 32],
  "entity/skeleton/bogged": [64, 32],
  "entity/skeleton/bogged_overlay": [64, 32],
  "entity/skeleton/parched": [64, 64],
  "entity/skeleton/skeleton": [64, 32],
  "entity/skeleton/stray": [64, 32],
  "entity/skeleton/stray_overlay": [64, 32],
  "entity/skeleton/wither_skeleton": [64, 32],
  "entity/slime/magmacube": [64, 64],
  "entity/slime/slime": [64, 32],
  "entity/sniffer/sniffer": [192, 192],
  "entity/sniffer/snifflet": [128, 128],
  "entity/snow_golem/snow_golem": [64, 64],
  "entity/spider/cave_spider": [64, 32],
  "entity/spider/spider": [64, 32],
  "entity/spider/spider_eyes": [64, 32],
  "entity/squid/squid": [64, 32],
  "entity/squid/squid_baby": [32, 32],
  "entity/strider/strider": [64, 128],
  "entity/strider/strider_baby": [32, 32],
  "entity/strider/strider_cold": [64, 128],
  "entity/strider/strider_cold_baby": [32, 32],
  "entity/tadpole/tadpole": [16, 16],
  "entity/turtle/turtle": [128, 64],
  "entity/turtle/turtle_baby": [16, 16],
  "entity/villager/baby/desert": [64, 64],
  "entity/villager/baby/jungle": [64, 64],
  "entity/villager/baby/plains": [64, 64],
  "entity/villager/baby/savanna": [64, 64],
  "entity/villager/baby/snow": [64, 64],
  "entity/villager/baby/swamp": [64, 64],
  "entity/villager/baby/taiga": [64, 64],
  "entity/villager/profession/armorer": [64, 64],
  "entity/villager/profession/butcher": [64, 64],
  "entity/villager/profession/cartographer": [64, 64],
  "entity/villager/profession/cleric": [64, 64],
  "entity/villager/profession/farmer": [64, 64],
  "entity/villager/profession/fisherman": [64, 64],
  "entity/villager/profession/fletcher": [64, 64],
  "entity/villager/profession/leatherworker": [64, 64],
  "entity/villager/profession/librarian": [64, 64],
  "entity/villager/profession/mason": [64, 64],
  "entity/villager/profession/nitwit": [64, 64],
  "entity/villager/profession/shepherd": [64, 64],
  "entity/villager/profession/toolsmith": [64, 64],
  "entity/villager/profession/weaponsmith": [64, 64],
  "entity/villager/type/desert": [64, 64],
  "entity/villager/type/jungle": [64, 64],
  "entity/villager/type/plains": [64, 64],
  "entity/villager/type/savanna": [64, 64],
  "entity/villager/type/snow": [64, 64],
  "entity/villager/type/swamp": [64, 64],
  "entity/villager/type/taiga": [64, 64],
  "entity/villager/villager": [64, 64],
  "entity/wandering_trader/wandering_trader": [64, 64],
  "entity/warden/warden": [128, 128],
  "entity/warden/warden_heart": [128, 128],
  "entity/witch/witch": [64, 128],
  "entity/wither/wither": [64, 64],
  "entity/wolf/wolf": [64, 32],
  "entity/wolf/wolf_angry": [64, 32],
  "entity/wolf/wolf_ashen": [64, 32],
  "entity/wolf/wolf_ashen_baby": [32, 32],
  "entity/wolf/wolf_baby": [32, 32],
  "entity/wolf/wolf_black": [64, 32],
  "entity/wolf/wolf_black_baby": [32, 32],
  "entity/wolf/wolf_chestnut": [64, 32],
  "entity/wolf/wolf_chestnut_baby": [32, 32],
  "entity/wolf/wolf_collar": [64, 32],
  "entity/wolf/wolf_collar_baby": [32, 32],
  "entity/wolf/wolf_rusty": [64, 32],
  "entity/wolf/wolf_rusty_baby": [32, 32],
  "entity/wolf/wolf_snowy": [64, 32],
  "entity/wolf/wolf_snowy_baby": [32, 32],
  "entity/wolf/wolf_spotted": [64, 32],
  "entity/wolf/wolf_spotted_baby": [32, 32],
  "entity/wolf/wolf_striped": [64, 32],
  "entity/wolf/wolf_striped_baby": [32, 32],
  "entity/wolf/wolf_tame": [64, 32],
  "entity/wolf/wolf_tame_baby": [32, 32],
  "entity/wolf/wolf_woods": [64, 32],
  "entity/wolf/wolf_woods_baby": [32, 32],
  "entity/zombie/drowned": [64, 64],
  "entity/zombie/drowned_baby": [64, 64],
  "entity/zombie/drowned_outer_layer": [64, 64],
  "entity/zombie/drowned_outer_layer_baby": [64, 64],
  "entity/zombie/husk": [64, 64],
  "entity/zombie/husk_baby": [64, 64],
  "entity/zombie/zombie": [64, 64],
  "entity/zombie/zombie_baby": [64, 64],
  "entity/zombie_villager/baby/desert": [64, 64],
  "entity/zombie_villager/baby/jungle": [64, 64],
  "entity/zombie_villager/baby/plains": [64, 64],
  "entity/zombie_villager/baby/savanna": [64, 64],
  "entity/zombie_villager/baby/snow": [64, 64],
  "entity/zombie_villager/baby/swamp": [64, 64],
  "entity/zombie_villager/baby/taiga": [64, 64],
  "entity/zombie_villager/profession/armorer": [64, 64],
  "entity/zombie_villager/profession/butcher": [64, 64],
  "entity/zombie_villager/profession/cartographer": [64, 64],
  "entity/zombie_villager/profession/cleric": [64, 64],
  "entity/zombie_villager/profession/farmer": [64, 64],
  "entity/zombie_villager/profession/fisherman": [64, 64],
  "entity/zombie_villager/profession/fletcher": [64, 64],
  "entity/zombie_villager/profession/leatherworker": [64, 64],
  "entity/zombie_villager/profession/librarian": [64, 64],
  "entity/zombie_villager/profession/mason": [64, 64],
  "entity/zombie_villager/profession/nitwit": [64, 64],
  "entity/zombie_villager/profession/shepherd": [64, 64],
  "entity/zombie_villager/profession/toolsmith": [64, 64],
  "entity/zombie_villager/profession/weaponsmith": [64, 64],
  "entity/zombie_villager/type/desert": [64, 64],
  "entity/zombie_villager/type/jungle": [64, 64],
  "entity/zombie_villager/type/plains": [64, 64],
  "entity/zombie_villager/type/savanna": [64, 64],
  "entity/zombie_villager/type/snow": [64, 64],
  "entity/zombie_villager/type/swamp": [64, 64],
  "entity/zombie_villager/type/taiga": [64, 64],
  "entity/zombie_villager/zombie_villager": [64, 64],
  "entity/zombie_villager/zombie_villager_baby": [64, 64],
}

const BUILDERS = {
  // —— 人形 / 村民 / 灾厄 / 猪灵 ——
  villager: (ctx, o) => buildVillager('villager', ctx, o),
  wandering_trader: (ctx, o) => buildWanderingTrader('wandering_trader', ctx, o),
  zombie: (ctx, o) => buildZombie('zombie', ctx, o),
  husk: (ctx, o) => buildHusk('husk', ctx, o),
  drowned: (ctx, o) => buildDrowned('drowned', ctx, o),
  zombie_villager: (ctx, o) => buildZombieVillager('zombie_villager', ctx, o),
  skeleton: (ctx, o) => buildSkeleton('skeleton', ctx, o, { tex: T.skeleton, armPitch: 0 }),
  wither_skeleton: (ctx, o) => buildWitherSkeleton('wither_skeleton', ctx, o),
  stray: (ctx, o) => buildSkeleton('stray', ctx, o, { tex: T.stray, armPitch: 0, overlay: T.strayOverlay }),
  bogged: (ctx, o) => buildSkeleton('bogged', ctx, o, { tex: T.bogged, armPitch: 0, overlay: T.boggedOverlay, overlayHeadGrow: 0.2, overlayBodyGrow: 0.2 }),
  parched: (ctx, o) => buildParched('parched', ctx, o),
  piglin: (ctx, o) => buildPiglin('piglin', ctx, o),
  piglin_brute: (ctx, o) => buildPiglinBrute('piglin_brute', ctx, o),
  zombified_piglin: (ctx, o) => buildZombifiedPiglin('zombified_piglin', ctx, o),
  witch: (ctx, o) => buildWitch('witch', ctx, o),
  pillager: (ctx, o) => buildIllager('pillager', ctx, o, T.pillager, { hat: true }),
  vindicator: (ctx, o) => buildIllager('vindicator', ctx, o, T.vindicator, { hat: true }),
  evoker: (ctx, o) => buildIllager('evoker', ctx, o, T.evoker, { hat: true }),
  illusioner: (ctx, o) => buildIllager('illusioner', ctx, o, T.illusioner, { hat: true }),
  vex: (ctx, o) => buildIllager('vex', ctx, o, T.vex),
  ravager: (ctx, o) => buildRavager('ravager', ctx, o),
  enderman: (ctx, o) => buildEnderman('enderman', ctx, o),

  // —— 经典敌对 / 下界 / 末地 / 深暗 / 试炼 ——
  creeper: (ctx, o) => buildCreeper('creeper', ctx, o),
  spider: (ctx, o) => buildSpider('spider', ctx, o),
  cave_spider: (ctx, o) => buildSpider('cave_spider', ctx, o, { tex: T.caveSpider, eyesTex: T.caveSpiderEyes }),
  iron_golem: (ctx, o) => buildIronGolem('iron_golem', ctx, o),
  snow_golem: (ctx, o) => buildSnowGolem('snow_golem', ctx, o),
  copper_golem: (ctx, o) => buildCopperGolem('copper_golem', ctx, o),
  shulker: (ctx, o) => buildShulker('shulker', ctx, o),
  blaze: (ctx, o) => buildBlaze('blaze', ctx, o),
  ghast: (ctx, o) => buildGhast('ghast', ctx, o),
  happy_ghast: (ctx, o) => buildGhast('happy_ghast', ctx, o, {
    tex: o.isBaby ? T.happyGhastBaby : T.happyGhast,
  }),
  slime: (ctx, o) => buildSlime('slime', ctx, o),
  magma_cube: (ctx, o) => buildMagmaCube('magma_cube', ctx, o),
  guardian: (ctx, o) => buildGuardian('guardian', ctx, o, { tex: T.guardian }),
  elder_guardian: (ctx, o) => buildGuardian('elder_guardian', ctx, o, { tex: T.elderGuardian }),
  phantom: (ctx, o) => buildPhantom('phantom', ctx, o),
  hoglin: (ctx, o) => buildHoglin('hoglin', ctx, o, T.hoglin),
  zoglin: (ctx, o) => buildHoglin('zoglin', ctx, o, T.zoglin),
  silverfish: (ctx, o) => buildSilverfish('silverfish', ctx, o),
  endermite: (ctx, o) => buildEndermite('endermite', ctx, o),
  warden: (ctx, o) => buildWarden('warden', ctx, o),
  breeze: (ctx, o) => buildBreeze('breeze', ctx, o),
  creaking: (ctx, o) => buildCreaking('creaking', ctx, o),
  wither: (ctx, o) => buildWither('wither', ctx, o),
  ender_dragon: (ctx, o) => buildEnderDragon('ender_dragon', ctx, o),

  // —— 友好 / 中立 / 宠物 / 坐骑 / 水生 / 新版 ——
  cow: (ctx, o) => buildCow('cow', ctx, o),
  mooshroom: (ctx, o) => buildMooshroom('mooshroom', ctx, o),
  pig: (ctx, o) => buildPig('pig', ctx, o),
  sheep: (ctx, o) => buildSheep('sheep', ctx, o),
  chicken: (ctx, o) => buildChicken('chicken', ctx, o),
  wolf: (ctx, o) => buildWolf('wolf', ctx, o),
  cat: (ctx, o) => buildCat('cat', ctx, o),
  ocelot: (ctx, o) => buildOcelot('ocelot', ctx, o),
  fox: (ctx, o) => buildFox('fox', ctx, o),
  rabbit: (ctx, o) => buildRabbit('rabbit', ctx, o),
  horse: (ctx, o) => buildHorse('horse', ctx, o),
  donkey: (ctx, o) => buildHorseFamily('donkey', ctx, o, T.donkey, { ears: true }),
  mule: (ctx, o) => buildHorseFamily('mule', ctx, o, T.mule, { ears: true }),
  skeleton_horse: (ctx, o) => buildHorseFamily('skeleton_horse', ctx, o, T.skeletonHorse, { ears: false }),
  zombie_horse: (ctx, o) => buildHorseFamily('zombie_horse', ctx, o, T.zombieHorse, { ears: false }),
  llama: (ctx, o) => buildLlama('llama', ctx, o, T.llama),
  trader_llama: (ctx, o) => buildLlama('trader_llama', ctx, o, T.llama, { decor: true }),
  camel_husk: (ctx, o) => buildCamel('camel_husk', ctx, o),
  zombie_nautilus: (ctx, o) => buildNautilus('zombie_nautilus', ctx, o),
  sulfur_cube: (ctx, o) => buildSulfurCube('sulfur_cube', ctx, o),
  camel: (ctx, o) => buildCamel('camel', ctx, o),
  goat: (ctx, o) => buildGoat('goat', ctx, o),
  panda: (ctx, o) => buildPanda('panda', ctx, o),
  polar_bear: (ctx, o) => buildPolarBear('polar_bear', ctx, o),
  bee: (ctx, o) => buildBee('bee', ctx, o),
  bat: (ctx, o) => buildBat('bat', ctx, o),
  parrot: (ctx, o) => buildParrot('parrot', ctx, o),
  turtle: (ctx, o) => buildTurtle('turtle', ctx, o),
  dolphin: (ctx, o) => buildDolphin('dolphin', ctx, o),
  squid: (ctx, o) => buildSquid('squid', ctx, o, T.squid, { glow: false }),
  glow_squid: (ctx, o) => buildSquid('glow_squid', ctx, o, T.glowSquid, { glow: true }),
  cod: ctx => buildFish('cod', ctx, T.cod),
  salmon: ctx => buildFish('salmon', ctx, T.salmon),
  pufferfish: ctx => buildFish('pufferfish', ctx, T.pufferfish, 'pufferfish_big'),
  tropical_fish: ctx => buildFish('tropical_fish', ctx, T.tropicalFish, 'tropical_fish_small'),
  tadpole: (ctx, o) => buildTadpole('tadpole', ctx, o),
  nautilus: (ctx, o) => buildNautilus('nautilus', ctx, o),
  axolotl: (ctx, o) => buildAxolotl('axolotl', ctx, o),
  frog: (ctx, o) => buildFrog('frog', ctx, o),
  allay: (ctx, o) => buildAllay('allay', ctx, o),
  sniffer: (ctx, o) => buildSniffer('sniffer', ctx, o),
  armadillo: (ctx, o) => buildArmadillo('armadillo', ctx, o),
  strider: (ctx, o) => buildStrider('strider', ctx, o),
}

// ---------------------------------------------------------------------------
// 导出：buildVanillaMobModel
// ---------------------------------------------------------------------------

/**
 * 构建指定原版生物的 3D 模型。
 * @param {string} entityId
 * @param {(relPath: string) => boolean} hasTex
 * @param {object} [options]
 * @returns {null | { id: string, bounds: number[], parts: Array }}
 */
export function buildVanillaMobModel(entityId, hasTex, options = {}) {
  const id = normId(entityId)
  if (!id) return null
  const builder = Object.hasOwn(BUILDERS, id) ? BUILDERS[id] : null
  if (typeof builder !== 'function') return null
  const ctx = makeCtx(hasTex, options)
  let model = builder(ctx, options)
  if (!model) return null
  // 统一翻转正面到 +Z，再按渲染变换计算包围盒并保证脚底 minY = 0
  model = flipZModel(model)
  model = finalizeModelBounds(model)
  return model
}

export { DYE_COLORS }
