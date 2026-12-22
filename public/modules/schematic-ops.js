import { normalizeBlockId } from './blocks.js'

const directions = ['north', 'east', 'south', 'west']
const rails = ['north_south', 'east_west', 'north_east', 'south_east', 'south_west', 'north_west']
const handed = new Map([
  ['left', 'right'], ['right', 'left'],
  ['inner_left', 'inner_right'], ['inner_right', 'inner_left'],
  ['outer_left', 'outer_right'], ['outer_right', 'outer_left']
])

function position(x, y, z) {
  return [x, y, z].join(',')
}

// Match the store's last-write-wins rule, sharing cells that are already canonical.
function cellsOf(voxels) {
  const cells = new Map()
  for (const cell of voxels) {
    const x = Math.round(cell.x) || 0
    const y = Math.round(cell.y) || 0
    const z = Math.round(cell.z) || 0
    let next = x === cell.x && y === cell.y && z === cell.z ? cell : { ...cell, x, y, z }
    if (cell.properties) {
      const keys = Object.keys(cell.properties)
      if (keys.some((key, i) => i && keys[i - 1] > key)) {
        next = { ...next, properties: Object.fromEntries(keys.sort().map(key => [key, cell.properties[key]])) }
      }
    }
    cells.set(position(x, y, z), next)
  }
  return [...cells.values()]
}

function boundsOf(cells) {
  if (!cells.length) return null
  let { x: minX, y: minY, z: minZ } = cells[0]
  let maxX = minX, maxY = minY, maxZ = minZ
  for (const { x, y, z } of cells) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
    maxZ = Math.max(maxZ, z)
  }
  return {
    width: maxX - minX + 1, height: maxY - minY + 1, depth: maxZ - minZ + 1,
    minX, maxX, minY, maxY, minZ, maxZ
  }
}

function transformStates(turns, mirror) {
  const offset = mirror === 'z' ? 2 : turns
  const sign = mirror ? -1 : 1
  const compass = new Map(directions.map((dir, i) => [dir, directions[(offset + sign * i + 4) % 4]]))
  const shapes = new Map()
  for (const [from, to] of compass) shapes.set('ascending_' + from, 'ascending_' + to)
  for (const rail of rails) {
    const [a, b] = rail.split('_').map(dir => compass.get(dir))
    const candidate = a + '_' + b
    shapes.set(rail, rails.includes(candidate) ? candidate : b + '_' + a)
  }

  function valueOf(key, value, block) {
    if (mirror && key === 'type' && ['chest', 'trapped_chest'].includes(normalizeBlockId(block))) {
      return handed.get(value) ?? value
    }
    if (key === 'facing') return compass.get(value) ?? value
    if (key === 'axis' && turns % 2) {
      if (value === 'x') return 'z'
      if (value === 'z') return 'x'
    }
    if (key === 'rotation' && /^(?:[0-9]|1[0-5])$/.test(value)) {
      return String((16 + offset * 4 + sign * Number(value)) % 16)
    }
    if (key === 'shape' && shapes.has(value)) return shapes.get(value)
    if (mirror && (key === 'hinge' || key === 'shape')) return handed.get(value) ?? value
    return value
  }

  return cell => {
    if (!cell.properties) return cell
    const entries = Object.entries(cell.properties).map(([key, value]) =>
      [compass.get(key) ?? key, valueOf(key, value, cell.block)])
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    return { ...cell, properties: Object.fromEntries(entries) }
  }
}

export function rotateVoxels(voxels, turns = 1) {
  turns = ((Math.round(turns) % 4) + 4) % 4
  const cells = cellsOf(voxels)
  if (!turns || !cells.length) return cells
  const { minX, maxX, minZ, maxZ, width, depth } = boundsOf(cells)
  // Pin the lower central cell on each axis so odd/even extents never drift on repeated turns.
  const delta = Math.floor((width - 1) / 2) - Math.floor((depth - 1) / 2)
  const transform = transformStates(turns)
  return cells.map(cell => {
    const { x, z } = cell
    if (turns === 2) return transform({ ...cell, x: minX + (maxX - x), z: minZ + (maxZ - z) })
    return transform({
      ...cell,
      x: minX + delta + (turns === 1 ? maxZ - z : z - minZ),
      z: minZ - delta + (turns === 1 ? x - minX : maxX - x)
    })
  })
}

