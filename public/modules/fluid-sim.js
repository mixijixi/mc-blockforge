import { MAX_BLOCKS } from './limits.js';
// 原版 Minecraft 水/岩浆流动性模拟引擎（确定性、无副作用、纯标准 ESM）
//
// 设计原则：
//   1. 纯函数：不修改入参 voxels / 数组元素，返回全新数组。
//   2. 确定性：无随机、无时间依赖，同样输入必得同样输出。
//   3. 高性能：内部计算基于整数键 Map（x,y,z → key），整体 O(N)。
//   4. 保守而不破坏：只向“空白空气格”流动，绝不覆盖用户建好的固体、铁轨、红石、
//      告示牌、按钮、梯子、活板门等任何已有方块。
//   5. 固定点迭代：反复应用“原版单 tick 流动规则”直到不再变化或达到 maxSteps。
//
// 与原版 MC 流动规则对照：
//   - 水源 level=0；水平流动 level=1..7（水）/ 2,4,6（主世界岩浆）；下落水柱 level=8..15。
//   - 垂直优先：下方可进入则生成下落水柱（level 8），水柱不水平扩散，落地后向四邻扩散为
//     level 1（水）/ level 2（岩浆）。
//   - 下坡寻路（slope finding）：水平扩散前在 4 格内寻找“更短跌落点”，只流向最近跌落方向。
//   - 无限水源（可选）：level 1..7 的流动水若水平相邻 ≥2 个同种源头且下方为固体或源头 → 升级为源头。
//   - 墙面穿透（FlowingFluid.canPassThroughWall）：流体从 A 流向方向 d 的相邻格 B，必须
//     「A 在 d 面的碰撞/遮挡形状」与「B 在 -d 面的形状」合并后**没有**完整遮住整张面
//     （原版 Shapes.mergedFaceOccludes(faceOcclusionShape(A, d), faceOcclusionShape(B, -d)) 为 false）。
//     具体面形状表见 fluid-faces.js。含水方块（waterlogged）本身是水源（level 0），但同样受此约束：
//     树叶 / 铜格栅（整块）、台阶（仅底面 or 仅顶面完整）、楼梯（每朝向若干面完整）、箱子（无完整面）
//     等按碰撞形状决定水能否流出；海草/海带等非碰撞天然含水植物照常流出。
//   - 目标格可容纳流体（canHoldFluid）：只流入空气类方块（可被替换），
//     绝不流入含水方块 / 实心方块（见 fixed 表与 canFluidEnter）。

import { getFaceOcclusionFlags, NO_FACES } from './fluid-faces.js'

const COORD_BITS = 17
const COORD_OFFSET = 1 << (COORD_BITS - 1) // 65536
const COORD_SPAN = 1 << COORD_BITS

const WATER = 'water'
const LAVA = 'lava'

const WATER_BLOCKS = new Set(['water', 'minecraft:water', 'flowing_water', 'minecraft:flowing_water'])
const LAVA_BLOCKS = new Set(['lava', 'minecraft:lava', 'flowing_lava', 'minecraft:flowing_lava'])
const AIR_BLOCKS = new Set(['air', 'minecraft:air', 'cave_air', 'minecraft:cave_air', 'void_air', 'minecraft:void_air'])

// 天然含水植物：即便没有 waterlogged 属性，原版中也自带水。
const NATURAL_WATERLOGGED = new Set([
  'kelp', 'kelp_plant', 'seagrass', 'tall_seagrass', 'bubble_column'
])

// 水平最大 level（水 7 格 → level 7；岩浆 3 格 → level 6）。
const MAX_HORIZONTAL = { [WATER]: 7, [LAVA]: 6 }
// 水平扩散一步的 level 增量（主世界岩浆为 2）。
const DROP_OFF = { [WATER]: 1, [LAVA]: 2 }
// 下坡寻路的最大前瞻距离（格）。
const SLOPE_DISTANCE = { [WATER]: 4, [LAVA]: 4 }

