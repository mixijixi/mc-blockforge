import { closeSync, fstatSync, lstatSync, realpathSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import zlib, { inflateRawSync, inflateSync } from 'node:zlib'
import { validate } from './store.mjs'
import { resolveEntityModel } from './mc-entity-models.mjs'
import {
  buildSpecialEntityModel, entityBox, render3DModelIconPng, renderSpriteIconPng, resolveBlockTint
} from './mc-icon-renderer.mjs'

const root = 'assets/minecraft/'
const texturesRoot = root + 'textures/'
const maxEntry = 32 * 1024 * 1024

// Node 22.0 and 22.1 predate zlib.crc32.
export const crc32 = zlib.crc32 ?? function crc32Fallback(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readRange(fd, position, length) {
  const buffer = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const count = readSync(fd, buffer, offset, length - offset, position + offset)
    validate(count > 0, 'ZIP 数据截断')
    offset += count
  }
  return buffer
}

function readDirectory(fd) {
  const size = fstatSync(fd).size
  const length = Math.min(size, 65535 + 22)
  const tail = readRange(fd, size - length, length)
  let end = length - 22
  while (end >= 0) {
    if (tail.readUInt32LE(end) === 0x06054b50 && end + 22 + tail.readUInt16LE(end + 20) === length) break
    end--
  }
  validate(end >= 0 && tail.readUInt32LE(end + 4) === 0, '无效或分卷的 ZIP 文件')
  const count = tail.readUInt16LE(end + 10)
  const directorySize = tail.readUInt32LE(end + 12)
  const directoryOffset = tail.readUInt32LE(end + 16)
  validate(directorySize <= 64 * 1024 * 1024 && directoryOffset + directorySize <= size - length + end,
    'ZIP 中央目录无效或过大')
  const directory = readRange(fd, directoryOffset, directorySize)
  const entries = new Map()
  let offset = 0
  for (let i = 0; i < count; i++) {
    validate(offset + 46 <= directory.length && directory.readUInt32LE(offset) === 0x02014b50, 'ZIP 目录条目无效')
    const nameLength = directory.readUInt16LE(offset + 28)
    const next = offset + 46 + nameLength + directory.readUInt16LE(offset + 30) + directory.readUInt16LE(offset + 32)
    validate(next <= directory.length, 'ZIP 文件名截断')
    const name = directory.toString('utf8', offset + 46, offset + 46 + nameLength)
    entries.set(name, {
      method: directory.readUInt16LE(offset + 10),
      checksum: directory.readUInt32LE(offset + 16),
      compressedSize: directory.readUInt32LE(offset + 20),
      uncompressedSize: directory.readUInt32LE(offset + 24),
      localHeaderOffset: directory.readUInt32LE(offset + 42)
    })
    offset = next
  }
  // Central directory records include each entry's name, size and content CRC.
  const version = createHash('sha256').update(directory).digest('hex')
  return { entries, directoryOffset, version }
}

export function openZipArchive(filePath) {
  const path = resolve(filePath)
  const fd = openSync(path, 'r')
  let index
  try {
    index = readDirectory(fd)
  } finally {
    closeSync(fd)
  }
  const { entries, directoryOffset } = index
  function readEntry(name) {
    const entry = entries.get(name)
    if (!entry) return null
    const { method, compressedSize, uncompressedSize, localHeaderOffset } = entry
    validate((method === 0 || method === 8) && compressedSize <= maxEntry && uncompressedSize <= maxEntry,
      'ZIP 条目过大或压缩方式不支持')
    const file = openSync(path, 'r')
    try {
      const header = readRange(file, localHeaderOffset, 30)
      validate(header.readUInt32LE(0) === 0x04034b50 && header.readUInt16LE(8) === method &&
        !(header.readUInt16LE(6) & 1), 'ZIP 文件头无效或已加密')
      const start = localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      validate(start + compressedSize <= directoryOffset, 'ZIP 条目越界')
      const raw = readRange(file, start, compressedSize)
      const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: uncompressedSize || 1 })
      validate(data.length === uncompressedSize && crc32(data) === entry.checksum, 'ZIP 条目校验失败')
      return data
    } catch (error) {
      if (error.status) throw error
      validate(false, '读取 ZIP 条目失败')
    } finally {
      closeSync(file)
    }
  }
  return { path, entries, readEntry, version: index.version }
}

export function createLayeredArchive(overlay, base) {
  if (!overlay) return base
  if (!base) return overlay
  const entries = new Map(base.entries)
  for (const [key, value] of overlay.entries) entries.set(key, value)
  return {
    path: overlay.path, entries, version: base.version + '+' + overlay.version,
    readEntry(name) {
      return overlay.readEntry(name) ?? base.readEntry(name)
    }
  }
}

function children(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
  } catch {
    return []
  }
}

const archiveName = /\.(jar|zip)$/i
const blockstateFile = /^assets\/minecraft\/blockstates\/([a-z0-9_]+)\.json$/

function sourceInfo(path, archive) {
  let textureCount = 0
  let blockstateCount = 0
  let hasModel = false
  for (const name of archive.entries.keys()) {
    if (name.startsWith(texturesRoot + 'block/') && name.endsWith('.png')) textureCount++
    if (blockstateFile.test(name)) blockstateCount++
    if (name.startsWith(root + 'models/') && name.endsWith('.json')) hasModel = true
  }
  validate(textureCount || blockstateCount || hasModel || archive.entries.has('pack.mcmeta'), '资源包缺少 Minecraft 资源')
  const { size, mtimeMs } = statSync(path)
  const id = createHash('sha256').update(path).update(archive.version).digest('hex').slice(0, 20)
  const kind = /\.zip$/i.test(path) || (blockstateCount < 200 && archive.entries.has('pack.mcmeta')) ? 'pack' : 'client'
  const source = { id, version: archive.version, path, name: basename(path), sizeMB: Number((size / 1048576).toFixed(2)), textureCount, blockstateCount, kind }
  const client = kind === 'client' && /\.jar$/i.test(path)
  return { source, size, mtimeMs, client }
}

export function discoverMinecraftJars(extraPaths = []) {
  const paths = new Set()
  function scan(folder, descend = true) {
    for (const file of children(folder)) {
      const path = join(folder, file.name)
      if (file.isFile() && archiveName.test(file.name)) paths.add(resolve(path))
      if (descend && file.isDirectory()) scan(path, false)
    }
  }
  if (process.env.APPDATA) {
    scan(join(process.env.APPDATA, '.minecraft', 'versions'))
    scan(join(process.env.APPDATA, 'PrismLauncher', 'libraries', 'com', 'mojang', 'minecraft'))
    scan(join(process.env.APPDATA, 'MultiMC', 'libraries', 'com', 'mojang', 'minecraft'))
  }
  if (process.platform === 'win32') {
    for (const drive of ['C:', 'D:', 'E:', 'F:']) {
      scan(drive + '/.minecraft/versions')
      scan(drive + '/Games/.minecraft/versions')
      scan(drive + '/MC/.minecraft/versions')
      scan(drive + '/Minecraft/.minecraft/versions')
      for (const folder of children(drive + '/Software')) {
        if (folder.isDirectory() && /pcl|hmcl|mc|bakaxl|minecraft/i.test(folder.name)) {
          scan(join(drive + '/Software', folder.name, '.minecraft', 'versions'))
        }
      }
    }
  }
  for (const path of extraPaths) {
    if (archiveName.test(path)) paths.add(resolve(path))
    else {
      scan(path)
      scan(join(path, 'versions'))
    }
  }
  const candidates = []
  for (const path of paths) {
    try {
      candidates.push(sourceInfo(path, openZipArchive(path)))
    } catch {
      // Ignore unreadable archives and launchers without vanilla block assets.
    }
  }
  candidates.sort((a, b) => Number(b.client) - Number(a.client) || b.mtimeMs - a.mtimeMs ||
    b.size - a.size || Number(/^\d+\.\d+/.test(b.source.name)) - Number(/^\d+\.\d+/.test(a.source.name)))
  return candidates.map(item => item.source)
}

