import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { resolveEntityModel } from '../src/mc-entity-models.mjs'
import { discoverMinecraftJars, openZipArchive } from '../src/mc-assets.mjs'

import {
  SUPPORTED_MOB_IDS, mobBox, buildVanillaMobModel, pickTex, texSize
} from '../src/mc-mob-models.mjs'
import {
  ENTITY_CATALOG, ENTITY_MAP, resolveEntityInfo, extractEntityVisualMeta
} from '../public/modules/entities.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

function hasTexAll() { return false }
function makeHasTex(entries) {
  return rel => entries.has('assets/minecraft/textures/' + rel + '.png')
}

const FACE_KEYS = ['west', 'south', 'east', 'north', 'up', 'down']

function validateModel(model, id) {
  assert.ok(model && typeof model === 'object', `${id}: model returned`)
  assert.equal(model.id, id)
  assert.ok(Array.isArray(model.bounds) && model.bounds.length === 6, `${id}: bounds length`)
  for (const v of model.bounds) assert.ok(Number.isFinite(v), `${id}: bounds finite`)
  assert.ok(model.bounds[4] > model.bounds[1], `${id}: positive height`)
  assert.ok(Array.isArray(model.parts) && model.parts.length >= 1, `${id}: has parts`)
  for (const part of model.parts) {
    assert.ok(typeof part.name === 'string' && part.name.length, `${id}: part name`)
    assert.ok(Array.isArray(part.elements) && part.elements.length >= 1, `${id}/${part.name}: elements`)
    for (const el of part.elements) {
      assert.ok(Array.isArray(el.from) && el.from.length === 3 && el.from.every(Number.isFinite), `${id}: el.from`)
      assert.ok(Array.isArray(el.to) && el.to.length === 3 && el.to.every(Number.isFinite), `${id}: el.to`)
      assert.ok(el.from[0] < el.to[0] && el.from[1] < el.to[1] && el.from[2] < el.to[2], `${id}: box volume`)
      const faces = Object.entries(el.faces)
      assert.ok(faces.length >= 1, `${id}: faces`)
      for (const [dir, face] of faces) {
        assert.ok(FACE_KEYS.includes(dir), `${id}: face dir ${dir}`)
        assert.ok(typeof face.texture === 'string' && face.texture.startsWith('entity/'), `${id}: face texture`)
        assert.ok(Array.isArray(face.uv) && face.uv.length === 4, `${id}: uv length`)
        assert.ok(face.uv.every(Number.isFinite), `${id}: uv finite`)
      }
    }
  }
}

// ===========================================================================
// 一、mobBox 契约
// ===========================================================================

test('mobBox: exact Mojang UV layout and mirror/inflate behavior', () => {
  const el = mobBox('entity/test', [0, 0, 0], [8, 12, 4], [64, 64], 0, 0)
  // width=8, height=12, depth=4, atlas 64 -> u_norm = px*16/64 = px/4
  assert.deepEqual(el.from, [0, 0, 0])
  assert.deepEqual(el.to, [8, 12, 4])
  assert.equal(el.faces.west.uv[0], 0)
  assert.equal(el.faces.west.uv[1], 4 / 4)
  assert.equal(el.faces.south.uv[0], 4 / 4)
  assert.equal(el.faces.south.uv[2], 12 / 4)
  assert.equal(el.faces.east.uv[0], 12 / 4)
  assert.equal(el.faces.north.uv[0], 16 / 4)
  assert.equal(el.faces.up.uv[1], 0)
  // Mojang ModelPart.Cube：底面（模型空间 UP 多边形，渲染 y 翻转后为视觉底面）
  // 的 UV 参数为 ua=u+d+w, va=v+d, ub=u+d+2w, vb=v，故 v 区间为 [v+d, v]
  assert.equal(el.faces.down.uv[0], 12 / 4)
  assert.equal(el.faces.down.uv[1], 4 / 4)
  assert.equal(el.faces.down.uv[2], 20 / 4)
  assert.equal(el.faces.down.uv[3], 0)

  // mirror: 交换 west/east 并水平翻转 u
  const mir = mobBox('entity/test', [0, 0, 0], [8, 12, 4], [64, 64], 0, 0, { mirror: true })
  // west 交换自 east 后水平翻转：[u+2d+w, ..., u+d+w, ...]
  assert.equal(mir.faces.west.uv[0], 16 / 4)
  assert.equal(mir.faces.west.uv[2], 12 / 4)
  // east 交换自 west 后水平翻转：[u+d, ..., u, ...]
  assert.equal(mir.faces.east.uv[0], 4 / 4)
  assert.equal(mir.faces.east.uv[2], 0)
  // west/east 互换后再翻转，其余面为自身水平翻转
  for (const k of FACE_KEYS) {
    const src = k === 'west' ? el.faces.east.uv : k === 'east' ? el.faces.west.uv : el.faces[k].uv
    const m = mir.faces[k].uv
    assert.ok(Math.abs(m[0] - src[2]) < 1e-9, `${k}: flipped u0 should equal u1`)
    assert.ok(Math.abs(m[2] - src[0]) < 1e-9, `${k}: flipped u1 should equal u0`)
  }

  // inflate 只扩展几何，不改变 UV 布局
  const inf = mobBox('entity/test', [0, 0, 0], [8, 12, 4], [64, 64], 0, 0, { inflate: 1 })
  assert.deepEqual(inf.from, [-1, -1, -1])
  assert.deepEqual(inf.to, [9, 13, 5])
  assert.deepEqual(inf.faces.south.uv, el.faces.south.uv)
})

test('pickTex and texSize helpers', () => {
  const hasTex = p => p === 'entity/new'
  assert.equal(pickTex(hasTex, ['entity/old', 'entity/new']), 'entity/new')
  assert.equal(pickTex(() => false, ['entity/old', 'entity/new']), 'entity/old')
  assert.equal(pickTex(null, ['entity/only']), 'entity/only')
  assert.deepEqual(texSize('entity/x', [64, 32], null), [64, 32])
  assert.deepEqual(texSize('entity/x', [64, 32], p => p === 'entity/x' ? [64, 64] : null), [64, 64])
  assert.deepEqual(texSize('entity/x', [64, 32], () => null), [64, 32])
})

// ===========================================================================
// 二、SUPPORTED_MOB_IDS 全量模型结构校验
// ===========================================================================

test('SUPPORTED_MOB_IDS covers 75+ vanilla mobs with unique ids', () => {
  assert.ok(SUPPORTED_MOB_IDS.length >= 75, `mob count ${SUPPORTED_MOB_IDS.length} >= 75`)
  assert.equal(new Set(SUPPORTED_MOB_IDS).size, SUPPORTED_MOB_IDS.length, 'unique ids')
  for (const id of SUPPORTED_MOB_IDS) {
    assert.equal(typeof id, 'string')
    assert.ok(id === id.toLowerCase() && !id.startsWith('minecraft:'), `${id}: normalized`)
  }
})

test('buildVanillaMobModel: every supported mob returns a valid model with >=1 element per part', () => {
  for (const id of SUPPORTED_MOB_IDS) {
    const model = buildVanillaMobModel(id, hasTexAll)
    validateModel(model, id)
    // 脚底接地
    assert.ok(Math.abs(model.bounds[1]) < 1e-6, `${id}: grounded at y=0 (got ${model.bounds[1]})`)
  }
})

test('buildVanillaMobModel: non-mob entities return null', () => {
  for (const id of [
    'minecart', 'hopper_minecart', 'boat', 'oak_boat', 'armor_stand', 'item_frame',
    'glow_item_frame', 'item', 'painting', 'leash_knot', 'unknown_mob_xyz',
  ]) {
    assert.equal(buildVanillaMobModel(id, hasTexAll), null, `${id} -> null`)
  }
})

// ===========================================================================
// 三、真实 JAR 贴图校验（若本地存在 Minecraft JAR）
// ===========================================================================

test('26.3 client item definitions plus bosses and illusioner resolve through the entity API', t => {
  const jars = discoverMinecraftJars([resolve(__dirname, '..', 'samples')])
  let archive
  for (const jar of jars) {
    const candidate = openZipArchive(jar.path)
    const version = candidate.readEntry('version.json')
    if (version && JSON.parse(version).id === '26.3') {
      archive = candidate
      break
    }
  }
  if (!archive) return t.skip('26.3 client unavailable')
  const ids = new Set()
  for (const path of archive.entries.keys()) {
    const match = /^assets\/minecraft\/items\/(.+)_spawn_egg\.json$/.exec(path)
    if (match) ids.add(match[1])
  }
  assert.equal(ids.size, 88)
  for (const id of ['wither', 'ender_dragon', 'illusioner']) ids.add(id)
  assert.deepEqual([...ids].filter(id => !SUPPORTED_MOB_IDS.includes(id)), [])
  for (const id of ids) {
    const model = resolveEntityModel(archive, { id: 'minecraft:' + id })
    assert.ok(model?.parts.length, id)
    assert.equal(model.id, id)
    for (const texture of modelTextures(model)) assert.ok(archive.entries.has('assets/minecraft/textures/' + texture + '.png'), texture)
  }
  for (const variant of ['temperate', 'warm']) {
    const data = JSON.parse(archive.readEntry('data/minecraft/zombie_nautilus_variant/' + variant + '.json'))
    const model = resolveEntityModel(archive, { id: 'zombie_nautilus', nbt: { variant: 'minecraft:' + variant } })
    assert.deepEqual([...modelTextures(model)], [data.asset_id.slice('minecraft:'.length)])
    assert.equal(model.parts.length, variant === 'warm' ? 13 : 5)
  }
  for (const id of ['sulfur_cube', 'glow_squid']) {
    const baby = resolveEntityModel(archive, { id, nbt: { Age: -1 } })
    for (const texture of modelTextures(baby)) {
      assert.ok(texture.endsWith(id === 'sulfur_cube' ? '_small' : '_baby'))
      assert.ok(archive.entries.has('assets/minecraft/textures/' + texture + '.png'), texture)
    }
  }
})

test('all SUPPORTED_MOB_IDS resolve to real textures in a local Minecraft JAR (if available)', t => {
  const jars = discoverMinecraftJars([resolve(__dirname, '..', 'samples')])
  if (!jars.length) {
    t.skip('no local Minecraft JAR found')
    return
  }
  const archive = openZipArchive(jars[0].path)
  const entries = new Set(archive.entries.keys())
  const hasTex = makeHasTex(entries)
  let missing = 0
  for (const id of SUPPORTED_MOB_IDS) {
    const model = buildVanillaMobModel(id, hasTex)
    assert.ok(model, `${id}: model built`)
    const textures = new Set()
    for (const part of model.parts) for (const el of part.elements) {
      for (const face of Object.values(el.faces)) textures.add(face.texture)
    }
    for (const tex of textures) {
      if (!hasTex(tex)) missing++
    }
  }
  assert.equal(missing, 0, 'all SUPPORTED_MOB_IDS resolved to real JAR textures')
})

// ===========================================================================
// 四、幼年 / 变体 / 染色
// ===========================================================================

test('baby variants build valid models', () => {
  for (const id of ['villager', 'zombie', 'cow', 'pig', 'sheep', 'chicken', 'wolf', 'cat', 'horse', 'panda']) {
    const model = buildVanillaMobModel(id, hasTexAll, { isBaby: true })
    validateModel(model, id)
  }
  const adult = buildVanillaMobModel('cow', hasTexAll)
  const baby = buildVanillaMobModel('cow', hasTexAll, { isBaby: true })
  assert.notDeepEqual(adult.bounds, baby.bounds, 'baby cow bounds differ from adult')
})