const DEFAULT_MARGIN = 8
const MAX_DIM = 256 // 与前端沙盘最大尺寸（256）一致，超出时钳制居中
const WORLD_MIN_Y = -256
const WORLD_MAX_Y = 512

// 四方向（x, z 增量）：N=(0,-1) E=(+1,0) S=(0,+1) W=(-1,0)
const DIRS = [[0, -1, 'north'], [1, 0, 'east'], [0, 1, 'south'], [-1, 0, 'west']]

function num(v, fallback = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function coord(v) {
  return Math.max(-COORD_OFFSET + 1, Math.min(COORD_OFFSET - 1, Math.round(num(v))))
}

/** 把整数坐标编码为单个安全整数键（坐标钳制在 ±(2^19-1)，整体 ≤ 2^53）。 */
export function voxelKey(x, y, z) {
  const cx = x + COORD_OFFSET
  const cz = z + COORD_OFFSET
  const cy = y + COORD_OFFSET
  return (cx * COORD_SPAN + cz) * COORD_SPAN + cy
}

/** 解码单格键为 [x, y, z]。 */
export function decodeVoxelKey(key) {
  const y = (key % COORD_SPAN) - COORD_OFFSET
  const rest = Math.floor(key / COORD_SPAN)
  const z = (rest % COORD_SPAN) - COORD_OFFSET
  const x = Math.floor(rest / COORD_SPAN) - COORD_OFFSET
  return [x, y, z]
}

function normalizeId(block) {
  if (typeof block !== 'string') return ''
  const trimmed = block.trim()
  return trimmed.startsWith('minecraft:') ? trimmed.slice('minecraft:'.length) : trimmed
}

/** 是否为空气类方块 ID。 */
export function isAirBlockId(blockId) {
  return typeof blockId === 'string' && AIR_BLOCKS.has(blockId)
}

/**
 * 判断方块 ID 是否为流体方块（水 / 岩浆，含 `minecraft:` 与 `flowing_*` 别名）。
 * @param {string} blockId
 * @returns {boolean}
 */
export function isFluidBlock(blockId) {
  return getFluidType(blockId) !== null
}

/**
 * 获取方块 ID 对应的流体类型：'water' | 'lava' | null。
 * @param {string} blockId
 * @returns {'water'|'lava'|null}
 */
export function getFluidType(blockId) {
  if (typeof blockId !== 'string') return null
  if (WATER_BLOCKS.has(blockId)) return WATER
  if (LAVA_BLOCKS.has(blockId)) return LAVA
  return null
}

/**
 * 判断 voxel 是否为含水方块（`properties.waterlogged === 'true'` 或天然含水植物）。
 * 流体方块自身不算含水方块。
 * @param {object} voxel
 * @returns {boolean}
 */
export function isWaterlogged(voxel) {
  if (!voxel || typeof voxel !== 'object') return false
  if (voxel.properties && voxel.properties.waterlogged === 'true') return true
  const id = normalizeId(voxel.block)
  return NATURAL_WATERLOGGED.has(id)
}

/**
 * 读取流体 level：0 = 源头，1..7 = 水平流动，8..15 = 垂直下落水柱。
 * 无 level 属性或非法值时默认为 0（源头）；合法范围 0..15。
 * @param {object} voxel
 * @returns {number}
 */
export function getFluidLevel(voxel) {
  if (!voxel || typeof voxel !== 'object') return 0
  const raw = voxel.properties?.level
  if (raw === undefined || raw === null || raw === '') return 0
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 15) return 0
  return n
}

/**
 * 判断流体能否进入目标格。仅“空气/空白”可进入（保守策略：绝不冲毁用户已有方块）。
 * @param {string} blockId
 * @param {object} [properties]
 * @returns {boolean}
 */
