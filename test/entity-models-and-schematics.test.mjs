import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAssetManager, decodePngRgba, discoverMinecraftJars, openZipArchive, resolveBlockStateModel } from '../src/mc-assets.mjs'
import { resolveEntityModel } from '../src/mc-entity-models.mjs'
import { buildSpecialEntityModel } from '../src/mc-icon-renderer.mjs'
import { decodeLitematic } from '../src/exporters.mjs'
import { createServer } from '../src/server.mjs'
import { VoxelWorldEngine, buildStateKey } from '../public/engine/voxel-renderer.js'

const folder = process.env.BLOCKFORGE_TEST_SCHEMATICS || ''
const sources = discoverMinecraftJars().filter(source => source.kind === 'client')
const path = process.env.MINECRAFT_JAR || sources.find(s => /^26\.3/.test(s.name))?.path || sources[0]?.path
const jar = path && existsSync(path) ? openZipArchive(path) : null
const entity = (id, options = {}) => resolveEntityModel(jar, { id, ...options })
const block = (id, properties) => resolveBlockStateModel(jar, id, properties)
const faces = model => model.parts.flatMap(p => p.elements.flatMap(el => Object.values(el.faces)))
const textures = model => new Set(faces(model).map(face => face.texture))

function verify(model, label) {
  assert.ok(model?.parts.length, label + ' has no geometry')
  for (const p of model.parts) {
    assert.ok(p.elements.length, label)
    for (const el of p.elements) {
      assert.ok([...el.from, ...el.to].every(Number.isFinite), label)
      assert.ok(Object.keys(el.faces).length, label)
      for (const face of Object.values(el.faces)) {
        assert.ok(face.uv.length === 4 && face.uv.every(Number.isFinite), label)
        if (jar) assert.ok(jar.entries.has('assets/minecraft/textures/' + face.texture + '.png'),
          label + ' missing ' + face.texture)
      }
    }
  }
}

test('five minecart panels, real payload geometry and custom display offset', () => {
  const cart = entity('minecart')
  verify(cart, 'minecart')
  assert.equal(cart.parts.length, 5)
  assert.equal(faces(cart).length, 30)
  assert.deepEqual(cart.parts[0].elements[0].faces.south.uv, [0.5, 6, 5.5, 14])
  assert.deepEqual(cart.bounds.map(v => Math.round(v * 16) || 0), [-10, 1, -8, 10, 11, 8])
  for (const id of ['hopper', 'chest', 'furnace', 'tnt', 'command_block', 'spawner']) {
    const m = entity(id + '_minecart')
    verify(m, id)
    const payload = m.parts.slice(5)
    assert.ok(payload.length)
    assert.deepEqual(payload[0].scale, [0.75, 0.75, 0.75])
    if (jar) {
      const original = block(id, { facing: id === 'hopper' ? 'down' : 'north', type: 'single', lit: 'false' })
      assert.deepEqual(textures({ parts: payload }), textures(original))
      assert.equal(payload[0].elements.length, original.parts[0].elements.length)
    }
  }
  const custom = entity('hopper_minecart', { nbt: { CustomDisplayTile: [1, 1], DisplayOffset: [3, 10],
    DisplayState: [10, { Name: [8, 'minecraft:gold_block'] }] } })
  assert.equal(custom.parts[5].offset[1], 13.5)
  assert.ok(textures(custom).has('block/gold_block'))
})

test('minecart and boat paddle rendered extents match vanilla origins', () => {
  const cart = mesh({ id: 'minecart', x: 0, y: 0, z: 0 })
  closeVector(extent(cart.vertices), [-0.625, 0.0625, -0.5, 0.625, 0.6875, 0.5])
  for (const [id, y0, y1, x0, x1, z0, z1, raft] of [
    ['oak_boat', -0.0181, 0.8863, -1.4204, 1.4204, -1, 1, false],
    ['bamboo_raft', -0.0806, 0.8238, -1.4204, 1.4204, -0.875, 0.875, true]
  ]) {
    const { model, vertices } = mesh({ id, x: 0, y: 0, z: 0 })
    closeVector(extent(vertices), [x0, y0, z0, x1, y1, z1], 2e-4)
    closeVector(model.bounds, [x0, y0, z0, x1, y1, z1], 2e-4)
    const left = model.parts.find(p => p.name === 'left_paddle')
    const right = model.parts.find(p => p.name === 'right_paddle')
    assert.deepEqual(left.offset, [9, raft ? 10 : 11, 3])
    assert.deepEqual(right.offset, [-9, raft ? 10 : 11, 3])
  }
})

