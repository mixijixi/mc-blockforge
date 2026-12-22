import { deflateSync } from 'node:zlib'

const DEG = Math.PI / 180

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

/**
 * Zero-dependency RGBA PNG encoder.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba length = width * height * 4
 * @returns {Buffer}
 */
export function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = width * 4
  const raw = Buffer.alloc((rowStride + 1) * height)
  for (let y = 0; y < height; y++) {
    const outRow = y * (rowStride + 1)
    raw[outRow] = 0 // filter: None
    const srcStart = y * rowStride
    for (let i = 0; i < rowStride; i++) raw[outRow + 1 + i] = rgba[srcStart + i]
  }
  const idat = deflateSync(raw, { level: 6 })
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

// Biome & redstone default tints matching Minecraft's plains inventory look
const DEFAULT_TINTS = {
  grass: [0x7c, 0xbd, 0x6b],
  foliage: [0x59, 0xae, 0x30],
  spruce: [0x61, 0x99, 0x61],
  birch: [0x80, 0xa7, 0x55],
  mangrove: [0x92, 0xc6, 0x48],
  water: [0x3f, 0x76, 0xe4],
  redstone: [0xd9, 0x1e, 0x1e],
}

export function resolveBlockTint(blockId) {
  const id = String(blockId ?? '').replace(/^minecraft:/, '')
  if (id === 'grass_block' || id === 'short_grass' || id === 'tall_grass' || id === 'fern' || id === 'large_fern' || id === 'sugar_cane') {
    return DEFAULT_TINTS.grass
  }
  if (id === 'spruce_leaves') return DEFAULT_TINTS.spruce
  if (id === 'birch_leaves') return DEFAULT_TINTS.birch
  if (id === 'mangrove_leaves') return DEFAULT_TINTS.mangrove
  if (id === 'cherry_leaves' || id === 'pale_oak_leaves' || id === 'azalea_leaves' || id === 'flowering_azalea_leaves') return null
  if (id.endsWith('_leaves') || id === 'vine' || id === 'lily_pad') return DEFAULT_TINTS.foliage
  if (id === 'water' || id === 'water_cauldron') return DEFAULT_TINTS.water
  if (id === 'redstone_wire') return DEFAULT_TINTS.redstone
  return null
}

function rotateAxis(p, origin, axis, angleDeg, rescale) {
  const rad = angleDeg * DEG
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const scale = rescale ? 1 / Math.max(0.001, Math.abs(c)) : 1
  let x = p[0] - origin[0]
  let y = p[1] - origin[1]
  let z = p[2] - origin[2]
  if (axis === 'x') {
    const ny = (y * c - z * s) * scale
    const nz = (y * s + z * c) * scale
    y = ny; z = nz
  } else if (axis === 'y') {
    const nx = (x * c + z * s) * scale
    const nz = (-x * s + z * c) * scale
    x = nx; z = nz
  } else if (axis === 'z') {
    const nx = (x * c - y * s) * scale
    const ny = (x * s + y * c) * scale
    x = nx; y = ny
  }
  return [x + origin[0], y + origin[1], z + origin[2]]
}

function applyQuat(p, q) {
  if (!q) return p
  let qx = 0, qy = 0, qz = 0, qw = 1
  if (Array.isArray(q) && q.length === 4) {
    ;[qx, qy, qz, qw] = q
  } else if (typeof q === 'object' && Array.isArray(q.axis) && typeof q.angle === 'number') {
    const half = q.angle * 0.5
    const s = Math.sin(half)
    const [ax, ay, az] = q.axis
    const len = Math.hypot(ax, ay, az) || 1
    qx = (ax / len) * s
    qy = (ay / len) * s
    qz = (az / len) * s
    qw = Math.cos(half)
  } else {
    return p
  }
  // v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + qw * v)
  const [vx, vy, vz] = p
  const cx1 = qy * vz - qz * vy + qw * vx
  const cy1 = qz * vx - qx * vz + qw * vy
  const cz1 = qx * vy - qy * vx + qw * vz
  return [
    vx + 2 * (qy * cz1 - qz * cy1),
    vy + 2 * (qz * cx1 - qx * cz1),
    vz + 2 * (qx * cy1 - qy * cx1),
  ]
}