export function mirrorVoxels(voxels, axis = 'x') {
  const cells = cellsOf(voxels)
  if (!cells.length) return cells
  const { minX, maxX, minZ, maxZ } = boundsOf(cells)
  const transform = transformStates(0, axis)
  return cells.map(cell => transform({
    ...cell, [axis]: axis === 'x' ? minX + (maxX - cell.x) : minZ + (maxZ - cell.z)
  }))
}

function filtered(cells, keep) {
  const voxels = cells.filter(keep)
  return { voxels, removedCount: cells.length - voxels.length }
}

export function sliceVoxelsByY(voxels, { minY = -Infinity, maxY = Infinity, mode = 'keep' } = {}) {
  return filtered(cellsOf(voxels), ({ y }) => (y >= minY && y <= maxY) !== (mode === 'remove'))
}

export function alignVoxelsToOrigin(voxels) {
  const cells = cellsOf(voxels)
  if (!cells.length) return { voxels: [], shift: { x: 0, y: 0, z: 0 } }
  const { minX, maxX, minY, minZ, maxZ } = boundsOf(cells)
  const shift = {
    x: 0 - Math.floor((minX + maxX) / 2),
    y: 0 - minY,
    z: 0 - Math.floor((minZ + maxZ) / 2)
  }
  return {
    voxels: cells.map(cell => ({ ...cell, x: cell.x + shift.x, y: cell.y + shift.y, z: cell.z + shift.z })),
    shift
  }
}

// ============================================================================
// 实体 / 方块实体（tileEntities）空间变换
// ----------------------------------------------------------------------------
// 方块中心在 (x + 0.5, y, z + 0.5)；实体坐标是连续浮点。
// 所有变换都以方块的 (minX, maxX + 1) / (minZ, maxZ + 1) 为边界，
// 使放在铁轨方块正中心 (x + 0.5, y + 0.0625, z + 0.5) 的矿车，在旋转/镜像后
// 依然精确落在变换后铁轨的正中心。
// ============================================================================

const FULL_TURN = 360

function normYaw(yaw) {
  const n = Number(yaw)
  if (!Number.isFinite(n)) return 0
  let v = ((n % FULL_TURN) + FULL_TURN) % FULL_TURN
  if (v >= 180) v -= FULL_TURN
  // 去掉浮点误差
  return Math.round(v * 1e6) / 1e6
}

function roundFloat(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return 0
  return Math.round(v * 1e6) / 1e6
}

// 实体在方块网格中的“中心”坐标（方块中心 = x + 0.5）。
function entityCenter(e, axis) {
  return Number(e?.[axis] ?? 0)
}

function tileCoords(te) {
  return [Number(te?.x ?? 0), Number(te?.y ?? 0), Number(te?.z ?? 0)]
}

/**
 * 计算在给定方块包围盒下，旋转 turns 次（顺时针 90°）后的浮点坐标映射。
 * 与 `rotateVoxels` 的整数映射 100% 对应（把方块整数坐标换成方块中心 x+0.5 / z+0.5）：
 *   记 width = maxX - minX + 1，depth = maxZ - minZ + 1，
 *   delta = floor((width - 1) / 2) - floor((depth - 1) / 2)（与 rotateVoxels 的居中补偿一致）。
 *   - turns 1: x' = minX + delta + (maxZ + 1) - z,  z' = minZ - delta - minX + x
 *   - turns 2: x' = (minX + maxX + 1) - x,          z' = (minZ + maxZ + 1) - z
 *   - turns 3: x' = minX + delta - minZ + z,         z' = minZ - delta + (maxX + 1) - x
 */
