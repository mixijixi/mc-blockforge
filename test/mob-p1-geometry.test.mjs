// Regression coverage for the 11 Minecraft 26.3 geometry corrections.
// Expected values come from the client's LayerDefinitions.createRoots() /
// bakeRoot() / ModelPart.Cube polygons, independently compared outside the app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildVanillaMobModel } from '../src/mc-mob-models.mjs'

const hasTexAll = () => true
const build = (id, options = {}) => buildVanillaMobModel(id, hasTexAll, options)

const near = (actual, expected, eps = 2e-3, message = '') => {
  assert.ok(Math.abs(actual - expected) <= eps,
    `${message}: ${actual} != ${expected}`)
}
const nearArray = (actual, expected, eps = 2e-3, message = '') => {
  assert.equal(actual.length, expected.length, `${message}: length`)
  actual.forEach((value, i) => near(value, expected[i], eps, `${message}[${i}]`))
}
const dims = element => element.to.map((value, i) => value - element.from[i])
const faces = model => model.parts.flatMap(part => part.elements.map(el => Object.keys(el.faces).length))
const totalFaces = model => faces(model).reduce((sum, count) => sum + count, 0)
const part = (model, name) => {
  const found = model.parts.find(item => item.name === name)
  assert.ok(found, `missing part ${name}`)
  return found
}
const cuboidBox = (model, name, index = 0) => part(model, name).elements[index]

// Java 26.3 layer -> path leaves used by each fixed model. These are the
// LayerDefinitions keys and ModelPart paths verified with the client JAR.
const LAYERS = {
  'creeper#main': ['head', 'right_front_leg', 'right_hind_leg', 'left_hind_leg', 'body', 'left_front_leg'],
  'zombie_nautilus_coral#main': ['shell', 'yellow_coral_second', 'yellow_coral_first',
    'red_coral_second', 'red_coral_first', 'blue_second', 'blue_first',
    'pink_coral', 'pink_coral_second', 'body', 'lower_mouth', 'upper_mouth', 'inner_mouth'],
  'silverfish#main': ['segment2', 'segment1', 'segment0', 'layer0', 'layer1', 'layer2',
    'segment6', 'segment5', 'segment4', 'segment3'],
  'endermite#main': ['segment2', 'segment1', 'segment0', 'segment3'],
  'magma_cube#main': ['cube0', 'cube2', 'cube1', 'cube4', 'cube3', 'cube6', 'cube5', 'cube7', 'inside_cube'],
  'blaze#main': ['part0', 'part1', 'part2', 'head', 'part3', 'part11', 'part4',
    'part10', 'part5', 'part6', 'part7', 'part8', 'part9'],
  'bat#main': ['head', 'right_ear', 'left_ear', 'body', 'feet',
    'right_wing', 'right_wing_tip', 'left_wing', 'left_wing_tip'],
  'parrot#main': ['head', 'beak1', 'beak2', 'feather', 'head2', 'left_leg',
    'right_wing', 'right_leg', 'tail', 'left_wing', 'body'],
  'phantom#main': ['body', 'head', 'right_wing_base', 'right_wing_tip',
    'tail_base', 'tail_tip', 'left_wing_base', 'left_wing_tip'],
  'frog#main': ['left_leg', 'left_foot', 'right_leg', 'right_foot', 'body', 'head',
    'right_eye', 'left_eye', 'right_arm', 'right_hand', 'tongue',
    'left_arm', 'left_hand', 'croaking_body'],
  'turtle#main': ['head', 'leg_rightFront', 'leg_rightBack', 'egg_belly',
    'leg_leftBack', 'body', 'leg_leftFront'],
}

const assertLayer = (model, layer, partNames, cuboids, faceCount) => {
  assert.deepEqual(LAYERS[layer], partNames, `${layer} Java paths`)
  assert.deepEqual(model.parts.map(item => item.name), partNames, `${layer} part order`)
  assert.equal(model.parts.reduce((sum, item) => sum + item.elements.length, 0), cuboids,
    `${layer} cuboid count`)
  assert.equal(totalFaces(model), faceCount, `${layer} polygon count`)
}

