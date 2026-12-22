import test from 'node:test';
import assert from 'node:assert/strict';
import {splitMaps,fitSize,lockedSize} from '../public/modules/map-art.js';

test('locked image dimensions adjust both sides at the size limits', () => {
  assert.deepEqual(lockedSize('h',512,16/9), [512,288]);
  assert.deepEqual(lockedSize('w',512,9/16), [288,512]);
  assert.deepEqual(lockedSize('w',8,2), [16,8]);
  assert.deepEqual(lockedSize('h',8,0.5), [8,16]);
  assert.deepEqual(lockedSize('h',72,16/9), [128,72]);
  assert.deepEqual(lockedSize('w',64,100), [512,8]);
  const [w,h] = fitSize(512,288,16,16/9);
  assert.equal(h, Math.round(w*9/16));
  assert.ok(w*h*16 <= 262144);
});
import {convertRgbaToVoxels} from '../public/modules/pixel-converter.js';

const opts = {rgba:new Uint8ClampedArray([255,255,255,255]),srcWidth:1,srcHeight:1,
  orientation:'horizontal',largeCanvas:true,palette:[{id:'snow',color:'#ffffff'}]};
test('2×2 map mosaic preserves every pixel and tile bounds',()=>{
  const image = convertRgbaToVoxels({...opts,width:256,height:256,maxVoxels:65536});
  assert.equal(image.truncated,false);
  const tiles = splitMaps(image);
  assert.equal(tiles.length,4);
  for(const t of tiles) {
    assert.equal(t.voxels.length,16384);
    assert.deepEqual([t.voxels[0].x,t.voxels.at(-1).z],[-64,63]);
  }
});
test('exact budget accepted, excess blocked, suggested dimensions fit',()=>{
  for (const d of [1,4,16]) {
    const [w,h]=fitSize(512,512,d);
    assert.ok(w*h*d<=262144);
  }
  const r=convertRgbaToVoxels({...opts,width:512,height:256,depth:2});
  assert.equal(r.truncated,false);
  const big=convertRgbaToVoxels({...opts,width:512,height:257,depth:2});
  assert.equal(big.truncated,true);
  assert.equal(big.previewRgba.at(-1),255);
});

test('material preference affects colour matching even with identical colours',()=>{
  const palette=[{id:'rare',color:'#ffffff',penalty:10},{id:'common',color:'#ffffff',penalty:1}];
  const result=convertRgbaToVoxels({...opts,palette,width:8,height:8});
  assert.equal(result.voxels[0].block,'common');
});

test('full 512×512 vertical wall imports without rescaling',()=>{
  const wall = {...opts,orientation:'vertical',width:512,height:512};
  assert.equal(convertRgbaToVoxels(wall).truncated,false);
  const [width,height] = fitSize(512,512,1);
  const result = convertRgbaToVoxels({...wall,width,height});
  assert.deepEqual([width,height,result.totalBlocks,result.truncated],[512,512,262144,false]);
  assert.equal(result.voxels.at(-1).y,0);
});