test('boat and chest variants, bamboo rafts and legacy Type', () => {
  for (const wood of ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak', 'bamboo']) {
    for (const chest of [true, false]) {
      const kind = chest ? 'chest_boat' : 'boat'
      const id = wood + '_' + (wood === 'bamboo' ? kind.replace('boat', 'raft') : kind)
      const m = entity(id)
      verify(m, id)
      assert.equal(m.parts.filter(p => p.name.endsWith('paddle')).length, 2)
      assert.equal(m.parts.some(p => p.name.startsWith('chest')), chest)
      assert.deepEqual(textures(m), textures(entity(kind, { nbt: { Type: [8, wood] } })))
      assert.ok(textures(m).has('entity/' + kind + '/' + wood))
      const left = m.parts.find(p => p.name === 'left_paddle')
      const right = m.parts.find(p => p.name === 'right_paddle')
      assert.deepEqual(left.offset, [9, wood === 'bamboo' ? 10 : 11, 3])
      assert.deepEqual(right.offset, [-9, wood === 'bamboo' ? 10 : 11, 3])
      const boxOf = el => [el.from, el.to]
      const [ls, lb] = left.elements.map(boxOf), [rs, rb] = right.elements.map(boxOf)
      assert.deepEqual(ls, [[-5, -2, -1], [13, 0, 1]])
      assert.deepEqual(rs, [[-5, -2, -1], [13, 0, 1]])
      closeVector([lb[0][0], lb[0][1], lb[0][2]], [8, -3, -1.001])
      closeVector([lb[1][0], lb[1][1], lb[1][2]], [15, 3, -0.001])
      closeVector([rb[0][0], rb[0][1], rb[0][2]], [8, -3, 0.001])
      closeVector([rb[1][0], rb[1][1], rb[1][2]], [15, 3, 1.001])
      assert.deepEqual(left.rotation, [8.9678, -6.8207, -36.9645])
      assert.deepEqual(right.rotation, [171.0322, -6.8207, -143.0355])
    }
  }
})

test('armor stand joints, equipment, scale and invisibility', () => {
  const pose = { Head: [5, 10, 15], RightArm: [25, -30, 40] }
  const items = ['diamond_helmet', 'iron_chestplate', 'golden_leggings', 'iron_boots', 'diamond_sword']
    .map((id, i) => ({ id, slot: ['head', 'chest', 'legs', 'feet', 'mainhand'][i] }))
  const m = entity('armor_stand', { armorStand: { small: true, showArms: true, noBasePlate: true, pose }, items })
  verify(m, 'equipped stand')
  assert.ok(m.parts.every(p => p.scale[0] === 0.5 && p.name !== 'base_plate'))
  for (const name of ['right_arm', 'mainhand', 'chest:RightArm']) {
    assert.deepEqual(m.parts.find(p => p.name === name).rotation, pose.RightArm)
  }
  assert.deepEqual(m.parts.find(p => p.name === 'head:Head').rotation, pose.Head)
  assert.ok(entity('armor_stand').parts.some(p => p.name === 'base_plate'))
  assert.ok(!entity('armor_stand').parts.some(p => p.name === 'right_arm' || p.name === 'left_arm'))

  const defaultStand = entity('armor_stand', { armorStand: { showArms: true } })
  assert.deepEqual(defaultStand.parts.find(p => p.name === 'head').rotation, [0, 0, 0])
  assert.deepEqual(defaultStand.parts.find(p => p.name === 'right_arm').rotation, [-15, 0, 10])
  assert.deepEqual(defaultStand.parts.find(p => p.name === 'left_arm').rotation, [-10, 0, -10])
  assert.deepEqual(defaultStand.parts.find(p => p.name === 'right_leg').rotation, [1, 0, 1])
  assert.deepEqual(defaultStand.parts.find(p => p.name === 'left_leg').rotation, [-1, 0, -1])

  const zeroPose = Object.fromEntries(['Head', 'Body', 'RightArm', 'LeftArm', 'RightLeg', 'LeftLeg']
    .map(joint => [joint, [0, 0, 0]]))
  const zero = entity('armor_stand', { armorStand: { showArms: true, pose: zeroPose } })
  for (const name of ['head', 'body', 'right_arm', 'left_arm', 'right_leg', 'left_leg']) {
    assert.deepEqual(zero.parts.find(p => p.name === name).rotation, [0, 0, 0], name)
  }

  const typedPose = entity('armor_stand', {
    armorStand: { showArms: true },
    nbt: { Pose: [10, { RightArm: [9, { elemType: 5, items: [10, [5, 20], [5, -30]] }] }] }
  })
  assert.deepEqual(typedPose.parts.find(p => p.name === 'right_arm').rotation, [10, 20, -30])

  for (const slot of ['mainhand', 'offhand']) {
    const held = entity('armor_stand', { items: [{ id: 'iron_helmet', slot }] })
    const hand = held.parts.find(p => p.name === slot)
    assert.ok(hand && textures({ parts: [hand] }).has('item/iron_helmet'))
  }
  const hidden = entity('armor_stand', { items, nbt: { Invisible: [1, 1] } })
  assert.ok(hidden.parts.length && ![...textures(hidden)].some(t => t.includes('armorstand')))
})

