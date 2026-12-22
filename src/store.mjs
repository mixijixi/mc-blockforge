import { MAX_BLOCKS, MAX_SIDE } from '../public/modules/limits.js';
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function validate(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { status: 400 })
}

export function normalizeProperties(properties) {
  if (properties === undefined) return
  validate(properties && typeof properties === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(properties)), '方块属性必须是纯对象')
  const keys = Object.keys(properties).sort()
  if (!keys.length) return
  return Object.fromEntries(keys.map(key => {
    const value = properties[key]
    validate(key.trim() && typeof value === 'string' && value.trim(), '属性名和属性值必须是非空字符串')
    return [key, value]
  }))
}

export function normalizeVoxels(voxels) {
  validate(Array.isArray(voxels), 'voxels 必须是数组')
  const cells = new Map()
  for (const voxel of voxels) {
    const { x, y, z, block } = voxel ?? {}
    validate([x, y, z].every(Number.isSafeInteger), '方块坐标必须是安全整数')
    validate(typeof block === 'string' && /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(block), '方块 ID 无效')
    const cell = { x, y, z, block }
    const properties = normalizeProperties(voxel.properties)
    if (properties) cell.properties = properties
    cells.set([x, y, z].join(','), cell)
    validate(cells.size <= MAX_BLOCKS, `单个蓝图最多包含 ${MAX_BLOCKS} 个方块`)
  }
  return [...cells.values()]
}

export function boundsOf(voxels) {
  if (!voxels.length) return null
  const { x, y, z } = voxels[0]
  const min = { x, y, z }
  const max = { x, y, z }
  for (const cell of voxels) {
    for (const axis of ['x', 'y', 'z']) {
      min[axis] = Math.min(min[axis], cell[axis])
      max[axis] = Math.max(max[axis], cell[axis])
    }
  }
  return { min, max }
}

function normalizeSandbox(sandbox) {
  if (sandbox == null) return
  validate(typeof sandbox === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(sandbox)) &&
    ['x', 'y', 'z'].every(axis => Object.hasOwn(sandbox, axis) &&
      Number.isSafeInteger(sandbox[axis]) && sandbox[axis] >= 8 && sandbox[axis] <= MAX_SIDE),
  `沙盘尺寸必须在 8 到 ${MAX_SIDE} 之间`)
  return { x: sandbox.x, y: sandbox.y, z: sandbox.z }
}

function resourceId(value) {
  validate(typeof value === 'string' && value.length <= 65535 &&
    /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(value), '实体或物品 ID 无效')
  return value.replace(/^minecraft:/, '')
}

function record(value) {
  return value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
}

// Rebuild typed tags while validating so persisted records share no input references.
function normalizeTag(type, value, budget, depth = 0) {
  validate(depth <= 512 && --budget.remaining >= 0, 'NBT 结构过于复杂')
  const next = (child, item) => normalizeTag(child, item, budget, depth + 1)
  switch (type) {
    case 1: case 2: case 3: {
      const limit = [0, 128, 32768, 2147483648][type]
      validate(Number.isInteger(value) && value >= -limit && value < limit, 'NBT 整数越界')
      return value
    }
    case 4: {
      validate(Number.isSafeInteger(value) || typeof value === 'bigint' ||
        (typeof value === 'string' && /^-?\d{1,19}$/.test(value)), 'NBT 长整数无效')
      const number = BigInt(value)
      validate(BigInt.asIntN(64, number) === number, 'NBT 长整数越界')
      return String(number)
    }
    case 5: case 6:
      validate(Number.isFinite(value) && (type === 6 || Number.isFinite(Math.fround(value))), 'NBT 浮点数无效')
      return value
    case 8:
      validate(typeof value === 'string' && value.length <= 65535, 'NBT 字符串无效')
      return value
    case 7: case 11: case 12:
      validate(Array.isArray(value) && value.length <= budget.remaining, 'NBT 数组无效')
      return value.map(item => next(type === 7 ? 1 : type - 8, item))
    case 9: {
      const { elemType, items } = value ?? {}
      validate(Array.isArray(items) && Number.isInteger(elemType) && elemType >= (items.length ? 1 : 0) &&
        elemType <= 12 && items.length <= budget.remaining, 'NBT 列表无效')
      return { elemType, items: items.map(item => next(elemType, item)) }
    }
    case 10:
      validate(record(value), 'NBT 复合标签无效')
      return Object.fromEntries(Object.entries(value).map(([name, tag]) => {
        validate(Array.isArray(tag) && tag.length === 2 && name.length <= 65535, 'NBT 标签无效')
        return [name, [tag[0], next(...tag)]]
      }))
    default: validate(false, '未知 NBT 标签')
  }
}