function applyCompositeTransform(p16, tf) {
  if (!tf) return p16
  let x = p16[0] / 16, y = p16[1] / 16, z = p16[2] / 16
  if (Array.isArray(tf) && tf.length === 16) {
    // Minecraft JSON 4x4 row-major matrix in block units
    const nx = tf[0] * x + tf[1] * y + tf[2] * z + tf[3]
    const ny = tf[4] * x + tf[5] * y + tf[6] * z + tf[7]
    const nz = tf[8] * x + tf[9] * y + tf[10] * z + tf[11]
    return [nx * 16, ny * 16, nz * 16]
  }
  // Decomposed Minecraft Transformation: T * L * S * R
  let v = [x, y, z]
  if (tf.right_rotation) v = applyQuat(v, tf.right_rotation)
  if (Array.isArray(tf.scale)) {
    v = [v[0] * (tf.scale[0] ?? 1), v[1] * (tf.scale[1] ?? 1), v[2] * (tf.scale[2] ?? 1)]
  }
  if (tf.left_rotation) v = applyQuat(v, tf.left_rotation)
  if (Array.isArray(tf.translation)) {
    v = [v[0] + (tf.translation[0] ?? 0), v[1] + (tf.translation[1] ?? 0), v[2] + (tf.translation[2] ?? 0)]
  }
  return [v[0] * 16, v[1] * 16, v[2] * 16]
}

function applyGuiTransform(p, gui) {
  const rot = gui?.rotation ?? [30, 225, 0]
  const trans = gui?.translation ?? [0, 0, 0]
  const sc = gui?.scale ?? [0.625, 0.625, 0.625]
  // 1. Center around (8,8,8) and apply scale
  let x = (p[0] - 8) * (sc[0] ?? 0.625)
  let y = (p[1] - 8) * (sc[1] ?? 0.625)
  let z = (p[2] - 8) * (sc[2] ?? 0.625)
  // 2. Apply Z, then Y, then X rotations (matches Mojang PoseStack: Rx * Ry * Rz)
  const rz = (rot[2] ?? 0) * DEG
  if (rz) {
    const cz = Math.cos(rz), sz = Math.sin(rz)
    const nx = x * cz - y * sz
    const ny = x * sz + y * cz
    x = nx; y = ny
  }
  const ry = (rot[1] ?? 225) * DEG
  if (ry) {
    const cy = Math.cos(ry), sy = Math.sin(ry)
    const nx = x * cy + z * sy
    const nz = -x * sy + z * cy
    x = nx; z = nz
  }
  const rx = (rot[0] ?? 30) * DEG
  if (rx) {
    const cx = Math.cos(rx), sx = Math.sin(rx)
    const ny = y * cx - z * sx
    const nz = y * sx + z * cx
    y = ny; z = nz
  }
  // 3. Apply translation (in 1/16 block units)
  x += trans[0] ?? 0
  y += trans[1] ?? 0
  z += trans[2] ?? 0
  return [x, y, z]
}