const caches = new WeakMap()

function readJson(archive, path) {
  if (!archive) return null
  if (!caches.has(archive)) caches.set(archive, new Map())
  const cache = caches.get(archive)
  if (!cache.has(path)) {
    const bytes = archive.readEntry(root + path + '.json')
    try {
      cache.set(path, bytes ? JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) : null)
    } catch {
      validate(false, '资源包 JSON 无效 ' + path)
    }
  }
  return cache.get(path)
}

function cleanPath(value) {
  if (typeof value !== 'string') return null
  const path = value.replace(/^minecraft:/, '')
  if (!/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/.test(path) || path.split('/').some(part => part === '.' || part === '..')) return null
  return path
}

function matches(when, properties) {
  return Object.entries(when).every(([name, value]) => {
    if (name === 'OR') return value.some(condition => matches(condition, properties))
    if (name === 'AND') return value.every(condition => matches(condition, properties))
    return Object.hasOwn(properties, name) && String(value).split('|').includes(String(properties[name]))
  })
}

function selectParts(state, properties) {
  const first = value => Array.isArray(value) ? value[0] : value
  if (state?.multipart) {
    return state.multipart.filter(part => !part.when || matches(part.when, properties)).map(part => first(part.apply))
  }
  let best
  let bestScore = -Infinity
  for (const [key, variant] of Object.entries(state?.variants ?? {})) {
    let hits = 0
    let misses = 0
    let unknown = 0
    for (const pair of key ? key.split(',') : []) {
      const [name, value] = pair.split('=')
      if (!Object.hasOwn(properties, name)) unknown++
      else if (String(properties[name]) === value) hits++
      else misses++
    }
    // Prefer a complete match, then prioritize supplied matching properties.
    const score = (misses + unknown === 0 ? 10000 : 0) + hits * 100 - misses * 2 - unknown
    if (score > bestScore) {
      bestScore = score
      best = first(variant)
    }
  }
  return best ? [best] : []
}

function inheritedModel(archive, path) {
  const textures = Object.create(null)
  const seen = new Set()
  let elements
  let displayGui
  let generated = false
  while (path && !seen.has(path) && seen.size < 64) {
    seen.add(path)
    if (path === 'item/generated' || path === 'item/handheld' || path === 'builtin/generated') generated = true
    const model = readJson(archive, 'models/' + path)
    if (!model) break
    elements ??= model.elements
    displayGui ??= model.display?.gui
    for (const [key, value] of Object.entries(model.textures ?? {})) textures[key] ??= value
    path = cleanPath(model.parent)
  }
  return { textures, elements: elements ?? [], displayGui, generated }
}

function texturePath(texture, textures) {
  if (typeof texture === 'string' && Object.hasOwn(textures, texture)) texture = textures[texture]
  for (let i = 0; i < 16; i++) {
    const path = texture?.sprite ?? texture
    if (typeof path !== 'string' || !path.startsWith('#')) return cleanPath(path)
    texture = textures[path.slice(1)]
  }
  // Newer clients use sprite descriptors for translucent layers such as redstone dust.
  return cleanPath(texture?.sprite ?? texture)
}

function tintFor(block, properties) {
  if (block === 'water') return [0.24, 0.46, 0.90]
  if (block === 'redstone_wire') return String(properties.power) === '0' ? [0.38, 0.02, 0.02] : [0.95, 0.12, 0.08]
  if (block === 'birch_leaves') return [0.50, 0.65, 0.33]
  if (block === 'spruce_leaves') return [0.38, 0.60, 0.38]
  if (/grass|fern|vine|_leaves$/.test(block)) return [0.48, 0.74, 0.30]
  return null
}

const directions = ['north', 'south', 'east', 'west', 'up', 'down']

function defaultUV(direction, [x, y, z], [u, v, w]) {
  switch (direction) {
    case 'down': return [x, 16 - w, u, 16 - z]
    case 'up': return [x, z, u, w]
    case 'north': return [16 - u, 16 - v, 16 - x, 16 - y]
    case 'south': return [x, 16 - v, u, 16 - y]
    case 'west': return [z, 16 - v, w, 16 - y]
    case 'east': return [16 - w, 16 - v, 16 - z, 16 - y]
  }
}

function resolveElement(element, textures, tint, inventory = false) {
  const { from, to, rotation = null } = element
  const faces = {}
  for (const direction of directions) {
    const face = element.faces?.[direction]
    if (!face) continue
    const texture = texturePath(face.texture, textures)
    if (!texture) continue
    faces[direction] = {
      texture, uv: face.uv ?? defaultUV(direction, from, to),
      rotation: face.rotation ?? 0, tint: face.tintindex >= 0 ? tint : null
    }
    if (inventory && face.tintindex >= 0) faces[direction].tintindex = face.tintindex
  }
  return { from, to, rotation, faces }
}

function box(texture, from, to, tint = null) {
  const faces = {}
  for (const direction of directions) {
    faces[direction] = { texture, uv: defaultUV(direction, from, to), rotation: 0, tint }
  }
  return { from, to, rotation: null, faces }
}

function fallback(archive, block, properties, fluidLevel) {
  const elements = []
  let rotX = 0
  let rotY = 0
  const hasTex = path => !archive || archive.entries.has(texturesRoot + path + '.png')
  const special = buildSpecialEntityModel(block, hasTex, properties)
  if (fluidLevel !== undefined) {
    const height = fluidLevel >= 8 ? 16 : Math.max(2, Math.round(14 - fluidLevel * 1.75))
    const flow = 'block/' + block + '_flow'
    const texture = fluidLevel && archive?.entries.has(texturesRoot + flow + '.png') ? flow : 'block/' + block + '_still'
    elements.push(box(texture, [0, 0, 0], [16, height, 16], tintFor(block, properties)))
  } else if (special) {
    elements.push(...special.elements)
    rotY = { north: 0, east: 90, south: 180, west: 270 }[properties.facing] ?? 0
    if (/_(banner|head|skull)$/.test(block) && !block.includes('_wall_')) {
      rotY = (180 + 22.5 * (Number(properties.rotation) & 15)) % 360
    }
    if (block.endsWith('shulker_box')) {
      const facing = properties.facing ?? 'up'
      rotX = facing === 'up' ? 0 : facing === 'down' ? 180 : 90
    }
  } else if (block.endsWith('_sign')) {
    const wood = block.replace(/(_wall)?(_hanging)?_sign$/, '')
    const texture = 'block/' + wood + '_planks'
    if (block.includes('_wall_')) {
      rotY = { north: 0, east: 90, south: 180, west: 270 }[properties.facing] ?? 0
      elements.push(box(texture, [0, 4, 14], [16, 12, 16]))
    } else {
      const angle = (Number(properties.rotation) || 0) * 22.5
      rotY = Math.floor(angle / 90) * 90
      const hanging = block.endsWith('_hanging_sign')
      const board = box(texture, [0, hanging ? 4 : 8, 7], [16, hanging ? 12 : 16, 9])
      if (angle % 90) board.rotation = { origin: [8, 8, 8], axis: 'y', angle: angle % 90 }
      elements.push(board)
      if (hanging) {
        for (const x of [2, 13]) elements.push(box(texture, [x, 12, 7], [x + 1, 16, 9]))
      } else elements.push(box(texture, [7, 0, 7], [9, 8, 9]))
    }
  } else if (archive?.entries.has(texturesRoot + 'block/' + block + '.png')) {
    elements.push(box('block/' + block, [0, 0, 0], [16, 16, 16]))
    return [{ rotX, rotY, uvlock: false, elements, textureOnly: true }]
  }
  return elements.length ? [{ rotX, rotY, uvlock: false, elements }] : []
}

