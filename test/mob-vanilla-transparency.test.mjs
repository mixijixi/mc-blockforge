// node --test test/mob-vanilla-transparency.test.mjs
// Set MINECRAFT_JAR to require the exact local 26.3 client even on CI.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { VoxelWorldEngine } from '../public/engine/voxel-renderer.js'
import { decodePngRgba, discoverMinecraftJars, openZipArchive } from '../src/mc-assets.mjs'
import { buildVanillaMobModel, SUPPORTED_MOB_IDS } from '../src/mc-mob-models.mjs'

// Read-only reference, never regenerated from the implementation under test.
// Each row: model + part[index].side, texture, Java layer/path[cube], original
// dimensions, baked UV rectangle, oriented application UV, local from and to.
// Rectangles were independently checked against 26.3 LayerDefinitions.createRoots(),
// bakeRoot() and ModelPart.Cube.polygons by path, cube and face normal, then PNG
// alpha. The oriented UV stores all four corner correspondences (not just the
// sorted rectangle), so mirrored U or flipped V is rejected.
// Local bounds include the application's inflation and scale. The 94 other empty
// overlay faces are tracked separately by identity only, outside the 426 checks.
// Zero-area Java Cube.polygons for 0-thickness cuboids are covered by the Java
// geometry tests and do not sample texels here.
// CamelHuskRenderer uses camel#main for both age inputs. The default temperate
// zombie nautilus uses zombie_nautilus#main, not the warm coral variant.
const baseline = JSON.parse(readFileSync(new URL('./fixtures/mob-transparency-26.3.json', import.meta.url)))
const expected = new Map(baseline.faces.map(row => [row[0], row]))
const sparse = new Set(baseline.sparse)
const clientHash = '4508d006323f24fa02876310c192d739af56516eb259000ac50f0909a68c9a2d'
const client = process.env.MINECRAFT_JAR || discoverMinecraftJars().find(s =>
  s.kind === 'client' && /^26\.3\b/.test(s.name) && digest(s.path) === clientHash)?.path

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function rect([a, b, c, d]) {
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]
}

function painted({ width, height, rgba }, uv) {
  const [u, v, s, t] = rect(uv)
  assert.ok(0 <= u && u < s && s <= 16 && 0 <= v && v < t && t <= 16, `invalid UV ${uv}`)
  for (let y = Math.floor(v * height / 16); y < Math.ceil(t * height / 16); y++) {
    for (let x = Math.floor(u * width / 16); x < Math.ceil(s * width / 16); x++) {
      if (rgba[(y * width + x) * 4 + 3]) return true
    }
  }
  return false
}

// Java 26.3 Cube.polygons emits six polygons for zero-thickness cuboids. The
// project stores them as 0.02px carriers; edge-on polygons keep Java's
// zero-area UV and cover no texels, so they are neither painted nor blank.
const FACE_UV_AXES = {
  west: [2, 1], east: [2, 1], north: [0, 1], south: [0, 1], up: [0, 2], down: [0, 2],
}
function collapsedCarrierFace(key, element, face) {
  const axes = FACE_UV_AXES[key.slice(key.lastIndexOf('.') + 1)]
  if (!axes || !face?.uv) return false
  const dims = [0, 1, 2].map(i => Math.abs(element.to[i] - element.from[i]))
  if (face.uv[0] === face.uv[2] && dims[axes[0]] > 1e-9 && dims[axes[0]] <= 0.021) return true
  if (face.uv[1] === face.uv[3] && dims[axes[1]] > 1e-9 && dims[axes[1]] <= 0.021) return true
  return false
}

function verifyFace(key, element, face, image) {
  if (collapsedCarrierFace(key, element, face)) return false
  const row = expected.get(key)
  if (row) {
    const [, texture, source, [w, h, d], region, uv, from, to] = row
    const label = `${key} (${source})`
    assert.equal(face.texture, texture, `${label} texture`)
    // JSON serializes negative zero as zero.
    const coordinate = n => n === 0 ? 0 : n
    assert.deepEqual(element.from.map(coordinate), from, `${label} geometry from`)
    assert.deepEqual(element.to.map(coordinate), to, `${label} geometry to`)
    // The two pufferfish back fins extend to U=19.5 in Java. Only their
    // intersection with the texture is sampled by this application's atlas.
    const clipped = region.map(n => Math.max(0, Math.min(16, n)))
    assert.deepEqual(rect(face.uv), clipped, `${label} UV region`)
    assert.deepEqual(face.uv, uv, `${label} UV orientation`)
    const [u, v, s, t] = region
    const size = /\.(east|west)$/.test(key) ? [d, h] : /\.(up|down)$/.test(key) ? [w, d] : [w, h]
    // Normalized UVs are recorded to six decimal places.
    const pixels = [(s - u) * image.width / 16, (t - v) * image.height / 16]
    assert.ok(pixels.every((n, i) => Math.abs(n - size[i]) < 1e-4), `${label} face size ${pixels} vs ${size}`)
  }
  const blank = !painted(image, face.uv)
  assert.equal(blank, !!row || sparse.has(key), `${key} ${blank ? 'unexpected blank' : 'expected transparent'}`)
  return blank
}

