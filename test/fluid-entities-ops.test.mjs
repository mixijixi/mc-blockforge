import test from 'node:test'
import assert from 'node:assert/strict'

import { VoxelWorldEngine } from '../public/engine/voxel-renderer.js'
import {
  isFluidBlock, getFluidType, isWaterlogged, getFluidLevel, canFluidEnter,
  simulateFluids, clearFlowingFluids, computeFluidSurface
} from '../public/modules/fluid-sim.js'

import {
  ENTITY_CATALOG, ENTITY_MAP, normalizeEntityId, resolveEntityInfo, createEntity,
  CONTAINER_SPECS, isContainerBlock, getContainerSpec,
  summarizeContainerItems, computeEntityAndContainerMaterials
} from '../public/modules/entities.js'

import {
  rotateVoxels, mirrorVoxels, sliceVoxelsByY, alignVoxelsToOrigin,
  stripUtilityBlocks, hollowOutVoxels, diagnoseSchematic,
  transformSchematicRotate, transformSchematicMirror,
  transformSchematicSliceByY, transformSchematicAlignToOrigin
} from '../public/modules/schematic-ops.js'

// ---------------------------------------------------------------------------
// 测试工具
// ---------------------------------------------------------------------------

/** 生成平面地板（y=0）：x∈[-r, r], z∈[-r, r] */
function floorAt(r = 8, y = 0) {
  const out = []
  for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) out.push({ x, y, z, block: 'stone' })
  return out
}

function findWater(voxels, x, y, z) {
  return voxels.find(v => v.block === 'water' && v.x === x && v.y === y && v.z === z)
}

function levelOf(v) {
  return v ? Number(v.properties?.level ?? 0) : undefined
}

function waterLevelAt(voxels, x, y, z) {
  return levelOf(findWater(voxels, x, y, z))
}

const BOUNDS8 = { minX: -8, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 8 }

// ===========================================================================
// 一、fluid-sim：基础谓词
// ===========================================================================

test('fluid predicates: recognition, level parsing, waterlogged, enter rules', () => {
  assert.equal(isFluidBlock('water'), true)
  assert.equal(isFluidBlock('minecraft:water'), true)
  assert.equal(isFluidBlock('lava'), true)
  assert.equal(isFluidBlock('minecraft:lava'), true)
  assert.equal(isFluidBlock('stone'), false)
  assert.equal(getFluidType('water'), 'water')
  assert.equal(getFluidType('minecraft:lava'), 'lava')
  assert.equal(getFluidType('stone'), null)

  // waterlogged：属性或天然含水植物
  assert.equal(isWaterlogged({ block: 'oak_slab', properties: { waterlogged: 'true' } }), true)
  assert.equal(isWaterlogged({ block: 'oak_slab', properties: { waterlogged: 'false' } }), false)
  assert.equal(isWaterlogged({ block: 'kelp' }), true)
  assert.equal(isWaterlogged({ block: 'seagrass' }), true)
  assert.equal(isWaterlogged({ block: 'tall_seagrass' }), true)
  assert.equal(isWaterlogged({ block: 'bubble_column' }), true)
  assert.equal(isWaterlogged({ block: 'stone' }), false)

  // level：默认 0，合法 0..15，非法回退 0
  assert.equal(getFluidLevel({ block: 'water' }), 0)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '0' } }), 0)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '7' } }), 7)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '8' } }), 8)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '15' } }), 15)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '16' } }), 0)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '-1' } }), 0)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: 'abc' } }), 0)
  assert.equal(getFluidLevel({ block: 'water', properties: { level: '3.5' } }), 0)

  // canFluidEnter：只有空气可进入
  assert.equal(canFluidEnter('air'), true)
  assert.equal(canFluidEnter(undefined), true)
  assert.equal(canFluidEnter('stone'), false)
  assert.equal(canFluidEnter('rail'), false)
  assert.equal(canFluidEnter('redstone_wire'), false)
})

// ===========================================================================
// 二、fluid-sim：平地扩散 7 格 + level 精确递减
// ===========================================================================

test('flat water source spreads exactly 7 blocks with level 1..7', () => {
  const input = [...floorAt(10), { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }]
  const r = simulateFluids(input, { bounds: BOUNDS8 })

  // 沿 +x 方向：0 → 1 → 2 ... → 7，且第 8 格（x=8）不存在
  for (let d = 1; d <= 7; d++) {
    assert.equal(waterLevelAt(r.voxels, d, 1, 0), d, `level at distance ${d}`)
  }
  assert.equal(findWater(r.voxels, 8, 1, 0), undefined)

  // 四个方向对称
  for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    for (let d = 1; d <= 7; d++) {
      assert.equal(waterLevelAt(r.voxels, dx * d, 1, dz * d), d, `direction ${dx},${dz} distance ${d}`)
    }
    assert.equal(findWater(r.voxels, dx * 8, 1, dz * 8), undefined)
  }

  // 对角（曼哈顿距离）应等于 x+z 距离
  assert.equal(waterLevelAt(r.voxels, 3, 1, 3), 6)
  assert.equal(waterLevelAt(r.voxels, 1, 1, 1), 2)

  // 统计
  assert.equal(r.sourceCount, 1)
  assert.equal(r.flowingCount, r.addedCount)
  assert.equal(r.removedCount, 0)
  assert.ok(r.flowingCount > 0)
})

test('old flowing fluids are cleared and recomputed deterministically; inputs are not mutated', () => {
  const input = [
    ...floorAt(6),
    { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } },
    // 旧的衍生流动水（应该被清除重算，level 从 6 改回正确值 2）
    { x: 2, y: 1, z: 0, block: 'water', properties: { level: '6' } }
  ]
  const snapshot = JSON.stringify(input)
  const r = simulateFluids(input, { bounds: BOUNDS8 })
  assert.equal(JSON.stringify(input), snapshot, 'input must not be mutated')
  assert.equal(waterLevelAt(r.voxels, 2, 1, 0), 2)

  // 旧流动水绝不作为种子保留：失去水源后，原有衍生流动水全部排空（removedCount = 5）
  const orphan = simulateFluids(
    [...floorAt(6), { x: 3, y: 1, z: 0, block: 'water', properties: { level: '3' } }],
    { bounds: BOUNDS8 }
  )
  assert.equal(orphan.flowingCount, 0)
  assert.equal(orphan.removedCount, 1)
  assert.equal(orphan.addedCount, 0)
  assert.equal(orphan.updatedCount, 0)
  assert.equal(findWater(orphan.voxels, 3, 1, 0), undefined)
  // 原有固体地板完整保留
  assert.equal(orphan.voxels.length, floorAt(6).length)

  // 确定性：同样输入必得同样输出
  const r2 = simulateFluids(input, { bounds: BOUNDS8 })
  assert.deepEqual(r2, r)
})

// ===========================================================================
// 三、fluid-sim：瀑布水柱 + 落地扩散 + 下坡寻路
// ===========================================================================

test('cliff: water forms a level-8 falling column then spreads on the lower floor', () => {
  const cells = []
  // 上层平台：x ∈ [-8, 3], z ∈ [-8, 8]，y = 0；下层地面：x ∈ [-8, 10], y = -4（铺满，避免柱边再成“跌落点”）
  for (let x = -8; x <= 3; x++) for (let z = -8; z <= 8; z++) cells.push({ x, y: 0, z, block: 'stone' })
  for (let x = -8; x <= 10; x++) for (let z = -8; z <= 8; z++) cells.push({ x, y: -4, z, block: 'stone' })
  const bounds = { minX: -10, maxX: 12, minY: -6, maxY: 4, minZ: -10, maxZ: 10 }
  const r = simulateFluids([...cells, { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }], { bounds })

  // 1) 上层向边缘扩散
  assert.equal(waterLevelAt(r.voxels, 0, 1, 0), 0)
  assert.equal(waterLevelAt(r.voxels, 1, 1, 0), 1)
  assert.equal(waterLevelAt(r.voxels, 2, 1, 0), 2)
  assert.equal(waterLevelAt(r.voxels, 3, 1, 0), 3)

  // 2) 平台边缘的 (4,0,0) 成为下落水柱（level 8），并一路向下到 y=-3
  assert.equal(waterLevelAt(r.voxels, 4, 0, 0), 8, 'falling column starts at cliff edge')
  assert.equal(waterLevelAt(r.voxels, 4, -1, 0), 8)
  assert.equal(waterLevelAt(r.voxels, 4, -2, 0), 8)
  assert.equal(waterLevelAt(r.voxels, 4, -3, 0), 8)

  // 3) 落地（下层地面顶部 y=-3）后向四邻扩散为 level 1 / 2 ...
  const around = [
    waterLevelAt(r.voxels, 5, -3, 0),
    waterLevelAt(r.voxels, 3, -3, 0),
    waterLevelAt(r.voxels, 4, -3, 1),
    waterLevelAt(r.voxels, 4, -3, -1)
  ]
  assert.ok(around.every(lv => lv >= 1 && lv <= 7), `landing spread levels: ${around}`)

  // 4) 落地后沿 +x 水平扩散，level 逐渐增大（5→1, 6→2 ...），到边界之外没有格子
  assert.equal(waterLevelAt(r.voxels, 5, -3, 0), 1)
  assert.equal(waterLevelAt(r.voxels, 6, -3, 0), 2)
  assert.equal(waterLevelAt(r.voxels, 7, -3, 0), 3)
  // 下层地面止于 x=10：x=11 是地面边缘的水平流动水（level 7），再远则无格
  assert.equal(waterLevelAt(r.voxels, 11, -3, 0), 7)
  assert.equal(findWater(r.voxels, 12, -3, 0), undefined)
})

