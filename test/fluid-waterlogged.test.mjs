import test from 'node:test'
import assert from 'node:assert/strict'

import { simulateFluids } from '../public/modules/fluid-sim.js'
import {
  FACE_DIRS, FULL_FACES, NO_FACES,
  getFaceOcclusionFlags, isFaceFullyOccluded, canFluidPassThroughWall, getBlockShape, listOccludedFaces
} from '../public/modules/fluid-faces.js'

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 生成 y=0 的石质地板（x,z ∈ [-r, r]） */
function floorAt(r = 8, y = 0) {
  const out = []
  for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) out.push({ x, y, z, block: 'stone' })
  return out
}

const BOUNDS = { minX: -8, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 8 }

function waterAt(voxels, x, y, z) {
  return voxels.find(v => v.block === 'water' && v.x === x && v.y === y && v.z === z)
}

function levelAt(voxels, x, y, z) {
  const v = waterAt(voxels, x, y, z)
  return v ? Number(v.properties?.level ?? 0) : undefined
}

function runWaterlogged(block, properties, extraInput = []) {
  const input = [...floorAt(8), { x: 0, y: 1, z: 0, block, properties: { waterlogged: 'true', ...properties } }, ...extraInput]
  return simulateFluids(input, { bounds: BOUNDS })
}

function runSource(extraInput = []) {
  return simulateFluids(
    [...floorAt(8), { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }, ...extraInput],
    { bounds: BOUNDS }
  )
}

// ===========================================================================
// 一、fluid-faces：面完整遮挡判定
// ===========================================================================

test('fluid-faces: solid/full blocks occlude every face; air and fluids occlude none', () => {
  for (const id of ['stone', 'dirt', 'oak_planks', 'minecraft:stone']) {
    assert.deepEqual(getFaceOcclusionFlags(id), FULL_FACES, `${id} full faces`)
  }
  // 树叶是完整方块（Java 版含水树叶水不会流出），六个面都完整遮挡
  for (const id of ['oak_leaves', 'spruce_leaves', 'birch_leaves', 'azalea_leaves', 'mangrove_leaves', 'flowering_azalea_leaves']) {
    assert.deepEqual(getFaceOcclusionFlags(id), FULL_FACES, `${id} full faces (leaves are full blocks)`)
  }
  // 铜格栅（完整方块）
  for (const id of ['copper_grate', 'exposed_copper_grate', 'weathered_copper_grate', 'oxidized_copper_grate',
    'waxed_copper_grate', 'waxed_exposed_copper_grate', 'waxed_weathered_copper_grate', 'waxed_oxidized_copper_grate']) {
    assert.deepEqual(getFaceOcclusionFlags(id), FULL_FACES, `${id} full faces`)
  }
  // 空气 / 流体：不遮挡任何面
  for (const id of ['air', 'cave_air', 'void_air', 'water', 'lava', 'flowing_water', 'minecraft:water']) {
    assert.deepEqual(getFaceOcclusionFlags(id), NO_FACES, `${id} occludes nothing`)
  }
})

test('fluid-faces: slabs only occlude their full face (bottom → down, top → up, double → all)', () => {
  assert.deepEqual(listOccludedFaces('oak_slab', { type: 'bottom' }), ['down'])
  assert.deepEqual(listOccludedFaces('oak_slab', { type: 'top' }), ['up'])
  assert.deepEqual(listOccludedFaces('oak_slab', { type: 'double' }), [...FACE_DIRS])
  // 未给 type 时按默认 bottom
  assert.deepEqual(listOccludedFaces('oak_slab', {}), ['down'])
  // 各木种/石种台阶都是同一族
  assert.deepEqual(listOccludedFaces('stone_slab', { type: 'bottom' }), ['down'])
  assert.deepEqual(listOccludedFaces('stone_slab', { type: 'top' }), ['up'])
})

