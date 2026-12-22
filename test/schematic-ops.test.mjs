import test from 'node:test'
import assert from 'node:assert/strict'
import {
  rotateVoxels, mirrorVoxels, sliceVoxelsByY, alignVoxelsToOrigin,
  stripUtilityBlocks, hollowOutVoxels, diagnoseSchematic
} from '../public/modules/schematic-ops.js'

function cell(x, y, z, block = 'stone') {
  return { x, y, z, block }
}

const sample = Object.freeze([
  Object.freeze({ ...cell(-4, -1, 3), properties: Object.freeze({
    axis: 'x', east: 'up', facing: 'north', hinge: 'left', north: 'low',
    rotation: '15', shape: 'north_east', south: 'none', west: 'side'
  }) }),
  Object.freeze({ ...cell(-1, 2, 5), properties: Object.freeze({
    axis: 'y', facing: 'east', shape: 'inner_right', waterlogged: 'false', west: 'true'
  }) })
])

test('clockwise turn rotates mixed-parity bounds, directional keys and state without drift', () => {
  const once = rotateVoxels(sample)
  assert.deepEqual(once, [
    { ...cell(-2, -1, 3), properties: {
      axis: 'z', east: 'low', facing: 'east', hinge: 'left', north: 'side',
      rotation: '3', shape: 'south_east', south: 'up', west: 'none'
    } },
    { ...cell(-4, 2, 6), properties: {
      axis: 'y', facing: 'south', north: 'true', shape: 'inner_right', waterlogged: 'false'
    } }
  ])
  for (const { properties } of once) assert.deepEqual(Object.keys(properties), Object.keys(properties).sort())
  let rotated = sample
  for (let turns = 1; turns <= 4; turns++) {
    rotated = rotateVoxels(rotated)
    assert.deepEqual(rotated, rotateVoxels(sample, turns))
  }
  assert.deepEqual(rotated, sample)
  assert.deepEqual(rotateVoxels(sample, -1.1), rotateVoxels(sample, 3))
  assert.deepEqual(rotateVoxels(sample, 4.6), once)
  const copy = rotateVoxels(sample, 0)
  assert.notEqual(copy, sample)
  assert.equal(copy[0], sample[0])
})

test('mirrors swap connections, rail bends, stair handedness, hinges and sign rotation', () => {
  const x = mirrorVoxels(sample)
  const z = mirrorVoxels(sample, 'z')
  assert.deepEqual(x[0], { ...cell(-1, -1, 3), properties: {
    ...sample[0].properties, east: 'side', west: 'up', hinge: 'right', shape: 'north_west', rotation: '1'
  } })
  assert.deepEqual(z[0], { ...cell(-4, -1, 5), properties: {
    ...sample[0].properties, north: 'none', south: 'low', facing: 'south',
    shape: 'south_east', hinge: 'right', rotation: '9'
  } })
  assert.deepEqual(x[1].properties, {
    axis: 'y', east: 'true', facing: 'west', shape: 'inner_left', waterlogged: 'false'
  })
  assert.deepEqual(mirrorVoxels(x), sample)
  assert.deepEqual(mirrorVoxels(z, 'z'), sample)
})

test('all rail shapes, stairs, vertical facing and 16 sign directions round trip', () => {
  const shapes = [
    'north_south', 'east_west', 'ascending_north', 'ascending_east', 'ascending_south', 'ascending_west',
    'north_east', 'south_east', 'south_west', 'north_west', 'straight', 'outer_left', 'outer_right',
    'inner_left', 'inner_right', 'unknown'
  ]
  const input = shapes.map((shape, i) => ({
    ...cell(i, 0, 0), properties: { facing: i % 2 ? 'up' : 'down', rotation: String(i), shape }
  }))
  const cases = [
    [rotateVoxels, [1, 0, 3, 4, 5, 2, 7, 8, 9, 6, 10, 11, 12, 13, 14, 15]],
    [cells => mirrorVoxels(cells), [0, 1, 2, 5, 4, 3, 9, 8, 7, 6, 10, 12, 11, 14, 13, 15]],
    [cells => mirrorVoxels(cells, 'z'), [0, 1, 4, 3, 2, 5, 7, 6, 9, 8, 10, 12, 11, 14, 13, 15]]
  ]
  for (const [transform, indices] of cases) {
    const result = transform(input)
    assert.deepEqual(result.map(v => v.properties.shape), indices.map(i => shapes[i]))
    assert.deepEqual(result.map(v => v.properties.facing), input.map(v => v.properties.facing))
    assert.deepEqual(transform === rotateVoxels ? rotateVoxels(result, 3) : transform(result), input)
  }
})