function buildFaceQuad(el, dir) {
  const [fx, fy, fz] = el.from
  const [tx, ty, tz] = el.to
  const f = el.faces[dir]
  let verts
  let defUv
  switch (dir) {
    case 'up':
      verts = [[fx, ty, fz], [fx, ty, tz], [tx, ty, tz], [tx, ty, fz]]
      defUv = [fx, fz, tx, tz]
      break
    case 'down':
      verts = [[fx, fy, tz], [fx, fy, fz], [tx, fy, fz], [tx, fy, tz]]
      defUv = [fx, 16 - tz, tx, 16 - fz]
      break
    case 'north':
      verts = [[tx, ty, fz], [tx, fy, fz], [fx, fy, fz], [fx, ty, fz]]
      defUv = [16 - tx, 16 - ty, 16 - fx, 16 - fy]
      break
    case 'south':
      verts = [[fx, ty, tz], [fx, fy, tz], [tx, fy, tz], [tx, ty, tz]]
      defUv = [fx, 16 - ty, tx, 16 - fy]
      break
    case 'west':
      verts = [[fx, ty, fz], [fx, fy, fz], [fx, fy, tz], [fx, ty, tz]]
      defUv = [fz, 16 - ty, tz, 16 - fy]
      break
    case 'east':
      verts = [[tx, ty, tz], [tx, fy, tz], [tx, fy, fz], [tx, ty, fz]]
      defUv = [16 - tz, 16 - ty, 16 - fz, 16 - fy]
      break
    default:
      return null
  }
  const [u0, v0, u1, v1] = f.uv ?? defUv
  let uvs = [[u0, v0], [u0, v1], [u1, v1], [u1, v0]]
  const steps = ((((f.rotation ?? 0) / 90) | 0) % 4 + 4) % 4
  if (steps) {
    // Rotate UVs clockwise by 90 * steps
    const rotUvs = new Array(4)
    for (let i = 0; i < 4; i++) rotUvs[i] = uvs[(i + 4 - steps) % 4]
    uvs = rotUvs
  }
  return { verts, uvs, face: f }
}

function sampleTexture(tex, u16, v16) {
  const frameH = Math.min(tex.width, tex.height)
  const w = tex.width
  const h = frameH
  let px = Math.floor((u16 / 16) * w)
  let py = Math.floor((v16 / 16) * h)
  if (px < 0) px = 0
  else if (px >= w) px = w - 1
  if (py < 0) py = 0
  else if (py >= h) py = h - 1
  const idx = (py * w + px) * 4
  return [tex.rgba[idx], tex.rgba[idx + 1], tex.rgba[idx + 2], tex.rgba[idx + 3]]
}

function hasTransparency(tex) {
  const count = tex.width * Math.min(tex.width, tex.height)
  for (let i = 3; i < count * 4; i += 4) {
    const a = tex.rgba[i]
    if (a > 0 && a < 250) return true
  }
  return false
}

function isTopLeftEdge(a, b) {
  // Screen space (+X right, +Y down) with positive signed area (clockwise winding):
  // top edge goes left->right (dy===0, dx>0); left edge goes bottom->top (dy<0).
  const dy = b.sy - a.sy
  return dy < 0 || (dy === 0 && b.sx > a.sx)
}

