import { decodePngRgba, resolveBlockItemModel, resolveBlockStateModel, vanillaAssetId } from './mc-assets.mjs'
import { entityBox } from './mc-icon-renderer.mjs'
import { buildVanillaMobModel } from './mc-mob-models.mjs'
import { validate } from './store.mjs'

const sizes = new WeakMap()
const zero = Object.freeze([0, 0, 0])
const unit = Object.freeze([1, 1, 1])
const texturePath = path => 'assets/minecraft/textures/' + path + '.png'
const add = (a, b) => a.map((v, i) => v + b[i])
const multiply = (a, k) => a.map(v => v * k)
const scalar = n => [n, n, n]
const record = value => value && typeof value === 'object' && !Array.isArray(value)

// Litematic compounds retain their NBT [type, value] tags. Descriptors can also
// contain already extracted values, including ordinary arrays of pose angles.
function unwrapTag(value) {
  let current = value
  for (let depth = 0; depth < 8; depth++) {
    if (!Array.isArray(current) || current.length !== 2 ||
      !Number.isInteger(current[0]) || current[0] < 1 || current[0] > 12) break
    current = current[1]
  }
  return current
}

function tag(obj, name) {
  return unwrapTag(obj?.[name])
}

function list(value, limit) {
  const unwrapped = unwrapTag(value)
  const values = record(unwrapped) && Array.isArray(unwrapped.items) ? unwrapped.items : unwrapped ?? []
  validate(Array.isArray(values) && values.length <= limit, '实体列表无效或过长')
  return values
}

function spend(budget, count) {
  budget.remaining -= count
  validate(budget.remaining >= 0, '累计模型元素不能超过 40000')
}

function part(name, elements, options = {}) {
  return { name, pivot: zero, rotation: zero, scale: unit, offset: zero,
    emissive: false, transparent: false, cutout: true, elements, ...options }
}

// The block helper faces north. ModelPart's front faces south in entity space.
function cube(texture, size, from, dimensions, u = 0, v = 0, mirror = false) {
  const element = entityBox(texture, from, add(from, dimensions), size, u, v)
  const faces = element.faces
  const { north, south, west, east } = faces
  faces.south = north
  faces.north = south
  const [x, y, right, bottom] = faces.down.uv
  faces.down.uv = [x, bottom, right, y]
  if (mirror) {
    faces.west = east
    faces.east = west
    for (const face of Object.values(faces)) {
      const [left, top, right, bottom] = face.uv
      face.uv = [right, top, left, bottom]
    }
  }
  return element
}

function panel(texture, width, height, depth, uv = [0, 0, 16, 16]) {
  const faces = { south: { texture, uv }, north: { texture, uv } }
  if (depth) {
    faces.west = { texture, uv: [0, 0, 1, 16] }
    faces.east = { texture, uv: [15, 0, 16, 16] }
    faces.up = { texture, uv: [0, 0, 16, 1] }
    faces.down = { texture, uv: [0, 15, 16, 16] }
  }
  const to = [width / 2, height / 2, depth / 2]
  return { from: multiply(to, -1), to, faces }
}

function translated(element, delta) {
  const rotation = element.rotation
  return { ...element, from: add(element.from, delta), to: add(element.to, delta),
    rotation: rotation ? { ...rotation, origin: add(rotation.origin, delta) } : null }
}

function blockParts(archive, name, block, properties, scale, bottom, budget) {
  const model = resolveBlockStateModel(archive, block, properties, { remaining: budget.remaining })
  if (!archive && !model.parts.length) {
    model.parts.push({ rotX: 0, rotY: 0, elements: [cube('block/' + block, [64, 32], zero, scalar(16))] })
  }
  return model.parts.map(({ elements, rotX, rotY }, index) => part(name + ':' + block + ':' + index,
    elements.map(element => translated(element, [-8, -8, -8])), {
      rotation: [-rotX, rotY, 0], scale: scalar(scale), offset: [0, bottom + 8 * scale, 0],
      transparent: model.transparent, emissive: model.emissive, cutout: model.cutout
    }))
}

const cartBlocks = {
  hopper_minecart: ['hopper', { facing: 'down' }],
  chest_minecart: ['chest', { facing: 'north', type: 'single' }],
  furnace_minecart: ['furnace', { facing: 'north', lit: 'false' }],
  tnt_minecart: ['tnt', {}],
  command_block_minecart: ['command_block', { facing: 'north' }],
  spawner_minecart: ['spawner', {}]
}

function displayBlock(state) {
  if (!state) return null
  const name = vanillaAssetId(tag(state, 'Name') ?? state.block ?? state.name)
  if (!name) return null
  const properties = tag(state, 'Properties') ?? state.properties ?? {}
  validate(record(properties) && Object.keys(properties).length <= 64, '无效的展示方块属性')
  return [name, Object.fromEntries(Object.keys(properties).map(k => [k, tag(properties, k)]))]
}