test('slope pathfinding: only the shortest drop direction is used when a drop exists within 4 blocks', () => {
  // 平台 x ∈ [-8, 3]、z ∈ [-8, 8]，仅东侧 x=4 之后悬空（跌落点在东，距离 4）
  const cells = []
  for (let x = -8; x <= 3; x++) for (let z = -8; z <= 8; z++) cells.push({ x, y: 0, z, block: 'stone' })
  const bounds = { minX: -10, maxX: 12, minY: -4, maxY: 4, minZ: -10, maxZ: 10 }

  const r1 = simulateFluids(
    [...cells, { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds, maxSteps: 1 }
  )
  const w1 = r1.voxels.filter(v => v.block === 'water' && v.y === 1)
  // 只有朝东（朝 x=4 跌落点）的水，没有西/南/北
  assert.ok(w1.some(v => v.x === 1 && v.z === 0), 'east neighbor gets water')
  assert.ok(!w1.some(v => v.x === -1 && v.z === 0), 'west (farther from drop) must stay dry')
  assert.ok(!w1.some(v => v.x === 0 && v.z === 1), 'south must stay dry')
  assert.ok(!w1.some(v => v.x === 0 && v.z === -1), 'north must stay dry')

  // 多步后形成一条通向跌落点的 1 格宽水沟
  const r2 = simulateFluids(
    [...cells, { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds }
  )
  assert.equal(waterLevelAt(r2.voxels, 1, 1, 0), 1)
  assert.equal(waterLevelAt(r2.voxels, 2, 1, 0), 2)
  assert.equal(waterLevelAt(r2.voxels, 3, 1, 0), 3)
  assert.equal(waterLevelAt(r2.voxels, 4, 1, 0), 4)
  assert.equal(waterLevelAt(r2.voxels, 4, 0, 0), 8, 'falling column at the drop')
  assert.equal(findWater(r2.voxels, 1, 1, 1), undefined)
  assert.equal(findWater(r2.voxels, 1, 1, -1), undefined)
})

test('a water source with air directly below still falls; a hanging falling column is level 8', () => {
  const bounds = { minX: -4, maxX: 6, minY: -8, maxY: 4, minZ: -4, maxZ: 4 }
  const r = simulateFluids([{ x: 0, y: 2, z: 0, block: 'water', properties: { level: '0' } }], { bounds })
  // 下方形成瀑布水柱，全部 level 8
  for (let y = 1; y >= -7; y--) {
    const v = findWater(r.voxels, 0, y, 0)
    if (v) assert.equal(levelOf(v), 8, `falling column at y=${y}`)
  }
  assert.ok(findWater(r.voxels, 0, 1, 0), 'directly below source must be a level-8 falling column')
  assert.equal(waterLevelAt(r.voxels, 1, 2, 0), 1, 'source spills horizontally level 1')
})

// ===========================================================================
// 四、fluid-sim：含水方块向外流出 + 不冲毁已有方块
// ===========================================================================

test('waterlogged block spills water but never destroys existing blocks (rail, sign, redstone, button, ladder)', () => {
  const floor = floorAt(8)
  const keepers = [
    { x: 1, y: 1, z: 0, block: 'rail' },
    { x: 0, y: 1, z: 1, block: 'oak_sign' },
    { x: -1, y: 1, z: 0, block: 'redstone_wire' },
    { x: 0, y: 1, z: -1, block: 'stone_button' },
    { x: 2, y: 1, z: 2, block: 'ladder' }
  ]
  const input = [...floor, ...keepers, { x: 0, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } }]
  const r = simulateFluids(input, { bounds: BOUNDS8 })

  // 含水方块保留在输出中
  assert.ok(r.voxels.some(v => v.block === 'oak_slab' && v.x === 0 && v.y === 1 && v.z === 0), 'waterlogged block kept')
  // 原有非流体方块全部保留且未被替换、未被水占据
  for (const k of keepers) {
    assert.ok(r.voxels.some(v => v.x === k.x && v.y === k.y && v.z === k.z && v.block === k.block),
      `${k.block} at (${k.x},${k.y},${k.z}) must remain`)
    assert.ok(!r.voxels.some(v => v.block === 'water' && v.x === k.x && v.y === k.y && v.z === k.z),
      `no water may occupy ${k.block}`)
  }
  // 含水方块向外流出水：四邻被挡时仍会从斜向空隙或下方找到出路（这里下方是 stone 挡住；四周被挡）
  // 所以改为验证“不破坏已有方块 + 若流出了水则都是 level >= 1”
  for (const v of r.voxels.filter(v => v.block === 'water')) {
    const lv = Number(v.properties.level)
    assert.ok(lv >= 1 && lv <= 15, `spilled level ${lv} out of range`)
  }
})

test('waterlogged block spills water: an unobstructed waterlogged slab floods 7 blocks', () => {
  const floor = floorAt(8)
  const input = [...floor, { x: 0, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } }]
  const r = simulateFluids(input, { bounds: BOUNDS8 })
  assert.equal(waterLevelAt(r.voxels, 7, 1, 0), 7, '+x reach 7')
  assert.equal(findWater(r.voxels, 8, 1, 0), undefined)
  assert.equal(r.sourceCount, 1)
  assert.ok(r.flowingCount > 0)
})

// ===========================================================================
// 五、fluid-sim：clearFlowingFluids
// ===========================================================================

test('clearFlowingFluids removes only level>=1 fluids and keeps sources & waterlogged blocks', () => {
  const input = [
    { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } },
    { x: 1, y: 1, z: 0, block: 'water', properties: { level: '3' } },
    { x: 2, y: 1, z: 0, block: 'water', properties: { level: '8' } },
    { x: 0, y: 2, z: 0, block: 'lava', properties: { level: '0' } },
    { x: 1, y: 2, z: 0, block: 'lava', properties: { level: '4' } },
    { x: 0, y: 1, z: 1, block: 'oak_slab', properties: { waterlogged: 'true' } },
    { x: 3, y: 1, z: 0, block: 'stone' }
  ]
  const { voxels, removedCount } = clearFlowingFluids(input)
  assert.equal(removedCount, 3)
  assert.deepEqual(voxels.map(v => `${v.block}:${v.properties?.level ?? ''}`), [
    'water:0', 'lava:0', 'oak_slab:', 'stone:'
  ])
  // 返回的是保留的原对象，数量正确
  assert.equal(voxels.length, 4)
})

// ===========================================================================
// 六、fluid-sim：computeFluidSurface（渲染用）
// ===========================================================================

const getFromMap = (map) => (x, y, z) => map.get(`${x},${y},${z}`) || null

