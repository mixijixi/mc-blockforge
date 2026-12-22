import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { get } from 'node:http'
import assert from 'node:assert/strict'
import { deflateRawSync, deflateSync, gunzipSync } from 'node:zlib'
import { existsSync } from 'node:fs'
import {
  buildPixelArtPalette, createAssetManager, crc32, decodePngRgba, discoverMinecraftJars, openZipArchive,
  loadOfficialZhNames, resolveBlockIconPath, resolveBlockItemModel, resolveBlockStateModel
} from '../src/mc-assets.mjs'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, rename, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { decodeLitematic, encodeLitematic, generateMcfunction } from '../src/exporters.mjs'
import { createServer } from '../src/server.mjs'
import { createBlueprintStore, normalizeVoxels } from '../src/store.mjs'

function parseNBT(compressed) {
  const bytes = gunzipSync(compressed)
  let cursor = 0
  function take(length) {
    const start = cursor
    cursor += length
    assert.ok(cursor <= bytes.length && length >= 0)
    return bytes.subarray(start, cursor)
  }
  const byte = () => take(1).readInt8()
  const int = () => take(4).readInt32BE()
  const long = () => take(8).readBigInt64BE()
  function string() {
    const data = take(take(2).readUInt16BE())
    let value = ''
    for (let i = 0; i < data.length; i++) {
      const first = data[i]
      assert.ok(first > 0 && first < 0xf0)
      if (first < 128) value += String.fromCharCode(first)
      else if (first < 224) value += String.fromCharCode(((first & 31) << 6) | (data[++i] & 63))
      else value += String.fromCharCode(((first & 15) << 12) | ((data[++i] & 63) << 6) | (data[++i] & 63))
    }
    return value
  }
  function read(type) {
    switch (type) {
      case 1: return byte()
      case 3: return int()
      case 4: return long()
      case 8: return string()
      case 9: {
        const child = byte()
        assert.equal(child, 10)
        return Array.from({ length: int() }, () => read(child))
      }
      case 10: {
        const result = {}
        for (let tag = byte(); tag; tag = byte()) result[string()] = read(tag)
        return result
      }
      case 12: return Array.from({ length: int() }, long)
      default: assert.fail('Unknown NBT tag ' + type)
    }
  }
  assert.equal(byte(), 10)
  assert.equal(string(), '')
  const root = read(10)
  assert.equal(cursor, bytes.length)
  return root
}

function unpack({ Size, BlockStates, BlockStatePalette }) {
  const bits = Math.max(2, Math.ceil(Math.log2(BlockStatePalette.length)))
  assert.equal(BlockStates.length, Math.ceil(Size.x * Size.z * Size.y * bits / 64))
  const cells = new Map()
  let cursor = 0
  for (let y = 0; y < Size.y; y++) {
    for (let z = 0; z < Size.z; z++) {
      for (let x = 0; x < Size.x; x++) {
        let id = 0
        for (let bit = 0; bit < bits; bit++, cursor++) {
          const word = BlockStates[Math.floor(cursor / 64)]
          if ((word >> BigInt(cursor % 64)) & 1n) id += 2 ** bit
        }
        if (id) cells.set([x, y, z].join(), BlockStatePalette[id].Name)
      }
    }
  }
  return cells
}

function box(width, height, depth, block) {
  const voxels = []
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      for (let z = 0; z < depth; z++) voxels.push({ x, y, z, block })
    }
  }
  return voxels
}

const blockMap = { a: { mcId: 'minecraft:emerald_block' }, b: 'minecraft:glass' }
const sample = [
  { x: -1, y: 0, z: 0, block: 'a' },
  { x: 0, y: 0, z: 0, block: 'b' },
  { x: 1, y: 0, z: 0, block: 'minecraft:stone' }
]

test('Litematica v6 · full NBT, UTF-8, signed words and 5-bit cross-word round trip', () => {
  const voxels = []
  const expected = new Map()
  for (const { x, y, z } of box(13, 4, 7)) {
    const i = (y * 7 + z) * 13 + x
    if (i % 23 === 7) continue
    const block = 'type_' + i % 23
    voxels.push({ x: x - 9, y: y - 5, z: z - 3, block })
    expected.set([x, y, z].join(), 'minecraft:' + block)
  }
  const name = '星海🌊'
  const root = parseNBT(encodeLitematic({ name, author: '工匠', description: '测试', voxels }))
  assert.deepEqual([root.Version, root.SubVersion, root.MinecraftDataVersion], [6, 1, 3953])
  const size = { x: 13, y: 4, z: 7 }
  const time = root.Metadata.TimeCreated
  assert.equal(typeof time, 'bigint')
  assert.deepEqual(root.Metadata, {
    Name: name, Author: '工匠', Description: '测试', TimeCreated: time, TimeModified: time,
    RegionCount: 1, TotalBlocks: expected.size, TotalVolume: 364, EnclosingSize: size
  })
  assert.equal(Object.keys(root.Regions).length, 1)
  const region = Object.values(root.Regions)[0]
  assert.deepEqual(region.Size, size)
  assert.deepEqual(region.Position, { x: 0, y: 0, z: 0 })
  assert.deepEqual(region.BlockStatePalette[0], { Name: 'minecraft:air' })
  assert.equal(region.BlockStatePalette.length, 23)
  assert.ok(region.BlockStates.some(word => word < 0n))
  for (const field of ['Entities', 'TileEntities', 'PendingBlockTicks', 'PendingFluidTicks']) {
    assert.deepEqual(region[field], [])
  }
  assert.deepEqual(unpack(region), expected)
})

test('Litematica · empty region, duplicate coordinates and sparse volume guard', () => {
  const empty = parseNBT(encodeLitematic({ voxels: [] }))
  assert.deepEqual(empty.Regions.Main.Size, { x: 1, y: 1, z: 1 })
  assert.deepEqual(empty.Regions.Main.BlockStates, [0n])
  assert.equal(empty.Metadata.TotalBlocks, 0)
  const voxels = [sample[1], { ...sample[1], block: 'a' }]
  assert.deepEqual([...unpack(parseNBT(encodeLitematic({ voxels, blockMap })).Regions.Main).values()], ['minecraft:emerald_block'])
  assert.throws(() => encodeLitematic({ voxels: [sample[0], { ...sample[1], x: 2 ** 40 }] }), /范围/)
})