function minecart(ctx) {
  const { archive, id, descriptor, nbt, pick, budget } = ctx
  const texture = pick('entity/minecart/minecart', 'entity/minecart')
  const size = [64, 32]
  const bottom = cube(texture, size, [-10, -8, -1], [20, 16, 2], 0, 10)
  const parts = [part('bottom', [bottom], { rotation: [90, 0, 0], offset: [0, 2, 0] })]
  for (const [name, x, z, angle] of [['front', -9, 0, 90], ['back', 9, 0, -90],
    ['left', 0, 7, 180], ['right', 0, -7, 0]]) {
    const wall = cube(texture, size, [-8, 3, -1], [16, 8, 2])
    parts.push(part(name, [wall], { offset: [x, 0, z], rotation: [0, -angle, 0] }))
  }
  const state = descriptor.displayState ?? tag(nbt, 'DisplayState') ?? tag(nbt, 'display_state')
  const display = displayBlock(state) ?? cartBlocks[id]
  if (display && display[0] !== 'air') {
    const offset = descriptor.displayOffset ?? tag(nbt, 'DisplayOffset') ?? tag(nbt, 'display_offset') ?? 6
    validate(Number.isFinite(offset) && Math.abs(offset) <= 65536, '无效的矿车偏移')
    parts.push(...blockParts(archive, 'display', ...display, 0.75, 4.5 + (offset - 6) * 0.75, budget))
  }
  return parts
}

function boat({ archive, id, descriptor, nbt, pick, hasTex, budget }) {
  const chest = id.includes('chest')
  const wood = vanillaAssetId(id.replace(/(?:^|_)(?:chest_)?(?:boat|raft)$/, '') ||
    descriptor.boatType || tag(nbt, 'Type') || 'oak') ?? 'oak'
  const raft = wood === 'bamboo' || id.endsWith('raft')
  const plain = 'entity/boat/' + wood
  const texture = chest ? pick('entity/chest_boat/' + wood, plain) : plain
  const size = [128, texture === plain ? 64 : 128]
  const box = (...args) => cube(texture, size, ...args)
  const parts = []
  // BoatModel uses +X as its bow. Turn each local pivot and its geometry to +Z.
  function place(name, elements, x, y, z, pitch = 0, yaw = 0) {
    parts.push(part(name, elements, { offset: [-z, y, x], rotation: [pitch, 90 - yaw, 0] }))
  }
  if (raft) {
    place('bottom', [box([-14, -10, -4], [28, 20, 4]), box([-14, -8, -8], [28, 16, 4])], 0, 0, 0, 90)
  } else {
    place('bottom', [box([-14, -8, -3], [28, 16, 3])], 0, 0, 0, 90)
    place('back', [box([-9, 0, -1], [18, 6, 2], 0, 19)], -15, 3, 0, 0, 90)
    place('front', [box([-8, 0, -1], [16, 6, 2], 0, 27)], 15, 3, 0, 0, -90)
    place('right', [box([-14, 0, -1], [28, 6, 2], 0, 35)], 0, 3, 9, 0, 180)
    place('left', [box([-14, 0, -1], [28, 6, 2], 0, 43)], 0, 3, -9)
  }
  // BoatModel/RaftModel define boxes with +Z along the shaft in +X-as-bow model space;
  // map to the renderer's entity space (x'=z, y'=-y+6px, z'=x). The rest pose keeps
  // animatePaddle's x=-37.5deg/y=0|180deg and the original z=11.25deg roll.
  const paddlePivotY = raft ? 10 : 11
  for (const left of [true, false]) {
    const [u, v] = raft ? [left ? 0 : 40, 24] : [62, left ? 0 : 20]
    const shaft = box([-5, -2, -1], [18, 2, 2], u, v)
    const blade = box([8, -3, left ? -1.001 : 0.001], [7, 6, 1], u, v)
    parts.push(part(left ? 'left_paddle' : 'right_paddle', [shaft, blade], {
      offset: [left ? 9 : -9, paddlePivotY, 3],
      rotation: left ? [8.9678, -6.8207, -36.9645] : [171.0322, -6.8207, -143.0355]
    }))
  }
  if (chest && texture !== plain) {
    place('chest', [box([-6, 0, -6], [12, 8, 12], 0, 76),
      box([-6, 8, -6], [12, 4, 12], 0, 59), box([-1, 5, 6], [2, 4, 1], 0, 59)],
    -8, raft ? 8 : 3, 0, 0, 90)
  } else if (chest && hasTex('entity/chest/normal')) {
    for (const p of blockParts(archive, 'chest', 'chest', { facing: 'south', type: 'single' }, 0.85, raft ? 8 : 3, budget)) {
      p.offset[2] = -8
      parts.push(p)
    }
  }
  return parts
}

