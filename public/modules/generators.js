/**
 * BlockForge Studio · 7 种程序化 3D 建筑生成器
 * ---------------------------------------------------------------------------
 * 纯 ESM 模块（无 window / document / 第三方依赖）。
 * 契约来源：ARCHITECTURE.md 第 3 节（generators.js）。
 *
 * 统一保证：
 *   1. 所有产出坐标均为整数（Math.round），且 y >= 0；
 *   2. 使用 Map 以 `"x,y,z"` 为键去重，同坐标保留**最后放置**的方块；
 *   3. X / Z 方向大致居中（整数半径的球/柱例外：边界从 0 到 2r，再整体平移 -r 使其以 0 为中心）；
 *   4. 所有写入的方块 ID 均存在于 BLOCK_MAP（由单元测试遍历校验）。
 */

/** 将任意数值收敛为安全整数 */
function toInt(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

/** 将任意数值收敛到 [min, max] 区间内的整数 */
function clampInt(value, fallback, min, max) {
  const n = toInt(value, fallback);
  return n < min ? min : n > max ? max : n;
}

/** 取字符串参数，非字符串时回退 */
function toBlockId(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

/**
 * 体素收集器：以 `"x,y,z"` 为键去重（后写入覆盖先写入），并在 toArray() 时统一做
 * 整数化、y 归零与输出排序。
 */
class VoxelGrid {
  constructor() {
    this.map = new Map();
  }

  /** 放置一个体素（覆盖同坐标既有方块） */
  set(x, y, z, block) {
    let ix = Math.round(x);
    let iy = Math.round(y);
    let iz = Math.round(z);
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) return this;
    if (iy < 0) iy = 0; // 强制 y >= 0
    this.map.set(`${ix},${iy},${iz}`, { x: ix, y: iy, z: iz, block });
    return this;
  }

  /** 放置一组坐标（共享同一方块） */
  setAll(points, block) {
    for (const p of points) this.set(p.x, p.y, p.z, block);
    return this;
  }

  /** 移除一个坐标（用于“挖空”/开口） */
  delete(x, y, z) {
    this.map.delete(`${Math.round(x)},${Math.round(y)},${Math.round(z)}`);
    return this;
  }

  has(x, y, z) {
    return this.map.has(`${Math.round(x)},${Math.round(y)},${Math.round(z)}`);
  }

  /** 整体平移（x/z 为负值时 y 自动归零） */
  translate(dx = 0, dy = 0, dz = 0) {
    const ox = Math.round(dx);
    const oy = Math.round(dy);
    const oz = Math.round(dz);
    const next = new Map();
    for (const v of this.map.values()) {
      const nx = v.x + ox;
      const ny = Math.max(0, v.y + oy);
      const nz = v.z + oz;
      next.set(`${nx},${ny},${nz}`, { x: nx, y: ny, z: nz, block: v.block });
    }
    this.map.clear();
    for (const [k, v] of next) this.map.set(k, v);
    return this;
  }

  /** 将整个结构垂直移动，使最小 y 归零 */
  normalizeY() {
    let minY = Infinity;
    for (const v of this.map.values()) if (v.y < minY) minY = v.y;
    if (Number.isFinite(minY) && minY !== 0) this.translate(0, -minY, 0);
    return this;
  }

  /** 输出体素数组（按 y → z → x 排序，便于导出与测试比较） */
  toArray() {
    this.normalizeY();
    const list = Array.from(this.map.values());
    list.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return list;
  }

  get size() {
    return this.map.size;
  }
}

/** 结构包围盒（用于描述与潜在 UI 展示） */
function boundsOf(voxels) {
  if (!voxels.length) return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, sizeX: 0, sizeY: 0, sizeZ: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of voxels) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, sizeX: maxX - minX + 1, sizeY: maxY - minY + 1, sizeZ: maxZ - minZ + 1 };
}

/** 组装标准蓝图对象 */
function makeBlueprint(id, name, description, voxels) {
  const list = Array.isArray(voxels) ? voxels : Array.from(voxels);
  return { id, name, description, voxels: list, bounds: boundsOf(list) };
}

/** 圆形掩码的半径修正：整数半径 r 时，中心到边界距离 = r + 0.5 */
function circleReach(radius) {
  return radius + 0.5;
}

