// PowerShell: $env:MOB_VISUAL_AUDIT='1'; node --test test/mob-visual-audit.test.mjs
// Set MOB_AUDIT_DETAILS=1 to list every offending face including its source UV.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { VoxelWorldEngine } from '../public/engine/voxel-renderer.js'
import { decodePngRgba, discoverMinecraftJars, openZipArchive } from '../src/mc-assets.mjs'
import { buildVanillaMobModel, SUPPORTED_MOB_IDS } from '../src/mc-mob-models.mjs'

const transparencyBaseline = JSON.parse(
  readFileSync(new URL('./fixtures/mob-transparency-26.3.json', import.meta.url))
)
const pinnedTransparentFaces = new Map(transparencyBaseline.faces.map(row => [row[0], row]))

// Capture the actual entity triangles just before upload. No canvas or GPU required.
function render(model, yaw = 0) {
  const vertices = []
  const engine = Object.assign(Object.create(VoxelWorldEngine.prototype), {
    entities: [{ id: model.id, x: 0, y: 0, z: 0, yaw }],
    _getModelForEntity: () => model,
    voxels: new Map(), tileEntityMap: new Map(), maxLayerY: null,
    atlasW: 16, atlasH: 16,
    texRectMap: { get: () => ({ x: 0, y: 0, w: 16, h: 16 }) },
    opaqueMesh: {}, cutoutMesh: {}, transMesh: {}, fluidMesh: {},
    gl: {
      bindBuffer() {},
      bufferData(target, floats) {
        assert.equal(floats.length % 17, 0)
        for (let i = 0; i < floats.length; i += 17) {
          const [x, y, z, nx, ny, nz] = floats.subarray(i, i + 6)
          vertices.push({ x, y, z, nx, ny, nz })
        }
      }
    }
  })
  engine._rebuildMesh()
  assert.ok(vertices.length, model.id + ' emitted no vertices')
  return vertices
}

function* faces(model) {
  for (const part of model.parts) {
    for (const [index, el] of part.elements.entries()) {
      for (const [side, face] of Object.entries(el.faces)) {
        yield { part, el, face, side, label: part.name + '[' + index + '].' + side }
      }
    }
  }
}

function check(t, errors) {
  // Retain one example per mob and violation even for a global UV regression.
  const seen = new Set()
  for (const error of errors) {
    const key = error.split(' ', 2).join(' ').split('[')[0]
    if (seen.has(key) && process.env.MOB_AUDIT_DETAILS !== '1') continue
    seen.add(key)
    t.diagnostic(error)
  }
  assert.equal(errors.length, 0, errors.length + ' violations, see diagnostics')
}

function rect([u, v, s, t]) {
  return [Math.min(u, s), Math.min(v, t), Math.max(u, s), Math.max(v, t)]
}

function close(a, b) {
  return a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) < 1e-5)
}

const clampUv = n => Math.min(16, Math.max(0, n))
const coordinate = n => n === 0 ? 0 : n

// Compare the texture and all four oriented UV corners; only per-coordinate
// clamping is allowed. A same-rectangle mirror or corner flip is a relocation.
function sameUv(before, after) {
  return before && after && before.texture === after.texture &&
    close(before.uv.map(clampUv), after.uv.map(clampUv))
}

function closeCoord(actual, expected) {
  return actual.length === expected.length &&
    actual.every((n, i) => Math.abs(coordinate(n) - coordinate(expected[i])) < 1e-4)
}

// A blank face is accepted only when every identity, texture, UV and geometry
// field still matches the independently verified 26.3 client reference.
function matchesPinnedTransparentFace(key, element, face, declaredUv) {
  const row = pinnedTransparentFaces.get(key)
  if (!row || !declaredUv) return false
  const [, texture, , , region, finalUv, from, to] = row
  return face.texture === texture &&
    closeCoord(element.from, from) &&
    closeCoord(element.to, to) &&
    closeCoord(declaredUv.map(clampUv), finalUv) &&
    closeCoord(rect(declaredUv).map(clampUv), region.map(clampUv)) &&
    closeCoord(face.uv, finalUv)
}

