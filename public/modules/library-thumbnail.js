import { resolveBlockInfo } from './blocks.js';

const pending = new Map();
const visible = new Set();
const cache = new Map();
let busy = false;

const observer = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (isIntersecting && pending.has(target)) visible.add(target);
    else visible.delete(target);
  }
  pump();
});

export function clearThumbnails(list) {
  for (const canvas of list.querySelectorAll('.library-thumb')) {
    observer.unobserve(canvas);
    visible.delete(canvas);
    pending.delete(canvas);
  }
}

export function thumbnail(url, fetchData, version) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 160;
  canvas.className = 'library-thumb';
  canvas.setAttribute('aria-hidden', 'true');
  const key = version && url + '@' + version;
  const cached = cache.get(key);
  if (cached) canvas.getContext('2d').drawImage(cached, 0, 0);
  else {
    pending.set(canvas, {url, fetchData, key});
    observer.observe(canvas);
  }
  return canvas;
}

// Decode only visible entries, one at a time to bound memory on large libraries.
async function pump() {
  if (busy) return;
  busy = true;
  while (visible.size) {
    const canvas = visible.values().next().value;
    visible.delete(canvas);
    observer.unobserve(canvas);
    const {url, fetchData, key} = pending.get(canvas);
    pending.delete(canvas);
    if (!canvas.isConnected) continue;
    try {
      const data = await fetchData(url);
      if (!canvas.isConnected) continue;
      draw(canvas, data);
      if (key) {
        if (cache.size >= 64) cache.delete(cache.keys().next().value);
        cache.set(key, canvas.cloneNode(false));
        cache.get(key).getContext('2d').drawImage(canvas, 0, 0);
      }
    } catch {
      placeholder(canvas, '无预览');
    }
  }
  busy = false;
}

function placeholder(canvas, label) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#8594a6';
  ctx.font = '26px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, 80, 89);
}

function draw(canvas, {voxels, entities}) {
  if (!voxels.length) return placeholder(canvas, entities?.length ? '仅实体' : '空蓝图');
  const ctx = canvas.getContext('2d');
  const colors = new Map();
  const color = block => {
    if (!colors.has(block)) colors.set(block, resolveBlockInfo(block).color || '#8993a1');
    return colors.get(block);
  };
  const min = {}, size = {};
  for (const axis of ['x','y','z']) {
    let lo = Infinity, hi = -Infinity;
    for (const v of voxels) {
      lo = Math.min(lo, v[axis]);
      hi = Math.max(hi, v[axis]);
    }
    min[axis] = lo;
    size[axis] = hi - lo + 1;
  }
  const {x,y,z} = size;
  // Face maps and vertical pixel art straight on.
  const flat = Math.min(x,y,z) === 1;
  const width = flat ? (x === 1 ? z : x) : x + z;
  const height = flat ? (y === 1 ? z : y) : (x + z) / 2 + y * 1.15;
  const scale = 148 / Math.max(width, height);
  ctx.translate(80 - width * scale / 2, 80 - height * scale / 2);
  ctx.scale(scale, scale);
  if (flat) {
    for (const v of voxels) {
      ctx.fillStyle = color(v.block);
      ctx.fillRect(x === 1 ? v.z-min.z : v.x-min.x,
        y === 1 ? v.z-min.z : y-1-v.y+min.y, 1 + 0.45/scale, 1 + 0.45/scale);
    }
    return;
  }
  const cube = new Path2D('M0 0 L1 .5 V1.65 L0 2.15 L-1 1.65 V.5 Z');
  const left = new Path2D('M-1 .5 L0 1 V2.15 L-1 1.65 Z');
  const right = new Path2D('M1 .5 L0 1 V2.15 L1 1.65 Z');
  voxels.sort((a,b) => (a.x+a.y+a.z)-(b.x+b.y+b.z));
  for (const v of voxels) {
    const u = v.x-min.x, w = v.z-min.z;
    ctx.save();
    ctx.translate(z+u-w, (u+w)/2 + (y-1-v.y+min.y)*1.15);
    ctx.fillStyle = color(v.block);
    ctx.fill(cube);
    ctx.fillStyle = '#0002';
    ctx.fill(left);
    ctx.fillStyle = '#0005';
    ctx.fill(right);
    ctx.restore();
  }
}
