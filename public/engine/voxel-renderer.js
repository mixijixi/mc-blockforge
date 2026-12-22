import { MAX_SIDE } from '../modules/limits.js';
/**
 * BlockForge Studio — True Minecraft WebGL2 3D Model & Real Mojang Texture Engine (Phase 3)
 * Built by Antigravity (Supervisor / Core Graphics Lead)
 *
 * Renders genuine Minecraft client `.jar` / Resource Pack PNG textures and authentic
 * non-cubic JSON block models (`from`/`to` elements, element rotations, blockstate
 * `rotX`/`rotY` rotations, per-face UVs, biome/redstone `tint`, cutout & translucent passes).
 * Automatically falls back to procedural textures if no local Minecraft JAR is configured.
 */

import { computeFluidSurface, getFluidType, isFluidBlock, isWaterlogged } from '../modules/fluid-sim.js';
import { normalizeHexColor, pickContrastColor } from '../modules/highlight-colors.js';

/** 未高亮顶点的高亮属性默认值（rgba 全 0 = 未高亮） */
const HL_NONE = [0, 0, 0, 0];

/** 将规范化 hex 转为 [r, g, b]（0..1），非法回退电光青 */
function hexRgb01(hex) {
  const norm = normalizeHexColor(hex, '#00e5ff');
  const n = parseInt(norm.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 选中实体 / 容器指示等高亮（保持旧版近白中性色） */
const ENTITY_HIGHLIGHT_RGBA = [0.95, 0.95, 0.95, 1.0];

function mat4Perspective(fovy, aspect, near, far) {
  const f = 1.0 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4LookAt(eye, center, up) {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4Invert(m) {
  const inv = new Float32Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (!det) return null;
  for (let i = 0; i < 16; i++) inv[i] /= det;
  return inv;
}

function unproject(ndcX, ndcY, ndcZ, invVP) {
  const x = invVP[0] * ndcX + invVP[4] * ndcY + invVP[8] * ndcZ + invVP[12];
  const y = invVP[1] * ndcX + invVP[5] * ndcY + invVP[9] * ndcZ + invVP[13];
  const z = invVP[2] * ndcX + invVP[6] * ndcY + invVP[10] * ndcZ + invVP[14];
  const w = invVP[3] * ndcX + invVP[7] * ndcY + invVP[11] * ndcZ + invVP[15] || 1;
  return [x / w, y / w, z / w];
}

function rotatePointAxis(p, origin, axis, angleDeg, rescale = false) {
  if (!angleDeg) return p;
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const scale = rescale ? 1 / Math.max(0.001, Math.abs(c)) : 1;
  const x = p[0] - origin[0];
  const y = p[1] - origin[1];
  const z = p[2] - origin[2];
  if (axis === 'x') return [origin[0] + x, origin[1] + (y * c - z * s) * scale, origin[2] + (y * s + z * c) * scale];
  if (axis === 'y') return [origin[0] + (x * c + z * s) * scale, origin[1] + y, origin[2] + (-x * s + z * c) * scale];
  return [origin[0] + (x * c - y * s) * scale, origin[1] + (x * s + y * c) * scale, origin[2] + z];
}

function rotateNormalAxis(n, axis, angleDeg) {
  if (!angleDeg) return n;
  return rotatePointAxis(n, [0, 0, 0], axis, angleDeg);
}

// Minecraft blockstate x/y rotations are clockwise looking down positive axes
function applyBlockstateRotation(pt, rotX, rotY) {
  let r = pt;
  if (rotX) r = rotatePointAxis(r, [0.5, 0.5, 0.5], 'x', -rotX);
  if (rotY) r = rotatePointAxis(r, [0.5, 0.5, 0.5], 'y', -rotY);
  return r;
}

function applyBlockstateNormal(n, rotX, rotY) {
  let r = n;
  if (rotX) r = rotateNormalAxis(r, 'x', -rotX);
  if (rotY) r = rotateNormalAxis(r, 'y', -rotY);
  return r;
}

function hexToRgb(hex) {
  const c = String(hex || '#808080').replace('#', '');
  const n = parseInt(c.length === 3 ? c.split('').map((v) => v + v).join('') : c.slice(0, 6), 16);
  if (Number.isNaN(n)) return [128, 140, 160];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hashColor(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  const r = 80 + ((h >>> 0) % 135), g = 80 + ((h >>> 8) % 135), b = 80 + ((h >>> 16) % 135);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function drawFallbackTile(ctx, ox, oy, hex) {
  const [r, g, b] = hexToRgb(hex);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const n = Math.round((Math.sin(x * 127.1 + y * 311.7) * 43758.5453 % 1 - 0.5) * 20);
      ctx.fillStyle = `rgb(${Math.min(255, Math.max(0, r + n))},${Math.min(255, Math.max(0, g + n))},${Math.min(255, Math.max(0, b + n))})`;
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  }
}

export function buildStateKey(block, properties) {
  const id = typeof block === 'string' && block.startsWith('minecraft:') ? block.slice(10) : String(block || 'stone');
  if (!properties || typeof properties !== 'object') return id;
  const keys = Object.keys(properties).sort();
  if (!keys.length) return id;
  return `${id}[${keys.map((k) => `${k}=${properties[k]}`).join(',')}]`;
}

// --- WebGL2 Shaders (with Per-Vertex Biome/Redstone Tint + Cutout + Per-Material Highlight Focus) ---
const VOXEL_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in float aAo;
layout(location = 4) in float aEmissive;
layout(location = 5) in vec4 aHighlight; // rgb = 该方块专属高亮对比色, a = 1.0 已高亮 / 0.0 未高亮
layout(location = 6) in vec3 aTint;

uniform mat4 uViewProj;
out vec3 vNormal;
out vec2 vUv;
out float vAo;
out float vEmissive;
out vec4 vHighlight;
out vec3 vTint;
out vec3 vWorldPos;

void main() {
  vNormal = aNormal;
  vUv = aUv;
  vAo = aAo;
  vEmissive = aEmissive;
  vHighlight = aHighlight;
  vTint = aTint;
  vWorldPos = aPos;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const VOXEL_FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec2 vUv;
in float vAo;
in float vEmissive;
in vec4 vHighlight;
in vec3 vTint;
in vec3 vWorldPos;

uniform sampler2D uAtlas;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uNightFactor;
uniform float uHighlightMode;
uniform float uAlphaCutoff;
uniform float uTime;
uniform float uFogStart;
uniform float uFogRange;

out vec4 fragColor;

void main() {
  vec4 tex = texture(uAtlas, vUv);
  if (tex.a < uAlphaCutoff) discard;

  vec3 baseCol = tex.rgb * vTint;
  vec3 n = normalize(vNormal);
  float diff = max(dot(n, normalize(uSunDir)), 0.0);
  float faceShade =
    n.y > 0.5 ? 1.0 :
    n.y < -0.5 ? 0.58 :
    abs(n.x) > 0.5 ? 0.80 : 0.88;

  vec3 dayLight = mix(vec3(0.50), vec3(1.03), diff * 0.65 + 0.35);
  vec3 nightLight = mix(vec3(0.24), vec3(0.70), diff * 0.55 + 0.25);
  vec3 lightCol = mix(dayLight, nightLight, uNightFactor) * faceShade * vAo;

  vec3 emissiveCol = baseCol * (1.16 + uNightFactor * 0.24);
  vec3 lit = mix(baseCol * lightCol, emissiveCol, vEmissive);

  if (uHighlightMode > 0.5) {
    if (vHighlight.a >= 0.5) {
      // 已高亮：使用该方块专属高饱和对比色，保留纹理明暗与面朝向立体感 + 呼吸脉冲 + Fresnel rim
      vec3 hlCol = vHighlight.rgb;
      float pulse = 0.5 + 0.5 * sin(uTime * 3.2);
      float lumaTex = clamp(dot(baseCol, vec3(0.299, 0.587, 0.114)), 0.18, 1.0);
      vec3 tintedHl = hlCol * (0.58 + 0.52 * lumaTex) * (0.72 + 0.28 * faceShade);
      vec3 viewDir = normalize(uCamPos - vWorldPos);
      float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 2.2);
      lit = mix(lit * 1.10, tintedHl, 0.56 + 0.16 * pulse) + hlCol * (0.14 * rim + 0.08 * pulse);
    } else {
      // 未高亮：去掉原发白糊眼的 dayMuted，改为干净的暗灰去饱和轮廓上下文
      float gray = dot(lit, vec3(0.299, 0.587, 0.114));
      vec3 muted = mix(vec3(gray), lit, 0.18);
      lit = muted * mix(0.28, 0.22, uNightFactor);
    }
  }

  float dist = length(vWorldPos - uCamPos);
  float fog = clamp((dist - uFogStart) / max(1.0, uFogRange), 0.0, 0.55);
  vec3 fogColor = mix(vec3(0.08), vec3(0.035), uNightFactor);
  lit = mix(lit, fogColor, fog);

  float outAlpha = uAlphaCutoff > 0.2 ? 1.0 : tex.a;
  fragColor = vec4(lit, outAlpha);
}
`;

const FLUID_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aLocalUv;
layout(location = 3) in vec2 aTileOrigin;
layout(location = 4) in vec2 aFlowDir;
layout(location = 5) in float aIsLava;
layout(location = 6) in vec4 aHighlight; // rgb = 流体专属高亮对比色, a = 1.0 已高亮 / 0.0 未高亮

uniform mat4 uViewProj;
out vec3 vNormal;
out vec2 vLocalUv;
out vec2 vTileOrigin;
out vec2 vFlowDir;
out float vIsLava;
out vec4 vHighlight;
out vec3 vWorldPos;

void main() {
  vNormal = aNormal;
  vLocalUv = aLocalUv;
  vTileOrigin = aTileOrigin;
  vFlowDir = aFlowDir;
  vIsLava = aIsLava;
  vHighlight = aHighlight;
  vWorldPos = aPos;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const FLUID_FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec2 vLocalUv;
in vec2 vTileOrigin;
in vec2 vFlowDir;
in float vIsLava;
in vec4 vHighlight;
in vec3 vWorldPos;

uniform sampler2D uAtlas;
uniform vec2 uTileSize;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uNightFactor;
uniform float uHighlightMode;
uniform float uTime;
uniform float uFogStart;
uniform float uFogRange;

out vec4 fragColor;

void main() {
  float speed = vIsLava > 0.5 ? 0.24 : 0.72;
  vec2 flow = vFlowDir;
  float flowMag = length(flow);
  vec2 animUv;
  if (flowMag > 0.001) {
    animUv = fract(vLocalUv - flow * (uTime * speed));
  } else {
    vec2 drift = vec2(sin(uTime * 0.65 + vWorldPos.z * 1.4), cos(uTime * 0.55 + vWorldPos.x * 1.4)) * 0.035;
    animUv = fract(vLocalUv + drift);
  }
  vec2 pad = uTileSize * 0.03;
  vec2 uv = vTileOrigin + pad + animUv * (uTileSize - pad * 2.0);
  vec4 tex = texture(uAtlas, uv);

  vec3 n = normalize(vNormal);
  vec3 viewDir = normalize(uCamPos - vWorldPos);
  float diff = max(dot(n, normalize(uSunDir)), 0.0);
  float wave = 0.5 + 0.5 * sin((vWorldPos.x * 3.1 + vWorldPos.z * 2.7) - uTime * (flowMag > 0.01 ? 4.2 : 1.9));
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 2.4);

  vec3 lit;
  float alpha;
  if (vIsLava > 0.5) {
    vec3 baseLava = tex.rgb * vec3(1.12, 0.96, 0.84);
    lit = baseLava * (1.14 + 0.14 * wave + uNightFactor * 0.22);
    alpha = 0.95;
  } else {
    vec3 tint = vec3(0.24, 0.50, 0.94);
    vec3 baseWater = tex.rgb * tint;
    vec3 dayLight = mix(vec3(0.56), vec3(1.08), diff * 0.65 + 0.35);
    vec3 nightLight = mix(vec3(0.26), vec3(0.72), diff * 0.55 + 0.25);
    vec3 lightCol = mix(dayLight, nightLight, uNightFactor);
    float spec = (0.08 + 0.10 * wave) * (flowMag > 0.01 ? 1.35 : 0.85) + fresnel * 0.22;
    lit = baseWater * lightCol + vec3(spec * (1.0 - uNightFactor * 0.45));
    alpha = clamp(0.68 + fresnel * 0.18 + (flowMag > 0.01 ? 0.05 : 0.0), 0.64, 0.88);
  }

  if (uHighlightMode > 0.5) {
    if (vHighlight.a >= 0.5) {
      // 已高亮流体：用专属对比色鲜明染色 + 呼吸脉冲 + 略提不透明度
      vec3 hlCol = vHighlight.rgb;
      float pulse = 0.5 + 0.5 * sin(uTime * 3.2);
      vec3 tintedHl = hlCol * (0.72 + 0.34 * wave) * (0.86 + 0.22 * fresnel);
      lit = mix(lit, tintedHl, 0.58 + 0.16 * pulse) + hlCol * (0.10 * pulse + 0.16 * fresnel);
      alpha = clamp(mix(alpha, 0.94, 0.72 + 0.18 * pulse), 0.0, 0.97);
    } else {
      // 未高亮流体：去饱和压暗，视觉让位给高亮材质
      float gray = dot(lit, vec3(0.299, 0.587, 0.114));
      lit = mix(vec3(gray), lit, 0.20) * mix(0.42, 0.32, uNightFactor);
      alpha *= 0.55;
    }
  }

  float dist = length(vWorldPos - uCamPos);
  float fog = clamp((dist - uFogStart) / max(1.0, uFogRange), 0.0, 0.55);
  vec3 fogColor = mix(vec3(0.08), vec3(0.035), uNightFactor);
  lit = mix(lit, fogColor, fog);

  fragColor = vec4(lit, alpha);
}
`;

const LINE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aColor;
uniform mat4 uViewProj;
out vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const LINE_FRAG = `#version 300 es
precision highp float;
in vec4 vColor;
uniform float uGridMode;
uniform float uNightFactor;
out vec4 fragColor;
void main() {
  if (uGridMode > 0.5) {
    vec3 col = vColor.rgb;
    float alpha = clamp(vColor.a * mix(1.55, 1.25, uNightFactor), 0.0, 1.0);
    fragColor = vec4(col, alpha);
  } else {
    fragColor = vColor;
  }
}
`;

// Canonical Minecraft Element face definitions in [x0,y0,z0]..[x1,y1,z1]
function getElementFaceGeom(faceName, from, to) {
  const x0 = from[0] / 16, y0 = from[1] / 16, z0 = from[2] / 16;
  const x1 = to[0] / 16, y1 = to[1] / 16, z1 = to[2] / 16;
  // Corners ordered [top-left, bottom-left, bottom-right, top-right] looking at the face from outside
  // corresponding to UV [(u0,v0), (u0,v1), (u1,v1), (u1,v0)] -> CCW triangles: [0,1,2, 0,2,3]
  switch (faceName) {
    case 'up':
      return {
        normal: [0, 1, 0],
        corners: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
        defaultUv: [from[0], from[2], to[0], to[2]],
        boundaryAxis: to[1] >= 16 ? [0, 1, 0] : null,
      };
    case 'down':
      return {
        normal: [0, -1, 0],
        corners: [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
        defaultUv: [from[0], 16 - to[2], to[0], 16 - from[2]],
        boundaryAxis: from[1] <= 0 ? [0, -1, 0] : null,
      };
    case 'north': // -Z
      return {
        normal: [0, 0, -1],
        corners: [[x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0]],
        defaultUv: [16 - to[0], 16 - to[1], 16 - from[0], 16 - from[1]],
        boundaryAxis: from[2] <= 0 ? [0, 0, -1] : null,
      };
    case 'south': // +Z
      return {
        normal: [0, 0, 1],
        corners: [[x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]],
        defaultUv: [from[0], 16 - to[1], to[0], 16 - from[1]],
        boundaryAxis: to[2] >= 16 ? [0, 0, 1] : null,
      };
    case 'east': // +X
      return {
        normal: [1, 0, 0],
        corners: [[x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0]],
        defaultUv: [16 - to[2], 16 - to[1], 16 - from[2], 16 - from[1]],
        boundaryAxis: to[0] >= 16 ? [1, 0, 0] : null,
      };
    case 'west': // -X
      return {
        normal: [-1, 0, 0],
        corners: [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
        defaultUv: [from[2], 16 - to[1], to[2], 16 - from[1]],
        boundaryAxis: from[0] <= 0 ? [-1, 0, 0] : null,
      };
    default:
      return null;
  }
}

function getFaceUvs(uvRaw, faceRot = 0) {
  const [u0, v0, u1, v1] = uvRaw;
  // Base order matches corners: [TL, BL, BR, TR]
  const base = [
    [u0 / 16, v0 / 16],
    [u0 / 16, v1 / 16],
    [u1 / 16, v1 / 16],
    [u1 / 16, v0 / 16],
  ];
  const steps = ((Math.round((faceRot || 0) / 90) % 4) + 4) % 4;
  if (steps === 0) return base;
  // Clockwise UV rotation by steps * 90 deg
  return [
    base[(4 - steps) % 4],
    base[(5 - steps) % 4],
    base[(6 - steps) % 4],
    base[(7 - steps) % 4],
  ];
}

const FULL_CUBE_AO_AXES = {
  '0,1,0': [[[-1, 1, 0], [0, 1, -1]], [[-1, 1, 0], [0, 1, 1]], [[1, 1, 0], [0, 1, 1]], [[1, 1, 0], [0, 1, -1]]],
  '0,-1,0': [[[-1, -1, 0], [0, -1, 1]], [[-1, -1, 0], [0, -1, -1]], [[1, -1, 0], [0, -1, -1]], [[1, -1, 0], [0, -1, 1]]],
  '0,0,-1': [[[1, 0, -1], [0, 1, -1]], [[1, 0, -1], [0, -1, -1]], [[-1, 0, -1], [0, -1, -1]], [[-1, 0, -1], [0, 1, -1]]],
  '0,0,1': [[[-1, 0, 1], [0, 1, 1]], [[-1, 0, 1], [0, -1, 1]], [[1, 0, 1], [0, -1, 1]], [[1, 0, 1], [0, 1, 1]]],
  '1,0,0': [[[1, 0, 1], [1, 1, 0]], [[1, 0, 1], [1, -1, 0]], [[1, 0, -1], [1, -1, 0]], [[1, 0, -1], [1, 1, 0]]],
  '-1,0,0': [[[-1, 0, -1], [-1, 1, 0]], [[-1, 0, -1], [-1, -1, 0]], [[-1, 0, 1], [-1, -1, 0]], [[-1, 0, 1], [-1, 1, 0]]],
};
const AO_CURVE = [1.0, 0.85, 0.70, 0.54];

function cloneProps(props) {
  if (!props || typeof props !== 'object') return undefined;
  return Object.keys(props).length ? { ...props } : undefined;
}

function propsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function transformVector(matrix, [x, y, z], translation = 0) {
  return [
    matrix[0]*x + matrix[1]*y + matrix[2]*z + matrix[3]*translation,
    matrix[4]*x + matrix[5]*y + matrix[6]*z + matrix[7]*translation,
    matrix[8]*x + matrix[9]*y + matrix[10]*z + matrix[11]*translation,
  ];
}

// Inverse transpose up to a positive scalar. Cofactors also handle flattened displays.
function normalMatrix([a,b,c,, d,e,f,, g,h,i]) {
  const cofactors = [
    e*i-f*h, f*g-d*i, d*h-e*g, 0,
    c*h-b*i, a*i-c*g, b*g-a*h, 0,
    b*f-c*e, c*d-a*f, a*e-b*d, 0,
  ];
  const det = a*cofactors[0] + b*cofactors[1] + c*cofactors[2];
  return det < 0 ? cofactors.map(v => -v) : cofactors;
}

export class VoxelWorldEngine {
  constructor(canvas, blocks, {
    onChange,
    onPickBlock,
    onHoverChange,
    onSelectEntity,
    onPlaceEntity,
    onBreakEntity,
    onInspectBlock,
  } = {}) {
    this.canvas = canvas;
    this.blocks = blocks;
    this.blockMap = Object.fromEntries(blocks.map((b) => [b.id, b]));
    this.onChange = onChange;
    this.onPickBlock = onPickBlock;
    this.onHoverChange = onHoverChange;
    this.onSelectEntity = onSelectEntity;
    this.onPlaceEntity = onPlaceEntity;
    this.onBreakEntity = onBreakEntity;
    this.onInspectBlock = onInspectBlock;

    this.voxels = new Map();
    this.entities = [];
    this.tileEntities = [];
    this.tileEntityMap = new Map();
    this.selectedEntityType = null;
    this.selectedEntityIndex = -1;
    this.selectedBlockPos = null;
    this.hasAnimatedFluid = false;
    this.undoStack = [];
    this.redoStack = [];

    this.selectedBlock = 'stone_bricks';
    this.tool = 'place';
    this.mirrorX = false;
    this.mirrorZ = false;
    this.maxLayerY = null;
    /** @type {Map<string, string>} 多材质独立高亮：blockId → 规范化高亮 hex（按插入顺序） */
    this.highlights = new Map();
    this.nightMode = false;
    this.autoRotate = false;
    this.sandbox = { x: 32, y: 32, z: 32 };
    this.showSandboxFrame = true;

    // Resolved real Minecraft block models keyed by stateKey ("block[k=v,...]")
    this.modelCache = new Map();
    // Resolved real Minecraft entity/mob models keyed by entity visual key
    this.entityModelCache = new Map();
    // Dynamic shelf atlas rects keyed by texture path ("block/stone_bricks", "entity/villager/villager", etc.)
    this.texRectMap = new Map();
    this.texSlotMap = this.texRectMap;
    this.texLoading = new Set();
    this.assetEpoch = 0;

    this.camera = { target: [0.5, 4.0, 0.5], yaw: Math.PI * 0.25, pitch: 0.48, distance: 26 };
    this.cameraAnim = null;
    this.zoomTargetDistance = null;
    this.nightBlend = 0;
    this.hover = null;
    this.pointer = { down: false, button: 0, sx: 0, sy: 0, lx: 0, ly: 0, dragged: false };
    this.meshDirty = true;
    this.needsRender = true;
    this.contextLost = false;
    this.opaqueCount = 0;
    this.cutoutCount = 0;
    this.transCount = 0;
    this.eyeCount = 0;
    this.fluidCount = 0;
    this.gridCount = 0;
    this.lastInvVP = null;
    this.disposed = false;
    this.rafId = null;
    this.startTime = performance.now();

    this._initGL();
    this._initAtlas();
    this._buildGridMesh();
    this._bindInput();
    this.resize();
    this.start();
  }

  _key(x, y, z) { return `${x},${y},${z}`; }
  /**
   * 规范化方块短 ID：与 `blocks.js` 的 `normalizeBlockId` 行为对齐
   *   - 非字符串 / 空串 / 纯空白 → `'stone'`
   *   - `'minecraft:'` 仅前缀无内容 → `'stone'`
   *   - `'minecraft:xxx'` → `'xxx'`
   *   - 其它（含模组命名空间 `mod:block`）原样保留
   */
  _normalizeId(raw) {
    if (typeof raw !== 'string') return 'stone';
    const s = raw.trim();
    if (!s) return 'stone';
    if (s.startsWith('minecraft:')) {
      const rest = s.slice(10);
      return rest || 'stone';
    }
    return s;
  }

  _compileProgram(vsSrc, fsSrc) {
    const gl = this.gl;
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, vsSrc); gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error(`VS compile error: ${gl.getShaderInfoLog(vs)}`);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, fsSrc); gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error(`FS compile error: ${gl.getShaderInfoLog(fs)}`);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Link error: ${gl.getProgramInfoLog(prog)}`);
    gl.deleteShader(vs); gl.deleteShader(fs);
    return prog;
  }

  _initGL() {
    // The separate blend factors below already premultiply RGB by source alpha.
    const gl = this.gl = this.canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, depth: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2，无法启动 3D 方块视口');

    this.voxelProg = this._compileProgram(VOXEL_VERT, VOXEL_FRAG);
    this.voxelLoc = {
      uViewProj: gl.getUniformLocation(this.voxelProg, 'uViewProj'),
      uAtlas: gl.getUniformLocation(this.voxelProg, 'uAtlas'),
      uCamPos: gl.getUniformLocation(this.voxelProg, 'uCamPos'),
      uSunDir: gl.getUniformLocation(this.voxelProg, 'uSunDir'),
      uNightFactor: gl.getUniformLocation(this.voxelProg, 'uNightFactor'),
      uHighlightMode: gl.getUniformLocation(this.voxelProg, 'uHighlightMode'),
      uAlphaCutoff: gl.getUniformLocation(this.voxelProg, 'uAlphaCutoff'),
      uTime: gl.getUniformLocation(this.voxelProg, 'uTime'),
      uFogStart: gl.getUniformLocation(this.voxelProg, 'uFogStart'),
      uFogRange: gl.getUniformLocation(this.voxelProg, 'uFogRange'),
    };

    this.fluidProg = this._compileProgram(FLUID_VERT, FLUID_FRAG);
    this.fluidLoc = {
      uViewProj: gl.getUniformLocation(this.fluidProg, 'uViewProj'),
      uAtlas: gl.getUniformLocation(this.fluidProg, 'uAtlas'),
      uTileSize: gl.getUniformLocation(this.fluidProg, 'uTileSize'),
      uCamPos: gl.getUniformLocation(this.fluidProg, 'uCamPos'),
      uSunDir: gl.getUniformLocation(this.fluidProg, 'uSunDir'),
      uNightFactor: gl.getUniformLocation(this.fluidProg, 'uNightFactor'),
      uHighlightMode: gl.getUniformLocation(this.fluidProg, 'uHighlightMode'),
      uTime: gl.getUniformLocation(this.fluidProg, 'uTime'),
      uFogStart: gl.getUniformLocation(this.fluidProg, 'uFogStart'),
      uFogRange: gl.getUniformLocation(this.fluidProg, 'uFogRange'),
    };

    this.lineProg = this._compileProgram(LINE_VERT, LINE_FRAG);
    this.lineLoc = {
      uViewProj: gl.getUniformLocation(this.lineProg, 'uViewProj'),
      uGridMode: gl.getUniformLocation(this.lineProg, 'uGridMode'),
      uNightFactor: gl.getUniformLocation(this.lineProg, 'uNightFactor'),
    };

    const makeVoxelMesh = () => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = 17 * 4; // pos(3) norm(3) uv(2) ao(1) emissive(1) hl-rgb(3) hl-a(1) tint(3)
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 32);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 36);
      gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, 40);
      gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 3, gl.FLOAT, false, stride, 56);
      return { vao, vbo };
    };

    this.opaqueMesh = makeVoxelMesh();
    this.cutoutMesh = makeVoxelMesh();
    this.transMesh = makeVoxelMesh();

    const makeFluidMesh = () => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = 17 * 4; // pos(3) norm(3) localUv(2) tileOrigin(2) flowDir(2) isLava(1) hl-rgb(3) hl-a(1)
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 32);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 40);
      gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 48);
      gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 4, gl.FLOAT, false, stride, 52);
      return { vao, vbo };
    };
    this.fluidMesh = makeFluidMesh();

    const makeLineMesh = () => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const stride = 7 * 4;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 12);
      return { vao, vbo };
    };

    this.gridMesh = makeLineMesh();
    this.hoverMesh = makeLineMesh();
    gl.bindVertexArray(null);
  }

  _initAtlas() {
    this.atlasW = 2048;
    this.atlasH = 2048;
    this.atlasCols = this.atlasW / 16;
    this.atlasRows = this.atlasH / 16;
    this.atlasCanvas = document.createElement('canvas');
    this.atlasCanvas.width = this.atlasW;
    this.atlasCanvas.height = this.atlasH;
    this.atlasCtx = this.atlasCanvas.getContext('2d');
    this.atlasCtx.imageSmoothingEnabled = false;
    this._shelves = [];
    this._shelfNextY = 0;

    // Default neutral stone fallback rect
    this._allocFallbackSlot('__default', '#8c929c');

    const gl = this.gl;
    this.atlasTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlasCanvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _uploadAtlas() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlasCanvas);
  }

  _allocAtlasRect(w, h) {
    const rw = Math.max(1, Math.min(this.atlasW, Math.round(w)));
    const rh = Math.max(1, Math.min(this.atlasH, Math.round(h)));
    for (const shelf of this._shelves) {
      if (shelf.h >= rh && shelf.h <= rh * 2 && shelf.x + rw <= this.atlasW) {
        const rect = { x: shelf.x, y: shelf.y, w: rw, h: rh };
        shelf.x += rw;
        return rect;
      }
    }
    if (this._shelfNextY + rh <= this.atlasH) {
      const shelf = { y: this._shelfNextY, h: rh, x: rw };
      this._shelves.push(shelf);
      this._shelfNextY += rh;
      return { x: 0, y: shelf.y, w: rw, h: rh };
    }
    // Second pass: fit in any taller shelf with remaining space
    for (const shelf of this._shelves) {
      if (shelf.h >= rh && shelf.x + rw <= this.atlasW) {
        const rect = { x: shelf.x, y: shelf.y, w: rw, h: rh };
        shelf.x += rw;
        return rect;
      }
    }
    return null;
  }

  _allocFallbackSlot(key, hex) {
    if (this.texRectMap.has(key)) return this.texRectMap.get(key);
    const rect = this._allocAtlasRect(16, 16);
    if (!rect) return this.texRectMap.get('__default') || { x: 0, y: 0, w: 16, h: 16 };
    drawFallbackTile(this.atlasCtx, rect.x, rect.y, hex);
    this.texRectMap.set(key, rect);
    return rect;
  }

  /**
   * Load real official Mojang PNG textures + resolved JSON block & entity models from backend
   */
  async applyResolvedAssets({ models = {}, entityModels = {}, textures = [], source = null } = {}) {
    const epoch = this.assetEpoch;
    for (const [k, model] of Object.entries(models || {})) {
      this.modelCache.set(k, model);
    }
    for (const [k, model] of Object.entries(entityModels || {})) {
      this.entityModelCache.set(k, model);
    }

    const packQuery = source?.id ? `?pack=${encodeURIComponent(source.id)}` : '';
    const toFetch = textures.filter((t) => t && !this.texRectMap.has(t) && !this.texLoading.has(t));
    if (toFetch.length) {
      let uploadedAny = false;
      await Promise.all(toFetch.map(async (texPath) => {
        this.texLoading.add(texPath);
        try {
          const clean = texPath.replace(/^minecraft:/, '').replace(/\.png$/i, '');
          const img = new Image();
          img.crossOrigin = 'anonymous';
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = `/api/assets/texture/${encodeURI(clean)}.png${packQuery}`;
          });
          if (this.disposed || epoch !== this.assetEpoch) return;
          const isFluidTex = clean === 'block/water_still' || clean === 'block/water_flow' ||
            clean === 'block/lava_still' || clean === 'block/lava_flow';
          const isEntitySheet = clean.startsWith('entity/') || clean.startsWith('painting/');
          let srcW;
          let srcH;
          let dstW;
          let dstH;
          if (isEntitySheet) {
            srcW = img.naturalWidth;
            srcH = img.naturalHeight;
            dstW = Math.min(256, srcW);
            dstH = Math.min(256, srcH);
          } else {
            // Animated block/item textures use the first square frame.
            const frame = Math.min(img.naturalWidth, img.naturalHeight);
            srcW = frame;
            srcH = frame;
            dstW = isFluidTex ? 16 : Math.min(64, frame);
            dstH = isFluidTex ? 16 : Math.min(64, frame);
          }
          const rect = this._allocAtlasRect(dstW, dstH);
          if (!rect) return;
          this.atlasCtx.clearRect(rect.x, rect.y, rect.w, rect.h);
          this.atlasCtx.drawImage(img, 0, 0, srcW, srcH, rect.x, rect.y, rect.w, rect.h);
          this.texRectMap.set(texPath, rect);
          uploadedAny = true;
        } catch {
          // Leave fallback if texture missing
        } finally {
          this.texLoading.delete(texPath);
        }
      }));
      if (this.disposed || epoch !== this.assetEpoch) return;
      if (uploadedAny) this._uploadAtlas();
    }

    if (epoch === this.assetEpoch) {
      this.meshDirty = true;
      this.needsRender = true;
    }
  }

  clearAssetCache() {
    this.assetEpoch++;
    this.modelCache.clear();
    this.entityModelCache.clear();
    this.texRectMap.clear();
    this.texLoading.clear();
    this._shelves = [];
    this._shelfNextY = 0;
    this.atlasCtx.clearRect(0, 0, this.atlasW, this.atlasH);
    this._allocFallbackSlot('__default', '#8c929c');
    this._uploadAtlas();
    this.meshDirty = true;
    this.needsRender = true;
  }

  getUniqueStateDescriptors() {
    const seen = new Map();
    for (const v of this.voxels.values()) {
      const key = buildStateKey(v.block, v.properties);
      if (!seen.has(key)) {
        seen.set(key, v.properties ? { key, block: v.block, properties: v.properties } : { key, block: v.block });
      }
    }
    return [...seen.values()];
  }

  _extractEntityVisualDescriptor(ent, depth = 0) {
    if (!ent || depth > 8) return null;
    const rawId = ent.id || ent.type || ent.nbt?.id?.[1] || '';
    const id = this._normalizeId(rawId);
    const nbt = ent.nbt && typeof ent.nbt === 'object' ? ent.nbt : null;
    const tagVal = (name) => {
      const t = nbt?.[name];
      return Array.isArray(t) && t.length === 2 ? t[1] : undefined;
    };
    // Unwrap Litematica typed NBT [tagType, value] and plain values alike.
    const unwrap = (v) => Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) ? v[1] : v;
    const get = (obj, name) => obj && typeof obj === 'object' ? unwrap(obj[name]) : undefined;
    const VISUAL_SLOTS = new Set(['item', 'head', 'chest', 'legs', 'feet', 'mainhand', 'offhand']);
    // Collect visual-only items (frame/drop item + equipment slots), matching backend equipment().
    const collectItems = (source) => {
      const out = [];
      const seen = new Set();
      const add = (slot, raw) => {
        if (!VISUAL_SLOTS.has(slot) || seen.has(slot)) return;
        const value = unwrap(raw);
        const itemId = typeof value === 'string' ? value
          : (value && typeof value === 'object' ? unwrap(value.id) : undefined);
        if (typeof itemId !== 'string' || !itemId) return;
        seen.add(slot);
        out.push({ slot, id: this._normalizeId(itemId) });
      };
      const srcNbt = source?.nbt && typeof source.nbt === 'object' ? source.nbt : source;
      // Top-level Item (single stack) used by item frames / dropped items as passengers.
      const topItem = get(srcNbt, 'Item') ?? get(srcNbt, 'item') ?? source?.item;
      if (topItem !== undefined && topItem !== null) add('item', topItem);
      const itemsRaw = get(srcNbt, 'Items');
      const arr = Array.isArray(source?.items) ? source.items
        : (itemsRaw && Array.isArray(itemsRaw.items) ? itemsRaw.items : (Array.isArray(itemsRaw) ? itemsRaw : []));
      for (const it of arr) add(String(it?.slot ?? ''), it?.id);
      const equipped = get(srcNbt, 'equipment') ?? source?.equipment;
      if (equipped && typeof equipped === 'object') {
        for (const slot of ['mainhand', 'offhand', 'head', 'chest', 'legs', 'feet']) {
          const v = equipped[slot] !== undefined ? equipped[slot] : get(equipped, slot);
          if (v !== undefined) add(slot, v);
        }
      }
      const hands = get(srcNbt, 'HandItems');
      const handList = hands && Array.isArray(hands.items) ? hands.items : (Array.isArray(hands) ? hands : []);
      if (handList[0]) add('mainhand', handList[0]);
      if (handList[1]) add('offhand', handList[1]);
      const armor = get(srcNbt, 'ArmorItems');
      const armorList = armor && Array.isArray(armor.items) ? armor.items : (Array.isArray(armor) ? armor : []);
      ['feet', 'legs', 'chest', 'head'].forEach((s, i) => { if (armorList[i]) add(s, armorList[i]); });
      return out.sort((a, b) => a.slot.localeCompare(b.slot));
    };
    const isBaby = Boolean(
      ent.isBaby ||
      tagVal('IsBaby') === 1 ||
      (typeof tagVal('Age') === 'number' && tagVal('Age') < 0),
    );
    const desc = { id };
    if (isBaby) desc.isBaby = true;
    const facing = ent.facing !== undefined ? ent.facing : tagVal('Facing');
    if (facing !== undefined && facing !== null) desc.facing = facing;
    const itemRot = ent.itemRotation !== undefined ? ent.itemRotation : tagVal('ItemRotation');
    if (typeof itemRot === 'number' && Number.isFinite(itemRot) && itemRot !== 0) desc.itemRotation = itemRot;
    // Projectile pitch (arrows / tridents) — renderer uses entity pitch for launch angle.
    const rawRotation = (nbt ?? ent).Rotation;
    const angles = rawRotation?.[1]?.items ?? rawRotation?.items ?? rawRotation;
    const pitch = (depth ? angles?.[1] : undefined) ?? ent.pitch ?? angles?.[1] ?? tagVal('Pitch');
    const yaw = (depth ? angles?.[0] : undefined) ?? ent.yaw ?? angles?.[0];
    if (depth && Number.isFinite(yaw)) desc.yaw = yaw;
    if (typeof pitch === 'number' && Number.isFinite(pitch)) desc.pitch = pitch;
    const invisible = Boolean(ent.invisible || ent.armorStand?.invisible || tagVal('Invisible') === 1);
    if (invisible) desc.invisible = true;
    const boatType = ent.boatType || tagVal('Type');
    if (typeof boatType === 'string' && boatType) desc.boatType = boatType;

    // Villager biome & profession
    const vData = tagVal('VillagerData');
    if (vData && typeof vData === 'object') {
      const vType = Array.isArray(vData.type) ? vData.type[1] : vData.type;
      const vProf = Array.isArray(vData.profession) ? vData.profession[1] : vData.profession;
      if (typeof vType === 'string' && vType) desc.villagerType = vType.replace(/^minecraft:/, '');
      if (typeof vProf === 'string' && vProf) desc.villagerProfession = vProf.replace(/^minecraft:/, '');
    }
    if (ent.villagerType) desc.villagerType = String(ent.villagerType).replace(/^minecraft:/, '');
    if (ent.villagerProfession) desc.villagerProfession = String(ent.villagerProfession).replace(/^minecraft:/, '');

    // Mob color / variant metadata (sheep, shulker, cat, wolf, fox, rabbit, horse, etc.)
    const colorTag = tagVal('Color');
    if (typeof colorTag === 'number' && Number.isInteger(colorTag)) {
      if (id === 'shulker') desc.shulkerColor = colorTag;
      else desc.sheepColor = colorTag;
    }
    const collarTag = tagVal('CollarColor');
    if (typeof collarTag === 'number' && Number.isInteger(collarTag)) desc.collarColor = collarTag;
    const variantTag = ent.variant ?? tagVal('variant') ?? tagVal('Variant') ?? tagVal('CatType') ?? tagVal('RabbitType');
    if (variantTag !== undefined && variantTag !== null) desc.variant = String(variantTag).replace(/^minecraft:/, '');
    if (tagVal('powered') === 1) desc.charged = true;
    // Wolf angry state — drives red-eye overlay in the model builder.
    const angry = ent.angry ?? tagVal('Angry') ?? tagVal('angry');
    if (angry !== undefined && angry !== null) desc.angry = Boolean(angry === true || angry === 1);
    // Tamed state (wolf/cat) — collar renders only when tamed.
    const tamed = ent.tamed ?? tagVal('Tame') ?? tagVal('tamed');
    if (tamed !== undefined && tamed !== null) desc.tamed = Boolean(tamed === true || tamed === 1);

    // Minecart custom display block — align with backend displayBlock() multi-source handling.
    const dsRaw = get(nbt, 'DisplayState') ?? get(nbt, 'display_state')
      ?? ent.displayState ?? ent.display_state;
    if (dsRaw !== undefined && dsRaw !== null) {
      const ds = unwrap(dsRaw);
      const dName = ds && typeof ds === 'object'
        ? (get(ds, 'Name') ?? ds.block ?? ds.name) : undefined;
      if (typeof dName === 'string' && dName) {
        const dPropsRaw = ds && typeof ds === 'object'
          ? (get(ds, 'Properties') ?? ds.properties) : undefined;
        const dProps = {};
        if (dPropsRaw && typeof dPropsRaw === 'object') {
          for (const [pk, pv] of Object.entries(dPropsRaw)) {
            const sv = unwrap(pv);
            if (typeof sv === 'string') dProps[pk] = sv;
          }
        }
        desc.displayState = { block: dName.replace(/^minecraft:/, ''), properties: dProps };
      }
    }
    const dOff = ent.displayOffset ?? get(nbt, 'DisplayOffset') ?? get(nbt, 'display_offset');
    if (Number.isFinite(dOff)) desc.displayOffset = dOff;
    if (id === 'block_display' || id === 'item_display') {
      const transformation = get(nbt, 'transformation') ?? ent.transformation;
      if (transformation != null) desc.transformation = transformation;
    }
    const bsRaw = get(nbt, 'BlockState') ?? get(nbt, 'block_state') ?? ent.blockState ?? ent.block_state;
    if (bsRaw !== undefined && bsRaw !== null) {
      const bs = unwrap(bsRaw);
      const bsName = bs && typeof bs === 'object' ? (get(bs, 'Name') ?? bs.block ?? bs.name) : undefined;
      if (typeof bsName === 'string' && bsName) {
        const propsRaw = bs && typeof bs === 'object' ? (get(bs, 'Properties') ?? bs.properties) : undefined;
        const props = {};
        if (propsRaw && typeof propsRaw === 'object') {
          for (const [pk, pv] of Object.entries(propsRaw)) {
            const sv = unwrap(pv);
            if (typeof sv === 'string') props[pk] = sv;
          }
        }
        desc.blockState = { Name: bsName, Properties: props };
      }
    }

    if (ent.armorStand && typeof ent.armorStand === 'object') {
      desc.armorStand = ent.armorStand;
    }

    // Visual-only items (frame item, dropped item, equipment slots — skip numeric container slots)
    const visItems = collectItems(ent);
    if (visItems.length) desc.items = visItems;

    // Nested riding passengers (e.g. zombies in a boat or mobs in a minecart)
    const rawPassengers = Array.isArray(ent.passengers) && ent.passengers.length
      ? ent.passengers
      : (get(nbt, 'Passengers')?.items ?? get(nbt, 'Passengers') ?? []);
    if (Array.isArray(rawPassengers) && rawPassengers.length) {
      const pList = [];
      for (const p of rawPassengers) {
        if (!p || typeof p !== 'object') continue;
        // Support both normalized passenger objects and raw typed NBT compounds
        const pItems = collectItems(p);
        const pObj = p.id && !Array.isArray(p.id)
          ? { ...p, ...(pItems.length ? { items: pItems } : {}) }
          : {
              id: Array.isArray(p.id) ? p.id[1] : 'unknown',
              nbt: p,
              ...(pItems.length ? { items: pItems } : {}),
            };
        const pDesc = this._extractEntityVisualDescriptor(pObj, depth + 1);
        if (pDesc) pList.push(pDesc);
      }
      if (pList.length) {
        desc.passengers = pList;
        if (Number.isFinite(yaw)) desc.yaw = yaw;
      }
    }

    return desc;
  }

  buildEntityModelKey(ent) {
    const desc = this._extractEntityVisualDescriptor(ent);
    if (!desc) return '';
    return JSON.stringify(desc);
  }

  getUniqueEntityDescriptors() {
    const seen = new Map();
    for (const ent of this.entities) {
      const desc = this._extractEntityVisualDescriptor(ent);
      if (!desc) continue;
      const key = JSON.stringify(desc);
      if (!seen.has(key)) {
        seen.set(key, { key, ...desc });
      }
    }
    return [...seen.values()];
  }

  _getModelForEntity(ent) {
    const key = this.buildEntityModelKey(ent);
    if (!key) return null;
    return this.entityModelCache.get(key) || null;
  }

  getSandboxBounds() {
    const sx = this.sandbox.x;
    const sy = this.sandbox.y;
    const sz = this.sandbox.z;
    const minX = -Math.floor(sx / 2);
    const maxX = minX + sx - 1;
    const minZ = -Math.floor(sz / 2);
    const maxZ = minZ + sz - 1;
    return { minX, maxX, minY: 0, maxY: sy - 1, minZ, maxZ, sizeX: sx, sizeY: sy, sizeZ: sz };
  }

  setSandboxSize({ x, y, z }, { fitCamera = false } = {}) {
    const clamp = (v, fb) => Math.max(8, Math.min(MAX_SIDE, Math.round(Number(v) || fb)));
    this.sandbox = {
      x: clamp(x, this.sandbox.x),
      y: clamp(y, this.sandbox.y),
      z: clamp(z, this.sandbox.z),
    };
    this._buildGridMesh();
    this.needsRender = true;
    if (fitCamera) {
      const span = Math.max(this.sandbox.x, this.sandbox.y, this.sandbox.z);
      this.animateCameraTo({
        target: [0.5, Math.min(18, this.sandbox.y * 0.25), 0.5],
        distance: Math.min(480, Math.max(14, span * 1.45)),
      }, 420);
    }
    return { ...this.sandbox };
  }

  ensureSandboxFitsBounds() {
    if (this.voxels.size === 0) return { ...this.sandbox };
    const b = this.getBounds();
    const needX = Math.max(this.sandbox.x, Math.max(Math.abs(b.minX), Math.abs(b.maxX) + 1) * 2);
    const needY = Math.max(this.sandbox.y, b.maxY + 2);
    const needZ = Math.max(this.sandbox.z, Math.max(Math.abs(b.minZ), Math.abs(b.maxZ) + 1) * 2);
    if (needX !== this.sandbox.x || needY !== this.sandbox.y || needZ !== this.sandbox.z) {
      return this.setSandboxSize({ x: needX, y: needY, z: needZ }, { fitCamera: false });
    }
    return { ...this.sandbox };
  }

  _buildGridMesh() {
    const verts = [];
    const sb = this.getSandboxBounds();
    const x0 = sb.minX, x1 = sb.maxX + 1;
    const z0 = sb.minZ, z1 = sb.maxZ + 1;
    const yTop = sb.sizeY;
    const step = Math.max(sb.sizeX, sb.sizeZ) > 96 ? 2 : 1;

    const pushLine = (ax, ay, az, bx, by, bz, r, g, b, a) => {
      verts.push(ax, ay, az, r, g, b, a, bx, by, bz, r, g, b, a);
    };

    for (let z = z0; z <= z1; z += step) {
      const isAxis = z === 0;
      const isEdge = z === z0 || z === z1;
      const isChunk = z % 16 === 0;
      const alpha = isEdge ? 0.34 : isAxis ? 0.26 : isChunk ? 0.15 : 0.065;
      const col = isEdge ? [1.0, 1.0, 1.0] : isAxis ? [0.92, 0.92, 0.92] : isChunk ? [0.86, 0.86, 0.86] : [0.78, 0.78, 0.78];
      pushLine(x0, 0.004, z, x1, 0.004, z, col[0], col[1], col[2], alpha);
    }
    // Always draw exact far Z border if step > 1
    if ((z1 - z0) % step !== 0) pushLine(x0, 0.004, z1, x1, 0.004, z1, 1.0, 1.0, 1.0, 0.34);

    for (let x = x0; x <= x1; x += step) {
      const isAxis = x === 0;
      const isEdge = x === x0 || x === x1;
      const isChunk = x % 16 === 0;
      const alpha = isEdge ? 0.34 : isAxis ? 0.20 : isChunk ? 0.15 : 0.065;
      const col = isEdge ? [1.0, 1.0, 1.0] : isAxis ? [0.78, 0.78, 0.78] : isChunk ? [0.86, 0.86, 0.86] : [0.78, 0.78, 0.78];
      pushLine(x, 0.004, z0, x, 0.004, z1, col[0], col[1], col[2], alpha);
    }
    if ((x1 - x0) % step !== 0) pushLine(x1, 0.004, z0, x1, 0.004, z1, 1.0, 1.0, 1.0, 0.34);

    // Subtle 3D sandbox height boundary frame (4 corner pillars + top perimeter)
    if (this.showSandboxFrame) {
      const fr = 0.90, fg = 0.90, fb = 0.90, fa = 0.14, topFa = 0.10;
      pushLine(x0, 0, z0, x0, yTop, z0, fr, fg, fb, fa);
      pushLine(x1, 0, z0, x1, yTop, z0, fr, fg, fb, fa);
      pushLine(x1, 0, z1, x1, yTop, z1, fr, fg, fb, fa);
      pushLine(x0, 0, z1, x0, yTop, z1, fr, fg, fb, fa);
      pushLine(x0, yTop, z0, x1, yTop, z0, fr, fg, fb, topFa);
      pushLine(x1, yTop, z0, x1, yTop, z1, fr, fg, fb, topFa);
      pushLine(x1, yTop, z1, x0, yTop, z1, fr, fg, fb, topFa);
      pushLine(x0, yTop, z1, x0, yTop, z0, fr, fg, fb, topFa);
    }

    const gl = this.gl;
    const arr = new Float32Array(verts);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.gridMesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    this.gridCount = arr.length / 7;
  }

  _isVisibleVoxel(v) {
    if (!v) return false;
    if (this.maxLayerY !== null && v.y > this.maxLayerY) return false;
    return true;
  }

  _getModelForVoxel(v) {
    const key = buildStateKey(v.block, v.properties);
    return this.modelCache.get(key) || this.modelCache.get(v.block) || null;
  }

  _isFullOpaqueAt(x, y, z) {
    const v = this.voxels.get(this._key(x, y, z));
    if (!this._isVisibleVoxel(v)) return false;
    const m = this._getModelForVoxel(v);
    if (m) return Boolean(m.fullCubeOpaque);
    const info = this.blockMap[v.block];
    return info ? !info.transparent : true;
  }

  _getVisibleVoxel(x, y, z) {
    const v = this.voxels.get(this._key(x, y, z));
    return this._isVisibleVoxel(v) ? v : null;
  }

  _entityRotation(entity, model) {
    const raw = (entity.nbt ?? entity).Rotation;
    const angles = raw?.[1]?.items ?? raw?.items ?? raw;
    let yaw = model.ignoreEntityYaw ? 0 : (Number(entity.yaw ?? angles?.[0]) || 0) * Math.PI / 180;
    let incline = 0;
    if (model.id?.endsWith('minecart')) {
      const [x, y, z] = [entity.x, entity.y, entity.z].map(Math.floor);
      for (const level of [y, y - 1]) {
        const rail = this.voxels.get(this._key(x, level, z));
        if (!rail?.block?.endsWith('rail')) continue;
        const heading = { ascending_east: 0, ascending_south: 90, ascending_west: 180, ascending_north: -90 }[rail.properties?.shape];
        if (Number.isFinite(heading)) {
          // Local X is the cart's long axis. Preserve the saved travel direction.
          const uphill = heading * Math.PI / 180;
          const reversed = Math.cos(yaw - uphill) < -1e-8;
          yaw = uphill + (reversed ? Math.PI : 0);
          incline = (reversed ? -1 : 1) * Math.PI / 4;
        }
        break;
      }
    }
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const up = Math.sin(incline), forward = Math.cos(incline);
    return [c*forward, -c*up, -s, 0, up, forward, 0, 0, s*forward, -s*up, c, 0];
  }

  _entityBounds(entity) {
    const id = this._normalizeId(entity?.id);
    const x = Number(entity?.x) || 0;
    const y = Number(entity?.y) || 0;
    const z = Number(entity?.z) || 0;
    const resolved = this._getModelForEntity(entity);
    if (resolved && Array.isArray(resolved.bounds) && resolved.bounds.length === 6) {
      const [bx0, by0, bz0, bx1, by1, bz1] = resolved.bounds;
      if (resolved.ignoreEntityYaw) {
        return { minX: x + bx0, maxX: x + bx1, minY: y + by0, maxY: y + by1, minZ: z + bz0, maxZ: z + bz1 };
      }
      const rotation = this._entityRotation(entity, resolved);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const px of [bx0, bx1]) {
        for (const py of [by0, by1]) for (const pz of [bz0, bz1]) {
          const point = transformVector(rotation, [px, py, pz]);
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], point[axis]);
            max[axis] = Math.max(max[axis], point[axis]);
          }
        }
      }
      return { minX: x + min[0], maxX: x + max[0], minY: y + min[1], maxY: y + max[1], minZ: z + min[2], maxZ: z + max[2] };
    }
    if (id.includes('minecart')) {
      return { minX: x - 0.49, maxX: x + 0.49, minY: y, maxY: y + 0.72, minZ: z - 0.49, maxZ: z + 0.49 };
    }
    if (id === 'armor_stand') {
      const s = entity?.armorStand?.small ? 0.5 : 1.0;
      return { minX: x - 0.38 * s, maxX: x + 0.38 * s, minY: y, maxY: y + 1.975 * s, minZ: z - 0.38 * s, maxZ: z + 0.38 * s };
    }
    if (id.includes('boat') || id.includes('raft')) {
      return { minX: x - 0.68, maxX: x + 0.68, minY: y, maxY: y + 0.62, minZ: z - 0.68, maxZ: z + 0.68 };
    }
    if (id.includes('item_frame')) {
      return { minX: x - 0.38, maxX: x + 0.38, minY: y - 0.38, maxY: y + 0.38, minZ: z - 0.38, maxZ: z + 0.38 };
    }
    return { minX: x - 0.36, maxX: x + 0.36, minY: y, maxY: y + 1.8, minZ: z - 0.36, maxZ: z + 0.36 };
  }

  _armorColor(itemId) {
    const id = this._normalizeId(itemId || '');
    if (id.includes('diamond')) return '#4fd8d8';
    if (id.includes('netherite')) return '#433d42';
    if (id.includes('golden') || id.includes('gold')) return '#f0cd4a';
    if (id.includes('iron')) return '#d7dbdf';
    if (id.includes('chainmail')) return '#9fa6ae';
    if (id.includes('leather')) return '#8f5a38';
    if (id.includes('turtle')) return '#4ba850';
    if (id.includes('elytra')) return '#8a8d96';
    if (id.includes('pumpkin')) return '#c8731e';
    return '#b5bcc5';
  }

  _rebuildMesh() {
    const opaque = [];
    const cutout = [];
    const trans = [];
    const eyes = [];
    const fluids = [];
    const invAtlasW = 1 / this.atlasW;
    const invAtlasH = 1 / this.atlasH;
    // 每个顶点统一 stride = 17 floats：pos(3) norm(3) uv(2) ao(1) emissive(1) hl rgb(3) hl a(1) tint(3)
    let fallbackUploaded = false;
    this.hasAnimatedFluid = false;

    const getColorRect = (key, hex) => {
      if (!this.texRectMap.has(key)) {
        this._allocFallbackSlot(key, hex);
        fallbackUploaded = true;
      }
      return this.texRectMap.get(key);
    };

    const pushQuad = (target, corners, normal, uvs, rect, aos, emissive, hl, tint) => {
      const r = rect || this.texRectMap.get('__default') || { x: 0, y: 0, w: 16, h: 16 };
      const tx = r.x * invAtlasW;
      const ty = r.y * invAtlasH;
      const rw = r.w * invAtlasW;
      const rh = r.h * invAtlasH;
      const epsU = Math.min(0.002, 0.15 / Math.max(1, r.w));
      const epsV = Math.min(0.002, 0.15 / Math.max(1, r.h));
      const order = aos[0] + aos[2] > aos[1] + aos[3] ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0];
      for (const idx of order) {
        const c = corners[idx];
        const uv = uvs[idx];
        const u = tx + Math.min(1 - epsU, Math.max(epsU, uv[0])) * rw;
        const vt = ty + Math.min(1 - epsV, Math.max(epsV, uv[1])) * rh;
        target.push(
          c[0], c[1], c[2],
          normal[0], normal[1], normal[2],
          u, vt,
          aos[idx],
          emissive,
          hl[0], hl[1], hl[2], hl[3],
          tint[0], tint[1], tint[2],
        );
      }
    };

    const pushFluidQuad = (corners, normal, localUvs, rect, flowX, flowY, isLava, hl) => {
      const r = rect || this.texRectMap.get('__default') || { x: 0, y: 0, w: 16, h: 16 };
      const tx = r.x * invAtlasW;
      const ty = r.y * invAtlasH;
      for (const idx of [0, 1, 2, 0, 2, 3]) {
        const c = corners[idx];
        const uv = localUvs[idx];
        fluids.push(
          c[0], c[1], c[2],
          normal[0], normal[1], normal[2],
          uv[0], uv[1],
          tx, ty,
          flowX, flowY,
          isLava,
          hl[0], hl[1], hl[2], hl[3],
        );
      }
    };

    const emitFluidGeometry = (v, fluidType, hl) => {
      const isLava = fluidType === 'lava' ? 1.0 : 0.0;
      const surf = computeFluidSurface(v, (nx, ny, nz) => this._getVisibleVoxel(nx, ny, nz));
      const { nw, ne, se, sw } = surf.corners;
      const isFlowing = surf.isFalling || surf.flowSpeed > 0.05 || surf.level > 0;
      const preferredTex = fluidType === 'lava'
        ? (isFlowing && this.texRectMap.has('block/lava_flow') ? 'block/lava_flow' : 'block/lava_still')
        : (isFlowing && this.texRectMap.has('block/water_flow') ? 'block/water_flow' : 'block/water_still');
      let rect = this.texRectMap.get(preferredTex);
      if (!rect) {
        rect = this.texRectMap.get(fluidType === 'lava' ? 'block/lava_still' : 'block/water_still');
      }
      if (!rect) {
        rect = getColorRect(`__fb_fluid:${fluidType}`, fluidType === 'lava' ? '#e35d1e' : '#d8d8d8');
      }

      const hasSameFluidAt = (nx, ny, nz) => {
        const nb = this._getVisibleVoxel(nx, ny, nz);
        if (!nb) return false;
        if (getFluidType(nb.block) === fluidType) return true;
        return fluidType === 'water' && isWaterlogged(nb);
      };

      const x0 = v.x, x1 = v.x + 1, y0 = v.y, z0 = v.z, z1 = v.z + 1;
      const inset = surf.isWaterlogged ? 0.02 : 0.0;
      const topBias = surf.isWaterlogged ? -0.001 : 0.0;
      const ix0 = x0 + inset, ix1 = x1 - inset, iz0 = z0 + inset, iz1 = z1 - inset;

      // Top sloped liquid surface (skip only if directly covered by same fluid)
      if (!hasSameFluidAt(v.x, v.y + 1, v.z)) {
        const p0 = [ix0, y0 + nw + topBias, iz0];
        const p1 = [ix0, y0 + sw + topBias, iz1];
        const p2 = [ix1, y0 + se + topBias, iz1];
        const p3 = [ix1, y0 + ne + topBias, iz0];
        const ux = p2[0] - p0[0], uy = p2[1] - p0[1], uz = p2[2] - p0[2];
        const vx = p1[0] - p3[0], vy = p1[1] - p3[1], vz = p1[2] - p3[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        pushFluidQuad(
          [p0, p1, p2, p3],
          [nx / nLen, ny / nLen, nz / nLen],
          [[0, 0], [0, 1], [1, 1], [1, 0]],
          rect,
          surf.flowX * Math.max(0.35, surf.flowSpeed),
          surf.flowZ * Math.max(0.35, surf.flowSpeed),
          isLava,
          hl,
        );
      }

      // Bottom face (if exposed)
      if (!hasSameFluidAt(v.x, v.y - 1, v.z) && !this._isFullOpaqueAt(v.x, v.y - 1, v.z)) {
        pushFluidQuad(
          [[ix0, y0 + inset, iz1], [ix0, y0 + inset, iz0], [ix1, y0 + inset, iz0], [ix1, y0 + inset, iz1]],
          [0, -1, 0],
          [[0, 0], [0, 1], [1, 1], [1, 0]],
          rect,
          surf.flowX * 0.4,
          surf.flowZ * 0.4,
          isLava,
          hl,
        );
      }

      // 4 side walls with dynamic waterfall downward UV animation
      const sideSpecs = [
        { dx: 0, dz: -1, n: [0, 0, -1], c: [[ix1, y0 + ne, iz0], [ix1, y0, iz0], [ix0, y0, iz0], [ix0, y0 + nw, iz0]], hA: ne, hB: nw },
        { dx: 0, dz: 1, n: [0, 0, 1], c: [[ix0, y0 + sw, iz1], [ix0, y0, iz1], [ix1, y0, iz1], [ix1, y0 + se, iz1]], hA: sw, hB: se },
        { dx: -1, dz: 0, n: [-1, 0, 0], c: [[ix0, y0 + nw, iz0], [ix0, y0, iz0], [ix0, y0, iz1], [ix0, y0 + sw, iz1]], hA: nw, hB: sw },
        { dx: 1, dz: 0, n: [1, 0, 0], c: [[ix1, y0 + se, iz1], [ix1, y0, iz1], [ix1, y0, iz0], [ix1, y0 + ne, iz0]], hA: se, hB: ne },
      ];
      for (const s of sideSpecs) {
        if (hasSameFluidAt(v.x + s.dx, v.y, v.z + s.dz)) continue;
        if (this._isFullOpaqueAt(v.x + s.dx, v.y, v.z + s.dz)) continue;
        const downFlow = surf.isFalling ? 1.25 : 0.65;
        pushFluidQuad(
          s.c,
          s.n,
          [[0, 1 - s.hA], [0, 1], [1, 1], [1, 1 - s.hB]],
          rect,
          0,
          downFlow,
          isLava,
          hl,
        );
      }
      this.hasAnimatedFluid = true;
    };

    const pushRotatedBox = (target, minPt, maxPt, origin, yawDeg, texOrHex, emissive = 0, hl = HL_NONE, tint = [1, 1, 1]) => {
      const rect = texOrHex.startsWith('#')
        ? getColorRect(`__ent_col:${texOrHex}`, texOrHex)
        : (this.texRectMap.get(texOrHex) ?? getColorRect(`__ent_tex:${texOrHex}`, hashColor(texOrHex)));
      // MC yaw: 0=+Z(South), 90=-X(West), 180=-Z(North), -90=+X(East)
      const rad = ((yawDeg || 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const xform = (pt) => [
        origin[0] + pt[0] * cos - pt[2] * sin,
        origin[1] + pt[1],
        origin[2] + pt[0] * sin + pt[2] * cos,
      ];
      const xformN = (n) => [n[0] * cos - n[2] * sin, n[1], n[0] * sin + n[2] * cos];
      const from16 = [minPt[0] * 16, minPt[1] * 16, minPt[2] * 16];
      const to16 = [maxPt[0] * 16, maxPt[1] * 16, maxPt[2] * 16];
      for (const fn of ['up', 'down', 'north', 'south', 'east', 'west']) {
        const g = getElementFaceGeom(fn, from16, to16);
        const worldCorners = g.corners.map(xform);
        pushQuad(target, worldCorners, xformN(g.normal), [[0, 0], [0, 1], [1, 1], [1, 0]], rect, [1, 1, 1, 1], emissive, hl, tint);
      }
    };

    const rotateEulerXYZ = (v, rxDeg, ryDeg, rzDeg) => {
      let [x, y, z] = v;
      if (rxDeg) {
        const a = (rxDeg * Math.PI) / 180;
        const c = Math.cos(a), s = Math.sin(a);
        const ny = y * c - z * s;
        const nz = y * s + z * c;
        y = ny; z = nz;
      }
      if (ryDeg) {
        const a = (ryDeg * Math.PI) / 180;
        const c = Math.cos(a), s = Math.sin(a);
        // Align with MC yaw sign (0=+Z, 90=-X)
        const nx = x * c - z * s;
        const nz = x * s + z * c;
        x = nx; z = nz;
      }
      if (rzDeg) {
        const a = (rzDeg * Math.PI) / 180;
        const c = Math.cos(a), s = Math.sin(a);
        const nx = x * c - y * s;
        const ny = x * s + y * c;
        x = nx; y = ny;
      }
      return [x, y, z];
    };

    const emitEntityModel = (entModel, origin, rotation, eHl) => {

      for (const part of entModel.parts || []) {
        const elements = part?.elements;
        if (!Array.isArray(elements) || !elements.length) continue;

        const isTrans = Boolean(part.transparent ?? entModel.transparent);
        const normals = part.matrix && normalMatrix(part.matrix);
        const rawEmissive = part.emissive !== undefined ? part.emissive : entModel.emissive;
        const emissive = typeof rawEmissive === 'number' ? rawEmissive : (rawEmissive ? 1.0 : 0.0);
        const eyeLayer = isTrans && emissive && /(^|:)eyes($|:)/.test(part.name);
        const target = eyeLayer ? eyes : isTrans ? trans : cutout;

        const partRotX = part.rotX || 0;
        const partRotY = part.rotY || 0;
        const hasBlockRot = Boolean(partRotX || partRotY);

        const pv = Array.isArray(part.pivot)
          ? [part.pivot[0] / 16, part.pivot[1] / 16, part.pivot[2] / 16]
          : [0, 0, 0];
        const off = Array.isArray(part.offset)
          ? [part.offset[0] / 16, part.offset[1] / 16, part.offset[2] / 16]
          : [0, 0, 0];
        const sc = Array.isArray(part.scale)
          ? [Number(part.scale[0]) || 1, Number(part.scale[1]) || 1, Number(part.scale[2]) || 1]
          : (typeof part.scale === 'number' && Number.isFinite(part.scale) ? [part.scale, part.scale, part.scale] : [1, 1, 1]);
        const hasScale = sc[0] !== 1 || sc[1] !== 1 || sc[2] !== 1;
        const pr = Array.isArray(part.rotation) ? part.rotation : null;
        const rx = pr ? (Number(pr[0]) || 0) : 0;
        const ry = pr ? (Number(pr[1]) || 0) : 0;
        const rz = pr ? (Number(pr[2]) || 0) : 0;
        const hasPartEuler = Boolean(rx || ry || rz);

        for (const el of elements) {
          if (!el?.from || !el?.to || !el?.faces) continue;
          const elRot = el.rotation;
          const elOrigin = elRot?.origin ? [elRot.origin[0] / 16, elRot.origin[1] / 16, elRot.origin[2] / 16] : [0.5, 0.5, 0.5];

          for (const [faceName, faceSpec] of Object.entries(el.faces)) {
            if (!faceSpec || !faceSpec.texture) continue;
            const geom = getElementFaceGeom(faceName, el.from, el.to);
            if (!geom) continue;

            // Transform normal
            let n = geom.normal;
            if (elRot && elRot.angle) n = rotateNormalAxis(n, elRot.axis, elRot.angle);
            if (hasBlockRot) n = applyBlockstateNormal(n, partRotX, partRotY);
            if (hasScale) {
              const nx = n[0] / sc[0], ny = n[1] / sc[1], nz = n[2] / sc[2];
              const nl = Math.hypot(nx, ny, nz) || 1;
              n = [nx / nl, ny / nl, nz / nl];
            }
            if (hasPartEuler) n = rotateEulerXYZ(n, rx, ry, rz);
            if (normals) {
              n = transformVector(normals, n);
              const length = Math.hypot(...n);
              if (!length) continue;
              n = n.map(value => value / length);
            }
            n = transformVector(rotation, n);

            // Transform 4 corners
            const worldCorners = geom.corners.map((pt) => {
              let p = elRot && elRot.angle ? rotatePointAxis(pt, elOrigin, elRot.axis, elRot.angle, Boolean(elRot.rescale)) : pt;
              if (hasBlockRot) p = applyBlockstateRotation(p, partRotX, partRotY);
              if (hasScale || hasPartEuler) {
                p = [p[0] - pv[0], p[1] - pv[1], p[2] - pv[2]];
                if (hasScale) p = [p[0] * sc[0], p[1] * sc[1], p[2] * sc[2]];
                if (hasPartEuler) p = rotateEulerXYZ(p, rx, ry, rz);
                p = [p[0] + pv[0] + off[0], p[1] + pv[1] + off[1], p[2] + pv[2] + off[2]];
              } else if (off[0] || off[1] || off[2]) {
                p = [p[0] + off[0], p[1] + off[1], p[2] + off[2]];
              }
              if (part.matrix) p = transformVector(part.matrix, p, 1 / 16);
              p = transformVector(rotation, p);
              return [origin[0] + p[0], origin[1] + p[1], origin[2] + p[2]];
            });

            const uvs = getFaceUvs(faceSpec.uv || geom.defaultUv, faceSpec.rotation || 0);
            const texKey = faceSpec.texture;
            let rect = this.texRectMap.get(texKey);
            if (!rect) {
              rect = texKey.startsWith('#')
                ? getColorRect(`__ent_col:${texKey}`, texKey)
                : getColorRect(`__ent_fb:${texKey}`, hashColor(texKey));
            }
            const tint = Array.isArray(faceSpec.tint) ? faceSpec.tint : [1, 1, 1];
            pushQuad(target, worldCorners, n, uvs, rect, [1, 1, 1, 1], emissive, eHl, tint);
          }
        }
      }
    };

    // 按材质短 ID 缓存高亮顶点属性；未高亮材质返回共享零值
    const hlVoxelCache = new Map();
    const getVoxelHL = (blockId) => {
      if (!this.highlights.size) return HL_NONE;
      const hex = this.highlights.get(blockId);
      if (!hex) return HL_NONE;
      let v = hlVoxelCache.get(blockId);
      if (!v) {
        v = [...hexRgb01(hex), 1.0];
        hlVoxelCache.set(blockId, v);
      }
      return v;
    };

    for (const v of this.voxels.values()) {
      if (!this._isVisibleVoxel(v)) continue;
      const hl = getVoxelHL(v.block);
      const fluidType = getFluidType(v.block);

      if (fluidType) {
        emitFluidGeometry(v, fluidType, hl);
        continue;
      }

      const model = this._getModelForVoxel(v);
      if (model && Array.isArray(model.parts) && model.parts.length > 0) {
        const isTrans = Boolean(model.transparent);
        const isCutout = Boolean(model.cutout) || !model.fullCubeOpaque;
        const emissive = model.emissive ? 1.0 : 0.0;
        const target = isTrans ? trans : isCutout ? cutout : opaque;

        for (const part of model.parts) {
          const rotX = part.rotX || 0;
          const rotY = part.rotY || 0;
          for (const el of part.elements || []) {
            if (!el.from || !el.to || !el.faces) continue;
            const elRot = el.rotation;
            const elOrigin = elRot?.origin ? [elRot.origin[0] / 16, elRot.origin[1] / 16, elRot.origin[2] / 16] : null;

            for (const [faceName, faceSpec] of Object.entries(el.faces)) {
              if (!faceSpec || !faceSpec.texture) continue;
              const geom = getElementFaceGeom(faceName, el.from, el.to);
              if (!geom) continue;

              // Rotate normal & check culling for full opaque blocks
              let n = geom.normal;
              if (elRot && elRot.angle) n = rotateNormalAxis(n, elRot.axis, elRot.angle);
              n = applyBlockstateNormal(n, rotX, rotY);

              // Neighbor culling for full-cube boundary faces
              if (model.fullCubeOpaque && geom.boundaryAxis && !(elRot && elRot.angle)) {
                const bn = applyBlockstateNormal(geom.boundaryAxis, rotX, rotY);
                const nx = v.x + Math.round(bn[0]);
                const ny = v.y + Math.round(bn[1]);
                const nz = v.z + Math.round(bn[2]);
                if (this._isFullOpaqueAt(nx, ny, nz)) continue;
              } else if (isTrans && geom.boundaryAxis) {
                // Skip interior faces between identical translucent fluid/slime blocks
                const bn = applyBlockstateNormal(geom.boundaryAxis, rotX, rotY);
                const nb = this.voxels.get(this._key(v.x + Math.round(bn[0]), v.y + Math.round(bn[1]), v.z + Math.round(bn[2])));
                if (this._isVisibleVoxel(nb) && nb.block === v.block) continue;
              }

              // Transform 4 corners into world space
              const worldCorners = geom.corners.map((pt) => {
                let p = elRot && elRot.angle ? rotatePointAxis(pt, elOrigin, elRot.axis, elRot.angle, Boolean(elRot.rescale)) : pt;
                p = applyBlockstateRotation(p, rotX, rotY);
                return [v.x + p[0], v.y + p[1], v.z + p[2]];
              });

              const uvs = getFaceUvs(faceSpec.uv || geom.defaultUv, faceSpec.rotation || 0);
              let rect = this.texRectMap.get(faceSpec.texture);
              if (!rect) {
                const fbKey = `__fb:${v.block}`;
                const info = this.blockMap[v.block];
                rect = getColorRect(fbKey, info?.color || hashColor(v.block));
              }

              // Ambient occlusion for full opaque blocks
              let aos = [1, 1, 1, 1];
              if (model.fullCubeOpaque) {
                const nKey = `${Math.round(n[0])},${Math.round(n[1])},${Math.round(n[2])}`;
                const axes = FULL_CUBE_AO_AXES[nKey];
                if (axes) {
                  // Compute AO per world corner by matching its local offset inside block
                  aos = worldCorners.map((wc) => {
                    const lx = wc[0] - v.x > 0.5 ? 1 : -1;
                    const ly = wc[1] - v.y > 0.5 ? 1 : -1;
                    const lz = wc[2] - v.z > 0.5 ? 1 : -1;
                    const rn = [Math.round(n[0]), Math.round(n[1]), Math.round(n[2])];
                    const s1 = rn[0] === 0 ? [lx, rn[1], rn[2]] : [rn[0], ly, rn[2]];
                    const s2 = rn[2] === 0 ? [rn[0], rn[1], lz] : [rn[0], ly, rn[2]];
                    const sc = [rn[0] || lx, rn[1] || ly, rn[2] || lz];
                    const b1 = this._isFullOpaqueAt(v.x + s1[0], v.y + s1[1], v.z + s1[2]) ? 1 : 0;
                    const b2 = this._isFullOpaqueAt(v.x + s2[0], v.y + s2[1], v.z + s2[2]) ? 1 : 0;
                    const c = this._isFullOpaqueAt(v.x + sc[0], v.y + sc[1], v.z + sc[2]) ? 1 : 0;
                    return AO_CURVE[b1 && b2 ? 3 : b1 + b2 + c];
                  });
                }
              }

              const tint = Array.isArray(faceSpec.tint) ? faceSpec.tint : [1, 1, 1];
              pushQuad(target, worldCorners, n, uvs, rect, aos, emissive, hl, tint);
            }
          }
        }
      } else if (v.block !== 'bubble_column' && !(model && Array.isArray(model.parts) && model.parts.length === 0 && isWaterlogged(v))) {
        // Fallback cube if real JAR assets haven't arrived yet (never cover waterlogged bubble columns)
        const fbKey = `__fb:${v.block}`;
        const info = this.blockMap[v.block];
        const rect = getColorRect(fbKey, info?.color || hashColor(v.block));
        const isTrans = Boolean(info?.transparent);
        const target = isTrans ? trans : opaque;
        for (const fn of ['up', 'down', 'north', 'south', 'east', 'west']) {
          const geom = getElementFaceGeom(fn, [0, 0, 0], [16, 16, 16]);
          const nx = v.x + geom.normal[0], ny = v.y + geom.normal[1], nz = v.z + geom.normal[2];
          if (!isTrans && this._isFullOpaqueAt(nx, ny, nz)) continue;
          const worldCorners = geom.corners.map((p) => [v.x + p[0], v.y + p[1], v.z + p[2]]);
          pushQuad(target, worldCorners, geom.normal, getFaceUvs([0, 0, 16, 16], 0), rect, [1, 1, 1, 1], info?.emissive ? 1 : 0, hl, [1, 1, 1]);
        }
      }

      // 持水方块内部水体（stairs、slabs、trapdoors、fences、kelp、bubble_column 等）
      if (isWaterlogged(v)) {
        // 持水方块本身（如台阶、栅栏）被高亮时，其内部水体沿用该高亮色；
        // 否则单独高亮水体本身（water）时使用 water 的高亮色。
        const waterHl = hl[3] >= 0.5 ? hl : getVoxelHL('water');
        emitFluidGeometry(v, 'water', waterHl);
      }
    }

    // Render 3D Entities (all vanilla mobs, minecarts, boats, armor stands, item frames, items, etc.)
    for (let i = 0; i < this.entities.length; i++) {
      const ent = this.entities[i];
      if (!ent) continue;
      if (this.maxLayerY !== null && Math.floor(ent.y) > this.maxLayerY) continue;
      const id = this._normalizeId(ent.id);
      const origin = [Number(ent.x) || 0, Number(ent.y) || 0, Number(ent.z) || 0];
      const yaw = Number(ent.yaw) || 0;
      const eHl = this.selectedEntityIndex === i ? ENTITY_HIGHLIGHT_RGBA : HL_NONE;

      // Priority 1: Real resolved vanilla entity/mob model from backend (Mojang geometry & textures)
      const entModel = this._getModelForEntity(ent);
      if (entModel && Array.isArray(entModel.parts) && (entModel.parts.length || id.endsWith('_display'))) {
        emitEntityModel(entModel, origin, this._entityRotation(ent, entModel), eHl);
        continue;
      }

      // Fallback only before assets resolve or when no JAR is configured
      if (id.includes('minecart')) {
        pushRotatedBox(opaque, [-0.46, 0.04, -0.42], [0.46, 0.14, 0.42], origin, yaw, '#565c64', 0, eHl);
        pushRotatedBox(opaque, [-0.48, 0.14, -0.44], [0.48, 0.56, -0.36], origin, yaw, '#7a828c', 0, eHl);
        pushRotatedBox(opaque, [-0.48, 0.14, 0.36], [0.48, 0.56, 0.44], origin, yaw, '#7a828c', 0, eHl);
        pushRotatedBox(opaque, [-0.48, 0.14, -0.36], [-0.40, 0.56, 0.36], origin, yaw, '#717983', 0, eHl);
        pushRotatedBox(opaque, [0.40, 0.14, -0.36], [0.48, 0.56, 0.36], origin, yaw, '#717983', 0, eHl);
      } else if (id === 'armor_stand') {
        const s = ent.armorStand?.small ? 0.5 : 1.0;
        const noBase = Boolean(ent.armorStand?.noBasePlate);
        const showArms = Boolean(ent.armorStand?.showArms);
        const wood = '#b79460';
        if (!noBase) {
          pushRotatedBox(opaque, [-0.375 * s, 0, -0.375 * s], [0.375 * s, 0.0625 * s, 0.375 * s], origin, yaw, '#9d9d9d', 0, eHl);
        }
        pushRotatedBox(opaque, [-0.16 * s, 0.06 * s, -0.06 * s], [-0.04 * s, 0.72 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [0.04 * s, 0.06 * s, -0.06 * s], [0.16 * s, 0.72 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [-0.22 * s, 0.72 * s, -0.07 * s], [0.22 * s, 0.84 * s, 0.07 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [-0.17 * s, 0.84 * s, -0.06 * s], [-0.05 * s, 1.32 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [0.05 * s, 0.84 * s, -0.06 * s], [0.17 * s, 1.32 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [-0.36 * s, 1.30 * s, -0.08 * s], [0.36 * s, 1.44 * s, 0.08 * s], origin, yaw, wood, 0, eHl);
        pushRotatedBox(opaque, [-0.07 * s, 1.44 * s, -0.07 * s], [0.07 * s, 1.88 * s, 0.07 * s], origin, yaw, wood, 0, eHl);
        if (showArms) {
          pushRotatedBox(opaque, [-0.46 * s, 0.78 * s, -0.06 * s], [-0.34 * s, 1.38 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
          pushRotatedBox(opaque, [0.34 * s, 0.78 * s, -0.06 * s], [0.46 * s, 1.38 * s, 0.06 * s], origin, yaw, wood, 0, eHl);
        }
      } else if (id.includes('item_frame')) {
        const isGlow = id.includes('glow') ? 0.8 : 0;
        pushRotatedBox(opaque, [-0.375, -0.375, -0.05], [0.375, 0.375, 0.05], origin, yaw, '#a87d4b', isGlow * 0.4, eHl);
        pushRotatedBox(opaque, [-0.30, -0.30, 0.04], [0.30, 0.30, 0.07], origin, yaw, '#77452a', isGlow, eHl);
      } else if (id.includes('boat') || id.includes('raft')) {
        pushRotatedBox(opaque, [-0.66, 0.02, -0.48], [0.66, 0.14, 0.48], origin, yaw, '#9d7647', 0, eHl);
        pushRotatedBox(opaque, [-0.68, 0.14, -0.50], [0.68, 0.42, -0.40], origin, yaw, '#a8814e', 0, eHl);
        pushRotatedBox(opaque, [-0.68, 0.14, 0.40], [0.68, 0.42, 0.50], origin, yaw, '#a8814e', 0, eHl);
        pushRotatedBox(opaque, [-0.68, 0.14, -0.40], [-0.58, 0.42, 0.40], origin, yaw, '#956f42', 0, eHl);
        pushRotatedBox(opaque, [0.58, 0.14, -0.40], [0.68, 0.42, 0.40], origin, yaw, '#956f42', 0, eHl);
      } else {
        // Generic visible entity pillar only while awaiting backend resolution
        pushRotatedBox(trans, [-0.28, 0.02, -0.28], [0.28, 0.86, 0.28], origin, yaw, '#dcdcdc', 0.25, eHl);
      }
    }

    // Subtle monochrome crystal indicator above non-empty containers / sign tile entities
    for (const te of this.tileEntityMap.values()) {
      const hasContent = (Array.isArray(te.items) && te.items.length > 0) ||
        (Array.isArray(te.signText) && te.signText.some((s) => String(s || '').trim())) ||
        Boolean(te.command);
      if (!hasContent) continue;
      const v = this._getVisibleVoxel(te.x, te.y, te.z);
      if (!v) continue;
      const isSelected = this.selectedBlockPos &&
        this.selectedBlockPos[0] === te.x && this.selectedBlockPos[1] === te.y && this.selectedBlockPos[2] === te.z;
      pushRotatedBox(
        trans,
        [-0.08, 0.0, -0.08],
        [0.08, 0.14, 0.08],
        [te.x + 0.5, te.y + 1.04, te.z + 0.5],
        45,
        '#f4f4f4',
        isSelected ? 0.9 : 0.45,
        isSelected ? ENTITY_HIGHLIGHT_RGBA : HL_NONE,
      );
    }

    if (fallbackUploaded) this._uploadAtlas();

    const gl = this.gl;
    const upload = (mesh, arr) => {
      const f = new Float32Array(arr);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, f, gl.DYNAMIC_DRAW);
      return f.length / 17;
    };
    this.opaqueCount = upload(this.opaqueMesh, opaque);
    this.cutoutCount = upload(this.cutoutMesh, cutout);
    this.eyeCount = eyes.length / 17;
    this.transCount = upload(this.transMesh, eyes.length ? eyes.concat(trans) : trans);
    this.fluidCount = upload(this.fluidMesh, fluids);
    this.meshDirty = false;
  }

  // --- Public Data & Editing API ---
  setEntities(list, { silent = false } = {}) {
    this.entities = Array.isArray(list) ? list.map((e) => structuredClone(e)) : [];
    if (this.selectedEntityIndex >= this.entities.length) this.selectedEntityIndex = -1;
    this.meshDirty = true;
    this.needsRender = true;
    if (!silent) this.onChange?.(this.getVoxels());
  }

  getEntities() {
    return this.entities.map((e) => structuredClone(e));
  }

  setTileEntities(list, { silent = false } = {}) {
    this.tileEntities = Array.isArray(list) ? list.map((te) => structuredClone(te)) : [];
    this.tileEntityMap.clear();
    for (const te of this.tileEntities) {
      if (Number.isFinite(te?.x) && Number.isFinite(te?.y) && Number.isFinite(te?.z)) {
        this.tileEntityMap.set(this._key(Math.round(te.x), Math.round(te.y), Math.round(te.z)), te);
      }
    }
    this.meshDirty = true;
    this.needsRender = true;
    if (!silent) this.onChange?.(this.getVoxels());
  }

  getTileEntities() {
    return this.tileEntities.map((te) => structuredClone(te));
  }

  getTileEntityAt(x, y, z) {
    return this.tileEntityMap.get(this._key(Math.round(x), Math.round(y), Math.round(z))) || null;
  }

  setSelectedEntityType(entityId) {
    // 实体 ID 缺省/空串/仅 minecraft: 前缀（脱前缀后为空）→ null；其它按 _normalizeId 规范化
    const raw = typeof entityId === 'string' ? entityId.trim() : '';
    if (!raw) { this.selectedEntityType = null; this.needsRender = true; return; }
    const id = raw.startsWith('minecraft:') ? raw.slice(10).trim() : raw;
    this.selectedEntityType = id || null;
    this.needsRender = true;
  }

  setSelectedEntityIndex(idx) {
    // 仅接受合法下标；先归一化（clamped），再与旧值比较：相同则提前返回，不置脏/不重建网格
    const next = Number.isInteger(idx) && idx >= 0 && idx < this.entities.length ? idx : -1;
    if (this.selectedEntityIndex === next) return;
    this.selectedEntityIndex = next;
    this.meshDirty = true;
    this.needsRender = true;
  }

  setSelectedBlockPos(pos) {
    const next = Array.isArray(pos) && pos.length === 3
      ? [Math.round(pos[0]), Math.round(pos[1]), Math.round(pos[2])]
      : null;
    const prev = this.selectedBlockPos;
    if (prev === next) return;
    if (prev && next && prev[0] === next[0] && prev[1] === next[1] && prev[2] === next[2]) return;
    this.selectedBlockPos = next;
    this.meshDirty = true;
    this.needsRender = true;
  }

  focusOnPoint(x, y, z, distance = 12) {
    this.animateCameraTo({
      target: [Number(x) || 0, Number(y) || 0, Number(z) || 0],
      distance: Math.max(6, Math.min(48, distance)),
    }, 380);
  }

  setVoxels(list, { fitCamera = true, resetHistory = true, entities, tileEntities } = {}) {
    this.voxels.clear();
    for (const item of list || []) {
      const x = Math.round(item.x), y = Math.round(item.y), z = Math.round(item.z);
      const block = this._normalizeId(item.block);
      const props = cloneProps(item.properties);
      this.voxels.set(this._key(x, y, z), props ? { x, y, z, block, properties: props } : { x, y, z, block });
    }
    this.entities = Array.isArray(entities) ? entities.map((e) => structuredClone(e)) : [];
    this.selectedEntityIndex = -1;
    this.tileEntities = Array.isArray(tileEntities) ? tileEntities.map((te) => structuredClone(te)) : [];
    this._rebuildTileEntityMap();
    if (resetHistory) { this.undoStack = []; this.redoStack = []; }
    this.maxLayerY = null;
    this.highlights.clear();
    this.selectedBlockPos = null;
    this.meshDirty = true;
    if (fitCamera) this.fitCameraToBounds();
    this.onChange?.(this.getVoxels());
  }

  getVoxels() {
    return [...this.voxels.values()].map((v) =>
      v.properties ? { x: v.x, y: v.y, z: v.z, block: v.block, properties: { ...v.properties } } : { x: v.x, y: v.y, z: v.z, block: v.block },
    );
  }

  getBounds() {
    if (this.voxels.size === 0 && this.entities.length === 0) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const v of this.voxels.values()) {
      if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z; if (v.z > maxZ) maxZ = v.z;
    }
    for (const e of this.entities) {
      if (!e) continue;
      const ex = Math.floor(Number(e.x) || 0), ey = Math.floor(Number(e.y) || 0), ez = Math.floor(Number(e.z) || 0);
      if (ex < minX) minX = ex; if (ex > maxX) maxX = ex;
      if (ey < minY) minY = ey; if (ey > maxY) maxY = ey;
      if (ez < minZ) minZ = ez; if (ez > maxZ) maxZ = ez;
    }
    return { minX, maxX, minY, maxY, minZ, maxZ };
  }

  animateCameraTo({ yaw, pitch, distance, target } = {}, durationMs = 420) {
    this.zoomTargetDistance = null;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const fromTarget = [...this.camera.target];
    const toTarget = Array.isArray(target) ? [...target] : [...fromTarget];
    const fromYaw = this.camera.yaw;
    let deltaYaw = 0;
    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      deltaYaw = ((yaw - fromYaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    }
    const fromPitch = this.camera.pitch;
    const toPitch = typeof pitch === 'number' && Number.isFinite(pitch) ? Math.max(-1.42, Math.min(1.45, pitch)) : fromPitch;
    const fromDist = this.camera.distance;
    const toDist = typeof distance === 'number' && Number.isFinite(distance) ? Math.max(5, Math.min(520, distance)) : fromDist;

    if (reduced || durationMs <= 0) {
      this.camera.target = toTarget;
      this.camera.yaw = fromYaw + deltaYaw;
      this.camera.pitch = toPitch;
      this.camera.distance = toDist;
      this.cameraAnim = null;
      this.needsRender = true;
      return;
    }
    this.cameraAnim = {
      start: performance.now(),
      duration: durationMs,
      fromTarget,
      toTarget,
      fromYaw,
      deltaYaw,
      fromPitch,
      toPitch,
      fromDist,
      toDist,
    };
    this.needsRender = true;
  }

  fitCameraToBounds({ animate = false } = {}) {
    const b = this.getBounds();
    let target;
    let distance;
    let yaw;
    let pitch;
    if (this.voxels.size === 0) {
      const span = Math.max(this.sandbox.x, this.sandbox.y, this.sandbox.z, 16);
      target = [0.5, Math.min(18, this.sandbox.y * 0.2), 0.5];
      distance = Math.min(480, Math.max(18, span * 1.45));
      yaw = Math.PI * 0.25;
      pitch = 0.5;
    } else {
      const cx = (b.minX + b.maxX + 1) * 0.5;
      const cy = (b.minY + b.maxY + 1) * 0.45;
      const cz = (b.minZ + b.maxZ + 1) * 0.5;
      const span = Math.max(b.maxX - b.minX + 1, b.maxY - b.minY + 1, b.maxZ - b.minZ + 1, 6);
      target = [cx, cy, cz];
      distance = Math.min(480, Math.max(12, span * 1.75));
      yaw = Math.PI * 0.24;
      pitch = 0.46;
    }
    if (animate) {
      this.animateCameraTo({ target, distance, yaw, pitch }, 460);
    } else {
      this.cameraAnim = null;
      this.zoomTargetDistance = null;
      this.camera.target = target;
      this.camera.distance = distance;
      this.camera.yaw = yaw;
      this.camera.pitch = pitch;
      this.needsRender = true;
    }
  }

  _rebuildTileEntityMap() {
    this.tileEntityMap.clear();
    for (const te of this.tileEntities) {
      if (Number.isFinite(te?.x) && Number.isFinite(te?.y) && Number.isFinite(te?.z)) {
        this.tileEntityMap.set(this._key(Math.round(te.x), Math.round(te.y), Math.round(te.z)), te);
      }
    }
  }

  _capUndoStack() {
    let totalEntries = this.undoStack.reduce((acc, tx) => acc + Math.max(1, tx.voxels.length), 0);
    while (this.undoStack.length > 1 && (this.undoStack.length > 100 || totalEntries > 300000)) {
      const dropped = this.undoStack.shift();
      totalEntries -= Math.max(1, dropped.voxels.length);
    }
  }

  _commitTransaction(tx, { pushUndo = true, mergeWithLast = false, emitChange = true } = {}) {
    const hasVoxels = tx.voxels && tx.voxels.length > 0;
    const hasEnt = tx.nextEntities !== undefined;
    const hasTile = tx.nextTiles !== undefined;
    if (!hasVoxels && !hasEnt && !hasTile) return;

    if (mergeWithLast && this.undoStack.length > 0) {
      const last = this.undoStack[this.undoStack.length - 1];
      if (hasVoxels) {
        const byKey = new Map(last.voxels.map((c) => [this._key(c.x, c.y, c.z), c]));
        for (const ch of tx.voxels) {
          const k = this._key(ch.x, ch.y, ch.z);
          const existing = byKey.get(k);
          if (existing) {
            existing.next = ch.next;
            existing.nextProps = cloneProps(ch.nextProps);
          } else {
            const copy = { ...ch, prevProps: cloneProps(ch.prevProps), nextProps: cloneProps(ch.nextProps) };
            byKey.set(k, copy);
            last.voxels.push(copy);
          }
        }
      }
      if (hasEnt) {
        if (last.prevEntities === undefined) last.prevEntities = tx.prevEntities;
        last.nextEntities = tx.nextEntities;
      }
      if (hasTile) {
        if (last.prevTiles === undefined) last.prevTiles = tx.prevTiles;
        last.nextTiles = tx.nextTiles;
      }
      this.redoStack = [];
    } else if (pushUndo) {
      this.undoStack.push(tx);
      this._capUndoStack();
      this.redoStack = [];
    }

    if (hasVoxels) {
      for (const ch of tx.voxels) {
        const k = this._key(ch.x, ch.y, ch.z);
        if (ch.next === null) this.voxels.delete(k);
        else {
          const props = cloneProps(ch.nextProps);
          this.voxels.set(k, props ? { x: ch.x, y: ch.y, z: ch.z, block: ch.next, properties: props } : { x: ch.x, y: ch.y, z: ch.z, block: ch.next });
        }
      }
    }
    if (hasEnt) {
      this.entities = tx.nextEntities.map((e) => structuredClone(e));
      if (this.selectedEntityIndex >= this.entities.length) this.selectedEntityIndex = -1;
    }
    if (hasTile) {
      this.tileEntities = tx.nextTiles.map((te) => structuredClone(te));
      this._rebuildTileEntityMap();
      if (this.selectedBlockPos && !this.getTileEntityAt(...this.selectedBlockPos)) {
        this.selectedBlockPos = null;
      }
    }
    this.meshDirty = true;
    this.needsRender = true;
    if (emitChange) this.onChange?.(this.getVoxels(), { fromHistory: !pushUndo && !mergeWithLast, merged: mergeWithLast });
  }

  _applyDelta(changes, pushUndo = true) {
    if (!changes.length) return;
    // Prune orphan tileEntities whenever a block is broken or changed to a different block ID
    let nextTiles;
    let prevTiles;
    const pruneKeys = new Set();
    for (const ch of changes) {
      if (ch.prev !== ch.next) {
        const k = this._key(ch.x, ch.y, ch.z);
        if (this.tileEntityMap.has(k)) pruneKeys.add(k);
      }
    }
    if (pruneKeys.size > 0) {
      prevTiles = this.getTileEntities();
      nextTiles = prevTiles.filter((te) => !pruneKeys.has(this._key(Math.round(te.x), Math.round(te.y), Math.round(te.z))));
    }
    this._commitTransaction({ voxels: changes, prevTiles, nextTiles }, { pushUndo });
  }

  _diffVoxels(nextVoxelList) {
    const nextMap = new Map();
    for (const item of nextVoxelList || []) {
      const x = Math.round(item.x), y = Math.round(item.y), z = Math.round(item.z);
      nextMap.set(this._key(x, y, z), { x, y, z, block: this._normalizeId(item.block), properties: cloneProps(item.properties) });
    }
    const changes = [];
    for (const [k, oldV] of this.voxels.entries()) {
      const newV = nextMap.get(k);
      if (!newV) {
        changes.push({ x: oldV.x, y: oldV.y, z: oldV.z, prev: oldV.block, prevProps: cloneProps(oldV.properties), next: null, nextProps: undefined });
      } else if (newV.block !== oldV.block || !propsEqual(newV.properties, oldV.properties)) {
        changes.push({
          x: oldV.x, y: oldV.y, z: oldV.z,
          prev: oldV.block, prevProps: cloneProps(oldV.properties),
          next: newV.block, nextProps: cloneProps(newV.properties),
        });
      }
    }
    for (const [k, newV] of nextMap.entries()) {
      if (!this.voxels.has(k)) {
        changes.push({
          x: newV.x, y: newV.y, z: newV.z,
          prev: null, prevProps: undefined,
          next: newV.block, nextProps: cloneProps(newV.properties),
        });
      }
    }
    return changes;
  }

  applySceneMutation({ voxels, entities, tileEntities, mergeWithLast = false, pushUndo = true } = {}) {
    const voxelChanges = voxels !== undefined ? this._diffVoxels(voxels) : [];
    const prevEntities = entities !== undefined ? this.getEntities() : undefined;
    const nextEntities = entities !== undefined ? entities.map((e) => structuredClone(e)) : undefined;
    let prevTiles = tileEntities !== undefined ? this.getTileEntities() : undefined;
    let nextTiles = tileEntities !== undefined ? tileEntities.map((te) => structuredClone(te)) : undefined;

    // If only voxels were replaced (not explicit tileEntities), also prune orphan tileEntities whose block disappeared or changed ID
    if (voxels !== undefined && tileEntities === undefined && voxelChanges.length > 0 && this.tileEntityMap.size > 0) {
      const pruneKeys = new Set();
      for (const ch of voxelChanges) {
        if (ch.prev !== ch.next && this.tileEntityMap.has(this._key(ch.x, ch.y, ch.z))) {
          pruneKeys.add(this._key(ch.x, ch.y, ch.z));
        }
      }
      if (pruneKeys.size > 0) {
        prevTiles = this.getTileEntities();
        nextTiles = prevTiles.filter((te) => !pruneKeys.has(this._key(Math.round(te.x), Math.round(te.y), Math.round(te.z))));
      }
    }

    const tx = { voxels: voxelChanges, prevEntities, nextEntities, prevTiles, nextTiles };
    const changed = voxelChanges.length + (nextEntities !== undefined ? 1 : 0) + (nextTiles !== undefined ? 1 : 0);
    if (changed > 0) this._commitTransaction(tx, { pushUndo, mergeWithLast });
    return changed;
  }

  applyReplacedVoxels(nextVoxelList) {
    const changes = this._diffVoxels(nextVoxelList);
    if (changes.length) this._applyDelta(changes, true);
    return changes.length;
  }

  _expandMirrors(x, y, z) {
    const pts = new Map();
    const add = (px, py, pz) => pts.set(this._key(px, py, pz), [px, py, pz]);
    add(x, y, z);
    if (this.mirrorX) add(-x, y, z);
    if (this.mirrorZ) add(x, y, -z);
    if (this.mirrorX && this.mirrorZ) add(-x, y, -z);
    return [...pts.values()];
  }

  placeBlockAt(x, y, z, blockId = this.selectedBlock) {
    const sb = this.getSandboxBounds();
    if (y < sb.minY || y > sb.maxY || x < sb.minX || x > sb.maxX || z < sb.minZ || z > sb.maxZ) return;
    const normId = this._normalizeId(blockId);
    const changes = [];
    for (const [px, py, pz] of this._expandMirrors(x, y, z)) {
      const oldV = this.voxels.get(this._key(px, py, pz));
      if ((oldV?.block ?? null) !== normId) {
        changes.push({ x: px, y: py, z: pz, prev: oldV?.block ?? null, prevProps: cloneProps(oldV?.properties), next: normId, nextProps: undefined });
      }
    }
    this._applyDelta(changes, true);
  }

  breakBlockAt(x, y, z) {
    const changes = [];
    for (const [px, py, pz] of this._expandMirrors(x, y, z)) {
      const oldV = this.voxels.get(this._key(px, py, pz));
      if (oldV) changes.push({ x: px, y: py, z: pz, prev: oldV.block, prevProps: cloneProps(oldV.properties), next: null, nextProps: undefined });
    }
    this._applyDelta(changes, true);
  }

  clearVoxelsUndoable() {
    if (this.voxels.size === 0 && this.entities.length === 0 && this.tileEntities.length === 0) return 0;
    const changes = [];
    for (const oldV of this.voxels.values()) {
      changes.push({ x: oldV.x, y: oldV.y, z: oldV.z, prev: oldV.block, prevProps: cloneProps(oldV.properties), next: null, nextProps: undefined });
    }
    const prevEntities = this.entities.length ? this.getEntities() : undefined;
    const nextEntities = this.entities.length ? [] : undefined;
    const prevTiles = this.tileEntities.length ? this.getTileEntities() : undefined;
    const nextTiles = this.tileEntities.length ? [] : undefined;
    this.maxLayerY = null;
    this.highlights.clear();
    this.selectedEntityIndex = -1;
    this.selectedBlockPos = null;
    this._commitTransaction({ voxels: changes, prevEntities, nextEntities, prevTiles, nextTiles }, { pushUndo: true });
    return changes.length;
  }

  undo() {
    const tx = this.undoStack.pop();
    if (!tx) return false;
    this.redoStack.push(tx);
    const reverseTx = {
      voxels: tx.voxels.map((c) => ({ x: c.x, y: c.y, z: c.z, prev: c.next, prevProps: c.nextProps, next: c.prev, nextProps: c.prevProps })),
      prevEntities: tx.nextEntities,
      nextEntities: tx.prevEntities,
      prevTiles: tx.nextTiles,
      nextTiles: tx.prevTiles,
    };
    this._commitTransaction(reverseTx, { pushUndo: false, mergeWithLast: false });
    return true;
  }

  redo() {
    const tx = this.redoStack.pop();
    if (!tx) return false;
    this.undoStack.push(tx);
    this._commitTransaction(tx, { pushUndo: false, mergeWithLast: false });
    return true;
  }

  setSelectedBlock(id) { this.selectedBlock = this._normalizeId(id); }
  setTool(tool) { this.tool = tool; this.needsRender = true; }
  setMirror({ x, z }) { if (typeof x === 'boolean') this.mirrorX = x; if (typeof z === 'boolean') this.mirrorZ = z; }
  setMaxLayerY(y) { this.maxLayerY = y === null ? null : Math.round(y); this.meshDirty = true; this.needsRender = true; }
  /**
   * 兼容旧接口：返回第一个被高亮的方块短 ID（无高亮时返回 null）。
   * 若外部直接给 `engine.highlightBlock = 'xxx'` 赋新值，会同步写入 `this.highlights`。
   */
  get highlightBlock() {
    const first = this.highlights.keys().next();
    return first.done ? null : first.value;
  }
  set highlightBlock(blockId) {
    if (!blockId) {
      this.clearHighlights();
      return;
    }
    const id = this._normalizeId(blockId);
    if (this.highlights.size === 1 && this.highlights.has(id)) return;
    this.highlights.clear();
    this.highlights.set(id, this._pickHighlightColor(id));
    this.meshDirty = true;
    this.needsRender = true;
  }

  /** 为方块挑选默认高亮对比色（基于方块主色 + 已用高亮色集合） */
  _pickHighlightColor(blockId, extraUsed = []) {
    let info = this.blockMap[blockId];
    if (!info) {
      const raw = String(blockId || '').replace(/^minecraft:/, '');
      info = this.blockMap[raw];
    }
    const blockColor = info?.color || '#888888';
    const used = [...new Set([...extraUsed, ...this.highlights.values()])];
    return normalizeHexColor(pickContrastColor(blockColor, used), '#00e5ff');
  }

  /**
   * 多材质独立高亮：一次性设置 { blockId → 高亮 hex }。
   * 接受 Map、普通对象 { [blockId]: hex }、或数组 [{ block, color }]；传 null / 空数组清空。
   * key 经 `_normalizeId()`，value 经 `normalizeHexColor()`；缺省 color 时自动挑选高对比色。
   */
  setHighlights(entries = null) {
    const next = new Map();
    const push = (block, color) => {
      const rawId = typeof block === 'string' ? block.trim() : '';
      if (!rawId) return;
      const id = this._normalizeId(rawId);
      let hex;
      if (typeof color === 'string' && color.trim()) {
        hex = normalizeHexColor(color, '#00e5ff');
      } else {
        hex = this._pickHighlightColor(id, [...next.values()]);
      }
      next.set(id, hex);
    };

    if (entries instanceof Map) {
      for (const [block, color] of entries) push(block, color);
    } else if (Array.isArray(entries)) {
      for (const item of entries) {
        if (!item) continue;
        if (Array.isArray(item)) push(item[0], item[1]);
        else push(item.block ?? item.id ?? item.blockId, item.color ?? item.hex);
      }
    } else if (entries && typeof entries === 'object') {
      for (const [block, color] of Object.entries(entries)) push(block, color);
    }

    if (this._highlightsEqual(next)) return;
    this.highlights = next;
    this.meshDirty = true;
    this.needsRender = true;
  }

  _highlightsEqual(other) {
    if (!other || other.size !== this.highlights.size) return false;
    for (const [k, v] of other) {
      if (this.highlights.get(k) !== v) return false;
    }
    return true;
  }

  /** 返回当前全部高亮：[{ block, color }]（按插入顺序） */
  getHighlights() {
    return [...this.highlights].map(([block, color]) => ({ block, color }));
  }

  /**
   * 单材质改色（轻量接口，用于拖取色器 oninput 等高频路径）：
   *   - 只更新 `this.highlights` 中已存在的 `id` 值（不重建 Map、不改动其他高亮项、不重算配色）
   *   - 若该 id 不在当前高亮集合中，或规范化后颜色与现值相同 → 提前返回，不置脏
   *   - 仅把 `meshDirty/needsRender` 置真，由下一帧 `_render()` 统一重建顶点并上传
   * @param {string} blockId
   * @param {string} color
   * @returns {boolean} 是否发生了实际改动
   */
  setHighlightColor(blockId, color) {
    const id = this._normalizeId(blockId);
    const hex = normalizeHexColor(color, '#00e5ff');
    if (!this.highlights.has(id)) return false;
    if (this.highlights.get(id) === hex) return false;
    this.highlights.set(id, hex);
    this.meshDirty = true;
    this.needsRender = true;
    return true;
  }

  /** 清空全部高亮 */
  clearHighlights() {
    if (this.highlights.size === 0) return;
    this.highlights.clear();
    this.meshDirty = true;
    this.needsRender = true;
  }

  /**
   * 旧接口（向后兼容）：
   *   - blockId 为 falsy → 清空全部高亮
   *   - 否则设为单项高亮；未传 color 时自动用 pickContrastColor() 挑高对比色（不再死白）
   *   - 若结果与当前完全相同（同一 blockId 且色未变）→ 提前返回，不置脏、不重建
   */
  setHighlightBlock(blockId, color = null) {
    if (!blockId) {
      this.clearHighlights();
      return;
    }
    const id = this._normalizeId(blockId);
    let hex;
    if (typeof color === 'string' && color.trim()) {
      hex = normalizeHexColor(color, '#00e5ff');
    } else {
      // 单项高亮：同一 blockId 重复选中时保留既有配色（不重新挑色），避免交替变色
      if (this.highlights.size === 1 && this.highlights.has(id)) {
        hex = this.highlights.get(id);
      } else {
        // 不与自身旧色冲突，但避开其他已用高亮色
        hex = this._pickHighlightColor(id, this.highlights.has(id) ? [] : [...this.highlights.values()]);
      }
    }
    const next = new Map([[id, hex]]);
    if (this._highlightsEqual(next)) return;
    this.highlights = next;
    this.meshDirty = true;
    this.needsRender = true;
  }
  setNightMode(enabled) { this.nightMode = Boolean(enabled); this.needsRender = true; }
  setAutoRotate(enabled) { this.autoRotate = Boolean(enabled); this.needsRender = true; }

  _raycastEntity(p0, dx, dy, dz, maxT) {
    let bestT = maxT;
    let bestIdx = -1;
    for (let i = 0; i < this.entities.length; i++) {
      const ent = this.entities[i];
      if (!ent) continue;
      if (this.maxLayerY !== null && Math.floor(ent.y) > this.maxLayerY) continue;
      const b = this._entityBounds(ent);
      let tmin = 0;
      let tmax = bestT;
      const axes = [
        [p0[0], dx, b.minX, b.maxX],
        [p0[1], dy, b.minY, b.maxY],
        [p0[2], dz, b.minZ, b.maxZ],
      ];
      let hit = true;
      for (const [o, d, lo, hi] of axes) {
        if (Math.abs(d) < 1e-7) {
          if (o < lo || o > hi) { hit = false; break; }
        } else {
          let t1 = (lo - o) / d;
          let t2 = (hi - o) / d;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          tmin = Math.max(tmin, t1);
          tmax = Math.min(tmax, t2);
          if (tmin > tmax) { hit = false; break; }
        }
      }
      if (hit && tmin >= 0 && tmin < bestT) {
        bestT = tmin;
        bestIdx = i;
      }
    }
    return bestIdx >= 0 ? { index: bestIdx, entity: this.entities[bestIdx], t: bestT } : null;
  }

  _raycast(clientX, clientY) {
    if (!this.lastInvVP) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    const p0 = unproject(ndcX, ndcY, -1, this.lastInvVP);
    const p1 = unproject(ndcX, ndcY, 1, this.lastInvVP);
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;

    let vx = Math.floor(p0[0]), vy = Math.floor(p0[1]), vz = Math.floor(p0[2]);
    const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1, stepZ = dz > 0 ? 1 : -1;
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let tMaxX = dx !== 0 ? ((dx > 0 ? vx + 1 - p0[0] : p0[0] - vx) * tDeltaX) : Infinity;
    let tMaxY = dy !== 0 ? ((dy > 0 ? vy + 1 - p0[1] : p0[1] - vy) * tDeltaY) : Infinity;
    let tMaxZ = dz !== 0 ? ((dz > 0 ? vz + 1 - p0[2] : p0[2] - vz) * tDeltaZ) : Infinity;

    let lastNormal = [0, 1, 0], t = 0;
    const maxRayDist = Math.max(220, Math.hypot(this.sandbox.x, this.sandbox.y, this.sandbox.z) * 2.5);
    const maxSteps = Math.min(500, Math.round(maxRayDist * 1.4));
    let blockHit = null;
    let blockT = maxRayDist;

    for (let i = 0; i < maxSteps; i++) {
      const v = this.voxels.get(this._key(vx, vy, vz));
      if (this._isVisibleVoxel(v)) {
        blockT = t;
        blockHit = {
          hit: [vx, vy, vz],
          normal: lastNormal,
          place: [vx + lastNormal[0], vy + lastNormal[1], vz + lastNormal[2]],
          block: v.block,
          properties: v.properties,
          tileEntity: this.getTileEntityAt(vx, vy, vz),
          isGround: false,
        };
        break;
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) { vx += stepX; t = tMaxX; tMaxX += tDeltaX; lastNormal = [-stepX, 0, 0]; }
      else if (tMaxY < tMaxZ) { vy += stepY; t = tMaxY; tMaxY += tDeltaY; lastNormal = [0, -stepY, 0]; }
      else { vz += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; lastNormal = [0, 0, -stepZ]; }
      if (t > maxRayDist) break;
    }

    if (!blockHit && Math.abs(dy) > 1e-5) {
      const tg = -p0[1] / dy;
      if (tg > 0 && tg < maxRayDist) {
        const sb = this.getSandboxBounds();
        const gx = Math.floor(p0[0] + dx * tg), gz = Math.floor(p0[2] + dz * tg);
        if (gx >= sb.minX && gx <= sb.maxX && gz >= sb.minZ && gz <= sb.maxZ) {
          blockT = tg;
          blockHit = { hit: null, normal: [0, 1, 0], place: [gx, 0, gz], block: null, isGround: true };
        }
      }
    }

    // Check entities (allow slight bias so minecarts sitting inside rail blocks are easy to select)
    const entHit = this._raycastEntity(p0, dx, dy, dz, blockT + 0.35);
    if (entHit) {
      return {
        ...(blockHit || { hit: null, normal: [0, 1, 0], place: null, block: null, isGround: false }),
        hitEntity: entHit.entity,
        hitEntityIndex: entHit.index,
      };
    }
    return blockHit;
  }

  _bindInput() {
    const c = this.canvas;
    this._onContextMenu = (e) => e.preventDefault();
    this._onPointerDown = (e) => {
      this.cameraAnim = null;
      this.pointer.down = true; this.pointer.button = e.button;
      this.pointer.sx = this.pointer.lx = e.clientX; this.pointer.sy = this.pointer.ly = e.clientY;
      this.pointer.dragged = false;
      c.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (this.pointer.down) {
        const dx = e.clientX - this.pointer.lx, dy = e.clientY - this.pointer.ly;
        this.pointer.lx = e.clientX; this.pointer.ly = e.clientY;
        if (Math.hypot(e.clientX - this.pointer.sx, e.clientY - this.pointer.sy) > 4) this.pointer.dragged = true;
        if (this.pointer.dragged) {
          if (this.pointer.button === 1 || e.shiftKey) {
            const scale = this.camera.distance * 0.0018;
            this.camera.target[0] -= Math.cos(this.camera.yaw) * dx * scale;
            this.camera.target[2] += Math.sin(this.camera.yaw) * dx * scale;
            const maxPanY = Math.max(128, this.sandbox.y + 16);
            this.camera.target[1] = Math.max(-2, Math.min(maxPanY, this.camera.target[1] + dy * scale));
          } else if (this.pointer.button === 0 || this.pointer.button === 2) {
            this.camera.yaw -= dx * 0.0075;
            this.camera.pitch = Math.max(-1.42, Math.min(1.45, this.camera.pitch + dy * 0.0075));
          }
          this.needsRender = true;
        }
      } else if (this.showLight == null && e.target === this.canvas) {
        const nextHover = this._raycast(e.clientX, e.clientY);
        const nextKey = `${nextHover?.hitEntityIndex ?? -1}|${nextHover?.hit?.join(',') || ''}|${nextHover?.place?.join(',') || ''}`;
        const prevKey = `${this.hover?.hitEntityIndex ?? -1}|${this.hover?.hit?.join(',') || ''}|${this.hover?.place?.join(',') || ''}`;
        if (nextKey !== prevKey) {
          this.needsRender = true;
        }
        this.hover = nextHover;
        this.onHoverChange?.(this.hover);
      } else if (this.hover) {
        this.hover = null;
        this.needsRender = true;
        this.onHoverChange?.(null);
      }
    };
    this._onPointerLeave = () => {
      if (!this.pointer.down && this.hover) {
        this.hover = null;
        this.needsRender = true;
        this.onHoverChange?.(null);
      }
    };
    this._onPointerUp = (e) => {
      if (!this.pointer.down) return;
      const wasDrag = this.pointer.dragged, btn = this.pointer.button;
      this.pointer.down = false;
      if (wasDrag || this.showLight != null) return;
      const hit = this._raycast(e.clientX, e.clientY);
      this.hover = hit;
      if (!hit) return;
      if (btn === 1 || (btn === 0 && (e.altKey || this.tool === 'pick'))) {
        if (hit.hitEntity) {
          this.setSelectedEntityIndex(hit.hitEntityIndex);
          this.onSelectEntity?.(hit.hitEntityIndex, hit.hitEntity);
        } else if (hit.block) {
          this.setSelectedBlock(hit.block);
          this.onPickBlock?.(hit.block, hit);
        }
      } else if (btn === 2 || (btn === 0 && this.tool === 'break')) {
        if (hit.hitEntity) this.onBreakEntity?.(hit.hitEntityIndex, hit.hitEntity);
        else if (hit.hit) this.breakBlockAt(...hit.hit);
      } else if (btn === 0 && this.tool === 'paint') {
        if (hit.hit) this.placeBlockAt(...hit.hit, this.selectedBlock);
      } else if (btn === 0 && this.tool === 'place') {
        if (this.selectedEntityType) {
          if (hit.hitEntity && !e.shiftKey) {
            this.setSelectedEntityIndex(hit.hitEntityIndex);
            this.onSelectEntity?.(hit.hitEntityIndex, hit.hitEntity);
          } else {
            this.onPlaceEntity?.(hit, this.selectedEntityType);
          }
        } else if (hit.hitEntity) {
          this.setSelectedEntityIndex(hit.hitEntityIndex);
          this.onSelectEntity?.(hit.hitEntityIndex, hit.hitEntity);
        } else if (hit.tileEntity && (hit.tileEntity.items?.length || hit.tileEntity.signText?.length || hit.tileEntity.command) && e.ctrlKey) {
          this.onInspectBlock?.(hit);
        } else if (hit.place) {
          this.placeBlockAt(...hit.place, this.selectedBlock);
        }
      }
    };
    this._onWheel = (e) => {
      e.preventDefault();
      this.cameraAnim = null;
      const base = this.zoomTargetDistance ?? this.camera.distance;
      const factor = e.deltaY > 0 ? 1.11 : 0.90;
      this.zoomTargetDistance = Math.max(5, Math.min(520, base * factor));
      this.needsRender = true;
    };
    this._onResize = () => this.resize();
    this._onContextLost = (e) => { e.preventDefault(); this.contextLost = true; };
    this._onContextRestored = () => { this.contextLost = false; this.meshDirty = true; this.needsRender = true; };

    c.addEventListener('contextmenu', this._onContextMenu);
    c.addEventListener('pointerdown', this._onPointerDown);
    c.addEventListener('pointerleave', this._onPointerLeave);
    c.addEventListener('webglcontextlost', this._onContextLost);
    c.addEventListener('webglcontextrestored', this._onContextRestored);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    c.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('resize', this._onResize);
  }

  resize() {
    if (this.disposed) return;
    // The full-screen dialog fills the viewport. Avoid a forced layout on entry
    // and bound MSAA buffer allocation on high-DPI displays. PNG uses captureFrame.
    const presenting = this.showLight != null;
    const width = presenting ? window.innerWidth : this.canvas.clientWidth;
    const height = presenting ? window.innerHeight : this.canvas.clientHeight;
    const limit = presenting ? Math.sqrt(2073600 / Math.max(1, width * height)) : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, limit);
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.gl.viewport(0, 0, w, h);
    this.needsRender = true;
  }

  _drawWireframeBounds(x0, y0, z0, x1, y1, z1, color) {
    const [r, g, b, a] = color;
    const segs = [
      [x0, y0, z0, x1, y0, z0], [x1, y0, z0, x1, y0, z1], [x1, y0, z1, x0, y0, z1], [x0, y0, z1, x0, y0, z0],
      [x0, y1, z0, x1, y1, z0], [x1, y1, z0, x1, y1, z1], [x1, y1, z1, x0, y1, z1], [x0, y1, z1, x0, y1, z0],
      [x0, y0, z0, x0, y1, z0], [x1, y0, z0, x1, y1, z0], [x1, y0, z1, x1, y1, z1], [x0, y0, z1, x0, y1, z1],
    ];
    const verts = [];
    for (const [ax, ay, az, bx, by, bz] of segs) verts.push(ax, ay, az, r, g, b, a, bx, by, bz, r, g, b, a);
    const gl = this.gl;
    gl.bindVertexArray(this.hoverMesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverMesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STREAM_DRAW);
    gl.drawArrays(gl.LINES, 0, verts.length / 7);
  }

  _drawWireframeBox(x, y, z, color) {
    const e = 0.008;
    this._drawWireframeBounds(x - e, y - e, z - e, x + 1 + e, y + 1 + e, z + 1 + e, color);
  }

  start() {
    if (this.rafId !== null || this.disposed) return;
    const loop = () => { if (this.disposed) return; this.rafId = requestAnimationFrame(loop); this._render(); };
    this.rafId = requestAnimationFrame(loop);
  }

  captureFrame(ctx) {
    const {width, height} = ctx.canvas;
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error('显卡上下文已丢失');
    try {
      this.canvas.width = width;
      this.canvas.height = height;
      if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height)
        throw new Error('显卡无法输出该尺寸，请降低分辨率');
      gl.viewport(0,0,width,height);
      this.needsRender = true;
      this._render();
      if (gl.isContextLost()) throw new Error('显存不足，请降低分辨率');
      ctx.drawImage(this.canvas,0,0);
    } finally {
      this.resize();
      this._render();
    }
  }

  _render() {
    if (this.contextLost) return;
    const nightGoal = this.nightMode ? 1.0 : 0.0;
    const nightAnimating = Math.abs(nightGoal - this.nightBlend) >= 0.005;
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const activeAnim = Boolean(
      this.meshDirty ||
      this.needsRender ||
      this.cameraAnim ||
      this.zoomTargetDistance !== null ||
      (this.autoRotate && !this.pointer.down) ||
      (this.showLight == null && this.highlights.size > 0) ||
      (this.hasAnimatedFluid && !reducedMotion) ||
      nightAnimating,
    );
    if (!activeAnim) return;
    this.needsRender = false;

    if (this.meshDirty) this._rebuildMesh();

    // Smooth camera preset / fit easing (easeOutQuart)
    if (this.cameraAnim) {
      const a = this.cameraAnim;
      const rawT = Math.min(1, (performance.now() - a.start) / Math.max(1, a.duration));
      const t = 1 - Math.pow(1 - rawT, 4);
      this.camera.target[0] = a.fromTarget[0] + (a.toTarget[0] - a.fromTarget[0]) * t;
      this.camera.target[1] = a.fromTarget[1] + (a.toTarget[1] - a.fromTarget[1]) * t;
      this.camera.target[2] = a.fromTarget[2] + (a.toTarget[2] - a.fromTarget[2]) * t;
      this.camera.yaw = a.fromYaw + a.deltaYaw * t;
      this.camera.pitch = a.fromPitch + (a.toPitch - a.fromPitch) * t;
      this.camera.distance = a.fromDist + (a.toDist - a.fromDist) * t;
      if (rawT >= 1) this.cameraAnim = null;
    } else if (this.autoRotate && !this.pointer.down) {
      this.camera.yaw += 0.0036;
    }

    // Smooth wheel zoom inertia
    if (this.zoomTargetDistance !== null) {
      const diff = this.zoomTargetDistance - this.camera.distance;
      if (Math.abs(diff) < 0.02) {
        this.camera.distance = this.zoomTargetDistance;
        this.zoomTargetDistance = null;
      } else {
        this.camera.distance += diff * 0.22;
      }
    }

    // Smooth day/night lighting & sky cross-fade
    const nightDiff = nightGoal - this.nightBlend;
    if (Math.abs(nightDiff) < 0.005) this.nightBlend = nightGoal;
    else this.nightBlend += nightDiff * 0.14;

    const gl = this.gl;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const cp = Math.cos(this.camera.pitch);
    const eye = [
      this.camera.target[0] + this.camera.distance * cp * Math.sin(this.camera.yaw),
      this.camera.target[1] + this.camera.distance * Math.sin(this.camera.pitch),
      this.camera.target[2] + this.camera.distance * cp * Math.cos(this.camera.yaw),
    ];

    const farPlane = Math.max(960, this.camera.distance * 4.5);
    const proj = mat4Perspective((48 * Math.PI) / 180, aspect, 0.2, farPlane);
    const view = mat4LookAt(eye, this.camera.target, [0, 1, 0]);
    const vp = mat4Multiply(proj, view);
    this.lastInvVP = mat4Invert(vp);

    const nb = this.showLight ?? this.nightBlend;
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // 1. Grid
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.lineProg);
    gl.uniformMatrix4fv(this.lineLoc.uViewProj, false, vp);
    gl.uniform1f(this.lineLoc.uGridMode, 1.0);
    gl.uniform1f(this.lineLoc.uNightFactor, nb);
    gl.bindVertexArray(this.gridMesh.vao);
    if (this.showLight == null) gl.drawArrays(gl.LINES, 0, this.gridCount);

    // Common voxel uniforms
    gl.useProgram(this.voxelProg);
    gl.uniformMatrix4fv(this.voxelLoc.uViewProj, false, vp);
    gl.uniform3fv(this.voxelLoc.uCamPos, eye);
    gl.uniform3f(this.voxelLoc.uSunDir, 0.55, 0.85, 0.42);
    gl.uniform1f(this.voxelLoc.uNightFactor, nb);
    gl.uniform1f(this.voxelLoc.uHighlightMode, this.showLight == null && this.highlights.size > 0 ? 1.0 : 0.0);
    gl.uniform1f(this.voxelLoc.uTime, (performance.now() - this.startTime) * 0.001);
    const fogStart = Math.max(70.0, this.camera.distance * 1.45);
    gl.uniform1f(this.voxelLoc.uFogStart, fogStart);
    gl.uniform1f(this.voxelLoc.uFogRange, Math.max(140.0, fogStart * 1.6));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(this.voxelLoc.uAtlas, 0);

    // 2. Opaque Full Cubes (culled back faces)
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.uniform1f(this.voxelLoc.uAlphaCutoff, 0.5);
    if (this.opaqueCount > 0) {
      gl.bindVertexArray(this.opaqueMesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.opaqueCount);
    }

    // 3. Cutout & Non-Cubic Models (rails, redstone wire, hoppers, slabs, stairs, leaves, torches, trapdoors)
    gl.disable(gl.CULL_FACE);
    gl.uniform1f(this.voxelLoc.uAlphaCutoff, 0.35);
    if (this.cutoutCount > 0) {
      gl.bindVertexArray(this.cutoutMesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.cutoutCount);
    }

    // 4. Semi-Translucent (slime, honey, stained glass, ice, indicators)
    if (this.transCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.uniform1f(this.voxelLoc.uAlphaCutoff, 0.05);
      gl.bindVertexArray(this.transMesh.vao);
      if (this.eyeCount) {
        gl.depthFunc(gl.LEQUAL);
        gl.drawArrays(gl.TRIANGLES, 0, this.eyeCount);
        gl.depthFunc(gl.LESS);
      }
      gl.drawArrays(gl.TRIANGLES, this.eyeCount, this.transCount - this.eyeCount);
      gl.depthMask(true);
    }

    // 4b. Animated Flowing Fluids (water, flowing water, waterfalls, waterlogged interiors, lava)
    if (this.fluidCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.useProgram(this.fluidProg);
      gl.uniformMatrix4fv(this.fluidLoc.uViewProj, false, vp);
      gl.uniform2f(this.fluidLoc.uTileSize, 16 / this.atlasW, 16 / this.atlasH);
      gl.uniform3fv(this.fluidLoc.uCamPos, eye);
      gl.uniform3f(this.fluidLoc.uSunDir, 0.55, 0.85, 0.42);
      gl.uniform1f(this.fluidLoc.uNightFactor, nb);
      gl.uniform1f(this.fluidLoc.uHighlightMode, this.showLight == null && this.highlights.size > 0 ? 1.0 : 0.0);
      gl.uniform1f(this.fluidLoc.uTime, (performance.now() - this.startTime) * 0.001);
      gl.uniform1f(this.fluidLoc.uFogStart, fogStart);
      gl.uniform1f(this.fluidLoc.uFogRange, Math.max(140.0, fogStart * 1.6));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1i(this.fluidLoc.uAtlas, 0);
      gl.bindVertexArray(this.fluidMesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, this.fluidCount);
      gl.depthMask(true);
    }

    // 5. Hover, Selected Entity & Selected Container Wireframe (respect Y-slice visibility!)
    const selectedEntObj = this.selectedEntityIndex >= 0 ? this.entities[this.selectedEntityIndex] : null;
    const hasSelectedEntity = Boolean(
      selectedEntObj && (this.maxLayerY === null || Math.floor(selectedEntObj.y) <= this.maxLayerY),
    );
    const hasSelectedBlock = Boolean(
      this.selectedBlockPos && (this.maxLayerY === null || this.selectedBlockPos[1] <= this.maxLayerY),
    );
    if (this.showLight == null && (this.hover || hasSelectedEntity || hasSelectedBlock)) {
      gl.enable(gl.BLEND);
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.lineLoc.uViewProj, false, vp);
      gl.uniform1f(this.lineLoc.uGridMode, 0.0);
      gl.uniform1f(this.lineLoc.uNightFactor, nb);
      const breakCol = [0.76, 0.76, 0.76, 0.96];
      const editCol = [0.90, 0.90, 0.90, 0.90];
      const placeCol = [1.0, 1.0, 1.0, 0.96];
      if (hasSelectedEntity) {
        const b = this._entityBounds(selectedEntObj);
        this._drawWireframeBounds(b.minX - 0.02, b.minY - 0.01, b.minZ - 0.02, b.maxX + 0.02, b.maxY + 0.02, b.maxZ + 0.02, placeCol);
      }
      if (hasSelectedBlock) {
        this._drawWireframeBox(...this.selectedBlockPos, [0.96, 0.96, 0.96, 0.92]);
      }
      if (this.hover) {
        if (this.hover.hitEntity) {
          const b = this._entityBounds(this.hover.hitEntity);
          this._drawWireframeBounds(b.minX - 0.015, b.minY - 0.01, b.minZ - 0.015, b.maxX + 0.015, b.maxY + 0.015, b.maxZ + 0.015, this.tool === 'break' ? breakCol : placeCol);
        } else if (this.tool === 'break' && this.hover.hit) this._drawWireframeBox(...this.hover.hit, breakCol);
        else if ((this.tool === 'paint' || this.tool === 'pick') && this.hover.hit) this._drawWireframeBox(...this.hover.hit, editCol);
        else if (this.hover.place) this._drawWireframeBox(...this.hover.place, placeCol);
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('resize', this._onResize);
    const gl = this.gl;
    if (gl) {
      for (const m of [this.opaqueMesh, this.cutoutMesh, this.transMesh, this.fluidMesh, this.gridMesh, this.hoverMesh]) {
        if (m?.vbo) gl.deleteBuffer(m.vbo);
        if (m?.vao) gl.deleteVertexArray(m.vao);
      }
      if (this.atlasTex) gl.deleteTexture(this.atlasTex);
      if (this.voxelProg) gl.deleteProgram(this.voxelProg);
      if (this.fluidProg) gl.deleteProgram(this.fluidProg);
      if (this.lineProg) gl.deleteProgram(this.lineProg);
    }
  }
}