test('P1 creeper: 26.3 six-pixel legs and 1.625-block height, adult and baby', () => {
  for (const isBaby of [false, true]) {
    const model = build('creeper', { isBaby })
    assertLayer(model, 'creeper#main', LAYERS['creeper#main'], 6, 36)
    assert.equal(model.parts.every(item => Object.keys(item.elements[0].faces).length === 6), true)
    near(model.bounds[4], 1.625, 1e-6, 'creeper height')
    near(model.bounds[1], 0, 1e-6, 'creeper feet')
    for (const name of ['right_front_leg', 'right_hind_leg', 'left_hind_leg', 'left_front_leg']) {
      const leg = cuboidBox(model, name)
      nearArray(dims(leg), [4, 6, 4], 1e-6, `${name} dims`)
      near(leg.from[1], 0, 1e-6, `${name} bottom`)
      near(leg.to[1], 6, 1e-6, `${name} top`)
      near(part(model, name).pivot[1], 6, 1e-6, `${name} pivot`)
    }
    nearArray(dims(cuboidBox(model, 'body')), [8, 12, 4], 1e-6, 'body dims')
    near(cuboidBox(model, 'body').to[1], 18, 1e-6, 'body top')
    assert.deepEqual(cuboidBox(model, 'head').from, [-4, 18, -4])
    assert.deepEqual(cuboidBox(model, 'head').to, [4, 26, 4])
  }
})

test('P1 warm zombie_nautilus: independent coral#main variant with eight 3D coral cuboids', () => {
  const temperate = build('zombie_nautilus')
  const warm = build('zombie_nautilus', { variant: 'warm' })
  assert.equal(temperate.parts.some(item => item.name === 'pink_coral'), false,
    'temperate nautilus must not gain warm-only coral parts')
  assert.equal(temperate.parts.reduce((sum, item) => sum + item.elements.length, 0), 8)
  assert.equal(totalFaces(temperate), 40)
  assertLayer(warm, 'zombie_nautilus_coral#main', LAYERS['zombie_nautilus_coral#main'], 16, 96)
  assert.equal(warm.parts.every(item => item.elements.every(el => Object.keys(el.faces).length === 6)), true)
  assert.equal(cuboidBox(warm, 'shell').faces.south.texture, 'entity/nautilus/zombie_nautilus_coral')
  const coralParts = [
    ['yellow_coral_second', [6, 8, 0.02], [0, -45, 0], [8, 15.5, -4]],
    ['yellow_coral_first', [6, 8, 0.02], [0, 45, 0], [8, 15.5, -2]],
    ['red_coral_second', [4, 10, 0.02], [0, -47.498, 0], [7.5, 5.5, 7.5]],
    ['red_coral_first', [6, 10, 0.02], [0, 45, 0], [8, 4.5, 9]],
    ['blue_second', [5, 10, 0.02], [0, 45, 0], [-6, 4.5, 5.5]],
    ['blue_first', [5, 10, 0.02], [0, -45, 0], [-6, 4.5, 3.5]],
    ['pink_coral', [6, 0.02, 8], [0, 0, 0], [-4.5, 22.5, -2]],
    ['pink_coral_second', [6, 0.02, 8], [0, 0, -90], [-6, 18, -6]],
  ]
  for (const [name, size, rotation, pivot] of coralParts) {
    const item = part(warm, name)
    nearArray(dims(item.elements[0]), size, 1e-6, `${name} 3D coral dims`)
    nearArray(item.rotation.map(v => v === 0 ? 0 : v), rotation, 1e-3, `${name} rotation`)
    nearArray(item.pivot.map(v => v === 0 ? 0 : v), pivot, 1e-3, `${name} pivot`)
    assert.equal(Object.keys(item.elements[0].faces).length, 6, `${name} full cube`)
  }
})