test('villager biome/profession overlays, sheep coloring, shulker coloring', () => {
  const v1 = buildVanillaMobModel('villager', hasTexAll, { villagerType: 'desert', villagerProfession: 'farmer' })
  validateModel(v1, 'villager')
  assert.ok(v1.parts.some(p => p.name === 'biome'))
  assert.ok(v1.parts.some(p => p.name === 'profession'))

  const sheepW = buildVanillaMobModel('sheep', hasTexAll, { sheepColor: 'white' })
  const sheepR = buildVanillaMobModel('sheep', hasTexAll, { sheepColor: 'red' })
  validateModel(sheepW, 'sheep')
  validateModel(sheepR, 'sheep')
  const woolW = sheepW.parts.find(p => p.name === 'wool')
  const woolR = sheepR.parts.find(p => p.name === 'wool')
  assert.notDeepEqual(woolW.elements[0].faces.up.tint, woolR.elements[0].faces.up.tint, 'sheep tint differs')

  const shulker = buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 'blue' })
  validateModel(shulker, 'shulker')
  assert.ok(shulker.parts.length >= 2)
})

// ===========================================================================
// 五、entities.js 词典与可视化元数据
// ===========================================================================

test('ENTITY_CATALOG contains every SUPPORTED_MOB_IDS and resolves as known', () => {
  for (const id of SUPPORTED_MOB_IDS) {
    assert.ok(ENTITY_MAP[id], `${id} in ENTITY_MAP`)
    const info = resolveEntityInfo(id)
    assert.equal(info.known, true, `${id} resolves known`)
    assert.ok(['passive', 'neutral', 'hostile', 'boss', 'vehicle', 'display'].includes(info.category), `${id} category`)
    assert.ok(Array.isArray(info.size) && info.size.length === 3)
    assert.ok(typeof info.iconItem === 'string' && info.iconItem.length > 0)
  }
  assert.ok(ENTITY_CATALOG.length >= 100, `catalog size ${ENTITY_CATALOG.length}`)
})

test('extractEntityVisualMeta: boat with two zombie passengers, VillagerData, Facing, ItemRotation, Type, IsBaby', () => {
  const ent = {
    id: 'oak_boat',
    yaw: 42,
    nbt: {
      Type: ['String', 'oak'],
      Facing: ['Byte', 3],
      ItemRotation: ['Byte', 4],
      IsBaby: ['Byte', 1],
      VillagerData: ['Compound', { type: ['String', 'minecraft:desert'], profession: ['String', 'minecraft:farmer'] }],
      Passengers: ['List', [
        ['Compound', {
          id: ['String', 'minecraft:zombie'],
          Rotation: ['List', [['Float', 3], ['Float', 12]]],
          IsBaby: ['Byte', 0],
          CustomName: ['String', JSON.stringify({ text: 'Z1' })],
        }],
        ['Compound', {
          id: ['String', 'minecraft:zombie_villager'],
          Rotation: ['List', [['Float', 3], ['Float', -4]]],
          IsBaby: ['Byte', 1],
          VillagerData: ['Compound', { type: ['String', 'minecraft:savanna'], profession: ['String', 'minecraft:armorer'] }],
        }],
      ]],
    },
  }
  const meta = extractEntityVisualMeta(ent)
  assert.equal(meta.id, 'oak_boat')
  assert.equal(meta.boatType, 'oak')
  assert.equal(meta.facing, 3)
  assert.equal(meta.itemRotation, 4)
  assert.equal(meta.isBaby, true)
  assert.equal(meta.villagerType, 'desert')
  assert.equal(meta.villagerProfession, 'farmer')
  assert.ok(Array.isArray(meta.passengers) && meta.passengers.length === 2)
  assert.equal(meta.passengers[0].id, 'zombie')
  assert.equal(meta.passengers[0].yaw, 12)
  assert.equal(meta.passengers[0].pitch, 3)
  assert.equal(meta.passengers[0].customName, 'Z1')
  assert.equal(meta.passengers[1].id, 'zombie_villager')
  assert.equal(meta.passengers[1].isBaby, true)
  assert.equal(meta.passengers[1].villagerType, 'savanna')
  assert.equal(meta.passengers[1].villagerProfession, 'armorer')
})

test('extractEntityVisualMeta preserves typed armor stand pose in a passenger', () => {
  const ent = {
    id: 'oak_boat',
    nbt: {
      Passengers: ['List', [['Compound', {
        id: ['String', 'minecraft:armor_stand'],
        ShowArms: ['Byte', 1],
        Small: ['Byte', 1],
        Marker: ['Byte', 1],
        Pose: ['Compound', {
          RightArm: ['List', [['Float', 10], ['Float', 20], ['Float', -30]]]
        }]
      }]]]
    }
  }
  const stand = extractEntityVisualMeta(ent).passengers[0].armorStand
  assert.equal(stand.showArms, true)
  assert.equal(stand.small, true)
  assert.equal(stand.marker, true)
  assert.deepEqual(stand.pose, { RightArm: [10, 20, -30] })
})

test('extractEntityVisualMeta: plain object fields (no typed NBT)', () => {
  const ent = {
    id: 'minecraft:sheep',
    isBaby: false,
    sheepColor: 'blue',
    shulkerColor: 'red',
    collarColor: 'lime',
    variant: 'warm',
    displayState: { mode: 'x' },
    nbt: { Passengers: [{ id: 'minecraft:zombie', yaw: 15 }] },
  }
  const meta = extractEntityVisualMeta(ent)
  assert.equal(meta.id, 'sheep')
  assert.equal(meta.sheepColor, 'blue')
  assert.equal(meta.shulkerColor, 'red')
  assert.equal(meta.collarColor, 'lime')
  assert.equal(meta.variant, 'warm')
  assert.deepEqual(meta.displayState, { mode: 'x' })
  assert.equal(meta.passengers.length, 1)
  assert.equal(meta.passengers[0].id, 'zombie')
  assert.equal(meta.passengers[0].yaw, 15)
})

test('extractEntityVisualMeta: null-safe on empty/invalid input', () => {
  const meta = extractEntityVisualMeta(null)
  assert.equal(meta.id, '')
  assert.equal(meta.isBaby, false)
  assert.equal(meta.invisible, false)
  assert.deepEqual(meta.passengers, [])
})

// ===========================================================================
// 六、返工回归：朝向 / 旋转角度 / 缩放接地 / UV 不透明度 / 染色与变体
// ===========================================================================

function rotateEulerDeg(v, rxDeg, ryDeg, rzDeg) {
  let [x, y, z] = v
  if (rxDeg) {
    const a = (rxDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const ny = y * c - z * s
    const nz = y * s + z * c
    y = ny; z = nz
  }
  if (ryDeg) {
    const a = (ryDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const nx = x * c - z * s
    const nz = x * s + z * c
    x = nx; z = nz
  }
  if (rzDeg) {
    const a = (rzDeg * Math.PI) / 180
    const c = Math.cos(a), s = Math.sin(a)
    const nx = x * c - y * s
    const ny = x * s + y * c
    x = nx; y = ny
  }
  return [x, y, z]
}

/** 与 voxel-renderer.js emitEntityModel 相同的 part 变换（角度制），返回模型像素包围盒 */
function renderedBoxes(model) {
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  function applyPart(part, p) {
    const pv = part.pivot, off = part.offset, sc = part.scale
    const hasScale = sc[0] !== 1 || sc[1] !== 1 || sc[2] !== 1
    const [rx, ry, rz] = part.rotation
    const hasRot = Boolean(rx || ry || rz)
    if (hasScale || hasRot) {
      let q = [p[0] - pv[0], p[1] - pv[1], p[2] - pv[2]]
      if (hasScale) q = [q[0] * sc[0], q[1] * sc[1], q[2] * sc[2]]
      if (hasRot) q = rotateEulerDeg(q, rx, ry, rz)
      return [q[0] + pv[0] + off[0], q[1] + pv[1] + off[1], q[2] + pv[2] + off[2]]
    }
    return [p[0] + off[0], p[1] + off[1], p[2] + off[2]]
  }
  for (const part of model.parts) {
    for (const el of part.elements) {
      for (const x of [el.from[0], el.to[0]]) {
        for (const y of [el.from[1], el.to[1]]) {
          for (const z of [el.from[2], el.to[2]]) {
            const p = applyPart(part, [x, y, z])
            minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0])
            minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1])
            minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2])
          }
        }
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, width: maxX - minX, height: maxY - minY, depth: maxZ - minZ }
}

/** 用渲染器变换计算指定部件的包围盒（模型像素） */
function renderedPartBox(model, partName) {
  const part = model.parts.find(p => p.name === partName)
  assert.ok(part, `part ${partName} exists`)
  return renderedBoxes({ ...model, parts: [part] })
}

/** 单个 element 经 part 旋转/缩放后的渲染包围盒（模型像素） */
function renderedElementBox(model, partName, index = 0) {
  const part = model.parts.find(p => p.name === partName)
  assert.ok(part, `part ${partName} exists`)
  const el = part.elements[index]
  assert.ok(el, `part ${partName} element ${index} exists`)
  return renderedBoxes({ ...model, parts: [{ ...part, elements: [el] }] })
}

function expectRenderedDims(model, partName, expected, msg, index = 0) {
  const b = renderedElementBox(model, partName, index)
  const actual = [b.width, b.height, b.depth]
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < 0.01,
      `${msg}: dims[${i}] ${actual[i]} vs ${expected[i]} (actual ${actual.map(v => v.toFixed(3))})`)
  }
}

function partBoxDims(part, idx = 0) {
  const el = part.elements[idx]
  const r = v => Math.round(v * 1e4) / 1e4
  return [r(el.to[0] - el.from[0]), r(el.to[1] - el.from[1]), r(el.to[2] - el.from[2])]
}

function modelTextures(model) {
  const set = new Set()
  for (const p of model.parts) for (const el of p.elements) for (const f of Object.values(el.faces)) set.add(f.texture)
  return set
}

test('26.3 wither main layer preserves six pivots, angles, nine cubes and UV offsets', () => {
  const model = buildVanillaMobModel('wither', hasTexAll)
  const parts = Object.fromEntries(model.parts.map(p => [p.name, p]))
  const originY = parts.center_head.pivot[1]
  const expected = [
    ['center_head', 0, 0, 0, 0, [[-4, -4, -4, 8, 8, 8, 0, 0]]],
    ['left_head', 10, 4, 0, 0, [[-4, -4, -4, 6, 6, 6, 32, 0]]],
    ['right_head', -8, 4, 0, 0, [[-4, -4, -4, 6, 6, 6, 32, 0]]],
    ['shoulders', 0, 0, 0, 0, [[-10, 3.9, -0.5, 20, 3, 3, 0, 16]]],
    ['ribcage', -2, 6.9, -0.5, 0.2042, [
      [0, 0, 0, 3, 10, 3, 0, 22],
      ...[1.5, 4, 6.5].map(y => [-4, y, 0.5, 11, 2, 2, 24, 22]),
    ]],
    ['tail', -2, 16.69241, 1.52701, 0.83252, [[0, 0, 0, 3, 6, 3, 12, 22]]],
  ]
  assert.equal(model.parts.length, expected.length)
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' != ' + b)
  for (const [name, x, y, z, pitch, cubes] of expected) {
    const part = parts[name]
    near(part.pivot[0], x)
    near(part.pivot[1], originY - y)
    near(part.pivot[2], -z)
    near(part.rotation[0], pitch * 180 / Math.PI)
    assert.deepEqual(part.rotation.slice(1), [0, 0])
    assert.equal(part.elements.length, cubes.length)
    cubes.forEach(([ox, oy, oz, w, h, d, u, v], i) => {
      const el = part.elements[i]
      assert.deepEqual(partBoxDims(part, i), [w, h, d])
      near(el.from[0], x + ox)
      near(el.to[1], originY - y - oy)
      near(el.to[2], -z - oz)
      assert.equal(Object.keys(el.faces).length, 6)
      assert.deepEqual(el.faces.south.uv, [u + d, v + d, u + d + w, v + d + h].map(px => px / 4))
    })
  }
})