function rotatePoint(x, z, turns, bounds) {
  const { minX, maxX, minZ, maxZ } = bounds
  const width = maxX - minX + 1
  const depth = maxZ - minZ + 1
  const delta = Math.floor((width - 1) / 2) - Math.floor((depth - 1) / 2)
  switch (turns) {
    case 1: return [minX + delta + (maxZ + 1) - z, minZ - delta - minX + x]
    case 2: return [(minX + maxX + 1) - x, (minZ + maxZ + 1) - z]
    case 3: return [minX + delta - minZ + z, minZ - delta + (maxX + 1) - x]
    default: return [x, z]
  }
}

function mirrorPoint(x, z, axis, bounds) {
  const { minX, maxX, minZ, maxZ } = bounds
  if (axis === 'x') return [(minX + maxX + 1) - x, z]
  return [x, (minZ + maxZ + 1) - z]
}

function normalizeSchematic(schematic) {
  const src = schematic && typeof schematic === 'object' ? schematic : {}
  const voxels = Array.isArray(src.voxels) ? src.voxels : []
  const entities = Array.isArray(src.entities) ? src.entities : []
  const tileEntities = Array.isArray(src.tileEntities) ? src.tileEntities
    : Array.isArray(src.tile_entities) ? src.tile_entities : []
  return { voxels, entities, tileEntities }
}

/**
 * 旋转整个蓝图（方块 + 实体 + 方块实体），保持坐标与朝向严格一致。
 *
 * @param {{ voxels?: object[], entities?: object[], tileEntities?: object[] }} schematic
 * @param {number} [turns=1] - 顺时针 90° 次数（可为负或 > 4）
 * @returns {{ voxels: object[], entities: object[], tileEntities: object[] }}
 */
export function transformSchematicRotate(schematic, turns = 1) {
  const { voxels, entities, tileEntities } = normalizeSchematic(schematic)
  const t = ((Math.round(turns) % 4) + 4) % 4
  const rotatedVoxels = rotateVoxels(voxels, turns)
  if (!t || !rotatedVoxels.length) {
    // 无旋转：仍返回深拷贝，避免调用方修改污染原对象
    return {
      voxels: rotatedVoxels,
      entities: entities.map(e => cloneEntity(e)),
      tileEntities: tileEntities.map(te => cloneTileEntity(te))
    }
  }
  // 旋转前的边界用原始方块包围盒（与 rotateVoxels 的坐标映射一致）
  const origBounds = boundsOf(cellsOf(voxels))
  const outEntities = entities.map(e => {
    if (!e || typeof e !== 'object') return e
    const x = entityCenter(e, 'x')
    const z = entityCenter(e, 'z')
    const [nx, nz] = rotatePoint(x, z, t, origBounds)
    const next = cloneEntity(e)
    next.x = roundFloat(nx)
    next.z = roundFloat(nz)
    if (next.yaw !== undefined) next.yaw = normYaw(next.yaw + 90 * t)
    // 实体若有显式朝向 facing，也同步旋转（如 item_frame 的 4 向）
    if (typeof next.facing === 'string') next.facing = rotateFacing(next.facing, t)
    return next
  })
  const outTileEntities = tileEntities.map(te => {
    if (!te || typeof te !== 'object') return te
    const [x, y, z] = tileCoords(te)
    // 方块实体的整数坐标：用方块中心（+0.5）过旋转再取整
    const [cx, cz] = rotatePoint(x + 0.5, z + 0.5, t, origBounds)
    const next = cloneTileEntity(te)
    next.x = Math.round(cx - 0.5)
    next.z = Math.round(cz - 0.5)
    next.y = y
    // 兼容 NBT 里的嵌套坐标（若有）
    if (next.x_int !== undefined) next.x_int = next.x
    if (next.z_int !== undefined) next.z_int = next.z
    return next
  })
  return { voxels: rotatedVoxels, entities: outEntities, tileEntities: outTileEntities }
}