function rasterizeTriangle(buf, zbuf, size, a, b, c, tex, shade, tint, translucent) {
  let v0 = a, v1 = b, v2 = c
  let area = (v1.sx - v0.sx) * (v2.sy - v0.sy) - (v2.sx - v0.sx) * (v1.sy - v0.sy)
  if (Math.abs(area) < 1e-6) return
  if (area < 0) {
    const tmp = v1; v1 = v2; v2 = tmp
    area = -area
  }

  const minX = Math.max(0, Math.floor(Math.min(v0.sx, v1.sx, v2.sx)))
  const maxX = Math.min(size - 1, Math.ceil(Math.max(v0.sx, v1.sx, v2.sx)))
  const minY = Math.max(0, Math.floor(Math.min(v0.sy, v1.sy, v2.sy)))
  const maxY = Math.min(size - 1, Math.ceil(Math.max(v0.sy, v1.sy, v2.sy)))
  const invArea = 1 / area
  const tr = tint ? tint[0] / 255 : 1
  const tg = tint ? tint[1] / 255 : 1
  const tb = tint ? tint[2] / 255 : 1

  // Half-open top-left tie-breaking eliminates shared diagonal double-blending
  const tl0 = isTopLeftEdge(v1, v2)
  const tl1 = isTopLeftEdge(v2, v0)
  const tl2 = isTopLeftEdge(v0, v1)

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      const e0 = (v2.sx - v1.sx) * (py - v1.sy) - (v2.sy - v1.sy) * (px - v1.sx)
      const e1 = (v0.sx - v2.sx) * (py - v2.sy) - (v0.sy - v2.sy) * (px - v2.sx)
      const e2 = (v1.sx - v0.sx) * (py - v0.sy) - (v1.sy - v0.sy) * (px - v0.sx)
      if (e0 < 0 || (e0 === 0 && !tl0)) continue
      if (e1 < 0 || (e1 === 0 && !tl1)) continue
      if (e2 < 0 || (e2 === 0 && !tl2)) continue

      const w0 = e0 * invArea
      const w1 = e1 * invArea
      const w2 = 1 - w0 - w1

      const z = w0 * v0.z + w1 * v1.z + w2 * v2.z
      const pIdx = y * size + x
      if (z < zbuf[pIdx] - 1e-4) continue

      const u = w0 * v0.u + w1 * v1.u + w2 * v2.u
      const v = w0 * v0.v + w1 * v1.v + w2 * v2.v
      const [r0, g0, b0, a0] = sampleTexture(tex, u, v)
      if (!translucent) {
        if (a0 < 128) continue
        zbuf[pIdx] = z
        const cIdx = pIdx * 4
        buf[cIdx] = Math.min(255, Math.round(r0 * tr * shade))
        buf[cIdx + 1] = Math.min(255, Math.round(g0 * tg * shade))
        buf[cIdx + 2] = Math.min(255, Math.round(b0 * tb * shade))
        buf[cIdx + 3] = 255
      } else {
        if (a0 < 8) continue
        const sa = a0 / 255
        const sr = Math.min(255, r0 * tr * shade)
        const sg = Math.min(255, g0 * tg * shade)
        const sb = Math.min(255, b0 * tb * shade)
        const cIdx = pIdx * 4
        const da = buf[cIdx + 3] / 255
        const outA = sa + da * (1 - sa)
        if (outA > 1e-4) {
          buf[cIdx] = Math.min(255, Math.round((sr * sa + buf[cIdx] * da * (1 - sa)) / outA))
          buf[cIdx + 1] = Math.min(255, Math.round((sg * sa + buf[cIdx + 1] * da * (1 - sa)) / outA))
          buf[cIdx + 2] = Math.min(255, Math.round((sb * sa + buf[cIdx + 2] * da * (1 - sa)) / outA))
          buf[cIdx + 3] = Math.min(255, Math.round(outA * 255))
        }
      }
    }
  }
}

/**
 * Render a 2D sprite texture (e.g., door, sign, lever, redstone, rail) crisp upscaled to size x size PNG.
 */
export function renderSpriteIconPng(tex, { size = 48, tint = null } = {}) {
  const out = new Uint8Array(size * size * 4)
  const srcW = tex.width
  const srcH = Math.min(tex.width, tex.height)
  const tr = tint ? tint[0] / 255 : 1
  const tg = tint ? tint[1] / 255 : 1
  const tb = tint ? tint[2] / 255 : 1
  for (let y = 0; y < size; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y / size) * srcH))
    for (let x = 0; x < size; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x / size) * srcW))
      const sIdx = (sy * srcW + sx) * 4
      const dIdx = (y * size + x) * 4
      out[dIdx] = Math.min(255, Math.round(tex.rgba[sIdx] * tr))
      out[dIdx + 1] = Math.min(255, Math.round(tex.rgba[sIdx + 1] * tg))
      out[dIdx + 2] = Math.min(255, Math.round(tex.rgba[sIdx + 2] * tb))
      out[dIdx + 3] = tex.rgba[sIdx + 3]
    }
  }
  return encodePngRgba(size, size, out)
}

/**
 * Render a 3D Minecraft block/item model into an isometric GUI PNG icon.
 * @param {{ elements: Array, displayGui?: object, tint?: number[]|null }} model
 * @param {(relPath: string) => { width: number, height: number, rgba: Uint8Array } | null} getTexture
 * @param {{ size?: number }} [opts]
 * @returns {Buffer | null}
 */