// Only vanilla resources can be looked up in the Minecraft archive.
export function vanillaAssetId(value) {
  const match = typeof value === 'string' && /^(?:([a-z0-9_][a-z0-9_.-]{0,63}):)?([a-z0-9_][a-z0-9_-]{0,127})$/.exec(value)
  validate(match && !match.slice(1).some(key => ['__proto__', 'constructor', 'prototype'].includes(key)) &&
    !value.includes('..'), '无效的资源 ID')
  return !match[1] || match[1] === 'minecraft' ? match[2] : null
}

export function resolveBlockStateModel(archive, blockId, properties = {}, budget) {
  validate(typeof blockId === 'string' && blockId && properties && typeof properties === 'object' &&
    !Array.isArray(properties), '无效的方块状态')
  const block = vanillaAssetId(blockId)
  if (!block) return null
  validate(Object.keys(properties).length <= 64, '无效的方块 ID 或属性')
  for (const [name, value] of Object.entries(properties)) {
    validate(/^[a-z0-9_]{1,64}$/.test(name) && (typeof value === 'boolean' || Number.isFinite(value) ||
      (typeof value === 'string' && value.length <= 128)), '无效的方块属性')
  }
  if (block === 'bubble_column') {
    const water = resolveBlockStateModel(archive, 'water', { level: '0' }, budget)
    return { ...water, key: blockId, block }
  }
  const fluid = block === 'water' || block === 'lava'
  const level = Number(properties.level)
  const fluidLevel = fluid ? (Number.isInteger(level) && level >= 0 && level <= 15 ? level : 0) : undefined
  const state = !fluid && cleanPath(block) ? readJson(archive, 'blockstates/' + block) : null
  const tint = tintFor(block, properties)
  let defaults = properties
  if (block === 'redstone_wire') defaults = { north: 'none', south: 'none', west: 'none', east: 'none', ...properties }
  if (block.endsWith('_wall')) defaults = { up: 'true', ...properties }
  if (block === 'fire') defaults = { north: false, south: false, east: false, west: false, up: false, ...properties }
  if (block === 'bamboo') defaults = { age: '0', leaves: 'none', ...properties }
  if (block === 'chiseled_bookshelf') {
    defaults = { facing: 'north', ...properties }
    for (let slot = 0; slot < 6; slot++) defaults['slot_' + slot + '_occupied'] ??= false
  }
  let parts = []
  for (const variant of selectParts(state, defaults)) {
    const model = inheritedModel(archive, cleanPath(variant?.model))
    if (budget) {
      budget.remaining -= model.elements.length
      validate(budget.remaining >= 0, '累计模型元素不能超过 40000')
    }
    const elements = model.elements.map(element => resolveElement(element, model.textures, tint))
      .filter(element => Object.keys(element.faces).length)
    if (elements.length) {
      parts.push({ rotX: variant.x ?? 0, rotY: variant.y ?? 0, uvlock: variant.uvlock ?? false, elements })
    }
  }
  if (!parts.length) {
    parts = fallback(archive, block, properties, fluidLevel)
    if (budget) {
      budget.remaining -= parts[0]?.elements.length ?? 0
      validate(budget.remaining >= 0, '累计模型元素不能超过 40000')
    }
  }
  const bell = 'entity/bell/bell_body'
  if (block === 'bell' && archive?.entries.has(texturesRoot + bell + '.png') &&
      parts.every(part => part.elements.every(el => el.to[1] <= 4 || el.from[1] >= 13 || el.to[0] <= 4 || el.from[0] >= 12))) {
    parts.push({ rotX: 0, rotY: 0, uvlock: false, elements: [
      entityBox(bell, [5, 6, 5], [11, 13, 11], [32, 32], 0, 0),
      entityBox(bell, [4, 4, 4], [12, 6, 12], [32, 32], 0, 13)
    ] })
    if (budget) {
      budget.remaining -= 2
      validate(budget.remaining >= 0, '累计模型元素不能超过 40000')
    }
  }
  if (block === 'water_cauldron') {
    for (const part of parts) for (const element of part.elements) {
      for (const face of Object.values(element.faces)) {
        if (face.texture === 'block/water_still') face.tint = tintFor('water', properties)
      }
    }
  }
  const transparent = /^(water|nether_portal|ice|frosted_ice|slime_block|honey_block|tinted_glass|.*stained_glass(_pane)?)$/.test(block)
  const cutout = !transparent && block !== 'sea_lantern' && !block.endsWith('_coral_block') &&
    /glow_lichen|tripwire|amethyst_cluster|amethyst_bud|brewing_stand|turtle_egg|sea_pickle|banner$|player_head|player_wall_head|shulker_box$|leaves|glass|rail|torch|redstone_wire|trapdoor|iron_bars|flower|coral|fire|sapling|vine|fern|grass$|ladder|cobweb|door$|chain$|lantern$|scaffolding|roots|azalea|grate|spawner|cactus|bush|lily_pad|mushroom$/.test(block)
  const emissive = /nether_portal|glow_lichen|amethyst_cluster|amethyst_bud|brewing_stand|glowstone|sea_lantern|lantern$|torch$|(^|_)fire$|lava$|shroomlight|froglight|end_rod|magma_block|light_block/.test(block) ||
    (block === 'sea_pickle' && String(properties.waterlogged) !== 'false') ||
    (block.endsWith('campfire') && properties.lit === undefined) ||
    String(properties.lit) === 'true'
  const part = parts[0]
  const element = part?.elements[0]
  const fullCubeOpaque = !transparent && !cutout && parts.length === 1 && !part.rotX && !part.rotY &&
    part.elements.length === 1 && !element.rotation && element.from.join() === '0,0,0' &&
    element.to.join() === '16,16,16' && directions.every(direction => element.faces[direction])
  return { key: blockId, block, fullCubeOpaque, transparent, cutout, emissive, parts,
    ...(fluid && { fluid: block, fluidLevel }),
    ...(properties.waterlogged === 'true' && { waterlogged: true }) }
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

function paeth(left, up, diagonal) {
  const predicted = left + up - diagonal
  const a = Math.abs(predicted - left)
  const b = Math.abs(predicted - up)
  const c = Math.abs(predicted - diagonal)
  if (a <= b && a <= c) return left
  return b <= c ? up : diagonal
}

function unfilterRows(data, stride, bytesPerPixel) {
  const lineSize = stride + 1
  for (let row = 0; row < data.length; row += lineSize) {
    const filter = data[row]
    validate(filter <= 4, 'PNG 扫描线滤波器无效')
    if (!filter) continue
    for (let i = row + 1; i < row + lineSize; i++) {
      const hasLeft = i > row + bytesPerPixel
      const left = hasLeft ? data[i - bytesPerPixel] : 0
      const up = row ? data[i - lineSize] : 0
      const diagonal = row && hasLeft ? data[i - lineSize - bytesPerPixel] : 0
      switch (filter) {
        case 1: data[i] += left; break
        case 2: data[i] += up; break
        case 3: data[i] += (left + up) >> 1; break
        case 4: data[i] += paeth(left, up, diagonal); break
      }
    }
  }
}

export function decodePngRgba(buffer) {
  validate(buffer instanceof Uint8Array, '需要 PNG 二进制数据')
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  validate(bytes.subarray(0, 8).equals(pngSignature), 'PNG 文件头无效')
  let header, palette, transparency
  const compressed = []
  let ended = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const end = offset + 8 + length
    validate(end + 4 <= bytes.length, 'PNG 数据块截断')
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const chunk = bytes.subarray(offset + 8, end)
    validate(crc32(bytes.subarray(offset + 4, end)) === bytes.readUInt32BE(end), 'PNG 数据块校验失败')
    if (offset === 8) validate(type === 'IHDR' && length === 13, 'PNG 缺少 IHDR')
    if (type === 'IHDR') {
      validate(!header, '重复 PNG 文件头')
      header = chunk
    } else if (type === 'PLTE') palette = chunk
    else if (type === 'tRNS') transparency = chunk
    else if (type === 'IDAT') compressed.push(chunk)
    else if (type === 'IEND') {
      ended = length === 0
      break
    }
    offset = end + 4
  }
  validate(header && ended && compressed.length, 'PNG 数据不完整')
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  const depth = header[8]
  const type = header[9]
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  validate(width && height && width * height <= 16 * 1024 * 1024, 'PNG 尺寸无效或过大')
  validate(channels && (depth === 8 || (channels === 1 && [1, 2, 4].includes(depth))), 'PNG 颜色类型或位深不支持')
  validate(!header[10] && !header[11] && !header[12], 'PNG 压缩方式、滤波方式或隔行扫描不支持')
  if (type === 3) {
    validate(palette?.length && palette.length % 3 === 0 && palette.length <= 3 * (1 << depth), 'PNG 调色板无效')
    validate(!transparency || transparency.length <= palette.length / 3, 'PNG 透明度表无效')
  } else if (transparency) {
    validate((type === 0 && transparency.length === 2) || (type === 2 && transparency.length === 6), 'PNG 透明色无效')
  }
  const stride = Math.ceil(width * channels * depth / 8)
  const size = (stride + 1) * height
  let data
  try {
    data = inflateSync(Buffer.concat(compressed), { maxOutputLength: size })
  } catch {
    validate(false, 'PNG 像素数据解压失败')
  }
  validate(data.length === size, 'PNG 扫描线长度无效')
  unfilterRows(data, stride, channels)

  const rgba = new Uint8Array(width * height * 4)
  const mask = (1 << depth) - 1
  let out = 0
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1
    for (let x = 0; x < width; x++) {
      const bit = x * channels * depth
      const index = row + Math.floor(bit / 8)
      // Sub-byte grayscale and palette samples are packed most significant bit first.
      const sample = (data[index] >> (8 - depth - bit % 8)) & mask
      let alpha = 255
      if (type === 3) {
        validate(sample * 3 < palette.length, 'PNG 调色板索引越界')
        rgba[out++] = palette[sample * 3]
        rgba[out++] = palette[sample * 3 + 1]
        rgba[out++] = palette[sample * 3 + 2]
        alpha = transparency?.[sample] ?? 255
      } else if (type === 0 || type === 4) {
        const gray = sample * 255 / mask
        rgba[out++] = gray
        rgba[out++] = gray
        rgba[out++] = gray
        if (type === 4) alpha = data[index + 1]
        else if (transparency && sample === transparency.readUInt16BE(0)) alpha = 0
      } else {
        rgba[out++] = sample
        rgba[out++] = data[index + 1]
        rgba[out++] = data[index + 2]
        if (type === 6) alpha = data[index + 3]
        else if (transparency && sample === transparency.readUInt16BE(0) &&
          data[index + 1] === transparency.readUInt16BE(2) && data[index + 2] === transparency.readUInt16BE(4)) alpha = 0
      }
      rgba[out++] = alpha
    }
  }
  return { width, height, rgba }
}