function itemPart(ctx, item, scale, offset, rotation = zero, name = item.slot) {
  const { id } = item
  const model = resolveBlockItemModel(ctx.archive, id)
  const solid = model?.kind === '3d'
  validate((model?.elements?.length ?? 1) <= ctx.budget.remaining, '累计模型元素不能超过 40000')
  const elements = solid ? model.elements.map(element => translated(element, [-8, -8, -8]))
    : [panel(model?.texture ?? ctx.pick('item/' + id, 'block/' + id), 16, 16, 1)]
  if (model?.tint) {
    for (const element of elements) for (const face of Object.values(element.faces)) {
      if (!solid || face.tintindex >= 0) face.tint = model.tint.map(channel => channel / 255)
    }
  }
  return part(name, elements, { scale: scalar(scale), offset, rotation,
    transparent: /stained_glass|slime_block|honey_block|^ice$/.test(id) })
}

const directions = [
  { normal: [0, -1, 0], rotation: [90, 0, 0] },
  { normal: [0, 1, 0], rotation: [-90, 0, 0] },
  { normal: [0, 0, -1], rotation: [0, 180, 0] },
  { normal: [0, 0, 1], rotation: zero },
  { normal: [-1, 0, 0], rotation: [0, 90, 0] },
  { normal: [1, 0, 0], rotation: [0, -90, 0] }
]

function direction(ctx) {
  const facing = ctx.descriptor.facing ?? tag(ctx.nbt, 'Facing') ?? tag(ctx.nbt, 'facing') ?? 3
  validate(typeof facing === 'string' || Number.isInteger(facing), '无效的朝向')
  const index = typeof facing === 'string' && !/^\d$/.test(facing)
    ? ['down', 'up', 'north', 'south', 'west', 'east'].indexOf(facing) : Number(facing)
  validate(Number.isInteger(index) && directions[index], '无效的朝向')
  return index
}

// Convert a local roll followed by the wall transform to the renderer's XYZ order.
function frameRotation(facing, roll) {
  switch (facing) {
    case 0: return [90, roll, 0]
    case 1: return [-90, -roll, 0]
    case 2: return [0, 180, -roll]
    case 4: return [-90, 90 - roll, 90]
    case 5: return [90, -90 + roll, 90]
    default: return [0, 0, roll]
  }
}

function frame(ctx) {
  const { archive, id, descriptor, nbt, items, invisible, budget } = ctx
  const facing = direction(ctx)
  const item = items.find(i => i.slot === 'item') ?? items[0]
  const parts = []
  if (!invisible) {
    const map = item?.id === 'filled_map'
    const model = resolveBlockStateModel(archive, id, { map: String(map) }, { remaining: budget.remaining })
    for (const p of model.parts) {
      // Vanilla JSON faces north and occupies z=15..16 against the backing block.
      const [pitch, yaw] = directions[facing].rotation
      parts.push(part('frame', p.elements.map(el => translated(el, [-8, -8, -15.5])),
        { rotation: [-pitch, yaw + (pitch ? 0 : 180), 0] }))
    }
    if (!parts.length) {
      const board = panel('block/' + id, 10, 10, 0.5)
      const rim = [[-6, -6, 12, 1], [-6, 5, 12, 1], [-6, -5, 1, 10], [5, -5, 1, 10]]
        .map(([x, y, w, h]) => entityBox('block/birch_planks', [x, y, -0.5], [x + w, y + h, 0.5], [64, 32], 0, 0))
      parts.push(part('frame', [board, ...rim], { rotation: directions[facing].rotation }))
    }
  }
  if (item) {
    const turn = descriptor.itemRotation ?? tag(nbt, 'ItemRotation') ?? 0
    validate(Number.isInteger(turn) && turn >= 0 && turn <= 7, '无效的展示框旋转')
    const offset = multiply(directions[facing].normal, invisible ? 0.5 : 0.65)
    parts.push(itemPart(ctx, item, 0.5, offset, frameRotation(facing, -45 * turn), 'item'))
  }
  if (id === 'glow_item_frame') for (const p of parts) p.emissive = true
  return parts
}

const joints = {
  Head: [0, 23, 0], Body: [0, 24, 0], RightArm: [-5, 22, 0], LeftArm: [5, 22, 0],
  RightLeg: [-1.9, 12, 0], LeftLeg: [1.9, 12, 0], Base: zero
}
// 26.3 ArmorStand.DEFAULT_*_POSE: head/body are zero, limbs are intentionally
// offset from zero. An explicit all-zero Pose NBT record overrides every joint.
const restingPose = {
  Head: [0, 0, 0], Body: [0, 0, 0],
  RightArm: [-15, 0, 10], LeftArm: [-10, 0, -10],
  RightLeg: [1, 0, 1], LeftLeg: [-1, 0, -1]
}