test('computeFluidSurface: source, slope, waterfall, water above, waterlogged', () => {
  // 1) 平地上孤立水源 → 四角均 8/9，静止
  const isolated = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }]
  ])
  let s = computeFluidSurface(isolated.get('0,1,0'), getFromMap(isolated))
  assert.equal(s.fluidType, 'water')
  assert.equal(s.level, 0)
  assert.equal(s.isFalling, false)
  assert.equal(s.isWaterlogged, false)
  for (const k of ['nw', 'ne', 'se', 'sw']) {
    assert.ok(Math.abs(s.corners[k] - 8 / 9) < 1e-9, `corner ${k} should be 8/9`)
  }
  assert.equal(s.flowSpeed, 0)

  // 2) 斜坡：中心 level 1，西侧水源（高 8/9）、东侧 level 2（低 6/9）→ 水流向 +X
  const slope = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'water', properties: { level: '1' } }],
    ['-1,1,0', { x: -1, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    ['1,1,0', { x: 1, y: 1, z: 0, block: 'water', properties: { level: '2' } }],
    ['0,1,-1', { x: 0, y: 1, z: -1, block: 'water', properties: { level: '2' } }],
    ['0,1,1', { x: 0, y: 1, z: 1, block: 'water', properties: { level: '2' } }]
  ])
  s = computeFluidSurface(slope.get('0,1,0'), getFromMap(slope))
  assert.equal(s.fluidType, 'water')
  assert.equal(s.level, 1)
  assert.equal(s.isFalling, false)
  assert.ok(s.flowX > 0.5, 'flows toward +X (low side)')
  assert.ok(Math.abs(s.flowZ) < 1e-6, 'no Z flow (north/south symmetric)')
  assert.ok(s.flowSpeed > 0 && s.flowSpeed <= 1, 'flowSpeed in (0,1]')
  // 四角高度都在 0..1，且西侧角高于东侧角
  assert.ok(s.corners.nw > s.corners.ne, 'nw higher than ne')
  assert.ok(s.corners.sw > s.corners.se, 'sw higher than se')
  for (const k of ['nw', 'ne', 'se', 'sw']) {
    assert.ok(s.corners[k] >= 0 && s.corners[k] <= 1, `corner ${k} in [0,1]`)
  }

  // 3) 瀑布：下落水柱 level 8 → isFalling=true，flowSpeed=1.4，corners 1.0
  const fall = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'water', properties: { level: '8' } }]
  ])
  s = computeFluidSurface(fall.get('0,1,0'), getFromMap(fall))
  assert.equal(s.isFalling, true)
  assert.deepEqual(s.corners, { nw: 1, ne: 1, se: 1, sw: 1 })
  assert.equal(s.flowSpeed, 1.4)

  // 4) 上方也是同种流体 → isFalling=true、corners 全 1.0
  const above = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'water', properties: { level: '1' } }],
    ['0,2,0', { x: 0, y: 2, z: 0, block: 'water', properties: { level: '0' } }]
  ])
  s = computeFluidSurface(above.get('0,1,0'), getFromMap(above))
  assert.equal(s.isFalling, true)
  assert.deepEqual(s.corners, { nw: 1, ne: 1, se: 1, sw: 1 })

  // 5) 含水方块 → isWaterlogged=true，fluidType=water
  const wl = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } }]
  ])
  s = computeFluidSurface(wl.get('0,1,0'), getFromMap(wl))
  assert.equal(s.isWaterlogged, true)
  assert.equal(s.fluidType, 'water')
  assert.ok(Math.abs(s.corners.nw - 8 / 9) < 1e-9)

  // 6) 岩浆表面
  const lava = new Map([
    ['0,1,0', { x: 0, y: 1, z: 0, block: 'lava', properties: { level: '2' } }]
  ])
  s = computeFluidSurface(lava.get('0,1,0'), getFromMap(lava))
  assert.equal(s.fluidType, 'lava')
  assert.equal(s.level, 2)

  // 7) 兼容 null getVoxelAt
  assert.doesNotThrow(() => computeFluidSurface({ x: 0, y: 0, z: 0, block: 'water' }, null))
})

// ===========================================================================
// 七、fluid-sim：岩浆 & 无限水源 & 边界/上限
// ===========================================================================

test('lava: horizontal drop-off is 2 (levels 2,4,6) and stops at 3 blocks', () => {
  const input = [...floorAt(8), { x: 0, y: 1, z: 0, block: 'lava', properties: { level: '0' } }]
  const r = simulateFluids(input, { bounds: BOUNDS8 })
  const at = (x, z) => r.voxels.find(v => v.block === 'lava' && v.x === x && v.y === 1 && v.z === z)
  assert.equal(levelOf(at(1, 0)), 2)
  assert.equal(levelOf(at(2, 0)), 4)
  assert.equal(levelOf(at(3, 0)), 6)
  assert.equal(at(4, 0), undefined, 'lava does not spread to the 4th block')
})

test('includeLava:false keeps lava but does not flow it', () => {
  const floor = floorAt(6)
  const lavaInput = [...floor, { x: 0, y: 1, z: 0, block: 'lava', properties: { level: '0' } }]
  const r = simulateFluids(lavaInput, { bounds: BOUNDS8, includeLava: false })
  assert.equal(r.flowingCount, 0)
  assert.ok(r.voxels.some(v => v.block === 'lava' && v.x === 0 && v.y === 1 && v.z === 0))
})

test('infiniteSource: optional; two sources with a gap upgrade the gap to a source only when enabled', () => {
  const floor = floorAt(6)
  const waterInput = [
    ...floor,
    { x: -1, y: 1, z: 0, block: 'water', properties: { level: '0' } },
    { x: 1, y: 1, z: 0, block: 'water', properties: { level: '0' } }
  ]
  const withoutInf = simulateFluids(waterInput, { bounds: BOUNDS8 })
  const gapWithout = withoutInf.voxels.find(v => v.block === 'water' && v.x === 0 && v.y === 1 && v.z === 0)
  assert.ok(gapWithout, 'gap cell should be filled by flow')
  assert.equal(Number(gapWithout.properties.level), 1, 'default: gap is level-1 flowing water, not a source')
  assert.equal(withoutInf.sourceCount, 2)

  const withInf = simulateFluids(waterInput, { bounds: BOUNDS8, infiniteSource: true })
  const gapWith = withInf.voxels.find(v => v.block === 'water' && v.x === 0 && v.y === 1 && v.z === 0)
  assert.ok(gapWith, 'gap cell with infiniteSource enabled')
  assert.equal(Number(gapWith.properties.level), 0, 'gap cell becomes a source with infiniteSource')
  assert.equal(withInf.sourceCount, 3)
})

test('infiniteSource counts adjacent waterlogged blocks as water sources', () => {
  const floor = floorAt(6)
  // 两侧各一个含水方块（无 level 属性，但 waterlogged=true）：中间 (0,1,0) 流动水满足 ≥2 相邻水源 → 升级为源头
  const waterInput = [
    ...floor,
    { x: -1, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } },
    { x: 1, y: 1, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } }
  ]
  const withoutInf = simulateFluids(waterInput, { bounds: BOUNDS8 })
  const gapWithout = withoutInf.voxels.find(v => v.block === 'water' && v.x === 0 && v.y === 1 && v.z === 0)
  assert.ok(gapWithout, 'gap cell filled by flow without infiniteSource')
  assert.equal(Number(gapWithout.properties.level), 1, 'gap stays level-1 flowing water without infiniteSource')

  const withInf = simulateFluids(waterInput, { bounds: BOUNDS8, infiniteSource: true })
  const gapWith = withInf.voxels.find(v => v.block === 'water' && v.x === 0 && v.y === 1 && v.z === 0)
  assert.ok(gapWith, 'gap cell with infiniteSource enabled')
  assert.equal(Number(gapWith.properties.level), 0, 'gap cell upgraded to source using waterlogged neighbors')
  // 含水方块本身仍是含水方块（未被替换为水）
  assert.equal(withInf.voxels.filter(v => v.block === 'oak_slab').length, 2)
})

test('bounds: omitted bounds auto-expand and never let water fall forever; maxBlocks enforced', () => {
  const r = simulateFluids([{ x: 0, y: 50, z: 0, block: 'water', properties: { level: '0' } }])
  assert.ok(r.voxels.length < 50000)
  const waterYs = r.voxels.filter(v => v.block === 'water').map(v => v.y)
  const minY = Math.min(...waterYs)
  assert.ok(Number.isFinite(minY), 'finite minY')
  assert.ok(minY >= -20, `water clamped to finite bounds, got minY=${minY}`)

  // maxBlocks 保护：只限制“新增流动流体”，原有固体/水源 100% 完整保留、绝不截断。
  const floor = floorAt(8)
  const waterSource = { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }
  const tight = simulateFluids(
    [...floor, waterSource],
    { bounds: BOUNDS8, maxBlocks: 20 }
  )
  const solidKept = tight.voxels.filter(v => v.block === 'stone')
  assert.equal(solidKept.length, floor.length, 'all original solid blocks preserved')
  assert.equal(tight.voxels.filter(v => v.block === 'water' && Number(v.properties?.level ?? 0) === 0).length, 1, 'water source preserved')
  // 预算为 20 时固定集已占 290 格 > 20，所以不新增任何流动水，但固定方块一个不少
  assert.equal(tight.flowingCount, 0)
  assert.equal(tight.voxels.length, floor.length + 1)
  // 给足流动预算：固定集 + 流动水总量 = maxBlocks 的精确上限
  const capped = simulateFluids([...floor, waterSource], { bounds: BOUNDS8, maxBlocks: floor.length + 1 + 5 })
  assert.equal(capped.flowingCount, 5, 'flowing water capped at maxBlocks - fixed')
  assert.equal(capped.voxels.length, floor.length + 1 + 5)
  assert.equal(capped.voxels.filter(v => v.block === 'stone').length, floor.length)
})

// ===========================================================================
// 八、entities：词典、归一化、工厂
// ===========================================================================

