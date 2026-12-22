import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import { encodeNBT, encodeLitematic, decodeLitematic, generateMcfunction } from '../src/exporters.mjs'
import { createBlueprintStore, normalizeEntities, normalizeTileEntities } from '../src/store.mjs'
import { resolveBlockStateModel, resolveBlockIconPath, resolveBlockItemModel } from '../src/mc-assets.mjs'
import { createServer } from '../src/server.mjs'

const point = (x, y = 0, z = 0) => ({ x, y, z })
const list = (elemType, ...items) => [9, { elemType, items }]
const stack = (id, count, slot = 0) => ({ id, count, slot })
const rawStack = { Slot: [1, 0], id: [8, 'minecraft:iron_ore'], Count: [1, 37],
  tag: [10, { display: [10, { Name: [8, '{"text":"矿石","color":"gold"}'] }] }] }
const extra = {
  Age: [2, -123], Seed: [4, '-9223372036854775808'], Data: [7, [-128, 0, 127]],
  UUID: [11, [-2147483648, -1, 0, 2147483647]], Times: [12, ['-1', '9223372036854775807']],
  nested: list(9, { elemType: 0, items: [] }, { elemType: 6, items: [0.125] })
}

function smelter() {
  const voxels = ['furnace', 'hopper', 'chest', 'oak_sign'].map((block, x) => ({ ...point(x), block }))
  for (let level = 0; level <= 8; level++) {
    voxels.push({ ...point(level, 0, 1), block: 'water', properties: { level: String(level) } })
  }
  voxels.push({ ...point(4, 1), block: 'oak_slab', properties: { waterlogged: 'true', type: 'bottom' } })
  return {
    name: '熔炉组', voxels,
    tileEntities: [
      { ...point(0), id: 'furnace', nbt: { Items: list(10, rawStack), BurnTime: [2, 200] } },
      { ...point(1), id: 'hopper', items: [stack('coal', 56, 3)] },
      { ...point(2), id: 'chest', items: [stack('iron_ingot', 64)], customName: '原料箱' },
      { ...point(3), id: 'sign', signText: ['熔炉', '燃料', '', '', '背面'] }
    ],
    entities: [
      { ...point(1.5, 2.0625, 0.5), id: 'hopper_minecart', yaw: 90, pitch: -5,
        customName: '燃料矿车', items: [stack('coal', 64)] },
      { ...point(2.5), id: 'chest_minecart', items: [stack('iron_ore', 32)] },
      { ...point(3.5), id: 'armor_stand', armorStand: { showArms: true, pose: { Head: [1, 2.5, -3] } },
        items: [stack('golden_helmet', 1, 'head'), stack('stick', 1, 'mainhand')] }
    ]
  }
}

test('smelter round trip through HTTP import, save, partial update, restart and both exports', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'forge-entities-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const app = createServer({ dataDir, port: 0 })
  const { port } = await app.start()
  t.after(() => app.close())
  async function request(path, input, method = 'POST') {
    const response = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    })
    assert.ok(response.ok, path + ' ' + response.status)
    return path === 'export/litematic' ? Buffer.from(await response.arrayBuffer()) : (await response.json()).data
  }
  const first = await request('import/litematic', { base64: encodeLitematic(smelter()).toString('base64') })
  assert.equal(first.entityCount, 3)
  assert.equal(first.tileEntityCount, 4)
  assert.deepEqual(first.tileEntities[0].items, [{ ...stack('iron_ore', 37), customName: '矿石' }])
  assert.equal(first.tileEntities[1].nbt.Items[1].items[0].count[0], 3)
  assert.equal(first.tileEntities[2].customName, '原料箱')
  assert.deepEqual(first.tileEntities[3].signText, ['熔炉', '燃料', '背面'])
  assert.deepEqual(first.voxels.filter(cell => cell.block === 'water').map(cell => cell.properties.level),
    ['0', '1', '2', '3', '4', '5', '6', '7', '8'])
  assert.equal(first.voxels.find(cell => cell.block === 'oak_slab').properties.waterlogged, 'true')
  const saved = await request('blueprints', first)
  await request('blueprints/' + saved.id, { author: '建造者' }, 'PUT')
  const restarted = createBlueprintStore(dataDir)
  const loaded = await restarted.getBlueprint(saved.id)
  const summary = (await restarted.listBlueprints()).find(item => item.id === saved.id)
  assert.deepEqual([summary.entityCount, summary.tileEntityCount], [3, 4])
  assert.equal(summary.entities, undefined)
  const second = decodeLitematic(await request('export/litematic', loaded))
  assert.deepEqual(second, { ...first, author: '建造者' })
  assert.match((await request('export/mcfunction', loaded)).content, /summon minecraft:hopper_minecart/)
})