// Reconstruct the unfolded box from its arguments, before inflation, scaling,
// or any postprocessing. This mirrors mobBox exactly, including the mirror
// option's U flip and the oriented (non-sorted) UV corners of every face.
function declaredFaces(texture, from, to, [width, height], u, v, options = {}) {
  const uv = options.uv ?? {}
  const w = uv.w ?? Math.abs(to[0] - from[0])
  const h = uv.h ?? Math.abs(to[1] - from[1])
  const d = uv.d ?? Math.abs(to[2] - from[2])
  const uu = uv.u ?? u
  const vv = uv.v ?? v
  const px = {
    west: [uu, vv + d, uu + d, vv + d + h],
    south: [uu + d, vv + d, uu + d + w, vv + d + h],
    east: [uu + d + w, vv + d, uu + 2 * d + w, vv + d + h],
    north: [uu + 2 * d + w, vv + d, uu + 2 * d + 2 * w, vv + d + h],
    up: [uu + d, vv, uu + d + w, vv + d],
    down: [uu + d + w, vv + d, uu + d + 2 * w, vv]
  }
  if (options.mirror) {
    ;[px.west, px.east] = [px.east, px.west]
    for (const side of Object.keys(px)) {
      const f = px[side]
      px[side] = [f[2], f[1], f[0], f[3]]
    }
  }
  const faces = {}
  function add(side) {
    if (options.faces?.length && !options.faces.includes(side)) return
    const [a, b, c, e] = px[side]
    faces[side] = {
      texture,
      uv: [a * 16 / width, b * 16 / height, c * 16 / width, e * 16 / height]
    }
  }
  for (const side of ['west', 'south', 'east', 'north', 'up', 'down']) add(side)
  return faces
}

// Trace a private copy of the standalone builder. Symbols survive scale/flip
// object spreads without affecting the production module or serialized model.
async function traceBuilder() {
  const source = readFileSync(new URL('../src/mc-mob-models.mjs', import.meta.url), 'utf8')
  const marker = 'export function mobBox('
  assert.ok(source.includes(marker), 'Update the mobBox audit hook for this builder')
  const traced = source.replace(marker, `
    export const declared = Symbol('declared')
    export function mobBox(...args) {
      const faces = (${declaredFaces.toString()})(...args)
      const el = rawBox(...args)
      el[declared] = faces
      return el
    }
    function rawBox(`)
  return import('data:text/javascript;base64,' + Buffer.from(traced).toString('base64'))
}

function checkSeams(faces, label, errors) {
  if (!faces.south) return
  const mirror = faces.south.uv[0] > faces.south.uv[2]
  const sides = mirror ? ['east', 'south', 'west', 'north'] : ['west', 'south', 'east', 'north']
  const bounds = Object.fromEntries(Object.entries(faces).map(([key, f]) => [key, rect(f.uv)]))
  for (let i = 1; i < sides.length; i++) {
    const a = bounds[sides[i - 1]]
    const b = bounds[sides[i]]
    if (a && b && !close([a[2], a[1], a[3]], [b[0], b[1], b[3]])) {
      errors.push(label + '.' + sides[i - 1] + '/' + sides[i] + ' seam ' + a + ' vs ' + b)
    }
  }
  const { south, up, down } = bounds
  if (up && !close([up[0], up[2], up[3]], [south[0], south[2], south[1]])) {
    errors.push(label + '.up/south seam ' + up + ' vs ' + south)
  }
  if (down && !close([down[0], down[2], down[3]], [south[2], clampUv(2 * south[2] - south[0]), south[1]])) {
    errors.push(label + '.down/south seam ' + down + ' vs ' + south)
  }
}

function partVertices(model, part) {
  return render({ ...model, parts: [part] })
}