const paletteCache = new WeakMap()
const solidStone = new Set([
  'stone', 'smooth_stone', 'cobblestone', 'mossy_cobblestone', 'andesite', 'polished_andesite',
  'diorite', 'polished_diorite', 'granite', 'polished_granite', 'calcite', 'dripstone_block',
  'tuff', 'polished_tuff', 'chiseled_tuff', 'end_stone', 'netherrack', 'nether_wart_block',
  'warped_wart_block', 'netherite_block', 'soul_soil', 'obsidian', 'crying_obsidian',
  'prismarine', 'dark_prismarine', 'purpur_block', 'purpur_pillar', 'quartz_block',
  'smooth_quartz', 'chiseled_quartz_block', 'quartz_pillar', 'basalt', 'polished_basalt',
  'smooth_basalt', 'blackstone', 'polished_blackstone', 'chiseled_polished_blackstone',
  'deepslate', 'cobbled_deepslate', 'polished_deepslate', 'chiseled_deepslate',
  'reinforced_deepslate', 'deepslate_tiles', 'cracked_deepslate_tiles', 'chiseled_stone_bricks',
  'iron_block', 'gold_block', 'diamond_block', 'emerald_block', 'lapis_block', 'coal_block',
  'redstone_block', 'amethyst_block', 'raw_iron_block', 'raw_gold_block', 'raw_copper_block',
  'cinnabar', 'polished_cinnabar', 'sulfur', 'polished_sulfur'
])
const solidOther = new Set([
  'moss_block', 'pale_moss_block', 'packed_mud', 'mud', 'dirt', 'coarse_dirt', 'rooted_dirt',
  'bone_block', 'hay_block', 'honeycomb_block', 'shroomlight', 'ochre_froglight', 'verdant_froglight',
  'pearlescent_froglight', 'glowstone', 'sea_lantern', 'sponge', 'wet_sponge', 'melon', 'pumpkin',
  'dried_kelp_block', 'resin_block'
])

function pixelGroup(id) {
  if (id === 'clay' || id === 'snow_block' || id === 'terracotta') return 'clean'
  if (/_glazed_terracotta$/.test(id) || id.startsWith('infested_')) return null
  if (/_(wool|concrete|concrete_powder|terracotta)$/.test(id)) return 'clean'
  if (/_planks$|^stripped_.*_(wood|log|stem|hyphae)$|^stripped_bamboo_block$|^bamboo_mosaic$/.test(id)) return 'wood'
  if (solidStone.has(id) || /(^|_)bricks$/.test(id)) return 'stone'
  if (/^(cut_|smooth_|chiseled_)?(red_)?sandstone$/.test(id)) return 'stone'
  if (/^(waxed_)?(exposed_|weathered_|oxidized_)?(chiseled_|cut_)?copper(_block)?$/.test(id)) return 'stone'
  return solidOther.has(id) ? 'other' : null
}

function textureStats(png) {
  const { width, height, rgba } = decodePngRgba(png)
  const count = width * Math.min(width, height)
  const sum = [0, 0, 0]
  let squares = 0
  for (let i = 0; i < count * 4; i += 4) {
    if (rgba[i + 3] < 250) return null
    for (let channel = 0; channel < 3; channel++) {
      const value = rgba[i + channel]
      sum[channel] += value
      squares += value * value
    }
  }
  const mean = sum.map(value => value / count)
  const meanSquared = mean.reduce((total, value) => total + value * value, 0)
  const variance = Math.sqrt(Math.max(0, squares / count - meanSquared))
  return { rgb: mean.map(Math.round), variance }
}