test('six frame normals, eight rotations, invisible frames and dropped items', () => {
  const normals = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
  const items = [{ id: 'diamond_sword', slot: 'item' }]
  for (const [facing, normal] of normals.entries()) {
    const rotations = new Set()
    for (let itemRotation = 0; itemRotation < 8; itemRotation++) {
      const m = entity('glow_item_frame', { facing, itemRotation, items })
      verify(m, 'frame ' + facing)
      assert.ok(m.ignoreEntityYaw && m.parts.every(p => p.emissive))
      assert.deepEqual(m.parts.at(-1).offset.map(Math.sign), normal)
      rotations.add(m.parts.at(-1).rotation.join())
      if (jar) assert.equal(m.parts[0].elements.length, 5)
    }
    assert.equal(rotations.size, 8)
  }
  const hidden = entity('item_frame', { invisible: true, items })
  assert.deepEqual(entity('item').bounds, [0, 0, 0, 0, 0, 0])
  assert.deepEqual(hidden.parts[0].scale, [0.5, 0.5, 0.5])
  assert.equal(hidden.parts.length, 1)
  assert.ok(textures(hidden).has('item/diamond_sword'))
  for (const id of ['redstone', 'iron_ingot', 'poppy', 'diamond_sword']) {
    const m = entity('item', { items: [{ id }] })
    verify(m, id)
    assert.deepEqual(m.parts[0].scale, [0.25, 0.25, 0.25], id)
    if (id === 'diamond_sword') assert.equal(m.bounds[4] - m.bounds[1], 0.25)
    const el = m.parts[0].elements[0]
    assert.ok(el.faces.south && el.faces.north && el.to[2] > el.from[2])
  }
  if (jar) {
    const stack = [{ id: 'redstone_block' }]
    assert.equal(entity('item', { items: stack }).parts[0].scale[0], 0.25)
    assert.equal(entity('item_frame', { items: stack }).parts.at(-1).scale[0], 0.5)
  }
})

test('paintings, knot, crystal, dynamic blocks, projectiles and orb', () => {
  for (const id of ['painting', 'leash_knot', 'end_crystal', 'tnt', 'falling_block', 'arrow', 'spectral_arrow',
    'trident', 'experience_orb']) verify(entity(id), id)
  assert.ok(textures(entity('falling_block', { displayState: { Name: 'minecraft:gold_block' } })).has('block/gold_block'))
})