function checkAnatomy(models, errors) {
  for (const id of ['cow', 'mooshroom', 'pig', 'goat']) {
    for (const key of [id, id + '/baby']) {
      const model = models.get(key)
      const legs = model.parts.filter(p => /^leg/i.test(p.name))
      const feet = new Set()
      for (const leg of legs) {
        const points = partVertices(model, leg)
        const y = Math.min(...points.map(v => v.y))
        if (Math.abs(y) > 1e-4) errors.push(key + ' ground ' + leg.name + ' minY=' + y)
        const center = axis => (Math.min(...points.map(v => v[axis])) + Math.max(...points.map(v => v[axis]))) / 2
        feet.add(Math.sign(center('x')) + ',' + Math.sign(center('z')))
      }
      if (legs.length !== 4 || feet.size !== 4 || [...feet].some(q => q.includes('0'))) {
        errors.push(key + ' legs expected four quadrants, got ' + legs.length + ' at ' + [...feet].join(' / '))
      }
    }
  }
  const arms = models.get('villager').parts.filter(p => p.name === 'arms')
  const sizes = arms.flatMap(p => p.elements.map(el => el.to.map((n, i) => n - el.from[i]).join('x'))).sort()
  if (arms.length !== 1 || sizes.join() !== '4x8x4,4x8x4,8x4x4') errors.push('villager arms expected 2 thin arms and crossbar, got ' + sizes)

  for (const id of ['cow', 'pig', 'sheep', 'villager', 'wolf']) {
    const adult = models.get(id)
    const baby = models.get(id + '/baby')
    const height = m => m.bounds[4] - m.bounds[1]
    if (!(height(baby) > 0 && height(baby) < height(adult))) errors.push(id + '/baby height ' + height(baby))
    // Compare the main boxes, ignoring accessories, names and texture changes.
    const dimensions = m => ['head', 'body'].flatMap(name => {
      const part = m.parts.find(p => p.name === name)
      const box = part?.elements[0]
      if (!box) {
        errors.push(id + ' missing ' + name)
        return []
      }
      return box.to.map((v, i) => (v - box.from[i]) * part.scale[i])
    })
    const proportions = m => dimensions(m).map((v, i, sizes) => v / sizes[0])
    if (close(proportions(adult), proportions(baby))) errors.push(id + '/baby uniformly scaled adult head and body')
  }
}

function checkPoses(models, errors) {
  const zombie = models.get('zombie')
  const arms = zombie.parts.filter(p => /^(left|right)_?arm$/i.test(p.name))
  if (arms.length !== 2) errors.push('zombie expected both arms')
  for (const arm of arms) {
    const z = Math.max(...partVertices(zombie, arm).map(v => v.z))
    if (z < arm.pivot[2] / 16 + 0.5) errors.push('zombie ' + arm.name + ' must reach forward, maxZ=' + z)
  }
  const horse = models.get('horse')
  const neck = horse.parts.find(p => p.name === 'neck')
  if (!neck) return errors.push('horse missing neck')
  const points = partVertices(horse, neck)
  const mid = (Math.min(...points.map(v => v.y)) + Math.max(...points.map(v => v.y))) / 2
  const meanZ = vs => vs.reduce((sum, v) => sum + v.z, 0) / vs.length
  const tilt = meanZ(points.filter(v => v.y > mid)) - meanZ(points.filter(v => v.y <= mid))
  if (!(tilt > 0.05)) errors.push('horse neck must lean forward, deltaZ=' + tilt)
}

function checkSpider(spider, errors) {
  const legs = spider.parts.filter(p => /leg/i.test(p.name))
  if (legs.length !== 8) errors.push('spider expected eight legs, got ' + legs.length)
  for (const leg of legs) {
    const points = partVertices(spider, leg)
    const min = Math.min(...points.map(v => v.y))
    const foot = points.filter(v => v.y < min + 1e-4)
    const reach = Math.max(...foot.map(v => (v.x - leg.pivot[0] / 16) * Math.sign(leg.pivot[0])))
    if (Math.abs(min) > 1e-4 || reach <= 1e-4) errors.push('spider ' + leg.name + ' minY=' + min + ' outward reach=' + reach)
  }
}

// Sample the texels intersected by the rectangle, including reversed UVs.
function coverage(image, uv) {
  const { width, height, rgba } = image
  const [u0, v0, u1, v1] = uv
  const left = Math.floor(Math.min(u0, u1) * width / 16)
  const right = Math.ceil(Math.max(u0, u1) * width / 16)
  const top = Math.floor(Math.min(v0, v1) * height / 16)
  const bottom = Math.ceil(Math.max(v0, v1) * height / 16)
  let visible = 0
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (rgba[(y * width + x) * 4 + 3] > 0) visible++
    }
  }
  return visible / ((right - left) * (bottom - top))
}

// 26.3 Cube.polygons emits all six faces even for a zero-thickness cuboid.
// The project keeps those Java cuboids as 0.02px carriers so the two real faces
// stay visible, while the four edge-on faces keep Java's zero-area UVs. Those
// polygons cover no texels; accept them only when the collapsed UV axis is the
// carrier's 0.02px axis, verified by the independent Java geometry comparison.
const FACE_UV_AXES = {
  west: [2, 1], east: [2, 1], north: [0, 1], south: [0, 1], up: [0, 2], down: [0, 2],
}
function collapsedCarrierFace(el, side, uv) {
  const axes = FACE_UV_AXES[side]
  if (!axes) return false
  const dims = [0, 1, 2].map(i => Math.abs(el.to[i] - el.from[i]))
  if (uv[0] === uv[2] && dims[axes[0]] > 1e-9 && dims[axes[0]] <= 0.021) return true
  if (uv[1] === uv[3] && dims[axes[1]] > 1e-9 && dims[axes[1]] <= 0.021) return true
  return false
}