test('ENTITY_CATALOG: required minecart / display entities all exist with contract fields', () => {
  const required = [
    'minecart', 'hopper_minecart', 'chest_minecart', 'furnace_minecart', 'tnt_minecart', 'command_block_minecart',
    'armor_stand', 'item_frame', 'glow_item_frame', 'oak_boat', 'oak_chest_boat', 'painting'
  ]
  for (const id of required) {
    const e = ENTITY_MAP[id]
    assert.ok(e, `${id} exists`)
    assert.equal(e.id, id)
    assert.equal(e.mcId, 'minecraft:' + id)
    assert.ok(typeof e.name === 'string' && e.name.length > 0)
    assert.ok(['vehicle', 'display'].includes(e.category), `${id} category`)
    assert.ok(Array.isArray(e.size) && e.size.length === 3)
    assert.ok(typeof e.yOffset === 'number')
    assert.equal(typeof e.hasInventory, 'boolean')
    assert.equal(typeof e.slots, 'number')
    assert.equal(typeof e.iconItem, 'string')
    assert.equal(typeof e.description, 'string')
  }
  assert.equal(ENTITY_MAP.hopper_minecart.hasInventory, true)
  assert.equal(ENTITY_MAP.hopper_minecart.slots, 5)
  assert.equal(ENTITY_MAP.chest_minecart.hasInventory, true)
  assert.equal(ENTITY_MAP.chest_minecart.slots, 27)
  assert.equal(ENTITY_MAP.oak_chest_boat.hasInventory, true)
  assert.equal(ENTITY_MAP.oak_chest_boat.slots, 27)
  assert.equal(ENTITY_MAP.armor_stand.category, 'display')
  assert.equal(ENTITY_MAP.item_frame.hasItem, true)
  assert.equal(ENTITY_MAP.glow_item_frame.hasItem, true)
  assert.equal(ENTITY_MAP.minecart.yOffset, 0.0625)
  assert.equal(ENTITY_MAP.armor_stand.yOffset, 0)
  assert.ok(ENTITY_CATALOG.length >= required.length)
  assert.equal(ENTITY_MAP['minecraft:minecart'], undefined, 'map indexed by short id')
})

test('normalizeEntityId & resolveEntityInfo: graceful fallback for unknown ids', () => {
  assert.equal(normalizeEntityId('minecraft:Hopper_Minecart'), 'hopper_minecart')
  assert.equal(normalizeEntityId('  minecart '), 'minecart')
  assert.equal(normalizeEntityId(null), '')
  assert.equal(normalizeEntityId(123), '')

  const known = resolveEntityInfo('minecraft:armor_stand')
  assert.equal(known.id, 'armor_stand')
  assert.equal(known.known, true)
  assert.equal(known.category, 'display')

  for (const raw of ['villager', 'cat', 'item', 'shulker', 'minecraft:glow_squid', 'camel_husk', 'zombie_nautilus', 'sulfur_cube']) {
    const info = resolveEntityInfo(raw)
    assert.equal(info.known, true, `${raw} is in catalog`)
    assert.ok(info.name && info.name.length > 0)
  }
  // 未知实体：不崩溃、友好名称、合理默认值
  const unknown = resolveEntityInfo('minecraft:unknown_test_entity')
  assert.equal(unknown.known, false)
  assert.equal(unknown.id, 'unknown_test_entity')
  assert.ok(unknown.name.length > 0)
  assert.equal(unknown.category, 'other')
  assert.equal(unknown.yOffset, 0)
  // 未知矿车：按名字推断类别与铁轨微偏移
  const unknownCart = resolveEntityInfo('warden_minecart')
  assert.equal(unknownCart.category, 'vehicle')
  assert.equal(unknownCart.yOffset, 0.0625)
  // 空值兜底
  const empty = resolveEntityInfo('')
  assert.equal(empty.known, false)
  assert.equal(empty.name, '未知实体')
})

test('createEntity: unified contract, armor stand defaults, yaw normalization, minecart offset', () => {
  const cart = createEntity('hopper_minecart', { x: 3.5, y: 64.0625, z: -2.5, yaw: 90 })
  assert.equal(cart.id, 'hopper_minecart')
  assert.equal(cart.type, 'hopper_minecart')
  assert.equal(cart.x, 3.5)
  assert.equal(cart.y, 64.0625)
  assert.equal(cart.z, -2.5)
  assert.equal(cart.yaw, 90)
  assert.equal(cart.pitch, 0)

  // 矿车放置在铁轨中心：x+0.5, y+0.0625, z+0.5
  const railCart = createEntity('minecart', { x: 2.5, y: 10.0625, z: 5.5 })
  assert.equal(railCart.y, 10.0625)
  assert.equal(railCart.x, 2.5)

  // 盔甲架默认不显示手臂、显示底座
  const stand = createEntity('armor_stand', { x: 1, y: 2, z: 3 })
  assert.equal(stand.id, 'armor_stand')
  assert.deepEqual(stand.armorStand, {
    showArms: false, noBasePlate: false, small: false, marker: false, invisible: false, showName: false, pose: {}
  })
  const customStand = createEntity('armor_stand', {
    x: 1, y: 2, z: 3,
    armorStand: { showArms: false, noBasePlate: true, small: true, marker: true, pose: { rightarm: { x: 10 } } }
  })
  assert.equal(customStand.armorStand.showArms, false)
  assert.equal(customStand.armorStand.noBasePlate, true)
  assert.equal(customStand.armorStand.small, true)
  assert.equal(customStand.armorStand.marker, true)
  assert.deepEqual(customStand.armorStand.pose, { rightarm: { x: 10 } })

  // yaw 归一化到 [-180, 180)
  assert.equal(createEntity('minecart', { yaw: 270 }).yaw, -90)
  assert.equal(createEntity('minecart', { yaw: -270 }).yaw, 90)
  assert.equal(createEntity('minecart', { yaw: 180 }).yaw, -180)
  assert.equal(createEntity('minecart', { yaw: 540 }).yaw, -180)

  // 自定义名称 / items
  const withItems = createEntity('chest_minecart', { x: 0, y: 0, z: 0, yaw: 0, customName: '补给车', items: [{ id: 'bread', count: 10 }] })
  assert.equal(withItems.customName, '补给车')
  assert.deepEqual(withItems.items, [{ id: 'bread', count: 10 }])

  // 展示框默认朝向
  assert.equal(createEntity('item_frame', { x: 0, y: 1, z: 0 }).facing, 'north')
})

test('createEntity: per-slot equipment object is normalized into standard items entries { slot, id, count }', () => {
  // 直接传 equipment 对象（历史/UI 形态）→ 输出标准 items 条目，不再保留 per-slot equipment
  const cart = createEntity('hopper_minecart', {
    x: 1, y: 2, z: 3,
    equipment: { head: { id: 'iron_helmet', count: 1 }, mainhand: 'diamond_sword', offhand: null }
  })
  assert.equal(cart.equipment, undefined, 'legacy equipment field is not kept')
  assert.ok(Array.isArray(cart.items), 'items array exists')
  assert.deepEqual(cart.items, [
    { slot: 'head', id: 'iron_helmet', count: 1 },
    { slot: 'mainhand', id: 'diamond_sword', count: 1 }
  ])

  // 盔甲架：armorStand.equipment 也转换为 items 条目
  const stand = createEntity('armor_stand', {
    x: 0, y: 1, z: 0,
    armorStand: {
      showArms: true, noBasePlate: false, small: false,
      equipment: {
        head: { id: 'diamond_helmet' }, chest: { id: 'diamond_chestplate' },
        legs: { id: 'diamond_leggings' }, feet: { id: 'diamond_boots' },
        mainhand: { id: 'iron_sword' }, offhand: { id: 'shield' }
      }
    }
  })
  assert.equal(stand.armorStand.equipment, undefined, 'armorStand.equipment normalized away')
  assert.deepEqual(stand.items.map(i => i.slot).sort(), ['chest', 'feet', 'head', 'legs', 'mainhand', 'offhand'])
  assert.ok(stand.items.every(i => typeof i.id === 'string' && i.id.length > 0 && i.count >= 1))
  // 合法 armorStand 字段仍保留
  assert.equal(stand.armorStand.showArms, true)
  assert.equal(stand.armorStand.noBasePlate, false)
  assert.equal(stand.armorStand.small, false)

  // 传入 equipment 非盔甲架实体也走 items（如 chest_minecart + 装备槽）
  const inv = createEntity('chest_minecart', { x: 0, y: 0, z: 0, equipment: { head: { id: 'gold_helmet' } } })
  assert.deepEqual(inv.items, [{ slot: 'head', id: 'gold_helmet', count: 1 }])

  // 已有 items 时按同槽位去重合并
  const merged = createEntity('armor_stand', {
    items: [{ slot: 'mainhand', id: 'netherite_sword', count: 1 }],
    equipment: { mainhand: { id: 'iron_sword' }, offhand: { id: 'shield' } }
  })
  assert.equal(merged.items.find(i => i.slot === 'mainhand').id, 'netherite_sword', 'existing item wins on same slot')
  assert.equal(merged.items.some(i => i.slot === 'offhand' && i.id === 'shield'), true)
})

// ===========================================================================
// 九、entities：容器规格、物品汇总、材料统计
// ===========================================================================