function replay(result) {
  assert.match(result.content, /^# BlockForge Studio/)
  const cells = new Map()
  const lines = result.content.split('\n').filter(line => line && !line.startsWith('#'))
  assert.equal(lines.length, result.commandCount)
  for (const line of lines) {
    const tokens = line.split(' ')
    const command = tokens.shift()
    const block = tokens.pop()
    assert.match(command, /^(fill|setblock)$/)
    assert.equal(tokens.length, command === 'fill' ? 6 : 3)
    const [x, y, z, endX = x, endY = y, endZ = z] = tokens.map(token => {
      assert.match(token, /^~-?\d+$/)
      return Number(token.slice(1))
    })
    assert.ok((endX - x + 1) * (endY - y + 1) * (endZ - z + 1) <= 32768)
    for (let i = x; i <= endX; i++) {
      for (let j = y; j <= endY; j++) {
        for (let k = z; k <= endZ; k++) {
          const key = [i, j, k].join()
          assert.ok(!cells.has(key))
          cells.set(key, block)
        }
      }
    }
  }
  return cells
}

test('3D greedy fills · solid cube and wall each collapse to one command', () => {
  for (const voxels of [box(12, 12, 12, 'stone'), box(40, 8, 1, 'stone')]) {
    const result = generateMcfunction({ voxels })
    assert.equal(result.commandCount, 1)
    assert.equal(result.originalBlockCount, voxels.length)
    assert.ok(result.compressionRatio > 0.99)
    assert.deepEqual(replay(result), new Map(voxels.map(({ x, y, z }) => [[x, y, z].join(), 'minecraft:stone'])))
  }
})

test('command replay · holes, mixed materials, negative origin and optimization off', () => {
  const voxels = box(11, 5, 8, 'a').filter(({ x, y, z }) => x !== 4 || y + z < 4)
  for (const cell of voxels) {
    if (cell.z % 3 === 1 && cell.y < 3) cell.block = 'b'
  }
  voxels.push({ ...sample[2], x: -1 })
  const expected = new Map(voxels.map(({ x, y, z, block }) => [
    [x - 7, y + 3, z - 2].join(), { a: 'minecraft:emerald_block', b: 'minecraft:glass' }[block] ?? block
  ]))
  for (const optimizeFill of [true, false]) {
    const result = generateMcfunction({ voxels, blockMap, originX: -7, originY: 3, originZ: -2, optimizeFill })
    assert.deepEqual(replay(result), expected)
    if (!optimizeFill) assert.equal(result.commandCount, voxels.length)
  }
})

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'forge-'))
  const publicDir = join(dir, 'public')
  const dataDir = join(dir, 'data')
  await mkdir(publicDir)
  await writeFile(join(publicDir, 'index.html'), '首页')
  const apps = new Set()
  t.after(async () => {
    for (const app of apps) await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function open(port = 0) {
    const app = createServer({ dataDir, publicDir, port, extraPaths: [dir, clientJar].filter(Boolean) })
    const address = await app.start()
    apps.add(app)
    const url = 'http://127.0.0.1:' + address.port
    async function request(path, method = 'GET', input, status = 200) {
      const response = await fetch(url + '/api/' + path, { method, body: JSON.stringify(input) })
      assert.equal(response.status, status)
      const result = await response.json()
      assert.equal(result.ok, status < 400)
      return result.data
    }
    return { url, request, port: address.port, close: async () => {
      await app.close()
      apps.delete(app)
    } }
  }
  return { open, dataDir }
}

test('HTTP CRUD · seed, details, partial update, duplicate removal and persisted empty list', async t => {
  const { open } = await fixture(t)
  const app = await open()
  const { request } = app
  const health = await request('health')
  assert.equal(health.version, 1)
  assert.equal(health.status, 'ok')
  const [seed] = await request('blueprints')
  assert.equal(seed.name, '绿宝石浮空灯塔')
  assert.ok(seed.blockCount >= 80 && seed.blockCount <= 140)
  assert.ok(!('voxels' in seed))
  const created = await request('blueprints', 'POST', { name: '桥', voxels: [{ ...sample[0], block: 'b' }, ...sample] }, 201)
  assert.deepEqual(created.voxels, sample)
  const path = 'blueprints/' + created.id
  assert.deepEqual(await request(path), created)
  const updated = await request(path, 'PUT', { name: '长桥' })
  assert.equal(updated.name, '长桥')
  assert.deepEqual(updated.voxels, sample)
  assert.deepEqual(await request(path, 'DELETE'), { deletedId: created.id })
  await request(path, 'GET', undefined, 404)
  await request('blueprints/' + seed.id, 'DELETE')
  await app.close()
  assert.deepEqual(await (await open()).request('blueprints'), [])
})

test('concurrent writes survive restart and leave only blueprints.json', async t => {
  const { open, dataDir } = await fixture(t)
  const first = await open()
  const saved = await Promise.all(Array.from({ length: 16 }, (_, i) =>
    first.request('blueprints', 'POST', { name: '塔' + i, voxels: sample }, 201)))
  await first.close()
  assert.deepEqual(await readdir(dataDir), ['blueprints.json'])
  assert.equal(JSON.parse(await readFile(join(dataDir, 'blueprints.json'))).length, 17)
  const second = await open()
  for (const item of saved) assert.deepEqual(await second.request('blueprints/' + item.id), item)
})

test('failed rename rolls back memory, removes temporary files and preserves subsequent writes', async t => {
  const { dataDir } = await fixture(t)
  const store = createBlueprintStore(dataDir)
  const before = await store.listBlueprints()
  const file = join(dataDir, 'blueprints.json')
  await rename(file, file + '.original')
  await mkdir(file)
  await assert.rejects(store.createBlueprint({ name: '失败', voxels: [] }))
  assert.deepEqual(await store.listBlueprints(), before)
  await rmdir(file)
  await rename(file + '.original', file)
  await store.createBlueprint({ name: '成功', voxels: [] })
  assert.deepEqual(await readdir(dataDir), ['blueprints.json'])
  assert.equal((await createBlueprintStore(dataDir).listBlueprints()).length, 2)
})

test('HTTP exports · binary download, mapped palette and command JSON', async t => {
  const { open } = await fixture(t)
  const { url, request } = await open()
  const input = { name: 'Tower', voxels: sample, blockMap }
  const response = await fetch(url + '/api/export/litematic', { method: 'POST', body: JSON.stringify(input) })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  assert.equal(response.headers.get('content-disposition'), "attachment; filename=\"Tower.litematic\"; filename*=UTF-8''Tower.litematic")
  const root = parseNBT(Buffer.from(await response.arrayBuffer()))
  const expected = new Map([['0,0,0', 'minecraft:emerald_block'], ['1,0,0', 'minecraft:glass'], ['2,0,0', 'minecraft:stone']])
  assert.deepEqual(unpack(root.Regions.Main), expected)
  const result = await request('export/mcfunction', 'POST', { ...input, originX: 1 })
  assert.equal(result.filename, 'Tower.mcfunction')
  assert.deepEqual(replay(result), expected)
})

test('HTTP litematic export without a name returns a valid BlockForge download', async t => {
  const { open } = await fixture(t)
  const { url } = await open()
  const response = await fetch(url + '/api/export/litematic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voxels: [{ x: 0, y: 0, z: 0, block: 'stone' }] })
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  assert.equal(response.headers.get('content-disposition'), "attachment; filename=\"BlockForge.litematic\"; filename*=UTF-8''BlockForge.litematic")
  const root = parseNBT(Buffer.from(await response.arrayBuffer()))
  assert.equal(root.Version, 6)
  assert.equal(root.Metadata.Name, 'BlockForge')
  assert.deepEqual(unpack(root.Regions.Main), new Map([['0,0,0', 'minecraft:stone']]))
})

test('static GET/HEAD, traversal rejection and occupied port fallback', async t => {
  const { open } = await fixture(t)
  const { url, port } = await open()
  assert.equal(await (await fetch(url)).text(), '首页')
  const head = await fetch(url + '/index.html?v=1', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), '6')
  assert.equal(await head.text(), '')
  for (const path of ['/%2e%2e%2fdata/blueprints.json', '/..%5cdata/blueprints.json']) {
    assert.equal((await fetch(url + path)).status, 403)
  }
  const next = await open(port)
  assert.ok(next.port > port && next.port <= port + 20)
})

const redstone = [
  { x: -2, y: 0, z: 0, block: 'repeater', properties: { facing: 'east', delay: '3' } },
  { x: -1, y: 0, z: 0, block: 'repeater', properties: { delay: '3', facing: 'east' } },
  { x: 0, y: 0, z: 0, block: 'repeater', properties: { facing: 'east', delay: '1' } },
  { x: 1, y: 0, z: 0, block: 'piston', properties: { facing: 'up' } },
  { x: 2, y: 0, z: 0, block: 'oak_stairs', properties: { facing: 'west', half: 'top' } }
]

test('stateful palette round trip and greedy merge respect canonical properties', () => {
  const input = { name: '红石🌊', author: '工匠', description: '状态', voxels: redstone }
  const encoded = encodeLitematic(input)
  const palette = parseNBT(encoded).Regions.Main.BlockStatePalette
  assert.equal(palette.length, 5)
  assert.deepEqual(palette[1], { Name: 'minecraft:repeater', Properties: { delay: '3', facing: 'east' } })
  assert.deepEqual(decodeLitematic(encoded), {
    ...input, version: 6, dataVersion: 3953, regionCount: 1, totalBlocks: 5,
    tileEntityCount: 0, entityCount: 0,
    entities: [], tileEntities: [],
    bounds: { min: { x: -2, y: 0, z: 0 }, max: { x: 2, y: 0, z: 0 } }
  })
  const commands = generateMcfunction(input)
  assert.equal(commands.commandCount, 4)
  assert.match(commands.content, /fill ~-2 ~0 ~0 ~-1 ~0 ~0 minecraft:repeater\[delay=3,facing=east\]/)
  assert.deepEqual([...replay(commands).values()], [
    'minecraft:repeater[delay=3,facing=east]', 'minecraft:repeater[delay=3,facing=east]',
    'minecraft:repeater[delay=1,facing=east]', 'minecraft:piston[facing=up]',
    'minecraft:oak_stairs[facing=west,half=top]'
  ])
})

test('5-bit indices survive sparse air words and unsigned cross-word joins', () => {
  const voxels = []
  for (let i = 0; i <= 100; i++) {
    if (i > 30 && i < 51) continue
    voxels.push({ x: i - 50, y: 0, z: 0, block: 'create:gear', properties: { speed: String(i % 23) } })
  }
  assert.deepEqual(decodeLitematic(encodeLitematic({ voxels })).voxels, voxels)
  assert.equal(decodeLitematic(encodeLitematic({ voxels: [] })).bounds, null)
})

// Independent big-endian fixture with fixed state words, including all 13 NBT tags.
function multiRegion(version = 7) {
  const bytes = Buffer.alloc(2048)
  let offset = 0
  function byte(value) { offset = bytes.writeUInt8(value, offset) }
  function int(value) { offset = bytes.writeInt32BE(value, offset) }
  function string(value) {
    offset = bytes.writeUInt16BE(Buffer.byteLength(value), offset)
    offset += bytes.write(value, offset)
  }
  function field(type, name) {
    byte(type)
    string(name)
  }
  function vector(name, values) {
    field(10, name)
    for (const axis of ['x', 'y', 'z']) {
      field(3, axis)
      int(values[axis])
    }
    byte(0)
  }
  function region(name, size, palette, word) {
    field(10, name)
    vector('Position', { x: 10, y: 9, z: 12 })
    vector('Size', size)
    for (const list of ['Entities', 'TileEntities']) {
      field(9, list)
      byte(10)
      int(1)
      field(1, 'OnGround')
      byte(1)
      field(2, 'Age')
      offset = bytes.writeInt16BE(-42, offset)
      field(4, 'Time')
      offset = bytes.writeBigInt64BE(-9n, offset)
      field(5, 'Health')
      offset = bytes.writeFloatBE(18.5, offset)
      field(6, 'Distance')
      offset = bytes.writeDoubleBE(-123.75, offset)
      field(7, 'Data')
      int(2)
      byte(255)
      byte(0)
      field(11, 'UUID')
      int(4)
      for (const value of [-12, 0, 72, 100]) int(value)
      byte(0)
    }
    field(9, 'BlockStatePalette')
    byte(10)
    int(palette.length)
    for (const id of palette) {
      field(8, 'Name')
      string(id)
      byte(0)
    }
    field(12, 'BlockStates')
    int(1)
    offset = bytes.writeBigUInt64BE(word, offset)
    byte(0)
  }
  field(10, '')
  field(3, 'Version')
  int(version)
  field(3, 'MinecraftDataVersion')
  int(3953)
  field(10, 'Regions')
  // Low two-bit pairs in X/Z/Y order are 1,2,3,1,0,0,0,1.
  region('负尺寸', { x: -2, y: -2, z: -2 },
    ['minecraft:air', 'minecraft:stone', 'minecraft:cave_air', 'minecraft:void_air'], 0x4079n)
  region('overlap', { x: 3, y: 1, z: 1 }, ['minecraft:air', 'create:cogwheel'], 0x11n)
  byte(0)
  byte(0)
  return bytes.subarray(0, offset)
}

test('raw v4-v7 NBT · negative XYZ, all entity tags, air variants and overlapping regions', () => {
  for (const version of [4, 5, 6, 7]) {
    const raw = multiRegion(version)
    const result = decodeLitematic(new Uint8Array(raw.buffer, raw.byteOffset, raw.length))
    assert.equal(result.version, version)
    assert.equal(result.regionCount, 2)
    assert.equal(result.tileEntityCount, 2)
    assert.equal(result.entityCount, 2)
    assert.equal(result.totalBlocks, 4)
    assert.deepEqual(result.bounds, { min: { x: -1, y: 0, z: 0 }, max: { x: 2, y: 1, z: 1 } })
    assert.deepEqual(result.voxels, [
      { x: -1, y: 0, z: 0, block: 'stone' },
      { x: 0, y: 0, z: 1, block: 'stone' },
      { x: 0, y: 1, z: 1, block: 'create:cogwheel' },
      { x: 2, y: 1, z: 1, block: 'create:cogwheel' }
    ])
  }
  const badIndex = multiRegion()
  badIndex[badIndex.length - 4] = 3
  for (const bytes of [badIndex, multiRegion(8), multiRegion().subarray(0, -1)]) {
    assert.throws(() => decodeLitematic(bytes), { status: 400 })
  }
})

test('import accepts 262144 distinct blocks and rejects the next occupied coordinate', () => {
  const voxels = box(262144, 1, 1, 'stone')
  voxels.at(-1).x = 262144
  const raw = gunzipSync(encodeLitematic({ voxels }))
  assert.equal(decodeLitematic(raw).totalBlocks, 262144)
  // Fill the gap at x=262143 in the existing two-bit palette.
  const word = raw.indexOf('BlockStates') + 'BlockStates'.length + 4 + Math.floor(262143 / 32) * 8
  raw.writeBigUInt64BE(raw.readBigUInt64BE(word) | (1n << 62n), word)
  assert.throws(() => decodeLitematic(raw), { status: 400, message: /262144/ })
})

test('HTTP import · binary, JSON base64, filename fallback, corrupt gzip and invalid base64', async t => {
  const { open } = await fixture(t)
  const { url } = await open()
  async function upload(body, type, status = 200) {
    const response = await fetch(url + '/api/import/litematic', {
      method: 'POST', body, headers: { 'Content-Type': type, 'X-Filename': encodeURIComponent('电路.litematic') }
    })
    assert.equal(response.status, status)
    const result = await response.json()
    assert.equal(result.ok, status === 200)
    if (!result.ok) assert.ok(result.error)
    return result.data
  }
  const binary = 'application/octet-stream'
  const json = 'application/json; charset=UTF-8'
  const file = encodeLitematic({ name: '塔', voxels: redstone })
  const direct = await upload(file, binary)
  assert.equal(direct.name, '塔')
  assert.deepEqual(direct.voxels, redstone)
  const base64 = file.toString('base64')
  const payload = JSON.stringify({ base64 })
  assert.deepEqual(await upload(payload.padEnd(16 * 1024 * 1024), json), direct)
  await upload(payload.padEnd(16 * 1024 * 1024 + 1), json, 413)
  assert.equal((await upload(multiRegion(), 'application/x-nbt')).name, '电路')
  const fallback = { filename: '齿轮.litematic', base64: multiRegion().toString('base64') }
  assert.equal((await upload(JSON.stringify(fallback), json)).name, '齿轮')
  await upload(file.subarray(0, -4), binary, 400)
  await upload(Buffer.from('broken'), binary, 400)
  await upload(JSON.stringify({ base64: base64 + '!' }), json, 400)
  await upload(JSON.stringify({ base64: 'AAAA' }), json, 400)
})

test('properties validate, sort and survive creation, update and restart', async t => {
  const { open } = await fixture(t)
  const first = await open()
  const created = await first.request('blueprints', 'POST', { name: '机械', voxels: redstone }, 201)
  assert.deepEqual(created.voxels, redstone)
  assert.deepEqual(Object.keys(created.voxels[0].properties), ['delay', 'facing'])
  const path = 'blueprints/' + created.id
  const voxels = [{ ...redstone[3], properties: { facing: 'down' } }, redstone[4]]
  const updated = await first.request(path, 'PUT', { voxels })
  assert.deepEqual(updated.voxels, voxels)
  await first.request(path, 'PUT', { name: '新机械' })
  await first.close()
  const second = await open()
  assert.deepEqual((await second.request(path)).voxels, voxels)
  assert.deepEqual(normalizeVoxels([{ ...sample[0], properties: {} }]), [sample[0]])
  for (const properties of [null, [], new Date(), { '': 'v' }, { x: '' }, { delay: 3 }]) {
    assert.throws(() => normalizeVoxels([{ ...sample[0], properties }]), { status: 400 })
  }
})

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex')

function miniJar(extraFiles = {}) {
  const furnace = { model: 'minecraft:block/furnace' }
  const faces = Object.fromEntries(['north', 'south', 'east', 'west', 'up', 'down']
    .map(side => [side, { texture: '#alias' }]))
  const files = {
    ...extraFiles,
    'textures/block/furnace_front.png': pixel,
    'blockstates/furnace.json': { variants: {
      'facing=north,lit=false': furnace,
      'facing=east,lit=false': [{ ...furnace, y: 90, uvlock: true }, { model: 'block/missing' }]
    } },
    'models/block/furnace.json': { parent: 'minecraft:block/orientable', textures: { front: 'minecraft:block/furnace_front' } },
    'models/block/orientable.json': {
      parent: 'block/base', textures: { alias: '#front', front: 'block/unused' }
    },
    'models/block/base.json': { elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces }] },
    'blockstates/redstone_wire.json': { multipart: [
      { apply: { model: 'block/dot' } },
      { when: { AND: [{ OR: [{ north: 'side|up' }, { east: 'up' }] }, { power: '0' }] },
        apply: [{ model: 'block/dot', y: 180 }] },
      { when: { west: 'up' }, apply: { model: 'block/dot', y: 270 } }
    ] },
    'models/block/dot.json': {
      textures: { line: { sprite: 'minecraft:block/furnace_front', force_translucent: true } },
      elements: [{ from: [0, 1, 2], to: [16, 1, 14], faces: { up: { texture: '#line', tintindex: 0 } } }]
    }
  }
  const local = []
  const central = []
  let offset = 0
  for (const [path, value] of Object.entries(files)) {
    const name = Buffer.from('assets/minecraft/' + path)
    const stored = Buffer.isBuffer(value)
    const raw = stored ? value : Buffer.from(JSON.stringify(value))
    const bytes = stored ? raw : deflateRawSync(raw)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(stored ? 0 : 8, 8)
    header.writeUInt32LE(crc32(raw), 14)
    header.writeUInt32LE(bytes.length, 18)
    header.writeUInt32LE(raw.length, 22)
    header.writeUInt16LE(name.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    header.copy(record, 6, 4)
    record.writeUInt32LE(offset, 42)
    local.push(header, name, bytes)
    central.push(record, name)
    offset += header.length + name.length + bytes.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(central.length / 2, 8)
  end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(4, 20)
  return Buffer.concat([...local, directory, end, Buffer.from('test')])
}

test('asset API · ZIP methods, parent overrides, variant rotation, selection and PNG delivery', async t => {
  const { open, dataDir } = await fixture(t)
  const { url, request } = await open()
  const file = miniJar()
  const upload = await fetch(url + '/api/assets/select', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'mini.jar' }, body: file
  })
  assert.equal(upload.status, 200)
  const { activeId, sources } = (await upload.json()).data
  const source = sources.find(item => item.id === activeId)
  assert.equal(source.textureCount, 1)
  assert.equal(source.path, join(dataDir, 'packs', (await readdir(join(dataDir, 'packs')))[0]))
  const zip = openZipArchive(source.path)
  assert.equal(zip.entries.get('assets/minecraft/blockstates/furnace.json').method, 8)
  assert.deepEqual(zip.readEntry('assets/minecraft/textures/block/furnace_front.png'), pixel)
  assert.equal(zip.readEntry('absent'), null)
  assert.equal((await request('assets/sources')).activeId, activeId)
  assert.equal((await request('assets/select', 'POST', { id: activeId })).activeId, activeId)
  const states = [
    { key: 'east', block: 'minecraft:furnace', properties: { facing: 'east' } },
    { key: 'north', block: 'furnace', properties: { facing: 'north', lit: 'false' } }
  ]
  const { models, textures } = await request('assets/resolve', 'POST', { states })
  const part = models.east.parts[0]
  assert.equal(part.rotY, 90)
  assert.equal(part.uvlock, true)
  assert.equal(models.east.key, 'east')
  assert.equal(models.north.fullCubeOpaque, true)
  assert.equal(part.elements[0].faces.north.texture, 'block/furnace_front')
  assert.deepEqual(textures, ['block/furnace_front'])
  for (const extension of ['', '.png']) {
    const png = await fetch(url + '/api/assets/texture/block/furnace_front' + extension)
    assert.equal(png.status, 200)
    assert.equal(png.headers.get('content-type'), 'image/png')
    assert.equal(png.headers.get('cache-control'), 'no-cache')
    const bytes = Buffer.from(await png.arrayBuffer())
    assert.deepEqual(bytes.subarray(0, 8), pngMagic)
    assert.deepEqual(bytes, pixel)
  }
})