export function buildPixelArtPalette(archive) {
  if (!archive) return []
  if (paletteCache.has(archive)) return paletteCache.get(archive)
  const ids = new Set()
  for (const name of archive.entries.keys()) {
    const match = name.match(/^assets\/minecraft\/(?:blockstates\/([a-z0-9_]+)\.json|textures\/block\/([a-z0-9_]+)\.png)$/)
    if (match) ids.add(match[1] ?? match[2])
  }
  const stats = new Map()
  function sample(texture) {
    if (!stats.has(texture)) {
      const png = archive.readEntry(texturesRoot + texture + '.png')
      stats.set(texture, png ? textureStats(png) : null)
    }
    return stats.get(texture)
  }
  const blocks = []
  for (const id of [...ids].sort()) {
    const group = pixelGroup(id)
    if (!group) continue
    try {
      const model = resolveBlockStateModel(archive, id, { axis: 'y' })
      if (!model.fullCubeOpaque) continue
      const faces = model.parts[0].elements[0].faces
      if (!directions.every(direction => sample(faces[direction].texture))) continue
      const sideTex = faces.north.texture
      const topTex = faces.up.texture
      const side = sample(sideTex)
      const top = sample(topTex)
      blocks.push({
        id, mcId: 'minecraft:' + id, group, sideTex, topTex,
        sideRgb: side.rgb, topRgb: top.rgb, sideVariance: side.variance, topVariance: top.variance,
        variance: (side.variance + top.variance) / 2, gravity: id.endsWith('_concrete_powder')
      })
    } catch (error) {
      // A malformed model or PNG should not discard the rest of the resource pack.
      if (error.status !== 400 && !(error instanceof TypeError)) throw error
    }
  }
  paletteCache.set(archive, blocks)
  return blocks
}

const iconPathCache = new WeakMap()
const ICON_ALIASES = {
  redstone_wire: ['item/redstone', 'block/redstone_dust_dot'],
  sticky_piston: ['block/piston_top_sticky'],
  piston: ['block/piston_side', 'block/piston_top'],
  piston_head: ['block/piston_top'],
  grass_block: ['block/grass_block_side'],
  furnace: ['block/furnace_front'],
  blast_furnace: ['block/blast_furnace_front'],
  smoker: ['block/smoker_front'],
  observer: ['block/observer_front'],
  dropper: ['block/dropper_front'],
  dispenser: ['block/dispenser_front'],
  crafting_table: ['block/crafting_table_front'],
  lectern: ['block/lectern_front', 'block/lectern_top'],
  composter: ['block/composter_side', 'block/composter_top'],
  barrel: ['block/barrel_side', 'block/barrel_top'],
  bee_nest: ['block/bee_nest_front', 'block/bee_nest_side'],
  beehive: ['block/beehive_front', 'block/beehive_side'],
  stonecutter: ['block/stonecutter_side', 'block/stonecutter_top'],
  loom: ['block/loom_front', 'block/loom_side'],
  smithing_table: ['block/smithing_table_front', 'block/smithing_table_top'],
  cartography_table: ['block/cartography_table_side1', 'block/cartography_table_top'],
  fletching_table: ['block/fletching_table_front', 'block/fletching_table_top'],
  chiseled_bookshelf: ['block/chiseled_bookshelf_occupied', 'block/chiseled_bookshelf_empty'],
  crafter: ['block/crafter_north', 'block/crafter_top'],
  jukebox: ['block/jukebox_top', 'block/jukebox_side'],
  enchanting_table: ['block/enchanting_table_top', 'block/enchanting_table_side'],
  anvil: ['block/anvil_top', 'block/anvil'],
  chipped_anvil: ['block/chipped_anvil_top', 'block/anvil'],
  damaged_anvil: ['block/damaged_anvil_top', 'block/anvil'],
  grindstone: ['block/grindstone_side', 'block/grindstone_round'],
  shulker_box: ['block/shulker_box'],
  decorated_pot: ['entity/decorated_pot/decorated_pot_side', 'block/terracotta'],
  soul_lantern: ['item/soul_lantern', 'block/soul_lantern'],
  campfire: ['item/campfire', 'block/campfire_log_lit'],
  soul_campfire: ['item/soul_campfire', 'block/soul_campfire_log_lit'],
  tnt: ['block/tnt_side'],
  water: ['block/water_still'],
  lava: ['block/lava_still'],
  fire: ['block/fire_0'],
  soul_fire: ['block/soul_fire_0'],
  oak_log: ['block/oak_log'],
  bookshelf: ['block/bookshelf'],
  target: ['block/target_side'],
  chest: ['entity/chest/normal'],
  trapped_chest: ['entity/chest/trapped'],
  ender_chest: ['entity/chest/ender'],
  smooth_stone_slab: ['block/smooth_stone_slab_side', 'block/smooth_stone']
}

export function resolveBlockIconPath(archive, blockId) {
  if (!archive || typeof blockId !== 'string') return null
  const short = blockId.trim().replace(/^minecraft:/, '').replace(/\.png$/i, '')
  if (!short || !/^[a-z0-9_.-]+$/.test(short)) return null
  let cache = iconPathCache.get(archive)
  if (!cache) {
    cache = new Map()
    iconPathCache.set(archive, cache)
  }
  if (cache.has(short)) return cache.get(short)

  const hasTex = rel => archive.entries.has(texturesRoot + rel + '.png')
  function directIcon(id) {
    const aliases = Object.hasOwn(ICON_ALIASES, id) ? ICON_ALIASES[id] : []
    return [...aliases, 'item/' + id, 'block/' + id].find(hasTex)
  }

  // Pane models expose a narrow edge texture. Use the matching full glass face.
  let found
  if (short === 'glass_pane' || short.endsWith('_stained_glass_pane')) {
    const glass = 'block/' + short.slice(0, -'_pane'.length)
    if (hasTex(glass)) found = glass
  }
  if (short.startsWith('waxed_')) found = directIcon(short.slice('waxed_'.length))
  const standing = short.replace(/(^|_)wall_/, '$1')
  if (standing !== short) found ??= directIcon(standing)
  found ??= directIcon(short)

  // Resolve remaining slabs, stairs, walls, fences and carpets from their models.
  if (!found) {
    try {
      const model = resolveBlockStateModel(archive, short, {})
      const allTex = []
      for (const part of model.parts ?? []) {
        for (const el of part.elements ?? []) {
          const f = el.faces ?? {}
          for (const dir of ['north', 'south', 'east', 'west', 'up', 'down']) {
            if (f[dir]?.texture && hasTex(f[dir].texture)) allTex.push(f[dir].texture)
          }
        }
      }
      // Prefer a texture whose name references the block itself rather than a generic base like cobblestone
      found = allTex.find(t => t.includes(short)) ?? allTex[0] ?? null
    } catch {
      found = null
    }
  }

  // Copper chests and statues use entity atlases. Preserve their oxidation color in the thumbnail.
  if (!found) {
    const copper = short.match(/^(?:waxed_)?((?:exposed_|weathered_|oxidized_)?copper)_(?:chest|golem_statue)$/)
    if (copper) found = directIcon(copper[1] === 'copper' ? 'copper_block' : copper[1]) ?? null
  }
  cache.set(short, found)
  return found
}

const zhNameCache = new Map()

function readZhIndex(assets) {
  const folder = join(assets, 'indexes')
  const indexes = children(folder).filter(file => file.isFile() && file.name.endsWith('.json'))
    .map(file => {
      const path = join(folder, file.name)
      return { path, version: Number(basename(file.name, '.json')) || 0, time: statSync(path).mtimeMs }
    })
  indexes.sort((a, b) => b.version - a.version || b.time - a.time)
  for (const index of indexes) {
    try {
      const { objects } = JSON.parse(readFileSync(index.path, 'utf8'))
      const hash = objects?.['minecraft/lang/zh_cn.json']?.hash
      if (typeof hash !== 'string' || !/^[0-9a-f]{40}$/i.test(hash)) continue
      const source = join(assets, 'objects', hash.slice(0, 2), hash)
      const translations = JSON.parse(readFileSync(source, 'utf8'))
      const names = new Map()
      for (const [key, value] of Object.entries(translations)) {
        const match = key.match(/^(block|item)\.minecraft\.([a-z0-9_-]+)$/)
        if (!match || typeof value !== 'string' || !value) continue
        const [, category, id] = match
        if (category === 'block' || !names.has(id)) names.set(id, value)
      }
      if (names.size) return { source, count: names.size, names: Object.fromEntries(names) }
    } catch {
      // An incomplete launcher download can leave the newest index without its language object.
    }
  }
}