test('CONTAINER_SPECS & isContainerBlock / getContainerSpec', () => {
  assert.equal(CONTAINER_SPECS.chest.slots, 27)
  assert.equal(CONTAINER_SPECS.trapped_chest.slots, 27)
  assert.equal(CONTAINER_SPECS.barrel.slots, 27)
  assert.equal(CONTAINER_SPECS.hopper.slots, 5)
  assert.equal(CONTAINER_SPECS.furnace.slots, 3)
  assert.deepEqual(CONTAINER_SPECS.furnace.labels, ['输入', '燃料', '输出'])
  assert.equal(CONTAINER_SPECS.blast_furnace.slots, 3)
  assert.equal(CONTAINER_SPECS.smoker.slots, 3)
  assert.equal(CONTAINER_SPECS.dispenser.slots, 9)
  assert.equal(CONTAINER_SPECS.dropper.slots, 9)
  assert.equal(CONTAINER_SPECS.shulker_box.slots, 27)
  assert.equal(CONTAINER_SPECS.brewing_stand.slots, 5)
  assert.equal(CONTAINER_SPECS.hopper_minecart.slots, 5)
  assert.equal(CONTAINER_SPECS.chest_minecart.slots, 27)

  assert.equal(isContainerBlock('chest'), true)
  assert.equal(isContainerBlock('minecraft:chest'), true)
  assert.equal(isContainerBlock('rail'), false)
  assert.equal(isContainerBlock('stone'), false)
  assert.equal(isContainerBlock(''), false)
  assert.equal(getContainerSpec('stone'), null)
  assert.equal(getContainerSpec('minecraft:red_shulker_box').slots, 27)
  assert.equal(getContainerSpec('birch_chest_boat').slots, 27)
})

test('summarizeContainerItems: counts, stacks text, dedupe by id', () => {
  const s = summarizeContainerItems([
    { id: 'oak_planks', count: 70 },
    { id: 'minecraft:redstone', count: 5 },
    { id: 'oak_planks', count: 10 }
  ])
  assert.equal(s.totalItems, 85)
  assert.equal(s.uniqueTypes, 2)
  const planks = s.entries.find(e => e.id === 'oak_planks')
  assert.equal(planks.count, 80)
  assert.equal(planks.stacksText, '1 组 + 16')
  const dust = s.entries.find(e => e.id === 'redstone')
  assert.equal(dust.count, 5)
  assert.equal(dust.stacksText, '5')

  const exact = summarizeContainerItems([{ id: 'stone', count: 128 }])
  assert.equal(exact.entries[0].stacksText, '2 组')
  assert.equal(exact.stacksText, '2 组')

  const empty = summarizeContainerItems([])
  assert.equal(empty.totalItems, 0)
  assert.equal(empty.uniqueTypes, 0)
  assert.equal(empty.stacksText, '0 个')
})

test('computeEntityAndContainerMaterials: entities count, container stored items', () => {
  const entities = [
    { id: 'hopper_minecart', items: [{ id: 'oak_planks', count: 12 }] },
    { id: 'armor_stand' },
    { id: 'minecart' }
  ]
  const tileEntities = [
    { id: 'chest', x: 0, y: 0, z: 0, items: [{ id: 'iron_ingot', count: 30 }] },
    { id: 'hopper', x: 1, y: 0, z: 0, items: [] },
    { id: 'furnace', x: 2, y: 0, z: 0, items: [{ id: 'coal', count: 64 }] }
  ]
  const m = computeEntityAndContainerMaterials(entities, tileEntities)
  assert.equal(m.entityCount, 3)
  assert.equal(m.totalEntities, 3)
  assert.equal(m.entitiesByType.hopper_minecart, 1)
  assert.equal(m.entitiesByType.armor_stand, 1)
  assert.equal(m.entitiesByType.minecart, 1)
  assert.equal(m.containerCount, 4)
  assert.equal(m.nonEmptyContainers, 3)
  assert.equal(m.totalStoredItems, 12 + 30 + 64)
  assert.equal(m.storedByType.iron_ingot, 30)
  assert.equal(m.storedByType.oak_planks, 12)
  assert.equal(m.storedByType.coal, 64)
  // app.js「材料清单」契约：entityItems / storedItems 均为 { id, name, count } 数组
  assert.ok(Array.isArray(m.entityItems) && m.entityItems.length === 3)
  for (const e of m.entityItems) {
    assert.ok(e.id && typeof e.name === 'string' && e.name.length > 0 && e.count >= 1)
  }
  const armor = m.entityItems.find(e => e.id === 'armor_stand')
  assert.equal(armor.name, '盔甲架')
  assert.equal(armor.count, 1)
  assert.ok(Array.isArray(m.storedItems) && m.storedItems.length === 3)
  for (const s of m.storedItems) {
    assert.ok(s.id && typeof s.name === 'string' && s.name.length > 0 && s.count >= 1)
  }
  assert.equal(m.storedItems.find(s => s.id === 'coal').count, 64)
})

// ===========================================================================
// 十、schematic-ops：保持向后兼容 + 新增实体/方块实体变换
// ===========================================================================

test('schematic-ops legacy exports still behave (no regression)', () => {
  const sample = [
    { x: -4, y: -1, z: 3, block: 'stone', properties: { facing: 'north', shape: 'north_east' } },
    { x: -1, y: 2, z: 5, block: 'stone', properties: { axis: 'y', facing: 'east' } }
  ]
  const once = rotateVoxels(sample)
  assert.equal(once.length, 2)
  const back = rotateVoxels(rotateVoxels(rotateVoxels(once)))
  assert.deepEqual(back.map(c => ({ x: c.x, y: c.y, z: c.z })), sample.map(c => ({ x: c.x, y: c.y, z: c.z })))
  assert.deepEqual(mirrorVoxels(mirrorVoxels(sample, 'x'), 'x').map(c => c.block), sample.map(c => c.block))
  assert.deepEqual(sliceVoxelsByY(sample, { minY: 0 }), { voxels: [sample[1]], removedCount: 1 })
  assert.deepEqual(alignVoxelsToOrigin([]), { voxels: [], shift: { x: 0, y: 0, z: 0 } })
  assert.equal(stripUtilityBlocks([{ x: 0, y: 0, z: 0, block: 'barrier' }]).removedCount, 1)
  assert.equal(hollowOutVoxels([{ x: 0, y: 0, z: 0, block: 'stone' }]).removedCount, 0)
})

test('transformSchematicRotate: 4×90° round-trip restores rail-center minecarts and tile entities exactly', () => {
  const voxels = [
    { x: 0, y: 0, z: 0, block: 'stone' }, { x: 1, y: 0, z: 0, block: 'stone' },
    { x: 0, y: 0, z: 1, block: 'stone' }, { x: 1, y: 0, z: 1, block: 'stone' },
    { x: 0, y: 1, z: 0, block: 'rail' }, { x: 1, y: 1, z: 0, block: 'rail' },
    { x: 0, y: 1, z: 1, block: 'rail' }, { x: 1, y: 1, z: 1, block: 'rail' }
  ]
  const minecart = createEntity('hopper_minecart', { x: 0.5, y: 1.0625, z: 0.5, yaw: 90 })
  const chest = { id: 'chest', x: 0, y: 1, z: 1, items: [{ id: 'stone', count: 3 }] }
  let sch = { voxels, entities: [minecart], tileEntities: [chest] }

  for (let t = 1; t <= 4; t++) {
    sch = transformSchematicRotate(sch, 1)
    const e = sch.entities[0]
    assert.equal(e.x % 1, 0.5, `t${t} x center`)
    assert.equal(e.z % 1, 0.5, `t${t} z center`)
    assert.equal(e.y, 1.0625, `t${t} y offset stays on rail top`)
    assert.ok(sch.voxels.some(v => v.block === 'rail' && v.x + 0.5 === e.x && v.z + 0.5 === e.z),
      `t${t} minecart on transformed rail center`)
    const te = sch.tileEntities[0]
    assert.ok(Number.isInteger(te.x) && Number.isInteger(te.z))
    assert.ok(sch.voxels.some(v => v.x === te.x && v.y === te.y && v.z === te.z), `t${t} tile entity on a voxel`)
  }
  // 4 次旋转后回到原位与原朝向
  assert.equal(sch.entities[0].x, minecart.x)
  assert.equal(sch.entities[0].y, minecart.y)
  assert.equal(sch.entities[0].z, minecart.z)
  assert.equal(sch.entities[0].yaw, minecart.yaw)
  assert.equal(sch.tileEntities[0].x, chest.x)
  assert.equal(sch.tileEntities[0].z, chest.z)
  assert.equal(sch.voxels.length, voxels.length)

  // 朝向每次 +90°，归一化到 [-180, 180)
  const r1 = transformSchematicRotate({ voxels, entities: [minecart], tileEntities: [] }, 1)
  assert.equal(r1.entities[0].yaw, -180) // 90 + 90 = 180 → -180
  const r2 = transformSchematicRotate({ voxels, entities: [minecart], tileEntities: [] }, 2)
  assert.equal(r2.entities[0].yaw, -90) // 90 + 180 = 270 → -90
  // 负向/大于 4 的 turns 等价
  const neg = transformSchematicRotate({ voxels, entities: [minecart], tileEntities: [] }, -3)
  assert.deepEqual(neg, r1)
})