test('P1 silverfish: 26.3 ten cuboids with seven segments and three layers', () => {
  const model = build('silverfish')
  assertLayer(model, 'silverfish#main', LAYERS['silverfish#main'], 10, 60)
  const boxes = {
    segment2: [6, 4, 3], segment1: [4, 3, 2], segment0: [3, 2, 2],
    layer0: [10, 8, 3], layer1: [6, 4, 3], layer2: [6, 5, 2],
    segment6: [1, 1, 2], segment5: [2, 1, 2], segment4: [2, 2, 3], segment3: [3, 3, 3],
  }
  for (const [name, size] of Object.entries(boxes)) {
    const item = part(model, name)
    assert.equal(item.elements.length, 1, name)
    nearArray(dims(item.elements[0]), size, 1e-6, `${name} dims`)
    assert.equal(Object.keys(item.elements[0].faces).length, 6, `${name} six faces`)
  }
  nearArray(cuboidBox(model, 'layer0').from, [-5, 0, -2.5], 1e-6, 'layer0 from')
  nearArray(cuboidBox(model, 'layer0').to, [5, 8, 0.5], 1e-6, 'layer0 to')
  nearArray(cuboidBox(model, 'segment6').from, [-0.5, 0, -12.5], 1e-6, 'tail segment6')
})

test('P1 endermite: 26.3 four segment cuboids only', () => {
  const model = build('endermite')
  assertLayer(model, 'endermite#main', LAYERS['endermite#main'], 4, 24)
  assert.deepEqual(model.parts.map(item => item.name), ['segment2', 'segment1', 'segment0', 'segment3'])
  for (const [name, size] of [['segment2', [3, 3, 1]], ['segment1', [6, 4, 5]],
    ['segment0', [4, 3, 2]], ['segment3', [1, 2, 1]]]) {
    const item = part(model, name)
    assert.equal(item.elements.length, 1, name)
    nearArray(dims(item.elements[0]), size, 1e-6, `${name} dims`)
    assert.equal(Object.keys(item.elements[0].faces).length, 6, `${name} six faces`)
  }
})

test('P1 magma_cube: eight outer layers plus inside_cube', () => {
  const model = build('magma_cube')
  assertLayer(model, 'magma_cube#main', LAYERS['magma_cube#main'], 9, 54)
  for (let layer = 0; layer < 8; layer++) {
    const cube = cuboidBox(model, 'cube' + layer)
    nearArray(dims(cube), [8, 1, 8], 1e-6, `cube${layer} dims`)
    near(cube.from[1], 7 - layer, 1e-6, `cube${layer} bottom`)
    near(cube.to[1], 8 - layer, 1e-6, `cube${layer} top`)
    assert.equal(part(model, 'cube' + layer).emissive, true)
  }
  const inside = cuboidBox(model, 'inside_cube')
  nearArray(dims(inside), [4, 4, 4], 1e-6, 'inside_cube dims')
  nearArray(inside.from, [-2, 2, -2], 1e-6, 'inside_cube from')
  nearArray(inside.to, [2, 6, 2], 1e-6, 'inside_cube to')
  assert.equal(part(model, 'inside_cube').emissive, true)
})

test('P1 blaze: twelve 2x2 rods at 26.3 radius/height/positions', () => {
  const model = build('blaze')
  assertLayer(model, 'blaze#main', LAYERS['blaze#main'], 13, 78)
  const head = cuboidBox(model, 'head')
  nearArray(dims(head), [8, 8, 8], 1e-6, 'blaze head dims')
  const rods = model.parts.filter(item => item.name.startsWith('part'))
  assert.equal(rods.length, 12)
  for (const item of rods) {
    const el = item.elements[0]
    const size = dims(el)
    nearArray([size[0], size[2]], [2, 2], 1e-6, `${item.name} rod cross-section`)
    near(size[1], 8, 1e-6, `${item.name} rod height`)
    assert.equal(Object.keys(el.faces).length, 6, `${item.name} six faces`)
  }
  nearArray(cuboidBox(model, 'part0').from, [9, 12.96016, -2], 1e-3, 'part0 from')
  nearArray(cuboidBox(model, 'part0').to, [11, 20.96016, 0], 1e-3, 'part0 to')
  nearArray(cuboidBox(model, 'part1').from, [0, 13.08264, -11], 1e-3, 'part1 from')
  nearArray(cuboidBox(model, 'part1').to, [2, 21.08264, -9], 1e-3, 'part1 to')
  near(model.bounds[4], 1.497513, 1e-4, 'blaze overall height')
  near(model.bounds[3] - model.bounds[0], 1.25, 1e-3, 'blaze X width')
  near(model.bounds[5] - model.bounds[2], 1.25, 1e-3, 'blaze Z width')
})

