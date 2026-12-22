import { MAX_BLOCKS, MAX_SIDE } from './limits.js';
export function fitSize(w,h,d,aspect) {
  const scale = Math.min(1, Math.sqrt(MAX_BLOCKS / (w*h*d)));
  if (aspect) {
    const axis = aspect >= 1 ? 'w' : 'h';
    for (let n = Math.floor(Math.max(w,h)*scale); n >= 8; n--) {
      const pair = lockedSize(axis, n, aspect);
      if (pair[0]*pair[1]*d <= MAX_BLOCKS) return pair;
    }
  }
  return [Math.max(8,Math.floor(w*scale)), Math.max(8,Math.floor(h*scale))];
}

// Split after diffusion, preserving empty margins and row-major tile positions.
export function splitMaps(result) {
  const {width,height,voxels,orientation,depth} = result;
  if (orientation !== 'horizontal' || depth !== 1 || width%128 || height%128) return [];
  const cols = width/128;
  const tiles = Array.from({length:cols*height/128}, (_,i) => ({
    label: `第${1+Math.floor(i/cols)}行 第${1+i%cols}列`, voxels:[],
  }));
  for (const cell of voxels) {
    const x = cell.x+width/2, z = cell.z+height/2;
    tiles[Math.floor(z/128)*cols+Math.floor(x/128)].voxels.push({...cell,x:x%128-64,z:z%128-64});
  }
  return tiles;
}

// If the other side reaches a limit, adjust the edited side as well.
export function lockedSize(axis, value, aspect) {
  const clamp = n => Math.min(MAX_SIDE, Math.max(8, Math.round(n)));
  const ratio = axis === 'w' ? aspect : 1 / aspect;
  let primary = clamp(value);
  const other = primary / ratio;
  if (other < 8 || other > MAX_SIDE) primary = clamp(clamp(other) * ratio);
  return axis === 'w' ? [primary, clamp(other)] : [clamp(other), primary];
}
