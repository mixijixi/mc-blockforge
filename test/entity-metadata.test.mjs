import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENTITY_CATALOG, ENTITY_MAP, ENTITY_METADATA_BASIS, resolveEntityInfo } from '../public/modules/entities.js'
import { SUPPORTED_MOB_IDS } from '../src/mc-mob-models.mjs'
import { discoverMinecraftJars, openZipArchive } from '../src/mc-assets.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/entity-metadata-26.3.json'), 'utf8'))
const MOB_CATEGORIES = ['passive', 'neutral', 'hostile', 'boss']
const catalogMobs = ENTITY_CATALOG.filter(entry => MOB_CATEGORIES.includes(entry.category))

function resolve2626ClientJar() {
  const sources = discoverMinecraftJars([resolve(__dirname, '..', 'samples')])
  return process.env.MINECRAFT_JAR || sources.find(source => /^26\.3/.test(source.name))?.path || sources[0]?.path
}

test('26.3 metadata fixture covers exactly 89 mob ids and 88 spawn egg items (+ illusioner)', () => {
  assert.equal(SUPPORTED_MOB_IDS.length, 89)
  assert.equal(fixture.mobCount, 89)
  assert.equal(fixture.spawnEggCount, 88)
  assert.equal(catalogMobs.length, 89, 'catalog mob entries (passive/neutral/hostile/boss)')
  assert.equal(new Set(catalogMobs.map(entry => entry.id)).size, 89, 'unique mob ids')
  assert.deepEqual(catalogMobs.map(entry => entry.id).sort(), [...SUPPORTED_MOB_IDS].sort())
  assert.deepEqual(Object.keys(fixture.mobs).sort(), [...SUPPORTED_MOB_IDS].sort())
  const missingEgg = Object.entries(fixture.mobs).filter(([, mob]) => !mob.spawnEgg).map(([id]) => id)
  assert.deepEqual(missingEgg, ['illusioner'], '26.3 has 88 spawn eggs; illusioner has none')
  assert.equal(catalogMobs.filter(entry => entry.iconItem === `${entry.id}_spawn_egg`).length, 88)
})

test('all 89 mobs match 26.3 EntityType default sizes and official zh_cn names', () => {
  assert.deepEqual(ENTITY_METADATA_BASIS, {
    version: '26.3',
    size: 'entity_type_default',
    name: 'official_zh_cn',
    category: 'player_behavior',
    iconItem: 'existing_item_in_26.3_client',
  })
  for (const [id, expected] of Object.entries(fixture.mobs)) {
    const info = resolveEntityInfo(id)
    assert.equal(info.known, true, `${id} known`)
    assert.equal(info.name, expected.name, `${id} official zh_cn name`)
    assert.deepEqual(info.size, [expected.size[0], expected.size[1], expected.size[0]], `${id} EntityType default size`)
    assert.ok(typeof info.iconItem === 'string' && info.iconItem.length > 0, `${id} iconItem non-empty`)
    if (expected.spawnEgg) assert.equal(info.iconItem, `${id}_spawn_egg`, `${id} uses its own 26.3 spawn egg`)
    else assert.notEqual(info.iconItem, `${id}_spawn_egg`, `${id} must not reference a nonexistent spawn egg`)
  }
  // 本次纠正字段的显式回归锚点
  assert.equal(ENTITY_MAP.sheep.name, '绵羊')
  assert.equal(ENTITY_MAP.illusioner.name, '幻术师')
  assert.equal(ENTITY_MAP.illusioner.iconItem, 'evoker_spawn_egg')
  assert.match(ENTITY_MAP.illusioner.description, /无幻术师刷怪蛋/)
  assert.deepEqual(ENTITY_MAP.copper_golem.size, [0.49, 0.98, 0.49])
  assert.deepEqual(ENTITY_MAP.elder_guardian.size, [1.9975, 1.9975, 1.9975])
  assert.deepEqual(ENTITY_MAP.breeze.size, [0.6, 1.77, 0.6])
  assert.deepEqual(ENTITY_MAP.rabbit.size, [0.49, 0.6, 0.49])
  assert.deepEqual(ENTITY_MAP.bee.size, [0.55, 0.5, 0.55])
  assert.deepEqual(ENTITY_MAP.pufferfish.size, [0.7, 0.7, 0.7])
  assert.deepEqual(ENTITY_MAP.tadpole.size, [0.4, 0.3, 0.4])
  assert.deepEqual(ENTITY_MAP.nautilus.size, [0.875, 0.95, 0.875])
  // 26.3 EntityTypes 中为 sized(1.0, 1.0)（Bytecode fconst_1/fconst_1），不是默认 0.6×1.8
  assert.deepEqual(ENTITY_MAP.shulker.size, [1, 1, 1])
  for (const id of ['horse', 'donkey', 'mule', 'skeleton_horse', 'zombie_horse', 'hoglin', 'zoglin']) {
    assert.equal(ENTITY_MAP[id].size[0], 1.3964844, `${id} exact 26.3 width`)
  }
})