test('multipart · nested AND, OR, alternate values, sprite references, implicit UV and tint', async t => {
  const { dataDir } = await fixture(t)
  const path = join(dataDir, '..', 'mini.zip')
  await writeFile(path, miniJar())
  const archive = openZipArchive(path)
  const model = resolveBlockStateModel(archive, 'redstone_wire', { north: 'up', power: '0' })
  assert.deepEqual(model.parts.map(part => part.rotY), [0, 180])
  assert.equal(model.cutout, true)
  assert.deepEqual(model.parts[1].elements[0].faces.up, {
    texture: 'block/furnace_front', uv: [0, 2, 16, 14], rotation: 0, tint: [0.38, 0.02, 0.02]
  })
  const powered = resolveBlockStateModel(archive, 'redstone_wire', { north: 'side', power: '7' })
  assert.equal(powered.parts.length, 1)
  assert.deepEqual(powered.parts[0].elements[0].faces.up.tint, [0.95, 0.12, 0.08])
})

test('asset fallbacks · fluid, chest, wall sign, texture-only cube and path validation', async t => {
  const { open, dataDir } = await fixture(t)
  const path = join(dataDir, '..', 'fallback.jar')
  await writeFile(path, miniJar())
  const { request, url } = await open()
  await request('assets/select', 'POST', { path })
  const states = ['water', 'chest', 'oak_wall_sign', 'furnace_front'].map(block => ({ key: block, block }))
  const { models } = await request('assets/resolve', 'POST', { states })
  const water = models.water.parts[0].elements[0]
  assert.equal(models.water.transparent, true)
  assert.equal(Object.keys(water.faces).length, 6)
  assert.deepEqual(water.to, [16, 14, 16])
  assert.deepEqual(water.faces.up.tint, [0.24, 0.46, 0.90])
  assert.deepEqual(models.chest.parts[0].elements[0].from, [1, 0, 1])
  assert.equal(models.oak_wall_sign.parts[0].elements[0].faces.north.texture, 'block/oak_planks')
  assert.equal(models.furnace_front.fullCubeOpaque, true)
  for (const suffix of ['../../secret', '..%2f..%2fsecret', '..%5csecret', 'block/missing.png']) {
    const response = await fetch(url + '/api/assets/texture/' + suffix)
    assert.ok([403, 404].includes(response.status))
  }
})