test('26.3 camel husk, coral planes, sulfur layers and glow squid poses', () => {
  const camel = buildVanillaMobModel('camel_husk', hasTexAll)
  assert.deepEqual([...modelTextures(camel)], ['entity/camel/camel_husk'])
  assert.deepEqual(partBoxDims(camel.parts.find(p => p.name === 'head'), 1), [7, 14, 7])
  const coral = buildVanillaMobModel('zombie_nautilus', hasTexAll, { variant: 'minecraft:warm' })
  const pink = coral.parts.find(p => p.name === 'pink_coral_second')
  assert.deepEqual(pink.elements[0].faces.up.uv, [0, 11.75, 0.75, 12.75])
  assert.ok(Math.abs(pink.rotation[2] + 90) < 0.001)
  for (const isBaby of [true, false]) {
    const cube = buildVanillaMobModel('sulfur_cube', hasTexAll, { isBaby })
    const [inner, outer] = cube.parts
    assert.deepEqual(partBoxDims(inner), Array(3).fill(isBaby ? 8 : 16))
    assert.deepEqual(partBoxDims(outer), Array(3).fill(isBaby ? 10 : 18))
    assert.deepEqual(inner.elements[0].faces.south.uv, isBaby ? [2, 7, 4, 9] : [2, 6.5, 4, 8.5])
    assert.equal(inner.transparent, true)
    assert.equal(outer.transparent, true)
    const squid = buildVanillaMobModel('glow_squid', () => true, { isBaby })
    assert.equal(squid.parts.length, 9)
    assert.ok(squid.parts.every(p => p.emissive))
    for (let i = 0; i < 8; i++) {
      const arm = squid.parts.find(p => p.name === 'tentacle' + i)
      assert.deepEqual(arm.rotation, [0, 90 - 45 * i, 0])
      assert.deepEqual(partBoxDims(arm), [2, isBaby ? 6 : 18, 2])
    }
  }
})

// ---- 朝向：+Z 为正面（所有鼻/喙/吻最前端顶点 z > 0） ----

test('orientation: every mob front faces +Z and front features (nose/beak/snout) have z > 0', () => {
  for (const id of SUPPORTED_MOB_IDS) {
    const model = buildVanillaMobModel(id, hasTexAll)
    let maxZ = -Infinity
    for (const p of model.parts) for (const el of p.elements) maxZ = Math.max(maxZ, el.to[2])
    assert.ok(maxZ > 0, `${id}: front-most vertex z=${maxZ} must be > 0 (+Z)`)
    assert.ok(model.bounds[5] > 0, `${id}: bounds maxZ > 0`)
  }
  // 鼻部独立部件：位于 +Z 并凸出于头部正面
  for (const id of ['villager', 'cow', 'mooshroom', 'pig', 'sheep', 'goat']) {
    const model = buildVanillaMobModel(id, hasTexAll)
    const nose = model.parts.find(p => p.name === 'nose')
    const head = model.parts.find(p => p.name === 'head')
    assert.ok(nose, `${id}: has nose part`)
    const noseMaxZ = Math.max(...nose.elements.map(el => el.to[2]))
    const headMaxZ = Math.max(...head.elements.map(el => el.to[2]))
    assert.ok(noseMaxZ > 0, `${id}: nose front z=${noseMaxZ} > 0`)
    assert.ok(noseMaxZ >= headMaxZ - 1e-6, `${id}: nose (${noseMaxZ}) sits at/in front of head front (${headMaxZ})`)
  }
  // 铁傀儡：头部子立方体含 2×5×2 大鼻，且鼻子凸出于头部正面
  {
    const golem = buildVanillaMobModel('iron_golem', hasTexAll)
    const head = golem.parts.find(p => p.name === 'head')
    assert.equal(head.elements.length, 2, 'iron_golem head part has head + nose cubes')
    const headMaxZ = Math.max(...head.elements.map(el => el.to[2]))
    const nose = head.elements.find(el => el.to[0] - el.from[0] === 2 && el.to[1] - el.from[1] === 4)
    assert.ok(nose, 'iron_golem nose cube 2x4x2 (26.3 IronGolemModel texOffs(24,0))')
    assert.ok(nose.to[2] === headMaxZ && nose.to[2] > 0, 'iron_golem nose is at +Z front')
  }
  // 鸡喙 / 狼狐吻部 / 羊驼头 / 龙吻位于正面
  const chicken = buildVanillaMobModel('chicken', hasTexAll)
  const chickenHeadEls = chicken.parts.find(p => p.name === 'head').elements
  const beak = chickenHeadEls.find(el => (el.to[2] - el.from[2]) <= 2.01)
  assert.ok(beak, 'chicken beak element')
  assert.ok(beak.to[2] > 0, `chicken beak z=${beak.to[2]} > 0`)
  for (const id of ['wolf', 'fox', 'horse', 'camel', 'ender_dragon']) {
    const model = buildVanillaMobModel(id, hasTexAll)
    const frontPiece = model.parts.find(p => ['head', 'neck'].includes(p.name))
    assert.ok(frontPiece, `${id}: head/neck part`)
    const frontZ = Math.max(...frontPiece.elements.map(el => el.to[2]))
    assert.ok(frontZ > 0, `${id}: head front z=${frontZ} > 0`)
  }
  // 村民：脸（south 面 UV 区域在头部正面）与鼻子同朝 +Z
  const villager = buildVanillaMobModel('villager', hasTexAll)
  const vHead = villager.parts.find(p => p.name === 'head').elements[0]
  assert.ok(vHead.faces.south, 'villager head south face exists')
  assert.ok(vHead.to[2] > 0 && vHead.from[2] < vHead.to[2], 'villager head occupies +Z facing region')
})

// ---- 旋转：角度制 ----

test('rotation: all part rotations are finite degree triples in [-360, 360] (no radian leftovers)', () => {
  for (const id of SUPPORTED_MOB_IDS) {
    for (const opts of [{}, { isBaby: true }]) {
      const model = buildVanillaMobModel(id, hasTexAll, opts)
      for (const part of model.parts) {
        assert.ok(Array.isArray(part.rotation) && part.rotation.length === 3, `${id}/${part.name}: rotation triple`)
        for (const deg of part.rotation) {
          assert.ok(Number.isFinite(deg) && Math.abs(deg) <= 360, `${id}/${part.name}: rotation deg finite in range (${deg})`)
          // 26.3 原版层确有合法的小角度微倾（如女巫帽节 -3°/-1.5°、帽节 ry≈-0.16°），不能按 |deg|>=5 一刀切；
          // 弧度残留用原版常见弧度常量（原层姿态 0.25/0.35/0.5236/0.6109/0.75/0.9/1.0472/1.0996/1.5708 等）精确匹配检测。
          if (deg !== 0) {
            const radianResidues = [0.2, 0.3, 0.4, 0.5236, 0.6, 0.6109, 0.7, 0.75, 0.9, 1.0472, 1.0996, 1.5708, 2]
            assert.ok(!radianResidues.some(r => Math.abs(Math.abs(deg) - r) < 1e-3),
              `${id}/${part.name}: nonzero rotation ${deg} equals a radian constant, expected degrees`)
          }
        }
      }
    }
  }
  // 原僵尸系 -90° 前举双臂
  for (const id of ['zombie', 'drowned', 'husk', 'zombie_villager', 'zombified_piglin']) {
    const model = buildVanillaMobModel(id, hasTexAll)
    for (const name of ['rightArm', 'leftArm']) {
      const arm = model.parts.find(p => p.name === name)
      assert.ok(arm, `${id}: ${name}`)
      assert.ok(Math.abs(arm.rotation[0] - (-90)) < 1e-6, `${id}/${name}: rx = -90° (got ${arm.rotation[0]})`)
    }
  }
  // 前举手臂在渲染变换下确实朝 +Z 伸出
  const zombie = buildVanillaMobModel('zombie', hasTexAll)
  const armBox = renderedPartBox(zombie, 'rightArm')
  assert.ok(armBox.maxZ > 8, `zombie rightArm reaches forward +Z (maxZ=${armBox.maxZ})`)
  // 其余原弧度值改为角度
  const piglin = buildVanillaMobModel('piglin', hasTexAll)
  assert.ok(Math.abs(piglin.parts.find(p => p.name === 'rightArm').rotation[0] - (-22.9)) < 1e-6)
  const spider = buildVanillaMobModel('spider', hasTexAll)
  for (const i of [0, 1]) {
    const rr = spider.parts.find(p => p.name === 'rightLeg' + i).rotation[2]
    const ll = spider.parts.find(p => p.name === 'leftLeg' + i).rotation[2]
    assert.ok(Math.abs(rr) >= 15 && Math.abs(rr) <= 45, `spider rightLeg${i} rz=${rr} in degrees`)
    assert.ok(Math.abs(ll + rr) < 1e-6, `spider leftLeg${i} mirrors right (${ll} vs ${rr})`)
  }
  const snow = buildVanillaMobModel('snow_golem', hasTexAll)
  // SnowGolemModel uses a half-turn on the right and opposite one-radian rolls.
  assert.deepEqual(snow.parts.find(p => p.name === 'rightArm').rotation, [0, 180, 57.29578])
  assert.deepEqual(snow.parts.find(p => p.name === 'leftArm').rotation, [0, 0, -57.29578])
  const cat = buildVanillaMobModel('cat', hasTexAll)
  // 26.3 AdultFelineModel tail1 xRot = 0.9 rad = 51.566°
  assert.ok(Math.abs(cat.parts.find(p => p.name === 'tail').rotation[0] - 51.566) < 1e-3)
  const horse = buildVanillaMobModel('horse', hasTexAll)
  // 26.3 AbstractEquineModel head_parts / tail xRot = 0.5235988 rad = 30°
  assert.ok(Math.abs(horse.parts.find(p => p.name === 'neck').rotation[0] - 30) < 1e-3)
  assert.ok(Math.abs(horse.parts.find(p => p.name === 'tail').rotation[0] - 30) < 1e-3)
  const camel = buildVanillaMobModel('camel', hasTexAll)
  const camelHead = camel.parts.find(p => p.name === 'head')
  assert.deepEqual(camelHead.pivot, [0, 23, 10])
  assert.deepEqual(camelHead.rotation, [0, 0, 0])
  assert.deepEqual(partBoxDims(camelHead, 1), [7, 14, 7])
  const bat = buildVanillaMobModel('bat', hasTexAll)
  assert.deepEqual(bat.parts.map(p => p.name).sort(), [
    'body', 'feet', 'head', 'left_ear', 'left_wing', 'left_wing_tip',
    'right_ear', 'right_wing', 'right_wing_tip',
  ])
  // 26.3 BatModel has no baked wing roll; the old 22.9° was a fabricated pose.
  assert.deepEqual(bat.parts.find(p => p.name === 'right_wing').rotation, [0, 0, 0])
  assert.deepEqual(bat.parts.find(p => p.name === 'left_wing').rotation, [0, 0, 0])
  const dragon = buildVanillaMobModel('ender_dragon', hasTexAll)
  for (const name of ['wingRight', 'wingLeft', 'wingRightTip', 'wingLeftTip']) {
    assert.ok(dragon.parts.find(p => p.name === name), `ender_dragon ${name}`)
  }
})

// ---- 缩放：无双重缩放，脚底 minY≈0，渲染高度≈bounds 高度 ----

