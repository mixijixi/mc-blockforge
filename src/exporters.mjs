import { MAX_BLOCKS } from '../public/modules/limits.js';
import { gzipSync, gunzipSync } from 'node:zlib'
import { boundsOf, normalizeProperties, normalizeVoxels, normalizeEntities, normalizeTileEntities, normalizeSlot, validate } from './store.mjs'

function mappedCells(voxels, blockMap) {
  const cells = normalizeVoxels(voxels)
  let bytes = 0
  for (const cell of cells) {
    const key = cell.block
    const entry = blockMap instanceof Map ? blockMap.get(key) : blockMap?.[key]
    const id = (typeof entry === 'string' ? entry : entry?.mcId) ?? key
    validate(typeof id === 'string' && id.length <= 65535 && /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(id), '方块映射无效')
    cell.block = id.includes(':') ? id : 'minecraft:' + id
    bytes += cell.block.length
    validate(bytes <= 32 * 1024 * 1024, '映射后的方块名称总长度过大')
  }
  return cells
}

export function safeName(name) {
  validate(typeof name === 'string', '名称必须是文本')
  return name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 100).replace(/^_+|_+$/g, '') || 'blockforge'
}

const END = 0, BYTE = 1, SHORT = 2, INT = 3, LONG = 4, FLOAT = 5, DOUBLE = 6
const BYTE_ARRAY = 7, STRING = 8, LIST = 9, COMPOUND = 10, INT_ARRAY = 11, LONG_ARRAY = 12

function encodeModifiedUTF(value) {
  validate(typeof value === 'string' && value.length <= 65535, 'NBT 文本必须是最多 65535 字节的字符串')
  // DataOutput.writeUTF encodes UTF-16 code units separately, including surrogate pairs.
  let length = 0
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i)
    if (unit > 0 && unit < 128) length++
    else length += unit < 2048 ? 2 : 3
  }
  validate(length <= 65535, 'NBT 文本超过 65535 字节')
  const bytes = Buffer.allocUnsafe(length + 2)
  bytes.writeUInt16BE(length)
  let pos = 2
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i)
    if (unit > 0 && unit < 128) {
      bytes[pos++] = unit
    } else {
      if (unit < 2048) {
        bytes[pos++] = 0xc0 | (unit >> 6)
      } else {
        bytes[pos++] = 0xe0 | (unit >> 12)
        bytes[pos++] = 0x80 | ((unit >> 6) & 63)
      }
      bytes[pos++] = 0x80 | (unit & 63)
    }
  }
  return bytes
}

export function encodeNBT(root) {
  const chunks = []
  function number(type, value) {
    const size = [0, 1, 2, 4, 8, 4, 8][type]
    validate(size, '未知 NBT 数值类型')
    const buffer = Buffer.allocUnsafe(size)
    if (type === LONG) {
      validate(typeof value !== 'number' || Number.isSafeInteger(value), 'NBT 长整数精度不足')
      buffer.writeBigInt64BE(BigInt(value))
    } else if (type === FLOAT) buffer.writeFloatBE(value)
    else if (type === DOUBLE) buffer.writeDoubleBE(value)
    else buffer.writeIntBE(value, 0, size)
    chunks.push(buffer)
  }
  function string(value) {
    chunks.push(encodeModifiedUTF(value))
  }
  function payload(type, value) {
    switch (type) {
      case STRING: return string(value)
      case COMPOUND: return compound(value)
      case LIST: {
        const { elemType, items } = Array.isArray(value) ? { elemType: COMPOUND, items: value } : value
        number(BYTE, elemType)
        number(INT, items.length)
        for (const item of items) payload(elemType, item)
        break
      }
      case BYTE_ARRAY:
        number(INT, value.length)
        chunks.push(Buffer.from(value))
        break
      case INT_ARRAY: case LONG_ARRAY: {
        const width = type === INT_ARRAY ? 4 : 8
        if (Buffer.isBuffer(value)) {
          validate(value.length % width === 0, 'NBT 数组长度无效')
          number(INT, value.length / width)
          chunks.push(value)
          break
        }
        number(INT, value.length)
        const data = Buffer.allocUnsafe(value.length * width)
        value.forEach((item, i) => {
          if (type === INT_ARRAY) data.writeInt32BE(item, i * width)
          else data.writeBigInt64BE(BigInt(item), i * width)
        })
        chunks.push(data)
        break
      }
      default: number(type, value)
    }
  }
  function compound(fields) {
    for (const [name, [type, value]] of Object.entries(fields)) {
      number(BYTE, type)
      string(name)
      payload(type, value)
    }
    number(BYTE, END)
  }
  number(BYTE, COMPOUND)
  string('')
  compound(root)
  return Buffer.concat(chunks)
}

const axes = ['x', 'y', 'z']
const standFlags = { Small: 'small', ShowArms: 'showArms', NoBasePlate: 'noBasePlate', Marker: 'marker',
  Invisible: 'invisible', CustomNameVisible: 'showName' }