const clientJar = process.env.MINECRAFT_JAR ||
  discoverMinecraftJars().find(source => /^26\.3.*\.jar$/i.test(source.name))?.path || ''

test('real 26.3 client · nine blocks resolve to actual elements and PNGs', { skip: !existsSync(clientJar) }, t => {
  const manager = createAssetManager({ extraPaths: [clientJar] })
  assert.ok(manager.listSources().sources.some(source => source.path === resolve(clientJar)))
  manager.selectSource(clientJar)
  const states = ['hopper', 'smooth_stone_slab', 'powered_rail', 'stone_brick_stairs', 'furnace',
    'redstone_wire', 'observer', 'oak_trapdoor', 'lever'].map(block => ({ key: block, block }))
  const { source, models, textures } = manager.resolveStates(states)
  let elements = 0
  for (const { block } of states) {
    const geometry = models[block].parts.flatMap(part => part.elements)
    assert.ok(geometry.length > 0, block)
    for (const element of geometry) assert.ok(Object.keys(element.faces).length, block)
    elements += geometry.length
  }
  assert.ok(textures.length > 0)
  for (const texture of textures) {
    const bytes = manager.getTexturePng(texture)
    assert.ok(bytes, texture)
    assert.deepEqual(bytes.subarray(0, 8), pngMagic, texture)
    assert.equal(bytes.readUInt32BE(16), 16, texture)
    assert.equal(bytes.readUInt32BE(20), 16, texture)
  }
  t.diagnostic([source.name, source.textureCount + ' block PNGs indexed', states.length + ' blocks',
    elements + ' elements', textures.length + ' unique PNGs verified'].join(', '))
})