test('scale: every mob (adult/baby/large variants) is grounded (minY≈0) and rendered height matches bounds', () => {
  for (const id of SUPPORTED_MOB_IDS) {
    for (const opts of [{}, { isBaby: true }]) {
      const model = buildVanillaMobModel(id, hasTexAll, opts)
      for (const part of model.parts) {
        assert.deepEqual(part.scale, [1, 1, 1], `${id}${opts.isBaby ? ' baby' : ''}/${part.name}: part.scale must stay 1 (no k² double scale)`)
      }
      const box = renderedBoxes(model)
      assert.ok(Math.abs(box.minY) < 0.16, `${id}${opts.isBaby ? ' baby' : ''}: feet minY=${box.minY}px≈0`)
      const boundsH = (model.bounds[4] - model.bounds[1]) * 16
      assert.ok(Math.abs(box.height - boundsH) < 0.32, `${id}${opts.isBaby ? ' baby' : ''}: rendered height ${box.height}px vs bounds ${boundsH}px`)
    }
  }
  // 大型变体与幼年代表
  for (const [id, opts] of [
    ['elder_guardian', {}], ['wither_skeleton', {}], ['piglin_brute', {}], ['ghast', {}],
    ['happy_ghast', { isBaby: true }], ['cave_spider', {}], ['spider', {}],
    ['villager', { isBaby: true }], ['cow', { isBaby: true }], ['pig', { isBaby: true }],
    ['sheep', { isBaby: true }], ['chicken', { isBaby: true }], ['wolf', { isBaby: true }],
    ['cat', { isBaby: true }], ['horse', { isBaby: true }], ['panda', { isBaby: true }],
  ]) {
    const model = buildVanillaMobModel(id, hasTexAll, opts)
    const box = renderedBoxes(model)
    assert.ok(Math.abs(box.minY) < 0.16, `${id}: minY=${box.minY}px grounded`)
    assert.ok(Math.abs(box.height - (model.bounds[4] - model.bounds[1]) * 16) < 0.32, `${id}: height matches bounds`)
  }
  const cowAdult = buildVanillaMobModel('cow', hasTexAll)
  const cowBaby = buildVanillaMobModel('cow', hasTexAll, { isBaby: true })
  // 26.3 独立 BabyCowModel：成年 CowModel 头/身顶 24px、牛角到 25px = 1.5625 blocks；幼年 BabyCowModel 高 16px = 1.0 block（含耳）
  assert.ok(Math.abs(cowAdult.bounds[4] - 1.5625) < 0.01, `adult cow height 25px = 1.5625 blocks (got ${cowAdult.bounds[4]})`)
  assert.ok(Math.abs(cowBaby.bounds[4] - 1.0) < 0.01, `baby cow bounds from BabyCowModel = 1.0 block (got ${cowBaby.bounds[4]})`)
  assert.ok(Math.abs(renderedBoxes(cowBaby).height - renderedBoxes(cowAdult).height * (16 / 25)) < 0.32, 'baby cow rendered height follows 26.3 independent model bounds')
})

// ---- UV：不越界 + 真实 JAR 贴图逐面不透明度 > 50% ----

const KEY_VARIANT_OPTS = [
  { variant: 'cold' }, { variant: 'warm' }, { variant: 'cold', isBaby: true }, { variant: 'warm', isBaby: true },
  { variant: 'black', isBaby: true }, { variant: 'calico' }, { variant: 'jellie', isBaby: true },
  { variant: 'white' }, { variant: 'gold', isBaby: true }, { variant: 'blue' }, { variant: 'snow' }, { variant: 'sleep', isBaby: true },
  { variant: 'woods' }, { variant: 'spotted', isBaby: true }, { variant: 'brown', isBaby: true },
  { tamed: true }, { collarColor: 14 }, { collarColor: 5, isBaby: true }, { angry: true },
  { sheepColor: 14 }, { sheepColor: 'light_blue' }, { sheepColor: 0 }, { shulkerColor: 11 }, { shulkerColor: 16 },
  { charged: true },
  { villagerType: 'desert', villagerProfession: 'farmer' }, { villagerType: 'snow', villagerProfession: 'librarian', isBaby: true },
  { villagerType: 'taiga', villagerProfession: 'weaponsmith' },
]

test('UV: every face has 0..16 normalized UVs (no out-of-bounds), all options', () => {
  const sets = [{}]
  for (const v of KEY_VARIANT_OPTS) sets.push(v)
  for (const id of SUPPORTED_MOB_IDS) {
    for (const opts of [{}, { isBaby: true }, ...sets]) {
      const model = buildVanillaMobModel(id, hasTexAll, opts)
      for (const part of model.parts) for (const el of part.elements) {
        for (const [dir, face] of Object.entries(el.faces)) {
          assert.ok(Array.isArray(face.uv) && face.uv.length === 4, `${id}/${part.name}/${dir}: uv length`)
          for (const v of face.uv) {
            assert.ok(Number.isFinite(v) && v >= 0 && v <= 16, `${id}/${part.name}/${dir}: uv ${v} within 0..16`)
          }
        }
      }
    }
  }
  // 返工前存在 UV 越界的代表生物
  const previouslyOob = [
    'enderman', 'polar_bear', 'spider', 'cave_spider', 'vex', 'stray', 'bogged', 'parched',
    'salmon', 'tadpole', 'villager', 'wandering_trader', 'zombie_villager', 'skeleton',
    'wither_skeleton', 'guardian', 'elder_guardian', 'slime', 'magma_cube', 'breeze',
  ]
  for (const id of previouslyOob) {
    const model = buildVanillaMobModel(id, hasTexAll)
    for (const p of model.parts) for (const el of p.elements) for (const f of Object.values(el.faces)) {
      for (const v of f.uv) assert.ok(v >= 0 && v <= 16, `${id}: previously OOB UV back in 0..16 (${v})`)
    }
  }
})