test('fluid-faces: the cache reuses equivalent block states and separates modified properties', () => {
  const props = { facing: 'north', shape: 'inner_left' }
  const faces = getFaceOcclusionFlags('oak_stairs', props)
  assert.equal(getFaceOcclusionFlags('minecraft:oak_stairs', { shape: 'inner_left', facing: 'north' }), faces)
  props.shape = 'inner_right'
  assert.equal(getFaceOcclusionFlags('oak_stairs', props).west, false)
  assert.equal(faces.west, true)
})

test('fluid-faces: rotated stairs cover the base and only complete step sides', () => {
  for (const [facing, left, right] of [
    ['north', 'west', 'east'], ['east', 'north', 'south'],
    ['south', 'east', 'west'], ['west', 'south', 'north']
  ]) {
    for (const half of ['bottom', 'top']) {
      const base = half === 'bottom' ? 'down' : 'up'
      for (const [shape, sides] of Object.entries({
        straight: [facing], inner_left: [facing, left], inner_right: [facing, right],
        outer_left: [], outer_right: []
      })) {
        const props = { facing, half, shape }
        assert.deepEqual(new Set(listOccludedFaces('oak_stairs', props)),
          new Set([base, ...sides]), JSON.stringify(props))
        if (shape.startsWith('outer')) {
          const side = shape === 'outer_left' ? left : right
          const x = [facing, side].includes('east') ? 0.5 : 0
          const z = [facing, side].includes('south') ? 0.5 : 0
          const y = half === 'top' ? 0 : 0.5
          assert.deepEqual(getBlockShape('oak_stairs', props)[1], [x, y, z, x + 0.5, y + 0.5, z + 0.5])
        }
      }
    }
  }
})


test('chest collision boxes match the model and double chest seams allow flow', () => {
  const single = [1, 0, 1, 15, 14, 15]
  const pixels = (block, properties) => getBlockShape(block, properties)[0].map(n => n * 16)
  assert.deepEqual(pixels('ender_chest', { type: 'left' }), single)
  for (const block of ['chest', 'trapped_chest', 'copper_chest', 'waxed_oxidized_copper_chest']) {
    assert.deepEqual(pixels(block, {}), single)
    for (const [facing, direction, leftIndex, rightIndex] of [
      ['north', 'east', 3, 0], ['east', 'south', 5, 2],
      ['south', 'west', 0, 3], ['west', 'north', 2, 5]
    ]) {
      const left = { block, properties: { facing, type: 'left' } }
      const right = { block, properties: { facing, type: 'right' } }
      assert.deepEqual(pixels(block, left.properties), single.with(leftIndex, leftIndex >= 3 ? 16 : 0))
      assert.deepEqual(pixels(block, right.properties), single.with(rightIndex, rightIndex >= 3 ? 16 : 0))
      assert.equal(canFluidPassThroughWall(left, right, direction), true)
    }
  }
})

test('fluid-faces: chests / panes / fences / chains / signs / ladders never fully occlude a face', () => {
  assert.deepEqual(getFaceOcclusionFlags('chest', { facing: 'north' }), NO_FACES, 'chest is 14/16 → no full face')
  assert.deepEqual(getFaceOcclusionFlags('trapped_chest', { facing: 'east' }), NO_FACES)
  assert.deepEqual(getFaceOcclusionFlags('barrel', { facing: 'up' }), NO_FACES)
  for (const id of ['glass_pane', 'iron_bars', 'oak_fence', 'oak_fence_gate', 'stone_wall', 'cobblestone_wall',
    'chain', 'oak_sign', 'oak_wall_sign', 'ladder', 'rail', 'powered_rail', 'detector_rail', 'activator_rail',
    'lantern', 'soul_lantern', 'tube_coral', 'brain_coral_fan', 'sea_pickle', 'lightning_rod',
    'pointed_dripstone', 'oak_trapdoor', 'oak_door', 'lever', 'stone_button', 'oak_pressure_plate',
    'barrier']) {
    const flags = getFaceOcclusionFlags(id, {})
    if (id === 'barrier') {
      assert.deepEqual(flags, FULL_FACES, 'barrier is a full block')
    } else if (id === 'oak_trapdoor' || id === 'oak_door' || id === 'oak_fence_gate') {
      // 这些是薄板：默认朝向下不完整，但可能有一面为完整（见专门测试）
      assert.ok(FACE_DIRS.some(d => flags[d] === false), `${id} is not a full cube`)
    } else {
      assert.deepEqual(flags, NO_FACES, `${id} does not fully occlude any face`)
    }
  }
})