const armorSlot = { helmet: 'head', chestplate: 'chest', leggings: 'legs', boots: 'feet' }

function armorStand(ctx) {
  const { descriptor, nbt, invisible, pick } = ctx
  const stand = descriptor.armorStand ?? descriptor
  const small = stand.small ?? stand.Small ?? tag(nbt, 'Small')
  const pose = stand.pose ?? stand.Pose ?? tag(nbt, 'Pose') ?? {}
  const texture = pick('entity/armorstand/armorstand', 'entity/armorstand/wood')
  const wood = (...args) => cube(texture, [64, 64], ...args)
  const parts = []
  function attach(name, joint, elements) {
    const angles = tag(pose, joint) ?? pose[joint[0].toLowerCase() + joint.slice(1)] ?? restingPose[joint] ?? zero
    const rotation = list(angles, 3).map(unwrapTag)
    validate(rotation.length === 3 && rotation.every(Number.isFinite), '盔甲架姿态无效')
    const pivot = joints[joint]
    parts.push(part(name, elements, { pivot, rotation, scale: scalar(small ? 0.5 : 1),
      offset: small ? multiply(pivot, -0.5) : zero }))
  }
  if (!invisible) {
    if (!(stand.noBasePlate ?? stand.NoBasePlate ?? tag(nbt, 'NoBasePlate'))) {
      attach('base_plate', 'Base', [wood([-6, 0, -6], [12, 1, 12], 0, 32)])
    }
    attach('head', 'Head', [wood([-1, 23, -1], [2, 7, 2])])
    attach('body', 'Body', [wood([-6, 21, -1.5], [12, 3, 3], 0, 26),
      wood([-3, 14, -1], [2, 7, 2], 16, 0), wood([1, 14, -1], [2, 7, 2], 48, 16),
      wood([-4, 12, -1], [8, 2, 2], 0, 48)])
    attach('right_leg', 'RightLeg', [wood([-2.9, 1, -1], [2, 11, 2], 8, 0)])
    attach('left_leg', 'LeftLeg', [wood([0.9, 1, -1], [2, 11, 2], 40, 16, true)])
    if (stand.showArms ?? stand.ShowArms ?? tag(nbt, 'ShowArms')) {
      attach('right_arm', 'RightArm', [wood([-7, 12, -1], [2, 12, 2], 24, 0)])
      attach('left_arm', 'LeftArm', [wood([5, 12, -1], [2, 12, 2], 32, 16, true)])
    }
  }
  for (const item of ctx.items) {
    const { slot, id } = item
    const joint = { head: 'Head', chest: 'Body', mainhand: 'RightArm', offhand: 'LeftArm' }[slot]
    const match = /^(leather|chainmail|iron|golden|diamond|netherite|turtle|copper)_(helmet|chestplate|leggings|boots)$/.exec(id)
    if (!match || armorSlot[match[2]] !== slot) {
      if (typeof joint !== 'string') continue
      const held = itemPart(ctx, item, 0.5, zero)
      const pos = slot === 'head' ? [0, 28, 0] : [slot === 'mainhand' ? -6 : 6, 13, 4]
      const elements = held.elements.map(el => {
        const scaled = { ...el, from: multiply(el.from, 0.5), to: multiply(el.to, 0.5) }
        if (el.rotation) scaled.rotation = { ...el.rotation, origin: multiply(el.rotation.origin, 0.5) }
        return translated(scaled, pos)
      })
      attach(slot, joint, elements)
      continue
    }
    const material = { golden: 'gold', turtle: 'turtle_scute' }[match[1]] ?? match[1]
    const leggings = slot === 'legs'
    const path = pick('entity/equipment/humanoid' + (leggings ? '_leggings/' : '/') + material,
      'models/armor/' + material + (leggings ? '_layer_2' : '_layer_1'))
    function armor(joint, from, dims, u, v, mirror = false) {
      const box = cube(path, [64, 32], from, dims, u, v, mirror)
      const inflate = leggings ? 0.5 : 1
      box.from = box.from.map(x => x - inflate)
      box.to = box.to.map(x => x + inflate)
      attach(slot + ':' + joint, joint, [box])
    }
    if (slot === 'head') armor('Head', [-4, 23, -4], [8, 8, 8], 0, 0)
    if (slot === 'chest' || leggings) armor('Body', [-4, 12, -2], [8, 12, 4], 16, 16)
    for (const left of [false, true]) {
      if (slot === 'chest') armor(left ? 'LeftArm' : 'RightArm', [left ? 4 : -8, 12, -2], [4, 12, 4], 40, 16, left)
      if (leggings || slot === 'feet') armor(left ? 'LeftLeg' : 'RightLeg', [left ? -0.1 : -3.9, 0, -2], [4, 12, 4], 0, 16, left)
    }
  }
  return parts
}