// A biome/profession sheet covers multiple parts. Its empty hat or nose
// is legitimate if the same layer contributes elsewhere. Wings and other
// cutouts sharing a base texture must be visible on their own.
function sparseGroup(part, el, texture) {
  if (/^(biome|profession)(_|$)/.test(part.name)) return texture
  // Separate left/right eye quads each need a pupil. A multi-face glow
  // shell (e.g. dragon) can legitimately have empty sides.
  if (part.name === 'eyes' && part.elements.length === 2 &&
      part.elements.every(e => e.faces.south && Object.keys(e.faces).length === 1)) return el
  if (part.transparent || part.emissive || el.emissive ||
      /(?:overlay|outer_layer|eyes|hat|collar|wool)/i.test(texture)) {
    return texture + '/' + part.name
  }
  return null
}

// Histogram of consecutive opaque pixels per column, with a monotone stack
// to find the largest all-opaque rectangle in O(width * height).
function largestOpaque({ width, height, rgba }) {
  const heights = new Uint32Array(width + 1)
  let best = { area: 0 }
  for (let y = 0; y < height; y++) {
    const stack = []
    for (let x = 0; x <= width; x++) {
      heights[x] = x < width && rgba[4 * (y * width + x) + 3] === 255 ? heights[x] + 1 : 0
      while (stack.length && heights[stack.at(-1)] > heights[x]) {
        const h = heights[stack.pop()]
        const left = (stack.at(-1) ?? -1) + 1
        const w = x - left
        if (w * h > best.area) best = { area: w * h, x: left + w / 2, y: y + 1 - h / 2, w, h }
      }
      stack.push(x)
    }
  }
  return best
}

function pixelRect(face, png) {
  return rect(face.uv).map((n, i) => n * (i % 2 ? png.height : png.width) / 16)
}

function checkOverlap(t, models, image, errors) {
  const maxima = new Map()
  const suspect = new Set()
  let total = 0
  for (const [id, model] of models) {
    const groups = new Map()
    for (const { face, label } of faces(model)) {
      total++
      const png = image(face.texture)
      if (!maxima.has(png)) maxima.set(png, largestOpaque(png))
      const max = maxima.get(png)
      const [l, top, r, b] = pixelRect(face, png)
      const dx = (l + r) / 2 - max.x
      const dy = (top + b) / 2 - max.y
      const distance = Math.hypot(dx, dy)
      const eyes = /^eyes?\[\d+\]\.south$/i.test(label)
      const inside = Math.abs(dx) <= max.w / 2 && Math.abs(dy) <= max.h / 2
      // Repeated legs often share UVs. Compare sides within a box and
      // separate eye patches, where reusing the same pixels is suspicious.
      if (!eyes && !inside) continue
      const key = face.texture + '/' + (eyes ? 'eyes' : label.split('.')[0])
      if (!groups.has(key)) groups.set(key, [])
      const group = groups.get(key)
      const area = (r - l) * (b - top)
      for (const other of group) {
        const overlap = Math.max(0, Math.min(r, other.r) - Math.max(l, other.l)) *
          Math.max(0, Math.min(b, other.b) - Math.max(top, other.top))
        if (overlap <= 0.9 * Math.max(area, other.area)) continue
        suspect.add(id + ' ' + label)
        suspect.add(id + ' ' + other.label)
        const info = id + ' overlap ' + label + ' and ' + other.label + ' ' + face.texture +
          ' distance to largest opaque center=' + distance.toFixed(2) + 'px'
        // Neighbouring UVs have no area in common. A pair of blank patches
        // is reported by the layer coverage check, not as reused pupils.
        if (eyes && coverage(png, face.uv) > 0 && /_eyes$/.test(face.texture)) errors.push(info)
        else if (group.length === 1) t.diagnostic(info)
      }
      group.push({ label, l, top, r, b, area })
    }
  }
  t.diagnostic('Suspicious UV overlap ' + suspect.size + '/' + total + ' (' + (100 * suspect.size / total).toFixed(2) + '%)')
  if (suspect.size / total >= 0.01) errors.push('UV overlap exceeds 1% limit')
}