test('inclusive layer cuts and centering handle negative coordinates and empty input', () => {
  const input = [-2, -1, 0, 1].map(y => cell(0, y, 0))
  const range = { minY: -1, maxY: 0 }
  assert.deepEqual(sliceVoxelsByY(input, range), { voxels: input.slice(1, 3), removedCount: 2 })
  assert.deepEqual(sliceVoxelsByY(input, { ...range, mode: 'remove' }),
    { voxels: [input[0], input[3]], removedCount: 2 })
  assert.deepEqual(sliceVoxelsByY(input), { voxels: input, removedCount: 0 })
  assert.deepEqual(alignVoxelsToOrigin(sample), {
    shift: { x: 3, y: 1, z: -4 },
    voxels: [{ ...sample[0], x: -1, y: 0, z: -1 }, { ...sample[1], x: 2, y: 3, z: 1 }]
  })
  assert.deepEqual(alignVoxelsToOrigin([]), { voxels: [], shift: { x: 0, y: 0, z: 0 } })
  assert.deepEqual(rotateVoxels([]), [])
  assert.deepEqual(mirrorVoxels([]), [])
  assert.equal(diagnoseSchematic([]).bounds, null)
})

test('coordinate collisions keep the last state and properties sort without mutating input', () => {
  const properties = { west: 'true', axis: 'x' }
  const input = [cell(0, 0, 0), { ...cell(0.2, 0, 0, 'oak_log'), properties }]
  const output = sliceVoxelsByY(input).voxels
  assert.deepEqual(output, [{ ...cell(0, 0, 0, 'oak_log'), properties }])
  assert.deepEqual(Object.keys(output[0].properties), ['axis', 'west'])
  assert.deepEqual(Object.keys(properties), ['west', 'axis'])
})

test('utility removal groups vanilla IDs and respects custom namespaces', () => {
  const ids = ['scaffolding', 'minecraft:scaffolding', 'barrier', 'structure_void', 'structure_block',
    'jigsaw', 'light', 'command_block', 'chain_command_block', 'repeating_command_block', 'stone', 'mod:light']
  const input = ids.map((id, i) => cell(i, 0, 0, id))
  assert.equal(diagnoseSchematic(input).utilityBlockCount, 10)
  assert.deepEqual(stripUtilityBlocks(input, ['minecraft:stone']), {
    voxels: [input.at(-1)], removedCount: 11, removedByBlock: {
      scaffolding: 2, barrier: 1, structure_void: 1, structure_block: 1, jigsaw: 1, light: 1,
      command_block: 1, chain_command_block: 1, repeating_command_block: 1, stone: 1
    }
  })
})

test('hollowing checks all six neighbors against the original solid volume', () => {
  const cube = []
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < 3; y++) {
      for (let z = 0; z < 3; z++) cube.push(cell(x, y, z, 'minecraft:stone'))
    }
  }
  assert.deepEqual(hollowOutVoxels(cube), { voxels: cube.filter((_, i) => i !== 13), removedCount: 1 })
  for (const block of ['glass', 'redstone_block', 'observer', 'sand', 'glowstone', 'chest', 'oak_slab',
    'oak_stairs', 'ice', 'oak_leaves', 'slime_block', 'water', 'mod:machine']) {
    for (const index of [4, 10, 12, 13, 14, 16, 22]) {
      const input = cube.with(index, { ...cube[index], block })
      assert.deepEqual(hollowOutVoxels(input), { voxels: input, removedCount: 0 }, block)
    }
  }
})