function painting(ctx) {
  const variant = tag(ctx.nbt, 'variant') ?? tag(ctx.nbt, 'Motive') ?? ctx.descriptor.variant ?? 'kebab'
  validate(typeof variant === 'string', '无效的画作 ID')
  const key = vanillaAssetId(variant.toLowerCase() || 'kebab') ?? 'kebab'
  const texture = ctx.pick('painting/' + key, 'painting/kebab')
  const [w, h] = ctx.getTexSize(texture) ?? [16, 16]
  const data = ctx.archive?.readEntry('data/minecraft/painting_variant/' + key + '.json')
  const info = data ? JSON.parse(data.toString('utf8')) : {}
  const width = info.width ? info.width * 16 : w
  const height = info.height ? info.height * 16 : h
  validate(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 &&
    width <= 1024 && height <= 1024, '无效的画幅尺寸')
  const canvas = panel(texture, width, height, 1)
  for (const [side, face] of Object.entries(canvas.faces)) {
    if (side !== 'south') face.texture = 'painting/back'
  }
  return [part('painting', [canvas], { rotation: directions[direction(ctx)].rotation })]
}

function crystal(ctx) {
  const texture = ctx.pick('entity/end_crystal/end_crystal', 'entity/endercrystal/endercrystal')
  const size = [64, 32]
  const parts = []
  if (tag(ctx.nbt, 'ShowBottom') ?? ctx.descriptor.showBottom ?? true) {
    parts.push(part('base', [cube(texture, size, [-6, 0, -6], [12, 4, 12], 0, 16)], { scale: scalar(2) }))
  }
  for (const [index, name] of ['outer_glass', 'inner_glass', 'core'].entries()) {
    const shell = cube(texture, size, [-4, -4, -4], [8, 8, 8], index === 2 ? 32 : 0)
    parts.push(part(name, [shell], { offset: [0, 24, 0], scale: scalar(2 * 0.875 ** index),
      rotation: [60, 45 + index * 45, 0], transparent: index < 2, emissive: true }))
  }
  return parts
}

function projectile(ctx) {
  const { id, pick } = ctx
  const pitch = ctx.descriptor.pitch ?? 0
  if (id === 'trident') {
    const texture = pick('entity/trident/trident', 'entity/trident')
    const box = (...args) => cube(texture, [32, 32], ...args)
    return [part('trident', [
      box([-0.5, -27, -0.5], [1, 25, 1], 0, 6),
      box([-1.5, -2, -0.5], [3, 2, 1], 4, 0),
      box([-2.5, -1, -0.5], [1, 4, 1], 4, 3),
      box([-0.5, 0, -0.5], [1, 4, 1]),
      box([1.5, -1, -0.5], [1, 4, 1], 4, 3, true)
    ], { rotation: [90 + pitch, 0, 0] })]
  }
  const texture = id === 'spectral_arrow'
    ? pick('entity/projectiles/arrow_spectral', 'entity/projectiles/spectral_arrow') : 'entity/projectiles/arrow'
  const size = ctx.getTexSize(texture) ?? [32, 32]
  const u = 16 / size[0]
  const v = 16 / size[1]
  const shaftFaces = {
    west: { texture, uv: [0, 0, 16 * u, 5 * v] },
    east: { texture, uv: [16 * u, 0, 32 * u, 5 * v] }
  }
  const parts = [['cross_1', 45], ['cross_2', 135]].map(([name, angle]) => {
    const shaft = {
      from: [0, -1.8, -10.8], to: [0, 1.8, 3.6],
      rotation: { axis: 'z', origin: zero, angle },
      faces: shaftFaces
    }
    return part(name, [shaft], { rotation: [pitch, 0, 0] })
  })
  const back = {
    from: [-1.8, -1.8, -9.9], to: [1.8, 1.8, -9.9],
    rotation: { axis: 'z', origin: zero, angle: 45 },
    faces: {
      south: { texture, uv: [5 * u, 5 * v, 10 * u, 10 * v] },
      north: { texture, uv: [0, 5 * v, 5 * u, 10 * v] }
    }
  }
  parts.push(part('back', [back], { rotation: [pitch, 0, 0] }))
  return parts
}