const equipmentLists = { ArmorItems: ['feet', 'legs', 'chest', 'head'], HandItems: ['mainhand', 'offhand'] }
const singleItems = { decorated_pot: 'item', lectern: 'Book', jukebox: 'RecordItem' }
const shortId = id => typeof id === 'string' ? id.replace(/^minecraft:/, '') : ''
const fullId = id => id.includes(':') ? id : 'minecraft:' + id
const listTag = (elemType, items) => [LIST, { elemType, items }]
const listItems = tag => tag?.[0] === LIST ? tag[1].items : []
const textTag = text => [STRING, JSON.stringify({ text })]

function entryBounds(entities, tiles) {
  return boundsOf([...tiles, ...entities.map(({ x, y, z }) => ({
    x: Math.floor(x), y: Math.floor(y), z: Math.floor(z)
  }))])
}

function tileId(block = 'unknown') {
  if (block.includes(':')) return block
  if (block.endsWith('_hanging_sign')) return 'hanging_sign'
  if (block.endsWith('_sign')) return 'sign'
  if (block.endsWith('_shulker_box')) return 'shulker_box'
  if (block.endsWith('_command_block')) return 'command_block'
  return block
}

function componentText(value) {
  if (typeof value === 'string' && /^\s*["\[{]/.test(value)) {
    try { value = JSON.parse(value) } catch { return value }
  }
  function flatten(node, depth) {
    if (node == null || depth > 128) return ''
    if (Array.isArray(node)) return node.map(item => flatten(item, depth + 1)).join('')
    if (typeof node !== 'object') return String(node)
    return String(node.text ?? node.translate ?? '') + flatten(node.extra, depth + 1)
  }
  return flatten(value, 0)
}

function tagText(tag) {
  if (!tag) return ''
  const [type, value] = tag
  if (type === COMPOUND) return (value.text?.[1] ?? value.translate?.[1] ?? '') + tagText(value.extra)
  if (type === LIST) return value.items.map(item => tagText([value.elemType, item])).join('')
  return componentText(value)
}

function signLines(fields) {
  const lines = []
  for (const side of ['front_text', 'back_text']) {
    const messages = fields[side]?.[1].messages
    for (const value of listItems(messages)) lines.push(tagText([messages[1].elemType, value]))
  }
  if (!lines.length) {
    for (let i = 1; i <= 4; i++) lines.push(tagText(fields['Text' + i]))
  }
  return lines.filter(line => line.trim())
}

function stackName(stack) {
  return tagText(stack.components?.[1]['minecraft:custom_name'] ?? stack.tag?.[1].display?.[1].Name ?? stack.CustomName)
}

function readItems(fields) {
  const items = []
  function add(stack, slot) {
    const id = shortId(stack?.id?.[1])
    const count = stack?.count?.[1] ?? stack?.Count?.[1] ?? 1
    if (!id || id === 'air' || count <= 0) return
    items.push({ slot, id, count, customName: stackName(stack) })
  }
  listItems(fields.Items).forEach((stack, index) => add(stack, stack.Slot?.[1] ?? index))
  for (const [name, slots] of Object.entries(equipmentLists)) {
    const stacks = listItems(fields[name])
    slots.forEach((slot, index) => add(fields.equipment?.[1][slot]?.[1] ?? stacks[index], slot))
  }
  add(fields.Item?.[1], 'item')
  for (const name of Object.values(singleItems)) add(fields[name]?.[1], 0)
  return items
}

function readEntry(nbt, origin, tile) {
  const id = shortId(nbt.id?.[1])
  const entry = { id: id || (tile ? '' : 'unknown'), nbt }
  const position = tile ? [] : listItems(nbt.Pos)
  axes.forEach((axis, i) => {
    const local = position[i] ?? nbt[axis]?.[1] ?? 0
    validate(Number.isFinite(local), '实体坐标无效')
    entry[axis] = origin[axis] + local
  })
  if (nbt.CustomName) entry.customName = tagText(nbt.CustomName)
  const items = readItems(nbt)
  if (items.length || nbt.Items) entry.items = items
  if (tile) {
    if (nbt.Command) entry.command = nbt.Command[1]
    const lines = signLines(nbt)
    if (lines.length) entry.signText = lines
  } else {
    const frame = id === 'item_frame' || id === 'glow_item_frame'
    // Hanging entities carry both a floating Pos and the block they are
    // attached to. Some Litematica files contain a stale Pos after moving a
    // frame, while TileX/TileY/TileZ still identify the correct anchor block.
    // Rebuild the frame center from that authoritative block anchor.
    if (frame && axes.every(axis => Number.isFinite(nbt['Tile' + axis[0].toUpperCase() + axis.slice(1)]?.[1]))) {
      const tilePosition = axes.map(axis => nbt['Tile' + axis[0].toUpperCase() + axis.slice(1)][1])
      const facing = nbt.Facing?.[1]
      const normal = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][facing]
      // Item frames are 1/16 thick (half-thickness 1/32) pressed flush against the backing block face:
      // center = tile + 0.5 - normal * (0.5 - 1/32) = tile + 0.5 - normal * 0.46875.
      if (normal) axes.forEach((axis, i) => { entry[axis] = origin[axis] + tilePosition[i] + 0.5 - normal[i] * 0.46875 })
    }
    const facingYaw = frame ? [0, 0, 180, 0, 90, -90][nbt.Facing?.[1]] : undefined
    const facingPitch = frame ? [90, -90, 0, 0, 0, 0][nbt.Facing?.[1]] : undefined
    const [yaw = facingYaw ?? 0, pitch = facingPitch ?? 0] = listItems(nbt.Rotation)
    Object.assign(entry, { yaw, pitch })
    if (id === 'armor_stand') {
      const stand = entry.armorStand = {}
      for (const [tag, flag] of Object.entries(standFlags)) stand[flag] = Boolean(nbt[tag]?.[1])
      stand.pose = Object.fromEntries(Object.entries(nbt.Pose?.[1] ?? {})
        .filter(([, tag]) => listItems(tag).length === 3)
        .map(([part, tag]) => [part, listItems(tag)]))
    }
  }
  return entry
}