const FACINGS = ['north', 'east', 'south', 'west']
function rotateFacing(facing, t) {
  const idx = FACINGS.indexOf(facing)
  if (idx < 0) return facing
  return FACINGS[(idx + t) % 4]
}

/**
 * 镜像整个蓝图（方块 + 实体 + 方块实体）。
 * 符号约定与 `mirrorVoxels` 一致：`axis='x'` 沿 X 轴镜像（x' = minX + maxX + 1 - x），
 * `axis='z'` 沿 Z 轴镜像。
 *
 * @param {{ voxels?: object[], entities?: object[], tileEntities?: object[] }} schematic
 * @param {'x'|'z'} [axis='x']
 * @returns {{ voxels: object[], entities: object[], tileEntities: object[] }}
 */
export function transformSchematicMirror(schematic, axis = 'x') {
  const { voxels, entities, tileEntities } = normalizeSchematic(schematic)
  const mirroredVoxels = mirrorVoxels(voxels, axis)
  if (!mirroredVoxels.length) {
    return {
      voxels: mirroredVoxels,
      entities: entities.map(e => cloneEntity(e)),
      tileEntities: tileEntities.map(te => cloneTileEntity(te))
    }
  }
  const origBounds = boundsOf(cellsOf(voxels))
  const outEntities = entities.map(e => {
    if (!e || typeof e !== 'object') return e
    const x = entityCenter(e, 'x')
    const z = entityCenter(e, 'z')
    const [nx, nz] = mirrorPoint(x, z, axis, origBounds)
    const next = cloneEntity(e)
    next.x = roundFloat(nx)
    next.z = roundFloat(nz)
    if (next.yaw !== undefined) {
      // X 轴镜像：yaw' = -yaw；Z 轴镜像：yaw' = 180 - yaw（均归一化到 [-180, 180)）
      next.yaw = normYaw(axis === 'x' ? -next.yaw : 180 - next.yaw)
    }
    if (typeof next.facing === 'string') next.facing = mirrorFacing(next.facing, axis)
    return next
  })
  const outTileEntities = tileEntities.map(te => {
    if (!te || typeof te !== 'object') return te
    const [x, y, z] = tileCoords(te)
    const [cx, cz] = mirrorPoint(x + 0.5, z + 0.5, axis, origBounds)
    const next = cloneTileEntity(te)
    next.x = Math.round(cx - 0.5)
    next.z = Math.round(cz - 0.5)
    next.y = y
    return next
  })
  return { voxels: mirroredVoxels, entities: outEntities, tileEntities: outTileEntities }
}

function mirrorFacing(facing, axis) {
  const idx = FACINGS.indexOf(facing)
  if (idx < 0) return facing
  // X 轴镜像：east <-> west；Z 轴镜像：north <-> south
  if (axis === 'x') return FACINGS[(4 - idx) % 4]
  return FACINGS[(idx + 2) % 4]
}

// 装备统一契约：`items` 数组 `{ slot, id, count }`（与 store.mjs / exporters.mjs / voxel-renderer.js 一致）。
// 历史数据的 per-slot `equipment` 对象与 armorStand.equipment 在此归一化为 items 条目。
function equipmentEntries(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return []
  const out = []
  for (const [slot, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string') {
      const id = value.trim()
      if (id) out.push({ slot, id, count: 1 })
      continue
    }
    const item = Array.isArray(value) ? value[0] : value
    if (!item || typeof item !== 'object') continue
    const id = String(item.id ?? item.item ?? item.type ?? '').trim()
    if (!id) continue
    out.push({ slot, id, count: Math.max(1, Math.floor(Number(item.count ?? item.Count ?? 1)) || 1) })
  }
  return out
}