test('P1 bat: 26.3 ears, feet and wing tips with original zero rotations', () => {
  const model = build('bat')
  assertLayer(model, 'bat#main', LAYERS['bat#main'], 9, 54)
  for (const item of model.parts) assert.deepEqual(item.rotation, [0, 0, 0], `${item.name} rest rotation`)
  nearArray(dims(cuboidBox(model, 'right_ear')), [3, 5, 0.02], 1e-6, 'right_ear dims')
  nearArray(dims(cuboidBox(model, 'left_ear')), [3, 5, 0.02], 1e-6, 'left_ear dims')
  nearArray(dims(cuboidBox(model, 'feet')), [3, 2, 0.02], 1e-6, 'feet dims')
  nearArray(dims(cuboidBox(model, 'right_wing')), [2, 7, 0.02], 1e-6, 'right_wing dims')
  nearArray(dims(cuboidBox(model, 'right_wing_tip')), [6, 8, 0.02], 1e-6, 'right_wing_tip dims')
  nearArray(part(model, 'right_ear').pivot, [-1.5, 9, 0], 1e-6, 'right_ear pivot')
  nearArray(part(model, 'left_ear').pivot, [1.1, 10, 0], 1e-6, 'left_ear pivot')
  for (const item of model.parts) assert.equal(Object.keys(item.elements[0].faces).length, 6, item.name)
})

test('P1 parrot: 26.3 eleven parts including beak, feather, head2 and legs', () => {
  const model = build('parrot')
  assertLayer(model, 'parrot#main', LAYERS['parrot#main'], 11, 66)
  nearArray(part(model, 'feather').rotation, [-12.685, 0, 0], 1e-3, 'feather rotation')
  nearArray(part(model, 'feather').pivot, [0, 10.474053, 2.61], 1e-3, 'feather pivot')
  nearArray(dims(cuboidBox(model, 'feather')), [0.02, 5, 4], 1e-6, 'feather dims')
  nearArray(part(model, 'right_wing').rotation, [140.002, 0, -180], 1e-3, 'right_wing pose')
  nearArray(part(model, 'left_wing').rotation, [140.002, 0, -180], 1e-3, 'left_wing pose')
  nearArray(part(model, 'tail').rotation, [58.155, 0, 0], 1e-3, 'tail rotation')
  nearArray(part(model, 'body').rotation, [28.287, 0, 0], 1e-3, 'body rotation')
  for (const name of ['left_leg', 'right_leg']) {
    nearArray(part(model, name).rotation, [-1.713, 0, 0], 1e-3, `${name} rotation`)
    nearArray(dims(cuboidBox(model, name)), [1, 2, 1], 1e-6, `${name} dims`)
  }
  for (const name of ['head', 'beak1', 'beak2', 'head2']) {
    assert.equal(part(model, name).elements.length, 1, name)
  }
  for (const item of model.parts) assert.equal(Object.keys(item.elements[0].faces).length, 6, item.name)
})