function mob(ctx) {
  const { id, descriptor, nbt, hasTex, getTexSize } = ctx
  const villager = tag(nbt, 'VillagerData')
  const tamed = Boolean(descriptor.tamed ?? tag(nbt, 'Tame') ?? tag(nbt, 'tamed'))
  const options = {
    isBaby: Boolean(descriptor.isBaby ?? (tag(nbt, 'IsBaby') || tag(nbt, 'Age') < 0)),
    variant: descriptor.variant ?? tag(nbt, 'variant') ?? tag(nbt, 'Variant'),
    villagerType: descriptor.villagerType ?? tag(villager, 'type'),
    villagerProfession: descriptor.villagerProfession ?? tag(villager, 'profession'),
    sheepColor: descriptor.sheepColor ?? tag(nbt, 'Color'),
    shulkerColor: descriptor.shulkerColor ?? tag(nbt, 'Color'),
    tamed,
    collarColor: tamed ? (descriptor.collarColor ?? tag(nbt, 'CollarColor') ?? 14) : undefined,
    charged: descriptor.charged ?? tag(nbt, 'powered'), angry: descriptor.angry, getTexSize
  }
  for (const field of ['variant', 'villagerType', 'villagerProfession']) {
    const value = options[field]
    if (value == null || value === '') continue
    validate(typeof value === 'string' || Number.isInteger(value), '无效的生物变体')
    options[field] = vanillaAssetId(String(value)) ?? undefined
  }
  if (options.villagerProfession === 'none') options.villagerProfession = undefined
  const model = buildVanillaMobModel(id, hasTex, options)
  if (!model) return null
  const parts = [...model.parts]
  for (const item of ctx.items) {
    if (item.slot !== 'mainhand' && item.slot !== 'offhand') continue
    const left = (item.slot === 'offhand') !== Boolean(tag(nbt, 'LeftHanded'))
    const arm = parts.find(p => p.name.toLowerCase().replaceAll('_', '') === (left ? 'leftarm' : 'rightarm'))
    const scale = options.isBaby ? 0.5 : 1
    const hand = multiply([left ? 6 : -6, 13, 4], scale)
    const held = itemPart(ctx, item, 0.5, hand, [0, left ? -75 : 75, 0])
    held.scale = multiply(held.scale, scale)
    if (arm?.elements?.length) {
      const { from, to } = arm.elements[0]
      held.offset = transform(arm, [(from[0] + to[0]) / 2, from[1] + 1, to[2] + 2])
    }
    parts.push(held)
  }
  return parts
}

// Row-major affine transforms, with translations in model pixels like part.offset.
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function compose(a, b = identity) {
  return a.map((_, index) => {
    const row = index - index % 4
    const col = index % 4
    return a[row] * b[col] + a[row + 1] * b[col + 4] + a[row + 2] * b[col + 8] + a[row + 3] * b[col + 12]
  })
}

function vector(raw, length) {
  const values = list(raw, length)
  validate(values.length === length && values.every(Number.isFinite), '无效的展示变换')
  return values
}

function quaternion(value) {
  if (value == null) return identity
  let components
  if (record(value) && value.axis != null) {
    const axis = vector(tag(value, 'axis'), 3)
    const half = tag(value, 'angle') / 2
    validate(Number.isFinite(half) && Math.hypot(...axis) > 0, '无效的轴角旋转')
    components = [...multiply(axis, Math.sin(half) / Math.hypot(...axis)), Math.cos(half)]
  } else components = vector(value, 4)
  const length = Math.hypot(...components)
  validate(length > 0 && Number.isFinite(length), '无效的四元数')
  const [x, y, z, w] = multiply(components, 1 / length)
  return [
    1 - 2*(y*y + z*z), 2*(x*y - z*w), 2*(x*z + y*w), 0,
    2*(x*y + z*w), 1 - 2*(x*x + z*z), 2*(y*z - x*w), 0,
    2*(x*z - y*w), 2*(y*z + x*w), 1 - 2*(x*x + y*y), 0,
    0, 0, 0, 1
  ]
}

function displayMatrix(value) {
  if (value == null) return identity
  if (Array.isArray(value) || value.elemType != null) {
    const m = vector(value, 16)
    validate(m[15] !== 0 && m.slice(12, 15).every(v => v === 0), '无效的仿射矩阵')
    return m.map((v, i) => v / m[15] * (i < 12 && i % 4 === 3 ? 16 : 1))
  }
  validate(record(value), '无效的展示变换')
  const scale = tag(value, 'scale') ?? unit
  const [x, y, z] = vector(typeof scale === 'number' ? scalar(scale) : scale, 3)
  const diagonal = [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]
  const matrix = compose(quaternion(tag(value, 'left_rotation')), compose(diagonal, quaternion(tag(value, 'right_rotation'))))
  vector(tag(value, 'translation') ?? zero, 3).forEach((v, i) => { matrix[4*i + 3] = v * 16 })
  return matrix
}

function orientation(input, passenger = false) {
  const raw = (input.nbt ?? input).Rotation
  const angles = raw?.[1]?.items ?? raw?.items ?? raw
  return [input.yaw, input.pitch].map((value, i) => {
    const angle = passenger ? angles?.[i] ?? value : value ?? angles?.[i]
    return Number.isFinite(angle) ? angle : undefined
  })
}