test('26.3 reference is unique, includes thin faces and rejects shifted UVs and new blanks', () => {
  assert.equal(new Set(baseline.mobs).size, 89)
  assert.equal(baseline.faces.length, 426)
  assert.equal(expected.size, 426)
  for (const [mob, count] of [['camel_husk', 4], ['zombie_nautilus', 14]]) {
    for (const suffix of ['', '/baby']) {
      assert.equal(baseline.faces.filter(([key]) => key.startsWith(`${mob}${suffix} `)).length, count)
    }
  }
  assert.equal(sparse.size, 94)
  assert.equal(baseline.faces.filter(row => row[3].includes(0)).length, 100)
  assert.deepEqual(baseline.faces.filter(row => row[4].some(n => n < 0 || n > 16)).map(row => row[0]),
    ['pufferfish top_back_fin[0].north', 'pufferfish/baby top_back_fin[0].north'])
  for (const key of sparse) assert.ok(!expected.has(key), key)
  const key = 'bee right_wing[0].down'
  const [, texture, , , , uv, from, to] = expected.get(key)
  const image = { width: 64, height: 64, rgba: new Uint8Array(64 * 64 * 4) }
  const face = { texture, uv }
  const box = { from, to }
  verifyFace(key, box, face, image)
  // Even a shift into a different fully transparent patch must be rejected.
  const moved = uv.map((n, i) => i % 2 ? n : n + 1)
  assert.throws(() => verifyFace(key, box, { texture, uv: moved }, image), /UV region/)
  const mirroredU = [uv[2], uv[1], uv[0], uv[3]]
  const flippedV = [uv[0], uv[3], uv[2], uv[1]]
  assert.notDeepEqual(mirroredU, uv)
  assert.notDeepEqual(flippedV, uv)
  assert.throws(() => verifyFace(key, box, { texture, uv: mirroredU }, image), /UV orientation/)
  assert.throws(() => verifyFace(key, box, { texture, uv: flippedV }, image), /UV orientation/)
  assert.throws(() => verifyFace(key, box, { texture: texture + '_changed', uv }, image), /texture/)
  assert.throws(() => verifyFace(key, { from, to: [0, 0, 0] }, face, image), /geometry to/)
  const other = 'bee right_wing[0].up'
  assert.throws(() => verifyFace(other, box, face, image), /unexpected blank/)
  const [x, y] = rect(uv)
  image.rgba[(y * 4 * image.width + x * 4) * 4 + 3] = 1
  assert.throws(() => verifyFace(key, box, face, image), /expected transparent/)
  verifyFace(other, box, face, image)
})

function* faces(id, model) {
  for (const part of model.parts) {
    for (const [i, element] of part.elements.entries()) {
      for (const [side, face] of Object.entries(element.faces)) {
        yield { key: `${id} ${part.name}[${i}].${side}`, element, face }
      }
    }
  }
}