function setName(fields, name) {
  if (name == null || tagText(fields.CustomName) === name) return
  if (name) fields.CustomName = textTag(name)
  else delete fields.CustomName
}

function writeStack(item, previous, withSlot = false) {
  if (!item) return {}
  const stack = shortId(previous?.id?.[1]) === item.id ? previous : {}
  stack.id ??= [STRING, fullId(item.id)]
  if (withSlot) stack.Slot = [BYTE, item.slot > 127 ? item.slot - 256 : item.slot]
  if ((stack.count?.[1] ?? stack.Count?.[1]) !== item.count) {
    if (stack.Count && !stack.count && item.count <= 127) stack.Count = [BYTE, item.count]
    else {
      delete stack.Count
      stack.count = [INT, item.count]
    }
  }
  if (item.customName != null && item.customName !== stackName(stack)) {
    const legacy = stack.tag?.[1].display?.[1]
    if (legacy?.Name) delete legacy.Name
    delete stack.CustomName
    if (item.customName) {
      validate(!stack.components || stack.components[0] === COMPOUND, '物品组件类型无效')
      stack.components ??= [COMPOUND, {}]
      stack.components[1]['minecraft:custom_name'] = textTag(item.customName)
    } else if (stack.components) delete stack.components[1]['minecraft:custom_name']
  }
  return stack
}

function writeItems(fields, entry, tile) {
  const { id, items, nbt } = entry
  const frame = id === 'item_frame' || id === 'glow_item_frame'
  const single = frame ? 'Item' : Object.hasOwn(singleItems, id) ? singleItems[id] : null
  const stand = id === 'armor_stand'
  const container = ['chest_minecart', 'hopper_minecart', 'chest', 'trapped_chest', 'hopper',
    'barrel', 'furnace', 'blast_furnace', 'smoker', 'dispenser', 'dropper', 'shulker_box', 'brewing_stand'].includes(id)
  if (nbt) {
    if (!items) return
    const original = readItems(fields)
    if (items.length === original.length && items.every((item, i) => {
      const old = original[i]
      return item.slot === old.slot && item.id === old.id && item.count === old.count &&
        (item.customName ?? old.customName) === old.customName
    })) return
  }
  const slots = new Map((items ?? []).map(item => {
    const slot = normalizeSlot(item.slot)
    return [slot, slot === item.slot ? item : { ...item, slot }]
  }))
  if (single) {
    const item = slots.get('item') ?? slots.get(0)
    if (item) fields[single] = [COMPOUND, writeStack(item, fields[single]?.[1])]
    else delete fields[single]
    return
  }
  const inventory = [...slots.values()].filter(item => typeof item.slot === 'number')
  if (fields.Items || container || inventory.length || (tile && items)) {
    const old = new Map(listItems(fields.Items).map((stack, index) => [stack.Slot?.[1] ?? index, stack]))
    fields.Items = listTag(COMPOUND, inventory.map(item => writeStack(item, old.get(item.slot), true)))
  }
  if (tile) return
  for (const [tag, names] of Object.entries(equipmentLists)) {
    if (fields.equipment) {
      validate(fields.equipment[0] === COMPOUND, '装备类型无效')
      const equipment = fields.equipment[1]
      for (const slot of names) {
        if (slots.has(slot)) equipment[slot] = [COMPOUND, writeStack(slots.get(slot), equipment[slot]?.[1])]
        else delete equipment[slot]
      }
    } else if (stand || fields[tag] || names.some(name => slots.has(name))) {
      const old = listItems(fields[tag])
      fields[tag] = listTag(COMPOUND, names.map((slot, index) => writeStack(slots.get(slot), old[index])))
    }
  }
}