test('fluid-faces: canFluidPassThroughWall follows mergedFaceOccludes (either side fully occluding blocks)', () => {
  const leaf = { block: 'oak_leaves', properties: { waterlogged: 'true' } }
  const air = { block: 'air' }
  const slabBottom = { block: 'oak_slab', properties: { type: 'bottom' } }
  const slabTop = { block: 'oak_slab', properties: { type: 'top' } }
  const chest = { block: 'chest', properties: { waterlogged: 'true' } }

  // 树叶底面完整遮挡 → 向下不能穿；侧面、顶面也都完整遮挡 → 六向都不能穿
  for (const dir of FACE_DIRS) {
    assert.equal(canFluidPassThroughWall(leaf, air, dir), false, `leaves → air ${dir} blocked`)
  }
  // 下半砖：底面完整 → 向下不能穿；侧面不完整 → 水平可穿；顶面不完整 → 向上可穿
  assert.equal(canFluidPassThroughWall(slabBottom, air, 'down'), false)
  for (const dir of ['north', 'south', 'east', 'west', 'up']) {
    assert.equal(canFluidPassThroughWall(slabBottom, air, dir), true, `bottom slab → air ${dir} passes`)
  }
  // 上半砖：顶面完整 → 向上不能穿；底面不完整 → 向下可穿
  assert.equal(canFluidPassThroughWall(slabTop, air, 'up'), false)
  assert.equal(canFluidPassThroughWall(slabTop, air, 'down'), true)
  // 箱子：任何面都不完整 → 六向可穿
  for (const dir of FACE_DIRS) {
    assert.equal(canFluidPassThroughWall(chest, air, dir), true, `chest → air ${dir} passes`)
  }
  // 空气 → 空气：可穿
  for (const dir of FACE_DIRS) assert.equal(canFluidPassThroughWall(air, air, dir), true)
})

test('fluid-faces: trapdoors cover exactly one wall or horizontal face', () => {
  for (const [facing, wall] of Object.entries({ north: 'south', south: 'north', east: 'west', west: 'east' })) {
    for (const half of ['bottom', 'top']) {
      assert.deepEqual(listOccludedFaces('oak_trapdoor', { facing, half, open: 'true' }), [wall])
      assert.deepEqual(listOccludedFaces('oak_trapdoor', { facing, half, open: false }), [half === 'top' ? 'up' : 'down'])
    }
  }
  assert.deepEqual(listOccludedFaces('oak_door', { facing: 'north', half: 'lower', open: 'false' }), ['south'])
})

test('fluid-faces: closed gates have a centered 24/16 collision box, open gates have none', () => {
  for (const facing of ['north', 'south', 'west', 'east']) {
    const expected = facing === 'north' || facing === 'south'
      ? [0, 0, 0.375, 1, 1.5, 0.625] : [0.375, 0, 0, 0.625, 1.5, 1]
    for (const open of [true, false]) {
      assert.deepEqual(getBlockShape('oak_fence_gate', { facing, open }), open ? [] : [expected])
      assert.deepEqual(getFaceOcclusionFlags('oak_fence_gate', { facing, open }), NO_FACES)
    }
  }
})