test('arrow and spectral arrow match 26.3 planar geometry, UVs and launch pitch', () => {
  const expectedBounds = [-0.1590990258, -0.1590990258, -0.675, 0.1590990258, 0.1590990258, 0.225]
  for (const [id, texture] of [['arrow', 'entity/projectiles/arrow'],
    ['spectral_arrow', 'entity/projectiles/arrow_spectral']]) {
    const model = entity(id)
    assert.deepEqual(model.parts.map(p => p.name), ['cross_1', 'cross_2', 'back'], id)
    assert.equal(model.parts.reduce((count, p) => count + p.elements.length, 0), 3, id)
    assert.equal(faces(model).length, 6, id)
    assert.deepEqual(textures(model), new Set([texture]), id)
    for (let i = 0; i < expectedBounds.length; i++) {
      assert.ok(Math.abs(model.bounds[i] - expectedBounds[i]) < 1e-8, id + ' bounds[' + i + ']')
    }
    for (const [part, angle] of [['cross_1', 45], ['cross_2', 135]]) {
      const shaft = model.parts.find(p => p.name === part).elements[0]
      assert.deepEqual(shaft.from, [0, -1.8, -10.8], id + ' ' + part)
      assert.deepEqual(shaft.to, [0, 1.8, 3.6], id + ' ' + part)
      assert.deepEqual(shaft.rotation, { axis: 'z', origin: [0, 0, 0], angle }, id + ' ' + part)
      assert.deepEqual(shaft.faces.west.uv, [0, 0, 8, 2.5], id + ' ' + part + ' west')
      assert.deepEqual(shaft.faces.east.uv, [8, 0, 16, 2.5], id + ' ' + part + ' east')
    }
    const tail = model.parts.find(p => p.name === 'back').elements[0]
    assert.deepEqual(tail.from, [-1.8, -1.8, -9.9], id + ' back')
    assert.deepEqual(tail.to, [1.8, 1.8, -9.9], id + ' back')
    assert.deepEqual(tail.faces.south.uv, [2.5, 2.5, 5, 5], id + ' back south')
    assert.deepEqual(tail.faces.north.uv, [0, 2.5, 2.5, 5], id + ' back north')
    const pitched = entity(id, { pitch: 30 })
    for (const part of pitched.parts) assert.deepEqual(part.rotation, [30, 0, 0], id + ' ' + part.name)
  }
  assert.equal(entity('trident', { pitch: 30 }).parts[0].rotation[0], 120)
})

test('banner dyes, wall placement, skulls, legacy bed, fluid and render passes', () => {
  const colors = 'white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black'
  const tints = new Set()
  for (const color of colors.split(' ')) {
    const standing = block(color + '_banner', { rotation: '1' })
    const wall = block(color + '_wall_banner', { facing: 'east' })
    verify(standing, color)
    verify(wall, color)
    assert.equal(standing.parts[0].elements.length, 3)
    assert.equal(wall.parts[0].elements.length, 2)
    assert.equal(wall.parts[0].rotY, 90)
    tints.add(wall.parts[0].elements.at(-1).faces.north.tint.join())
  }
  assert.equal(tints.size, 16)
  for (const id of ['skeleton_skull', 'wither_skeleton_wall_skull', 'creeper_head', 'player_head',
    'zombie_wall_head', 'dragon_head', 'piglin_wall_head']) {
    verify(block(id), id)
  }
  assert.equal(buildSpecialEntityModel('red_bed', p => p === 'entity/bed/red').elements.length, 3)
  const water = block('bubble_column')
  verify(water, 'bubble column')
  assert.deepEqual([water.fluid, water.fluidLevel, water.transparent], ['water', 0, true])
  const portal = block('nether_portal')
  assert.ok(portal.transparent && portal.emissive)
  if (!jar) return
  const surface = faces(block('water_cauldron', { level: '3' })).find(f => f.texture === 'block/water_still')
  assert.deepEqual(surface.tint, [0.24, 0.46, 0.90])
  for (const id of ['glow_lichen', 'tripwire', 'amethyst_cluster', 'campfire', 'soul_campfire', 'brewing_stand',
    'dead_fire_coral_fan', 'turtle_egg', 'sea_pickle', 'powder_snow']) {
    const m = block(id)
    verify(m, id)
    assert.equal(m.cutout, id !== 'powder_snow')
  }
  assert.equal(block('campfire', { lit: 'false' }).emissive, false)
  assert.equal(block('sea_pickle', { waterlogged: 'false' }).emissive, false)
})

