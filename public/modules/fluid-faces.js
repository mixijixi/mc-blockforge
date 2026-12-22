// 原版 Minecraft（Java Edition）流体「墙面穿透」判定：方块碰撞形状 → 每个面是否完整遮挡
//
// 对应原版方法：
//   • FlowingFluid.canPassThroughWall(direction, level, pos, state, spreadPos, spreadState)
//       = !Shapes.faceShapeOccludes(blockState.getFaceOcclusionShape(direction),
//                                   spreadState.getFaceOcclusionShape(direction.getOpposite()))
//     （旧版本为 Shapes.mergedFaceOccludes(...)）
//       → A 在方向 d 的面 与 B 在 -d 的面 合并后必须**不完全遮挡**，水才能从 A 流到 B。
//   • FlowingFluid.canHoldFluid / canHoldSpecificFluid
//       → 目标格必须能容纳该流体：空气/可被替换的方块，或本身已含同种流体；
//         含水方块与实心方块都不能被“流入”（见 fluid-sim.js 的 fixed 表与 canFluidEnter）。
//
// 本模块只负责第一个问题：**某方块状态在每个方向上的「面形状是否完整遮住 16×16 的面」**。
// 原版 getFaceOcclusionShape 的返回约定（以 NORTH 面为例）：
//   • 完整方块 / 非完整立方体（方块本体）→ 返回整个面形状（full face）→ 该面「完整遮挡」
//   • 体素形状（台阶、楼梯、活板门、箱子……）→ 返回 getOcclusionShape() 在该面上的投影
//   • 大多数非满块返回 Shapes.empty()（铁轨、红石、告示牌、梯子、海草、墙、链、避雷针、灯笼……）
//   ⇒ 「是否完整遮挡」等价于「碰撞/遮挡形状在该方向上的投影是否覆盖整张 16×16 的面」。
// 本模块用「以方块为单位的轴对齐盒子列表」描述碰撞形状，再逐面计算投影覆盖率。
//
// 坐标系（与体素沙盘一致）：x∈[0,1] 向东(+X)，y∈[0,1] 向上(+Y)，z∈[0,1] 向南(+Z)。
//   NORTH = -Z 面，SOUTH = +Z 面，WEST = -X 面，EAST = +X 面，DOWN = -Y 面，UP = +Y 面。
//
// 未知方块策略（保守）：
//   • 名字像完整实心方块（砖、石、木、矿、羊毛、混凝土……）→ 六面全部完整遮挡
//   • 名字像明显的非完整方块（台阶/楼梯/活板门/门/栅栏/墙/玻璃板/铁栏杆/箱子/告示牌/梯子/
//     铁轨/按钮/拉杆/花/海草/藤蔓/链/避雷针/灯笼……）→ 不遮挡（各面 false）
//   • 其余未知方块 → 按完整实心方块处理（原版中“完整方块”占绝大多数）

/** 六方向键（顺序固定） */
export const FACE_DIRS = Object.freeze(['down', 'up', 'north', 'south', 'west', 'east'])

const OPPOSITE = Object.freeze({
  down: 'up', up: 'down', north: 'south', south: 'north', west: 'east', east: 'west'
})

/**
 * 每个方向对应的「平面轴 / 面值 / 面上两个横向轴」：
 *   planeAxis ∈ {0:x, 1:y, 2:z}；planeVal ∈ {0, 1} 表示该轴上的 0 面或 1 面；
 *   u、v 为该面内两个横向坐标轴的编号（对应盒子的 u、v 分量）。
 */
const FACE_PLANE = Object.freeze({
  down: { axis: 1, val: 0, u: 0, v: 2 },
  up: { axis: 1, val: 1, u: 0, v: 2 },
  north: { axis: 2, val: 0, u: 0, v: 1 },
  south: { axis: 2, val: 1, u: 0, v: 1 },
  west: { axis: 0, val: 0, u: 2, v: 1 },
  east: { axis: 0, val: 1, u: 2, v: 1 }
})