function entryNBT(entry, min, tile) {
  // normalizeEntries already deep-copied the raw tags, including nested item components.
  const fields = entry.nbt ?? {}
  const coords = axes.map(axis => entry[axis] - min[axis])
  fields.id = [STRING, fullId(entry.id)]
  setName(fields, entry.customName)
  writeItems(fields, entry, tile)
  if (tile) {
    axes.forEach((axis, i) => {
      validate(coords[i] >= -2147483648 && coords[i] <= 2147483647, '方块实体坐标越界')
      fields[axis] = [INT, coords[i]]
    })
    delete fields.TileX
    delete fields.TileY
    delete fields.TileZ
    if (entry.command != null) fields.Command = [STRING, entry.command]
    if (entry.signText && JSON.stringify(entry.signText) !== JSON.stringify(signLines(fields))) {
      for (let i = 1; i <= 4; i++) delete fields['Text' + i]
      for (const [index, side] of ['front_text', 'back_text'].entries()) {
        validate(!fields[side] || fields[side][0] === COMPOUND, '告示牌数据无效')
        fields[side] ??= [COMPOUND, {}]
        fields[side][1].messages = listTag(STRING, Array.from({ length: 4 },
          (_, line) => textTag(entry.signText[index * 4 + line] ?? '')[1]))
      }
    }
    return fields
  }
  fields.Pos = listTag(DOUBLE, coords)
  axes.forEach((axis, i) => {
    if (fields[axis]) fields[axis] = [DOUBLE, coords[i]]
  })
  const oldYaw = listItems(fields.Rotation)[0]
  const [mx, my, mz] = listItems(fields.Motion)
  if (Number.isFinite(oldYaw) && [mx, my, mz].every(Number.isFinite) && (mx || mz)) {
    const delta = (entry.yaw - oldYaw) % 360
    if (delta) {
      const radians = delta * Math.PI / 180
      const sin = delta % 90 === 0 ? Math.round(Math.sin(radians)) : Math.sin(radians)
      const cos = delta % 90 === 0 ? Math.round(Math.cos(radians)) : Math.cos(radians)
      fields.Motion = listTag(DOUBLE, [mx * cos - mz * sin, my, mx * sin + mz * cos])
    }
  }
  fields.Rotation = listTag(FLOAT, [entry.yaw, entry.pitch])
  fields.Motion ??= listTag(DOUBLE, [0, 0, 0])
  fields.OnGround ??= [BYTE, 1]
  if (entry.id === 'hopper_minecart') fields.Enabled ??= [BYTE, 1]
  if (entry.id === 'armor_stand') {
    const stand = entry.armorStand ?? {}
    for (const [tag, flag] of Object.entries(standFlags)) {
      if (!entry.nbt || stand[flag] != null && Boolean(fields[tag]?.[1]) !== stand[flag]) {
        fields[tag] = [BYTE, Number(stand[flag] ?? false)]
      }
    }
    if (stand.pose && Object.keys(stand.pose).length) {
      const pose = Object.fromEntries(Object.entries(stand.pose).map(([part, angles]) => [part, listTag(FLOAT, angles)]))
      fields.Pose = [COMPOUND, { ...fields.Pose?.[1], ...pose }]
    }
  }
  if (entry.id === 'item_frame' || entry.id === 'glow_item_frame') {
    const facing = entry.pitch <= -45 ? 1 : entry.pitch >= 45 ? 0
      : [3, 4, 2, 5][(Math.round(entry.yaw / 90) % 4 + 4) % 4]
    fields.Facing = [BYTE, facing]
    for (const [i, key] of ['TileX', 'TileY', 'TileZ'].entries()) {
      if (fields[key]) fields[key] = [INT, Math.floor(coords[i])]
    }
    fields.ItemRotation ??= [BYTE, 0]
    fields.Fixed ??= [BYTE, 0]
  }
  return fields
}

function vector({ x, y, z }) {
  return [COMPOUND, { x: [INT, x], y: [INT, y], z: [INT, z] }]
}