export function render3DModelIconPng(model, getTexture, { size = 48 } = {}) {
  const elements = model?.elements ?? []
  if (!elements.length) return null
  const gui = model.displayGui ?? { rotation: [30, 225, 0], translation: [0, 0, 0], scale: [0.625, 0.625, 0.625] }
  const blockTint = model.tint ?? null

  const opaqueTris = []
  const transTris = []
  const texMeta = new Map()

  for (const el of elements) {
    if (!el?.from || !el?.to || !el?.faces) continue
    const thin = el.from[0] === el.to[0] || el.from[1] === el.to[1] || el.from[2] === el.to[2]
    for (const dir of Object.keys(el.faces)) {
      const quad = buildFaceQuad(el, dir)
      if (!quad || !quad.face?.texture) continue
      const texName = quad.face.texture
      let cached = texMeta.get(texName)
      if (cached === undefined) {
        const tex = getTexture(texName)
        cached = tex ? { tex, translucent: hasTransparency(tex) } : null
        texMeta.set(texName, cached)
      }
      if (!cached) continue

      const pts = quad.verts.map((v, i) => {
        let p = v
        if (el.rotation && el.rotation.angle) {
          p = rotateAxis(p, el.rotation.origin ?? [8, 8, 8], el.rotation.axis, el.rotation.angle, el.rotation.rescale)
        }
        if (el.compositeTransform) {
          p = applyCompositeTransform(p, el.compositeTransform)
        }
        p = applyGuiTransform(p, gui)
        return {
          x: p[0], y: p[1], z: p[2],
          sx: (p[0] / 16 + 0.5) * size,
          sy: (0.5 - p[1] / 16) * size,
          u: quad.uvs[i][0],
          v: quad.uvs[i][1],
        }
      })

      // Compute transformed normal in screen space
      const ax = pts[1].x - pts[0].x, ay = pts[1].y - pts[0].y, az = pts[1].z - pts[0].z
      const bx = pts[2].x - pts[0].x, by = pts[2].y - pts[0].y, bz = pts[2].z - pts[0].z
      let nx = ay * bz - az * by
      let ny = az * bx - ax * bz
      let nz = ax * by - ay * bx
      const nLen = Math.hypot(nx, ny, nz)
      if (nLen < 1e-6) continue
      nx /= nLen; ny /= nLen; nz /= nLen
      if (nz <= 0 && !thin) continue
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz }

      // Minecraft GUI directional lighting: bright top, medium right, shaded left
      let shade = 0.72 + ny * 0.28 + nx * 0.14
      if (ny > 0.7) shade = 1.0
      else if (ny < -0.7) shade = 0.52
      shade = Math.max(0.5, Math.min(1.0, shade))

      const useTint = (quad.face.tintindex !== undefined && quad.face.tintindex !== null && quad.face.tintindex >= 0)
        ? blockTint
        : Array.isArray(quad.face.tint)
          ? quad.face.tint.map((v) => Math.round(v <= 1 ? v * 255 : v))
          : null
      const target = cached.translucent ? transTris : opaqueTris
      const avgZ = (pts[0].z + pts[1].z + pts[2].z + pts[3].z) * 0.25
      target.push({ v0: pts[0], v1: pts[1], v2: pts[2], tex: cached.tex, shade, tint: useTint, avgZ })
      target.push({ v0: pts[0], v1: pts[2], v2: pts[3], tex: cached.tex, shade, tint: useTint, avgZ })
    }
  }

  if (!opaqueTris.length && !transTris.length) return null

  const buf = new Uint8Array(size * size * 4)
  const zbuf = new Float32Array(size * size)
  zbuf.fill(-1e9)

  for (const t of opaqueTris) {
    rasterizeTriangle(buf, zbuf, size, t.v0, t.v1, t.v2, t.tex, t.shade, t.tint, false)
  }
  if (transTris.length) {
    transTris.sort((a, b) => a.avgZ - b.avgZ)
    for (const t of transTris) {
      rasterizeTriangle(buf, zbuf, size, t.v0, t.v1, t.v2, t.tex, t.shade, t.tint, true)
    }
  }

  return encodePngRgba(size, size, buf)
}