function testPng(width, type, rows, { depth = 8, palette, alpha } = {}) {
  function chunk(type, payload) {
    const result = Buffer.alloc(payload.length + 12)
    result.writeUInt32BE(payload.length)
    result.write(type, 4)
    result.set(payload, 8)
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
    return result
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(rows.length, 4)
  header[8] = depth
  header[9] = type
  const parts = [pngMagic, chunk('IHDR', header)]
  if (palette) parts.push(chunk('PLTE', palette))
  if (alpha) parts.push(chunk('tRNS', alpha))
  const packed = deflateSync(Buffer.from(rows.flat()))
  parts.push(chunk('IDAT', packed.subarray(0, 3)), chunk('IDAT', packed.subarray(3)), chunk('IEND', []))
  return Buffer.concat(parts)
}

test('PNG · five scanline filters, split IDAT, packed indices, tRNS and all supported color types', () => {
  const rgb = testPng(2, 2, [
    [0, 10, 20, 30, 40, 50, 60],
    [1, 20, 30, 40, 40, 40, 40],
    [2, 10, 10, 10, 30, 30, 30],
    [3, 25, 30, 35, 45, 45, 45],
    [4, 10, 10, 10, 20, 20, 20]
  ])
  assert.deepEqual(decodePngRgba(rgb), {
    width: 2, height: 5,
    rgba: Uint8Array.of(
      10, 20, 30, 255, 40, 50, 60, 255,
      20, 30, 40, 255, 60, 70, 80, 255,
      30, 40, 50, 255, 90, 100, 110, 255,
      40, 50, 60, 255, 110, 120, 130, 255,
      50, 60, 70, 255, 130, 140, 150, 255
    )
  })
  const rgba = testPng(2, 6, [[1, 254, 128, 14, 255, 3, 255, 20, 1]])
  assert.deepEqual([...decodePngRgba(rgba).rgba], [254, 128, 14, 255, 1, 127, 34, 0])
  const palette = [23, 34, 45, 5, 7, 8, 99, 88, 77]
  for (const [depth, indices] of [[8, [2, 1, 0]], [4, [0x21, 0]], [2, [0x90]]]) {
    const indexed = testPng(3, 3, [[0, ...indices]], { depth, palette, alpha: [0, 128] })
    assert.deepEqual([...decodePngRgba(indexed).rgba], [99, 88, 77, 255, 5, 7, 8, 128, 23, 34, 45, 0])
  }
  const gray = testPng(2, 0, [[0, 0x80]], { depth: 1 })
  assert.deepEqual([...decodePngRgba(gray).rgba], [255, 255, 255, 255, 0, 0, 0, 255])
  assert.deepEqual([...decodePngRgba(testPng(1, 4, [[0, 18, 57]])).rgba], [18, 18, 18, 57])
  assert.throws(() => decodePngRgba(rgb.subarray(1)), { status: 400 })
  assert.throws(() => decodePngRgba(rgb.subarray(0, -1)), { status: 400 })
})

test('pixel palette API · opaque first frame, separate face statistics, archive caching and real client', async t => {
  const { open, dataDir } = await fixture(t)
  const path = join(dataDir, '..', 'pixels.jar')
  const top = testPng(1, 6, [[0, 91, 102, 213, 250], [0, 255, 0, 0, 0]])
  const side = testPng(2, 2, [[0, 0, 0, 0, 6, 8, 0], [0, 6, 8, 0, 0, 0, 0]])
  const faces = Object.fromEntries(['north', 'south', 'east', 'west', 'up', 'down']
    .map(direction => [direction, { texture: direction === 'up' ? 'block/top' : 'block/side' }]))
  await writeFile(path, miniJar({
    'blockstates/stripped_oak_log.json': { variants: { 'axis=y': { model: 'block/log' } } },
    'models/block/log.json': { elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces }] },
    'textures/block/top.png': top,
    'textures/block/side.png': side,
    'textures/block/stone.png': testPng(1, 6, [[0, 100, 101, 102, 249]]),
    'textures/block/white_wool.png': top,
    'textures/block/glass.png': side,
    'textures/block/tnt.png': side
  }))
  const archive = openZipArchive(path)
  const cached = buildPixelArtPalette(archive)
  assert.equal(buildPixelArtPalette(archive), cached)
  const { request } = await open()
  await request('assets/select', 'POST', { path })
  const mini = await request('assets/pixel-palette')
  assert.equal(mini.count, 2)
  assert.deepEqual(mini.blocks, cached)
  assert.deepEqual(mini.blocks.map(b => b.id), ['stripped_oak_log', 'white_wool'])
  const [log] = mini.blocks
  assert.deepEqual(log.sideRgb, [3, 4, 0])
  assert.deepEqual(log.topRgb, [91, 102, 213])
  assert.equal(log.sideVariance, 5)
  assert.equal(log.topVariance, 0)
  assert.equal(log.variance, 2.5)
  if (!existsSync(clientJar)) return
  await request('assets/select', 'POST', { path: clientJar })
  const { count, blocks, source } = await request('assets/pixel-palette')
  assert.equal(count, blocks.length)
  assert.ok(count >= 150)
  const ids = blocks.map(b => b.id)
  assert.deepEqual(ids, [...new Set(ids)].sort())
  for (const block of blocks) {
    assert.equal(block.mcId, 'minecraft:' + block.id)
    assert.ok(['clean', 'wood', 'stone', 'other'].includes(block.group))
    assert.equal(block.gravity, block.id.endsWith('_concrete_powder'))
    for (const rgb of [block.sideRgb, block.topRgb]) {
      assert.equal(rgb.length, 3)
      assert.ok(rgb.every(c => Number.isInteger(c) && c >= 0 && c <= 255))
    }
    for (const value of [block.sideVariance, block.topVariance, block.variance]) {
      assert.ok(Number.isFinite(value) && value >= 0)
    }
  }
  for (const id of ['glass', 'water', 'hopper', 'powered_rail', 'tnt', 'crafting_table', 'sand', 'red_concrete_slab']) {
    assert.ok(!ids.includes(id), id)
  }
  for (const id of ['sea_lantern', 'bone_block', 'stripped_oak_log', 'oak_planks', 'honeycomb_block']) {
    assert.ok(ids.includes(id), id)
  }
  for (const suffix of ['_wool', '_concrete', '_concrete_powder', '_terracotta']) {
    assert.equal(ids.filter(id => id.endsWith(suffix)).length, 16)
  }
  t.diagnostic(source.name + ' · ' + count + ' opaque pixel-art blocks')
})

test('icon API · full glass faces, unwaxed copper items, wall variants and workstation fronts', async t => {
  const { open, dataDir } = await fixture(t)
  const { url, request } = await open()
  const expected = {
    oak_fence_gate: 'block/oak_planks',
    crimson_fence_gate: 'block/crimson_planks',
    pale_oak_trapdoor: 'block/pale_oak_trapdoor',
    waxed_copper_door: 'item/copper_door',
    waxed_copper_trapdoor: 'block/copper_trapdoor',
    waxed_exposed_copper_bulb: 'block/exposed_copper_bulb',
    waxed_copper_chest: 'entity/chest/copper',
    waxed_oxidized_copper_golem_statue: 'block/oxidized_copper',
    white_stained_glass_pane: 'block/white_stained_glass',
    glass_pane: 'block/glass',
    oak_wall_sign: 'item/oak_sign',
    oak_wall_hanging_sign: 'item/oak_hanging_sign',
    wall_torch: 'block/torch',
    soul_wall_torch: 'block/soul_torch',
    redstone_wall_torch: 'block/redstone_torch',
    dead_tube_coral_wall_fan: 'block/dead_tube_coral_fan',
    lectern: 'block/lectern_front',
    composter: 'block/composter_side',
    barrel: 'block/barrel_side',
    bee_nest: 'block/bee_nest_front',
    beehive: 'block/beehive_front',
    stonecutter: 'block/stonecutter_side',
    loom: 'block/loom_front',
    smithing_table: 'block/smithing_table_front',
    cartography_table: 'block/cartography_table_side1',
    fletching_table: 'block/fletching_table_front',
    chiseled_bookshelf: 'block/chiseled_bookshelf_occupied',
    crafter: 'block/crafter_north',
    jukebox: 'block/jukebox_top',
    enchanting_table: 'block/enchanting_table_top',
    anvil: 'block/anvil_top',
    chipped_anvil: 'block/chipped_anvil_top',
    damaged_anvil: 'block/damaged_anvil_top',
    grindstone: 'block/grindstone_side',
    shulker_box: 'block/shulker_box',
    soul_lantern: 'item/soul_lantern',
    campfire: 'item/campfire',
    soul_campfire: 'item/soul_campfire'
  }
  const files = {}
  for (const [id, texture] of Object.entries(expected)) {
    files['textures/' + texture + '.png'] = pixel
    if (id.endsWith('_fence_gate')) {
      files['blockstates/' + id + '.json'] = { variants: { '': { model: 'block/' + id } } }
      files['models/block/' + id + '.json'] = { parent: 'block/base', textures: { alias: texture } }
    }
  }
  for (const wrong of ['glass_pane_top', 'white_stained_glass_pane_top', 'waxed_copper_door',
    'copper_door_bottom', 'lectern_base', 'composter_bottom', 'anvil']) {
    files['textures/block/' + wrong + '.png'] = testPng(1, 2, [[0, 123, 45, 67]])
  }
  const mini = join(dataDir, '..', 'icons.jar')
  await writeFile(mini, miniJar(files))
  const paths = [mini]
  if (existsSync(clientJar)) paths.push(clientJar)
  for (const path of paths) {
    const archive = openZipArchive(path)
    await request('assets/select', 'POST', { path })
    for (const [id, texture] of Object.entries(expected)) {
      assert.equal(resolveBlockIconPath(archive, 'minecraft:' + id), texture, id)
      const response = await fetch(url + '/api/assets/icon/' + id + '.png')
      assert.equal(response.status, 200, id)
      assert.equal(response.headers.get('content-type'), 'image/png', id)
      const png = Buffer.from(await response.arrayBuffer())
      const { width, height, rgba } = decodePngRgba(png)
      assert.ok(rgba.some((value, index) => index % 4 === 3 && value > 0), id)
      if (path === clientJar && id !== 'waxed_oxidized_copper_golem_statue') {
        assert.deepEqual([width, height], [48, 48], id)
      } else if (width !== 48) {
        assert.deepEqual(png, archive.readEntry('assets/minecraft/textures/' + texture + '.png'), id)
      }
    }
    t.diagnostic(path.split(/[\\/]/).at(-1) + ' · ' + Object.keys(expected).length + ' icons verified')
  }
})