const equipmentSlots = ['head', 'chest', 'legs', 'feet', 'mainhand', 'offhand']
const poseParts = ['Head', 'Body', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg']

export function normalizeSlot(slot) {
  return typeof slot === 'string' && /^\d+$/.test(slot) ? Number(slot) : slot
}

function normalizeEntries(entries, tile) {
  const limit = tile ? 10000 : 4000
  validate(Array.isArray(entries) && entries.length <= limit, '实体列表无效或超过上限 ' + limit)
  const budget = { remaining: 2_000_000 }
  return entries.map(entry => {
    const { id, x, y, z, yaw = 0, pitch = 0, customName, items, nbt, armorStand, signText, command } = entry ?? {}
    validate([x, y, z].every(tile ? Number.isSafeInteger : Number.isFinite), '实体坐标无效')
    const result = { id: resourceId(id), x, y, z }
    if (!tile) {
      validate([yaw, pitch].every(angle => Number.isFinite(angle) && Number.isFinite(Math.fround(angle))), '实体角度无效')
      Object.assign(result, { yaw, pitch })
    }
    if (customName != null) result.customName = normalizeTag(8, customName, budget)
    if (nbt != null) result.nbt = normalizeTag(10, nbt, budget)
    const equipment = entry.equipment
    if (items != null || equipment != null) {
      validate(items == null || (Array.isArray(items) && items.length <= 4096), '物品列表无效')
      const stacks = [...(items ?? [])]
      if (equipment != null) {
        validate(!tile && record(equipment), '装备无效')
        const equipped = Object.entries(equipment).map(([slot, item]) => {
          validate(equipmentSlots.includes(slot) && record(item), '装备槽位无效')
          return { ...item, slot }
        })
        stacks.push(...equipped)
      }
      result.items = stacks.map((item, index) => {
        validate(record(item), '物品无效')
        const { slot: rawSlot = index, count = 1, customName } = item
        const slot = normalizeSlot(rawSlot)
        const named = !tile && (slot === 'item' || equipmentSlots.includes(slot))
        validate(named || (Number.isInteger(slot) && slot >= -128 && slot <= 255), '物品槽位无效')
        validate(Number.isInteger(count) && count > 0 && count <= 2147483647, '物品数量无效')
        const stack = { slot, id: resourceId(item.id), count }
        if (customName != null) stack.customName = normalizeTag(8, customName, budget)
        return stack
      })
      if (equipment && items) {
        result.items = result.items.filter(({ slot }, index) => index >= items.length || !Object.hasOwn(equipment, slot))
        validate(result.items.length <= 4096, '物品列表无效')
      }
    }
    if (tile && command != null) result.command = normalizeTag(8, command, budget)
    if (tile && signText != null) {
      validate(Array.isArray(signText) && signText.length <= 8, '告示牌文本无效')
      result.signText = signText.map(line => normalizeTag(8, line, budget))
    }
    if (!tile && armorStand != null) {
      validate(record(armorStand), '盔甲架属性无效')
      const stand = result.armorStand = {}
      for (const flag of ['small', 'showArms', 'noBasePlate', 'marker', 'invisible', 'showName']) {
        if (Object.hasOwn(armorStand, flag)) stand[flag] = Boolean(armorStand[flag])
      }
      if (armorStand.pose != null) {
        validate(record(armorStand.pose), '盔甲架姿态无效')
        const parts = Object.entries(armorStand.pose).filter(([part]) => poseParts.includes(part))
        stand.pose = Object.fromEntries(parts.map(([part, angles]) => {
          validate(Array.isArray(angles) && angles.length === 3, '盔甲架姿态角度无效')
          return [part, angles.map(angle => normalizeTag(5, angle, budget))]
        }))
      }
    }
    return result
  })
}

export const normalizeEntities = (entities = []) => normalizeEntries(entities, false)
export const normalizeTileEntities = (tiles = []) => normalizeEntries(tiles, true)

function blueprint(input, previous) {
  validate(input && typeof input === 'object' && !Array.isArray(input), '蓝图必须是对象')
  const { name, author = 'Player', description = '', voxels, sandbox, entities, tileEntities } = { ...previous, ...input }
  const dimensions = normalizeSandbox(sandbox)
  validate(typeof name === 'string' && name.trim(), '请输入蓝图名称')
  validate(typeof author === 'string' && typeof description === 'string', '作者和描述必须是文本')
  const now = new Date().toISOString()
  return {
    id: previous?.id ?? 'bp_' + randomUUID(),
    name: name.trim(), author, description,
    voxels: normalizeVoxels(voxels),
    entities: normalizeEntities(entities), tileEntities: normalizeTileEntities(tileEntities),
    ...(dimensions && { sandbox: dimensions }),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now
  }
}

function lighthouse() {
  const voxels = []
  function put(x, y, z, block) {
    voxels.push({ x, y, z, block })
  }
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      const distance = Math.abs(x) + Math.abs(z)
      if (distance === 4) continue
      put(x, 1, z, 'stone_bricks')
      put(x, 8, z, distance === 3 ? 'emerald_block' : 'oak_planks')
      if (Math.max(Math.abs(x), Math.abs(z)) > 1) continue
      put(x, 0, z, distance ? 'deepslate_bricks' : 'sea_lantern')
      for (let y = 2; y <= 7; y++) {
        if (distance === 2) put(x, y, z, 'oak_log')
        if (distance === 1) put(x, y, z, y === 5 ? 'stone_bricks' : 'glass')
        if (!distance && y % 3 === 0) put(x, y, z, 'sea_lantern')
      }
      if (distance === 2) put(x, 9, z, 'glass')
      put(x, 10, z, 'emerald_block')
    }
  }
  put(0, 9, 0, 'sea_lantern')
  put(0, 11, 0, 'sea_lantern')
  put(0, 12, 0, 'emerald_block')
  return blueprint({ name: '绿宝石浮空灯塔', author: '方块工坊',
    description: '橡木与玻璃围住灯芯，绿宝石塔冠照亮夜空。', voxels })
}