// Entity UVs are in atlas pixels. Both renderers consume 0..16 coordinates.
export function entityBox(texture, from, to, [atlasWidth, atlasHeight], u, v, inverted = false) {
  const [width, height, depth] = to.map((value, i) => value - from[i])
  const faces = {}
  function face(dir, x, y, w, h) {
    faces[dir] = { texture, uv: [x * 16 / atlasWidth, y * 16 / atlasHeight,
      (x + w) * 16 / atlasWidth, (y + h) * 16 / atlasHeight] }
  }
  if (inverted) {
    // Chest parts use positive Y upwards and face +Z before the half-turn to north.
    face('up', u + depth + 2 * width, v + depth, -width, -depth)
    face('down', u + depth + width, v + depth, -width, -depth)
    u += 2 * (width + depth)
    v += depth + height
    face('north', u, v, -width, -height)
    face('west', u - width, v, -depth, -height)
    face('south', u - width - depth, v, -width, -height)
    face('east', u - 2 * width - depth, v, -depth, -height)
  } else {
    face('up', u + depth, v, width, depth)
    face('down', u + depth + width, v, width, depth)
    v += depth
    face('west', u, v, depth, height)
    face('north', u + depth, v, width, height)
    face('east', u + depth + width, v, depth, height)
    face('south', u + 2 * depth + width, v, width, height)
  }
  return { from, to, faces }
}

function chestModel(id, hasTex, type) {
  const copper = id.match(/^(?:waxed_)?(?:(exposed|weathered|oxidized)_)?copper_chest$/)
  const name = copper ? 'copper' + (copper[1] ? '_' + copper[1] : '')
    : ({ chest: 'normal', trapped_chest: 'trapped', ender_chest: 'ender' })[id]
  if (typeof name !== 'string') return null
  const base = 'entity/chest/' + name
  const left = type === 'left' && name !== 'ender'
  const right = type === 'right' && name !== 'ender'
  const half = left || right
  const split = half && hasTex(base + '_' + type)
  const legacy = half && !split && hasTex(base + '_double')
  const oldLayout = legacy || (!half && hasTex(base + '_double') && !hasTex(base + '_left'))
  const texture = split ? base + '_' + type : legacy ? base + '_double' : base
  const elements = []
  function part(bottom, height, v, latch = false) {
    const inset = latch ? 7 : 1
    const start = right ? 0 : latch && left ? 15 : inset
    const end = left ? 16 : latch && right ? 1 : 16 - inset
    const width = legacy ? 2 * (end - start) : 16 - 2 * inset
    const from = [start, bottom, latch ? 0 : 1]
    const to = [split ? end : start + width, bottom + height, latch ? 1 : 15]
    const el = entityBox(texture, from, to, [legacy ? 128 : 64, 64], 0, v, !oldLayout)
    if (legacy) {
      for (const dir of ['north', 'south', 'up', 'down']) {
        const uv = el.faces[dir].uv
        const second = dir === 'north' ? left : right
        uv[second ? 0 : 2] = (uv[0] + uv[2]) / 2
      }
    }
    to[0] = end
    if (half) delete el.faces[left ? 'east' : 'west']
    elements.push(el)
  }
  part(0, 10, 19)
  part(9, 5, 0)
  part(7, 4, 0, true)
  // Clip the covered top row of the body to avoid coplanar flicker under the lid.
  const [body, lid] = elements
  body.to[1] = 9
  delete body.faces.up
  delete lid.faces.down
  for (const face of Object.values(body.faces)) {
    if (face !== body.faces.down) face.uv[1] += oldLayout ? 0.25 : -0.25
  }
  return { kind: '3d', elements }
}

const dyeColors = {
  white: 0xf9fffe, orange: 0xf9801d, magenta: 0xc74ebd, light_blue: 0x3ab3da,
  yellow: 0xfed83d, lime: 0x80c71f, pink: 0xf38baa, gray: 0x474f52,
  light_gray: 0x9d9d97, cyan: 0x169c9c, purple: 0x8932b8, blue: 0x3c44aa,
  brown: 0x835432, green: 0x5e7c16, red: 0xb02e26, black: 0x1d1d21
}