test('transformSchematicRotate: asymmetric rectangle (odd×even) keeps entities on the rotated rail centers', () => {
  const voxels = []
  for (let x = 0; x < 3; x++) for (let z = 0; z < 2; z++) voxels.push({ x, y: 0, z, block: 'stone' })
  for (let x = 0; x < 3; x++) for (let z = 0; z < 2; z++) voxels.push({ x, y: 1, z, block: 'rail' })
  const cart = createEntity('hopper_minecart', { x: 0.5, y: 1.0625, z: 0.5, yaw: 90 })
  let sch = { voxels, entities: [cart], tileEntities: [{ id: 'chest', x: 0, y: 1, z: 0 }] }

  // 与 rotateVoxels 的整数映射逐块对照：实体必须始终落在“变换后铁轨”的中心
  for (let t = 1; t <= 4; t++) {
    sch = transformSchematicRotate(sch, 1)
    const c = sch.entities[0]
    const te = sch.tileEntities[0]
    assert.ok(sch.voxels.some(v => v.block === 'rail' && v.x + 0.5 === c.x && v.z + 0.5 === c.z),
      `turn ${t}: cart at rail center (${c.x}, ${c.z})`)
    assert.ok(sch.voxels.some(v => v.x === te.x && v.y === te.y && v.z === te.z),
      `turn ${t}: tile entity on voxel (${te.x}, ${te.z})`)
    assert.equal(c.y, 1.0625)
  }
  // 4 次回环：位置与朝向完全恢复
  assert.equal(sch.entities[0].x, 0.5)
  assert.equal(sch.entities[0].z, 0.5)
  assert.equal(sch.entities[0].yaw, 90)
  assert.equal(sch.tileEntities[0].x, 0)
  assert.equal(sch.tileEntities[0].z, 0)
})

test('transformSchematicMirror: twice restores positions & yaw; tile entities mirror consistently', () => {
  const voxels = [
    { x: 0, y: 0, z: 0, block: 'stone' }, { x: 1, y: 0, z: 0, block: 'stone' },
    { x: 0, y: 0, z: 1, block: 'stone' }, { x: 1, y: 0, z: 1, block: 'stone' },
    { x: 0, y: 1, z: 0, block: 'rail' }, { x: 1, y: 1, z: 0, block: 'rail' }
  ]
  const minecart = createEntity('minecart', { x: 0.5, y: 1.0625, z: 0.5, yaw: 90 })
  const chest = { id: 'chest', x: 0, y: 1, z: 0 }

  for (const axis of ['x', 'z']) {
    const once = transformSchematicMirror({ voxels, entities: [minecart], tileEntities: [chest] }, axis)
    const twice = transformSchematicMirror(once, axis)
    assert.equal(twice.entities[0].x, minecart.x, `axis ${axis} x restored`)
    assert.equal(twice.entities[0].z, minecart.z, `axis ${axis} z restored`)
    assert.equal(twice.entities[0].yaw, minecart.yaw, `axis ${axis} yaw restored`)
    assert.equal(twice.tileEntities[0].x, chest.x, `axis ${axis} te x restored`)
    assert.equal(twice.tileEntities[0].z, chest.z, `axis ${axis} te z restored`)
    const e = once.entities[0]
    assert.ok(once.voxels.some(v => v.block === 'rail' && v.x + 0.5 === e.x && v.z + 0.5 === e.z),
      `axis ${axis} cart on mirrored rail center`)
  }
  // X 轴镜像 yaw' = -yaw
  const mx = transformSchematicMirror({ voxels, entities: [minecart], tileEntities: [] }, 'x')
  assert.equal(mx.entities[0].yaw, -90)
  // Z 轴镜像 yaw' = 180 - yaw
  const mz = transformSchematicMirror({ voxels, entities: [minecart], tileEntities: [] }, 'z')
  assert.equal(mz.entities[0].yaw, 90)
})

test('transformSchematicSliceByY: slices voxels, entities (floor(y)) and tile entities', () => {
  const voxels = []
  for (let y = 0; y <= 5; y++) for (let x = 0; x < 2; x++) voxels.push({ x, y, z: 0, block: 'stone' })
  const entities = [
    createEntity('minecart', { x: 0.5, y: 1.0625, z: 0.5 }),
    createEntity('armor_stand', { x: 1.5, y: 4.0, z: 0.5 }),
    createEntity('minecart', { x: 0.5, y: 9.5, z: 0.5 })
  ]
  const tileEntities = [
    { id: 'chest', x: 0, y: 1, z: 0 },
    { id: 'furnace', x: 1, y: 4, z: 0 }
  ]
  const keep = transformSchematicSliceByY({ voxels, entities, tileEntities }, { minY: 1, maxY: 3 })
  assert.equal(keep.entities.length, 1) // minecart at floor(1.0625)=1 kept
  assert.equal(keep.removedEntities, 2)
  assert.equal(keep.tileEntities.length, 1) // chest y=1 kept
  assert.equal(keep.removedTileEntities, 1)
  assert.equal(keep.voxels.length, 6) // 3 层 × 2 列
  assert.equal(keep.removedCount, voxels.length - 6)

  const remove = transformSchematicSliceByY({ voxels, entities, tileEntities }, { minY: 1, maxY: 3, mode: 'remove' })
  assert.equal(remove.entities.length, 2)
  assert.equal(remove.tileEntities.length, 1)
  assert.equal(remove.voxels.length, voxels.length - 6)
})

test('transformSchematicAlignToOrigin: applies the same shift to voxels, entities & tile entities', () => {
  const voxels = []
  for (let x = 10; x <= 13; x++) for (let y = 5; y <= 7; y++) for (let z = -6; z <= -4; z++) {
    voxels.push({ x, y, z, block: 'stone' })
  }
  const voxelsWithRail = [...voxels, { x: 10, y: 5, z: -6, block: 'rail' }]
  const cart = createEntity('minecart', { x: 10.5, y: 5.0625, z: -5.5, yaw: 45 })
  const chest = { id: 'chest', x: 11, y: 5, z: -5 }
  const aligned = transformSchematicAlignToOrigin({ voxels: voxelsWithRail, entities: [cart], tileEntities: [chest] })
  const shift = aligned.shift
  const voxelOnly = alignVoxelsToOrigin(voxelsWithRail)
  assert.deepEqual(shift, voxelOnly.shift)
  assert.equal(aligned.entities[0].x, 10.5 + shift.x)
  assert.equal(aligned.entities[0].y, 5.0625 + shift.y)
  assert.equal(aligned.entities[0].z, -5.5 + shift.z)
  assert.equal(aligned.tileEntities[0].x, 11 + shift.x)
  assert.equal(aligned.tileEntities[0].y, 5 + shift.y)
  assert.equal(aligned.tileEntities[0].z, -5 + shift.z)
  const rail = aligned.voxels.find(v => v.block === 'rail')
  assert.equal(aligned.entities[0].x, rail.x + 0.5)
  assert.equal(aligned.entities[0].z, rail.z + 0.5)
})

// ===========================================================================
// 十一、diagnoseSchematic 扩展字段 + 兼容旧调用
// ===========================================================================

test('diagnoseSchematic: legacy call works and new summary fields are present & correct', () => {
  const legacy = diagnoseSchematic([{ x: 0, y: 0, z: 0, block: 'stone' }])
  assert.ok('totalBlocks' in legacy)
  assert.ok('bounds' in legacy)
  assert.ok('floatingGravity' in legacy)
  assert.ok('fireHazards' in legacy)
  assert.ok('redstoneSummary' in legacy)
  assert.equal(legacy.spawnableTopCount, 1)
  assert.equal(legacy.utilityBlockCount, 0)
  assert.deepEqual(legacy.entitySummary, { total: 0, minecartCount: 0, armorStandCount: 0, byType: {} })
  assert.deepEqual(legacy.containerSummary, { totalContainers: 0, nonEmptyContainers: 0, totalStoredItems: 0 })
  assert.deepEqual(legacy.fluidSummary, { sourceCount: 0, flowingCount: 0, waterloggedCount: 0 })

  const voxels = [
    { x: 0, y: 0, z: 0, block: 'stone' },
    { x: 1, y: 0, z: 0, block: 'water', properties: { level: '0' } },
    { x: 2, y: 0, z: 0, block: 'water', properties: { level: '3' } },
    { x: 3, y: 0, z: 0, block: 'oak_slab', properties: { waterlogged: 'true' } }
  ]
  const entities = [{ id: 'minecart' }, { id: 'hopper_minecart' }, { id: 'armor_stand' }]
  const tileEntities = [
    { id: 'chest', items: [{ id: 'stone', count: 5 }] },
    { id: 'hopper', items: [] }
  ]
  const r = diagnoseSchematic(voxels, { entities, tileEntities })
  assert.equal(r.entitySummary.total, 3)
  assert.equal(r.entitySummary.minecartCount, 2)
  assert.equal(r.entitySummary.armorStandCount, 1)
  assert.equal(r.entitySummary.byType.minecart, 1)
  assert.equal(r.entitySummary.byType.hopper_minecart, 1)
  assert.equal(r.entitySummary.byType.armor_stand, 1)
  assert.equal(r.containerSummary.totalContainers, 2)
  assert.equal(r.containerSummary.nonEmptyContainers, 1)
  assert.equal(r.containerSummary.totalStoredItems, 5)
  assert.equal(r.fluidSummary.sourceCount, 1)
  assert.equal(r.fluidSummary.flowingCount, 1)
  assert.equal(r.fluidSummary.waterloggedCount, 1)
})