/** 六面全遮挡 / 全不遮挡 的共享只读常量 */
export const FULL_FACES = Object.freeze({ down: true, up: true, north: true, south: true, west: true, east: true })
export const NO_FACES = Object.freeze({ down: false, up: false, north: false, south: false, west: false, east: false })

const EPS = 1e-9
const HALF = 0.5

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

/** 标准化方块 id：去空白、转小写、去掉 `minecraft:` 前缀 */
export function normalizeBlockId(raw) {
  if (typeof raw !== 'string') return ''
  const s = raw.trim().toLowerCase()
  if (!s) return ''
  return s.startsWith('minecraft:') ? s.slice('minecraft:'.length) : s
}

function propStr(props, key, def) {
  const v = props?.[key]
  return v === undefined || v === null || v === '' ? def : String(v).toLowerCase()
}

function propNum(props, key, def) {
  const v = props?.[key]
  if (v === undefined || v === null || v === '') return def
  if (v === true) return 1
  if (v === false) return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

function propBool(props, key, def) {
  const v = props?.[key]
  if (v === undefined || v === null || v === '') return def
  if (typeof v === 'boolean') return v
  const s = String(v).toLowerCase()
  if (s === 'true' || s === '1') return true
  if (s === 'false' || s === '0') return false
  return def
}

/** 盒子：[x0, y0, z0, x1, y1, z1]，按方块为单位，栅栏门可高于 1 */
const box = (x0, y0, z0, x1, y1, z1) => [x0, y0, z0, x1, y1, z1]
const unitBox = () => [box(0, 0, 0, 1, 1, 1)]

// ---------------------------------------------------------------------------
// 盒子 → 六面完整遮挡
// ---------------------------------------------------------------------------

/** 合并共面/相邻盒子（两块拼接刚好铺满整面时也能正确判定） */
function mergeBoxes(boxes) {
  const out = []
  for (const b of boxes) {
    let merged = false
    for (let i = 0; i < out.length; i++) {
      const o = out[i]
      if (o[0] === b[0] && o[1] === b[1] && o[2] === b[2] && o[3] === b[3] && o[4] === b[4] && o[5] === b[5]) {
        merged = true
        break
      }
      if (o[1] === b[1] && o[2] === b[2] && o[4] === b[4] && o[5] === b[5] && (o[3] === b[0] || o[0] === b[3])) {
        out[i] = [Math.min(o[0], b[0]), o[1], o[2], Math.max(o[3], b[3]), o[4], o[5]]
        merged = true
        break
      }
      if (o[0] === b[0] && o[2] === b[2] && o[3] === b[3] && o[5] === b[5] && (o[4] === b[1] || o[1] === b[4])) {
        out[i] = [o[0], Math.min(o[1], b[1]), o[2], o[3], Math.max(o[4], b[4]), o[5]]
        merged = true
        break
      }
      if (o[0] === b[0] && o[1] === b[1] && o[3] === b[3] && o[4] === b[4] && (o[5] === b[2] || o[2] === b[5])) {
        out[i] = [o[0], o[1], Math.min(o[2], b[2]), o[3], o[4], Math.max(o[5], b[5])]
        merged = true
        break
      }
    }
    if (!merged) out.push(b)
  }
  return out
}

/**
 * 判断盒子的并集是否完整覆盖指定方向的那张面（16×16 整面）。
 * 先把所有「贴在该面上」的盒子投影成面内矩形，按矩形边界切成网格，逐单元检查覆盖。
 * 面内矩形用 [u0, v0, u1, v1] 表示（u/v 为横向坐标轴的编号）。
 */
function faceFullyCovered(boxes, dir) {
  if (!Array.isArray(boxes) || boxes.length === 0) return false
  const p = FACE_PLANE[dir]
  if (!p) return false
  const a = p.axis
  const u = p.u
  const v = p.v
  // 只保留「贴在该面上」的盒子（其平面轴范围触及该面）
  const rects = []
  for (const b of boxes) {
    const lo = b[a]
    const hi = b[a + 3]
    if (p.val === 0 ? lo > EPS : hi < 1 - EPS) continue
    rects.push([b[u], b[v], b[u + 3], b[v + 3]])
  }
  if (rects.length === 0) return false

  // 单个盒子就覆盖整面 → 快速路径
  for (const r of rects) {
    if (r[0] <= EPS && r[1] <= EPS && r[2] >= 1 - EPS && r[3] >= 1 - EPS) return true
  }

  // 网格切分（含 0、1 与所有边界）
  const us = [0, 1]
  const vs = [0, 1]
  for (const r of rects) {
    if (r[0] > EPS && r[0] < 1 - EPS) us.push(r[0])
    if (r[2] > EPS && r[2] < 1 - EPS) us.push(r[2])
    if (r[1] > EPS && r[1] < 1 - EPS) vs.push(r[1])
    if (r[3] > EPS && r[3] < 1 - EPS) vs.push(r[3])
  }
  const sortedUnique = (arr) => {
    arr.sort((x, y) => x - y)
    const out = []
    for (const x of arr) if (!out.length || x - out[out.length - 1] > EPS) out.push(x)
    return out
  }
  const U = sortedUnique(us)
  const V = sortedUnique(vs)
  for (let i = 0; i < U.length - 1; i++) {
    for (let j = 0; j < V.length - 1; j++) {
      const u0 = U[i] + EPS
      const u1 = U[i + 1] - EPS
      const v0 = V[j] + EPS
      const v1 = V[j + 1] - EPS
      if (u1 <= u0 || v1 <= v0) continue // 退化单元（点/线）
      let covered = false
      for (const r of rects) {
        if (r[0] <= u0 + EPS && r[2] >= u1 - EPS && r[1] <= v0 + EPS && r[3] >= v1 - EPS) {
          covered = true
          break
        }
      }
      if (!covered) return false
    }
  }
  return true
}

/** 由盒子列表计算六面完整遮挡标记 */
function facesFromBoxes(rawBoxes) {
  const boxes = mergeBoxes(rawBoxes)
  const faces = {}
  for (const dir of FACE_DIRS) faces[dir] = faceFullyCovered(boxes, dir)
  return Object.freeze(faces)
}

// ---------------------------------------------------------------------------
// 方块族几何
// ---------------------------------------------------------------------------

/** 台阶：type=bottom（默认）→ 下半格；type=top → 上半格；type=double → 整块 */
function slabBoxes(props) {
  const type = propStr(props, 'type', 'bottom')
  if (type === 'top') return [box(0, HALF, 0, 1, 1, 1)]
  if (type === 'double') return unitBox()
  return [box(0, 0, 0, 1, HALF, 1)]
}

/** 关闭时覆盖整个顶面或底面，打开时靠在 facing 的反侧。 */
function trapdoorBoxes(props) {
  const thickness = 3 / 16
  if (!propBool(props, 'open', false)) {
    const y = propStr(props, 'half', 'bottom') === 'top' ? 1 - thickness : 0
    return [box(0, y, 0, 1, y + thickness, 1)]
  }
  return verticalPlate(OPPOSITE[propStr(props, 'facing', 'north')])
}

function verticalPlate(side) {
  const thickness = 3 / 16
  const wall = FACE_PLANE[side] || FACE_PLANE.south
  const plate = box(0, 0, 0, 1, 1, 1)
  if (wall.val === 0) plate[wall.axis + 3] = thickness
  else plate[wall.axis] = 1 - thickness
  return [plate]
}

// 楼梯的非底座层由四个象限组成。沿上行方向看，外角占一个象限，内角占三个。
const LEFT_OF = { north: 'west', west: 'south', south: 'east', east: 'north' }

function stairsBoxes(props) {
  const direction = propStr(props, 'facing', 'north')
  const facing = Object.hasOwn(LEFT_OF, direction) ? direction : 'north'
  const shape = propStr(props, 'shape', 'straight')
  const top = propStr(props, 'half', 'bottom') === 'top'
  const base = box(0, top ? HALF : 0, 0, 1, top ? 1 : HALF, 1)
  const left = LEFT_OF[facing]
  const right = OPPOSITE[left]
  function quarter(front, side) {
    const x = front === 'east' || side === 'east' ? HALF : 0
    const z = front === 'south' || side === 'south' ? HALF : 0
    return box(x, top ? 0 : HALF, z, x + HALF, top ? HALF : 1, z + HALF)
  }
  if (shape === 'outer_left') return [base, quarter(facing, left)]
  if (shape === 'outer_right') return [base, quarter(facing, right)]
  const boxes = [base, quarter(facing, left), quarter(facing, right)]
  if (shape === 'inner_left') boxes.push(quarter(OPPOSITE[facing], left))
  if (shape === 'inner_right') boxes.push(quarter(OPPOSITE[facing], right))
  return boxes
}

/** ChestBlock 的半箱延伸至接缝，顶端仍留 2/16，接缝不会完全挡水。 */
function chestBoxes(id, props) {
  const bounds = box(1 / 16, 0, 1 / 16, 15 / 16, 14 / 16, 15 / 16)
  const type = propStr(props, 'type', 'single')
  if (id !== 'ender_chest' && (type === 'left' || type === 'right')) {
    const clockwise = { north: 'east', east: 'south', south: 'west', west: 'north' }
    const facing = propStr(props, 'facing', 'north')
    const right = Object.hasOwn(clockwise, facing) ? clockwise[facing] : 'east'
    const seam = FACE_PLANE[type === 'left' ? right : OPPOSITE[right]]
    bounds[seam.axis + 3 * seam.val] = seam.val
  }
  return [bounds]
}

/** 关闭时碰撞盒居中，厚 4/16、高 24/16，打开时无碰撞。 */
function fenceGateBoxes(props) {
  if (propBool(props, 'open', false)) return []
  const facing = propStr(props, 'facing', 'north')
  return facing === 'east' || facing === 'west'
    ? [box(6 / 16, 0, 0, 10 / 16, 1.5, 1)]
    : [box(0, 0, 6 / 16, 1, 1.5, 10 / 16)]
}

/** 门的上下两块各占整格高度，开门时门板贴在铰链一侧。 */
function doorBoxes(props) {
  const direction = propStr(props, 'facing', 'north')
  const facing = Object.hasOwn(LEFT_OF, direction) ? direction : 'north'
  if (!propBool(props, 'open', false)) return verticalPlate(OPPOSITE[facing])
  const left = LEFT_OF[facing]
  return verticalPlate(propStr(props, 'hinge', 'left') === 'right' ? OPPOSITE[left] : left)
}

// ---------------------------------------------------------------------------
// 方块族识别
// ---------------------------------------------------------------------------

function isLeavesId(id) {
  return id === 'leaves' || /_leaves$/.test(id)
}
function isStairsId(id) {
  return /_stairs$/.test(id)
}
function isSlabId(id) {
  return /_slab$/.test(id)
}
function isTrapdoorId(id) {
  return /_trapdoor$/.test(id)
}
function isDoorId(id) {
  return /_door$/.test(id)
}
function isFenceGateId(id) {
  return /_fence_gate$/.test(id)
}
function isFenceId(id) {
  return /_fence$/.test(id) || id === 'fence'
}
function isWallId(id) {
  return /_wall$/.test(id) && !/_(wall_)?(sign|banner|hanging_sign)$/.test(id)
}
function isPaneId(id) {
  return /_pane$/.test(id)
}
function isBarsId(id) {
  return /_bars$/.test(id)
}
function isChainId(id) {
  return id === 'chain' || /_chain$/.test(id)
}
function isChestId(id) {
  return id === 'chest' || id.endsWith('_chest')
}
function isSignId(id) {
  return /_(hanging_)?sign$/.test(id)
}
function isRailId(id) {
  return /_rail$/.test(id) || id === 'rail'
}
function isButtonOrLeverId(id) {
  return /_button$/.test(id) || id === 'lever'
}
function isHeadId(id) {
  return /_(head|skull)$/.test(id)
}
function isCandleId(id) {
  return id === 'candle' || /_candle$/.test(id) || /_candle_cake$/.test(id)
}

// 无碰撞 / 只有极薄碰撞（不遮挡任何完整面）的方块 id 集合（按前缀/全集）
const NO_COLLISION_IDS = new Set([
  // 植物 & 作物
  'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column', 'sugar_cane', 'bamboo', 'bamboo_sapling',
  'cactus', 'dead_bush', 'fern', 'large_fern', 'grass', 'short_grass', 'tall_grass', 'dandelion', 'poppy',
  'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'wither_rose',
  'torchflower', 'pink_petals', 'sunflower', 'lilac', 'rose_bush', 'peony', 'cave_vines', 'cave_vines_plant',
  'glow_lichen', 'hanging_roots', 'spore_blossom', 'big_dripleaf', 'big_dripleaf_stem', 'small_dripleaf',
  'moss_carpet', 'pale_moss_carpet', 'hanging_moss', 'lily_pad', 'nether_wart', 'sweet_berry_bush',
  'twisting_vines', 'weeping_vines', 'chorus_plant', 'chorus_flower', 'red_mushroom', 'brown_mushroom',
  'mushroom_stem', 'frogspawn', 'mangrove_propagule', 'pitcher_plant', 'cobweb', 'vine', 'scaffolding',
  // 装饰 / 装置
  'ladder', 'lightning_rod', 'lantern', 'soul_lantern', 'copper_lantern', 'campfire', 'soul_campfire',
  'brewing_stand', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron', 'anvil',
  'chipped_anvil', 'damaged_anvil', 'grindstone', 'stonecutter', 'lectern', 'conduit', 'bell',
  'tripwire_hook', 'tripwire', 'cocoa', 'decorated_pot', 'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch',
  'redstone_torch', 'redstone_wall_torch', 'redstone_wire', 'repeater', 'comparator', 'daylight_detector',
  'lever', 'sea_pickle', 'pointed_dripstone', 'dripstone', 'flower_pot', 'potted_plant'
])

// 完整碰撞方块（6 面全遮挡）
const FULL_BLOCK_IDS = new Set([
  'copper_grate', 'exposed_copper_grate', 'weathered_copper_grate', 'oxidized_copper_grate',
  'waxed_copper_grate', 'waxed_exposed_copper_grate', 'waxed_weathered_copper_grate', 'waxed_oxidized_copper_grate',
  'mangrove_roots', 'azalea', 'flowering_azalea', 'pale_moss_carpet', 'moss_block', 'moss_carpet'
])

/** 普通非碰撞/薄方块：不遮挡任何完整面（快速判断，避免走盒子计算） */
function isNonFullBlockId(id) {
  if (NO_COLLISION_IDS.has(id)) return true
  if (/^potted_/.test(id)) return true
  if (/_sapling$/.test(id)) return true
  if (/_tulip$/.test(id)) return true
  if (/_coral$/.test(id) || /_coral_fan$/.test(id) || /_coral_wall_fan$/.test(id)) return true
  if (/_mushroom$/.test(id) && id !== 'mushroom_stem') return true
  if (/_candle$/.test(id) || /_candle_cake$/.test(id)) return true
  if (/_(banner|wall_banner|sign|hanging_sign|wall_hanging_sign|wall_sign)$/.test(id)) return true
  if (/_(button|rail|torch|wall_torch|skull|head)$/.test(id)) return true
  if (isRailId(id)) return true
  if (isButtonOrLeverId(id)) return true
  if (/_pressure_plate$/.test(id)) return true
  if (isHeadId(id)) return true
  if (isCandleId(id)) return true
  return false
}

// ---------------------------------------------------------------------------
// 形状 / 遮挡缓存
// ---------------------------------------------------------------------------

const MAX_CACHE = 4096
const shapeCache = new Map()
const facesCache = new Map()

function propsKey(properties) {
  if (!properties || typeof properties !== 'object') return ''
  const keys = Object.keys(properties)
  if (keys.length === 0) return ''
  keys.sort()
  let out = ''
  for (const k of keys) {
    const v = properties[k]
    if (v === undefined || v === null || v === '') continue
    out += `|${k}=${String(v)}`
  }
  return out
}

/**
 * 返回方块的碰撞形状：以方块为单位的轴对齐盒子列表。
 *   • 空气 → []
 *   • 未知方块 → null（调用方按保守策略处理）
 * @param {string} idRaw
 * @param {object} [properties]
 * @returns {Array<number[]>|null}
 */
export function getBlockShape(idRaw, properties) {
  const id = normalizeBlockId(idRaw)
  if (!id || id === 'air' || id === 'cave_air' || id === 'void_air') return []
  const key = `${id}${propsKey(properties)}`
  const cached = shapeCache.get(key)
  if (cached !== undefined) return cached
  const boxes = computeShape(id, properties && typeof properties === 'object' ? properties : {})
  if (shapeCache.size >= MAX_CACHE) shapeCache.clear()
  shapeCache.set(key, boxes)
  return boxes
}

function computeShape(id, props) {
  // 1) 有属性决定几何体的方块族
  if (isSlabId(id)) return slabBoxes(props)
  if (isStairsId(id)) return stairsBoxes(props)
  if (isTrapdoorId(id)) return trapdoorBoxes(props)
  if (isDoorId(id)) return doorBoxes(props)
  if (isFenceGateId(id)) return fenceGateBoxes(props)
  if (isChestId(id)) return chestBoxes(id, props)
  if (id === 'barrel') return [box(1 / 16, 0, 1 / 16, 15 / 16, 15 / 16, 15 / 16)]

  // 2) 完整碰撞方块（树叶、铜格栅等）
  if (isLeavesId(id)) return unitBox()
  if (FULL_BLOCK_IDS.has(id)) return unitBox()

  // 3) 栅栏/墙/玻璃板/铁栏杆/链：中心柱 + 连接，不产生任何完整面 → 返回 [] 等价结果
  if (isFenceId(id) || isWallId(id) || isPaneId(id) || isBarsId(id) || isChainId(id)) return []

  // 4) 无碰撞/薄方块
  if (isNonFullBlockId(id)) return []

  // 5) 部分厚度方块（按属性）
  if (id === 'snow' || id === 'snow_layer') {
    const layers = Math.max(1, Math.min(8, Math.round(propNum(props, 'layers', 1))))
    return layers >= 8 ? unitBox() : [box(0, 0, 0, 1, Math.min(1, layers / 8), 1)]
  }
  if (id === 'cake' || (/_cake$/.test(id) && !/_candle_cake$/.test(id))) {
    return [box(1 / 16, 0, 1 / 16, 15 / 16, HALF, 15 / 16)]
  }

  // 6) 未识别 → 未知方块
  return null
}

// ---------------------------------------------------------------------------
// 未知方块的保守推断
// ---------------------------------------------------------------------------

/** 名字像“明显非完整方块”的特征 */
const NON_FULL_HINT = /(slab|stairs|trapdoor|door|fence|gate|wall|pane|bars|chain|chest|barrel|sign|rail|button|lever|torch|lantern|rod|sapling|flower|tulip|coral|fan|mushroom|seagrass|kelp|bubble|vine|hanging|roots|leaf_litter|petals|carpet|dripleaf|dripstone|sea_pickle|candle|banner|bed|skull|head|pot|anvil|grindstone|stonecutter|lectern|cauldron|brewing|comparator|repeater|detector|web|tripwire|egg|conduit|bell|scaffolding|bamboo|cactus|sugar_cane|fern|grass|dandelion|poppy|orchid|bluet|daisy|cornflower|valley|rose|pitcher|propagule|lily_pad|nether_wart|sweet_berry|cocoa|frogspawn|decorated_pot|campfire|ice|frosted|light_|tinted|slime_block|honey_block|hopper|dust|redstone|snow_layer|pressure_plate)/

/** 名字像“完整实心方块”的特征 */
const OPAQUE_HINT = /(planks|log|wood|hyphae|bricks?|stone|granite|diorite|andesite|cobblestone|deepslate|calcite|tuff|basalt|blackstone|netherrack|end_stone|prismarine|sand|gravel|clay|dirt|mud|concrete|wool|terracotta|glass|obsidian|glowstone|sea_lantern|shroomlight|iron|gold|diamond|emerald|copper|netherite|amethyst|quartz|purpur|coal_block|redstone_block|lapis|raw_|_ore|_block|sponge|hay|bookshelf|bone|snow_block|moss|mushroom_block|nether_wart_block|warped_wart_block|shulker|dried_ghast|sculk|magma|honey|slime|note_block|jukebox|tnt|crafting_table|furnace|dispenser|dropper|piston|observer|target|loom|smithing_table|fletching_table|cartography_table|composter|beehive|bee_nest|dried_kelp_block|soul_soil|soul_sand|bedrock|barrier|structure_void|command_block|jigsaw|trial_spawner|vault|heavy_core)/

function guessFaces(id) {
  if (NON_FULL_HINT.test(id)) return NO_FACES
  return FULL_FACES
}

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------

/**
 * 返回 6 个方向的面完整遮挡标记 `{ down, up, north, south, west, east }`。
 * 结果按（id + 属性）缓存，可在热路径（每格每步）中反复调用。
 * @param {string} idRaw
 * @param {object} [properties]
 * @returns {Readonly<Record<string, boolean>>}
 */
export function getFaceOcclusionFlags(idRaw, properties) {
  const id = normalizeBlockId(idRaw)
  if (!id) return NO_FACES
  const key = `${id}${propsKey(properties)}`
  const cached = facesCache.get(key)
  if (cached !== undefined) return cached

  let flags
  if (id === 'air' || id === 'cave_air' || id === 'void_air' || isFluidBlockId(id)) {
    flags = NO_FACES
  } else {
    const boxes = getBlockShape(id, properties)
    flags = boxes === null ? guessFaces(id) : facesFromBoxes(boxes)
  }
  if (facesCache.size >= MAX_CACHE) facesCache.clear()
  facesCache.set(key, flags)
  return flags
}

/** 流体方块（水/岩浆及 flowing_* 别名）：碰撞/遮挡形状为空，不遮挡任何面 */
function isFluidBlockId(id) {
  return id === 'water' || id === 'flowing_water' || id === 'lava' || id === 'flowing_lava'
}

/**
 * 指定方块状态下，某个方向的面是否被**完整遮挡**。
 * @param {string} idRaw
 * @param {object} [properties]
 * @param {'down'|'up'|'north'|'south'|'west'|'east'} dir
 * @returns {boolean}
 */
export function isFaceFullyOccluded(idRaw, properties, dir) {
  if (!dir || !(dir in FACE_PLANE)) return false
  return getFaceOcclusionFlags(idRaw, properties)[dir] === true
}

/**
 * 水（或其它流体）能否从格子 A 流向方向 dir 的相邻格子 B：
 *   `Shapes.mergedFaceOccludes(faceShape(A, dir), faceShape(B, -dir)) === false`。
 * 只要 A 在 dir 面 或 B 在 -dir 面 任一为完整遮挡，合并形状就覆盖整张面 → 不能流过；
 * 只有两侧都不完整遮挡才可穿过（空气 / 流体 / 非完整方块形状都不遮挡）。
 *
 * @param {{ block?: string, properties?: object }} from
 * @param {{ block?: string, properties?: object }} to
 * @param {'down'|'up'|'north'|'south'|'west'|'east'} dir
 * @returns {boolean} true = 可以穿过（不被遮挡）
 */
export function canFluidPassThroughWall(from, to, dir) {
  const opposite = OPPOSITE[dir]
  if (!opposite) return false
  const fA = getFaceOcclusionFlags(from?.block, from?.properties)
  if (fA[dir] === true) return false // A 侧完整遮住 → 合并遮挡
  const fB = getFaceOcclusionFlags(to?.block, to?.properties)
  return fB[opposite] !== true
}

/**
 * 返回该状态「完整遮挡」的方向列表（调试/测试用）。
 * @param {string} idRaw
 * @param {object} [properties]
 * @returns {string[]}
 */
export function listOccludedFaces(idRaw, properties) {
  const flags = getFaceOcclusionFlags(idRaw, properties)
  return FACE_DIRS.filter((d) => flags[d] === true)
}