test('new carts, armor stand and frame encode typed positions, equipment and flags', () => {
  const input = smelter()
  input.entities.push({ ...point(0), id: 'glow_item_frame', items: [stack('map', 1, 'item')] })
  const [cart, chest, stand, frame] = decodeLitematic(encodeLitematic(input)).entities
  assert.deepEqual(cart.nbt.Pos, list(6, 1.5, 2.0625, 0.5))
  assert.deepEqual(cart.nbt.Motion, list(6, 0, 0, 0))
  assert.deepEqual(cart.nbt.Rotation, list(5, 90, -5))
  assert.deepEqual(cart.nbt.Enabled, [1, 1])
  assert.deepEqual(cart.nbt.OnGround, [1, 1])
  assert.equal(cart.customName, '燃料矿车')
  assert.deepEqual(cart.nbt.Items, list(10, { Slot: [1, 0], id: [8, 'minecraft:coal'], count: [3, 64] }))
  assert.equal(chest.items[0].id, 'iron_ore')
  assert.equal(stand.nbt.ArmorItems[1].items.length, 4)
  assert.equal(stand.nbt.HandItems[1].items.length, 2)
  assert.deepEqual(stand.nbt.Pose[1].Head, list(5, 1, 2.5, -3))
  assert.equal(stand.armorStand.showArms, true)
  assert.deepEqual(stand.items.map(item => item.slot), ['head', 'mainhand'])
  assert.deepEqual(frame.nbt.Facing, [1, 3])
  assert.equal(frame.items[0].slot, 'item')
})

test('negative region size, inferred tile ID, outlying entity and typed NBT edits', () => {
  const vector = (x, y, z) => [10, { x: [3, x], y: [3, y], z: [3, z] }]
  const region = {
    Position: vector(7, 9, 12), Size: vector(-3, -1, -1),
    BlockStatePalette: [9, [{ Name: [8, 'minecraft:air'] }, { Name: [8, 'minecraft:chest'] }]],
    BlockStates: [12, [17n]], TileEntities: [9, [{ ...vector(2, 0, 0)[1], Items: list(10, rawStack) }]],
    Entities: [9, [{ id: [8, 'mod:cart'], Pos: list(6, -3.25, 1, 2.5), ...extra }]]
  }
  const input = decodeLitematic(encodeNBT({ Version: [3, 6], Regions: [10, { Main: [10, region] }] }))
  const [tile] = input.tileEntities
  assert.equal(tile.id, 'chest')
  assert.equal(tile.x, 1)
  // Litematica stores Entities relative to region.Position (7), while BlockStates/TileEntities use min corner (5).
  assert.equal(input.entities[0].x, -2.25)
  tile.items[0].count = 8
  input.entities[0].yaw = 135
  input.entities[0].z = 4.75
  const snapshot = structuredClone(input)
  const result = decodeLitematic(encodeLitematic(input))
  assert.deepEqual(input, snapshot)
  assert.equal(result.entities[0].id, 'mod:cart')
  assert.deepEqual(result.entities[0].nbt.Pos, list(6, -1.25, 1, 4.75))
  assert.deepEqual(result.entities[0].nbt.Rotation, list(5, 135, 0))
  for (const [name, tag] of Object.entries(extra)) assert.deepEqual(result.entities[0].nbt[name], tag)
  assert.deepEqual(result.tileEntities[0].nbt.Items, list(10, { ...rawStack, Count: [1, 8] }))
})