test('UV: sanitize relocation removed; in-range vanilla UVs are preserved exactly (clamp-only)', () => {
  const src = readFileSync(resolve(__dirname, '..', 'src', 'mc-mob-models.mjs'), 'utf8')
  assert.ok(!/function\s+sanitizeFaceUv\s*\(/.test(src), 'sanitizeFaceUv relocation function must be removed')
  assert.ok(!/function\s+rectFullyOpaque\s*\(/.test(src), 'opaque-rect relocation helper must be removed')
  assert.ok(!/OPAQUE_ATLAS/.test(src), 'OPAQUE_ATLAS relocation table must be removed')
  assert.ok(/function\s+clampUvValue\s*\(/.test(src), 'clamp-only UV guard exists')

  // 原版 texOffs(0,0) 8x8x6 牛头：south 面 UV 必须精确等于 (u+d..u+d+w, v+d..v+d+h)*16/64
  const cow = buildVanillaMobModel('cow', hasTexAll)
  const head = cow.parts.find(p => p.name === 'head').elements[0]
  assert.deepEqual(head.faces.south.uv, [1.5, 1.5, 3.5, 3.5], 'cow head south UV unchanged from vanilla texOffs(0,0)')
  // 牛鼻 6x3x1 @(1,33) 的 south 面
  const nose = cow.parts.find(p => p.name === 'nose').elements[0]
  assert.deepEqual(nose.faces.south.uv, [0.5, 8.5, 2, 9.25], 'cow snout UV from 26.3 texOffs(1,33)')
  // 牛身 12x18x10 @(18,4) 的 local south 面（旋转块保持原 UV 布局）
  const cowBody = cow.parts.find(p => p.name === 'body').elements[0]
  assert.deepEqual(cowBody.faces.south.uv, [7, 3.5, 10, 8], 'cow body UV from 26.3 texOffs(18,4)')

  // 范围内 UV 经 buildVanillaMobModel 全链路后保持一致，没有被“最近不透明矩形”移动
  const mobBoxDirect = mobBox('entity/cow/cow_temperate', [-4, 16, -14], [4, 24, -8], [64, 64], 0, 0)
  for (const dir of FACE_KEYS) {
    const expected = mobBoxDirect.faces[dir].uv.map(v => Math.round(v * 1e6) / 1e6)
    // flipZModel 只翻转几何的 z，保留原版四角点 UV 方向；不做任何镜像/重定位
    const got = head.faces[dir].uv
    assert.deepEqual(got, expected, `${dir}: vanilla UV orientation unchanged`)
  }
})

test('UV: 26.3 aligned core faces map to painted texels; sparse layers stay transparent/emissive', async t => {
  let discoverMinecraftJars, openZipArchive, decodePngRgba
  try {
    ({ discoverMinecraftJars, openZipArchive, decodePngRgba } = await import('../src/mc-assets.mjs'))
  } catch {
    t.skip('mc-assets.mjs unavailable')
    return
  }
  const jars = discoverMinecraftJars()
  if (!jars.length) {
    t.skip('no local Minecraft JAR found')
    return
  }
  const archive = openZipArchive(jars[0].path)
  const entries = archive.entries
  const hasTex = makeHasTex(entries)
  const pngCache = new Map()
  const getPng = rel => {
    if (pngCache.has(rel)) return pngCache.get(rel)
    const name = 'assets/minecraft/textures/' + rel + '.png'
    const png = entries.has(name) ? decodePngRgba(archive.readEntry(name)) : null
    pngCache.set(rel, png)
    return png
  }
  const getTexSize = rel => { const p = getPng(rel); return p ? [p.width, p.height] : null }
  function opacity(face) {
    const png = getPng(face.texture)
    assert.ok(png, `texture ${face.texture} exists in JAR`)
    const W = png.width, H = png.height
    const [u0, v0, u1, v1] = face.uv
    for (const v of [u0, v0, u1, v1]) assert.ok(v >= 0 && v <= 16, `uv ${v} in 0..16`)
    const x0 = Math.min(u0, u1) * W / 16, x1 = Math.max(u0, u1) * W / 16
    const y0 = Math.min(v0, v1) * H / 16, y1 = Math.max(v0, v1) * H / 16
    assert.ok(x0 >= -1e-6 && y0 >= -1e-6 && x1 <= W + 1e-6 && y1 <= H + 1e-6, `pixel rect inside ${W}x${H}`)
    const ix0 = Math.max(0, Math.floor(x0 + 1e-6)), ix1 = Math.min(W, Math.ceil(x1 - 1e-6))
    const iy0 = Math.max(0, Math.floor(y0 + 1e-6)), iy1 = Math.min(H, Math.ceil(y1 - 1e-6))
    let total = 0, opaque = 0
    for (let y = iy0; y < iy1; y++) for (let x = ix0; x < ix1; x++) {
      total++
      if (png.rgba[(y * W + x) * 4 + 3] >= 128) opaque++
    }
    return total ? opaque / total : 0
  }
  const build = (id, opts = {}) => buildVanillaMobModel(id, hasTex, { ...opts, getTexSize })
  const faceOf = (model, partName, dir, idx = 0) => {
    const part = model.parts.find(p => p.name === partName)
    assert.ok(part, `${model.id}: part ${partName} exists`)
    const face = part.elements[idx]?.faces?.[dir]
    assert.ok(face, `${model.id}/${partName}[${idx}].${dir} exists`)
    return face
  }

  // 核心可见面必须采到真实不透明像素（验证 texOffs 对齐，而非“覆盖率”指标）
  const core = [
    ['cow', {}, [['head', 'south'], ['body', 'south'], ['leg1', 'south'], ['nose', 'south']]],
    ['cow', { isBaby: true }, [['head', 'south'], ['body', 'south'], ['leg1', 'south'], ['nose', 'south']]],
    ['mooshroom', {}, [['head', 'south'], ['body', 'south'], ['leg1', 'south'], ['nose', 'south']]],
    ['pig', {}, [['head', 'south'], ['body', 'south'], ['leg1', 'south'], ['nose', 'south']]],
    ['pig', { isBaby: true }, [['head', 'south'], ['body', 'south'], ['leg1', 'south'], ['nose', 'south']]],
    ['sheep', {}, [['head', 'south'], ['body', 'south'], ['wool', 'south']]],
    ['sheep', { isBaby: true }, [['head', 'south'], ['body', 'south'], ['wool', 'south']]],
    ['chicken', {}, [['head', 'south'], ['body', 'south'], ['right_wing', 'south']]],
    ['chicken', { isBaby: true }, [['body', 'south']]],
    ['villager', {}, [['head', 'south'], ['body', 'south'], ['arms', 'south']]],
    ['villager', { isBaby: true }, [['head', 'south'], ['body', 'south'], ['right_hand', 'south']]],
    ['wolf', {}, [['head', 'south'], ['body', 'south']]],
    ['wolf', { isBaby: true }, [['head', 'south'], ['body', 'south']]],
    ['cat', {}, [['head', 'south'], ['body', 'south']]],
    ['cat', { isBaby: true }, [['head', 'south'], ['body', 'south']]],
    ['horse', {}, [['head', 'south'], ['body', 'south']]],
    ['horse', { isBaby: true }, [['head', 'south'], ['body', 'south']]],
    ['rabbit', {}, [['head', 'south'], ['body', 'south']]],
    ['rabbit', { isBaby: true }, [['head', 'south'], ['body', 'south']]],
    ['fox', {}, [['head', 'south'], ['body', 'south']]],
    ['fox', { isBaby: true }, [['head', 'south'], ['body', 'south']]],
    ['iron_golem', {}, [['head', 'south'], ['body', 'south'], ['rightArm', 'south'], ['rightLeg', 'south']]],
    ['warden', {}, [['body', 'south'], ['head', 'south'], ['rightArm', 'south'], ['rightLeg', 'south']]],
    ['ravager', {}, [['head', 'south'], ['body', 'south'], ['rightFrontLeg', 'south']]],
    ['ender_dragon', {}, [['head', 'south'], ['body', 'south'], ['wingRightTip', 'up']]],
  ]
  for (const [id, opts, faces] of core) {
    const model = build(id, opts)
    for (const [part, dir] of faces) {
      const r = opacity(faceOf(model, part, dir))
      assert.ok(r >= 0.75, `${id}${opts.isBaby ? ' baby' : ''}/${part}.${dir}: core texel opacity ${(r * 100).toFixed(0)}% >= 75%`)
    }
  }

  // 稀疏叠层必须由独立 transparent/emissive 层承载，不参与不透明度断言
  const v = build('villager', { villagerType: 'desert', villagerProfession: 'farmer' })
  assert.ok(v.parts.find(p => p.name === 'biome').transparent, 'villager biome overlay transparent')
  assert.ok(v.parts.find(p => p.name === 'profession').transparent, 'villager profession overlay transparent')
  const vb = build('villager', { isBaby: true, villagerType: 'desert', villagerProfession: 'farmer' })
  assert.ok(vb.parts.find(p => p.name === 'biome').transparent, 'baby villager biome overlay transparent')
  // 幼年村民底图必须是 villager_baby，而不是稀疏的 baby/<type> 覆盖图
  const vbTextures = [...modelTextures(vb)]
  assert.ok(vbTextures.includes('entity/villager/villager_baby'), 'baby villager base texture is villager_baby')
  assert.ok(vbTextures.includes('entity/villager/baby/desert'), 'baby villager biome overlay uses baby/<type>')
  assert.ok(!vb.parts.some(p => p.name === 'profession'), '26.3 baby villager does not render profession layer')
  assert.ok(!vb.parts.some(p => ['hat', 'hat_rim', 'bb_main'].includes(p.name)), 'transparent base hat/bb_main live only in overlay')

  const drowned = build('drowned')
  assert.ok(drowned.parts.find(p => p.name === 'overlay').transparent, 'drowned overlay transparent layer')
  for (const id of ['stray', 'bogged']) {
    assert.ok(build(id).parts.find(p => p.name === 'overlay').transparent, `${id} overlay transparent layer`)
  }
  const warden = build('warden')
  const heart = warden.parts.find(p => p.name === 'heart')
  assert.ok(heart.transparent && heart.emissive, 'warden heart is isolated transparent+emissive layer')
  assert.ok(Object.values(heart.elements[0].faces).every(f => f.texture === 'entity/warden/warden_heart'))
  const dragon = build('ender_dragon')
  const eyes = dragon.parts.find(p => p.name === 'eyes')
  assert.ok(eyes.transparent && eyes.emissive, 'dragon eyes is isolated transparent+emissive layer')
  assert.ok(Object.values(eyes.elements[0].faces).every(f => f.texture === 'entity/enderdragon/dragon_eyes'))
  for (const id of ['wolf', 'cat']) {
    const tamed = build(id, { tamed: true, collarColor: 14 })
    assert.ok(tamed.parts.find(p => p.name === 'collar').transparent, `${id} collar transparent tint layer`)
  }
  // 稀疏剪裁层不因“覆盖率”要求被移动 UV：warden ribcage/tendril 保持原版 texOffs 与低覆盖
  const rib = warden.parts.find(p => p.name === 'right_ribcage')
  assert.deepEqual(rib.elements[0].faces.south.uv, [11.25, 1.375, 12.375, 4], 'warden ribcage texOffs(90,11)')
  const tendril = warden.parts.find(p => p.name === 'tendrils')
  assert.deepEqual(tendril.elements[0].faces.south.uv, [6.5, 4, 8.5, 6], 'warden tendril texOffs(52,32)')
  assert.deepEqual(tendril.elements[1].faces.south.uv, [7.25, 0, 9.25, 2], 'warden tendril texOffs(58,0)')

  // 所有对齐模型的每个面仍在真实贴图像素范围内（允许原版 alpha-cutout 透明面，绝不重定位）
  const aligned = ['cow', 'mooshroom', 'pig', 'sheep', 'chicken', 'villager', 'wolf', 'cat', 'ocelot',
    'fox', 'rabbit', 'horse', 'iron_golem', 'warden', 'ravager', 'ender_dragon']
  let checked = 0
  for (const id of aligned) {
    for (const opts of [{}, { isBaby: true }, { tamed: true, collarColor: 14 }]) {
      for (const sizeFn of [getTexSize, undefined]) {
        const model = buildVanillaMobModel(id, hasTex, { ...opts, ...(sizeFn ? { getTexSize: sizeFn } : {}) })
        for (const part of model.parts) for (const el of part.elements) for (const face of Object.values(el.faces)) {
          opacity(face)
          checked++
        }
      }
    }
  }
  assert.ok(checked > 2000, `validated ${checked} faces against real 26.3 texture bounds`)
})

// ---- 染色 / 项圈 / 实体元数据 ----

test('sheep dye colors are 0..1 (not 0..255) and accept both names and NBT numeric 0..15', () => {
  const expected = {
    // 26.3 DyeColor.getTextureDiffuseColor
    white: [0xF9, 0xFF, 0xFE], orange: [0xF9, 0x80, 0x1D], magenta: [0xC7, 0x4E, 0xBD],
    light_blue: [0x3A, 0xB3, 0xDA], yellow: [0xFE, 0xD8, 0x3D], lime: [0x80, 0xC7, 0x1F],
    pink: [0xF3, 0x8B, 0xAA], gray: [0x47, 0x4F, 0x52], light_gray: [0x9D, 0x9D, 0x97],
    cyan: [0x16, 0x9C, 0x9C], purple: [0x89, 0x32, 0xB8], blue: [0x3C, 0x44, 0xAA],
    brown: [0x83, 0x54, 0x32], green: [0x5E, 0x7C, 0x16], red: [0xB0, 0x2E, 0x26],
    black: [0x1D, 0x1D, 0x21],
  }
  const names = Object.keys(expected)
  for (let i = 0; i < 16; i++) {
    const byNum = buildVanillaMobModel('sheep', hasTexAll, { sheepColor: i })
    const byName = buildVanillaMobModel('sheep', hasTexAll, { sheepColor: names[i] })
    const tintNum = byNum.parts.find(p => p.name === 'wool').elements[0].faces.up.tint
    const tintName = byName.parts.find(p => p.name === 'wool').elements[0].faces.up.tint
    assert.deepEqual(tintNum, tintName, `sheep color ${i} (${names[i]}) matches name`)
    for (let c = 0; c < 3; c++) {
      assert.ok(tintNum[c] >= 0 && tintNum[c] <= 1, `sheep ${names[i]} channel ${c}=${tintNum[c]} in 0..1`)
      assert.ok(Math.abs(tintNum[c] - expected[names[i]][c] / 255) < 1e-9)
    }
  }
  const white = buildVanillaMobModel('sheep', hasTexAll).parts.find(p => p.name === 'wool').elements[0].faces.up.tint
  const red = buildVanillaMobModel('sheep', hasTexAll, { sheepColor: 14 }).parts.find(p => p.name === 'wool').elements[0].faces.up.tint
  assert.notDeepEqual(white, red, 'default white differs from red tint')
})

test('shulker colors accept numeric 0..15 and 16/default; collar only when tamed and tinted 0..1', () => {
  assert.deepEqual([...modelTextures(buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 11 }))], ['entity/shulker/shulker_blue'])
  assert.deepEqual([...modelTextures(buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 11, isBaby: true }))], ['entity/shulker/shulker_blue'])
  assert.deepEqual([...modelTextures(buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 16 }))], ['entity/shulker/shulker'])
  assert.deepEqual([...modelTextures(buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 'default' }))], ['entity/shulker/shulker'])
  assert.deepEqual([...modelTextures(buildVanillaMobModel('shulker', hasTexAll, { shulkerColor: 'lime' }))], ['entity/shulker/shulker_lime'])

  for (const id of ['wolf', 'cat']) {
    const plain = buildVanillaMobModel(id, hasTexAll)
    assert.ok(!plain.parts.some(p => p.name === 'collar'), `${id}: untamed has no collar part`)
    assert.ok(![...modelTextures(plain)].some(t => t.includes('collar')), `${id}: untamed has no collar texture`)
    // 26.3：未驯服即使提供 collarColor 也不渲染项圈
    for (const opts of [{ collarColor: 14 }, { collarColor: 0 }, { angry: true }]) {
      const untamed = buildVanillaMobModel(id, hasTexAll, opts)
      assert.ok(!untamed.parts.some(p => p.name === 'collar'), `${id} ${JSON.stringify(opts)}: untamed has no collar`)
      assert.ok(![...modelTextures(untamed)].some(t => t.includes('collar')), `${id} ${JSON.stringify(opts)}: untamed has no collar texture`)
    }
    for (const opts of [{ tamed: true }, { tamed: true, collarColor: 14 }]) {
      const tamed = buildVanillaMobModel(id, hasTexAll, opts)
      const collarPart = tamed.parts.find(p => p.name === 'collar')
      assert.ok(collarPart, `${id} ${JSON.stringify(opts)}: collar part present`)
      assert.ok(collarPart.transparent, `${id}: collar is an isolated transparent tint layer`)
      const tex = modelTextures(tamed)
      assert.ok([...tex].some(t => t.includes('collar')), `${id}: collar texture used`)
      const faces = Object.values(collarPart.elements[0].faces)
      assert.ok(faces.length >= 1, `${id}: collar has faces`)
      const tint = faces[0].tint
      assert.ok(Array.isArray(tint) && tint.length === 3, `${id}: collar tinted`)
      for (const f of faces) {
        assert.ok(Array.isArray(f.tint) && f.tint.length === 3, `${id}: every collar face tinted`)
        for (const c of f.tint) assert.ok(c >= 0 && c <= 1, `${id}: collar tint channel ${c} in 0..1`)
      }
      assert.ok(Math.abs(tint[0] - 0xB0 / 255) < 1e-6 && Math.abs(tint[2] - 0x26 / 255) < 1e-6, `${id}: default/red collar tint`)
    }
    const whiteCollar = buildVanillaMobModel(id, hasTexAll, { tamed: true, collarColor: 0 }).parts.find(p => p.name === 'collar')
    const whiteTint = Object.values(whiteCollar.elements[0].faces)[0].tint
    assert.ok(Math.abs(whiteTint[0] - 0xF9 / 255) < 1e-6, `${id}: collarColor 0 maps to 26.3 white F9FFFE`)
    const angry = buildVanillaMobModel(id, hasTexAll, { angry: true, collarColor: 14 })
    assert.ok(!angry.parts.some(p => p.name === 'collar'), `${id}: angry untamed still has no collar`)
  }
})