function cloneEntity(e) {
  if (!e || typeof e !== 'object') return e
  const out = { ...e }
  if (Array.isArray(e.items)) out.items = e.items.map(it => (it && typeof it === 'object' ? { ...it } : it))
  if (e.armorStand && typeof e.armorStand === 'object') {
    const stand = { ...e.armorStand, pose: e.armorStand.pose ? { ...e.armorStand.pose } : {} }
    if (stand.equipment && typeof stand.equipment === 'object') {
      const extra = equipmentEntries(stand.equipment)
      delete stand.equipment
      if (extra.length) {
        const slots = new Set((out.items ?? []).map(it => it && typeof it === 'object' ? it.slot : undefined))
        out.items = [...(out.items ?? []), ...extra.filter(it => !slots.has(it.slot))]
      }
    }
    out.armorStand = stand
  }
  if (e.equipment && typeof e.equipment === 'object') {
    const extra = equipmentEntries(e.equipment)
    if (extra.length) {
      const slots = new Set((out.items ?? []).map(it => it && typeof it === 'object' ? it.slot : undefined))
      out.items = [...(out.items ?? []), ...extra.filter(it => !slots.has(it.slot))]
    }
    delete out.equipment
  }
  return out
}

function cloneTileEntity(te) {
  if (!te || typeof te !== 'object') return te
  const out = { ...te }
  if (Array.isArray(te.items)) out.items = te.items.map(it => (it && typeof it === 'object' ? { ...it } : it))
  if (Array.isArray(te.Inventory)) out.Inventory = te.Inventory.map(it => (it && typeof it === 'object' ? { ...it } : it))
  return out
}

/**
 * 按 Y 区间切片（保留/移除）——同步过滤实体与方块实体。
 * 实体按 `Math.floor(entity.y)` 判定（实体坐标 y 为脚底高度）；方块实体按 `te.y` 判定。
 *
 * @param {{ voxels?: object[], entities?: object[], tileEntities?: object[] }} schematic
 * @param {{ minY?: number, maxY?: number, mode?: 'keep'|'remove' }} [opts]
 * @returns {{ voxels: object[], entities: object[], tileEntities: object[], removedCount: number, removedEntities: number, removedTileEntities: number }}
 */
export function transformSchematicSliceByY(schematic, opts = {}) {
  const { voxels, entities, tileEntities } = normalizeSchematic(schematic)
  const { minY = -Infinity, maxY = Infinity, mode = 'keep' } = opts || {}
  const keepFn = (y) => (y >= minY && y <= maxY) !== (mode === 'remove')

  const voxelResult = sliceVoxelsByY(voxels, opts)
  let removedEntities = 0
  const outEntities = []
  for (const e of entities) {
    if (!e || typeof e !== 'object') continue
    const y = Math.floor(Number(e.y ?? 0))
    if (keepFn(y)) outEntities.push(e)
    else removedEntities++
  }
  let removedTileEntities = 0
  const outTileEntities = []
  for (const te of tileEntities) {
    if (!te || typeof te !== 'object') continue
    const y = Math.floor(Number(te.y ?? 0))
    if (keepFn(y)) outTileEntities.push(te)
    else removedTileEntities++
  }
  return {
    voxels: voxelResult.voxels,
    entities: outEntities,
    tileEntities: outTileEntities,
    removedCount: voxelResult.removedCount,
    removedEntities,
    removedTileEntities
  }
}

/**
 * 对齐到原点——对 voxels / entities / tileEntities 施加完全一致的位移。
 * @param {{ voxels?: object[], entities?: object[], tileEntities?: object[] }} schematic
 * @returns {{ voxels: object[], entities: object[], tileEntities: object[], shift: { x: number, y: number, z: number } }}
 */
export function transformSchematicAlignToOrigin(schematic) {
  const { voxels, entities, tileEntities } = normalizeSchematic(schematic)
  const { voxels: alignedVoxels, shift } = alignVoxelsToOrigin(voxels)
  const outEntities = entities.map(e => {
    if (!e || typeof e !== 'object') return e
    const next = cloneEntity(e)
    next.x = roundFloat(Number(e.x ?? 0) + shift.x)
    next.y = roundFloat(Number(e.y ?? 0) + shift.y)
    next.z = roundFloat(Number(e.z ?? 0) + shift.z)
    return next
  })
  const outTileEntities = tileEntities.map(te => {
    if (!te || typeof te !== 'object') return te
    const next = cloneTileEntity(te)
    next.x = Number(te.x ?? 0) + shift.x
    next.y = Number(te.y ?? 0) + shift.y
    next.z = Number(te.z ?? 0) + shift.z
    return next
  })
  return { voxels: alignedVoxels, entities: outEntities, tileEntities: outTileEntities, shift }
}