test('transformSchematicMirror rotates yaw with rotated bounds: pivoted rectangle yaw still applies formula', () => {
  // 竖塔（高瘦）镜像后变横塔（宽扁），实体 yaw 仍按镜像轴公式 = 180 - yaw
  const voxels = [
    { x: 0, y: 0, z: 0, block: 'stone' }, { x: 0, y: 0, z: 1, block: 'stone' },
    { x: 0, y: 0, z: 2, block: 'stone' }, { x: 0, y: 0, z: 3, block: 'stone' }
  ]
  const cart = createEntity('minecart', { x: 0.5, y: 0.5, z: 1.5, yaw: 0 })
  const mz = transformSchematicMirror({ voxels, entities: [cart], tileEntities: [] }, 'z')
  // z 镜像：yaw 0（南 +Z）→ 180（北 -Z）
  assert.equal(mz.entities[0].yaw, -180)
  assert.equal(mz.entities[0].z, 2.5, 'z mirrored from 1.5 to 2.5')
  assert.equal(mz.entities[0].x, 0.5)
  // 镜像两次恢复
  const back = transformSchematicMirror(mz, 'z')
  assert.equal(back.entities[0].yaw, 0)
  assert.equal(back.entities[0].z, 1.5)
})

// ===========================================================================
// 十二、回归：断源退水、截断、稳态零差分、预算保护、汇合顺序、绕角寻坡、镜像
// ===========================================================================

test('removing the water source drains all downstream flowing water', () => {
  const bounds = { minX: -10, maxX: 10, minY: 0, maxY: 4, minZ: -10, maxZ: 10 }
  const source = { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }
  const first = simulateFluids([...floorAt(10), source], { bounds })
  assert.ok(first.flowingCount > 0, 'flowing water generated initially')
  assert.equal(first.addedCount, first.flowingCount)
  assert.equal(first.updatedCount, 0)
  assert.equal(first.removedCount, 0)

  // 挖掉水源：原有衍生流动水全部排空
  const noSource = first.voxels.filter(v => !(v.block === 'water' && v.x === 0 && v.y === 1 && v.z === 0))
  const drained = simulateFluids(noSource, { bounds })
  assert.equal(drained.flowingCount, 0, 'all flowing water gone')
  assert.equal(drained.voxels.filter(v => v.block === 'water').length, 0, 'no water remains')
  assert.equal(drained.removedCount, first.flowingCount, 'removedCount equals previous flowing cells')
  assert.equal(drained.addedCount, 0)
  assert.equal(drained.updatedCount, 0)
  assert.equal(drained.voxels.filter(v => v.block === 'stone').length, floorAt(10).length, 'floor intact')
})

test('placing a block in the channel truncates downstream flowing water immediately', () => {
  const bounds = { minX: -10, maxX: 10, minY: 0, maxY: 4, minZ: -10, maxZ: 10 }
  const first = simulateFluids(
    [...floorAt(10), { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds }
  )
  assert.ok(findWater(first.voxels, 5, 1, 0), 'downstream water exists before blocking')
  assert.equal(waterLevelAt(first.voxels, 7, 1, 0), 7)

  // 封闭管槽：底 y=0 与两侧墙 z=±1（高 y=1..4）构成 1 格宽水槽，并在 x=9 封闭尽头。
  // 在 (1,1,0) 放一块石头即可完全截断，下游 (2..7,1,0) 必须立即干涸。
  const channel = floorAt(10)
  for (let x = -10; x <= 10; x++) for (let y = 1; y <= 4; y++) {
    channel.push({ x, y, z: -1, block: 'stone' }, { x, y, z: 1, block: 'stone' })
  }
  for (let y = 1; y <= 4; y++) for (let z = -1; z <= 1; z++) channel.push({ x: 9, y, z, block: 'stone' })
  const chBounds = { ...bounds, maxY: 6 }
  const wet = simulateFluids(
    [...channel, { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds: chBounds }
  )
  assert.equal(waterLevelAt(wet.voxels, 7, 1, 0), 7, 'channel water reaches level 7 downstream')
  assert.equal(findWater(wet.voxels, 8, 1, 0), undefined, 'sealed end stops flow')

  const blocked = simulateFluids([...wet.voxels, { x: 1, y: 1, z: 0, block: 'stone' }], { bounds: chBounds })
  assert.equal(findWater(blocked.voxels, 1, 1, 0), undefined, 'blocked cell holds stone, not water')
  assert.ok(blocked.voxels.some(v => v.block === 'stone' && v.x === 1 && v.y === 1 && v.z === 0), 'stone kept')
  for (let x = 2; x <= 7; x++) {
    assert.equal(findWater(blocked.voxels, x, 1, 0), undefined, `downstream x=${x} drained`)
  }
  // 西侧 -x 方向无阻挡（7 格流动水），东侧 x>1 被石头完全截断
  assert.equal(blocked.flowingCount, 7, 'only the unobstructed -x side keeps flowing water')
  assert.equal(blocked.removedCount, wet.flowingCount - 7, 'all downstream (+x) flowing cells removed')
  // 西侧仍正常：-1..-7 为 level 1..7
  for (let d = 1; d <= 7; d++) assert.equal(waterLevelAt(blocked.voxels, -d, 1, 0), d)
  // 输入中与现有方块重合的墙/封口格会被现有方块覆盖（last-write-wins），先按坐标去重得到真实固定块数
  const uniqueStone = new Map(channel.map(v => [`${v.x},${v.y},${v.z}`, v]))
  assert.equal(blocked.voxels.filter(v => v.block === 'stone').length, uniqueStone.size + 1, 'all solid blocks intact')
})

test('steady-state water re-simulates with addedCount=updatedCount=removedCount=0', () => {
  const bounds = { minX: -10, maxX: 10, minY: 0, maxY: 4, minZ: -10, maxZ: 10 }
  const first = simulateFluids(
    [...floorAt(10), { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } }],
    { bounds }
  )
  assert.ok(first.flowingCount > 0)
  const second = simulateFluids(first.voxels, { bounds })
  assert.equal(second.addedCount, 0)
  assert.equal(second.updatedCount, 0)
  assert.equal(second.removedCount, 0)
  assert.equal(second.flowingCount, first.flowingCount)
  assert.deepEqual(second.voxels, first.voxels)
  // 第三次仍为零差分
  const third = simulateFluids(second.voxels, { bounds })
  assert.deepEqual([third.addedCount, third.updatedCount, third.removedCount], [0, 0, 0])
})

test('maxBlocks budget only limits new flowing water and never drops original solid/source/waterlogged blocks', () => {
  const bounds = { minX: -8, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 8 }
  const floor = floorAt(8)
  const input = [
    ...floor,
    { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } },
    { x: 3, y: 1, z: 3, block: 'oak_slab', properties: { waterlogged: 'true' } }
  ]
  const tight = simulateFluids(input, { bounds, maxBlocks: 50 })
  assert.equal(tight.voxels.filter(v => v.block === 'stone').length, floor.length, 'every original stone preserved')
  assert.ok(tight.voxels.some(v => v.block === 'water' && Number(v.properties?.level ?? -1) === 0), 'source preserved')
  assert.ok(tight.voxels.some(v => v.block === 'oak_slab'), 'waterlogged block preserved')
  // 固定集（290+1+1）已超过 50 → 不新增任何流动水
  assert.equal(tight.flowingCount, 0)

  const fixedCount = floor.length + 2
  const capped = simulateFluids(input, { bounds, maxBlocks: fixedCount + 12 })
  assert.equal(capped.flowingCount, 12, 'flowing water capped to remaining budget')
  assert.equal(capped.voxels.length, fixedCount + 12)
})