test('fluid-faces: unknown blocks use conservative fallback (obvious solid blocks occlude, obvious non-full do not)', () => {
  // 未知名字像完整方块 → 六面遮挡
  assert.deepEqual(getFaceOcclusionFlags('mystery_stone_block'), FULL_FACES)
  // 未知名字像非完整方块 → 不遮挡
  assert.deepEqual(listOccludedFaces('mystery_trapdoor'), ['down'])
  assert.deepEqual(getFaceOcclusionFlags('mystery_pane'), NO_FACES)
  // 形状 API 直接可用
  assert.equal(getBlockShape('air').length, 0)
  assert.ok(getBlockShape('oak_slab', { type: 'top' }).length > 0)
})

// ===========================================================================
// 二、simulateFluids：含水方块按碰撞形状决定能否流出
// ===========================================================================

test('waterlogged leaves layer does not leak: air below and around stays dry', () => {
  // 一层 3×3 含水树叶（y=2，下方 y=1 全空）
  const layer = []
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
    layer.push({ x, y: 2, z, block: 'oak_leaves', properties: { waterlogged: 'true' } })
  }
  const bounds = { minX: -8, maxX: 8, minY: 0, maxY: 5, minZ: -8, maxZ: 8 }
  const r = simulateFluids([...floorAt(8), ...layer], { bounds })
  assert.equal(r.flowingCount, 0, 'leaves are full blocks → nothing flows out')
  for (const v of r.voxels) {
    assert.notEqual(v.block, 'water', `no water may appear (found at ${v.x},${v.y},${v.z})`)
  }
  // 下方的空气格保持为空（没有被灌满），整个框架里没有一片水
  assert.equal(waterAt(r.voxels, 0, 1, 0), undefined)
  assert.equal(waterAt(r.voxels, 1, 1, 0), undefined)
  // 树叶全部保留
  assert.equal(r.voxels.filter(v => v.block === 'oak_leaves').length, layer.length)
})

test('waterlogged bottom slab flows sideways 7 blocks but never downwards', () => {
  // 放在石质地板上：下半砖底面完整 → 不向下漏；侧面照常水平扩散 7 格
  const onFloor = runWaterlogged('oak_slab', { type: 'bottom' })
  for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    for (let d = 1; d <= 7; d++) {
      assert.equal(levelAt(onFloor.voxels, dx * d, 1, dz * d), d, `side flow level at d=${d}`)
    }
    assert.equal(waterAt(onFloor.voxels, dx * 8, 1, dz * 8), undefined, `stops at 7 blocks (dir ${dx},${dz})`)
  }
  assert.equal(onFloor.voxels.filter(v => v.block === 'water' && v.y !== 1).length, 0, 'no water below or above the slab')

  // 悬空下半砖：正下方仍是空气（底面完整，不形成下落水柱）；只有流到台阶边缘的水才会向下落
  const bounds = { minX: -8, maxX: 8, minY: -6, maxY: 5, minZ: -8, maxZ: 8 }
  const floating = simulateFluids(
    [{ x: 0, y: 2, z: 0, block: 'oak_slab', properties: { waterlogged: 'true', type: 'bottom' } }],
    { bounds }
  )
  assert.equal(waterAt(floating.voxels, 0, 1, 0), undefined, 'bottom slab never pours down from its own cell')
  assert.equal(waterAt(floating.voxels, 0, 0, 0), undefined, 'nor two blocks below')
})

test('waterlogged top slab flows sideways but does not flow downwards', () => {
  // 上半砖放在地板正上方：顶面完整 → 不会向上冒；底面只有半格（不完整）→ 可向下漏，但下方是 stone 不可进入
  const r = runWaterlogged('oak_slab', { type: 'top' })
  // 侧面水平扩散 7 格照常
  assert.equal(levelAt(r.voxels, 1, 1, 0), 1)
  assert.equal(levelAt(r.voxels, 7, 1, 0), 7)
  // 上方：上半砖顶面完整 → 不会向上冒出
  assert.equal(waterAt(r.voxels, 0, 2, 0), undefined, 'top slab does not flow upwards')
  // 下方是地板（stone），本身不可进入
  assert.equal(waterAt(r.voxels, 0, 0, 0), undefined)
})