test('entities.js: NBT numeric Color / CollarColor (0..15) mapped to dye names', () => {
  const sheep = extractEntityVisualMeta({ id: 'minecraft:sheep', nbt: { Color: ['Byte', 14] } })
  assert.equal(sheep.sheepColor, 'red')
  const sheepPlain = extractEntityVisualMeta({ id: 'sheep', nbt: { Color: 0 } })
  assert.equal(sheepPlain.sheepColor, 'white')
  const shulker = extractEntityVisualMeta({ id: 'minecraft:shulker', nbt: { Color: ['Int', 11] } })
  assert.equal(shulker.shulkerColor, 'blue')
  const shulkerDefault = extractEntityVisualMeta({ id: 'shulker', nbt: { Color: 16 } })
  assert.equal(shulkerDefault.shulkerColor, 'default')
  const wolf = extractEntityVisualMeta({ id: 'wolf', nbt: { CollarColor: ['Byte', 5] } })
  assert.equal(wolf.collarColor, 'lime')
  const cat = extractEntityVisualMeta({ id: 'cat', collarColor: 14 })
  assert.equal(cat.collarColor, 'red')
  const named = extractEntityVisualMeta({ id: 'sheep', nbt: { Color: ['String', 'minecraft:light_blue'] } })
  assert.equal(named.sheepColor, 'light_blue')
})

test('entities.js: variant reads NBT variant / Variant / Type consistently with the render pipeline', () => {
  assert.equal(extractEntityVisualMeta({ id: 'cow', nbt: { variant: ['String', 'minecraft:warm'] } }).variant, 'warm')
  assert.equal(extractEntityVisualMeta({ id: 'cow', nbt: { Variant: ['String', 'cold'] } }).variant, 'cold')
  assert.equal(extractEntityVisualMeta({ id: 'sheep', nbt: { Type: ['String', 'warm'] } }).variant, 'warm')
  const boat = extractEntityVisualMeta({ id: 'boat', nbt: { Type: ['String', 'oak'] } })
  assert.equal(boat.boatType, 'oak')
  assert.equal(boat.variant, '')
  // 乘客同时携带 NBT Variant 时也按统一口径读取
  const boatWithPassenger = extractEntityVisualMeta({
    id: 'oak_boat',
    nbt: {
      Passengers: ['List', [['Compound', { id: ['String', 'minecraft:pig'], Variant: ['String', 'warm'], IsBaby: ['Byte', 1] }]]],
    },
  })
  assert.equal(boatWithPassenger.passengers[0].variant, 'warm')
})

// ---- 变体与幼体变体贴图 ----

test('variants: cow/pig/chicken/cat/rabbit/parrot/horse/llama/axolotl/panda/fox/frog/strider/happy_ghast use real variant textures', () => {
  const firstTex = (id, opts) => [...modelTextures(buildVanillaMobModel(id, hasTexAll, opts))]
  assert.deepEqual(firstTex('cow', { variant: 'cold' }), ['entity/cow/cow_cold'])
  assert.deepEqual(firstTex('cow', { variant: 'warm' }), ['entity/cow/cow_warm'])
  assert.deepEqual(firstTex('cow', { variant: 'warm', isBaby: true }), ['entity/cow/cow_warm_baby'])
  assert.deepEqual(firstTex('cow', { variant: 'cold', isBaby: true }), ['entity/cow/cow_cold_baby'])
  assert.deepEqual(firstTex('mooshroom', { variant: 'brown' }), ['entity/cow/mooshroom_brown'])
  assert.deepEqual(firstTex('pig', { variant: 'cold' }), ['entity/pig/pig_cold'])
  assert.deepEqual(firstTex('pig', { variant: 'warm' }), ['entity/pig/pig_warm'])
  assert.deepEqual(firstTex('chicken', { variant: 'cold' }), ['entity/chicken/chicken_cold'])
  assert.deepEqual(firstTex('chicken', { variant: 'warm', isBaby: true }), ['entity/chicken/chicken_warm_baby'])
  assert.deepEqual(firstTex('cat', { variant: 'black' }), ['entity/cat/cat_black'])
  assert.deepEqual(firstTex('cat', { variant: 'calico', isBaby: true }), ['entity/cat/cat_calico_baby'])
  assert.deepEqual(firstTex('cat', { variant: 10 }), ['entity/cat/cat_all_black'])
  assert.deepEqual(firstTex('rabbit', { variant: 'white' }), ['entity/rabbit/rabbit_white'])
  assert.deepEqual(firstTex('rabbit', { variant: 1, isBaby: true }), ['entity/rabbit/rabbit_white_baby'])
  assert.deepEqual(firstTex('parrot', { variant: 'blue' }), ['entity/parrot/parrot_blue'])
  assert.deepEqual(firstTex('parrot', { variant: 3 }), ['entity/parrot/parrot_yellow_blue'])
  assert.deepEqual(firstTex('horse', { variant: 'white' }), ['entity/horse/horse_white'])
  assert.deepEqual(firstTex('horse', { variant: 1, isBaby: true }), ['entity/horse/horse_creamy_baby'])
  assert.deepEqual(firstTex('llama', { variant: 'creamy' }), ['entity/llama/llama_creamy'])
  assert.deepEqual(firstTex('llama', { variant: 'white', isBaby: true }), ['entity/llama/llama_white_baby'])
  assert.deepEqual(firstTex('axolotl', { variant: 'blue' }), ['entity/axolotl/axolotl_blue'])
  assert.deepEqual(firstTex('axolotl', { variant: 'wild', isBaby: true }), ['entity/axolotl/axolotl_wild_baby'])
  assert.deepEqual(firstTex('panda', { variant: 'brown' }), ['entity/panda/panda_brown'])
  assert.deepEqual(firstTex('panda', { variant: 'worried', isBaby: true }), ['entity/panda/worried_panda_baby'])
  assert.deepEqual(firstTex('fox', { variant: 'snow' }), ['entity/fox/fox_snow'])
  assert.deepEqual(firstTex('fox', { variant: 'sleep', isBaby: true }), ['entity/fox/fox_sleep_baby'])
  assert.deepEqual(firstTex('frog', { variant: 'cold' }), ['entity/frog/frog_cold'])
  assert.deepEqual(firstTex('frog', { variant: 'warm' }), ['entity/frog/frog_warm'])
  assert.deepEqual(firstTex('strider', { variant: 'cold', isBaby: true }), ['entity/strider/strider_cold_baby'])
  assert.deepEqual(firstTex('happy_ghast', { isBaby: true }), ['entity/ghast/happy_ghast_baby'])
  const zv = firstTex('zombie_villager', { isBaby: true, villagerType: 'desert' })
  assert.ok(zv.includes('entity/zombie_villager/baby/desert'), `zombie_villager baby biome texture: ${zv}`)
  const wolf = firstTex('wolf', { variant: 'ashen', isBaby: true, angry: true })
  assert.ok(wolf.includes('entity/wolf/wolf_ashen_angry_baby'), `wolf variant texture: ${wolf}`)
})

// ---- 重点生物尺寸与 UV 原点 / 整图层处理 ----