const utility = new Set([
  'scaffolding', 'barrier', 'structure_void', 'structure_block', 'jigsaw', 'light',
  'command_block', 'chain_command_block', 'repeating_command_block'
])

export function stripUtilityBlocks(voxels, extraIds = []) {
  const ids = new Set([...utility, ...extraIds.map(normalizeBlockId)])
  const counts = new Map()
  const result = filtered(cellsOf(voxels), ({ block }) => {
    const id = normalizeBlockId(block)
    if (!ids.has(id)) return true
    counts.set(id, (counts.get(id) ?? 0) + 1)
    return false
  })
  return { ...result, removedByBlock: Object.fromEntries(counts) }
}

// Only known building materials may be removed. Imported functional or modded blocks stay intact.
const masonry = new Set(`
  stone smooth_stone cobblestone mossy_cobblestone granite diorite andesite polished_granite
  polished_diorite polished_andesite deepslate cobbled_deepslate polished_deepslate reinforced_deepslate
  bricks mud_bricks packed_mud tuff polished_tuff calcite dripstone_block basalt polished_basalt
  smooth_basalt blackstone gilded_blackstone polished_blackstone end_stone obsidian netherrack
  nether_bricks red_nether_bricks prismarine dark_prismarine prismarine_bricks purpur_block purpur_pillar
  dirt coarse_dirt rooted_dirt grass_block podzol mycelium clay moss_block pale_moss_block bedrock
  quartz_block quartz_bricks quartz_pillar chiseled_quartz_block smooth_quartz smooth_quartz_block terracotta
  coal_block iron_block gold_block diamond_block emerald_block lapis_block netherite_block amethyst_block
  raw_copper_block raw_gold_block raw_iron_block bone_block hay_block dried_kelp_block snow_block
  bamboo_block stripped_bamboo_block bamboo_mosaic nether_wart_block warped_wart_block
  chiseled_deepslate chiseled_tuff chiseled_polished_blackstone ancient_debris
  `.trim().split(/\s+/))

function buildingBlock(id) {
  return masonry.has(id) ||
    /^(?:stripped_)?(?:oak|dark_oak|pale_oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo|warped|crimson)_(?:planks|wood|log|stem|hyphae)$/.test(id) ||
    /^(?:[a-z_]+)_(?:wool|concrete|terracotta)$/.test(id) ||
    /^(?:smooth_|cut_|chiseled_)?(?:red_)?sandstone$/.test(id) ||
    /^(?:cracked_|mossy_|chiseled_)?(?:stone|nether|deepslate|end_stone|polished_blackstone|tuff)_(?:bricks|tiles)$/.test(id) ||
    /^(?:waxed_)?(?:exposed_|weathered_|oxidized_)?(?:cut_|chiseled_)?copper(?:_block)?$/.test(id)
}

const neighbors = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

export function hollowOutVoxels(voxels) {
  const cells = cellsOf(voxels)
  const solid = new Set()
  for (const { x, y, z, block } of cells) {
    if (buildingBlock(normalizeBlockId(block))) solid.add(position(x, y, z))
  }
  return filtered(cells, ({ x, y, z }) => !solid.has(position(x, y, z)) ||
    !neighbors.every(([dx, dy, dz]) => solid.has(position(x + dx, y + dy, z + dz))))
}