test('entity-only bounds and modern equipment retain custom components after edits', () => {
  const helmet = { id: [8, 'minecraft:iron_helmet'], count: [3, 1],
    components: [10, { 'minecraft:custom_name': [10, { text: [8, '头盔'] }], 'mod:info': [10, extra] }] }
  const input = { voxels: [], entities: [{ ...point(-3.5, 10.25, 8.5), id: 'armor_stand',
    nbt: { equipment: [10, { head: [10, helmet] }] } }] }
  const first = decodeLitematic(encodeLitematic(input))
  assert.deepEqual(first.entities[0].items, [{ ...stack('iron_helmet', 1, 'head'), customName: '头盔' }])
  assert.equal(first.entities[0].y, 0.25)
  first.entities[0].items.push(stack('shield', 1, 'offhand'))
  const entity = decodeLitematic(encodeLitematic(first)).entities[0]
  assert.deepEqual(entity.nbt.equipment[1].head, [10, helmet])
  assert.equal(entity.nbt.equipment[1].offhand[1].id[1], 'minecraft:shield')
})

test('single-stack tiles, legacy sign and escaped SNBT commands', () => {
  const input = smelter()
  const command = 'say "hello" \\ test\nkill @a'
  input.tileEntities.push({ ...point(5), id: 'command_block', command },
    { ...point(6), id: 'sign', nbt: { Text1: [8, '{"text":"旧版"}'], Text2: [8, '文字'] } })
  for (const id of ['jukebox', 'lectern', 'decorated_pot']) {
    input.tileEntities.push({ ...point(7), id, items: [stack('stone', 1)] })
  }
  const tiles = decodeLitematic(encodeLitematic(input)).tileEntities
  assert.deepEqual(tiles[5].signText, ['旧版', '文字'])
  for (const tile of tiles.slice(6)) assert.equal(tile.items[0].id, 'stone')
  input.entities[0].x = 1.123456
  const result = generateMcfunction({ ...input, originX: -2 })
  assert.match(result.content, /data merge block ~-2 ~0 ~0 .*count:37,components:.*minecraft:custom_name/)
  assert.deepEqual(input.tileEntities[0].nbt.Items[1].items[0].Count, [1, 37])
  assert.match(result.content, /data merge block ~-1 ~0 ~0 \{Items:\[\{id:"minecraft:coal",Slot:3b,count:56\}\]\}/)
  assert.ok(result.content.includes(String.raw`Command:"say \"hello\" \\ test kill @a"`))
  assert.match(result.content, /summon minecraft:hopper_minecart ~-0.8765 ~2.0625 ~0.5 .*Rotation:\[90f,-5f\]/)
  assert.match(result.content, /summon minecraft:armor_stand .*ArmorItems:.*ShowArms:1b/)
  assert.equal(result.content.trim().split('\n').length, result.commandCount + 2)
})

test('fluid heights, texture fallback, waterlogging and inventory sprite paths', () => {
  const ids = ['minecart', 'hopper_minecart', 'chest_minecart', 'furnace_minecart', 'tnt_minecart',
    'armor_stand', 'coal', 'iron_ingot', 'redstone']
  const entries = new Set(ids.map(id => 'assets/minecraft/textures/item/' + id + '.png'))
  entries.add('assets/minecraft/textures/block/water_flow.png')
  const archive = { entries, readEntry: () => null }
  for (const id of ids) assert.equal(resolveBlockIconPath(archive, id), 'item/' + id)
  for (const fluid of ['water', 'lava']) {
    for (let level = 0; level <= 15; level++) {
      const model = resolveBlockStateModel(archive, fluid, { level: String(level) })
      assert.equal(model.fluid, fluid)
      assert.equal(model.fluidLevel, level)
      const box = model.parts[0].elements[0]
      assert.equal(box.to[1], [14, 12, 11, 9, 7, 5, 4, 2][level] ?? 16)
      assert.equal(box.faces.up.texture, 'block/' + fluid + (level && fluid === 'water' ? '_flow' : '_still'))
    }
  }
  assert.equal(resolveBlockStateModel(archive, 'oak_slab', { waterlogged: 'true' }).waterlogged, true)
})