test('wolf and cat collars require taming and default to red', () => {
  for (const id of ['wolf', 'cat']) {
    const collar = options => faces(entity(id, options)).find(face => face.texture.includes('collar'))
    assert.equal(collar({ nbt: { CollarColor: [1, 14] } }), undefined, id)
    assert.equal(collar({ collarColor: 0, nbt: { Tame: 0 } }), undefined, id)
    assert.equal(collar({ tamed: false, nbt: { Tame: [1, 1], CollarColor: 5 } }), undefined, id)
    const red = collar({ nbt: { Tame: [1, 1] } })
    assert.ok(Math.abs(red?.tint?.[0] - 0xb0 / 255) < 1e-6, id + ' default red')
    assert.deepEqual(collar({ nbt: { tamed: 1, CollarColor: 14 } })?.tint, red.tint, id)
    const white = collar({ tamed: true, collarColor: 0, nbt: { Tame: 0, CollarColor: 14 } })
    // 26.3 DyeColor.WHITE = 0xF9FFFE (R=0xF9); older versions used 0xE9E9E9.
    assert.ok(Math.abs(white?.tint?.[0] - 0xf9 / 255) < 1e-6, id + ' descriptor white')
  }
})

test('mob hands and recursively seated passengers', () => {
  const piglin = { id: 'piglin', items: [{ slot: 'mainhand', id: 'golden_sword' }] }
  const sword = entity('piglin', piglin).parts.find(p =>
    p.elements.some(el => Object.values(el.faces).some(face => face.texture === 'item/golden_sword')))
  assert.ok(sword?.offset[2] > 0, 'piglin mainhand sword must be in front (+Z)')
  const m = entity('oak_boat', { passengers: [piglin, { id: 'minecart', passengers: [{ id: 'zombie' }] }] })
  verify(m, 'nested')
  assert.ok(m.parts.some(p => p.name.includes('passenger:1:minecart:passenger:0:zombie')))
  assert.ok(textures(m).has('item/golden_sword'))
  assert.throws(() => resolveEntityModel(null, { id: 'minecart' }, { remaining: 4 }), /40000/)
  let deep = piglin
  for (let i = 0; i < 10; i++) deep = { id: 'boat', passengers: [deep] }
  assert.throws(() => resolveEntityModel(null, deep), /嵌套/)
})

test('asset API supports mixed, entity-only and legacy requests and rejects invalid input', async t => {
  const app = createServer({ port: 0, extraPaths: jar ? [path] : [] })
  const { port } = await app.start()
  t.after(() => app.close())
  async function post(input, status = 200) {
    const response = await fetch('http://127.0.0.1:' + port + '/api/assets/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input)
    })
    const body = await response.json()
    assert.equal(response.status, status, body.error)
    return body.data
  }
  const states = [{ key: 'water[level=0]', block: 'water' }]
  const key = JSON.stringify({ id: 'minecart' })
  const entities = [{ key, id: 'minecraft:minecart' }]
  const mixed = await post({ states, entities })
  assert.ok(mixed.models[states[0].key])
  assert.ok(mixed.entityModels[key])
  assert.ok(mixed.textures.includes('block/water_still'))
  assert.ok(mixed.textures.some(p => p.endsWith('/minecart')))
  assert.deepEqual((await post({ states })).entityModels, {})
  assert.deepEqual((await post({ entities })).models, {})
  assert.equal(entity('create:seat'), null)
  assert.equal(block('create:cogwheel'), null)
  assert.ok(entity('armor_stand', { items: [{ slot: 'mainhand', id: 'create:wrench' }] }).parts.length)
  const partial = await post({
    states: [{ key: 'gear', block: 'create:cogwheel' }, { key: 'bad', block: 'minecraft:../stone' }, ...states],
    entities: [{ id: 'create:seat' }, { id: 'item', items: 'bad' }, ...entities]
  })
  assert.deepEqual(partial.models, mixed.models)
  assert.deepEqual(partial.entityModels, mixed.entityModels)
  assert.deepEqual(partial.textures, mixed.textures)
  for (const id of ['minecraft:constructor', 'create:__proto__', 'minecraft:' + 'x'.repeat(129), 'create:../seat']) {
    await post({ states: [{ key: 'bad', block: id }] }, 400)
    await post({ entities: [{ key: 'bad', id }] }, 400)
  }
  for (const bad of [{ id: '../piglin' }, { key: '__proto__', id: 'zombie' }, { id: 'boat', boatType: '../oak' },
    { id: 'minecart', displayState: { Name: '../a' } }, { id: 'item', items: [{ id: '../item' }] },
    { id: 'boat', passengers: Array(65).fill({ id: 'pig' }) }]) await post({ entities: [bad] }, 400)
  await post({ entities: Array(4001).fill(entities[0]) }, 400)
  await post({ states: [{ key: '../a', block: 'stone' }] }, 400)
})