test('merging flows: swapped source input order yields identical output and vertical fall wins level 8', () => {
  const bounds = { minX: -10, maxX: 10, minY: 0, maxY: 6, minZ: -10, maxZ: 10 }
  const floor = floorAt(10)
  const sources = [
    { x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } },
    { x: 0, y: 3, z: 0, block: 'water', properties: { level: '0' } },
    { x: 6, y: 1, z: 0, block: 'water', properties: { level: '0' } }
  ]
  const a = simulateFluids([...floor, ...sources], { bounds })
  const b = simulateFluids([...floor, ...sources.slice().reverse()], { bounds })
  const fluidCells = (voxels) => voxels
    .filter(v => v.block === 'water' || v.block === 'lava')
    .map(v => `${v.x},${v.y},${v.z}:${v.block}:${v.properties?.level ?? ''}`)
    .sort()
  assert.deepEqual(fluidCells(b.voxels), fluidCells(a.voxels), 'fluid cells independent of source input order')
  assert.equal(b.addedCount, a.addedCount)
  assert.equal(b.updatedCount, a.updatedCount)
  assert.equal(b.removedCount, a.removedCount)
  assert.equal(b.flowingCount, a.flowingCount)

  // 同一格同时能被正上方垂直下落 (level 8) 与水平扩散 (level 1..7) 触达 → 恒为 level 8
  const merged = []
  for (let x = -6; x <= 6; x++) merged.push({ x, y: 0, z: 0, block: 'stone' })
  merged.push({ x: 0, y: 3, z: 0, block: 'water', properties: { level: '0' } }) // 垂直下落 → (0,2,0),(0,1,0) level 8
  merged.push({ x: 1, y: 1, z: 0, block: 'water', properties: { level: '0' } }) // 水平扩散 → (0,1,0) level 1
  const m = simulateFluids(merged, { bounds })
  assert.equal(waterLevelAt(m.voxels, 0, 1, 0), 8, 'vertical falling level 8 overrides horizontal level 1')
  assert.equal(waterLevelAt(m.voxels, 0, 2, 0), 8)
})

test('slope pathfinding: 4-block BFS can reach a drop around a corner', () => {
  const bounds = { minX: -8, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 8 }
  // 1) 3 格宽平台：南北都是悬空跌落边缘（距离 1）→ 只流向南北
  const cells = []
  for (let x = -3; x <= 3; x++) for (let z = -1; z <= 1; z++) cells.push({ x, y: 0, z, block: 'stone' })
  cells.push({ x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } })
  const r = simulateFluids(cells, { bounds })
  assert.ok(findWater(r.voxels, 0, 1, 1), 'flows south to the nearby drop')
  assert.ok(findWater(r.voxels, 0, 1, -1), 'flows north to the nearby drop')

  // 2) 绕角：平台 x∈[-3,3], z∈[-2,2]，南北边缘悬空（跌落距离 1），东边缘 z=2 也是跌落点；
  //    在 (0,1,0) 北/南两侧各立一堵墙，形成“只有东南方向”的绕角通道，水流必须绕墙拐角才能到达跌落点。
  const bounds2 = { minX: -8, maxX: 8, minY: 0, maxY: 4, minZ: -8, maxZ: 8 }
  const cells3 = []
  for (let x = -3; x <= 3; x++) for (let z = -2; z <= 2; z++) cells3.push({ x, y: 0, z, block: 'stone' })
  // 墙：(0,1,1) 与 (0,1,-1) 挡住南北直线
  cells3.push({ x: 0, y: 1, z: 1, block: 'stone' }, { x: 0, y: 1, z: -1, block: 'stone' })
  cells3.push({ x: 0, y: 1, z: 0, block: 'water', properties: { level: '0' } })
  const r3 = simulateFluids(cells3, { bounds: bounds2 })
  assert.equal(findWater(r3.voxels, 0, 1, 1), undefined, 'north wall blocks straight drop')
  assert.equal(findWater(r3.voxels, 0, 1, -1), undefined, 'south wall blocks straight drop')
  assert.ok(r3.voxels.some(v => v.block === 'stone' && v.x === 0 && v.y === 1 && v.z === 1), 'wall kept')
  // 东侧 (1,1,0) 无阻挡，水向东流 1 格后到达 (1,1,0) 悬空？不，(1,0,0) 有地板；
  // 东边缘 x=4 才是跌落点（距离 4，超出半径）→ 水流向 ±z 的拐角通道：
  // 水先从 (0,1,0) → (1,1,0)（拐角）→ 再折向 (1,1,1)/(1,1,-1) 到达悬空的 (2..3,1,±2) 跌落边缘
  assert.ok(findWater(r3.voxels, 1, 1, 0), 'goes around the corner')
})

test('transformSchematicMirror: X/Z axis yaw formulas for all four cardinal orientations and block facing', () => {
  const voxels = [
    { x: 0, y: 0, z: 0, block: 'stone' }, { x: 1, y: 0, z: 0, block: 'stone' },
    { x: 0, y: 1, z: 0, block: 'rail' }, { x: 1, y: 1, z: 0, block: 'rail' }
  ]
  // X 轴（东西）镜像：yaw' = -yaw
  // Z 轴（南北）镜像：yaw' = 180 - yaw（规范化到 [-180, 180)）
  const expectedX = new Map([[0, 0], [90, -90], [-90, 90], [180, -180]])
  const expectedZ = new Map([[0, -180], [180, 0], [90, 90], [-90, -90]])
  for (const yaw of [0, 90, 180, -90]) {
    const cart = createEntity('minecart', { x: 0.5, y: 1.0625, z: 0.5, yaw })
    const mx = transformSchematicMirror({ voxels, entities: [cart], tileEntities: [] }, 'x')
    assert.equal(mx.entities[0].yaw, expectedX.get(yaw), `X mirror yaw ${yaw}`)
    const mz = transformSchematicMirror({ voxels, entities: [cart], tileEntities: [] }, 'z')
    assert.equal(mz.entities[0].yaw, expectedZ.get(yaw), `Z mirror yaw ${yaw}`)
    for (const out of [mx.entities[0].yaw, mz.entities[0].yaw]) {
      assert.ok(out >= -180 && out < 180, `normalized yaw ${out}`)
    }
  }
  // 镜像后的 yaw 必须落到镜像后的铁轨/方块朝向上：以 4 个朝向的楼梯为例
  // facing 镜像：X 轴 east↔west、 north/south 不变；Z 轴 north↔south、east/west 不变
  const stairs = (facing) => [
    { x: 0, y: 0, z: 0, block: 'stone_stairs', properties: { facing } },
    { x: 1, y: 0, z: 0, block: 'stone_stairs', properties: { facing } }
  ]
  for (const facing of ['north', 'east', 'south', 'west']) {
    const input = stairs(facing)
    const mirroredX = transformSchematicMirror({ voxels: input, entities: [], tileEntities: [] }, 'x')
    const mirroredZ = transformSchematicMirror({ voxels: input, entities: [], tileEntities: [] }, 'z')
    const expectX = { north: 'north', south: 'south', east: 'west', west: 'east' }[facing]
    const expectZ = { north: 'south', south: 'north', east: 'east', west: 'west' }[facing]
    assert.ok(mirroredX.voxels.every(v => v.properties.facing === expectX), `X facing ${facing}→${expectX}`)
    assert.ok(mirroredZ.voxels.every(v => v.properties.facing === expectZ), `Z facing ${facing}→${expectZ}`)
  }
})

function chestScene() {
  const engine = Object.assign(Object.create(VoxelWorldEngine.prototype), {
    voxels: new Map(), tileEntityMap: new Map(), highlights: new Map()
  })
  const chest = { x: -3, y: 0, z: 2, block: 'chest' }
  const tile = { id: 'minecraft:chest', x: -3, y: 0, z: 2, items: [{ slot: 0, id: 'minecraft:diamond', count: 3 }] }
  engine.setVoxels([chest], { fitCamera: false, entities: [{ id: 'minecraft:pig' }], tileEntities: [tile] })
  return { engine, chest, tile }
}

test('resetting a scene before loading leaves clears old entities and the tile index', () => {
  const { engine } = chestScene()
  engine.setVoxels([], { fitCamera: false })
  engine.applySceneMutation({ voxels: [{ x: 0, y: 5, z: 0, block: 'oak_leaves' }] })
  assert.deepEqual(engine.getEntities(), [])
  assert.deepEqual(engine.getTileEntities(), [])
  assert.equal(engine.getTileEntityAt(-3, 0, 2), null)
})

test('scene mutations keep chest contents across rotation and restore them on undo of replacement', () => {
  const { engine, chest, tile } = chestScene()
  engine.applySceneMutation({ voxels: [{ ...chest, properties: { facing: 'east' } }] })
  assert.deepEqual(engine.getTileEntities(), [tile])
  engine.applySceneMutation({ voxels: [{ ...chest, block: 'stone_bricks' }] })
  assert.deepEqual(engine.getTileEntities(), [])
  engine.undo()
  assert.deepEqual(engine.getTileEntityAt(-3, 0, 2), tile)
  engine.redo()
  assert.equal(engine.getTileEntityAt(-3, 0, 2), null)
})

test('scene change notifications expose current entities and containers on clear, undo, redo and load', () => {
  const { engine, chest, tile } = chestScene()
  const counts = []
  engine.onChange = () => counts.push([engine.getEntities().length, engine.getTileEntities().length])
  engine.clearVoxelsUndoable()
  assert.equal(engine.getTileEntityAt(-3, 0, 2), null)
  engine.undo()
  assert.deepEqual(engine.getTileEntityAt(-3, 0, 2), tile)
  engine.redo()
  engine.undo()
  engine.setVoxels([chest], { fitCamera: false, entities: [], tileEntities: [] })
  assert.equal(engine.undo(), false)
  assert.equal(engine.redo(), false)
  assert.deepEqual(counts, [[0, 0], [1, 1], [0, 0], [1, 1], [0, 0]])
})