function checkFeatures(models, image, errors) {
  // Paired pupil texels measured in the unmodified 26.3 client, zero-based.
  const eyes = {
    cow: [6, 13, 9], 'cow/baby': [5, 10, 25],
    pig: [8, 15, 11], 'pig/baby': [7, 11, 23],
    sheep: [8, 13, 10], 'sheep/baby': [5, 9, 7],
    wolf: [5, 8, 6], 'wolf/baby': [6, 9, 19],
    villager: [10, 13, 14], 'villager/baby': [9, 12, 12],
    iron_golem: [9, 14, 14]
  }
  for (const [id, [left, right, y]] of Object.entries(eyes)) {
    const face = models.get(id).parts.find(p => p.name === 'head')?.elements[0]?.faces.south
    const label = id + ' head[0].south '
    if (!face || (id.endsWith('/baby') && !face.texture.endsWith('_baby'))) {
      errors.push(label + 'missing face or wrong baby skin ' + face?.texture)
      continue
    }
    const png = image(face.texture)
    const [u, v, s, end] = pixelRect(face, png)
    for (const x of [left, right]) {
      const i = 4 * (y * png.width + x)
      const [r, g, b, a] = png.rgba.subarray(i, i + 4)
      let pupil = Math.max(r, g, b) < 32
      if (id.startsWith('villager')) pupil = g > 100 && g > 2 * Math.max(r, b)
      if (id === 'iron_golem') pupil = r > 100 && r > 2 * Math.max(g, b)
      if (!pupil || !a || !(u <= x + 0.5 && s > x + 0.5 && v <= y + 0.5 && end > y + 0.5)) {
        errors.push(label + face.texture + ' misses pupil (' + x + ',' + y + ') rect=' + [u, v, s, end])
      }
    }
  }
  const legs = models.get('iron_golem').parts.filter(p => /leg/i.test(p.name))
  const starts = new Set([42, 65])
  for (const leg of legs) {
    const face = leg.elements[0].faces.south
    const box = pixelRect(face, image(face.texture))
    if (!close(box, [box[0], 5, box[0] + 6, 21]) || !starts.delete(box[0])) {
      errors.push('iron_golem ' + leg.name + '[0].south expected leg pixels at x=42/65 y=5..21, got ' + box)
    }
  }
  if (starts.size) errors.push('iron_golem missing leg regions ' + [...starts])
}

const strict = process.env.MOB_VISUAL_AUDIT === '1'
test('only per-coordinate clamping preserves four-corner UV orientation', () => {
  const skin = uv => ({ texture: 'skin', uv })
  assert.ok(sameUv(skin([2, 4, 6, 8]), skin([2, 4, 6, 8])))
  assert.ok(sameUv(skin([2, 8, 6, 4]), skin([2, 8, 6, 4])), 'down/up descending V is preserved')
  assert.ok(sameUv(skin([-1, -2, 3, 20]), skin([0, 0, 3, 16])))
  // Same rectangle but flipped/mirrored corner order must be rejected.
  assert.ok(!sameUv(skin([2, 4, 6, 8]), skin([6, 4, 2, 8])), 'west/east U mirror')
  assert.ok(!sameUv(skin([2, 4, 6, 8]), skin([2, 8, 6, 4])), 'up/down V flip')
  assert.ok(!sameUv(skin([2, 4, 6, 8]), skin([6, 8, 2, 4])), '180-degree corner flip')
  assert.ok(!sameUv(skin([15, 6.5, 17, 9.5]), skin([14, 6.5, 16, 9.5])))
  assert.ok(!sameUv(skin([2, 4, 6, 8]), skin([5, 4, 9, 8])))
  assert.ok(!sameUv(skin([2, 4, 6, 8]), { texture: 'other', uv: [2, 4, 6, 8] }))
})

test('UV seams reject an opaque patch moved away from its neighbours', () => {
  for (const mirror of [true, false]) {
    const box = declaredFaces('skin', [0, 0, 0], [8, 10, 6], [64, 32], 0, 0, { mirror })
    const errors = []
    checkSeams(box, 'head', errors)
    assert.deepEqual(errors, [])
    box.south.uv = box.north.uv
    checkSeams(box, 'head', errors)
    assert.ok(errors.some(message => message.includes('south')))
  }
})