function bannerModel(id, hasTex) {
  const wall = id.endsWith('_wall_banner')
  const color = dyeColors[id.replace(/(_wall)?_banner$/, '')]
  if (!Number.isInteger(color)) return null
  const wood = ['entity/banner/banner_base', 'entity/banner_base', 'entity/banner/base'].find(hasTex)
  if (!wood) return null
  const cloth = hasTex('entity/banner/base') ? 'entity/banner/base' : wood
  const tint = [16, 8, 0].map(shift => ((color >> shift) & 255) / 255)
  // Bake the banner renderer's 2/3 scale after computing UVs in model pixels.
  const elements = []
  function add(texture, from, to, u, v) {
    const element = entityBox(texture, from, to, [64, 64], u, v)
    const place = ([x, y, z]) => [8 + x * 2 / 3, y * 2 / 3, 8 + z * 2 / 3]
    element.from = place(from)
    element.to = place(to)
    elements.push(element)
    return element
  }
  const top = wall ? 20.5 : 44
  const z = wall ? 10.5 : 0
  if (!wall) add(wood, [-1, 0, -1], [1, 42, 1], 44, 0)
  add(wood, [-10, top - 2, z - 1], [10, top, z + 1], 0, 42)
  const flag = add(cloth, [-10, top - 40, z - 2], [10, top, z - 1], 0, 0)
  for (const face of Object.values(flag.faces)) face.tint = tint
  return { kind: '3d', elements }
}

function skullModel(id, hasTex) {
  const type = id.replace(/(_wall)?_(head|skull)$/, '')
  const path = {
    skeleton: 'skeleton/skeleton', wither_skeleton: 'skeleton/wither_skeleton',
    creeper: 'creeper/creeper', zombie: 'zombie/zombie', player: 'player/wide/steve',
    piglin: 'piglin/piglin', dragon: 'enderdragon/dragon'
  }[type]
  if (typeof path !== 'string') return null
  const texture = ['entity/' + path, ...(type === 'player' ? ['entity/steve'] : [])].find(hasTex)
  if (!texture) return null
  const wall = id.includes('_wall_')
  const y = wall ? 4 : 0
  const z = wall ? 8 : 4
  if (type === 'dragon') {
    // DragonHeadModel builds its UVs before applying the head's local scale.
    function dragon(from, to, u, v) {
      const element = entityBox(texture, from, to, [256, 256], u, v)
      const place = ([x, h, d]) => [8 + x * 0.75, y + (h + 8) * 0.75, z + 4 + d * 0.75]
      element.from = place(from)
      element.to = place(to)
      return element
    }
    const elements = [dragon([-8, -8, -10], [8, 8, 6], 112, 30),
      dragon([-6, -4, -24], [6, 1, -8], 176, 44), dragon([-6, -8, -24], [6, -4, -8], 176, 65)]
    for (const x of [-5, 3]) {
      elements.push(dragon([x, 8, -4], [x + 2, 12, 2], 0, 0),
        dragon([x, 1, -22], [x + 2, 3, -18], 112, 0))
    }
    return { kind: '3d', elements }
  }
  if (type === 'piglin') {
    const pig = (from, to, u, v) => entityBox(texture, from, to, [64, 64], u, v)
    const elements = [pig([3, y, z], [13, y + 8, z + 8], 0, 0),
      pig([6, y, z - 1], [10, y + 4, z], 31, 1), pig([10, y, z - 1], [11, y + 2, z], 2, 4),
      pig([5, y, z - 1], [6, y + 2, z], 2, 0)]
    for (const left of [true, false]) {
      const x = left ? 12.5 : 2.5
      const ear = pig([x, y + 1, z + 2], [x + 1, y + 6, z + 6], left ? 51 : 39, 6)
      ear.rotation = { axis: 'z', angle: left ? 30 : -30, origin: [left ? x : x + 1, y + 6, z + 4] }
      elements.push(ear)
    }
    return { kind: '3d', elements }
  }
  const size = ['player', 'zombie'].includes(type) ? [64, 64] : [64, 32]
  const elements = [entityBox(texture, [4, y, z], [12, y + 8, z + 8], size, 0, 0)]
  if (type === 'player') {
    const hat = entityBox(texture, [4, y, z], [12, y + 8, z + 8], size, 32, 0)
    hat.from = hat.from.map(v => v - 0.25)
    hat.to = hat.to.map(v => v + 0.25)
    elements.push(hat)
  }
  return { kind: '3d', elements }
}