test('key mobs align to 26.3 javap geometry/texOffs (cow, pig, sheep, chicken, villager, iron_golem, warden, ravager, dragon, horse)', () => {
  const get = (id, opts = {}) => buildVanillaMobModel(id, hasTexAll, opts)
  const legParts = m => m.parts.filter(p => /^leg\d+$/.test(p.name))

  // ---- 牛：CowModel.createBaseCowModel（4 条腿，前 z=-5 / 后 z=7，身 y=12..22，头 y=16..24）----
  const cow = get('cow')
  assert.deepEqual(partBoxDims(cow.parts.find(p => p.name === 'head')), [8, 8, 6], 'cow head 8x8x6 @(0,0)')
  assert.deepEqual(partBoxDims(cow.parts.find(p => p.name === 'nose')), [6, 3, 1], 'cow snout 6x3x1 @(1,33)')
  assert.deepEqual(cow.parts.find(p => p.name === 'nose').elements[0].faces.south.uv, [0.5, 8.5, 2, 9.25], 'cow snout UV @(1,33)')
  assert.deepEqual(partBoxDims(cow.parts.find(p => p.name === 'horns')), [1, 3, 1], 'cow horns 1x3x1 @(22,0)')
  expectRenderedDims(cow, 'body', [12, 10, 18], 'cow body 12x10x18 @(18,4)')
  assert.equal(legParts(cow).length, 4, 'cow has 2x2 = 4 legs')
  assert.deepEqual(partBoxDims(legParts(cow)[0]), [4, 12, 4], 'cow leg 4x12x4')
  assert.ok(renderedElementBox(cow, 'leg1').minZ > 0 && renderedElementBox(cow, 'leg3').maxZ < 0, 'cow front legs z=+5, hind legs z=-7 after flip')
  assert.ok(renderedElementBox(cow, 'leg1').maxY <= renderedElementBox(cow, 'body').minY + 1e-6, 'cow body sits on legs (no 2px gap)')
  assert.ok(renderedElementBox(cow, 'leg1').maxY >= renderedElementBox(cow, 'body').minY - 1e-6, 'cow body touches leg top')

  // ---- 幼年牛：独立 BabyCowModel ----
  const cowBaby = get('cow', { isBaby: true })
  assert.deepEqual(partBoxDims(cowBaby.parts.find(p => p.name === 'head')), [6, 6, 5], 'baby cow head 6x6x5 @(0,18)')
  assert.deepEqual(partBoxDims(cowBaby.parts.find(p => p.name === 'nose')), [4, 3, 1], 'baby cow snout 4x3x1 @(12,29)')
  assert.deepEqual(partBoxDims(cowBaby.parts.find(p => p.name === 'body')), [8, 6, 12], 'baby cow body 8x6x12 @(0,0)')
  assert.equal(legParts(cowBaby).length, 4, 'baby cow 4 legs')
  assert.deepEqual(partBoxDims(legParts(cowBaby)[0]), [3, 6, 3], 'baby cow leg 3x6x3')
  assert.ok(modelTextures(cowBaby).has('entity/cow/cow_temperate_baby'), 'baby cow uses cow_temperate_baby')

  // ---- 蘑菇牛 / 猪 ----
  const mooshroom = get('mooshroom', { variant: 'brown' })
  assert.deepEqual(partBoxDims(mooshroom.parts.find(p => p.name === 'head')), [8, 8, 6], 'mooshroom head 8x8x6')
  assert.deepEqual(partBoxDims(mooshroom.parts.find(p => p.name === 'nose')), [6, 3, 1], 'mooshroom snout 6x3x1')
  expectRenderedDims(mooshroom, 'body', [12, 10, 18], 'mooshroom body 12x10x18')
  assert.equal(legParts(mooshroom).length, 4, 'mooshroom 4 legs')

  const pig = get('pig')
  assert.deepEqual(partBoxDims(pig.parts.find(p => p.name === 'head')), [8, 8, 8], 'pig head 8x8x8 @(0,0)')
  assert.deepEqual(partBoxDims(pig.parts.find(p => p.name === 'nose')), [4, 3, 1], 'pig snout 4x3x1 @(16,16)')
  expectRenderedDims(pig, 'body', [10, 8, 16], 'pig body 10x8x16 @(28,8)')
  assert.equal(legParts(pig).length, 4, 'pig 4 legs')
  assert.deepEqual(partBoxDims(legParts(pig)[0]), [4, 6, 4], 'pig leg 4x6x4 @(0,16)')
  assert.ok(Math.abs(renderedElementBox(pig, 'leg1').maxY - renderedElementBox(pig, 'body').minY) < 1e-6, 'pig body sits on legs (no gap)')
  const pigBaby = get('pig', { isBaby: true })
  assert.deepEqual(partBoxDims(pigBaby.parts.find(p => p.name === 'body')), [7, 6, 9], 'baby pig body 7x6x9 @(0,0)')
  assert.deepEqual(partBoxDims(pigBaby.parts.find(p => p.name === 'nose')).map(v => Math.round(v * 100) / 100), [3.03, 2.03, 1.03], 'baby pig snout 3x2x1 @(6,27) + deformation')
  assert.equal(legParts(pigBaby).length, 4, 'baby pig 4 legs')
  assert.deepEqual(partBoxDims(legParts(pigBaby)[0]), [2, 2, 2], 'baby pig leg 2x2x2')

  // ---- 羊 ----
  const sheep = get('sheep')
  assert.deepEqual(partBoxDims(sheep.parts.find(p => p.name === 'head')), [6, 6, 8], 'sheep head 6x6x8 @(0,0)')
  expectRenderedDims(sheep, 'body', [8, 6, 16], 'sheep body 8x6x16 @(28,8)')
  assert.deepEqual(partBoxDims(sheep.parts.find(p => p.name === 'leg_rightFront')), [4, 12, 4], 'sheep leg 4x12x4')
  assert.ok(modelTextures(sheep).has('entity/sheep/sheep_wool'), 'sheep wool layer uses sheep_wool')
  const sheepBaby = get('sheep', { isBaby: true })
  assert.deepEqual(partBoxDims(sheepBaby.parts.find(p => p.name === 'head')), [5, 5, 5], 'baby sheep head 5x5x5 @(0,0)')
  assert.deepEqual(partBoxDims(sheepBaby.parts.find(p => p.name === 'body')), [6, 4, 9], 'baby sheep body 6x4x9 @(0,10)')
  assert.ok(modelTextures(sheepBaby).has('entity/sheep/sheep_wool_baby'), 'baby sheep wool uses sheep_wool_baby')

  // ---- 鸡（成年 AdultChickenModel / 幼年独立 BabyChickenModel 16x16）----
  const chicken = get('chicken')
  assert.equal(chicken.parts.find(p => p.name === 'body').elements[0].faces.south.texture, 'entity/chicken/chicken_temperate')
  assert.deepEqual(partBoxDims(chicken.parts.find(p => p.name === 'body')), [6, 8, 6], 'chicken body 6x8x6 @(0,9)')
  assert.deepEqual(partBoxDims(chicken.parts.find(p => p.name === 'head')), [4, 6, 3], 'chicken head 4x6x3 @(0,0)')
  assert.deepEqual(partBoxDims(chicken.parts.find(p => p.name === 'right_wing')), [1, 4, 6], 'chicken wing 1x4x6 @(24,13)')
  const chickenBaby = get('chicken', { isBaby: true })
  assert.deepEqual(partBoxDims(chickenBaby.parts.find(p => p.name === 'body')), [4, 4, 4], 'baby chicken body 4x4x4 @(0,0)')
  assert.deepEqual(Object.keys(chickenBaby.parts.find(p => p.name === 'right_wing').elements[0].faces), ['up'], 'baby chicken flat wing uses original up face')
  assert.ok(modelTextures(chickenBaby).has('entity/chicken/chicken_temperate_baby'), 'baby chicken uses 16x16 baby texture')

  // ---- 村民（成年 arms 4x8x4 x2 + 8x4x4，交叉旋转；幼年独立 BabyVillagerModel + villager_baby 底图）----
  const villager = get('villager')
  assert.deepEqual(partBoxDims(villager.parts.find(p => p.name === 'head')), [8, 10, 8], 'villager head 8x10x8 @(0,0)')
  const arms = villager.parts.find(p => p.name === 'arms')
  assert.equal(arms.elements.length, 3, 'villager arms 3 cubes')
  assert.deepEqual(partBoxDims(arms, 0), [4, 8, 4], 'villager right arm 4x8x4 @(44,22)')
  assert.deepEqual(partBoxDims(arms, 1), [4, 8, 4], 'villager left arm 4x8x4 @(44,22) mirrored')
  assert.deepEqual(partBoxDims(arms, 2), [8, 4, 4], 'villager crossed forearms 8x4x4 @(40,38)')
  assert.ok(Math.abs(arms.rotation[0] - (-42.972)) < 1e-3, 'villager arms xRot=-0.75rad≈-42.972°')
  assert.deepEqual(arms.pivot, [0, 21, 1], 'villager arms pivot vertically flipped from PartPose.offset(0,3,-1)')
  const villagerBaby = get('villager', { isBaby: true })
  assert.deepEqual(partBoxDims(villagerBaby.parts.find(p => p.name === 'head')), [8, 8, 7], 'baby villager head 8x8x7 @(0,0)')
  assert.deepEqual(partBoxDims(villagerBaby.parts.find(p => p.name === 'body')), [4, 5, 3], 'baby villager body 4x5x3 @(0,15)')
  assert.deepEqual(partBoxDims(villagerBaby.parts.find(p => p.name === 'right_hand'), 0).map(v => Math.round(v * 100) / 100), [2, 4, 2], 'baby villager hand 2x4x2 @(36,15)')
  assert.deepEqual(partBoxDims(villagerBaby.parts.find(p => p.name === 'middlearm_r1')).map(v => Math.round(v * 100) / 100), [4, 2, 2], 'baby villager middle arm 4x2x2 @(24,17)')
  assert.ok(modelTextures(villagerBaby).has('entity/villager/villager_baby'), 'baby villager base = villager_baby')

  // ---- 狼 / 猫 / 马 ----
  const wolf = get('wolf')
  assert.deepEqual(partBoxDims(wolf.parts.find(p => p.name === 'head')), [6, 6, 4], 'wolf head 6x6x4 @(0,0)')
  expectRenderedDims(wolf, 'body', [6, 6, 9], 'wolf body 6x6x9 @(18,14)')
  assert.deepEqual(partBoxDims(wolf.parts.find(p => p.name === 'leg_rightFront')), [2, 8, 2], 'wolf leg 2x8x2')
  assert.equal(wolf.parts.filter(p => p.name.startsWith('leg_')).length, 4, 'wolf 4 legs')
  const wolfBaby = get('wolf', { isBaby: true })
  assert.deepEqual(partBoxDims(wolfBaby.parts.find(p => p.name === 'body')), [6, 4, 8], 'baby wolf body 6x4x8 @(0,0)')
  assert.deepEqual(partBoxDims(wolfBaby.parts.find(p => p.name === 'leg_rightFront')), [2, 3, 2], 'baby wolf leg 2x3x2')
  assert.ok(modelTextures(wolfBaby).has('entity/wolf/wolf_baby'), 'baby wolf uses wolf_baby 32x32')

  const cat = get('cat')
  expectRenderedDims(cat, 'head', [4, 3.2, 4], 'cat head 5x4x5 scaled by CAT_TRANSFORMER 0.8')
  expectRenderedDims(cat, 'body', [3.2, 4.8, 12.8], 'cat body 4x6x16 scaled by 0.8 and rotated 90°')
  assert.deepEqual(cat.parts.find(p => p.name === 'body').elements[0].faces.south.uv, [6.5, 3, 7.5, 11], 'cat body texOffs(20,0)')
  const catBaby = get('cat', { isBaby: true })
  assert.deepEqual(partBoxDims(catBaby.parts.find(p => p.name === 'body')), [4, 3, 7], 'baby cat body 4x3x7 @(0,8)')
  assert.deepEqual(partBoxDims(catBaby.parts.find(p => p.name === 'head')), [5, 4, 4], 'baby cat head 5x4x4 @(0,0)')
  assert.ok(Math.abs(catBaby.parts.find(p => p.name === 'tail').rotation[0] - (-32.5)) < 1e-3, 'baby cat tail xRot=-0.567rad')
  assert.ok(modelTextures(catBaby).has('entity/cat/cat_tabby_baby'), 'baby cat uses 32x32 baby texture')

  const horse = get('horse')
  assert.deepEqual(partBoxDims(horse.parts.find(p => p.name === 'head'), 0), [6.6, 5.5, 7.7], 'horse head 6x5x7 × 1.1 @(0,13)')
  expectRenderedDims(horse, 'body', [11.11, 11.11, 24.31], 'horse body 10x10x22 +0.05 × 1.1 @(0,32)')
  expectRenderedDims(horse, 'leg_rightFront', [4.4, 12.1, 4.4], 'horse leg 4x11x4 × 1.1 @(48,21)')
  const horseBaby = get('horse', { isBaby: true })
  assert.deepEqual(partBoxDims(horseBaby.parts.find(p => p.name === 'body')), [8, 7, 14], 'baby horse body 8x7x14 @(0,13)')
  assert.deepEqual(partBoxDims(horseBaby.parts.find(p => p.name === 'head')), [6, 4, 9], 'baby horse head 6x4x9 @(0,0)')
  assert.deepEqual(partBoxDims(horseBaby.parts.find(p => p.name === 'leg_rightFront')), [3, 9, 3], 'baby horse leg 3x9x3')
  assert.ok(modelTextures(horseBaby).has('entity/horse/horse_brown_baby'), 'baby horse uses 64x64 baby texture')

  // ---- 兔 / 狐 幼年独立模型 ----
  const rabbitBaby = get('rabbit', { isBaby: true })
  assert.deepEqual(partBoxDims(rabbitBaby.parts.find(p => p.name === 'body')), [4, 3, 6], 'baby rabbit body 4x3x6 @(0,8)')
  assert.deepEqual(partBoxDims(rabbitBaby.parts.find(p => p.name === 'head')), [5, 4, 4], 'baby rabbit head 5x4x4 @(0,0)')
  assert.ok(modelTextures(rabbitBaby).has('entity/rabbit/rabbit_brown_baby'), 'baby rabbit uses 32x32 baby texture')
  const foxBaby = get('fox', { isBaby: true })
  assert.deepEqual(partBoxDims(foxBaby.parts.find(p => p.name === 'body')), [5, 4, 6], 'baby fox body 5x4x6 @(0,10)')
  assert.deepEqual(partBoxDims(foxBaby.parts.find(p => p.name === 'head')), [6, 5, 5], 'baby fox head 6x5x5 @(0,0)')
  assert.ok(modelTextures(foxBaby).has('entity/fox/fox_baby'), 'baby fox uses 32x32 baby texture')

  // ---- 铁傀儡：head 8x10x8 + nose 2x4x2，body 18x12x11 + waist 9x5x6，arms 4x30x6，legs 6x16x5，总高 43px=2.6875 blocks ----
  const golem = get('iron_golem')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'head'), 0), [8, 10, 8], 'iron golem head 8x10x8 @(0,0)')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'head'), 1), [2, 4, 2], 'iron golem nose 2x4x2 @(24,0)')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'body'), 0), [18, 12, 11], 'iron golem body 18x12x11 @(0,40)')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'body'), 1), [10, 6, 7], 'iron golem waist 9x5x6 @(0,70) inflate 0.5')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'rightArm')), [4, 30, 6], 'iron golem arm 4x30x6 @(60,21)')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'leftArm')), [4, 30, 6], 'iron golem arm 4x30x6 @(60,58)')
  assert.deepEqual(partBoxDims(golem.parts.find(p => p.name === 'rightLeg')), [6, 16, 5], 'iron golem leg 6x16x5 @(37,0)')
  assert.ok(Math.abs((golem.bounds[4] - golem.bounds[1]) - 2.6875) < 0.02, 'iron golem total height 43px = 2.6875 blocks')

  // ---- 劫掠兽：原版 RavagerModel texOffs（body 14x16x20 + 12x13x18，leg 8x37x8，horn 2x14x4 旋转63°）----
  const ravager = get('ravager')
  assert.deepEqual(partBoxDims(ravager.parts.find(p => p.name === 'head')), [16, 20, 16], 'ravager head 16x20x16 @(0,0)')
  assert.deepEqual(ravager.parts.find(p => p.name === 'head').elements[0].faces.south.uv, [2, 2, 4, 4.5], 'ravager head texOffs(0,0)')
  expectRenderedDims(ravager, 'body', [14, 20, 16], 'ravager body 14x16x20 @(0,55) rotated 90°')
  assert.equal(ravager.parts.find(p => p.name === 'body').elements.length, 2, 'ravager body has main + chest cube')
  assert.deepEqual(partBoxDims(ravager.parts.find(p => p.name === 'rightFrontLeg')), [8, 37, 8], 'ravager leg 8x37x8 @(64,0)')
  assert.deepEqual(partBoxDims(ravager.parts.find(p => p.name === 'right_horn')), [2, 14, 4], 'ravager horn 2x14x4 @(74,55)')
  assert.ok(Math.abs(ravager.parts.find(p => p.name === 'right_horn').rotation[0] - 63) < 1e-3, 'ravager horn rotation 1.0995574 rad')
  assert.deepEqual(partBoxDims(ravager.parts.find(p => p.name === 'mouth')), [16, 3, 16], 'ravager mouth 16x3x16 @(0,36)')

  // ---- 监守者：补 ribcage，tendrils/legs/heart 用原版 texOffs，heart 为 body 几何 + warden_heart ----
  const warden = get('warden')
  assert.ok(![...modelTextures(warden)].some(t => t.includes('bioluminescent')), 'warden does not use fully transparent bioluminescent layer')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'body')), [18, 21, 11], 'warden body 18x21x11 @(0,0)')
  assert.deepEqual(warden.parts.find(p => p.name === 'body').elements[0].faces.south.uv, [1.375, 1.375, 3.625, 4], 'warden body texOffs(0,0)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'head')), [16, 16, 10], 'warden head 16x16x10 @(0,32)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'right_ribcage')), [9, 21, 0.1], 'warden ribcage 9x21 flat @(90,11)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'left_ribcage')), [9, 21, 0.1], 'warden left ribcage 9x21 flat @(90,11)')
  assert.equal(warden.parts.find(p => p.name === 'tendrils').elements.length, 2, 'warden tendrils 2 flat planes @(52,32)/(58,0)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'rightArm')), [8, 28, 8], 'warden arm 8x28x8 @(44,50)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'leftArm')), [8, 28, 8], 'warden arm 8x28x8 @(0,58)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'rightLeg')), [6, 13, 6], 'warden leg 6x13x6 @(76,48)')
  assert.deepEqual(partBoxDims(warden.parts.find(p => p.name === 'leftLeg')), [6, 13, 6], 'warden leg 6x13x6 @(76,76)')
  const heart = warden.parts.find(p => p.name === 'heart')
  assert.ok(heart.emissive && heart.transparent, 'warden heart part emissive + transparent sparse layer')
  assert.ok(Object.values(heart.elements[0].faces).every(f => f.texture === 'entity/warden/warden_heart'), 'warden heart uses warden_heart')
  assert.deepEqual(partBoxDims(heart), [18, 21, 11], 'warden heart reuses body geometry @(0,0)')
  assert.deepEqual(heart.elements[0].faces.south.uv, [1.375, 1.375, 3.625, 4], 'warden heart UV matches body texOffs(0,0)')

  // ---- 末影龙：26.3 EnderDragonModel.createBodyLayer texOffs（头/吻/眼/5 颈/12 尾/翼骨+翼膜）----
  const dragon = get('ender_dragon')
  const dHead = dragon.parts.find(p => p.name === 'head')
  assert.equal(dHead.elements.length, 6, 'dragon head has upperlip/upperhead/scales/nostrils')
  assert.deepEqual(partBoxDims(dHead, 0), [12, 5, 16], 'dragon upperlip 12x5x16 @(176,44)')
  assert.deepEqual(partBoxDims(dHead, 1), [16, 16, 16], 'dragon upperhead 16x16x16 @(112,30)')
  assert.deepEqual(dHead.elements[1].faces.south.uv, [8,2.875,9,3.875], 'dragon upperhead south UV @(112,30)')
  assert.deepEqual(partBoxDims(dragon.parts.find(p => p.name === 'jaw')), [12, 4, 16], 'dragon jaw 12x4x16 @(176,65)')
  assert.equal(dragon.parts.filter(p => /^neck\d+$/.test(p.name)).length, 5, 'dragon 5 neck segments')
  assert.equal(dragon.parts.filter(p => /^tail\d+$/.test(p.name)).length, 12, 'dragon 12 tail segments')
  assert.deepEqual(partBoxDims(dragon.parts.find(p => p.name === 'body')), [24, 24, 64], 'dragon body 24x24x64 @(0,0)')
  const wingR = dragon.parts.find(p => p.name === 'wingRight')
  assert.deepEqual(partBoxDims(wingR, 0), [56, 8, 8], 'dragon wing bone 56x8x8 @(112,88)')
  assert.deepEqual(partBoxDims(wingR, 1), [56, 0.1, 56], 'dragon wing membrane flat 56x56 @(-56,88)')
  assert.deepEqual(Object.keys(wingR.elements[1].faces), ['up'], 'dragon wing membrane uses original up face')
  // flipZModel 只翻转几何 z，up 面四角点保持 26.3 Cube.polygons 的原版方向
  assert.deepEqual(wingR.elements[1].faces.up.uv, [0, 5.5, 3.5, 9], 'dragon wing membrane UV from texOffs(-56,88)')
  assert.deepEqual(dragon.parts.find(p => p.name === 'wingRightTip').elements[1].faces.up.uv, [0, 9, 3.5, 12.5], 'dragon wing tip membrane UV @(-56,144)')
  assert.equal(dragon.parts.filter(p => /Leg$|LegTip$|Foot$/.test(p.name)).length, 12, 'dragon 4 legs × 3 segments')
  const eyes = dragon.parts.find(p => p.name === 'eyes')
  assert.ok(eyes.emissive && eyes.transparent, 'dragon eyes part emissive + transparent sparse layer')
  assert.ok(Object.values(eyes.elements[0].faces).every(f => f.texture === 'entity/enderdragon/dragon_eyes'), 'dragon eyes use dragon_eyes')
  assert.deepEqual(eyes.elements[0].faces.south.uv, [8, 2.875, 9, 3.875], 'dragon eyes reuse upperhead UV @(112,30)')
})