// ─────────────────────────────────────────────────────────────────────────────
// 生成器元数据（UI 卡片）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 7 种生成器的 UI 元数据。
 * `icon` 为内联 SVG（24×24，currentColor 描边），`accent` 为卡片主色。
 */
export const GENERATOR_PRESETS = Object.freeze([
  Object.freeze({
    id: 'sphere',
    name: '空心球体',
    subtitle: '石英玻璃球壳 · 几何球壳无破洞',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="9" ry="3.6"/><path d="M12 3c3.6 2.5 3.6 15.5 0 18-3.6-2.5-3.6-15.5 0-18z"/></svg>',
    category: '几何建筑',
    accent: '#7fd6ff',
    defaults: Object.freeze({ radius: 6, block: 'quartz_block', hollow: true }),
    params: Object.freeze([
      Object.freeze({ key: 'radius', label: '半径', type: 'range', min: 2, max: 16, step: 1, default: 6 }),
      Object.freeze({ key: 'block', label: '主方块', type: 'block', default: 'quartz_block' }),
      Object.freeze({ key: 'hollow', label: '空心壳', type: 'boolean', default: true }),
    ]),
  }),
  Object.freeze({
    id: 'dome',
    name: '玻璃穹顶',
    subtitle: '半球水族馆穹顶 + 石砖环形基座',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 17a9 9 0 0 1 18 0"/><path d="M2 17h20"/><path d="M2 20h20"/><path d="M9 9.5a4 4 0 0 1 6 0"/></svg>',
    category: '几何建筑',
    accent: '#9fe6ff',
    defaults: Object.freeze({ radius: 7, block: 'glass', rimBlock: 'stone_bricks' }),
    params: Object.freeze([
      Object.freeze({ key: 'radius', label: '半径', type: 'range', min: 3, max: 16, step: 1, default: 7 }),
      Object.freeze({ key: 'block', label: '穹顶方块', type: 'block', default: 'glass' }),
      Object.freeze({ key: 'rimBlock', label: '基座方块', type: 'block', default: 'stone_bricks' }),
    ]),
  }),
  Object.freeze({
    id: 'cylinder',
    name: '圆塔筒体',
    subtitle: '可实心可空心的圆柱塔身',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v13c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-13"/><path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/></svg>',
    category: '几何建筑',
    accent: '#c8b6ff',
    defaults: Object.freeze({ radius: 5, height: 10, block: 'stone_bricks', hollow: true }),
    params: Object.freeze([
      Object.freeze({ key: 'radius', label: '半径', type: 'range', min: 2, max: 16, step: 1, default: 5 }),
      Object.freeze({ key: 'height', label: '高度', type: 'range', min: 2, max: 48, step: 1, default: 10 }),
      Object.freeze({ key: 'block', label: '主方块', type: 'block', default: 'stone_bricks' }),
      Object.freeze({ key: 'hollow', label: '空心', type: 'boolean', default: true }),
    ]),
  }),
  Object.freeze({
    id: 'pyramid',
    name: '阶梯金字塔',
    subtitle: '砂岩阶梯逐层收分 + 金块塔尖',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 3l10 18H2L12 3z"/><path d="M7.5 12h9"/><path d="M4.8 18h14.4"/></svg>',
    category: '几何建筑',
    accent: '#ffd772',
    defaults: Object.freeze({ baseSize: 13, block: 'sandstone', capBlock: 'gold_block' }),
    params: Object.freeze([
      Object.freeze({ key: 'baseSize', label: '底边尺寸', type: 'range', min: 3, max: 33, step: 1, default: 13 }),
      Object.freeze({ key: 'block', label: '主体方块', type: 'block', default: 'sandstone' }),
      Object.freeze({ key: 'capBlock', label: '塔尖方块', type: 'block', default: 'gold_block' }),
    ]),
  }),
  Object.freeze({
    id: 'watchtower',
    name: '中世纪瞭望塔',
    subtitle: '石砖塔身 + 原木角柱 + 玻璃窗 + 垛口',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 21V8h12v13"/><path d="M4 8h16l-2-4H6L4 8z"/><path d="M10 21v-5h4v5"/><path d="M10 13h4v3h-4z"/><path d="M2 21h20"/></svg>',
    category: '建筑地标',
    accent: '#b7c4d6',
    defaults: Object.freeze({ height: 14 }),
    params: Object.freeze([
      Object.freeze({ key: 'height', label: '塔高', type: 'range', min: 8, max: 40, step: 1, default: 14 }),
    ]),
  }),
  Object.freeze({
    id: 'nether_shrine',
    name: '下界传送门神殿',
    subtitle: '深板岩基座 + 4×5 黑曜石传送门 + 紫晶立柱',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M7 21V6h3v2h4V6h3v15"/><path d="M10 11h4v7h-4z"/><path d="M3 21h18"/><path d="M5 21v-4h3v4"/><path d="M16 21v-4h3v4"/></svg>',
    category: '建筑地标',
    accent: '#b388ff',
    defaults: Object.freeze({}),
    params: Object.freeze([]),
  }),
  Object.freeze({
    id: 'creeper_statue',
    name: '苦力怕雕像',
    subtitle: '经典四足像素雕像 · 黑色哭丧脸',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 2h12v9H6z"/><path d="M8 5h2.5v2.5H8zM13.5 5H16v2.5h-2.5zM10.5 8.5h3v2h-3zM9.5 10.5h5v2h-5z"/><path d="M8 12h8v6H8z"/><path d="M8 19h3v3H8zM13 19h3v3h-3z"/></svg>',
    category: '生物雕像',
    accent: '#7ed957',
    defaults: Object.freeze({}),
    params: Object.freeze([]),
  }),
]);