test('P1 phantom: 26.3 eight main cuboids with baked wing/tail pose plus eye overlay', () => {
  const model = build('phantom')
  const main = { ...model, parts: model.parts.filter(item => item.name !== 'eyes') }
  assertLayer(main, 'phantom#main', LAYERS['phantom#main'], 8, 48)
  const eyes = part(model, 'eyes')
  assert.equal(eyes.elements.length, 1, 'phantom eyes overlay')
  assert.deepEqual(Object.keys(eyes.elements[0].faces), ['south'])
  nearArray(part(model, 'body').rotation, [-5.73, 0, 0], 1e-3, 'phantom body pitch')
  nearArray(part(model, 'right_wing_base').rotation, [-5.701, -0.571, 5.701], 1e-3, 'right wing base')
  nearArray(part(model, 'right_wing_tip').rotation, [-5.616, -1.137, 11.403], 1e-3, 'right wing tip')
  nearArray(part(model, 'left_wing_base').rotation, [-5.701, 0.571, -5.701], 1e-3, 'left wing base')
  nearArray(part(model, 'left_wing_tip').rotation, [-5.616, 1.136, -11.403], 1e-3, 'left wing tip')
  nearArray(dims(cuboidBox(model, 'right_wing_base')), [6, 2, 9], 1e-6, 'wing base dims')
  nearArray(dims(cuboidBox(model, 'right_wing_tip')), [13, 1, 9], 1e-6, 'wing tip dims')
  nearArray(dims(cuboidBox(model, 'head')), [7, 3, 5], 1e-6, 'head dims')
  nearArray(dims(cuboidBox(model, 'tail_tip')), [1, 1, 6], 1e-6, 'tail tip dims')
  for (const item of main.parts) assert.equal(Object.keys(item.elements[0].faces).length, 6, item.name)
})

test('P1 frog: 26.3 sixteen cuboids with hands, feet, tongue and croaking body', () => {
  const adult = build('frog')
  assertLayer(adult, 'frog#main', LAYERS['frog#main'], 16, 96)
  assert.equal(part(adult, 'body').elements.length, 2)
  assert.equal(part(adult, 'head').elements.length, 2)
  nearArray(dims(cuboidBox(adult, 'left_foot')), [8, 0.02, 8], 1e-6, 'left_foot dims')
  nearArray(dims(cuboidBox(adult, 'right_hand')), [8, 0.02, 8], 1e-6, 'right_hand dims')
  nearArray(dims(cuboidBox(adult, 'body', 0)), [7, 3, 9], 1e-6, 'body main dims')
  nearArray(dims(cuboidBox(adult, 'body', 1)), [7, 0.02, 9], 1e-6, 'body stripe dims')
  nearArray(dims(cuboidBox(adult, 'head', 1)), [7, 3, 9], 1e-6, 'head main dims')
  nearArray(dims(cuboidBox(adult, 'tongue')), [4, 0.02, 7], 1e-6, 'tongue dims')
  nearArray(dims(cuboidBox(adult, 'croaking_body')), [6.8, 1.8, 2.8], 1e-6, 'croaking_body dims')
  nearArray(part(adult, 'right_eye').pivot, [-2, 7.02, 1.5], 1e-3, 'right_eye pivot')
  for (const item of adult.parts) {
    for (const el of item.elements) assert.equal(Object.keys(el.faces).length, 6, `${item.name} six faces`)
  }
  const baby = build('frog', { isBaby: true })
  assert.equal(baby.parts.length, 14)
  assert.equal(baby.parts.reduce((sum, item) => sum + item.elements.length, 0), 16)
  nearArray(dims(cuboidBox(baby, 'body', 0)), [3.5, 1.5, 4.5], 1e-4, 'baby frog half scale')
})

test('P1 turtle: 26.3 eight cuboids including egg_belly and 0.625 height', () => {
  const model = build('turtle')
  assertLayer(model, 'turtle#main', LAYERS['turtle#main'], 8, 48)
  const belly = part(model, 'egg_belly')
  nearArray(belly.rotation, [90, 0, 0], 1e-4, 'egg_belly rotation')
  nearArray(belly.pivot, [0, 14, 10], 1e-3, 'egg_belly pivot')
  nearArray(dims(belly.elements[0]), [9, 18, 1], 1e-4, 'egg_belly dims')
  const body = part(model, 'body')
  assert.equal(body.elements.length, 2, 'turtle body cuboids')
  nearArray(dims(body.elements[0]), [19, 20, 6], 1e-4, 'turtle shell dims')
  nearArray(dims(body.elements[1]), [11, 18, 3], 1e-4, 'turtle belly plate dims')
  nearArray(body.rotation, [90, 0, 0], 1e-4, 'turtle body rotation')
  near(model.bounds[4], 0.625, 1e-4, 'turtle height')
  for (const item of model.parts) {
    for (const el of item.elements) assert.equal(Object.keys(el.faces).length, 6, `${item.name} six faces`)
  }
})