export function canFluidEnter(blockId, properties) {
  if (blockId === undefined || blockId === null || blockId === '') return true
  return AIR_BLOCKS.has(blockId)
}

/**
 * 清除所有“旧衍生流动流体”（level >= 1 的水/岩浆），保留全部非流体方块、
 * 全部流体源头（level === 0）与全部含水方块（waterlogged === 'true' 或天然含水植物）。
 * @param {object[]} voxels
 * @returns {{ voxels: object[], removedCount: number }}
 */
export function clearFlowingFluids(voxels) {
  if (!Array.isArray(voxels)) return { voxels: [], removedCount: 0 }
  const out = []
  let removedCount = 0
  for (const voxel of voxels) {
    if (!voxel || typeof voxel !== 'object') continue
    const fluid = getFluidType(voxel.block)
    if (fluid && getFluidLevel(voxel) >= 1) {
      removedCount++
      continue
    }
    out.push(voxel)
  }
  return { voxels: out, removedCount }
}

function computeBounds(voxels, rawBounds) {
  if (rawBounds && typeof rawBounds === 'object') {
    const b = {}
    for (const k of ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ']) {
      const v = rawBounds[k]
      if (!Number.isFinite(Number(v))) return null
      b[k] = Math.floor(Number(v))
    }
    if (b.minX > b.maxX || b.minY > b.maxY || b.minZ > b.maxZ) return null
    return clampBounds(b)
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const voxel of voxels) {
    if (!voxel || typeof voxel !== 'object') continue
    const x = num(voxel.x), y = num(voxel.y), z = num(voxel.z)
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) {
    return { minX: -DEFAULT_MARGIN, maxX: DEFAULT_MARGIN, minY: 0, maxY: DEFAULT_MARGIN, minZ: -DEFAULT_MARGIN, maxZ: DEFAULT_MARGIN }
  }
  return clampBounds({
    minX: Math.floor(minX) - DEFAULT_MARGIN,
    maxX: Math.floor(maxX) + DEFAULT_MARGIN,
    minY: Math.min(0, Math.floor(minY) - DEFAULT_MARGIN),
    maxY: Math.floor(maxY) + DEFAULT_MARGIN,
    minZ: Math.floor(minZ) - DEFAULT_MARGIN,
    maxZ: Math.floor(maxZ) + DEFAULT_MARGIN
  })
}

function clampBounds(b) {
  const wrap = (lo, hi) => {
    if (hi - lo + 1 <= MAX_DIM) return [lo, hi]
    const mid = Math.floor((lo + hi) / 2)
    const start = mid - Math.floor(MAX_DIM / 2)
    return [start, start + MAX_DIM - 1]
  }
  const [minX, maxX] = wrap(b.minX, b.maxX)
  const [minZ, maxZ] = wrap(b.minZ, b.maxZ)
  let minY = Math.max(b.minY, WORLD_MIN_Y)
  let maxY = Math.min(b.maxY, WORLD_MAX_Y)
  if (minY > maxY) minY = maxY
  return { minX, maxX, minY, maxY, minZ, maxZ }
}

/**
 * 原版 Minecraft 流体流动性模拟（确定性、无副作用）。
 *
 * @param {object[]} voxels - 已有方块数组 `{ x, y, z, block, properties? }`
 * @param {object} [options]
 * @param {object} [options.bounds] - 可选 `{ minX, maxX, minY, maxY, minZ, maxZ }`
 * @param {number} [options.maxBlocks=MAX_BLOCKS] - 结果方块数硬上限
 * @param {number} [options.maxSteps=24] - 最大模拟 tick 数
 * @param {boolean} [options.includeLava=true] - 是否同时模拟岩浆
 * @param {boolean} [options.infiniteSource=false] - 是否启用无限水源
 * @returns {{ voxels: object[], addedCount: number, updatedCount: number, removedCount: number, sourceCount: number, flowingCount: number }}
 */