test('item select applies the seasonal filter only to string conditions', () => {
  const files = new Map([
    ['assets/minecraft/items/sample.json', { model: { type: 'select', cases: [
      { when: 'christmas', model: { type: 'model', model: 'item/holiday' } },
      { when: ['christmas', 'normal'], model: { type: 'model', model: 'item/regular' } }
    ] } }],
    ['assets/minecraft/models/item/holiday.json', { parent: 'item/generated', textures: { layer0: 'item/holiday' } }],
    ['assets/minecraft/models/item/regular.json', { parent: 'item/generated', textures: { layer0: 'item/regular' } }]
  ])
  const archive = { entries: new Set(files.keys()),
    readEntry: name => files.has(name) ? Buffer.from(JSON.stringify(files.get(name))) : null }
  assert.equal(resolveBlockItemModel(archive, 'sample')?.texture, 'item/regular')
})

test('fluid ticks use typed region-local coordinates for all levels and waterlogged blocks', () => {
  const voxels = [{ ...point(-8, 7, -3), block: 'stone' }]
  const ticks = []
  function add(block, properties, fluid, x, y, z) {
    voxels.push({ ...point(x - 8, y + 7, z - 3), block, properties })
    ticks.push({ Fluid: [8, 'minecraft:' + fluid], Priority: [3, 0], SubTick: [4, 0], Time: [3, 1],
      x: [3, x], y: [3, y], z: [3, z] })
  }
  for (let level = 0; level <= 15; level++) {
    add('water', { level: String(level) }, 'water', level, 1, 2)
    add('lava', { level: String(level) }, 'lava', level, 3, 4)
  }
  add('oak_slab', { waterlogged: 'true' }, 'water', 1, 2, 3)
  const raw = gunzipSync(encodeLitematic({ voxels }))
  // Strip the unnamed root compound header and its terminating END tag.
  const expected = encodeNBT({ PendingFluidTicks: [9, ticks] }).subarray(3, -1)
  assert.ok(raw.includes(expected))
})

test('frames infer missing Rotation and update facing, attachment and motion after edits', () => {
  const vector = { x: [3, 0], y: [3, 0], z: [3, 0] }
  const anchors = { TileX: [3, 8], TileY: [3, 9], TileZ: [3, 10] }
  const region = {
    Position: [10, vector], Size: [10, { x: [3, 1], y: [3, 1], z: [3, 1] }],
    BlockStatePalette: [9, [{ Name: [8, 'minecraft:chest'] }]], BlockStates: [12, [0n]],
    Entities: [9, [2, 3, 4, 5].map(facing => ({
      id: [8, facing % 2 ? 'minecraft:item_frame' : 'minecraft:glow_item_frame'],
      Pos: list(6, 0, 0, 0), Facing: [1, facing], ...anchors
    }))]
  }
  const input = decodeLitematic(encodeNBT({ Version: [3, 6], Regions: [10, { Main: [10, region] }] }))
  assert.deepEqual(input.entities.map(entry => entry.yaw), [180, 0, 90, -90])
  Object.assign(input.entities[0], point(-1.25, 4.75, 3.5), { yaw: -90 })
  input.entities.push({ id: 'minecart', ...point(0), yaw: 45,
    nbt: { Rotation: list(5, -45, 0), Motion: list(6, 2, 0.5, 3) } })
  input.tileEntities.push({ id: 'chest', ...point(0), nbt: anchors })
  const { entities, tileEntities } = decodeLitematic(encodeLitematic(input))
  const frame = entities[0].nbt
  assert.deepEqual(frame.Facing, [1, 5])
  assert.deepEqual([frame.TileX, frame.TileY, frame.TileZ], [[3, -2], [3, 4], [3, 3]])
  assert.deepEqual(entities.at(-1).nbt.Motion, list(6, -3, 0.5, 2))
  for (const key of Object.keys(anchors)) assert.equal(tileEntities[0].nbt[key], undefined)
})