test('vanilla inventory icons', { skip: !jar }, () => {
  const manager = createAssetManager({ extraPaths: [path] })
  for (const id of ['zombie_spawn_egg', 'villager_spawn_egg', 'oak_boat', 'spruce_chest_boat',
    'bamboo_raft', 'bamboo_chest_raft', 'lead', 'painting']) {
    assert.equal(manager.getBlockIconPng(id)?.toString('hex', 0, 8), '89504e470d0a1a0a', id)
  }
})

test('all real schematics resolve every state and entity against the client JAR',
  { skip: !jar || !existsSync(folder) }, t => {
    const files = readdirSync(folder).filter(name => name.endsWith('.litematic'))
    assert.ok(files.length >= 14)
    const states = new Map()
    const engine = Object.create(VoxelWorldEngine.prototype)
    engine.entities = []
    const images = new Set()
    let roots = 0
    let riders = 0
    function checkEntity(input, label) {
      const model = resolveEntityModel(jar, input)
      verify(model, label)
      for (const texture of textures(model)) images.add(texture)
      const passengers = input.passengers ?? (input.nbt ?? input).Passengers?.[1]?.items ?? []
      for (const [index, passenger] of passengers.entries()) {
        riders++
        assert.ok(model.parts.some(p => p.name.startsWith('passenger:' + index + ':')), label)
        checkEntity(passenger, label + '/' + index)
      }
    }
    for (const file of files) {
      const data = decodeLitematic(readFileSync(join(folder, file)))
      for (const { block, properties } of data.voxels) {
        const key = buildStateKey(block, properties)
        states.set(key, { key, block, properties })
      }
      for (const input of data.entities) {
        engine.entities.push(input)
        roots++
        checkEntity(input, file + ' ' + input.id)
      }
    }
    assert.ok(states.size >= 775 && roots >= 159 && riders >= 2)
    const descriptors = engine.getUniqueEntityDescriptors()
    const manager = createAssetManager({ extraPaths: [path] })
    manager.selectSource(path)
    const resolved = manager.resolveStates([...states.values()], descriptors)
    assert.ok(descriptors.length > 0)
    for (const descriptor of descriptors) verify(resolved.entityModels[descriptor.key], descriptor.key)
    for (const [key, state] of states) {
      const model = resolved.models[key]
      assert.equal(model.block, state.block)
      verify(model, key)
      assert.ok(!model.parts.some(p => p.textureOnly), key)
      for (const texture of textures(model)) images.add(texture)
    }
    const visible = new Set()
    for (const texture of images) {
      assert.ok(resolved.textures.includes(texture), texture)
      const { rgba } = decodePngRgba(manager.getTexturePng(texture))
      if (rgba.some((channel, index) => index % 4 === 3 && channel > 0)) visible.add(texture)
    }
    for (const model of [...Object.values(resolved.models), ...Object.values(resolved.entityModels)]) {
      assert.ok(faces(model).some(face => visible.has(face.texture)), model.key)
    }
    t.diagnostic([files.length + ' schematics', states.size + ' states', descriptors.length + ' descriptors', roots + ' entities',
      riders + ' passengers', images.size + ' textures'].join(', '))
  })

function closeVector(actual, expected, epsilon = 0.00001) {
  assert.equal(actual.length, expected.length)
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < epsilon, actual + ' vs ' + expected))
}