function display(ctx) {
  const { id, descriptor, nbt, archive, budget, items } = ctx
  const pitch = (orientation(descriptor)[1] ?? 0) * Math.PI / 180
  const pose = compose(quaternion({ axis: [1, 0, 0], angle: pitch }), displayMatrix(tag(nbt, 'transformation') ?? descriptor.transformation))
  validate(pose.every(Number.isFinite), '无效的展示矩阵')
  if (id === 'item_display') {
    const item = items.find(it => it.slot === 'item')
    if (!item || item.id === 'air') return []
    const p = itemPart(ctx, item, 1, zero, [0, 180, 0], id)
    return [{ ...p, matrix: pose }]
  }
  const state = displayBlock(descriptor.blockState ?? tag(nbt, 'block_state') ?? tag(nbt, 'BlockState'))
  if (!state || state[0] === 'air') return []
  return blockParts(archive, id, ...state, 1, 0, budget).map(p => ({ ...p, offset: scalar(8), matrix: pose }))
}

function build(ctx) {
  const { id, descriptor, nbt, archive, budget, items, pick } = ctx
  if (id === 'minecart' || Object.hasOwn(cartBlocks, id)) return minecart(ctx)
  if (/(^|_)(boat|raft)$/.test(id)) return boat(ctx)
  switch (id) {
    case 'item_display':
    case 'block_display': return display(ctx)
    case 'armor_stand': return armorStand(ctx)
    case 'item_frame':
    case 'glow_item_frame': return frame(ctx)
    case 'item': return items.length ? [itemPart(ctx, items[0], 0.25, [0, 5, 0], zero, 'item')] : []
    case 'painting': return painting(ctx)
    case 'end_crystal': return crystal(ctx)
    case 'leash_knot':
      return [part('knot', [cube(pick('entity/lead_knot/lead_knot', 'entity/lead_knot'),
        [32, 32], [-3, 0, -3], [6, 8, 6])])]
    case 'tnt': return blockParts(archive, id, 'tnt', {}, 1, 0, budget)
    case 'falling_block': {
      const state = displayBlock(descriptor.displayState ?? descriptor.blockState ?? tag(nbt, 'BlockState'))
      return blockParts(archive, id, ...(state ?? ['sand', {}]), 1, 0, budget)
    }
    case 'arrow':
    case 'spectral_arrow':
    case 'trident': return projectile(ctx)
    case 'experience_orb': {
      const texture = pick('entity/experience/experience_orb', 'entity/experience_orb')
      const value = tag(nbt, 'Value') ?? descriptor.value ?? 1
      const index = [3, 7, 17, 37, 73, 149, 307, 617, 1237, 2477].filter(x => value >= x).length
      const u = index % 4 * 4
      const v = Math.floor(index / 4) * 4
      const orb = panel(texture, 8, 8, 0, [u, v, u + 4, v + 4])
      for (const f of Object.values(orb.faces)) f.tint = [0.5, 1, 0.15]
      return [part('orb', [orb], { offset: [0, 4, 0], emissive: true, transparent: true })]
    }
    default: return mob(ctx)
  }
}

// Match the renderer's pivot, scale and Euler order (positive yaw points west).
function transform(p, point) {
  const pivot = p.pivot ?? zero
  const v = point.map((x, i) => (x - pivot[i]) * (p.scale?.[i] ?? 1))
  for (let axis = 0; axis < 3; axis++) {
    const angle = p.rotation?.[axis]
    if (!angle) continue
    const radians = angle * Math.PI / 180 * (axis === 1 ? -1 : 1)
    const a = (axis + 1) % 3
    const b = (axis + 2) % 3
    const x = v[a], y = v[b]
    v[a] = x * Math.cos(radians) - y * Math.sin(radians)
    v[b] = x * Math.sin(radians) + y * Math.cos(radians)
  }
  const local = add(add(v, pivot), p.offset ?? zero)
  const m = p.matrix
  if (!m) return local
  return [0, 4, 8].map(i => m[i]*local[0] + m[i+1]*local[1] + m[i+2]*local[2] + m[i+3])
}

function boundsOf(parts) {
  const min = scalar(Infinity)
  const max = scalar(-Infinity)
  for (const p of parts) for (const { from, to, rotation } of p.elements) {
    const angles = [0, 0, 0]
    if (rotation?.angle) {
      const axis = 'xyz'.indexOf(rotation.axis)
      angles[axis] = rotation.angle * (axis === 1 ? -1 : 1)
    }
    for (let mask = 0; mask < 8; mask++) {
      let corner = from.map((v, i) => mask & (1 << i) ? to[i] : v)
      if (rotation?.angle) corner = transform({ pivot: rotation.origin, rotation: angles }, corner)
      const point = transform(p, corner)
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], point[i])
        max[i] = Math.max(max[i], point[i])
      }
    }
  }
  return [...min, ...max].map(v => Number.isFinite(v) && Math.abs(v) > 1e-10 ? v / 16 : 0)
}