const gravity = new Set(['sand', 'red_sand', 'gravel', 'anvil', 'chipped_anvil', 'damaged_anvil', 'dragon_egg'])
const solidTops = new Set(`
  sand red_sand gravel suspicious_sand suspicious_gravel bookshelf chiseled_bookshelf crafting_table
  furnace blast_furnace smoker barrel dispenser dropper observer note_block target jukebox
  redstone_block redstone_lamp smithing_table fletching_table cartography_table loom
  `.trim().split(/\s+/))

const unsupported = new Set(`
  air cave_air void_air water lava fire soul_fire redstone_wire tripwire tripwire_hook scaffolding
  lever repeater comparator ladder vine glow_lichen snow string grass short_grass tall_grass seagrass
  tall_seagrass fern large_fern dead_bush sweet_berry_bush wheat carrots potatoes beetroots sugar_cane
  dandelion poppy blue_orchid allium azure_bluet oxeye_daisy cornflower lily_of_the_valley wither_rose
  sunflower lilac rose_bush peony pink_petals wildflowers lily_pad kelp kelp_plant spore_blossom
  pitcher_plant open_eyeblossom closed_eyeblossom bush firefly_bush leaf_litter short_dry_grass tall_dry_grass
  `.trim().split(/\s+/))

function supportsGravity(id) {
  return id && !unsupported.has(id) &&
    !/(?:^|_)(?:torch|rail|button|pressure_plate|sign|banner|flower|tulip|sapling|mushroom|roots|fungus|vines)$/.test(id)
}

function hasSolidTop(id, properties) {
  if (id.endsWith('_slab')) return ['top', 'double'].includes(properties?.type)
  if (id.endsWith('_stairs')) return properties?.half === 'top'
  return buildingBlock(id) || solidTops.has(id) || id.endsWith('_concrete_powder') || id.endsWith('_ore')
}

const ignition = new Set(['lava', 'fire', 'soul_fire'])
const redstone = new Set(`
  redstone_block redstone_wire redstone_torch redstone_wall_torch redstone_lamp repeater comparator
  piston sticky_piston piston_head moving_piston observer hopper dropper dispenser slime_block honey_block
  target lever tripwire tripwire_hook daylight_detector note_block trapped_chest detector_rail powered_rail
  activator_rail sculk_sensor calibrated_sculk_sensor crafter lightning_rod tnt
  `.trim().split(/\s+/))

function flammable(id) {
  if (/^(?:stripped_)?(?:warped|crimson|nether_brick)_/.test(id)) return false
  return /_(?:planks|log|wood|wool|carpet|leaves|fence|fence_gate)$/.test(id) ||
    /^(?:oak|dark_oak|pale_oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo)_(?:stairs|slab)$/.test(id) ||
    ['hay_block', 'bookshelf', 'tnt', 'dried_kelp_block', 'bamboo_block', 'vine'].includes(id)
}

const fireRange = []
for (let dx = -2; dx <= 2; dx++) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) <= 2) fireRange.push([dx, dy, dz])
    }
  }
}