function bedModel(id, hasTex, head) {
  const texture = 'entity/bed/' + id.slice(0, -4)
  if (!hasTex(texture)) return null
  const size = [64, 64]
  const body = entityBox(texture, [0, 0, 0], [16, 16, 6], size, 0, head ? 0 : 22)
  const { north, south, up, down } = body.faces
  Object.assign(body.faces, { up: north, down: south, north: up, south: down })
  for (const side of ['east', 'west']) body.faces[side].rotation = side === 'east' ? 90 : 270
  body.from = [0, 3, 0]
  body.to = [16, 9, 16]
  const z = head ? 0 : 13
  return { kind: '3d', elements: [body,
    entityBox(texture, [0, 0, z], [3, 3, z + 3], size, 50, head ? 6 : 18),
    entityBox(texture, [13, 0, z], [16, 3, z + 3], size, 50, head ? 0 : 12)] }
}

export function buildSpecialEntityModel(blockId, hasTex, properties = {}) {
  const id = String(blockId ?? '').replace(/^minecraft:/, '')
  if (id.endsWith('_banner')) return bannerModel(id, hasTex)
  if (id.endsWith('_head') || id.endsWith('_skull')) return skullModel(id, hasTex)
  if (id.endsWith('_bed')) return bedModel(id, hasTex, properties.part === 'head')
  const chest = chestModel(id, hasTex, properties.type)
  if (chest) return chest

  if (id === 'conduit' && hasTex('entity/conduit/base')) {
    return { kind: '3d', elements: [entityBox('entity/conduit/base', [5, 5, 5], [11, 11, 11], [32, 16], 0, 0)] }
  }
  if (id === 'shulker_box' || id.endsWith('_shulker_box')) {
    const color = id === 'shulker_box' ? '' : '_' + id.slice(0, -12)
    const texture = 'entity/shulker/shulker' + color
    if (!hasTex(texture)) return null
    const lid = entityBox(texture, [0, 4, 0], [16, 16, 16], [64, 64], 0, 0)
    const base = entityBox(texture, [0, 0, 0], [16, 8, 16], [64, 64], 0, 28)
    // The two transparent bands interlock. Recess the base to avoid depth ties.
    base.from = [0.001, 0, 0.001]
    base.to = [15.999, 8, 15.999]
    delete lid.faces.down
    delete base.faces.up
    return { kind: '3d', elements: [base, lid] }
  }

  // Decorated pot
  if (id === 'decorated_pot') {
    const sideTex = hasTex('entity/decorated_pot/decorated_pot_side')
      ? 'entity/decorated_pot/decorated_pot_side'
      : (hasTex('block/terracotta') ? 'block/terracotta' : null)
    if (!sideTex) return null
    const atlas = 'entity/decorated_pot/decorated_pot_base'
    const baseTex = hasTex(atlas) ? atlas : sideTex
    const body = entityBox(sideTex, [1, 0, 1], [15, 13, 15], [16, 16], 0, 0)
    for (const dir of ['north', 'south', 'east', 'west']) body.faces[dir].uv = [1, 1, 15, 14]
    body.faces.up = { texture: baseTex, uv: [0, 6.5, 7, 13.5] }
    body.faces.down = { texture: baseTex, uv: [7, 6.5, 14, 13.5] }
    const neck = entityBox(baseTex, [5, 13, 5], [11, 14, 11], [32, 32], 0, 5)
    const rim = entityBox(baseTex, [4, 14, 4], [12, 16, 12], [32, 32], 0, 0)
    delete neck.faces.up
    delete neck.faces.down
    return { kind: '3d', elements: [body, neck, rim] }
  }

  return null
}
