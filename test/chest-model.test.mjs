import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveBlockStateModel, resolveBlockItemModel, resolveBlockIconPath } from '../src/mc-assets.mjs'
import { computeMaterialList, resolveBlockInfo } from '../public/modules/blocks.js'

function archive(...textures) {
  return {
    entries: new Set(textures.map(path => 'assets/minecraft/textures/entity/' + path + '.png')),
    readEntry: () => null
  }
}

test('chest geometry and entity UVs are shared by the viewport and inventory', () => {
  const pack = archive('chest/normal')
  for (const [index, facing] of ['north', 'east', 'south', 'west'].entries()) {
    const model = resolveBlockStateModel(pack, 'minecraft:chest', { facing, type: 'single' })
    assert.equal(model.fullCubeOpaque, false)
    const [{ elements, rotY }] = model.parts
    assert.equal(rotY, index * 90)
    const [body, lid, latch] = elements
    assert.deepEqual(body.from, [1, 0, 1])
    assert.deepEqual(body.to, [15, 9, 15])
    assert.deepEqual(lid.to, [15, 14, 15])
    assert.deepEqual(latch.from, [7, 7, 0])
    assert.deepEqual(latch.to, [9, 11, 1])
    assert.deepEqual(body.faces.north.uv, [14, 10.5, 10.5, 8.25])
    assert.deepEqual(lid.faces.up.uv, [10.5, 3.5, 7, 0])
    assert.deepEqual(latch.faces.north.uv, [1.5, 1.25, 1, 0.25])
    assert.deepEqual(resolveBlockItemModel(pack, 'chest').elements, elements)
  }
})

test('double chests meet at the boundary and share one two-pixel latch', () => {
  for (const [id, name] of [['chest', 'normal'], ['trapped_chest', 'trapped'], ['waxed_exposed_copper_chest', 'copper_exposed']]) {
    const pack = archive('chest/' + name + '_left', 'chest/' + name + '_right')
    for (const type of ['left', 'right']) {
      const [body, lid, latch] = resolveBlockStateModel(pack, id, { type }).parts[0].elements
      const left = type === 'left'
      assert.deepEqual([body.from[0], body.to[0]], left ? [1, 16] : [0, 15])
      assert.deepEqual([latch.from[0], latch.to[0]], left ? [15, 16] : [0, 1])
      for (const element of [body, lid, latch]) {
        assert.equal(element.faces[left ? 'east' : 'west'], undefined)
        assert.equal(element.faces.north.texture, 'entity/chest/' + name + '_' + type)
      }
      assert.deepEqual(latch.faces.north.uv, [1, 1.25, 0.75, 0.25])
    }
  }
  const legacy = archive('chest/normal_double')
  const halves = ['left', 'right'].map(type => resolveBlockStateModel(legacy, 'chest', { type }).parts[0].elements[0].faces.north)
  assert.equal(halves[0].texture, 'entity/chest/normal_double')
  assert.equal(halves[0].uv[0], halves[1].uv[2])
})

test('all copper stages share textures with their waxed versions and ender chests stay single', () => {
  for (const stage of ['', 'exposed', 'weathered', 'oxidized']) {
    const texture = 'chest/copper' + (stage ? '_' + stage : '')
    for (const wax of ['', 'waxed_']) {
      const id = wax + (stage ? stage + '_' : '') + 'copper_chest'
      const model = resolveBlockStateModel(archive(texture), id)
      assert.equal(model.parts[0].elements[0].faces.north.texture, 'entity/' + texture)
    }
  }
  const minimal = archive()
  minimal.entries.add('assets/minecraft/textures/block/copper_block.png')
  assert.equal(resolveBlockIconPath(minimal, 'waxed_copper_chest'), 'block/copper_block')
  const [ender] = resolveBlockStateModel(archive('chest/ender'), 'ender_chest', { type: 'left' }).parts[0].elements
  assert.equal(ender.faces.north.texture, 'entity/chest/ender')
  assert.equal(ender.to[0], 15)
})

test('chest labels preserve individual material counts', () => {
  const pair = ['left', 'right'].map(type => ({ block: 'minecraft:chest', properties: { type } }))
  assert.equal(resolveBlockInfo('chest', pair[0].properties).name, '大箱子')
  assert.equal(resolveBlockInfo('trapped_chest').name, '陷阱箱')
  assert.equal(resolveBlockInfo('ender_chest').name, '末影箱')
  assert.equal(computeMaterialList(pair).items[0].name, '大箱子')
  const [item] = computeMaterialList([...pair, { block: 'chest' }]).items
  assert.equal(item.name, '箱子（含大箱子）')
  assert.equal(item.count, 3)
})

test('entity-only blocks use their own textures and geometry', () => {
  const pack = archive('shulker/shulker_red', 'conduit/base', 'bell/bell_body', 'decorated_pot/decorated_pot_side')
  const box = resolveBlockStateModel(pack, 'red_shulker_box', { facing: 'west' }).parts[0]
  assert.deepEqual([box.rotX, box.rotY], [90, 270])
  assert.equal(box.elements[1].faces.up.texture, 'entity/shulker/shulker_red')
  assert.deepEqual(resolveBlockStateModel(pack, 'conduit').parts[0].elements[0].from, [5, 5, 5])
  assert.equal(resolveBlockStateModel(pack, 'bell').parts[0].elements.length, 2)
  assert.equal(resolveBlockStateModel(pack, 'decorated_pot').parts[0].elements.length, 3)
})