test('waterlogged top slab has an incomplete down face (step 1 of its bottom is only half covered)', () => {
  // 悬空上半砖 → 底面不完整（只有半格）→ 可向下流
  const bounds = { minX: -6, maxX: 6, minY: -2, maxY: 4, minZ: -6, maxZ: 6 }
  const r = simulateFluids(
    [{ x: 0, y: 2, z: 0, block: 'oak_slab', properties: { waterlogged: 'true', type: 'top' } }],
    { bounds }
  )
  assert.ok(waterAt(r.voxels, 0, 1, 0), 'top slab leaks down (only half of the down face is solid)')
  assert.equal(levelAt(r.voxels, 0, 1, 0), 8, 'it forms a falling column')
})

test('waterlogged stairs: facing/half decide which sides leak', () => {
  // 悬空楼梯（下方空气），逐个朝向检查可流出的面
  const bounds = { minX: -6, maxX: 6, minY: 0, maxY: 6, minZ: -6, maxZ: 6 }
  const stairs = (props) => simulateFluids(
    [{ x: 0, y: 3, z: 0, block: 'oak_stairs', properties: { waterlogged: 'true', shape: 'straight', ...props } }],
    { bounds }
  )
  const dirs = (r) => ({
    n: waterAt(r.voxels, 0, 3, -1) !== undefined,
    s: waterAt(r.voxels, 0, 3, 1) !== undefined,
    e: waterAt(r.voxels, 1, 3, 0) !== undefined,
    w: waterAt(r.voxels, -1, 3, 0) !== undefined,
    down: waterAt(r.voxels, 0, 2, 0) !== undefined
  })

  // 下半楼梯（bottom）：底面完整 → 不向下；上台阶在 facing 反侧 → 该侧整面完整 → 不从该侧流出
  const northBottom = dirs(stairs({ facing: 'north', half: 'bottom' }))
  assert.deepEqual(northBottom, { n: false, s: true, e: true, w: true, down: false },
    'north-facing bottom stairs leak everywhere except the north full face and down')

  const southBottom = dirs(stairs({ facing: 'south', half: 'bottom' }))
  assert.deepEqual(southBottom, { n: true, s: false, e: true, w: true, down: false })
  const eastBottom = dirs(stairs({ facing: 'east', half: 'bottom' }))
  assert.deepEqual(eastBottom, { n: true, s: true, e: false, w: true, down: false })
  const westBottom = dirs(stairs({ facing: 'west', half: 'bottom' }))
  assert.deepEqual(westBottom, { n: true, s: true, e: true, w: false, down: false })

  // 上半楼梯（top）：顶面完整 → 不向上；底面只有半格（不完整）→ 可向下
  const northTopUp = waterAt(stairs({ facing: 'north', half: 'top' }).voxels, 0, 4, 0)
  assert.equal(northTopUp, undefined, 'top stairs: up face is a full base → no upward flow')
  assert.ok(waterAt(stairs({ facing: 'north', half: 'top' }).voxels, 0, 2, 0), 'top stairs: down face is half-only → leaks down')
})

test('waterlogged stairs on a stone floor: no upward flow, sideways follows facing', () => {
  const r = runWaterlogged('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight' })
  // 底面是底座（完整）但下面是 stone（不可进入）→ 不向下
  assert.equal(waterAt(r.voxels, 0, 0, 0), undefined)
  // 上方：顶面只有半格（不完整），但上方是空气 → 从上方不流（水不会向上）；水平方向照常
  assert.equal(waterAt(r.voxels, 0, 2, 0), undefined, 'no water flows up from the half top face')
  assert.equal(levelAt(r.voxels, 0, 1, -1), 3, 'north cell is fed indirectly around the stairs')
  assert.equal(levelAt(r.voxels, 1, 1, 0), 1, 'east side leaks directly')
  assert.equal(levelAt(r.voxels, -1, 1, 0), 1, 'west side leaks directly')
  assert.equal(levelAt(r.voxels, 0, 1, 1), 1, 'south side leaks directly')
})