export function loadOfficialZhNames(jarPath) {
  const empty = { source: null, count: 0, names: {} }
  if (!jarPath || typeof jarPath !== 'string') return empty
  if (zhNameCache.has(jarPath)) return zhNameCache.get(jarPath)
  try {
    let dir = dirname(resolve(jarPath))
    while (dirname(dir) !== dir) {
      if (basename(dir).toLowerCase() === '.minecraft') {
        const result = readZhIndex(join(dir, 'assets')) ?? empty
        zhNameCache.set(jarPath, result)
        return result
      }
      dir = dirname(dir)
    }
  } catch {
    // Language data is optional for standalone JARs and resource packs.
  }
  return empty
}

const itemAliases = new Map([
  ['redstone_wire', 'redstone'], ['water_cauldron', 'cauldron'], ['lava_cauldron', 'cauldron'],
  ['powder_snow_cauldron', 'cauldron'], ['piston_head', 'piston'], ['moving_piston', 'piston'],
  ['tripwire', 'string']
])

function inventoryItem(block) {
  return itemAliases.get(block) ?? block.replace(/(^|_)wall_(?=(?:hanging_sign|sign|torch|fan)$)/, '$1')
    .replace(/^attached_(.+)_stem$/, '$1_seeds')
}

function iconId(blockId) {
  if (typeof blockId !== 'string') return null
  const id = blockId.trim().replace(/^minecraft:/, '').replace(/\.png$/i, '')
  return /^[a-z0-9_-]+$/.test(id) ? id : null
}

export function resolveBlockItemModel(archive, blockId) {
  const block = iconId(blockId)
  if (!archive || !block) return null
  const item = inventoryItem(block)
  const tint = resolveBlockTint(block)
  const hasTex = path => archive.entries.has(texturesRoot + path + '.png')
  function special() {
    const model = buildSpecialEntityModel(block, hasTex)
    return model ? { ...model, tint } : null
  }
  function fromPath(path) {
    const { generated, textures, elements, displayGui } = inheritedModel(archive, cleanPath(path))
    if (generated && !elements.length) {
      const texture = texturePath('#layer0', textures)
      return texture ? { kind: 'sprite', texture, tint } : null
    }
    const geometry = elements.map(element => resolveElement(element, textures, null, true))
      .filter(element => Object.keys(element.faces).length)
    return geometry.length ? { kind: '3d', elements: geometry, displayGui, tint } : null
  }
  function fromDefinition(node, depth = 0) {
    if (!node || depth > 32) return null
    switch (cleanPath(node.type)) {
      case 'model': return fromPath(node.model)
      case 'special': return special()
      case 'condition': return fromDefinition(node.on_false, depth + 1)
      case 'select': {
        const fallback = fromDefinition(node.fallback, depth + 1)
        if (fallback) return fallback
        for (const option of node.cases ?? []) {
          if (typeof option.when === 'string' && /christmas|12-2[456]/i.test(option.when)) continue
          const model = fromDefinition(option.model, depth + 1)
          if (model) return model
        }
        return null
      }
      case 'composite': {
        const elements = []
        let displayGui
        let sprite
        for (const child of node.models ?? []) {
          const model = fromDefinition(child, depth + 1)
          if (!model) continue
          if (model.kind === 'sprite') {
            sprite ??= model
            continue
          }
          displayGui ??= model.displayGui
          const compositeTransform = child.transformation
          for (const element of model.elements) {
            elements.push(compositeTransform ? { ...element, compositeTransform } : element)
          }
        }
        return elements.length ? { kind: '3d', elements, displayGui, tint } : sprite ?? null
      }
      default: return null
    }
  }

  const definition = readJson(archive, 'items/' + item)
  const model = fromDefinition(definition?.model) ?? fromPath('item/' + item) ??
    fromPath('block/' + block + '_inventory') ?? fromPath('block/' + block) ?? special()
  if (model) return model
  if (!archive.entries.has(root + 'blockstates/' + block + '.json')) return null
  const state = resolveBlockStateModel(archive, block)
  const elements = state.parts.flatMap(part => part.elements)
  return elements.length ? { kind: '3d', elements, tint } : null
}

const iconPngCache = new WeakMap()
const decodedTextureCache = new WeakMap()

// Before individual spawn egg sprites, the client tinted two shared layers.
const eggColors = {
  zombie: [0x00afaf, 0x799c65], skeleton: [0xc1c1c1, 0x494949], creeper: [0x0da70b, 0x000000],
  pig: [0xf0a5a2, 0xdb635f], cow: [0x443626, 0xa1a1a1], sheep: [0xe7e7e7, 0xffb5b5],
  chicken: [0xa1a1a1, 0xff0000], villager: [0x563c33, 0xbd8b72], piglin: [0x995f40, 0xf9f3a4],
  zombie_villager: [0x563c33, 0x799c65], iron_golem: [0xdbcdc2, 0x74a332],
  enderman: [0x161616, 0x000000], spider: [0x342d27, 0xa80e0e], slime: [0x51a03e, 0x7ebf6e]
}

function legacyEggIcon(archive, block) {
  const colors = eggColors[block.slice(0, -'_spawn_egg'.length)]
  if (!Array.isArray(colors)) return null
  const base = archive.readEntry(texturesRoot + 'item/spawn_egg.png')
  const overlay = archive.readEntry(texturesRoot + 'item/spawn_egg_overlay.png')
  if (!base || !overlay) return null
  const image = decodePngRgba(base)
  const spots = decodePngRgba(overlay)
  if (image.width !== spots.width || image.height !== spots.height) return null
  for (let i = 0; i < image.rgba.length; i += 4) {
    const alpha = spots.rgba[i + 3] / 255
    for (let channel = 0; channel < 3; channel++) {
      const shift = 16 - channel * 8
      const background = image.rgba[i + channel] * ((colors[0] >> shift) & 255)
      const foreground = spots.rgba[i + channel] * ((colors[1] >> shift) & 255)
      image.rgba[i + channel] = Math.round(((1 - alpha) * background + alpha * foreground) / 255)
    }
    image.rgba[i + 3] = Math.round(image.rgba[i + 3] * (1 - alpha) + spots.rgba[i + 3])
  }
  return renderSpriteIconPng(image)
}

function renderInventoryIcon(archive, block) {
  const model = resolveBlockItemModel(archive, block)
  if (!model) return null
  if (!decodedTextureCache.has(archive)) decodedTextureCache.set(archive, new Map())
  const cache = decodedTextureCache.get(archive)
  function getDecodedTex(path) {
    if (cache.has(path)) return cache.get(path)
    const bytes = archive.readEntry(texturesRoot + path + '.png')
    if (!bytes) return null
    const texture = decodePngRgba(bytes)
    if (texture.rgba.byteLength <= 256 * 1024) cache.set(path, texture)
    return texture
  }
  if (model.kind === 'sprite') {
    const texture = getDecodedTex(model.texture)
    return texture && renderSpriteIconPng(texture, { size: 48, tint: model.tint })
  }
  return render3DModelIconPng(model, getDecodedTex, { size: 48 })
}

const catalogCache = new WeakMap()