export function encodeLitematic({ name = 'BlockForge', author = 'Player', description = '', voxels, blockMap,
  entities = [], tileEntities = [] }) {
  const cells = mappedCells(voxels, blockMap)
  entities = normalizeEntities(entities)
  tileEntities = normalizeTileEntities(tileEntities)
  const zero = { x: 0, y: 0, z: 0 }
  const { min, max } = boundsOf(cells) ?? entryBounds(entities, tileEntities) ?? { min: zero, max: zero }
  const size = { x: max.x - min.x + 1, y: max.y - min.y + 1, z: max.z - min.z + 1 }
  const volume = size.x * size.y * size.z
  const palette = [{ Name: [STRING, 'minecraft:air'] }]
  const ids = new Map([['minecraft:air', 0]])
  const fluidTicks = []
  for (const cell of cells) {
    const { block, properties } = cell
    if (isAirBlock(block)) {
      cell.paletteIndex = 0
      continue
    }
    if (fluidTicks.length < 16384 && (block === 'minecraft:water' || block === 'minecraft:lava' ||
        properties?.waterlogged === 'true')) {
      fluidTicks.push({
        Fluid: [STRING, block === 'minecraft:lava' ? block : 'minecraft:water'],
        Priority: [INT, 0], SubTick: [LONG, 0], Time: [INT, 1],
        x: [INT, cell.x - min.x], y: [INT, cell.y - min.y], z: [INT, cell.z - min.z]
      })
    }
    const state = properties ? block + JSON.stringify(properties) : block
    if (!ids.has(state)) {
      const entry = { Name: [STRING, block] }
      if (properties) {
        const fields = Object.entries(properties).map(([key, value]) => [key, [STRING, value]])
        entry.Properties = [COMPOUND, Object.fromEntries(fields)]
      }
      ids.set(state, palette.length)
      palette.push(entry)
    }
    cell.paletteIndex = ids.get(state)
  }
  const bits = Math.max(2, Math.ceil(Math.log2(ids.size)))
  const length = Math.ceil(volume * bits / 64) * 8
  validate(length <= 64 * 1024 * 1024, '蓝图范围过大，请缩小方块间距')
  const states = Buffer.alloc(length)
  function mergeWord(offset, value) {
    const word = states.readBigUInt64BE(offset) | value
    states.writeBigInt64BE(BigInt.asIntN(64, word), offset)
  }
  let total = 0
  for (const { x, y, z, paletteIndex } of cells) {
    const id = BigInt(paletteIndex)
    if (!id) continue
    total++
    const index = ((y - min.y) * size.z + (z - min.z)) * size.x + (x - min.x)
    const bit = index * bits
    const offset = Math.floor(bit / 64) * 8
    const shift = BigInt(bit % 64)
    mergeWord(offset, id << shift)
    if (bit % 64 + bits > 64) mergeWord(offset + 8, id >> (64n - shift))
  }
  const now = Date.now()
  const region = {
    Position: vector(zero), Size: vector(size),
    BlockStatePalette: [LIST, palette],
    BlockStates: [LONG_ARRAY, states],
    Entities: [LIST, entities.map(entry => entryNBT(entry, min, false))],
    TileEntities: [LIST, tileEntities.map(entry => entryNBT(entry, min, true))],
    PendingBlockTicks: [LIST, []], PendingFluidTicks: [LIST, fluidTicks]
  }
  return gzipSync(encodeNBT({
    MinecraftDataVersion: [INT, 3953], Version: [INT, 6], SubVersion: [INT, 1],
    Metadata: [COMPOUND, {
      Author: [STRING, author], Description: [STRING, description], Name: [STRING, name],
      RegionCount: [INT, 1], TimeCreated: [LONG, now], TimeModified: [LONG, now],
      TotalBlocks: [INT, total], TotalVolume: [INT, volume], EnclosingSize: vector(size)
    }],
    Regions: [COMPOUND, { Main: [COMPOUND, region] }]
  }))
}