// ─────────────────────────────────────────────────────────────────────────────
// 1. 球体
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 空心/实心球体。
 * 半径被限制在 2..16。
 * 球壳采用“整格厚度的球带”：r - 1.5 < d <= r + 0.5（d 为到球心的欧氏距离）。
 * 该球带在 6 邻域下对 r ∈ [2, 16] 恒为单一连通体，并完整封住内腔，
 * 不会像 |d² - R²| <= R 那样带出游离碎块或留下破洞。
 *
 * @param {{ radius?: number, block?: string, hollow?: boolean }} [opts]
 */
export function generateSphere({ radius = 6, block = 'quartz_block', hollow = true } = {}) {
  const r = clampInt(radius, 6, 2, 16);
  const shellBlock = toBlockId(block, 'quartz_block');
  const isHollow = hollow !== false;
  const outerRadius = r + 0.5; // 外表面
  const innerRadius = r - 1.5; // 内表面（壳厚 2 格）
  const lift = r; // 球心 y = 0 → 平移 r 后底面正好落在 y = 0
  const grid = new VoxelGrid();
  const limit = r + 1;

  for (let x = -limit; x <= limit; x++) {
    for (let y = -limit; y <= limit; y++) {
      for (let z = -limit; z <= limit; z++) {
        const d = Math.sqrt(x * x + y * y + z * z);
        if (isHollow) {
          if (d > innerRadius && d <= outerRadius) grid.set(x, y + lift, z, shellBlock);
        } else if (d <= outerRadius) {
          grid.set(x, y + lift, z, shellBlock);
        }
      }
    }
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'sphere',
    '空心石英球体',
    `半径 ${r} 的${isHollow ? '空心' : '实心'}球体，共 ${voxels.length} 方块；${isHollow ? '壳层完整闭合，可直接用作玻璃球/水族球' : '内部填实'}。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 穹顶
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 半球穹顶 + 石砖环形基座（半径 3..16）。
 * 穹顶底面落在 y = 2，基座为半径 r+1 的圆盘，中心镂空 r-1 形成“环”。
 *
 * @param {{ radius?: number, block?: string, rimBlock?: string }} [opts]
 */
export function generateDome({ radius = 7, block = 'glass', rimBlock = 'stone_bricks' } = {}) {
  const r = clampInt(radius, 7, 3, 16);
  const domeBlock = toBlockId(block, 'glass');
  const rim = toBlockId(rimBlock, 'stone_bricks');
  const grid = new VoxelGrid();

  const R = r + 0.35;
  const R2 = R * R;
  const shellBand = R;
  const baseY = 2;
  const reach = circleReach(r + 1);
  const innerReach = circleReach(r - 1);

  // 基座圆盘（半径 r+1），中心留出 r-1 的开口
  for (let x = -r - 1; x <= r + 1; x++) {
    for (let z = -r - 1; z <= r + 1; z++) {
      const d = Math.sqrt(x * x + z * z);
      if (d > reach) continue;
      if (d < innerReach) continue; // 中心中空，形成石砖环
      for (let y = 0; y <= baseY - 1; y++) grid.set(x, y, z, rim);
    }
  }

  // 半球穹顶：y >= 0（相对球心），只生成上半球
  for (let x = -r - 1; x <= r + 1; x++) {
    for (let z = -r - 1; z <= r + 1; z++) {
      for (let y = 0; y <= r + 1; y++) {
        const d2 = x * x + y * y + z * z;
        if (Math.abs(d2 - R2) <= shellBand) {
          grid.set(x, baseY + y, z, domeBlock);
        }
      }
    }
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'dome',
    '玻璃穹顶',
    `半径 ${r} 的半球玻璃穹顶，底座为石砖环（外径 ${r + 1}），共 ${voxels.length} 方块。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 圆柱
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 空心/实心圆柱（半径 2..16，高度 2..48）。
 *
 * @param {{ radius?: number, height?: number, block?: string, hollow?: boolean }} [opts]
 */
export function generateCylinder({ radius = 5, height = 10, block = 'stone_bricks', hollow = true } = {}) {
  const r = clampInt(radius, 5, 2, 16);
  const h = clampInt(height, 10, 2, 48);
  const wallBlock = toBlockId(block, 'stone_bricks');
  const isHollow = hollow !== false;
  const grid = new VoxelGrid();

  const outerReach = circleReach(r);
  const innerReach = r <= 2 ? 0 : circleReach(r - 1);
  const capBlock = isHollow ? wallBlock : null;

  for (let x = -r; x <= r; x++) {
    for (let z = -r; z <= r; z++) {
      const d = Math.sqrt(x * x + z * z);
      const isOuter = d <= outerReach;
      if (!isOuter) continue;
      const isInner = isHollow && d < innerReach;

      for (let y = 0; y < h; y++) {
        const isCap = y === 0 || y === h - 1;
        if (isInner) {
          // 空心：内腔镂空，但顶/底面仍然封盖（用主方块盖住）
          if (isCap) grid.set(x, y, z, capBlock);
          continue;
        }
        grid.set(x, y, z, wallBlock);
      }
    }
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'cylinder',
    '圆塔筒体',
    `半径 ${r}、高 ${h} 的${isHollow ? '空心' : '实心'}圆柱，共 ${voxels.length} 方块。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 金字塔
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 阶梯金字塔（底边 3..33）+ 黄金塔尖。
 * 每升高一层，边长收窄 2；最顶层用 capBlock 封顶。
 *
 * @param {{ baseSize?: number, block?: string, capBlock?: string }} [opts]
 */
export function generatePyramid({ baseSize = 13, block = 'sandstone', capBlock = 'gold_block' } = {}) {
  let size = clampInt(baseSize, 13, 3, 33);
  if (size % 2 === 0) size -= 1; // 强制奇数，保证严格居中
  if (size < 3) size = 3;
  const bodyBlock = toBlockId(block, 'sandstone');
  const tipBlock = toBlockId(capBlock, 'gold_block');
  const grid = new VoxelGrid();

  const half = (size - 1) / 2;
  const layers = half + 1;

  for (let layer = 0; layer < layers; layer++) {
    const halfLayer = half - layer;
    const isTip = layer === layers - 1;
    for (let x = -halfLayer; x <= halfLayer; x++) {
      for (let z = -halfLayer; z <= halfLayer; z++) {
        grid.set(x, layer, z, isTip ? tipBlock : bodyBlock);
      }
    }
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'pyramid',
    '阶梯金字塔',
    `底边 ${size}、高 ${layers} 层的砂岩阶梯金字塔，顶层为金块塔尖，共 ${voxels.length} 方块。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 中世纪瞭望塔
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 中世纪瞭望塔。
 * 结构：石砖塔身（7×7）+ 四面橡木原木角柱 + 十字玻璃观察窗 + 顶部橡木平台 +
 *       石砖垛口（crown）+ 四角海晶灯照明 + 南面门洞。
 * `height` 为**含垛口的总高度**（8..40），因此结构最高点恰为 y = height - 1。
 *
 * @param {{ height?: number }} [opts]
 */
export function generateWatchtower({ height = 14 } = {}) {
  const h = clampInt(height, 14, 8, 40);
  const grid = new VoxelGrid();

  const half = 3; // 7×7
  // 顶部 2 层为垛口区（垛口基座层 + 角柱压顶层），其余为塔身 + 平台
  const wallTop = h - 3; // 塔身顶部（含平台层）
  const platformY = wallTop;
  const merlonBase = wallTop + 1;
  const corner = 2; // 角柱内缩 1 格：位于 ±2

  // ── 塔身 ──
  for (let y = 0; y <= wallTop; y++) {
    for (let x = -half; x <= half; x++) {
      for (let z = -half; z <= half; z++) {
        const onEdge = Math.abs(x) === half || Math.abs(z) === half;
        if (onEdge) {
          grid.set(x, y, z, 'stone_bricks');
        } else if (y === platformY) {
          grid.set(x, y, z, 'oak_planks'); // 顶层木板平台
        }
      }
    }
  }

  // ── 四面橡木原木角柱（从地面直通垛口） ──
  for (let y = 0; y <= merlonBase + 1; y++) {
    for (const sx of [-corner, corner]) {
      for (const sz of [-corner, corner]) {
        grid.set(sx, y, sz, 'oak_log');
      }
    }
  }

  // ── 十字形玻璃观察窗（四个方向，每 4 层一组，避开角柱） ──
  const windowRows = [];
  for (let y = 4; y <= Math.max(4, wallTop - 3); y += 4) windowRows.push(y);
  for (let i = 0; i < windowRows.length; i++) {
    const y0 = windowRows[i];
    const bandHeight = Math.min(2, Math.max(1, wallTop - y0 - 1));
    for (let dy = 0; dy < bandHeight; dy++) {
      const y = y0 + dy;
      for (let t = -1; t <= 1; t++) {
        // +X / -X 两面
        grid.set(half, y, t, 'glass');
        grid.set(-half, y, t, 'glass');
        // +Z / -Z 两面
        grid.set(t, y, half, 'glass');
        grid.set(t, y, -half, 'glass');
      }
    }
  }

  // ── 垛口（石砖锯齿 + 角柱原木压顶） ──
  for (let x = -half; x <= half; x++) {
    for (let z = -half; z <= half; z++) {
      const onEdge = Math.abs(x) === half || Math.abs(z) === half;
      if (!onEdge) continue;
      const isCorner = Math.abs(x) === half && Math.abs(z) === half;
      if (isCorner) {
        grid.set(x, merlonBase, z, 'oak_log');
        grid.set(x, merlonBase + 1, z, 'oak_log');
        continue;
      }
      // 沿边每隔 2 格放一个垛口
      const along = Math.abs(x) === half ? z : x;
      if ((along % 2 + 2) % 2 === 0) {
        grid.set(x, merlonBase, z, 'stone_bricks');
      }
    }
  }

  // ── 四角海晶灯照明（悬挂在垛口下方内侧） ──
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      grid.set(sx * corner, merlonBase - 1, sz * corner, 'sea_lantern');
    }
  }

  // ── 门口：南面（+Z）底层开一个 2 高 × 1 宽的入口 ──
  const doorZ = half;
  grid.delete(0, 1, doorZ);
  grid.delete(0, 2, doorZ);
  // 门楣
  grid.set(0, 3, doorZ, 'oak_planks');

  // ── 基座散水（石砖包边，让塔脚更稳） ──
  for (let x = -half - 1; x <= half + 1; x++) {
    for (let z = -half - 1; z <= half + 1; z++) {
      const onRing = Math.abs(x) === half + 1 || Math.abs(z) === half + 1;
      if (onRing) grid.set(x, 0, z, 'stone_bricks');
    }
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'watchtower',
    '中世纪瞭望塔',
    `高 ${h} 的瞭望塔：石砖塔身 + 橡木角柱 + 十字观察窗 + 木板平台 + 石砖垛口 + 海晶灯四角照明，共 ${voxels.length} 方块。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. 下界传送门神殿
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 下界传送门神殿。
 * - 阶梯基座：深板岩砖 + 石砖，自下而上 9×9 → 7×7 → 5×5；
 * - 4×5 标准黑曜石传送门框（宽 4、高 5 的框架，内部 2×3 传送门区域）；
 * - 门内嵌紫水晶块，四角立紫水晶柱 + 灯笼/发光点缀。
 */
export function generateNetherShrine() {
  const grid = new VoxelGrid();

  // ── 阶梯基座（y = 0..2） ──
  const tiers = [
    { y: 0, half: 4, block: 'deepslate_bricks' }, // 9×9
    { y: 1, half: 3, block: 'stone_bricks' }, // 7×7
    { y: 2, half: 2, block: 'deepslate_bricks' }, // 5×5
  ];
  for (const tier of tiers) {
    for (let x = -tier.half; x <= tier.half; x++) {
      for (let z = -tier.half; z <= tier.half; z++) {
        grid.set(x, tier.y, z, tier.block);
      }
    }
  }

  // ── 传送门框架：4 宽 × 5 高，立于 z = 0 平面，门洞在 x ∈ [-1, 1] ∩ 宽 2... ──
  // 采用标准 4×5 外框：宽 x ∈ [-2, 1]（4 列），高 y ∈ [3, 7]（5 层），内部 2×3。
  const frameBaseY = 3;
  const frameTopY = frameBaseY + 4; // 5 层高
  const frameLeftX = -2;
  const frameRightX = 1;
  const frameZ = 0;

  for (let x = frameLeftX; x <= frameRightX; x++) {
    for (let y = frameBaseY; y <= frameTopY; y++) {
      const isLeft = x === frameLeftX;
      const isRight = x === frameRightX;
      const isBottom = y === frameBaseY;
      const isTop = y === frameTopY;
      if (isLeft || isRight || isBottom || isTop) {
        grid.set(x, y, frameZ, 'obsidian');
      }
    }
  }

  // ── 门内紫水晶能量（4×5 框内 2×3 = x ∈ [-1, 0], y ∈ [4, 6]） ──
  for (let x = -1; x <= 0; x++) {
    for (let y = frameBaseY + 1; y <= frameTopY - 1; y++) {
      grid.set(x, y, frameZ, 'amethyst_block');
    }
  }

  // ── 四角紫水晶柱 + 灯笼 ──
  const pillarPositions = [
    { x: 3, z: 3 },
    { x: -3, z: 3 },
    { x: 3, z: -3 },
    { x: -3, z: -3 },
  ];
  for (const p of pillarPositions) {
    grid.set(p.x, 2, p.z, 'amethyst_block');
    grid.set(p.x, 3, p.z, 'amethyst_block');
    grid.set(p.x, 4, p.z, 'amethyst_block');
    grid.set(p.x, 5, p.z, 'lantern'); // 柱顶灯笼
  }

  // ── 门楣横梁：黑曜石顶端用下界砖收边，两侧立石砖矮墙 ──
  for (let x = frameLeftX - 1; x <= frameRightX + 1; x++) {
    grid.set(x, frameTopY + 1, frameZ, 'nether_bricks');
  }
  for (let z = -1; z <= 1; z++) {
    grid.set(frameLeftX - 1, frameBaseY, z, 'stone_bricks');
    grid.set(frameRightX + 1, frameBaseY, z, 'stone_bricks');
  }

  // ── 门前石砖台阶（引桥） ──
  for (let z = 1; z <= 3; z++) {
    for (let x = -1; x <= 0; x++) {
      grid.set(x, 2, z, 'stone_bricks');
    }
  }
  grid.set(-1, 3, 1, 'lantern');
  grid.set(0, 3, 1, 'lantern');

  const voxels = grid.toArray();
  return makeBlueprint(
    'nether_shrine',
    '下界传送门神殿',
    `9×9 阶梯基座 + 4×5 标准黑曜石传送门 + 紫水晶门芯 + 四角紫晶灯笼柱，共 ${voxels.length} 方块。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. 苦力怕雕像
// ─────────────────────────────────────────────────────────────────────────────

/** 苦力怕的斑驳配色函数：按坐标哈希在绿 / 黄绿之间切换 */
function creeperSkin(x, y, z) {
  const h = Math.abs((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) % 100;
  return h < 52 ? 'green_concrete' : 'lime_concrete';
}

/** 在指定长方体范围内按坐标填充斑驳皮肤 */
function fillSkin(grid, x0, x1, y0, y1, z0, z1) {
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        grid.set(x, y, z, creeperSkin(x, y, z));
      }
    }
  }
}

/**
 * 经典 3D 苦力怕（Creeper）像素雕像。
 * 四足 → 躯干 → 头部，使用 green_concrete / lime_concrete 做斑驳配色，
 * black_concrete 绘制经典的两只方眼 + 哭丧嘴。
 */
export function generateCreeperStatue() {
  const grid = new VoxelGrid();
  // ── 四足（每条 3 宽 × 6 高 × 4 深） ──
  // 左前/右前/左后/右后，x 方向两两对称，z 方向前后分列
  const legY0 = 0;
  const legY1 = 5;
  const legRanges = [
    { x0: -5, x1: -3, z0: 3, z1: 6 }, // 左前
    { x0: 2, x1: 4, z0: 3, z1: 6 }, // 右前
    { x0: -5, x1: -3, z0: -6, z1: -3 }, // 左后
    { x0: 2, x1: 4, z0: -6, z1: -3 }, // 右后
  ];
  for (const leg of legRanges) fillSkin(grid, leg.x0, leg.x1, legY0, legY1, leg.z0, leg.z1);

  // ── 躯干（6 宽 × 12 高 × 4 深，y ∈ [6, 17]） ──
  fillSkin(grid, -3, 2, 6, 17, -2, 1);

  // ── 头部（8 × 8 × 8，y ∈ [18, 25]） ──
  fillSkin(grid, -4, 3, 18, 25, -4, 3);

  // ── 黑色五官（仅描在正面 z = 3 的最外层） ──
  const faceZ = 3;
  const eyeY = 22;
  // 双眼：左眼 x ∈ [-4, -2]，右眼 x ∈ [1, 3]，各 3 宽 × 2 高
  for (const [ex0, ex1] of [
    [-4, -2],
    [1, 3],
  ]) {
    for (let x = ex0; x <= ex1; x++) {
      grid.set(x, eyeY, faceZ, 'black_concrete');
      grid.set(x, eyeY + 1, faceZ, 'black_concrete');
    }
  }
  // 哭丧嘴：从鼻子下方开始的倒 T / 向下弯折的经典嘴型
  // 中央竖条：x ∈ [-1, 0]，y ∈ [19, 21]
  for (let y = 19; y <= 21; y++) {
    grid.set(-1, y, faceZ, 'black_concrete');
    grid.set(0, y, faceZ, 'black_concrete');
  }
  // 两侧下弯嘴角：y = 19 向左右各延 2 格
  for (const x of [-3, -2, 1, 2]) {
    grid.set(x, 19, faceZ, 'black_concrete');
  }
  // 顶部横条（连接双眼下方的“鼻梁”）：y = 21，x ∈ [-2, 1]
  for (const x of [-2, -1, 0, 1]) {
    grid.set(x, 21, faceZ, 'black_concrete');
  }

  const voxels = grid.toArray();
  return makeBlueprint(
    'creeper_statue',
    '苦力怕雕像',
    `经典 3D 苦力怕像素雕像：${voxels.length} 个方块，绿/黄绿斑驳皮肤 + 黑色哭丧脸。`,
    voxels
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 便捷调度
// ─────────────────────────────────────────────────────────────────────────────

/** 按 id 调度生成器 */
const GENERATOR_FUNCS = Object.freeze({
  sphere: generateSphere,
  dome: generateDome,
  cylinder: generateCylinder,
  pyramid: generatePyramid,
  watchtower: generateWatchtower,
  nether_shrine: generateNetherShrine,
  creeper_statue: generateCreeperStatue,
});

/**
 * 按生成器 id 与参数表生成蓝图；未知 id 回退到球体。
 * @param {string} generatorId
 * @param {Record<string, unknown>} [params]
 */
export function generateByPreset(generatorId, params = {}) {
  const preset = GENERATOR_PRESETS.find((p) => p.id === generatorId);
  const fn = GENERATOR_FUNCS[generatorId];
  if (!fn) return generateSphere(params);
  const merged = { ...(preset ? preset.defaults : {}), ...(params && typeof params === 'object' ? params : {}) };
  return fn(merged);
}

export default {
  GENERATOR_PRESETS,
  generateSphere,
  generateDome,
  generateCylinder,
  generatePyramid,
  generateWatchtower,
  generateNetherShrine,
  generateCreeperStatue,
  generateByPreset,
};