const CATALOG_EXCLUDED = new Set([
  'air', 'cave_air', 'void_air', 'barrier', 'light', 'structure_void', 'structure_block', 'jigsaw',
  'command_block', 'chain_command_block', 'repeating_command_block', 'moving_piston', 'piston_head',
  'fire', 'soul_fire', 'bubble_column', 'frosted_ice', 'nether_portal', 'end_portal', 'end_gateway',
  'spawner', 'trial_spawner', 'vault', 'tripwire', 'kelp_plant', 'twisting_vines_plant',
  'weeping_vines_plant', 'cave_vines_plant', 'bamboo_sapling', 'powder_snow',
  'lava_cauldron', 'water_cauldron', 'powder_snow_cauldron', 'wall_torch', 'redstone_wall_torch',
  'soul_wall_torch', 'copper_wall_torch', 'test_block', 'test_instance_block', 'debug_stick',
  'end_portal_frame', 'reinforced_deepslate', 'budding_amethyst', 'petrified_oak_slab',
  'tall_seagrass', 'big_dripleaf_stem', 'pitcher_crop', 'torchflower_crop', 'melon_stem',
  'pumpkin_stem', 'wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'cocoa',
  'sweet_berry_bush', 'frosted_ice', 'infested_stone', 'infested_cobblestone', 'infested_stone_bricks',
  'infested_mossy_stone_bricks', 'infested_cracked_stone_bricks', 'infested_chiseled_stone_bricks',
  'infested_deepslate',
])

const CATALOG_EXCLUDED_RE = /^(potted_|attached_)|(_wall_torch|_wall_sign|_wall_hanging_sign|_wall_fan|_wall_banner|_wall_head|_wall_skull|_candle_cake)$/

function categorizeVanillaBlock(id) {
  // 1. Redstone & mechanical components
  if (/(redstone|piston|repeater|comparator|observer|hopper|dropper|dispenser|lever|_button$|_pressure_plate$|_rail$|^rail$|tripwire|note_block|target|crafter|sculk_sensor|copper_bulb|lightning_rod|daylight_detector|slime_block|honey_block|^tnt$|lectern|bell|calibrated_sculk)/.test(id)) {
    return 'redstone'
  }
  // 2. Dyed / colorful building blocks
  if (/(_wool$|_concrete$|_concrete_powder$|_terracotta$|^terracotta$|_carpet$|_stained_glass|_shulker_box$|^shulker_box$|_bed$|_candle$|^candle$|_banner$)/.test(id)) {
    return 'color'
  }
  // 3. Ores, metals, gems, copper & light sources
  if (/(_ore$|^raw_.*_block$|^(iron|gold|diamond|emerald|lapis|coal|netherite|amethyst|quartz|copper|exposed_copper|weathered_copper|oxidized_copper)|copper|amethyst|glowstone|sea_lantern|lantern|torch|froglight|shroomlight|end_rod|beacon|sea_pickle|jack_o_lantern|magma_block|campfire|respawn_anchor|conduit|ochre_froglight|verdant_froglight|pearlescent_froglight)/.test(id)) {
    return 'ore'
  }
  // 4. Wood, foliage & natural terrain/flora
  if (/(_log$|_wood$|_stem$|_hyphae$|_planks$|_leaves$|_sapling$|_roots$|^bamboo|grass|dirt|podzol|mycelium|mud$|packed_mud|sand$|red_sand|gravel|clay|snow|ice$|water|lava|moss|azalea|flower|tulip|orchid|allium|bluet|daisy|cornflower|lily|rose|poppy|dandelion|peony|lilac|sunflower|fern|vine|lichen|mushroom|fungus|coral|kelp|seagrass|cactus|sugar_cane|hay_block|melon|pumpkin|sponge|sculk|soul_sand|soul_soil|netherrack|crimson_nylium|warped_nylium|wart_block|honeycomb|bee_nest|beehive|dried_kelp|leaf_litter|wildflowers|cactus_flower|bush|eyeblossom|resin)/.test(id)) {
    return 'nature'
  }
  // 5. Doors, gates, fences, signs, glass, furniture & workstations
  if (/(_door$|_trapdoor$|_fence$|_fence_gate$|_sign$|_hanging_sign$|^glass$|^glass_pane$|tinted_glass|iron_bars|chest|barrel|furnace|smoker|crafting_table|bookshelf|anvil|enchanting_table|brewing_stand|stonecutter|loom|smithing_table|cartography_table|fletching_table|grindstone|composter|cauldron|jukebox|ladder|scaffolding|chain|flower_pot|decorated_pot|cake|dragon_egg|head$|skull$|shelf$|bars$)/.test(id)) {
    return 'decor'
  }
  // 6. Stone, bricks, deepslate, blackstone, sandstone, slabs, stairs, walls
  return 'basic'
}

export function buildFullBlockCatalog(archive, zhNames = {}) {
  if (!archive) return []
  const cached = catalogCache.get(archive)
  if (cached && cached.zhRef === zhNames) return cached.blocks

  const ids = new Set()
  for (const name of archive.entries.keys()) {
    const match = name.match(blockstateFile)
    if (!match) continue
    const id = match[1]
    if (CATALOG_EXCLUDED.has(id) || CATALOG_EXCLUDED_RE.test(id)) continue
    ids.add(id)
  }

  const blocks = [...ids].sort().map(id => ({
    id,
    mcId: 'minecraft:' + id,
    name: zhNames[id] || id,
    category: categorizeVanillaBlock(id),
  }))

  catalogCache.set(archive, { zhRef: zhNames, blocks })
  return blocks
}