const maxNBTBytes = 96 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function readNBT(bytes) {
  let cursor = 0
  let remainingTags = 2_000_000
  function take(length) {
    const start = cursor
    cursor += length
    validate(length >= 0 && cursor <= bytes.length, 'NBT 数据截断或长度无效')
    return start
  }
  const tag = () => bytes.readUInt8(take(1))
  const int = () => bytes.readInt32BE(take(4))
  function string() {
    const length = bytes.readUInt16BE(take(2))
    const data = bytes.subarray(take(length), cursor)
    try {
      return utf8.decode(data)
    } catch {
      // Java writeUTF encodes NUL and surrogate pairs differently from standard UTF-8.
      const fixed = data.toString('latin1').replace(/\xc0\x80/g, '\0')
        .replace(/\xed[\xa0-\xbf][\x80-\xbf]/g, match => {
          const unit = 0xd000 | ((match.charCodeAt(1) & 63) << 6) | (match.charCodeAt(2) & 63)
          return String.fromCharCode(unit)
        })
      return fixed.split(/([\ud800-\udfff]+)/).map((part, i) =>
        i % 2 ? part : utf8.decode(Buffer.from(part, 'latin1'))).join('')
    }
  }
  function read(type, depth, typed = false, regionLimit = 0) {
    validate(depth <= 512 && --remainingTags >= 0, 'NBT 结构过于复杂')
    switch (type) {
      case BYTE: return bytes.readInt8(take(1))
      case SHORT: return bytes.readInt16BE(take(2))
      case INT: return int()
      case LONG: {
        const value = bytes.readBigInt64BE(take(8))
        return typed ? String(value) : value
      }
      case FLOAT: return bytes.readFloatBE(take(4))
      case DOUBLE: return bytes.readDoubleBE(take(8))
      case STRING: return string()
      case BYTE_ARRAY: {
        const length = int()
        const array = new Int8Array(bytes.buffer, bytes.byteOffset + take(length), length)
        if (typed) validate((remainingTags -= length) >= 0, 'NBT 数组过大')
        return typed ? Array.from(array) : array
      }
      case INT_ARRAY: {
        const length = int()
        const start = take(length * 4)
        if (typed) validate((remainingTags -= length) >= 0, 'NBT 数组过大')
        const values = typed ? new Array(length) : new Int32Array(length)
        for (let i = 0; i < length; i++) values[i] = bytes.readInt32BE(start + i * 4)
        return values
      }
      case LONG_ARRAY: {
        // Keep big-endian words in place for unsigned, random-access state unpacking.
        const length = int()
        const start = take(length * 8)
        if (typed) {
          validate((remainingTags -= length) >= 0, 'NBT 数组过大')
          return Array.from({ length }, (_, i) => String(bytes.readBigInt64BE(start + i * 8)))
        }
        return bytes.subarray(start, cursor)
      }
      case LIST: {
        const child = tag()
        const count = int()
        validate(count >= 0 && count <= remainingTags && child <= LONG_ARRAY &&
          (child !== END || count === 0), 'NBT 列表无效')
        const items = []
        if (regionLimit) validate(!count || child === COMPOUND && count <= regionLimit, '实体列表无效或数量超限')
        for (let i = 0; i < count; i++) items.push(read(child, depth + 1, typed || regionLimit > 0))
        return typed ? { elemType: child, items } : items
      }
      case COMPOUND: {
        const fields = Object.create(null)
        for (let child = tag(); child !== END; child = tag()) {
          const name = string()
          let limit = 0
          if (depth === 2 && child === LIST) {
            if (name === 'Entities') limit = 4000
            if (name === 'TileEntities') limit = 10000
          }
          const value = read(child, depth + 1, typed, limit)
          fields[name] = typed ? [child, value] : value
        }
        return fields
      }
      default: validate(false, '未知 NBT 标签')
    }
  }
  validate(tag() === COMPOUND, '无效的 NBT 根标签')
  string()
  const root = read(COMPOUND, 0)
  validate(cursor === bytes.length, 'NBT 末尾存在多余数据')
  return root
}

function isAirBlock(id) {
  return /^(?:minecraft:)?(?:air|cave_air|void_air)$/.test(id)
}

function readState(entry) {
  validate(typeof entry?.Name === 'string', '调色板缺少方块名称')
  const block = entry.Name.replace(/^minecraft:/, '')
  if (isAirBlock(block)) return null
  const properties = normalizeProperties(entry.Properties)
  const state = properties ? { block, properties } : { block }
  return { state, bytes: Buffer.byteLength(JSON.stringify(state)) }
}

function mergeRegion(region, cells) {
  const { Position, Size, BlockStatePalette, BlockStates } = region
  const origin = {}
  for (const axis of ['x', 'y', 'z']) {
    const size = Size?.[axis]
    const pos = Position?.[axis]
    validate(Number.isSafeInteger(size) && size !== 0 && Number.isSafeInteger(pos), '投影区域尺寸或位置无效')
    origin[axis] = size < 0 ? pos + size + 1 : pos
  }
  const width = Math.abs(Size.x)
  const layer = width * Math.abs(Size.z)
  const volume = layer * Math.abs(Size.y)
  validate(Array.isArray(BlockStatePalette) && BlockStatePalette.length > 0, '无效的方块调色板')
  const palette = BlockStatePalette.map(readState)
  const bits = Math.max(2, Math.ceil(Math.log2(palette.length)))
  const mask = (1n << BigInt(bits)) - 1n
  validate(Buffer.isBuffer(BlockStates) && BlockStates.length === Math.ceil(volume * bits / 64) * 8,
    '投影方块数据长度与尺寸不符')

  let offset = -1
  let word
  for (let i = 0; i < volume; i++) {
    const bit = i * bits
    const nextOffset = Math.floor(bit / 64) * 8
    if (offset !== nextOffset) {
      offset = nextOffset
      word = BlockStates.readBigUInt64BE(offset)
      if (word === 0n && palette[0] === null) {
        // Skip only complete air indices, retaining any index spanning the next word.
        i = Math.floor((offset * 8 + 64) / bits) - 1
        continue
      }
    }
    const shift = bit % 64
    let value = word >> BigInt(shift)
    if (shift + bits > 64) {
      value |= BlockStates.readBigUInt64BE(offset + 8) << BigInt(64 - shift)
    }
    const entry = palette[Number(value & mask)]
    validate(entry !== undefined, '方块索引超出调色板范围')
    if (entry === null) continue
    const x = origin.x + i % width
    const y = origin.y + Math.floor(i / layer)
    const z = origin.z + Math.floor((i % layer) / width)
    cells.set(key(x, y, z), { x, y, z, entry })
    validate(cells.size <= MAX_BLOCKS, `单个蓝图最多包含 ${MAX_BLOCKS} 个方块`)
  }
  return origin
}