test('only Java zero-thickness carriers may keep zero-area collapsed-face UVs', () => {
  const carrier = { from: [-1, 0, -0.01], to: [1, 5, 0.01] }
  assert.equal(collapsedCarrierFace(carrier, 'west', [0, 0, 0, 5]), true)
  assert.equal(collapsedCarrierFace(carrier, 'east', [2, 0, 2, 5]), true)
  // The two large faces still use normal UV rectangles.
  assert.equal(collapsedCarrierFace(carrier, 'south', [0, 0, 2, 5]), false)
  // Zero-area UVs remain invalid on normal boxes and on the wrong axis.
  assert.equal(collapsedCarrierFace({ from: [-1, 0, -1], to: [1, 5, 1] }, 'west', [0, 0, 0, 5]), false)
  assert.equal(collapsedCarrierFace(carrier, 'south', [0, 0, 0, 5]), false)
})

test('pinned 26.3 transparent baseline accepts only an exact oriented face match', () => {
  const key = 'bee right_wing[0].down'
  const row = pinnedTransparentFaces.get(key)
  assert.ok(row)
  const [, texture, , , region, finalUv, from, to] = row
  const element = { from, to }
  const face = { texture, uv: finalUv }
  const mirrorU = [finalUv[2], finalUv[1], finalUv[0], finalUv[3]]
  const flipV = [finalUv[0], finalUv[3], finalUv[2], finalUv[1]]
  assert.notDeepEqual(mirrorU, finalUv)
  assert.notDeepEqual(flipV, finalUv)
  assert.equal(matchesPinnedTransparentFace(key, element, face, finalUv), true)
  assert.equal(matchesPinnedTransparentFace(key, element, { ...face, uv: finalUv.map((n, i) => i % 2 ? n : n + 1) }, finalUv), false)
  assert.equal(matchesPinnedTransparentFace(key, element, { ...face, uv: mirrorU }, finalUv), false)
  assert.equal(matchesPinnedTransparentFace(key, element, { ...face, uv: flipV }, finalUv), false)
  assert.equal(matchesPinnedTransparentFace(key, element, face, mirrorU), false)
  assert.equal(matchesPinnedTransparentFace(key, element, face, flipV), false)
  assert.equal(matchesPinnedTransparentFace(key, element, { ...face, texture: texture + '_changed' }, finalUv), false)
  assert.equal(matchesPinnedTransparentFace(key, { ...element, to: [to[0], to[1], to[2] + 1] }, face, finalUv), false)
  assert.equal(matchesPinnedTransparentFace('bee right_wing[0].up', element, face, finalUv), false)
})