test('26.3 young animals use their own layer, composed pivots and unscaled texture dimensions', () => {
  const baby = id => buildVanillaMobModel(id, hasTexAll, { isBaby: true })
  const part = (model, name) => model.parts.find(p => p.name === name)
  for (const [id, dimensions, uv] of [
    ['camel', [9, 8, 16], [4, 7.5, 6.25, 9.5]],
    ['polar_bear', [8, 7, 12], [3, 5.25, 5, 7]],
    ['llama', [8, 6, 13], [3.25, 7, 5.25, 8.5]],
    ['nautilus', [5, 4, 7], [1.75, 7.75, 3, 8.75]],
    ['axolotl', [4, 2, 6], [3, 3, 5, 4]],
  ]) {
    const body = part(baby(id), 'body')
    assert.deepEqual(partBoxDims(body), dimensions, id)
    assert.deepEqual(body.elements[0].faces.south.uv, uv, id)
  }
  assert.deepEqual(part(baby('camel'), 'head').pivot, [0, 16, 7.5])
  const horn = part(baby('goat'), 'left_horn')
  assert.ok(Math.abs(horn.rotation[0] - 2.5) < 0.01)
  assert.ok(Math.abs(horn.pivot[2] - 4.54) < 0.001)
  const bear = part(buildVanillaMobModel('polar_bear', hasTexAll), 'body')
  assert.deepEqual(partBoxDims(bear), [16.8, 16.8, 13.2])
  assert.deepEqual(bear.elements[0].faces.south.uv, [1.375, 7.5, 3.125, 11])
  for (const id of ['hoglin', 'zoglin', 'nautilus']) {
    assert.ok([...modelTextures(baby(id))].every(path => path.endsWith('_baby')), id)
  }
})

test('adult-only texture packs retain their UV layout when rendering young animals', () => {
  for (const id of ['camel', 'polar_bear', 'hoglin', 'piglin', 'zombified_piglin', 'zombie', 'husk', 'drowned']) {
    const hasAdult = path => !path.endsWith('_baby')
    const adult = buildVanillaMobModel(id, hasAdult)
    const baby = buildVanillaMobModel(id, hasAdult, { isBaby: true })
    assert.deepEqual(baby.parts.map(p => p.elements.map(e => e.faces)), adult.parts.map(p => p.elements.map(e => e.faces)), id)
    assert.ok(Math.abs(adult.bounds[4] / 2 - baby.bounds[4]) < 1e-5, id)
  }
})

test('26.3 fish keep flat fins, original offsets and separate rotations', () => {
  const cod = buildVanillaMobModel('cod', hasTexAll)
  const tail = cod.parts.find(p => p.name === 'tail_fin')
  assert.deepEqual(partBoxDims(tail), [0.002, 4, 4])
  assert.deepEqual(Object.keys(tail.elements[0].faces), ['west', 'east'])
  const fin = cod.parts.find(p => p.name === 'right_fin')
  assert.ok(Math.abs(fin.rotation[2] - 45) < 0.001)
  assert.deepEqual(fin.elements[0].faces.up.uv, [12, 0.5, 13, 1.5])
  assert.deepEqual(fin.elements[0].faces.down.uv, [13, 1.5, 14, 0.5])
  const salmon = buildVanillaMobModel('salmon', hasTexAll)
  const right = salmon.parts.find(p => p.name === 'right_fin').elements[0]
  assert.deepEqual(right.faces.down.uv, [0, 1, 1, 0])
  assert.deepEqual(Object.keys(right.faces), ['down'])
  const tropical = buildVanillaMobModel('tropical_fish', path => path.endsWith('tropical_b'))
  assert.ok(tropical.parts.some(p => p.name === 'bottom_fin'))
})

test('26.3 humanoids retain mirrored legs, ear children, composed hat and posed outer arms', () => {
  const get = (id, name, isBaby = false) =>
    buildVanillaMobModel(id, hasTexAll, { isBaby }).parts.find(p => p.name === name)
  assert.deepEqual(partBoxDims(get('skeleton', 'rightLeg')), [2, 12, 2])
  assert.deepEqual(get('skeleton', 'leftLeg').elements[0].faces.south.uv, [1, 9, 0.5, 15])
  assert.deepEqual(get('zombified_piglin', 'right_ear', true).pivot.slice(0, 2), [-5.2, 11.25])
  assert.deepEqual(partBoxDims(get('piglin', 'rightArm', true)), [2, 5, 3])
  assert.deepEqual(get('drowned', 'overlay_rightArm', true).rotation, get('drowned', 'rightArm', true).rotation)
  assert.deepEqual(partBoxDims(get('zombie', 'head', true), 1), [6.5, 6.5, 6.5])
  assert.ok(Math.abs(get('witch', 'hat4').rotation[1] - 1.0926) < 0.001)
  assert.deepEqual(partBoxDims(get('witch', 'hat_rim')), [15, 15, 0.9375])
})

test('mobBox emissive option is honored and propagates to part.emissive', () => {
  const el = mobBox('entity/test', [0, 0, 0], [4, 4, 4], [64, 64], 0, 0, { emissive: true })
  assert.equal(el.emissive, true)
  const plain = mobBox('entity/test', [0, 0, 0], [4, 4, 4], [64, 64], 0, 0)
  assert.equal(plain.emissive, false)
  const creeper = buildVanillaMobModel('creeper', hasTexAll, { charged: true })
  const armor = creeper.parts.find(p => p.name === 'armor')
  assert.ok(armor && armor.emissive, 'charged creeper armor part emissive')
})