export function decodeLitematic(buffer) {
  validate(buffer instanceof Uint8Array && buffer.length <= maxNBTBytes, '投影数据无效或过大')
  let root
  try {
    const input = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    const gzip = input[0] === 0x1f && input[1] === 0x8b
    root = readNBT(gzip ? gunzipSync(input, { maxOutputLength: maxNBTBytes }) : input)
  } catch (error) {
    if (error.status === 400) throw error
    validate(false, '投影文件损坏或解压后过大')
  }
  validate([4, 5, 6, 7].includes(root.Version), '仅支持 Litematica v4 至 v7')
  validate(root.Regions && Object.getPrototypeOf(root.Regions) === null, '投影缺少区域')
  const regions = Object.values(root.Regions)
  validate(regions.length > 0, '投影缺少区域')
  const cells = new Map()
  const entities = [], tileEntities = []
  for (const region of regions) {
    const origin = mergeRegion(region, cells)
    const { Position, Entities = [], TileEntities = [] } = region
    validate(Array.isArray(Entities) && Array.isArray(TileEntities) &&
      entities.length + Entities.length <= 4000 && tileEntities.length + TileEntities.length <= 10000,
    '投影实体列表无效或数量超限')
    // Litematica stores BlockStates and TileEntities relative to the region minimum corner,
    // but stores Entities (Pos and hanging TileX/TileY/TileZ) relative to region.Position.
    for (const nbt of Entities) entities.push(readEntry(nbt, Position, false))
    for (const nbt of TileEntities) tileEntities.push(readEntry(nbt, origin, true))
  }
  for (const tile of tileEntities) {
    const block = cells.get(key(tile.x, tile.y, tile.z))?.entry.state.block
    tile.id ||= tileId(block)
  }
  let bytes = 0
  const voxels = normalizeVoxels(Array.from(cells.values(), ({ x, y, z, entry }) => {
    bytes += entry.bytes
    validate(bytes <= maxNBTBytes, '展开后的方块属性过大')
    return { x, y, z, ...entry.state }
  }))
  const bounds = boundsOf(voxels) ?? entryBounds(entities, tileEntities)
  if (bounds) {
    const { min, max } = bounds
    const centerX = Math.floor((min.x + max.x) / 2)
    const centerZ = Math.floor((min.z + max.z) / 2)
    for (const cell of [...voxels, ...entities, ...tileEntities]) {
      cell.x -= centerX
      cell.y -= min.y
      cell.z -= centerZ
    }
  }
  const { Name = '', Author = '', Description = '' } = root.Metadata ?? {}
  validate([Name, Author, Description].every(value => typeof value === 'string'), '投影元数据无效')
  const dataVersion = root.MinecraftDataVersion ?? 0
  validate(Number.isSafeInteger(dataVersion), '投影数据版本无效')
  return {
    name: Name, author: Author, description: Description, version: root.Version, dataVersion,
    regionCount: regions.length, tileEntityCount: tileEntities.length, entityCount: entities.length,
    entities: normalizeEntities(entities), tileEntities: normalizeTileEntities(tileEntities),
    totalBlocks: voxels.length, bounds: boundsOf(voxels), voxels
  }
}

function key(x, y, z) {
  return x + ',' + y + ',' + z
}

const fillLimit = 32768

function growBox(grid, { x, y, z, block }) {
  let endX = x, endY = y, endZ = z
  while (endX - x + 1 < fillLimit && grid.get(key(endX + 1, y, z)) === block) endX++
  const width = endX - x + 1
  function matchesRow(rowY, rowZ) {
    for (let i = x; i <= endX; i++) {
      if (grid.get(key(i, rowY, rowZ)) !== block) return false
    }
    return true
  }
  while (width * (endZ - z + 2) <= fillLimit && matchesRow(y, endZ + 1)) endZ++
  const layerSize = width * (endZ - z + 1)
  function matchesLayer(layerY) {
    for (let k = z; k <= endZ; k++) {
      if (!matchesRow(layerY, k)) return false
    }
    return true
  }
  while (layerSize * (endY - y + 2) <= fillLimit && matchesLayer(endY + 1)) endY++
  for (let j = y; j <= endY; j++) {
    for (let k = z; k <= endZ; k++) {
      for (let i = x; i <= endX; i++) grid.delete(key(i, j, k))
    }
  }
  return [endX, endY, endZ]
}