export function simulateFluids(voxels, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const maxBlocks = Math.max(0, Math.floor(num(opts.maxBlocks, MAX_BLOCKS)))
  const maxSteps = Math.max(0, Math.floor(num(opts.maxSteps, 24)))
  const includeLava = opts.includeLava !== false
  const infiniteSource = opts.infiniteSource === true

  const input = Array.isArray(voxels) ? voxels.filter(v => v && typeof v === 'object') : []
  const bounds = computeBounds(input, opts.bounds) ?? computeBounds(input, null)

  // ---- 1. 清理旧衍生流体，建立固定表 ----
  // fixed: key → { voxel, kind: 'solid' | 'source' | 'waterlogged', fluid: 'water'|'lava'|null }
  const fixed = new Map()
  const order = [] // 输入中“将被保留”的 key 顺序（固定方块 + 源头/含水方块）
  const prevFlowing = new Map() // 输入中原有的衍生流动流体：key → { type, level }（仅用于最后差分）
  const emittedKeys = new Set()
  for (const voxel of input) {
    const x = coord(voxel.x), y = coord(voxel.y), z = coord(voxel.z)
    const key = voxelKey(x, y, z)
    const fluid = getFluidType(voxel.block)
    if (fluid) {
      if (fluid === LAVA && !includeLava) {
        fixed.set(key, { voxel, kind: 'solid', fluid: LAVA })
        order.push(key)
        continue
      }
      if (getFluidLevel(voxel) >= 1) {
        // 旧衍生流动流体：绝不作为新流体种子。只记入 prevFlowing 供差分统计；
        // 本次模拟完全由真实源头（level 0）与含水方块重新确定性扩散得出。
        prevFlowing.set(key, { type: fluid, level: getFluidLevel(voxel) })
        continue
      }
      fixed.set(key, { voxel, kind: 'source', fluid })
      order.push(key)
      continue
    }
    if (isWaterlogged(voxel)) {
      fixed.set(key, { voxel, kind: 'waterlogged', fluid: WATER })
      order.push(key)
      continue
    }
    fixed.set(key, { voxel, kind: 'solid', fluid: null })
    order.push(key)
  }
  // 输入中的旧衍生流动流体（level >= 1）已在第 1 步记入 prevFlowing 并丢弃，不参与扩散。

  // ---- 2. 流动流体表：key → level（1..15），类型记录在 flowingType ----  // 初始为空：所有流动流体均由真实源头（level 0）/含水方块确定性扩散得出，绝不把旧流动水当种子。
  // 因此挖掉水源后下游水立刻干涸，放上挡水块下游立刻截断。
  const flowing = new Map()
  const flowingType = new Map()

  const inBounds = (x, y, z) =>
    x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY && z >= bounds.minZ && z <= bounds.maxZ

  // ---- 超预算保护 ----
  // fixed（原有固体、水源、含水方块及无限水源升级格）永不截断、永不丢失；
  // maxBlocks 仅限制「新增流动流体」：flowing.size ≤ maxBlocks - fixed.size。
  const fixedLimit = Math.max(0, maxBlocks - fixed.size)
  const betterFluid = (candidate, current) => {
    if (!current) return true
    if (candidate.type !== current.type) return false
    if (current.level >= 8) return candidate.level >= 8 ? candidate.level < current.level : false // 下落水柱不被水平流动覆盖
    if (candidate.level >= 8) return true // 统一优先级：同格垂直下落 level 8 优先于水平扩散，与源顺序无关
    return candidate.level < current.level
  }

  // 只有含水方块能从有碰撞的格子向外扩散。fluid-faces 按 ID 和属性缓存六面，
  // 同一格在后续轮次直接复用结果。寻路首步之后只经过非固定格，均无遮挡。
  function slopeInfo(x, y, z, type, selfFaces, maxDist = SLOPE_DISTANCE[type]) {
    const keyOf = (nx, nz) => voxelKey(nx, y, nz)
    const isAir = (nx, nz) => inBounds(nx, y, nz) && !fixed.has(keyOf(nx, nz))
    const isDrop = (nx, nz) => {
      const by = y - 1
      return !(by >= bounds.minY && inBounds(nx, by, nz) && fixed.has(voxelKey(nx, by, nz)))
    }
    const drops = new Set()
    const dirDrops = new Map()
    let best = Infinity
    for (const [dx, dz, dir] of DIRS) {
      if (selfFaces[dir] || !isAir(x + dx, z + dz)) continue
      const visited = new Set([keyOf(x, z)])
      let frontier = [[x + dx, z + dz]]
      for (let step = 1; step <= maxDist && frontier.length; step++) {
        const next = []
        for (const [fx, fz] of frontier) {
          const fk = keyOf(fx, fz)
          if (visited.has(fk)) continue
          visited.add(fk)
          if (isDrop(fx, fz)) {
            drops.add(fk)
            const dk = `${dx},${dz}`
            const prev = dirDrops.get(dk)
            if (prev === undefined || step < prev) dirDrops.set(dk, step)
            if (step < best) best = step
            continue
          }
          for (let di = 0; di < DIRS.length; di++) {
            const [ex, ez] = DIRS[di]
            const nx2 = fx + ex, nz2 = fz + ez
            if (visited.has(keyOf(nx2, nz2))) continue
            if (isAir(nx2, nz2)) next.push([nx2, nz2])
          }
        }
        frontier = next
      }
    }
    if (!drops.size) return null
    const dirs = DIRS.filter(([dx, dz]) => dirDrops.get(`${dx},${dz}`) === best)
    return { dirs, drops }
  }

  // ---- 3. 固定点迭代 ----
  // 每轮以“源头/含水方块 + 当前所有流动流体”为种子，按原版规则向下方/水平传播：
  // 本轮新生成的流动流体先写入 proposed，轮末合并进 flowing，下一轮再继续传播。
  // 当一轮内没有任何变化（changed=false）时提前结束；最多 maxSteps 轮。
  let steps = 0
  for (; steps < maxSteps; steps++) {
    let changed = false
    const proposed = new Map() // key → { type, level }（本轮最佳候选）
    let added = 0
    const propose = (key, type, level) => {
      if (level < 1 || level > 15) return false
      if (fixed.has(key)) return false
      const existing = flowing.has(key) ? { type: flowingType.get(key), level: flowing.get(key) } : null
      const pending = proposed.get(key) ?? null
      if (existing && !betterFluid({ type, level }, existing)) return false
      if (pending && !betterFluid({ type, level }, pending)) return false
      if (!existing && !pending) {
        if (flowing.size + added >= fixedLimit) return false // 超预算：只拦截新增流动水，绝不动固定方块
        added++
      }
      proposed.set(key, { type, level })
      changed = true
      return true
    }

    // 收集“种子”：固定表里的源头 / 含水方块 + 当前流动流体
    const queue = []
    const seen = new Set()
    const push = (x, y, z, type) => {
      const k = voxelKey(x, y, z)
      if (seen.has(k)) return
      seen.add(k)
      queue.push({ x, y, z, type })
    }
    for (const key of order) {
      const f = fixed.get(key)
      if (f.kind === 'source' || f.kind === 'waterlogged') {
        const [x, y, z] = decodeVoxelKey(key)
        push(x, y, z, f.kind === 'source' ? f.fluid : WATER)
      }    }
    for (const key of flowing.keys()) {
      const [x, y, z] = decodeVoxelKey(key)
      push(x, y, z, flowingType.get(key))
    }

    let head = 0
    while (head < queue.length) {
      const { x, y, z, type } = queue[head++]
      const key = voxelKey(x, y, z)
      let level
      const f = fixed.get(key)
      if (f) {
        if (f.kind === 'source' || f.kind === 'waterlogged') level = 0
        else continue // 固体
      } else {
        level = flowing.get(key)
        if (level === undefined) continue
      }
      const belowY = y - 1
      const belowKey = belowY >= bounds.minY && inBounds(x, belowY, z) ? voxelKey(x, belowY, z) : null
      const belowEnterable = belowKey !== null && !fixed.has(belowKey)
      let selfFaces = NO_FACES
      if (f?.kind === 'waterlogged') {
        f.faces ??= getFaceOcclusionFlags(f.voxel.block, f.voxel.properties)
        selfFaces = f.faces
      }

      if (level < 8) {
        // ---- 垂直优先：正下方可进入（空气）且不被“本格底面 + 下方顶面”合并遮挡 → 生成下落水柱（level 8） ----
        // 原版：canPassThroughWall(Direction.DOWN, ...)（与 canHoldFluid 的合并遮挡判断）。
        // 树叶/铜格栅等完整方块底面完整遮挡 → 不向下流；下半砖底面完整 → 不向下流；
        // 上半砖底面只有一半（不完整）→ 可向下流。
        const canFall = belowEnterable && !selfFaces.down
        if (canFall) {
          propose(belowKey, type, 8)
          // 水平流动水（level 1..7）下方为空 → 只下落，不向四周摊开
          if (level >= 1) continue
          // 源头（level 0）下方为空 → 仍会向四周水平扩散（原版水在源头处会同时下流与四流）
        }
      } else {
        // 下落水柱（level >= 8）：
        //   - 下方仍是空白 → 继续向下生成 level 8（下一 tick 继续下落），本格不水平扩散；
        //   - 下方被固定方块占据/到达底 → 落地后整格向四邻水平扩散。
        if (belowEnterable) {
          propose(belowKey, type, 8)
          continue
        }
      }

      // ---- 水平扩散 ----
      const isFalling = level >= 8
      const base = isFalling ? 0 : level
      const nextLevel = base + DROP_OFF[type]
      if (nextLevel > MAX_HORIZONTAL[type]) continue

      // 下坡寻路：4 格内存在更短的跌落点则只流向最近跌落方向，并延伸流向可达的跌落点（可绕拐角）
      const slope = slopeInfo(x, y, z, type, selfFaces)
      let candidates = DIRS
      if (slope) {
        candidates = [...slope.dirs]
        const dirSet = new Set(slope.dirs.map(([dx, dz]) => dx + ',' + dz))
        for (const [dx, dz, dir] of DIRS) {
          if (dirSet.has(dx + ',' + dz)) continue
          if (!inBounds(x + dx, y, z + dz)) continue
          if (slope.drops.has(voxelKey(x + dx, y, z + dz))) candidates.push([dx, dz, dir])
        }
      }

      for (const [dx, dz, dir] of candidates) {
        const nx = x + dx, nz = z + dz
        if (!inBounds(nx, y, nz)) continue
        const nk = voxelKey(nx, y, nz)
        if (fixed.has(nk)) continue // 绝不冲毁/覆盖已有固定方块
        if (selfFaces[dir]) continue
        propose(nk, type, nextLevel)
      }
    }

    // 应用本轮结果（若存在变更）：本轮最优候选覆盖旧值（更远的旧流动水被淘汰）
    if (changed) {
      for (const [key, { type, level }] of proposed) {
        flowing.set(key, level)
        flowingType.set(key, type)
      }
    }

    // 3.4 可选无限水源：流动水格若水平相邻 ≥2 个同种水源（源头或含水方块/升级水源）且下方为固体或水源 → 升级为源头
    if (infiniteSource) {
      for (const [key, lv] of [...flowing]) {
        if (flowingType.get(key) !== WATER) continue
        if (lv < 1 || lv > 7) continue
        const [x, y, z] = decodeVoxelKey(key)
        let adjSources = 0
        for (const [dx, dz] of DIRS) {
          const f = fixed.get(voxelKey(x + dx, y, z + dz))
          if (f && (f.kind === 'source' || f.kind === 'waterlogged') && f.fluid === WATER) adjSources++
        }
        if (adjSources < 2) continue
        // 正下方为固体或水源（含含水方块）
        const bf = fixed.get(voxelKey(x, y - 1, z))
        if (!(bf && (bf.kind === 'solid' || bf.kind === 'source' || bf.kind === 'waterlogged'))) continue
        // 升级为源头：移出流动表，加入固定表（保留为源头后，输出行为与 input 中源头一致）
        flowing.delete(key)
        flowingType.delete(key)
        fixed.set(key, { voxel: { x, y, z, block: WATER, properties: { level: '0' } }, kind: 'source', fluid: WATER })
        changed = true
      }
    }

    if (!changed) break
  }

  // 固定分数（fixed）永不截断；流动流体上限已由 fixedLimit 约束（被预算拦下的流动水未进入输出）。

  // ---- 4. 差分统计：最终 flowing 逐键对比输入原有的 prevFlowing ----
  let addedCount = 0
  let updatedCount = 0
  let removedCount = 0
  for (const [key, now] of flowing) {
    const prev = prevFlowing.get(key)
    if (!prev) addedCount++
    else if (prev.type !== flowingType.get(key) || prev.level !== now) updatedCount++
  }
  for (const key of prevFlowing.keys()) {
    if (!flowing.has(key)) removedCount++
  }

  // ---- 4. 结果组装 ----
  const result = []
  let sourceCount = 0
  let flowingCount = 0

  // 4.1 按输入顺序输出“保留项”（固定方块 + 源头 + 含水方块）
  for (const key of order) {
    if (emittedKeys.has(key)) continue
    const entry = fixed.get(key)
    if (!entry || !entry.voxel) continue
    result.push(entry.voxel)
    emittedKeys.add(key)
  }
  // 4.1b 无限水源升级等“新增源头”（不在 order 中的固定条目）
  for (const [key, entry] of fixed) {
    if (emittedKeys.has(key)) continue
    if (!entry.voxel) continue
    result.push(entry.voxel)
    emittedKeys.add(key)
  }
  // 4.2 再输出流动流体（按 key 升序，确定性）
  const flowingKeys = Array.from(flowing.keys()).sort((a, b) => a - b)
  for (const key of flowingKeys) {
    if (emittedKeys.has(key)) continue
    if (fixed.has(key)) continue
    const [x, y, z] = decodeVoxelKey(key)
    const type = flowingType.get(key)
    const lv = flowing.get(key)
    result.push({ x, y, z, block: type, properties: { level: String(lv) } })
    flowingCount++
  }
  // 4.3 统计源头（固定表里的 source/waterlogged；含水方块也计入“源头类”）
  for (const entry of fixed.values()) {
    if (entry.kind === 'source' || entry.kind === 'waterlogged') sourceCount++
  }

  return {
    voxels: result,
    addedCount,
    updatedCount,
    removedCount,
    sourceCount,
    flowingCount
  }
}