test('diagnostics count exposed gravity, nearby fuel once per cell, components and clear tops', () => {
  const input = [
    cell(0, 0, 0, 'lava'), cell(1, 1, 0, 'minecraft:oak_planks'), cell(2, 1, 0, 'fire'),
    cell(0, 0, 3, 'birch_log'), cell(4, 2, 0, 'minecraft:sand'), cell(5, 2, 0, 'sand'),
    cell(6, 0, 0, 'gravel'), cell(6, 1, 0, 'red_sand'), cell(7, 0, 0, 'repeater'),
    cell(8, 0, 0, 'minecraft:redstone_wire'), cell(9, 0, 0, 'redstone_wire'),
    cell(10, 0, 0), cell(10, 2, 0, 'barrier'), cell(11, 0, 0), cell(11, 1, 0, 'glass')
  ]
  const result = diagnoseSchematic(input)
  assert.equal(result.totalBlocks, input.length)
  assert.deepEqual(result.bounds, {
    minX: 0, maxX: 11, minY: 0, maxY: 2, minZ: 0, maxZ: 3, width: 12, height: 3, depth: 4
  })
  assert.deepEqual(result.floatingGravity, { count: 2, blocks: ['sand'] })
  assert.deepEqual(result.fireHazards, { count: 1, blocks: ['oak_planks'] })
  assert.deepEqual(result.redstoneSummary, {
    total: 3, byType: [{ id: 'redstone_wire', count: 2 }, { id: 'repeater', count: 1 }]
  })
  assert.equal(result.utilityBlockCount, 1)
  assert.equal(result.spawnableTopCount, 5)
  assert.equal(diagnoseSchematic([cell(0, 2, 0, 'dragon_egg')]).floatingGravity.count, 1)
  assert.equal(diagnoseSchematic([cell(0, 0, 0), cell(1, 0, 0), cell(1, 2, 0, 'glass'),
    cell(2, 0, 0), cell(2, 1, 0, 'torch')]).spawnableTopCount, 1)
})

test('mirrors swap double chest halves only on chests and preserve single chests', () => {
  for (const axis of ['x', 'z']) {
    for (const block of ['minecraft:chest', 'trapped_chest']) {
      const cells = ['left', 'right', 'single'].map((type, x) => ({ ...cell(x, 0, 0, block), properties: { type } }))
      const mirrored = mirrorVoxels(cells, axis)
      assert.deepEqual(mirrored.map(c => c.properties.type), ['right', 'left', 'single'])
      assert.deepEqual(mirrorVoxels(mirrored, axis), cells)
    }
  }
})

test('gravity ignores non-solid supports and top faces respect slab and stair properties', () => {
  const supports = ['minecraft:water', 'lava', 'fire', 'soul_fire', 'torch', 'wall_torch', 'redstone_wire',
    'rail', 'powered_rail', 'detector_rail', 'activator_rail', 'tripwire', 'scaffolding', 'stone_button',
    'oak_pressure_plate', 'oak_wall_sign', 'white_banner', 'poppy', 'tall_grass']
  const columns = [...supports, 'stone'].flatMap((id, x) => [cell(x, 0, 0, id), cell(x, 1, 0, 'sand')])
  assert.equal(diagnoseSchematic(columns).floatingGravity.count, supports.length)
  const slabs = ['bottom', 'top', 'double'].map((type, x) => ({ ...cell(x, 0, 0, 'stone_slab'), properties: { type } }))
  const stairs = ['top', 'bottom'].map((half, x) => ({ ...cell(x, 0, 1, 'oak_stairs'), properties: { half } }))
  assert.equal(diagnoseSchematic([...slabs, ...stairs]).spawnableTopCount, 3)
})