// Commands target 1.21. Keep the legacy Count tag intact in the separate litematic path.
function commandSNBT(fields) {
  const stacks = [...listItems(fields.Items), ...listItems(fields.ArmorItems), ...listItems(fields.HandItems)]
  for (const name of ['Item', ...Object.values(singleItems)]) {
    if (fields[name]?.[0] === COMPOUND) stacks.push(fields[name][1])
  }
  for (const stack of stacks) {
    if (!stack.Count) continue
    validate(Number.isInteger(stack.Count[1]), '物品数量无效')
    stack.count ??= [INT, stack.Count[1]]
    delete stack.Count
    const name = stack.tag?.[1].display?.[1].Name
    if (name) {
      validate(!stack.components || stack.components[0] === COMPOUND, '物品组件类型无效')
      stack.components ??= [COMPOUND, {}]
      stack.components[1]['minecraft:custom_name'] ??= name
    }
  }
  return snbt([COMPOUND, fields])
}

function quoteSNBT(text) {
  return '"' + text.replace(/["\\]/g, '\\$&').replace(/[\r\n\u2028\u2029]/g, ' ') + '"'
}

function snbt([type, value]) {
  switch (type) {
    case STRING: return quoteSNBT(value)
    case COMPOUND: return '{' + Object.entries(value).map(([name, tag]) =>
      (/^[\w.+-]+$/.test(name) ? name : quoteSNBT(name)) + ':' + snbt(tag)).join(',') + '}'
    case LIST: return '[' + value.items.map(item => snbt([value.elemType, item])).join(',') + ']'
    case BYTE_ARRAY: return '[B;' + value.map(n => n + 'b').join(',') + ']'
    case INT_ARRAY: return '[I;' + value.join(',') + ']'
    case LONG_ARRAY: return '[L;' + value.map(n => n + 'L').join(',') + ']'
    default: return String(value) + ['', 'b', 's', '', 'L', 'f', 'd'][type]
  }
}

export function generateMcfunction({
  name = 'BlockForge', voxels, entities = [], tileEntities = [],
  originX = 0, originY = 0, originZ = 0, optimizeFill = true, blockMap
}) {
  const filename = safeName(name) + '.mcfunction'
  validate([originX, originY, originZ].every(Number.isSafeInteger), '原点必须是安全整数')
  validate(typeof optimizeFill === 'boolean', 'optimizeFill 必须为布尔值')
  function position(x, y, z) {
    const coords = [x + originX, y + originY, z + originZ]
    validate(coords.every(Number.isSafeInteger), '偏移后坐标超出范围')
    return '~' + coords.join(' ~')
  }
  const cells = mappedCells(voxels, blockMap).sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x)
  for (const cell of cells) {
    if (!cell.properties) continue
    const suffix = Object.entries(cell.properties).map(([key, value]) => {
      validate(/^[a-z0-9_.-]+$/.test(key) && /^[a-z0-9_.-]+$/.test(value), '方块状态无法用于指令')
      return key + '=' + value
    })
    cell.block += '[' + suffix.join(',') + ']'
  }
  const grid = new Map(cells.map(({ x, y, z, block }) => [key(x, y, z), block]))
  const commands = []
  for (const cell of cells) {
    const { x, y, z, block } = cell
    if (!grid.has(key(x, y, z))) continue
    const start = position(x, y, z)
    const end = optimizeFill ? position(...growBox(grid, cell)) : start
    commands.push(start === end ? 'setblock ' + start + ' ' + block : 'fill ' + start + ' ' + end + ' ' + block)
  }
  const blockCommands = commands.length
  const zero = { x: 0, y: 0, z: 0 }
  for (const tile of normalizeTileEntities(tileEntities)) {
    const { id, x, y, z, ...fields } = entryNBT(tile, zero, true)
    if (Object.keys(fields).length) {
      commands.push('data merge block ' + position(tile.x, tile.y, tile.z) + ' ' + commandSNBT(fields))
    }
  }
  for (const entity of normalizeEntities(entities)) {
    const { id, Pos, UUID, UUIDMost, UUIDLeast, ...fields } = entryNBT(entity, zero, false)
    const coords = [entity.x + originX, entity.y + originY, entity.z + originZ]
    validate(coords.every(n => Math.abs(n) <= Number.MAX_SAFE_INTEGER), '偏移后坐标超出范围')
    const point = coords.map(n => '~' + Number(n.toFixed(4))).join(' ')
    commands.push('summon ' + id[1] + ' ' + point + ' ' + commandSNBT(fields))
  }
  const header = '# BlockForge Studio · ' + name.replace(/[\r\n\u2028\u2029]/g, ' ') + '\n# Coordinates relative to execution position (standard MC 1.21 .mcfunction syntax)\n'
  return {
    filename, content: header + commands.join('\n') + '\n',
    commandCount: commands.length, originalBlockCount: cells.length,
    compressionRatio: cells.length ? 1 - blockCommands / cells.length : 0
  }
}