// Capture the actual interleaved positions and normals at WebGL upload.
function mesh(input, rails = []) {
  const vertices = []
  const engine = Object.assign(Object.create(VoxelWorldEngine.prototype), {
    entities: [input], entityModelCache: new Map(), maxLayerY: null,
    voxels: new Map(rails.map(v => [[v.x, v.y, v.z].join(','), v])),
    _isVisibleVoxel: () => false, tileEntityMap: new Map(),
    atlasW: 16, atlasH: 16, texRectMap: { get: () => ({ x: 0, y: 0, w: 16, h: 16 }) },
    opaqueMesh: {}, cutoutMesh: {}, transMesh: {}, fluidMesh: {},
    gl: {
      bindBuffer() {},
      bufferData(target, data) {
        for (let i = 0; i < data.length; i += 17) vertices.push(Array.from(data.slice(i, i + 6)))
      }
    }
  })
  const [descriptor] = engine.getUniqueEntityDescriptors()
  const model = resolveEntityModel(jar, descriptor)
  engine.entityModelCache.set(descriptor.key, model)
  engine._rebuildMesh()
  const parts = new Map()
  let start = 0
  for (const part of model.parts) {
    const count = faces({ parts: [part] }).length * 6
    parts.set(part.name, vertices.slice(start, start + count))
    start += count
  }
  return { descriptor, model, vertices, parts, bounds: engine._entityBounds(input) }
}

function extent(vertices) {
  const coords = [0, 1, 2].map(i => vertices.map(v => v[i]))
  return [...coords.map(c => Math.min(...c)), ...coords.map(c => Math.max(...c))]
}

test('display NBT, origin, matrix order, normals and selection bounds', () => {
  const floats = items => [9, { elemType: 5, items }]
  const block_state = [10, { Name: [8, 'minecraft:stone'] }]
  const q = Math.SQRT1_2
  const decomposed = [10, {
    translation: floats([3, 4, 5]), scale: floats([2, 3, 4]),
    left_rotation: floats([0, 0, q, q]), right_rotation: floats([0, q, 0, q])
  }]
  const matrix = floats([0,-3,0,3, 0,0,2,4, -4,0,0,5, 0,0,0,1])
  for (const transformation of [decomposed, matrix]) {
    const input = { id: 'block_display', nbt: { block_state, transformation } }
    const { model, vertices, bounds } = mesh(input)
    verify(model, input.id)
    closeVector(extent(vertices), [0,4,1,3,6,5])
    closeVector(model.bounds, extent(vertices))
    closeVector([bounds.minX, bounds.maxY, bounds.maxZ], [0,6,5])
    assert.ok(vertices.some(v => v[4] === 1 && v[1] === 6))
  }
  const item = mesh({ id: 'item_display', nbt: { item: [10, { id: [8, 'minecraft:diamond'] }],
    transformation: floats([1,0,0,2, 0,1,0,3, 0,0,1,4, 0,0,0,1]) } })
  assert.ok(textures(item.model).has('item/diamond'))
  closeVector(extent(item.vertices), [1.5,2.5,3.96875,2.5,3.5,4.03125])
  assert.equal(mesh({ id: 'item_display' }).vertices.length, 0)
  assert.throws(() => entity('block_display', { transformation: [1, 2] }), /变换/)
})

test('real iron farm boat keeps separate zombie yaw, pitch, seats and riding legs',
  { skip: !existsSync(folder) }, () => {
    const file = readdirSync(folder).find(f => f.startsWith('四核心刷铁机') && f.endsWith('.litematic'))
    const boat = decodeLitematic(readFileSync(join(folder, file))).entities.find(e => e.nbt.Passengers)
    const { descriptor, parts } = mesh(boat)
    const radians = Math.PI / 180
    const heading = -36.45391845703125 * radians
    for (const [i, angle, tilt, distance] of [[0, 0.0001831, -2.979959, 0.2], [1, 270.006927, -3.117676, -0.6]]) {
      closeVector([descriptor.passengers[i].yaw, descriptor.passengers[i].pitch], [angle, tilt])
      const yaw = angle * radians, pitch = tilt * radians
      const part = name => parts.get('passenger:' + i + ':zombie:' + name)
      const body = part('body')
      const box = extent(body)
      closeVector(box.slice(0, 3).map((v, j) => (v + box[j + 3]) / 2),
        [boat.x - distance*Math.sin(heading), boat.y + 0.1875 - 0.7 + 18/16, boat.z + distance*Math.cos(heading)])
      const forward = [-Math.sin(yaw), 0, Math.cos(yaw)]
      closeVector(body[6].slice(3), forward)
      closeVector(part('head')[6].slice(3), [forward[0]*Math.cos(pitch), -Math.sin(pitch), forward[2]*Math.cos(pitch)])
      for (const side of ['leftLeg', 'rightLeg']) {
        const leg = part(side)
        const [, , , nx, ny, nz] = leg[30]
        const delta = side === 'rightLeg' ? 1 : -1
        const splay = 18 * radians * delta, roll = -4.5 * radians * delta
        const x = -Math.sin(splay)*Math.sin(81*radians)
        const y = -Math.cos(81*radians)
        closeVector([nx*Math.cos(yaw)+nz*Math.sin(yaw), ny, -nx*Math.sin(yaw)+nz*Math.cos(yaw)],
          [x*Math.cos(roll)-y*Math.sin(roll), x*Math.sin(roll)+y*Math.cos(roll), Math.cos(splay)*Math.sin(81*radians)])
      }
    }
  })