export function diagnoseSchematic(voxels, extra = {}) {
  const cells = cellsOf(voxels)
  const bounds = boundsOf(cells)
  const occupied = new Map(cells.map(({ x, y, z, block }) => [position(x, y, z), normalizeBlockId(block)]))
  const fires = []
  const exposedFuel = new Set()
  const floating = new Set()
  const hazards = new Set()
  const counts = new Map()
  let floatingCount = 0, total = 0, spawnableTopCount = 0, utilityBlockCount = 0
  // 扩展统计（可选 extra：{ entities, tileEntities }）
  const extraEntities = Array.isArray(extra?.entities) ? extra.entities : []
  const extraTileEntities = Array.isArray(extra?.tileEntities) ? extra.tileEntities : []
  let fluidSourceCount = 0, fluidFlowingCount = 0, waterloggedCount = 0
  for (const { x, y, z, block, properties } of cells) {
    const id = normalizeBlockId(block)
    // 流体统计
    const isWater = id === 'water'
    const isLava = id === 'lava'
    if (isWater || isLava) {
      const lv = fluidLevelOf(properties)
      if (lv >= 1) fluidFlowingCount++
      else fluidSourceCount++
    } else if (properties && properties.waterlogged === 'true') {
      waterloggedCount++
    }
    if (ignition.has(id)) fires.push({ x, y, z })
    if (utility.has(id)) utilityBlockCount++
    if (redstone.has(id) || /_(?:button|pressure_plate|copper_bulb)$/.test(id) || id === 'copper_bulb') {
      counts.set(id, (counts.get(id) ?? 0) + 1)
      total++
    }
    if ((gravity.has(id) || id.endsWith('_concrete_powder')) &&
        (y > bounds.minY || y > 0) && !supportsGravity(occupied.get(position(x, y - 1, z)))) {
      floating.add(id)
      floatingCount++
    }
    if (hasSolidTop(id, properties) && !occupied.has(position(x, y + 1, z)) && !occupied.has(position(x, y + 2, z))) {
      spawnableTopCount++
    }
  }
  for (const { x, y, z } of fires) {
    for (const [dx, dy, dz] of fireRange) {
      const key = position(x + dx, y + dy, z + dz)
      const id = occupied.get(key)
      if (id && flammable(id)) {
        exposedFuel.add(key)
        hazards.add(id)
      }
    }
  }
  const byType = Array.from(counts, ([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count)

  // ---- 扩展统计：实体 / 容器 / 流体 ----
  const entitySummary = summarizeEntities(extraEntities)
  const containerSummary = summarizeContainers(extraTileEntities)
  const fluidSummary = {
    sourceCount: fluidSourceCount,
    flowingCount: fluidFlowingCount,
    waterloggedCount
  }

  return {
    totalBlocks: cells.length, bounds,
    floatingGravity: { count: floatingCount, blocks: [...floating] },
    fireHazards: { count: exposedFuel.size, blocks: [...hazards] },
    redstoneSummary: { total, byType }, spawnableTopCount, utilityBlockCount,
    entitySummary, containerSummary, fluidSummary
  }
}

function fluidLevelOf(properties) {
  const raw = properties?.level
  if (raw === undefined || raw === null || raw === '') return 0
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 15) return 0
  return n
}

function summarizeEntities(entities) {
  const byType = {}
  let minecartCount = 0, armorStandCount = 0
  for (const e of entities) {
    if (!e || typeof e !== 'object') continue
    let id = String(e.id || e.type || 'unknown').trim().toLowerCase()
    if (id.startsWith('minecraft:')) id = id.slice('minecraft:'.length)
    if (!id) id = 'unknown'
    byType[id] = (byType[id] ?? 0) + 1
    if (id === 'minecart' || id.endsWith('_minecart')) minecartCount++
    if (id === 'armor_stand') armorStandCount++
  }
  return { total: entities.length, minecartCount, armorStandCount, byType }
}

function summarizeContainers(tileEntities) {
  let totalContainers = 0, nonEmptyContainers = 0, totalStoredItems = 0
  for (const te of tileEntities) {
    if (!te || typeof te !== 'object') continue
    const id = String(te.id || te.type || '')
    const short = id.startsWith('minecraft:') ? id.slice('minecraft:'.length) : id
    if (!CONTAINER_IDS.has(short)) continue
    totalContainers++
    const items = Array.isArray(te.items) ? te.items : Array.isArray(te.Inventory) ? te.Inventory : []
    let has = false
    for (const it of items) {
      if (!it) continue
      const count = typeof it === 'number' ? 1 : Number(it.count ?? it.Count ?? it.amount ?? 1)
      if (Number.isFinite(count) && count > 0) { totalStoredItems += Math.floor(count); has = true }
    }
    if (has) nonEmptyContainers++
  }
  return { totalContainers, nonEmptyContainers, totalStoredItems }
}

const CONTAINER_IDS = new Set([
  'chest', 'trapped_chest', 'barrel', 'hopper', 'furnace', 'blast_furnace', 'smoker',
  'dispenser', 'dropper', 'shulker_box', 'brewing_stand', 'crafter'
])