test('frames anchor flush against backing block for all 6 facings and preserve up/down on round trip', () => {
  const normals = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
  const anchors = { TileX: [3, 4], TileY: [3, 5], TileZ: [3, 6] }
  // Place stone at local (0,0,0) and (2,0,4) -> bounds x=0..2, y=0..0, z=0..4 (centerX=1, minY=0, centerZ=2).
  // volume = 3*4*5 = 60, 2 bits/entry -> index 0 (0,0,0) and index 14 (2,0,4) = 1n | (1n << 28n).
  const region = {
    Position: [10, { x: [3, 2], y: [3, 3], z: [3, 4] }],
    Size: [10, { x: [3, -3], y: [3, -4], z: [3, -5] }],
    BlockStatePalette: [9, [{ Name: [8, 'minecraft:air'] }, { Name: [8, 'minecraft:stone'] }]],
    BlockStates: [12, [1n | (1n << 28n), 0n]],
    Entities: [9, normals.map((_, facing) => ({
      id: [8, facing % 2 ? 'minecraft:item_frame' : 'minecraft:glow_item_frame'],
      Pos: list(6, 99, 99, 99), Facing: [1, facing], ...anchors
    }))]
  }
  const decoded = decodeLitematic(encodeNBT({ Version: [3, 6], Regions: [10, { Main: [10, region] }] }))
  // min corner = (0, 0, 0), centerX = floor((0 + 2)/2) = 1, min.y = 0, centerZ = floor((0 + 4)/2) = 2
  // Position + Tile - shift = (2+4-1, 3+5-0, 4+6-2) = (5, 8, 8)
  normals.forEach((normal, facing) => {
    const ent = decoded.entities[facing]
    assert.equal(ent.x, 5 + 0.5 - normal[0] * 0.46875)
    assert.equal(ent.y, 8 + 0.5 - normal[1] * 0.46875)
    assert.equal(ent.z, 8 + 0.5 - normal[2] * 0.46875)
  })
  assert.deepEqual(decoded.entities.map(e => [e.yaw, e.pitch]),
    [[0, 90], [0, -90], [180, 0], [0, 0], [90, 0], [-90, 0]])
  const roundTripped = decodeLitematic(encodeLitematic(decoded))
  assert.deepEqual(roundTripped.entities.map(e => e.nbt.Facing[1]), [0, 1, 2, 3, 4, 5])
})