function equipment(descriptor, nbt) {
  const items = list(descriptor.items, 256).map(item => {
    validate(record(item), '无效的实体物品')
    return { slot: item.slot, id: vanillaAssetId(item.id) }
  }).filter(item => item.id)
  function include(slot, stack) {
    const raw = tag(stack, 'id')
    const id = raw && vanillaAssetId(raw)
    if (id && !items.some(i => i.slot === slot)) items.push({ slot, id })
  }
  include('item', tag(nbt, 'Item') ?? tag(nbt, 'item') ?? descriptor.item)
  const hands = list(tag(nbt, 'HandItems'), 2)
  const armor = list(tag(nbt, 'ArmorItems'), 4)
  const equipped = tag(nbt, 'equipment')
  for (const [i, slot] of ['mainhand', 'offhand', 'feet', 'legs', 'chest', 'head'].entries()) {
    include(slot, tag(equipped, slot) ?? (i < 2 ? hands[i] : armor[i - 2]))
  }
  return items
}

export function resolveEntityModel(archive, descriptor, budget = { remaining: 40000 }) {
  const hasTex = path => /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/.test(path) &&
    (!archive || archive.entries.has(texturePath(path)))
  const pick = (...paths) => paths.find(hasTex) ?? paths[0]
  function getTexSize(path) {
    if (!archive || !hasTex(path)) return null
    if (!sizes.has(archive)) sizes.set(archive, new Map())
    const cache = sizes.get(archive)
    if (!cache.has(path)) {
      const { width, height } = decodePngRgba(archive.readEntry(texturePath(path)))
      cache.set(path, [width, height])
    }
    return cache.get(path)
  }

  function resolve(input, depth, inheritedYaw = 0) {
    validate(record(input) && depth <= 8, '无效的实体或乘客嵌套过深')
    budget.entities = (budget.entities ?? 0) + 1
    validate(budget.entities <= 4000, '最多解析 4000 个实体及乘客')
    const id = vanillaAssetId(input.id?.[0] === 8 ? tag(input, 'id') : input.id)
    if (!id) return null
    const nbt = input.nbt ?? input
    validate(record(nbt) && [input.pitch, input.yaw].every(v => v == null || Number.isFinite(v)), '无效的实体参数')
    validate(input.items == null || Array.isArray(input.items), '无效的实体物品')
    validate(input.passengers == null || Array.isArray(input.passengers), '无效的乘客列表')
    const items = equipment(input, nbt)
    const invisible = input.invisible ?? input.armorStand?.invisible ?? tag(nbt, 'Invisible')
    const parts = build({ archive, descriptor: input, id, nbt, items, invisible, budget, hasTex, pick, getTexSize })
    if (!parts) return null
    const [yaw = inheritedYaw, pitch = 0] = orientation(input, depth > 0)
    const zombie = ['zombie', 'husk', 'drowned', 'zombie_villager'].includes(id)
    if (depth && zombie) {
      // HumanoidModel.setupAnim, converted from ModelPart coordinates (Y and Z reversed).
      for (const p of parts) {
        if (p.name === 'rightLeg') p.rotation = [-81, 18, -4.5]
        if (p.name === 'leftLeg') p.rotation = [-81, -18, 4.5]
        if (['head', 'hat', 'eyes'].includes(p.name)) p.rotation = [pitch, 0, 0]
      }
    }
    for (const p of parts) spend(budget, p.elements.length)
    const passengers = list(input.passengers ?? tag(nbt, 'Passengers'), 64)
    for (const [index, passenger] of passengers.entries()) {
      const model = resolve(passenger, depth + 1, yaw)
      if (!model) continue
      const inBoat = /(?:boat|raft)$/.test(id)
      const single = id.includes('chest') ? 2.4 : 0
      const seat = inBoat ? [0, id.endsWith('raft') ? 8 : 3, passengers.length === 1 ? single : index ? -9.6 : 3.2]
        : [0, id.endsWith('minecart') ? 3 : 12, 0]
      const riderYaw = orientation(passenger, true)[0] ?? yaw
      const mount = quaternion({ axis: [0, 1, 0], angle: (yaw - riderYaw) * Math.PI / 180 })
      seat[1] += model.ridingOffset
      seat.forEach((v, i) => { mount[4*i + 3] = v })
      for (const p of model.parts) {
        parts.push({ ...p, name: 'passenger:' + index + ':' + model.id + ':' + p.name,
          matrix: compose(mount, p.matrix) })
      }
    }
    const ignoreEntityYaw = id.endsWith('item_frame') || id === 'painting'
    return { key: input.key ?? id, id, parts, bounds: boundsOf(parts), ignoreEntityYaw,
      ...(depth ? { ridingOffset: zombie ? -11.2 * (input.isBaby || tag(nbt, 'IsBaby') ? 0.5 : 1) : 0 } : {}),
      emissive: id === 'glow_item_frame' }
  }
  return resolve(descriptor, 0)
}