async function save(file, records) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(records), { flag: 'wx' })
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file)
        return
      } catch (error) {
        if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(error.code)) throw error
        await delay(10 * 2 ** attempt)
      }
    }
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function reclaimLock(path) {
  const info = await stat(path)
  const raw = await readFile(path, 'utf8')
  let owner
  try {
    owner = JSON.parse(raw)
  } catch {
    // A process can exit between exclusive creation and writing the owner.
  }
  if (Number.isSafeInteger(owner?.pid) && owner.pid > 0) {
    try {
      process.kill(owner.pid, 0)
      return
    } catch (error) {
      if (error.code !== 'ESRCH') return
    }
  } else {
    const timestamp = Number.isFinite(owner?.timestamp) ? Math.min(owner.timestamp, info.mtimeMs) : info.mtimeMs
    if (Date.now() - timestamp < 5000) return
  }

  // Only one contender may remove this particular stale generation.
  const guard = path + '.' + createHash('sha256').update(raw).digest('hex')
  await mkdir(guard)
  try {
    if (await readFile(path, 'utf8') === raw && (await stat(path)).ino === info.ino) {
      await rm(path)
    }
  } finally {
    await rm(guard, { recursive: true })
  }
}

async function acquireLock(path) {
  const owner = JSON.stringify({ pid: process.pid, timestamp: Date.now(), nonce: randomUUID() })
  const deadline = Date.now() + 15000
  for (let pause = 8; ; pause = Math.min(250, pause * 2)) {
    try {
      await writeFile(path, owner, { flag: 'wx' })
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (Date.now() >= deadline) throw new Error('等待蓝图写锁超时')
      try {
        await reclaimLock(path)
      } catch (race) {
        if (!['ENOENT', 'EEXIST'].includes(race.code)) throw race
      }
      await delay(pause + Math.random() * pause)
    }
  }
}

export function createBlueprintStore(dataDir) {
  const file = join(dataDir, 'blueprints.json')
  let records
  let queue = Promise.resolve()

  const lock = file + '.lock'
  let version

  async function reload() {
    const info = await stat(file, { bigint: true })
    if (records && info.ino === version?.ino && info.mtimeNs === version.mtimeNs) return
    const saved = JSON.parse(await readFile(file, 'utf8'))
    records = saved.map(item => ({
      ...item, voxels: normalizeVoxels(item.voxels),
      entities: normalizeEntities(item.entities), tileEntities: normalizeTileEntities(item.tileEntities)
    }))
    version = info
  }

  async function transaction(action, write) {
    if (!write && records) {
      try {
        await reload()
      } catch (error) {
        if (!['EISDIR', 'ENOENT'].includes(error.code)) throw error
      }
      return structuredClone(action(records))
    }
    await mkdir(dataDir, { recursive: true })
    await acquireLock(lock)
    try {
      // Always check the on-disk generation after acquiring the lock.
      try {
        await reload()
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        const initial = [lighthouse()]
        await save(file, initial)
        records = initial
        version = undefined
      }
      const next = write ? records.slice() : records
      const value = action(next)
      if (write) {
        await save(file, next)
        records = next
      }
      version = await stat(file, { bigint: true })
      return structuredClone(value)
    } finally {
      await rm(lock, { force: true })
    }
  }

  function run(action, write = false) {
    const result = queue.then(() => transaction(action, write))
    queue = result.catch(() => {})
    return result
  }

  function indexOf(items, id) {
    const index = items.findIndex(item => item.id === id)
    if (index < 0) throw Object.assign(new Error('找不到蓝图'), { status: 404 })
    return index
  }

  return {
    flush() {
      return queue
    },
    listBlueprints() {
      return run(items => items.map(({ voxels, entities, tileEntities, ...fields }) => ({
        ...fields, blockCount: voxels.length, bounds: boundsOf(voxels),
        entityCount: entities.length, tileEntityCount: tileEntities.length
      })))
    },
    getBlueprint(id) {
      return run(items => items[indexOf(items, id)])
    },
    createBlueprint(input) {
      return run(items => {
        const created = blueprint(input)
        items.unshift(created)
        return created
      }, true)
    },
    updateBlueprint(id, input) {
      return run(items => {
        const index = indexOf(items, id)
        items[index] = blueprint(input, items[index])
        return items[index]
      }, true)
    },
    deleteBlueprint(id) {
      return run(items => {
        items.splice(indexOf(items, id), 1)
        return { deletedId: id }
      }, true)
    }
  }
}