test('cube mobs consistently use EntityType default dimensions, never mixed with max runtime size', () => {
  assert.deepEqual(ENTITY_MAP.slime.size, [0.52, 0.52, 0.52])
  assert.deepEqual(ENTITY_MAP.magma_cube.size, [0.52, 0.52, 0.52])
  assert.deepEqual(ENTITY_MAP.sulfur_cube.size, [0.49, 0.49, 0.49])
  for (const id of ['slime', 'magma_cube', 'sulfur_cube']) {
    assert.deepEqual(ENTITY_MAP[id].size, [fixture.mobs[id].size[0], fixture.mobs[id].size[1], fixture.mobs[id].size[0]])
    assert.match(ENTITY_MAP[id].description, /EntityType 默认/)
  }
  // 旧的最大尺寸口径（2.04/2.04/0.98）不得回归
  assert.notDeepEqual(ENTITY_MAP.slime.size, [2.04, 2.04, 2.04])
  assert.notDeepEqual(ENTITY_MAP.magma_cube.size, [2.04, 2.04, 2.04])
  assert.notDeepEqual(ENTITY_MAP.sulfur_cube.size, [0.98, 0.98, 0.98])
})

test('categories keep the player-behavior convention instead of copying MobCategory=MONSTER', () => {
  // 行为代码证据（26.3 客户端 JAR，javap -p -c）：
  // - CamelHusk extends Camel（AbstractHorse）：无 NearestAttackableTarget/MeleeAttack 等追猎目标，
  //   isFood=CAMEL_HUSK_FOOD（rabbit_foot）、可拴绳、可骑乘 → 对玩家友好，保持 passive（虽然 MobCategory=MONSTER）。
  // - SulfurCube extends AbstractCubeMob：canDealDamage() 恒返回 false、addTargetingGoals() 为空方法，
  //   目标只有 TemptGoal（跟随手持物）与 SearchForItemsGoal → 不会伤害玩家，保持 passive（虽然 MobCategory=MONSTER）。
  // - ZombieNautilus extends AbstractNautilus（TamableAnimal）：可驯服；受伤时 setAngerTarget 记仇（400t），
  //   自主索敌仅针对水性可攻击目标（NAUTILUS_HOSTILES 标签在 26.3 仅含 pufferfish），不主动追猎玩家 → neutral。
  // - ZombieHorse extends AbstractHorse：goalSelector 只有 FloatGoal 与 TemptGoal，无攻击玩家目标，
  //   且作为僵尸坐骑出现 → passive（虽然 MobCategory=MONSTER）。
  const expected = {
    camel_husk: 'passive',
    sulfur_cube: 'passive',
    zombie_nautilus: 'neutral',
    zombie_horse: 'passive',
    piglin: 'neutral',
    zombified_piglin: 'neutral',
    enderman: 'neutral',
    glow_squid: 'passive',
    axolotl: 'passive',
  }
  for (const [id, category] of Object.entries(expected)) {
    assert.equal(resolveEntityInfo(id).category, category, `${id} 对玩家行为类别`)
  }
  // 类别必须是 UI 支持的 4 种生物类别之一
  for (const entry of catalogMobs) {
    assert.ok(MOB_CATEGORIES.includes(entry.category), `${entry.id}: ${entry.category}`)
  }
  assert.equal(catalogMobs.filter(entry => entry.category === 'passive').length, 39)
  assert.equal(catalogMobs.filter(entry => entry.category === 'neutral').length, 13)
  assert.equal(catalogMobs.filter(entry => entry.category === 'hostile').length, 33)
  assert.equal(catalogMobs.filter(entry => entry.category === 'boss').length, 4)
})

test('26.3 client JAR spawn eggs match catalog icon coverage exactly', t => {
  const jarPath = resolve2626ClientJar()
  if (!jarPath || !existsSync(jarPath)) return t.skip('26.3 client unavailable')
  let archive
  try { archive = openZipArchive(jarPath) } catch { return t.skip('unreadable client JAR') }
  const version = archive.readEntry('version.json')
  if (!version || JSON.parse(version).id !== '26.3') return t.skip('26.3 client unavailable')
  const eggs = new Set()
  for (const path of archive.entries.keys()) {
    const match = /^assets\/minecraft\/items\/(.+)_spawn_egg\.json$/.exec(path)
    if (match) eggs.add(match[1])
  }
  assert.equal(eggs.size, 88)
  assert.equal(eggs.has('illusioner'), false)
  for (const entry of catalogMobs) {
    if (eggs.has(entry.id)) {
      assert.equal(entry.iconItem, `${entry.id}_spawn_egg`, `${entry.id} own spawn egg icon`)
      assert.ok(archive.entries.has(`assets/minecraft/items/${entry.iconItem}.json`), `${entry.id} item exists`)
    } else {
      assert.notEqual(entry.iconItem, `${entry.id}_spawn_egg`, `${entry.id} has no 26.3 spawn egg`)
      assert.ok(archive.entries.has(`assets/minecraft/items/${entry.iconItem}.json`), `${entry.id} fallback icon exists in 26.3`)
    }
  }
})

test('official 26.3 zh_cn language object matches all 89 catalog names when present locally', t => {
  const jarPath = resolve2626ClientJar()
  if (!jarPath) return t.skip('26.3 client unavailable')
  const minecraftRoot = resolve(dirname(jarPath), '..', '..')
  const objectPath = join(minecraftRoot, 'assets', 'objects', 'de', 'de1ae476a280886cd270351333c1f05e4ee9c5a5')
  if (!existsSync(objectPath)) return t.skip('official zh_cn language object unavailable')
  const language = JSON.parse(readFileSync(objectPath, 'utf8'))
  for (const entry of catalogMobs) {
    assert.equal(entry.name, language[`entity.minecraft.${entry.id}`], `${entry.id} official zh_cn`)
  }
})