test('waterlogged copper grate is a full block: nothing flows out', () => {
  for (const id of ['copper_grate', 'waxed_copper_grate', 'oxidized_copper_grate']) {
    const r = runWaterlogged(id, {})
    assert.equal(r.flowingCount, 0, `${id}: no flowing water`)
    assert.equal(waterAt(r.voxels, 1, 1, 0), undefined)
    assert.equal(waterAt(r.voxels, 0, 0, 0), undefined)
    // 方块本身保留
    assert.ok(r.voxels.some(v => v.block === id && v.x === 0 && v.y === 1 && v.z === 0))
  }
})

test('natural waterlogged plants (seagrass/kelp) still flow like water sources', () => {
  for (const id of ['seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'bubble_column']) {
    const r = simulateFluids([...floorAt(8), { x: 0, y: 1, z: 0, block: id }], { bounds: BOUNDS })
    assert.ok(r.flowingCount > 0, `${id}: natural waterlogged plant must spill water`)
    assert.equal(levelAt(r.voxels, 1, 1, 0), 1, `${id}: east level 1`)
    assert.equal(levelAt(r.voxels, 7, 1, 0), 7, `${id}: east reaches 7 blocks`)
    // 下方是 stone，不可进入
    assert.equal(waterAt(r.voxels, 0, 0, 0), undefined)
    assert.ok(r.voxels.some(v => v.block === id), `${id}: plant kept`)
  }
})

test('waterlogged chest (14/16 box) leaks sideways; its below face is blocked by the floor', () => {
  const r = runWaterlogged('chest', { facing: 'north' })
  assert.ok(r.flowingCount > 0, 'chest is not a full block → water leaks out')
  assert.equal(levelAt(r.voxels, 1, 1, 0), 1, 'east neighbour gets level 1')
  assert.equal(levelAt(r.voxels, 7, 1, 0), 7, 'levles 1..7 to the east')
  // 悬空箱子：底面 15/16 不是整面 → 能向下漏
  const floating = simulateFluids(
    [{ x: 0, y: 3, z: 0, block: 'chest', properties: { waterlogged: 'true', facing: 'north' } }],
    { bounds: { minX: -6, maxX: 6, minY: 0, maxY: 6, minZ: -6, maxZ: 6 } }
  )
  assert.ok(waterAt(floating.voxels, 0, 2, 0), 'floating chest leaks down (bottom is 15/16, not a full face)')
})

test('waterlogged trapdoor (closed) leaks sideways; (open) blocks its plate side', () => {
  const closed = runWaterlogged('oak_trapdoor', { facing: 'north', half: 'bottom', open: 'false' })
  assert.ok(closed.flowingCount > 0, 'closed trapdoor is a thin plate → leaks')
  assert.equal(levelAt(closed.voxels, 1, 1, 0), 1)
  // 打开的活板门贴南墙（facing=north 的 opposite）→ 南侧整面完整 → 不能直接向南穿；
  // 但水仍可绕到东西两侧再向南，所以 (0,1) 的 level 是 3 而不是 1（直接穿过会是 1）
  const open = runWaterlogged('oak_trapdoor', { facing: 'north', half: 'bottom', open: 'true' })
  assert.equal(levelAt(open.voxels, 0, 1, 1), 3, 'open trapdoor blocks direct south leak (indirect only)')
  assert.equal(levelAt(open.voxels, 1, 1, 0), 1, 'east side still leaks directly')
  assert.equal(levelAt(open.voxels, 0, 1, -1), 1, 'north side still leaks directly')
})

test('waterlogged double slab (full block) does not flow out', () => {
  const r = runWaterlogged('oak_slab', { type: 'double' })
  assert.equal(r.flowingCount, 0, 'double slab is a full block → no leak')
})

test('waterlogged fence / pane / chain / sign / ladder leak sideways (no full faces)', () => {
  for (const [id, props] of [
    ['oak_fence', {}], ['glass_pane', {}], ['chain', {}], ['oak_sign', {}], ['ladder', { facing: 'north' }],
    ['iron_bars', {}], ['stone_wall', {}], ['lantern', { hanging: 'false' }], ['rail', {}]
  ]) {
    const r = runWaterlogged(id, props)
    assert.ok(r.flowingCount > 0, `${id}: leaks sideways`)
    assert.equal(waterAt(r.voxels, 0, 0, 0), undefined, `${id}: floor is stone`)
  }
})

// ===========================================================================
// 三、回归：普通水源 / 流动水行为不变
// ===========================================================================

test('plain water source still spreads 7 blocks in every direction and falls through air', () => {
  const r = runSource()
  for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    for (let d = 1; d <= 7; d++) assert.equal(levelAt(r.voxels, dx * d, 1, dz * d), d)
    assert.equal(waterAt(r.voxels, dx * 8, 1, dz * 8), undefined)
  }
  assert.equal(r.sourceCount, 1)
  assert.equal(r.addedCount, r.flowingCount)

  // 悬空水源：向下生成 level 8 水柱，同时仍向四周水平扩散
  const falling = simulateFluids(
    [{ x: 0, y: 2, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds: { minX: -4, maxX: 6, minY: -8, maxY: 4, minZ: -4, maxZ: 4 } }
  )
  assert.equal(levelAt(falling.voxels, 0, 1, 0), 8, 'falling column below the source')
  assert.equal(levelAt(falling.voxels, 1, 2, 0), 1, 'source still spreads sideways level 1')
})

test('flowing water still cannot enter fixed blocks or waterlogged blocks', () => {
  // 普通水源旁边放一个含水树叶（不可进入）：水不会灌进树叶格
  const r = runSource([{ x: 2, y: 1, z: 0, block: 'oak_leaves', properties: { waterlogged: 'true' } }])
  assert.equal(r.voxels.some(v => v.block === 'water' && v.x === 2 && v.y === 1 && v.z === 0), false)
  // 水源旁边的含水台阶也不被水占据
  const r2 = runSource([{ x: 2, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true', type: 'bottom' } }])
  assert.equal(r2.voxels.some(v => v.block === 'water' && v.x === 2 && v.y === 1 && v.z === 0), false)
  assert.ok(r2.voxels.some(v => v.block === 'oak_slab' && v.x === 2 && v.y === 1 && v.z === 0))
})

test('flowing water must pass the wall test top side: it does not climb up into a half-covered face', () => {
  // 平地水源 + 上方（y=2, x=0）一个实心方块，验证水平正好 7 格与以前一致
  const r = runSource([{ x: 0, y: 2, z: 0, block: 'stone' }])
  assert.equal(levelAt(r.voxels, 7, 1, 0), 7)
  assert.equal(waterAt(r.voxels, 8, 1, 0), undefined)
})

test('determinism + no input mutation with waterlogged non-full blocks', () => {
  const input = [
    ...floorAt(8),
    { x: 0, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true', type: 'bottom' } },
    { x: 3, y: 1, z: 2, block: 'chest', properties: { waterlogged: 'true', facing: 'north' } }
  ]
  const snapshot = JSON.stringify(input)
  const a = simulateFluids(input, { bounds: BOUNDS })
  const b = simulateFluids(input, { bounds: BOUNDS })
  assert.equal(JSON.stringify(input), snapshot, 'input not mutated')
  assert.deepEqual(a, b, 'same input → identical output')
  assert.ok(a.flowingCount > 0)
})
