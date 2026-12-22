import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETTE_MODES,
  MODE_WEIGHTS,
  normalizeMode,
  isSurvivalObtainable,
  estimateBlockCost,
  isSurvivalEasy,
  textureFidelity,
  blockCost,
  rankBlocks,
} from '../public/modules/pixel-palette-ui.js';

test('方案键与权重固定且归一化回退到 balanced', () => {
  assert.deepEqual(PALETTE_MODES, ['balanced', 'cheap', 'quality']);
  assert.equal(normalizeMode('cheap'), 'cheap');
  assert.equal(normalizeMode('quality'), 'quality');
  assert.equal(normalizeMode('balanced'), 'balanced');
  assert.equal(normalizeMode('unknown'), 'balanced');
  assert.equal(normalizeMode(null), 'balanced');

  for (const mode of PALETTE_MODES) {
    const weights = MODE_WEIGHTS[mode];
    assert.equal(typeof weights.acquisition, 'number');
    assert.equal(typeof weights.fidelity, 'number');
    assert.ok(Math.abs(weights.acquisition + weights.fidelity - 1) < 1e-9);
  }
  assert.ok(MODE_WEIGHTS.cheap.acquisition > MODE_WEIGHTS.balanced.acquisition);
  assert.ok(MODE_WEIGHTS.quality.fidelity > MODE_WEIGHTS.balanced.fidelity);
  assert.ok(Object.isFrozen(MODE_WEIGHTS));
  assert.ok(Object.isFrozen(MODE_WEIGHTS.cheap));
});

test('生存可获取性与不可获取方块识别', () => {
  for (const id of ['bedrock', 'barrier', 'spawner', 'reinforced_deepslate', 'budding_amethyst']) {
    assert.equal(isSurvivalObtainable({ id }), false, id);
  }
  for (const id of ['stone', 'white_wool', 'oak_planks', 'white_concrete', 'diamond_block']) {
    assert.equal(isSurvivalObtainable({ id }), true, id);
  }
  assert.equal(isSurvivalObtainable({ id: 'stone', creativeOnly: true }), false);
  assert.equal(isSurvivalObtainable({ id: 'stone', survivalObtainable: false }), false);
  assert.equal(isSurvivalObtainable('infested_stone'), false);
});

test('生存易得复选框依据成本阈值稳定分类', () => {
  for (const id of ['stone', 'cobblestone', 'oak_planks', 'white_wool', 'white_concrete', 'terracotta']) {
    assert.equal(isSurvivalEasy({ id }), true, id);
  }
  for (const id of ['diamond_block', 'emerald_block', 'obsidian', 'sea_lantern', 'bedrock']) {
    assert.equal(isSurvivalEasy({ id }), false, id);
  }
  assert.equal(isSurvivalEasy({ id: 'stone', survivalEasy: false }), false);
  assert.equal(isSurvivalEasy({ id: 'diamond_block', survivalEasy: true }), true);
  assert.equal(isSurvivalEasy({ id: 'stone', cost: 5, survivalEasy: false }), false);
  assert.equal(estimateBlockCost({ id: 'stone', cost: 5, survivalEasy: false }), 60);
});

test('获取成本保持在 0..100 并有明确稀有度顺序', () => {
  const cheap = estimateBlockCost({ id: 'cobblestone' });
  const common = estimateBlockCost({ id: 'white_concrete' });
  const expensive = estimateBlockCost({ id: 'diamond_block' });
  const impossible = estimateBlockCost({ id: 'bedrock' });

  assert.ok(cheap < common);
  assert.ok(common < expensive);
  assert.ok(expensive < impossible);
  assert.equal(impossible, 100);
  assert.equal(estimateBlockCost(null), 55);
  assert.equal(estimateBlockCost({ id: 'stone', cost: 250 }), 100);
  assert.equal(estimateBlockCost({ id: 'stone', cost: -5 }), 0);
  assert.equal(estimateBlockCost({ id: 'stone', cost: null }), 10);
});

test('落地重力惩罚使混凝土粉末成本高于混凝土', () => {
  const concrete = estimateBlockCost({ id: 'white_concrete' });
  const powder = estimateBlockCost({ id: 'white_concrete_powder', gravity: true });
  assert.ok(powder > concrete);
  assert.ok(isSurvivalEasy({ id: 'white_concrete_powder', gravity: true }));
});

test('纹理方差越低还原评分越高，透明与重力有扣分', () => {
  const smooth = textureFidelity({ id: 'white_concrete', variance: 0 });
  const clean = textureFidelity({ id: 'stone', variance: 12 });
  const noisy = textureFidelity({ id: 'cobblestone', variance: 48 });

  assert.equal(smooth, 100);
  assert.ok(smooth > clean);
  assert.ok(clean > noisy);
  assert.ok(textureFidelity({ id: 'stone', variance: 12, gravity: true }) < clean);
  assert.ok(textureFidelity({ id: 'glass', variance: 0, transparent: true }) < smooth);
  assert.equal(textureFidelity({ id: 'stone', fidelity: 140 }), 100);
  assert.equal(textureFidelity({ id: 'stone', variance: null }), 80);
});

test('三种方案在成本和还原之间给出不同最优项', () => {
  const easyBlock = { id: 'white_concrete', variance: 20 };
  const detailedBlock = { id: 'diamond_block', variance: 0 };

  assert.ok(blockCost(easyBlock, 'cheap') < blockCost(detailedBlock, 'cheap'));
  assert.ok(blockCost(easyBlock, 'balanced') < blockCost(detailedBlock, 'balanced'));
  assert.ok(blockCost(detailedBlock, 'quality') < blockCost(easyBlock, 'quality'));
  assert.equal(blockCost(easyBlock, 'bad-mode'), blockCost(easyBlock, 'balanced'));
});

test('不可获取方块即使纹理完美也不会在高还原方案中胜出', () => {
  const barrier = { id: 'barrier', variance: 0 };
  const concrete = { id: 'white_concrete', variance: 15 };
  assert.ok(blockCost(concrete, 'quality') < blockCost(barrier, 'quality'));
  assert.ok(blockCost(concrete, 'balanced') < blockCost(barrier, 'balanced'));
  assert.ok(blockCost(concrete, 'cheap') < blockCost(barrier, 'cheap'));
});

test('rankBlocks 排序稳定、不修改输入，并可仅保留生存易得项', () => {
  const blocks = [
    { id: 'diamond_block', variance: 0 },
    { id: 'cobblestone', variance: 12 },
    { id: 'white_wool', variance: 12 },
  ];
  const snapshot = blocks.slice();

  const ranked = rankBlocks(blocks, 'cheap');
  assert.deepEqual(blocks, snapshot);
  assert.notEqual(ranked, blocks);
  assert.deepEqual(ranked.map((block) => block.id), ['cobblestone', 'white_wool', 'diamond_block']);

  const easyOnly = rankBlocks(blocks, 'quality', { survivalOnly: true });
  assert.ok(easyOnly.every((block) => isSurvivalEasy(block)));
  assert.ok(!easyOnly.some((block) => block.id === 'diamond_block'));
  assert.deepEqual(rankBlocks(null), []);
});