test('26.3 mob visual audit', async t => {
  let jar
  if (strict) {
    const path = process.env.MINECRAFT_JAR || discoverMinecraftJars()
      .find(source => source.kind === 'client' && /^26\.3\b/.test(source.name))?.path
    assert.ok(path, 'Set MINECRAFT_JAR to a 26.3 client JAR')
    jar = openZipArchive(path)
    assert.equal(JSON.parse(jar.readEntry('version.json')).id, '26.3')
  }
  const texturePath = name => 'assets/minecraft/textures/' + name + '.png'
  const hasTex = name => !jar || jar.entries.has(texturePath(name))
  const images = new Map()
  function image(name) {
    if (!images.has(name)) images.set(name, decodePngRgba(jar.readEntry(texturePath(name))))
    return images.get(name)
  }
  function getTexSize(name) {
    if (!jar || !hasTex(name)) return null
    const { width, height } = image(name)
    return [width, height]
  }
  // Compare against the builder's declared bounds before the API recomputes them.
  const models = new Map()
  const options = { getTexSize, sheepColor: 'red', shulkerColor: 'blue', tamed: true, collarColor: 14 }
  for (const id of SUPPORTED_MOB_IDS) {
    for (const isBaby of [false, true]) {
      const model = buildVanillaMobModel(id, hasTex, { ...options, isBaby })
      assert.ok(model?.parts.length, id)
      models.set(id + (isBaby ? '/baby' : ''), model)
    }
  }

  await t.test('front features point south and rotate west at yaw 90', t => {
    const errors = []
    // Horse and rabbit have a single head box for the face.
    const features = { villager: 0, cow: 0, chicken: 1, wolf: 1, fox: 1, sheep: 2, horse: 0, rabbit: 0 }
    for (const [id, index] of Object.entries(features)) {
      const model = models.get(id)
      const nose = model.parts.find(p => /^(nose|muzzle|beak|snout)$/i.test(p.name))
      const part = nose ?? model.parts.find(p => p.name === 'head')
      const element = part?.elements[nose ? 0 : index]
      if (!element) {
        errors.push(id + ' missing facial feature')
        continue
      }
      const face = { ...model, parts: [{ ...part, elements: [element] }] }
      const front = render(face)
      const z = Math.max(...front.map(v => v.z))
      const west = render(face, 90)
      const x = Math.min(...west.map(v => v.x))
      if (!(z > 0 && Math.abs(x + z) < 1e-5 &&
        front.some(v => v.z === z && v.nz > 0.5) && west.some(v => v.x === x && v.nx < -0.5))) {
        errors.push(id + ' ' + part.name + ' maxZ=' + z + ' yaw90 minX=' + x)
      }
    }
    check(t, errors)
  })

  await t.test('finite XYZ rotations in degrees', t => {
    const errors = []
    for (const [id, model] of models) {
      for (const { name, rotation } of model.parts) {
        if (!Array.isArray(rotation) || rotation.length !== 3 ||
          !rotation.every(n => Number.isFinite(n) && Math.abs(n) <= 360)) {
          errors.push(id + ' ' + name + ' invalid rotation ' + rotation)
          continue
        }
        // A quarter turn is unambiguous even when both units fit the range.
        if (id === 'zombie' && /^(left|right)_?arm$/i.test(name)) {
          if (Math.abs(Math.abs(rotation[0]) - 90) > 0.01) errors.push(id + ' ' + name + ' expected 90° pitch, got ' + rotation)
          continue
        }
        // The original radian poses also fit within ±360.
        if (rotation.some(n => [0.2, 0.3, 0.4, 0.6, 0.7, Math.PI / 2]
          .some(rad => Math.abs(Math.abs(n) - rad) < 1e-5))) {
          errors.push(id + ' ' + name + ' likely radians ' + rotation)
        }
      }
    }
    check(t, errors)
  })

  await t.test('ground contact, unit normals and declared height', t => {
    const errors = []
    for (const [id, model] of models) {
      const vertices = render(model)
      const ys = vertices.map(v => v.y)
      const min = Math.min(...ys)
      const height = Math.max(...ys) - min
      const expected = model.bounds[4] - model.bounds[1]
      if (!(Math.abs(min) < 1e-4 && height > 0 && Math.abs(height - expected) < 1e-4)) {
        errors.push(id + ' minY=' + min + ' height=' + height + ' expected=' + expected)
      }
      if (!vertices.every(v => Number.isFinite(v.x) && Number.isFinite(v.z) &&
        Math.abs(Math.hypot(v.nx, v.ny, v.nz) - 1) < 1e-5)) errors.push(id + ' invalid vertex or normal')
    }
    check(t, errors)
  })

  await t.test('wool, shell and collar RGB channels are normalized', t => {
    const errors = []
    for (const id of ['sheep', 'shulker', 'wolf', 'cat']) {
      let dyed = false
      for (const { face, label } of faces(models.get(id))) {
        const tint = face.tint
        if (id === 'shulker' && face.texture.includes('blue')) dyed = true
        if (tint == null) continue
        if (!Array.isArray(tint) || tint.length !== 3 ||
          !tint.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
          errors.push(id + ' ' + label + ' tint=' + tint)
        }
        if (id === 'sheep' || id === 'shulker' || face.texture.includes('collar')) dyed = true
      }
      if (!dyed) errors.push(id + ' missing colored texture or tint')
    }
    check(t, errors)
  })

  await t.test('zombie arms and horse neck point forward', t => {
    const errors = []
    checkPoses(models, errors)
    check(t, errors)
  })

  await t.test('legs, folded arms and independent baby proportions', t => {
    const errors = []
    checkAnatomy(models, errors)
    check(t, errors)
  })

  await t.test('spider feet touch ground outside their pivots', { skip: !strict }, t => {
    const errors = []
    checkSpider(models.get('spider'), errors)
    check(t, errors)
  })

  const declared = new Map()
  await t.test('declared mobBox UVs survive finalization and share seams', async t => {
    const errors = []
    const trace = await traceBuilder()
    let count = 0
    let moved = 0
    let clipped = 0
    for (const [key, model] of models) {
      const [id, age] = key.split('/')
      const original = trace.buildVanillaMobModel(id, hasTex, { ...options, isBaby: !!age })
      for (const [i, part] of model.parts.entries()) {
        for (const [j, el] of part.elements.entries()) {
          const label = part.name + '[' + j + ']'
          const raw = original.parts[i].elements[j][trace.declared]
          checkSeams(el.faces, key + ' seam ' + label, errors)
          for (const side of new Set([...Object.keys(raw ?? {}), ...Object.keys(el.faces)])) {
            count++
            const before = raw?.[side]
            const after = el.faces[side]
            declared.set(after, before?.uv)
            if (!sameUv(before, after)) {
              moved++
              errors.push(key + ' relocation/orientation ' + label + '.' + side + ' ' + after?.texture +
                ' declared=' + before?.uv + ' final=' + after?.uv)
            } else if (!close(rect(before.uv), rect(after.uv))) clipped++
          }
        }
      }
    }
    t.diagnostic('Moved UVs ' + moved + '/' + count + ', boundary clips ' + clipped)
    check(t, errors)
  })

  await t.test('26.3 face landmarks and golem legs', { skip: !strict }, t => {
    const errors = []
    checkFeatures(models, image, errors)
    check(t, errors)
  })

  await t.test('largest opaque area and duplicate eye patches', { skip: !strict }, t => {
    const errors = []
    checkOverlap(t, models, image, errors)
    check(t, errors)
  })

  await t.test('UV bounds and PNG alpha coverage', { skip: !strict }, t => {
    const errors = []
    let total = 0
    let visible = 0
    let majority = 0
    let blankBase = 0
    let pinnedBlankBase = 0
    let degenerateFaces = 0
    let blankLayers = 0
    let emptyLayers = 0
    let invalid = 0
    for (const [id, model] of models) {
      const layers = new Map()
      const invisible = new Set(model.parts)
      for (const { part, el, face, side, label } of faces(model)) {
        total++
        const { texture, uv } = face
        const sourceUv = declared.get(face)?.map(n => Number(n.toFixed(6)))
        const info = id + ' ' + label + ' ' + texture + ' declared=' + sourceUv + ' final=' + uv
        if (!hasTex(texture)) {
          errors.push(info + ' missing PNG')
          continue
        }
        if (!Array.isArray(uv) || uv.length !== 4 ||
          !uv.every(n => Number.isFinite(n) && n >= 0 && n <= 16)) {
          invalid++
          errors.push(info + ' invalid UV')
          continue
        }
        if (uv[0] === uv[2] || uv[1] === uv[3]) {
          if (!collapsedCarrierFace(el, side, uv)) {
            invalid++
            errors.push(info + ' invalid degenerate UV')
          } else {
            degenerateFaces++
          }
          continue
        }
        const ratio = coverage(image(texture), uv)
        if (ratio > 0.5) majority++
        if (ratio > 0) {
          visible++
          invisible.delete(part)
        }
        const group = sparseGroup(part, el, texture)
        if (group) {
          if (!layers.has(group)) layers.set(group, { visible: false, blank: [], parts: new Set() })
          const layer = layers.get(group)
          layer.parts.add(part)
          if (ratio > 0) layer.visible = true
          else {
            blankLayers++
            layer.blank.push(info)
          }
        } else if (ratio === 0) {
          blankBase++
          const key = id + ' ' + label
          if (matchesPinnedTransparentFace(key, el, face, declared.get(face))) {
            pinnedBlankBase++
          } else {
            errors.push(info + ' fully transparent base face')
          }
        }
      }
      for (const layer of layers.values()) {
        if (layer.visible) {
          for (const part of layer.parts) invisible.delete(part)
          continue
        }
        emptyLayers++
        for (const info of layer.blank) errors.push(info + ' entire layer invisible')
      }
      if (invisible.size) t.diagnostic(id + ' no valid visible face in ' + [...invisible].map(p => p.name).join(', '))
    }
    t.diagnostic('Invalid UVs ' + invalid + ', blank base faces ' + blankBase +
      ' (pinned 26.3 ' + pinnedBlankBase + '), blank sparse faces ' + blankLayers +
      ', entirely invisible layers ' + emptyLayers + ', collapsed carrier faces ' + degenerateFaces)
    t.diagnostic(models.size + ' models, ' + total + ' faces, visible ' + visible +
      ' (' + (100 * visible / total).toFixed(2) + '%), over half covered ' + majority +
      ' (' + (100 * majority / total).toFixed(2) + '%)')
    assert.ok(total > 0)
    check(t, errors)
  })
})