test('26.3 vanilla transparency with pinned client', {
  skip: !client && process.env.MOB_VISUAL_AUDIT !== '1' && 'set MINECRAFT_JAR to the 26.3 client'
}, async t => {
  assert.ok(client, '26.3 client required for MOB_VISUAL_AUDIT')
  assert.equal(digest(client), clientHash, 'expected the verified 26.3 client JAR')
  const jar = openZipArchive(client)
  assert.equal(JSON.parse(jar.readEntry('version.json')).id, '26.3')
  const png = name => `assets/minecraft/textures/${name}.png`
  const hasTex = name => jar.entries.has(png(name))
  const images = new Map()
  function image(name) {
    assert.ok(hasTex(name), `missing ${name}`)
    if (!images.has(name)) images.set(name, decodePngRgba(jar.readEntry(png(name))))
    return images.get(name)
  }
  function build(id, isBaby) {
    const model = buildVanillaMobModel(id, hasTex, {
      isBaby, sheepColor: 'red', shulkerColor: 'blue', tamed: true, collarColor: 14,
      getTexSize: name => hasTex(name) ? [image(name).width, image(name).height] : null
    })
    assert.ok(model?.parts.length, id)
    return model
  }
  await t.test('exact blank set across original adults and babies', t => {
    const remaining = new Set([...expected.keys(), ...sparse])
    let total = 0
    for (const id of baseline.mobs) {
      assert.ok(SUPPORTED_MOB_IDS.includes(id), `removed ${id}`)
      for (const baby of [false, true]) {
        for (const { key, element, face } of faces(id + (baby ? '/baby' : ''), build(id, baby))) {
          total++
          if (verifyFace(key, element, face, image(face.texture))) assert.ok(remaining.delete(key), `duplicate ${key}`)
        }
      }
    }
    assert.deepEqual([...remaining], [], 'missing reference faces')
    t.diagnostic(`${total} faces, ${expected.size} verified base blanks, ${sparse.size} sparse blanks`)
  })
  await t.test('report newly supported mobs separately from the pinned set', t => {
    const added = SUPPORTED_MOB_IDS.filter(id => !baseline.mobs.includes(id))
    t.diagnostic(`new mobs outside reference: ${added.length}`)
    for (const id of added) {
      const blanks = []
      for (const baby of [false, true]) {
        for (const { key, face } of faces(id + (baby ? '/baby' : ''), build(id, baby))) {
          if (!painted(image(face.texture), face.uv)) blanks.push(key)
        }
      }
      t.diagnostic(`${id}: ${blanks.length} unreviewed blanks ${blanks.join(', ')}`)
    }
  })
  await t.test('bee wing has only one painted side and is drawn without back-face culling', () => {
    const wing = build('bee', false).parts.find(p => p.name === 'right_wing')
    const { up, down } = wing.elements[0].faces
    assert.equal(painted(image(up.texture), up.uv), true)
    assert.equal(painted(image(down.texture), down.uv), false)
    checkWingDraw(wing)
  })
})

// Record the real mesh upload and raster state at drawArrays, not just the
// model flags. This exercises the engine in Node without a browser or GPU.
function checkWingDraw(wing) {
  let culling = true, vao, vertices
  const draws = []
  const gl = new Proxy({
    CULL_FACE: 0x0b44, TRIANGLES: 4, LINES: 1,
    enable(cap) { if (cap === this.CULL_FACE) culling = true },
    disable(cap) { if (cap === this.CULL_FACE) culling = false },
    bindVertexArray(value) { vao = value },
    bufferData(target, data) { if (data.length) vertices = data },
    drawArrays(mode, start, count) {
      if (mode === this.TRIANGLES && count) draws.push({ vao, culling, start, count })
    }
  }, { get: (obj, prop) => obj[prop] ?? (() => {}) })
  const engine = Object.assign(Object.create(VoxelWorldEngine.prototype), {
    gl, canvas: { width: 256, height: 256 }, meshDirty: true, nightBlend: 0,
    zoomTargetDistance: null, highlights: new Map(), startTime: 0,
    entities: [{ id: 'bee', x: 0, y: 0, z: 0 }],
    _getModelForEntity: () => ({ id: 'bee', parts: [wing] }),
    voxels: new Map(), tileEntityMap: new Map(), maxLayerY: null,
    atlasW: 64, atlasH: 64, texRectMap: new Map([['entity/bee/bee', { x: 0, y: 0, w: 64, h: 64 }]]),
    opaqueMesh: {}, cutoutMesh: { vao: 'wing' }, transMesh: {}, fluidMesh: {},
    gridMesh: {}, gridCount: 0, lineLoc: {}, voxelLoc: {}
  })
  for (const pitch of [1.5, -1.5]) {
    engine.camera = { target: [-0.35, 0.56, 0], distance: 1.4, pitch, yaw: 0 }
    engine.needsRender = true
    engine._render()
  }
  assert.deepEqual(draws, Array(2).fill({ vao: 'wing', culling: false, start: 0, count: 12 }))
  assert.equal(vertices.length, 12 * 17)
  const normals = Array.from({ length: 12 }, (_, i) => vertices[i * 17 + 4])
  assert.equal(normals.filter(y => y > 0.99).length, 6)
  assert.equal(normals.filter(y => y < -0.99).length, 6)
}