test('official names · numeric index order, block priority, missing assets and nested key exclusion', async t => {
  const { dataDir } = await fixture(t)
  const base = join(dataDir, '.minecraft')
  const jar = join(base, 'versions', 'test', 'test.jar')
  const assets = join(base, 'assets')
  const indexes = join(assets, 'indexes')
  await mkdir(indexes, { recursive: true })
  for (const version of [10, 9]) {
    const hash = String(version).padStart(40, '0')
    const dir = join(assets, 'objects', hash.slice(0, 2))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, hash), JSON.stringify({
      'item.minecraft.stone': '物品',
      'block.minecraft.stone': '石头' + version,
      'block.minecraft.banner.base.white': '附加说明',
      'item.minecraft.apple': '苹果',
      'block.minecraft.lectern': '讲台',
      'item.minecraft.lectern': '覆盖测试'
    }))
    await writeFile(join(indexes, version + '.json'), JSON.stringify({
      objects: { 'minecraft/lang/zh_cn.json': { hash } }
    }))
  }
  const result = loadOfficialZhNames(jar)
  assert.equal(result, loadOfficialZhNames(jar))
  assert.equal(result.count, 3)
  assert.deepEqual(result.names, { stone: '石头10', apple: '苹果', lectern: '讲台' })
  assert.deepEqual(loadOfficialZhNames(join(dataDir, 'standalone.jar')), { source: null, count: 0, names: {} })
})

test('legacy item parents, indirect sprites, default condition, inventory fallback and cache isolation', async t => {
  const { dataDir } = await fixture(t)
  const manager = createAssetManager({ dataDir })
  manager.loadUploadedPack('legacy.zip', miniJar({
    'textures/item/hopper_minecart.png': pixel,
    'textures/item/oak_door.png': pixel,
    'models/item/oak_door.json': {
      parent: 'minecraft:item/handheld',
      textures: { layer0: '#alias', alias: { sprite: 'minecraft:item/oak_door' } }
    },
    'items/oak_sign.json': { model: {
      type: 'condition', on_false: { type: 'model', model: 'item/oak_door' },
      on_true: { type: 'model', model: 'item/absent' }
    } },
    'models/block/oak_fence_inventory.json': {
      parent: 'block/base', display: { gui: { rotation: [30, 135, 0] } },
      textures: { alias: 'block/furnace_front' }
    }
  }))
  const archive = openZipArchive(manager.listSources().sources[0].path)
  assert.deepEqual(manager.getBlockIconPng('minecraft:hopper_minecart.png'), pixel)
  assert.equal(resolveBlockItemModel(archive, 'oak_door').texture, 'item/oak_door')
  assert.equal(resolveBlockItemModel(archive, 'oak_wall_sign').texture, 'item/oak_door')
  assert.deepEqual(resolveBlockItemModel(archive, 'oak_fence').displayGui.rotation, [30, 135, 0])
  const icon = manager.getBlockIconPng('oak_door')
  assert.equal(decodePngRgba(icon).width, 48)
  assert.equal(icon, manager.getBlockIconPng('minecraft:oak_door.png'))
  const altPixel = testPng(1, 2, [[0, 11, 222, 33]])
  manager.loadUploadedPack('texture.zip', miniJar({ 'textures/item/oak_door.png': altPixel }))
  const nextIcon = manager.getBlockIconPng('oak_door')
  assert.notEqual(nextIcon, icon)
  const decoded = decodePngRgba(nextIcon)
  assert.deepEqual([...decoded.rgba.slice(0, 3)], [11, 222, 33])
})

test('real 26.3 official zh_cn names endpoint', { skip: !existsSync(clientJar) }, async t => {
  const { open } = await fixture(t)
  const { url, request } = await open()
  await request('assets/select', 'POST', { path: clientJar })
  const response = await fetch(url + '/api/assets/zh-names')
  assert.equal(response.status, 200)
  const { ok, source, count, names } = await response.json()
  assert.equal(ok, true)
  assert.ok(existsSync(source))
  assert.ok(count >= 1000)
  assert.equal(count, Object.keys(names).length)
  assert.equal(names.acacia_fence_gate, '金合欢木栅栏门')
  assert.equal(names.stone_brick_stairs, '石砖楼梯')
  assert.equal(names.lectern, '讲台')
  t.diagnostic(count + ' official zh_cn names')
})

test('real 26.3 inventory · 48px sprites, distinct silhouettes, GUI transforms, chest and composite bed',
  { skip: !existsSync(clientJar) }, async t => {
    const { open } = await fixture(t)
    const { url, request } = await open()
    await request('assets/select', 'POST', { path: clientJar })
    const archive = openZipArchive(clientJar)
    const model = id => resolveBlockItemModel(archive, id)
    assert.deepEqual(model('acacia_fence_gate').displayGui.rotation, [30, 45, 0])
    assert.deepEqual(model('acacia_fence_gate').displayGui.scale, [0.8, 0.8, 0.8])
    assert.deepEqual(model('stone_brick_stairs').displayGui.rotation, [30, 135, 0])
    assert.deepEqual(model('oak_planks').displayGui.rotation, [30, 225, 0])
    assert.equal(model('oak_door').kind, 'sprite')
    assert.equal(model('lever').kind, 'sprite')
    assert.equal(model('redstone_wire').texture, 'item/redstone')
    assert.equal(model('chest').elements.length, 3)
    const foot = model('red_bed').elements.find(el => el.compositeTransform)
    assert.deepEqual(foot.compositeTransform.translation, [0, 0, 1])
    assert.equal(foot.from[2], 0)
    assert.deepEqual(model('straw_bed').elements[0].compositeTransform.left_rotation, [0, 1, 0, -0])
    const pairs = [
      ['oak_fence_gate', 'oak_planks'],
      ['acacia_fence_gate', 'acacia_planks'],
      ['stone_brick_stairs', 'stone_bricks'],
      ['smooth_stone_slab', 'smooth_stone']
    ]
    const ids = [...pairs.flat(), 'oak_fence', 'stone_brick_wall', 'oak_trapdoor', 'oak_button',
      'grass_block', 'chest', 'red_bed', 'oak_door', 'lever', 'redstone_wire']
    const icons = new Map()
    for (const id of ids) {
      const response = await fetch(url + '/api/assets/icon/' + id + '.png')
      assert.equal(response.status, 200, id)
      const png = Buffer.from(await response.arrayBuffer())
      const { width, height, rgba } = decodePngRgba(png)
      assert.deepEqual([width, height], [48, 48], id)
      const alpha = rgba.filter((value, index) => index % 4 === 3)
      assert.ok(alpha.includes(255) && alpha.includes(0), id)
      icons.set(id, { png, alpha })
    }
    for (const [shape, cube] of pairs) {
      assert.notDeepEqual(icons.get(shape).png, icons.get(cube).png, shape)
      assert.notDeepEqual(icons.get(shape).alpha, icons.get(cube).alpha, shape)
    }
    t.diagnostic(icons.size + ' icons with transparent edges, ' + pairs.length + ' distinct silhouettes')
  })

