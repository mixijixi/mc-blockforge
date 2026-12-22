import test from 'node:test'
import assert from 'node:assert/strict'
import fixture from './fixtures/collision-1.21.4.json' with { type: 'json' }
import { getBlockShape, getFaceOcclusionFlags } from '../public/modules/fluid-faces.js'

// minecraft-data Java 1.21.4 blockCollisionShapes.json, indexed in blocks.json state order.
const facing = ['north', 'south', 'west', 'east']
const half = ['top', 'bottom']
const bool = ['true', 'false']
const chest = { facing, type: ['single', 'left', 'right'], waterlogged: bool }
const states = {
  oak_stairs: { facing, half, shape: ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'], waterlogged: bool },
  oak_trapdoor: { facing, half, open: bool, powered: bool, waterlogged: bool },
  oak_fence_gate: { facing, in_wall: bool, open: bool, powered: bool },
  oak_door: { facing, half: ['upper', 'lower'], hinge: ['left', 'right'], open: bool, powered: bool },
  oak_slab: { type: ['top', 'bottom', 'double'], waterlogged: bool },
  chest, trapped_chest: chest, ender_chest: { facing, waterlogged: bool },
}

// All fixture coordinates are multiples of 1/16. Compare the union, independent of box splitting.
function faceMask(boxes, axis, side) {
  const u = (axis + 1) % 3
  const v = (axis + 2) % 3
  const rows = Array(16).fill(0)
  for (const box of boxes) {
    if (box[axis] > side || box[axis + 3] < side) continue
    const end = Math.min(16, box[u + 3] * 16)
    const bits = (1 << end) - (1 << (box[u] * 16))
    for (let i = box[v] * 16; i < Math.min(16, box[v + 3] * 16); i++) rows[i] |= bits
  }
  return rows
}

const faces = [['west', 'east'], ['down', 'up'], ['north', 'south']]
for (const [id, schema] of Object.entries(states)) {
  let variants = [{}]
  for (const [key, values] of Object.entries(schema)) {
    variants = variants.flatMap(props => values.map(value => ({ ...props, [key]: value })))
  }
  test(`${id}: ${variants.length} collision states match Java 1.21.4`, () => {
    const indices = fixture.blocks[id]
    if (Array.isArray(indices)) assert.equal(indices.length, variants.length)
    variants.forEach((props, index) => {
      const expected = fixture.shapes[Array.isArray(indices) ? indices[index] : indices]
      const actual = getBlockShape(id, props)
      const flags = getFaceOcclusionFlags(id, props)
      faces.forEach((pair, axis) => pair.forEach((dir, side) => {
        const label = `${id} ${JSON.stringify(props)} ${dir}`
        const mask = faceMask(expected, axis, side)
        assert.deepEqual(faceMask(actual, axis, side), mask, label)
        assert.equal(flags[dir], mask.every(row => row === 65535), label)
      }))
    })
  })
}