/**
 * 计算流体表面的几何高度与流动方向（供 3D 渲染器构建连续水面网格与流动 UV 动画）。
 * 高性能：纯数值运算，不创建多余大对象。
 *
 * @param {object} voxel - 当前流体或含水方块 `{ x, y, z, block, properties }`
 * @param {(x:number,y:number,z:number)=>object|null} getVoxelAt
 * @returns {{
 *   fluidType: 'water'|'lava',
 *   level: number,
 *   isFalling: boolean,
 *   isWaterlogged: boolean,
 *   corners: { nw: number, ne: number, se: number, sw: number },
 *   flowX: number,
 *   flowZ: number,
 *   flowSpeed: number
 * }}
 */
export function computeFluidSurface(voxel, getVoxelAt) {
  const type = getFluidType(voxel?.block) || (isWaterlogged(voxel) ? WATER : WATER)
  const level = getFluidLevel(voxel)
  const waterlogged = isWaterlogged(voxel)
  const x = coord(voxel?.x), y = coord(voxel?.y), z = coord(voxel?.z)
  const at = (dx, dy, dz) => {
    if (typeof getVoxelAt !== 'function') return null
    const v = getVoxelAt(x + dx, y + dy, z + dz)
    return v && typeof v === 'object' ? v : null
  }

  const sameFluid = (v) => {
    if (!v || typeof v !== 'object') return false
    const t = getFluidType(v.block)
    if (t) return t === type
    return type === WATER && isWaterlogged(v)
  }

  // 邻格液面高度（0..1）；非同种流体 → 0（在顶角平均时拉低斜坡）
  const hOf = (v) => {
    if (!v || typeof v !== 'object') return 0
    const t = getFluidType(v.block)
    if (t) {
      if (t !== type) return 0
      const lv = getFluidLevel(v)
      if (lv >= 8) return 1
      if (lv === 0) return 8 / 9
      return Math.max(0, (8 - lv) / 9)
    }
    if (type === WATER && isWaterlogged(v)) return 8 / 9
    return 0
  }

  const own = hOf(voxel)
  const aboveSame = sameFluid(at(0, 1, 0))
  let corners
  if (aboveSame) {
    // 上方也是同种流体 → 四角全 1.0
    corners = { nw: 1, ne: 1, se: 1, sw: 1 }
  } else {
    const n = hOf(at(0, 0, -1))
    const s = hOf(at(0, 0, 1))
    const w = hOf(at(-1, 0, 0))
    const e = hOf(at(1, 0, 0))
    const nw = hOf(at(-1, 0, -1))
    const ne = hOf(at(1, 0, -1))
    const se = hOf(at(1, 0, 1))
    const sw = hOf(at(-1, 0, 1))
    corners = {
      nw: (own + n + w + nw) / 4,
      ne: (own + n + e + ne) / 4,
      se: (own + s + e + se) / 4,
      sw: (own + s + w + sw) / 4
    }
    // 四周均无同种流体（孤立水源或孤立下落柱）：保持自身完整液面
    const anySame = n > 0 || s > 0 || e > 0 || w > 0 || nw > 0 || ne > 0 || se > 0 || sw > 0
    if (!anySame) {
      const self = own || 1
      corners = { nw: self, ne: self, se: self, sw: self }
    }
  }

  const isFalling = level >= 8 || aboveSame

  // 流动方向：由边邻四格高度差决定（从高到低流动方向）。
  const hN = hOf(at(0, 0, -1))
  const hS = hOf(at(0, 0, 1))
  const hW = hOf(at(-1, 0, 0))
  const hE = hOf(at(1, 0, 0))

  let flowX = 0
  let flowZ = 0
  let flowSpeed = 0

  if (isFalling) {
    flowSpeed = 1.4 // 瀑布急流
  } else if (level === 0 || waterlogged) {
    flowSpeed = 0 // 源头 / 含水方块：静止微动
  } else {
    const gx = hW - hE // 西高东低 → 水向东流（+X）
    const gz = hN - hS // 北高南低 → 水向南流（+Z）
    const mag = Math.hypot(gx, gz)
    if (mag > 1e-6) {
      flowX = gx / mag
      flowZ = gz / mag
      flowSpeed = Math.min(1, 0.4 + mag * 0.8)
    } else {
      // 无高度差（孤立水平流动）：按 level 估计流速
      flowSpeed = 0.5 + (7 - Math.min(7, level)) / 14
    }
  }

  return {
    fluidType: type,
    level,
    isFalling,
    isWaterlogged: waterlogged,
    corners,
    flowX: clamp(flowX, -1, 1),
    flowZ: clamp(flowZ, -1, 1),
    flowSpeed
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}