test('Java writeUTF · surrogate pairs, NUL, byte limit and standard UTF-8 legacy imports', () => {
  const name = '🌊\0'
  const file = encodeLitematic({ name, author: '王🌊', description: 'a\0b', voxels: [] })
  const bytes = gunzipSync(file)
  const start = bytes.indexOf(Buffer.from('0800044e616d65', 'hex')) + 7
  assert.deepEqual(bytes.subarray(start, start + 10), Buffer.from('0008eda0bcedbc8ac080', 'hex'))
  const decoded = decodeLitematic(file)
  assert.equal(decoded.name, name)
  assert.equal(decoded.author, '王🌊')
  assert.equal(decoded.description, 'a\0b')
  const legacy = Buffer.concat([bytes.subarray(0, start), Buffer.from('0005f09f8c8a00', 'hex'), bytes.subarray(start + 10)])
  assert.equal(decodeLitematic(legacy).name, name)
  const maxName = '🌊'.repeat(10922) + '中'
  assert.equal(decodeLitematic(encodeLitematic({ name: maxName, voxels: [] })).name, maxName)
  assert.throws(() => encodeLitematic({ name: maxName + 'a', voxels: [] }), { status: 400 })
})

test('fill volume limit · split 50000 blocks on X, Z or Y and replay every cell', () => {
  for (const dims of [[100, 50, 10], [50000, 1, 1], [1, 1, 50000]]) {
    const voxels = box(...dims, 'stone')
    const result = generateMcfunction({ voxels })
    assert.equal(result.commandCount, 2)
    const cells = replay(result)
    assert.equal(cells.size, 50000)
    for (const { x, y, z } of voxels) assert.equal(cells.get([x, y, z].join()), 'minecraft:stone')
  }
})

test('air variants share palette zero while preserving enclosing volume', () => {
  const voxels = ['stone', 'air', 'cave_air', 'void_air', 'minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']
    .map((block, x) => ({ block, x, y: 0, z: 0 }))
  const root = parseNBT(encodeLitematic({ voxels }))
  assert.equal(root.Metadata.TotalBlocks, 1)
  assert.equal(root.Metadata.TotalVolume, 7)
  assert.deepEqual(root.Regions.Main.BlockStatePalette, [{ Name: 'minecraft:air' }, { Name: 'minecraft:stone' }])
  assert.deepEqual([...unpack(root.Regions.Main)], [['0,0,0', 'minecraft:stone']])
})

test('download name · ASCII fallback plus RFC 5987 Chinese and reserved characters', async t => {
  const { open } = await fixture(t)
  const { url } = await open()
  const response = await fetch(url + '/api/export/litematic', {
    method: 'POST', body: JSON.stringify({ name: "灯塔 '🌊()", voxels: [] })
  })
  assert.equal(response.status, 200)
  const disposition = response.headers.get('content-disposition')
  assert.match(disposition, /^attachment; filename="blockforge\.litematic"; filename\*=UTF-8''/)
  const encoded = disposition.split("''")[1]
  assert.doesNotMatch(encoded, /['()]/)
  assert.equal(decodeURIComponent(encoded), "灯塔 '🌊().litematic")
  await response.arrayBuffer()
})

test('icon and texture cache · only the active archive version receives a one-hour lifetime', async t => {
  const { open, dataDir } = await fixture(t)
  const { url, request } = await open()
  const path = join(dataDir, '..', 'changing.zip')
  let previous = 'stale'
  for (const color of [25, 220]) {
    const png = testPng(1, 2, [[0, color, 32, 64]])
    await writeFile(path, miniJar({ 'textures/block/stone.png': png }))
    const { activeId, sources } = await request('assets/select', 'POST', { path })
    assert.notEqual(activeId, previous)
    assert.equal(sources.filter(item => item.path === path).length, 1)
    for (const resource of ['icon/stone.png', 'texture/block/stone.png']) {
      for (const version of ['', previous, activeId]) {
        const query = version ? '?pack=' + encodeURIComponent(version) + '&v=3d2' : ''
        const response = await fetch(url + '/api/assets/' + resource + query)
        assert.equal(response.status, 200)
        assert.equal(response.headers.get('cache-control'), version === activeId ? 'public, max-age=3600' : 'no-cache')
        const bytes = Buffer.from(await response.arrayBuffer())
        if (resource === 'texture/block/stone.png') assert.deepEqual(bytes, png)
        else assert.ok(bytes.length > 0 && decodePngRgba(bytes).width >= 1)
      }
    }
    previous = activeId
  }
})

test('uploaded ZIP retains the selected client language source', async t => {
  const { open, dataDir } = await fixture(t)
  let path = clientJar
  if (!path || !loadOfficialZhNames(path).count) {
    const home = join(dataDir, '.minecraft')
    const assets = join(home, 'assets')
    const hash = 'a'.repeat(40)
    path = join(home, 'client.jar')
    await mkdir(join(assets, 'indexes'), { recursive: true })
    await mkdir(join(assets, 'objects', 'aa'), { recursive: true })
    await writeFile(path, miniJar())
    await writeFile(join(assets, 'indexes', '1.json'), JSON.stringify({ objects: { 'minecraft/lang/zh_cn.json': { hash } } }))
    const names = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['item.minecraft.test_' + i, String(i)]))
    names['block.minecraft.lectern'] = '讲台'
    await writeFile(join(assets, 'objects', 'aa', hash), JSON.stringify(names))
  }
  const { request, url } = await open()
  await request('assets/select', 'POST', { path })
  const readNames = async () => (await fetch(url + '/api/assets/zh-names')).json()
  const before = await readNames()
  assert.ok(before.count >= 1000)
  assert.equal(before.names.lectern, '讲台')
  const upload = await fetch(url + '/api/assets/select', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'custom.zip' },
    body: miniJar()
  })
  assert.equal(upload.status, 200)
  assert.equal((await upload.json()).ok, true)
  assert.deepEqual(await readNames(), before)
})

test('launcher race · reuse the existing listener after a simultaneous launch', async t => {
  const { open, dataDir } = await fixture(t)
  const current = await open()
  const second = createServer({ dataDir, port: current.port })
  const result = await second.start({ reuseExisting: true })
  assert.deepEqual(result, { port: current.port, reused: true })
  assert.equal(second.server.listening, false)
})

test('request and voxel limits, malformed input and queue recovery', async t => {
  const { open } = await fixture(t)
  const { url, request } = await open()
  const cells = box(262144, 1, 1, 'glass')
  assert.equal(normalizeVoxels(cells).length, 262144)
  assert.throws(() => normalizeVoxels([...cells, sample[0]]), /262144/)
  for (const x of [0.2, '1', 2 ** 53]) {
    await request('blueprints', 'POST', { name: '塔', voxels: [{ ...sample[0], x }] }, 400)
  }
  for (const [body, status] of [['{', 400], [' '.repeat(32 * 1024 * 1024 + 1), 413]]) {
    const response = await fetch(url + '/api/blueprints', { method: 'POST', body })
    assert.equal(response.status, status)
    assert.equal((await response.json()).ok, false)
  }
  await request('blueprints', 'POST', { name: '恢复', voxels: [] }, 201)
})

test('Phase 8 · full vanilla block catalog & layered world resource pack overlay', async t => {
  if (!clientJar) return t.skip('no local Minecraft client JAR found')
  const { open } = await fixture(t)
  const { url, request } = await open()

  // 1. Full vanilla catalog returns 900+ buildable blocks across all 6 categories
  const catalog = await request('assets/catalog')
  assert.ok(catalog.count >= 900, `expected >= 900 buildable blocks, got ${catalog.count}`)
  const byId = new Map(catalog.blocks.map(b => [b.id, b]))
  for (const id of ['stone_bricks', 'oak_fence_gate', 'cherry_trapdoor', 'copper_bulb', 'red_bed', 'spruce_stairs']) {
    assert.ok(byId.has(id), `catalog missing ${id}`)
    assert.ok(byId.get(id).name && byId.get(id).category)
  }
  for (const excluded of ['air', 'moving_piston', 'oak_wall_sign', 'potted_oak_sapling']) {
    assert.ok(!byId.has(excluded), `catalog should exclude technical/wall block ${excluded}`)
  }
  const cats = new Set(catalog.blocks.map(b => b.category))
  for (const c of ['basic', 'nature', 'ore', 'decor', 'color', 'redstone']) {
    assert.ok(cats.has(c), `catalog missing category ${c}`)
  }

  // 2. Upload a minimal world resource pack (.zip) overriding ONLY stone.png
  const initialSources = await request('assets/sources')
  const baseStonePng = Buffer.from(await (await fetch(url + '/api/assets/texture/block/stone.png')).arrayBuffer())
  const customStonePng = testPng(1, 2, [[0, 12, 234, 56]])
  const packZip = miniJar({
    'textures/block/stone.png': customStonePng,
  })
  const uploadRes = await fetch(url + '/api/assets/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'world-pack.zip' },
    body: packZip,
  })
  assert.equal(uploadRes.status, 200)
  const uploadJson = await uploadRes.json()
  assert.equal(uploadJson.ok, true)
  const layered = uploadJson.data
  assert.equal(layered.baseId, initialSources.baseId)
  assert.ok(layered.overlayId, 'overlayId should be set for uploaded pack')
  assert.equal(layered.activeId, `${layered.baseId}+${layered.overlayId}`)

  // Overridden stone uses world pack texture; untouched oak_fence_gate still resolves from base JAR!
  const stoneAfter = Buffer.from(await (await fetch(url + '/api/assets/texture/block/stone.png')).arrayBuffer())
  assert.deepEqual(stoneAfter, customStonePng)
  const fgIcon = Buffer.from(await (await fetch(url + '/api/assets/icon/oak_fence_gate.png')).arrayBuffer())
  assert.equal(decodePngRgba(fgIcon).width, 48)

  // 3. Clear overlay restores pure vanilla stone texture
  const cleared = await request('assets/select', 'POST', { clearOverlay: true })
  assert.equal(cleared.overlayId, null)
  assert.equal(cleared.activeId, cleared.baseId)
  const stoneRestored = Buffer.from(await (await fetch(url + '/api/assets/texture/block/stone.png')).arrayBuffer())
  assert.deepEqual(stoneRestored, baseStonePng)
})