export function createAssetManager({ extraPaths = [], dataDir = resolve(import.meta.dirname, '../data') } = {}) {
  const packsDir = join(dataDir, 'packs')
  let sources
  let baseSource
  let baseArchive
  let overlaySource
  let overlayArchive
  let layeredArchive
  let clientLanguage

  function initialize() {
    if (sources) return
    sources = discoverMinecraftJars([...extraPaths, packsDir])
    baseSource = sources.find(s => s.kind === 'client') ?? sources[0] ?? null
    overlaySource = null
  }

  function activeVersionId() {
    initialize()
    if (baseSource && overlaySource) return baseSource.id + '+' + overlaySource.id
    return overlaySource?.id ?? baseSource?.id ?? null
  }

  function activeSourceMeta() {
    initialize()
    const primary = overlaySource ?? baseSource ?? null
    if (!primary) return null
    return { ...primary, id: activeVersionId(), baseId: baseSource?.id ?? null, overlayId: overlaySource?.id ?? null }
  }

  function currentArchive() {
    initialize()
    if (baseSource && !baseArchive) baseArchive = openZipArchive(baseSource.path)
    if (overlaySource && !overlayArchive) overlayArchive = openZipArchive(overlaySource.path)
    if (overlayArchive && baseArchive) {
      if (!layeredArchive) layeredArchive = createLayeredArchive(overlayArchive, baseArchive)
      return layeredArchive
    }
    return overlayArchive ?? baseArchive ?? null
  }

  function inside(root, path) {
    const local = relative(root, path)
    return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local)
  }

  const importedRoots = [packsDir, ...extraPaths].map(path => resolve(path))
  function isImportedPath(path) {
    return importedRoots.some(root => inside(root, path))
  }

  function permittedPath(path) {
    if (/^[\\/]{2}/.test(path) || !isImportedPath(path)) return false
    return importedRoots.some(root => inside(root, path) &&
      inside(realpathSync.native(root), realpathSync.native(path)))
  }

  function refreshSources() {
    const next = discoverMinecraftJars([...extraPaths, packsDir])
    function restore(previous) {
      if (!previous) return null
      const candidates = next.filter(item => item.kind === previous.kind)
      return candidates.find(item => item.id === previous.id) ??
        candidates.find(item => item.version === previous.version) ??
        candidates.find(item => item.path === previous.path) ?? null
    }
    const overlay = restore(overlaySource)
    baseSource = restore(baseSource) ?? next.find(item => item.kind === 'client') ?? overlay ?? next[0] ?? null
    overlaySource = baseSource?.kind === 'client' ? overlay : null
    sources = next
    baseArchive = overlayArchive = layeredArchive = clientLanguage = null
    return listSources()
  }

  function deleteUploadedSource(id) {
    initialize()
    const source = sources.find(item => item.id === id)
    if (!source) throw Object.assign(new Error('资源不存在'), { status: 404 })
    const path = source.path
    if (!inside(packsDir, path) || lstatSync(packsDir).isSymbolicLink() ||
        !lstatSync(path).isFile() || !inside(realpathSync.native(packsDir), realpathSync.native(path))) {
      throw Object.assign(new Error('仅允许删除受管上传包'), { status: 403 })
    }
    validate(sourceInfo(path, openZipArchive(path)).source.id === id, '资源已更改，请刷新列表')
    rmSync(path)
    return refreshSources()
  }

  function withOrigin(source) {
    return { ...source, origin: isImportedPath(source.path) ? 'imported' : 'detected' }
  }

  function listSources() {
    initialize()
    return {
      activeId: activeVersionId(),
      baseId: baseSource?.id ?? null,
      overlayId: overlaySource?.id ?? null,
      sources: sources.map(withOrigin),
    }
  }

  function selectSource(idOrPath, { clearOverlay = false, allowExternalPath = false } = {}) {
    initialize()
    if (clearOverlay) {
      overlaySource = null
      overlayArchive = null
      layeredArchive = null
      return listSources()
    }
    validate(typeof idOrPath === 'string' && idOrPath, '请选择资源文件')
    const existing = sources.find(source => source.id === idOrPath)
    if (!existing && !allowExternalPath && (/^[\\/]{2}/.test(idOrPath) || idOrPath.includes('\0'))) {
      validate(false, '资源路径不在允许范围内')
    }
    const path = existing?.path ?? resolve(idOrPath)
    validate(archiveName.test(path), '请选择 JAR 或 ZIP 文件')
    try {
      validate(existing || allowExternalPath || permittedPath(path), '资源路径不在允许范围内')
      const next = openZipArchive(path)
      const { source } = sourceInfo(path, next)
      sources = [source, ...sources.filter(item => item.path !== source.path)]
      if (source.kind === 'pack' && baseSource && baseSource.kind === 'client') {
        // Layer world resource pack on top of the active vanilla client JAR!
        overlaySource = source
        overlayArchive = next
        layeredArchive = null
      } else {
        baseSource = source
        baseArchive = next
        overlaySource = null
        overlayArchive = null
        layeredArchive = null
      }
    } catch {
      validate(false, '无法读取 Minecraft 资源文件')
    }
    return listSources()
  }

  function loadUploadedPack(filename, buffer) {
    validate(typeof filename === 'string' && archiveName.test(filename), '上传文件必须是 JAR 或 ZIP')
    const safe = basename(filename.replaceAll('\\', '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_')
    validate(safe.length <= 180, '资源包文件名过长')
    const digest = createHash('sha256').update(buffer).digest('hex').slice(0, 16)
    const target = join(packsDir, digest + '-' + safe)
    mkdirSync(packsDir, { recursive: true })
    const temp = join(packsDir, randomUUID() + '.tmp')
    try {
      writeFileSync(temp, buffer, { flag: 'wx' })
      sourceInfo(temp, openZipArchive(temp))
      renameSync(temp, target)
    } finally {
      rmSync(temp, { force: true })
    }
    return selectSource(target, { allowExternalPath: true })
  }

  function resolveStates(states = [], entities = [], { isolateFailures = false } = {}) {
    validate(Array.isArray(states), 'states 必须为数组')
    validate(states.length <= 2500, '最多解析 2500 个方块状态')
    validate(Array.isArray(entities) && entities.length <= 4000, '最多解析 4000 个实体')
    const budget = { remaining: 40000 }
    const selected = currentArchive()
    const models = Object.create(null)
    const entityModels = Object.create(null)
    const textures = new Set()
    function checkKey(key) {
      validate(typeof key === 'string' && key.length <= 8192 && key.trim().length &&
        !/[\/\\\x00-\x1f]|\.\.|^(?:__proto__|constructor|prototype)$/.test(key), '无效的模型键')
    }
    let firstError
    function resolveOne(key, target, resolve) {
      try {
        checkKey(key)
        const model = resolve()
        if (model) {
          model.key = key
          target[key] = model
        }
      } catch (error) {
        // Keep aggregate limits binding even when a later entry fails.
        if (!isolateFailures || budget.remaining < 0 || budget.entities > 4000) throw error
        firstError ??= error
      }
    }
    for (const state of states) {
      const { key, block, properties } = state ?? {}
      resolveOne(key, models, () => resolveBlockStateModel(selected, block, properties, budget))
    }
    for (const entity of entities) {
      resolveOne(entity?.key ?? entity?.id, entityModels, () => {
        validate(typeof entity?.id === 'string', '无效的实体 ID')
        return resolveEntityModel(selected, entity, budget)
      })
    }
    if (firstError && !Object.keys(models).length && !Object.keys(entityModels).length) throw firstError
    for (const model of [...Object.values(models), ...Object.values(entityModels)]) {
      for (const part of model.parts) {
        for (const element of part.elements) {
          for (const face of Object.values(element.faces)) textures.add(face.texture)
        }
      }
    }
    return { source: activeSourceMeta(), models, entityModels, textures: [...textures] }
  }

  function getTexturePng(textureRelPath) {
    const path = cleanPath(textureRelPath)?.replace(/\.png$/, '')
    if (!path) return null
    return currentArchive()?.readEntry(texturesRoot + path + '.png') ?? null
  }

  function getBlockIconPng(blockId) {
    const selected = currentArchive()
    const block = iconId(blockId)
    if (!selected || !block) return null
    if (!iconPngCache.has(selected)) iconPngCache.set(selected, new Map())
    const cache = iconPngCache.get(selected)
    if (cache.has(block)) return cache.get(block)
    let png
    if (/^(?:.*_spawn_egg|.*_boat|bamboo_(?:chest_)?raft|lead|painting|minecart|.*_minecart|armor_stand|coal|iron_ingot|redstone|glow_item_frame|item_frame)$/.test(block)) {
      png = selected.readEntry(texturesRoot + 'item/' + block + '.png')
    }
    try {
      if (!png && block.endsWith('_spawn_egg')) png = legacyEggIcon(selected, block)
      png ??= renderInventoryIcon(selected, block)
    } catch (error) {
      if (error.status !== 400 && !(error instanceof TypeError)) throw error
    }
    if (!png) {
      const path = resolveBlockIconPath(selected, block)
      if (!path) return null
      png = selected.readEntry(texturesRoot + path + '.png')
    }
    if (png) cache.set(block, png)
    return png
  }

  function getOfficialZhNames() {
    initialize()
    const selected = loadOfficialZhNames(baseSource?.path)
    if (selected.count) {
      clientLanguage = selected
      return selected
    }
    if (!clientLanguage) {
      for (const source of sources) {
        if (!/\.jar$/i.test(source.path)) continue
        const language = loadOfficialZhNames(source.path)
        if (language.count) {
          clientLanguage = language
          break
        }
      }
    }
    return clientLanguage ?? selected
  }

  function getBlockCatalog() {
    const selected = currentArchive()
    const zh = getOfficialZhNames().names
    const blocks = buildFullBlockCatalog(selected, zh)
    return { activeId: activeVersionId(), count: blocks.length, blocks }
  }

  function getPixelPalette() {
    const blocks = buildPixelArtPalette(currentArchive())
    return { source: activeSourceMeta(), count: blocks.length, blocks }
  }

  return {
    listSources, refreshSources, deleteUploadedSource, selectSource, loadUploadedPack, resolveStates, getTexturePng,
    getBlockIconPng, getPixelPalette, getOfficialZhNames, getBlockCatalog,
  }
}