test('east and west ramps rotate payload and bounds even at the upper rail edge', () => {
  for (const [shape, sign] of [['ascending_east', -1], ['ascending_west', 1]]) {
    const rail = { x: 0, y: 0, z: 0, block: 'powered_rail', properties: { shape } }
    const cart = { id: 'tnt_minecart', x: 0.5, y: 1.01, z: 0.5, yaw: 180, displayOffset: 10 }
    const { parts, bounds, descriptor } = mesh(cart, [rail])
    assert.equal(descriptor.displayOffset, 10)
    const bottom = parts.get('bottom')
    closeVector(bottom[18].slice(3), [sign*Math.SQRT1_2, Math.SQRT1_2, 0])
    const box = extent(parts.get('display:tnt:0'))
    closeVector(box.slice(0, 3).map((v, j) => (v + box[j+3])/2),
      [0.5 + sign*13.5/16*Math.SQRT1_2, 1.01 + 13.5/16*Math.SQRT1_2, 0.5])
    assert.ok(bounds.maxY >= box[4] - 1e-6 && bounds.minY <= extent(bottom)[1] + 1e-6)
  }
})

test('three real ascending carts and loaded variants follow the track tangent',
  { skip: !existsSync(folder) }, () => {
    const shapes = []
    for (const file of readdirSync(folder).filter(f => /^(更好的大叔牌地狱猪人塔|潜影贝农场).*\.litematic$/.test(f))) {
      const data = decodeLitematic(readFileSync(join(folder, file)))
      for (const cart of data.entities.filter(e => e.id === 'minecart')) {
        const rail = data.voxels.find(v => v.x === Math.floor(cart.x) && v.y === Math.floor(cart.y) &&
          v.z === Math.floor(cart.z) && v.properties?.shape?.startsWith('ascending_'))
        if (!rail) continue
        shapes.push(rail.properties.shape)
        const normal = [0, Math.SQRT1_2, rail.properties.shape === 'ascending_south' ? -Math.SQRT1_2 : Math.SQRT1_2]
        const { parts } = mesh(cart, [rail])
        assert.equal(cart.pitch, 0)
        assert.ok(parts.get('bottom').some(v => v[4] > 0.7))
        closeVector(parts.get('bottom').find(v => v[4] > 0.7).slice(3), normal)
        const loaded = mesh({ ...cart, displayState: { Name: 'gold_block' }, passengers: [{ id: 'zombie' }] }, [rail])
        for (const name of ['display:gold_block:0', 'passenger:0:zombie:body']) {
          const vertices = loaded.parts.get(name)
          const part = loaded.model.parts.find(p => p.name === name)
          const up = Object.keys(part.elements[0].faces).indexOf('up')
          closeVector(vertices[up * 6].slice(3), normal)
          const box = extent(vertices)
          const height = name.startsWith('display') ? 10.5/16 : 3/16 - 0.7 + 18/16
          closeVector(box.slice(0, 3).map((v, j) => (v + box[j+3])/2),
            [cart.x, cart.y + height*normal[1], cart.z + height*normal[2]])
        }
      }
    }
    assert.deepEqual(shapes.sort(), ['ascending_north', 'ascending_south', 'ascending_south'])
  })