test('blueprint sandbox survives partial edits, listing and restart, and can be cleared', async t => {
  const { open } = await fixture(t)
  const first = await open()
  const sandbox = { x: 8, y: 64, z: 256 }
  const created = await first.request('blueprints', 'POST', { name: '沙盘', voxels: sample, sandbox }, 201)
  const path = 'blueprints/' + created.id
  assert.deepEqual(created.sandbox, sandbox)
  assert.deepEqual((await first.request(path, 'PUT', { name: '改名' })).sandbox, sandbox)
  const resized = { x: 128, y: 256, z: 8 }
  assert.deepEqual((await first.request(path, 'PUT', { sandbox: resized })).sandbox, resized)
  await first.close()
  const { request } = await open()
  assert.deepEqual((await request(path)).sandbox, resized)
  const list = await request('blueprints')
  assert.deepEqual(list.find(item => item.id === created.id).sandbox, resized)
  assert.ok(!('sandbox' in list.find(item => item.id !== created.id)))
  assert.ok(!('sandbox' in await request(path, 'PUT', { sandbox: null })))
})

test('invalid sandbox dimensions return 400 and leave the saved blueprint intact', async t => {
  const { open } = await fixture(t)
  const { request, url } = await open()
  const valid = { name: '尺寸', voxels: [], sandbox: { x: 16, y: 32, z: 48 } }
  const created = await request('blueprints', 'POST', valid, 201)
  const path = 'blueprints/' + created.id
  for (const sandbox of [false, [], '8', { x: 8, y: 8 }, { x: 7, y: 8, z: 8 },
    { x: 8, y: 513, z: 8 }, { x: 8, y: 8, z: 8.5 }, { x: '8', y: 8, z: 8 }]) {
    const response = await fetch(url + '/api/blueprints', {
      method: 'POST', body: JSON.stringify({ ...valid, sandbox })
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, '沙盘尺寸必须在 8 到 512 之间')
    await request(path, 'PUT', { sandbox }, 400)
  }
  assert.deepEqual(await request(path), created)
})

test('loopback host, origin, JSON type and blueprint size limits', async t => {
  const { open } = await fixture(t)
  const { url } = await open()
  const status = await new Promise((resolve, reject) => {
    get(url + '/api/health', { headers: { host: 'localhost.example.org' } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(status, 403)
  const save = (headers, padding = 0) => fetch(url + '/api/blueprints', {
    method: 'POST', headers, body: JSON.stringify({ name: '大蓝图', voxels: [] }) + ' '.repeat(padding)
  })
  for (const origin of ['null', 'https://example.com', url + '.example.com']) {
    assert.equal((await save({ origin, 'Content-Type': 'application/json' })).status, 403)
  }
  assert.equal((await save({ 'Content-Type': 'application/xml' })).status, 415)
  assert.equal((await save({ origin: url, 'Content-Type': 'application/json' }, 16 * 1024 * 1024)).status, 201)
})

test('refresh keeps layered sources, rejects external paths and deletes only managed uploads', async t => {
  const { open, dataDir } = await fixture(t)
  const { url, request } = await open()
  await request('assets/sources')
  const path = join(dataDir, '..', 'portable.jar')
  await writeFile(path, miniJar())
  const refreshed = await request('assets/refresh', 'POST')
  const external = refreshed.sources.find(item => item.path === path)
  assert.ok(external)
  await request('assets/select', 'POST', { id: external.id })
  await request('assets/source/' + external.id, 'DELETE', undefined, 403)
  assert.ok(existsSync(path))
  for (const outside of ['//untrusted/share/pack.jar', join(tmpdir(), 'outside.jar')]) {
    await request('assets/select', 'POST', { path: outside }, 400)
  }
  const upload = await fetch(url + '/api/assets/select', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'overlay.zip' },
    body: miniJar()
  })
  const { data } = await upload.json()
  assert.ok(data.overlayId)
  assert.equal((await request('assets/refresh', 'POST')).activeId, data.activeId)
  const remaining = await request('assets/source/' + data.overlayId, 'DELETE')
  assert.equal(remaining.activeId, external.id)
  assert.equal(remaining.overlayId, null)
  assert.deepEqual(await readdir(join(dataDir, 'packs')), [])
  await request('assets/resolve', 'POST', { states: Array(2501).fill({ key: 'a', block: 'water' }) }, 400)
})

test('independent Node processes serialize writes, reclaim dead owners and flush queued changes', async t => {
  const { dataDir } = await fixture(t)
  await mkdir(dataDir)
  const lock = join(dataDir, 'blueprints.json.lock')
  await writeFile(lock, JSON.stringify({ pid: 2147483646, timestamp: 1 }))
  const store = createBlueprintStore(dataDir)
  assert.equal((await store.listBlueprints())[0].author, '方块工坊')
  const child = `
    import { createBlueprintStore } from '${new URL('../src/store.mjs', import.meta.url).href}'
    const store = createBlueprintStore(process.argv[1])
    for (let i = 0; i < 5; i++) store.createBlueprint({ name: process.pid + '-' + i, voxels: [] })
    await store.flush()
    process.exit(0)
  `
  await Promise.all(Array.from({ length: 3 }, () =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', child, dataDir], { windowsHide: true })))
  assert.equal((await store.listBlueprints()).length, 16)
  assert.deepEqual(await readdir(dataDir), ['blueprints.json'])
})

test('asset resolution rejects cumulative model expansion above 40000 elements', async t => {
  const { dataDir } = await fixture(t)
  const manager = createAssetManager({ dataDir })
  const bytes = miniJar({
    'blockstates/large.json': { variants: { '': { model: 'block/large' } } },
    'models/block/large.json': { elements: Array(20001).fill({
      from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: 'block/stone' } }
    }) }
  })
  manager.loadUploadedPack('large.jar', bytes)
  assert.throws(() => manager.resolveStates([{ key: 'a', block: 'large' }, { key: 'b', block: 'large' }]), /40000/)
})

test('portable library archives and reopens full-size walls without overwriting names', async t => {
  const root = await mkdtemp(join(tmpdir(),'bf-library-'))
  const app = createServer({dataDir:join(root,'data'),port:0})
  t.after(async()=>{await app.close(); await rm(root,{recursive:true,force:true})})
  const {port}=await app.start()
  const base='http://127.0.0.1:'+port
  const post = async (path,body) => {
    const res=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    const json=await res.json()
    assert.ok(res.ok,JSON.stringify(json.error))
    return json.data
  }
  const voxels=box(512,512,1,'stone')
  const input={name:'我的城堡',voxels,archive:true,sandbox:{x:512,y:512,z:8}}
  await post('/api/blueprints',input)
  const file=await post('/api/export/litematic',input)
  assert.equal(file.filename,'我的城堡.litematic')
  const other=await post('/api/export/litematic',{...input,voxels:sample})
  assert.equal(other.filename,'我的城堡 (2).litematic')
  const bytes=await readFile(join(root,'蓝图库',file.filename))
  assert.equal(decodeLitematic(bytes).totalBlocks,262144)
  const result=await (await fetch(base+'/api/projections/'+encodeURIComponent(file.filename))).json()
  assert.equal(result.data.totalBlocks,262144)
  assert.equal((await (await fetch(base+'/api/projections')).json()).data.length,2)
})