const fixtureFolder = process.env.BLOCKFORGE_TEST_SCHEMATICS || ''
test('real negative-size schematics align minecarts, boats and item frames to blocks',
  { skip: !existsSync(fixtureFolder) }, () => {
    const folder = fixtureFolder
    const normals = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
    let carts = 0, boats = 0, frames = 0
    for (const file of readdirSync(folder).filter(f => f.endsWith('.litematic'))) {
      const data = decodeLitematic(readFileSync(join(folder, file)))
      const blocks = new Map(data.voxels.map(v => [[v.x, v.y, v.z].join(','), v.block]))
      for (const e of data.entities) {
        const bx = Math.floor(e.x), by = Math.floor(e.y), bz = Math.floor(e.z)
        if (e.id === 'item_frame' || e.id === 'glow_item_frame') {
          frames++
          const n = normals[e.nbt.Facing?.[1]]
          const backKey = [bx - n[0], by - n[1], bz - n[2]].join(',')
          assert.ok(blocks.has(backKey), `${file} ${e.id} missing backing block at ${backKey}`)
          // Verify frame center sits 1/32 block from the backing block face (not 0.5 blocks away)
          const axis = n.findIndex(v => v !== 0)
          const expected = [bx, by, bz][axis] + 0.5 - n[axis] * 0.46875
          assert.ok(Math.abs([e.x, e.y, e.z][axis] - expected) < 1e-6, `${file} ${e.id} offset mismatch`)
        } else if (file.includes('沼泽刷怪塔') && e.id.includes('minecart')) {
          carts++
          assert.match(blocks.get([bx, by, bz].join(',')) ?? '', /rail/, `${file} cart not on rail`)
        } else if (file.includes('猪人塔猪灵交易一体机') && e.id.includes('minecart')) {
          carts++
          assert.match(blocks.get([bx, by, bz].join(',')) ?? '', /rail/, `${file} cart not on rail`)
        } else if (file.includes('抗卸载TNT弹射树场') && e.id.includes('boat')) {
          boats++
          assert.equal(blocks.get([bx, by - 1, bz].join(',')), 'piston_head', `${file} boat not on piston_head`)
        }
      }
    }
    assert.ok(frames >= 35, `expected >= 35 frames, got ${frames}`)
    assert.ok(carts >= 60, `expected >= 60 carts, got ${carts}`)
    assert.equal(boats, 2)
  })

test('store persists showName, valid pose parts, equipment and numeric container slots', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'forge-equipment-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const tile = { id: 'chest', ...point(0), items: [stack('coal', 3, '26')] }
  const input = { name: '装备', voxels: [{ ...point(0), block: 'chest' }], tileEntities: [tile],
    entities: [{ ...point(0), id: 'armor_stand', items: [stack('stick', 1, 'mainhand')],
      armorStand: { showName: true, pose: { Head: [1, 2, 3], Tail: [4, 5, 6] } },
      equipment: { head: { id: 'iron_helmet', count: 1 }, offhand: { id: 'shield' } } }] }
  const saved = await createBlueprintStore(dataDir).createBlueprint(input)
  const loaded = await createBlueprintStore(dataDir).getBlueprint(saved.id)
  const [stand] = loaded.entities
  assert.deepEqual(stand.armorStand, { showName: true, pose: { Head: [1, 2, 3] } })
  assert.deepEqual(stand.items, [stack('stick', 1, 'mainhand'), stack('iron_helmet', 1, 'head'), stack('shield', 1, 'offhand')])
  assert.equal(loaded.tileEntities[0].items[0].slot, 26)
  const result = decodeLitematic(encodeLitematic(input))
  assert.deepEqual(result.entities[0].nbt.CustomNameVisible, [1, 1])
  assert.deepEqual(result.tileEntities[0].nbt.Items[1].items[0].Slot, [1, 26])
  assert.throws(() => normalizeTileEntities([{ ...tile, items: [stack('coal', 1, 'head')] }]), { status: 400 })
})

test('litematic HTTP export rejects non-string download names with 400', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'forge-name-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const app = createServer({ dataDir, port: 0 })
  const { port } = await app.start()
  t.after(() => app.close())
  for (const name of [null, 42, {}, []]) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/export/litematic', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, voxels: [] })
    })
    assert.equal(response.status, 400)
  }
})

test('reject invalid entity coordinates, IDs, tag payloads and excessive entries', () => {
  const cart = { ...point(0), id: 'minecart' }
  for (const change of [{ x: Infinity }, { id: 'minecart\nsay bad' }, { yaw: NaN },
    { nbt: { tag: [4, 2 ** 54] } }, { nbt: { tag: [9, { elemType: 0, items: [1] }] } }]) {
    assert.throws(() => normalizeEntities([{ ...cart, ...change }]), { status: 400 })
  }
  assert.throws(() => normalizeEntities(Array(4001).fill(cart)), { status: 400 })
  assert.throws(() => normalizeTileEntities(Array(10001).fill(cart)), { status: 400 })
  assert.throws(() => normalizeTileEntities([{ ...cart, y: 1.5 }]), { status: 400 })
})
