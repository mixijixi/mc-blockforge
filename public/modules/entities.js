// 实体词典、实体/矿车/盔甲架工厂、容器物品元数据与材料统计（纯标准 ESM，无 Node 专属依赖）。
//
// 数据约定（与 schematic-ops / 渲染器保持一致的统一契约）：
//   实体：{ id, type, x, y, z, yaw, pitch, ...附加字段（items/customName/armorStand...）}
//     - `id` 与 `type` 均为规范化短 ID（如 'minecart' / 'hopper_minecart' / 'armor_stand'）
//     - `x,y,z` 为世界坐标（浮点）；矿车应落在铁轨方块中心：x + 0.5, y + 0.0625, z + 0.5
//     - `yaw` 单位度，归一化到 [-180, 180)；`pitch` 为俯仰角
//   方块实体（tileEntities）：{ id, type, x, y, z, items?, ... }，坐标与方块坐标一致（整数）。

import { resolveBlockInfo } from './blocks.js'

const MINECRAFT = 'minecraft:'

function def(id, mcId, name, category, size, yOffset, extra = {}) {
  return {
    id, mcId: mcId || (MINECRAFT + id), name, category, size, yOffset,
    hasInventory: Boolean(extra.hasInventory),
    slots: extra.slots ?? 0,
    hasItem: Boolean(extra.hasItem),
    hasEquipment: Boolean(extra.hasEquipment),
    iconItem: extra.iconItem ?? id,
    description: extra.description ?? ''
  }
}

/**
 * 实体元数据口径（按 Minecraft 26.3 客户端 JAR + 官方 zh_cn 语言文件核对）：
 *   - name：官方 `entity.minecraft.<id>` 简体中文名（如 sheep = “绵羊”）。
 *   - size：`EntityType.Builder.sized(width, height)` 的默认碰撞箱尺寸 `[宽, 高, 宽]`，
 *     单位格；史莱姆/岩浆怪/硫方怪等运行时随 NBT Size 缩放的立方体生物也统一取
 *     EntityType 默认尺寸（0.52/0.52/0.49），不与运行时最大尺寸混用。
 *   - category：沿用 UI 的“对玩家行为”口径（passive 友好 / neutral 中立 / hostile 敌对 /
 *     boss 首领），不直接照搬 `MobCategory`；不主动追猎玩家的 MONSTER 生物可保持
 *     passive/neutral，依据见 test/entity-metadata.test.mjs 的行为证据断言。
 *   - iconItem：26.3 客户端中真实存在的物品/刷怪蛋 ID；illusioner 在 26.3 无刷怪蛋，
 *     复用同族灾厄村民的唤魔者刷怪蛋图标（见其 description）。
 */
export const ENTITY_METADATA_BASIS = Object.freeze({
  version: '26.3',
  size: 'entity_type_default',
  name: 'official_zh_cn',
  category: 'player_behavior',
  iconItem: 'existing_item_in_26.3_client'
})

/**
 * 实体词典：完整覆盖常用建筑与红石实体（矿车全系、盔甲架、展示类等）。
 * 每条记录：{ id, mcId, name, category, size, yOffset, hasInventory, slots, iconItem, description }
 */
export const ENTITY_CATALOG = Object.freeze([
  // ---- 矿车全系（vehicle） ----
  def('minecart', 'minecraft:minecart', '矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { iconItem: 'minecart', description: '最基本的运输工具，可载玩家或作为漏斗矿车/箱子矿车的基础。' }),
  def('hopper_minecart', 'minecraft:hopper_minecart', '漏斗矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { hasInventory: true, slots: 5, iconItem: 'hopper_minecart', description: '自带 5 格漏斗的矿车，可自动收集上方/侧方物品，是红石分类机与自动农场的核心。' }),
  def('chest_minecart', 'minecraft:chest_minecart', '箱子矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { hasInventory: true, slots: 27, iconItem: 'chest_minecart', description: '自带 27 格箱子的矿车，载物运输与储物系统常用。' }),
  def('furnace_minecart', 'minecraft:furnace_minecart', '动力矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { iconItem: 'furnace_minecart', description: '旧版动力矿车（现可用熔炉矿车命名），可提供短暂推力。' }),
  def('tnt_minecart', 'minecraft:tnt_minecart', 'TNT矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { iconItem: 'tnt_minecart', description: '装载 TNT 的矿车，红石爆破装置的移动炸弹。' }),
  def('command_block_minecart', 'minecraft:command_block_minecart', '命令方块矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { iconItem: 'command_block_minecart', description: '搭载命令方块的矿车，被激活时执行指令。' }),
  def('spawner_minecart', 'minecraft:spawner_minecart', '刷怪笼矿车', 'vehicle', [0.98, 0.7, 0.98], 0.0625,
    { iconItem: 'spawner_minecart', description: '搭载刷怪笼的矿车，可生成指定生物。' }),

  // ---- 盔甲架 / 展示类（display） ----
  def('armor_stand', 'minecraft:armor_stand', '盔甲架', 'display', [0.5, 1.975, 0.5], 0,
    { hasEquipment: true, iconItem: 'armor_stand', description: '可穿戴装备的展示实体，默认不显示手臂并支持自定义姿势。' }),
  def('item_frame', 'minecraft:item_frame', '物品展示框', 'display', [1, 1, 0.0625], 0,
    { hasItem: true, iconItem: 'item_frame', description: '展示单件物品的展示框，可贴墙放置。' }),
  def('glow_item_frame', 'minecraft:glow_item_frame', '荧光物品展示框', 'display', [1, 1, 0.0625], 0,
    { hasItem: true, iconItem: 'glow_item_frame', description: '发光版物品展示框，在黑暗中也能看清展示物品。' }),
  def('painting', 'minecraft:painting', '画', 'display', [1, 1, 0.0625], 0,
    { iconItem: 'painting', description: '挂在墙上的装饰画，有多种尺寸与图案。' }),
  def('leash_knot', 'minecraft:leash_knot', '拴绳结', 'display', [0.4, 0.4, 0.4], 0,
    { iconItem: 'lead', description: '把生物拴在栅栏上的绳结。' }),

  // ---- 船类（vehicle） ----
  def('oak_boat', 'minecraft:oak_boat', '橡木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'oak_boat', description: '基础水上交通工具，可载两格实体。' }),
  def('oak_chest_boat', 'minecraft:oak_chest_boat', '运输船（橡木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'oak_chest_boat', description: '带 27 格箱子存储的箱子船。' }),
  def('spruce_boat', 'minecraft:spruce_boat', '云杉木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'spruce_boat', description: '云杉木制小船。' }),
  def('spruce_chest_boat', 'minecraft:spruce_chest_boat', '运输船（云杉木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'spruce_chest_boat', description: '云杉木箱子船。' }),
  def('birch_boat', 'minecraft:birch_boat', '白桦木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'birch_boat', description: '白桦木制小船。' }),
  def('birch_chest_boat', 'minecraft:birch_chest_boat', '运输船（白桦木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'birch_chest_boat', description: '白桦木箱子船。' }),
  def('jungle_boat', 'minecraft:jungle_boat', '丛林木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'jungle_boat', description: '丛林木制小船。' }),
  def('jungle_chest_boat', 'minecraft:jungle_chest_boat', '运输船（丛林木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'jungle_chest_boat', description: '丛林木箱子船。' }),
  def('acacia_boat', 'minecraft:acacia_boat', '金合欢木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'acacia_boat', description: '金合欢木制小船。' }),
  def('acacia_chest_boat', 'minecraft:acacia_chest_boat', '运输船（金合欢木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'acacia_chest_boat', description: '金合欢木箱子船。' }),
  def('dark_oak_boat', 'minecraft:dark_oak_boat', '深色橡木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'dark_oak_boat', description: '深色橡木制小船。' }),
  def('dark_oak_chest_boat', 'minecraft:dark_oak_chest_boat', '运输船（深色橡木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'dark_oak_chest_boat', description: '深色橡木箱子船。' }),
  def('mangrove_boat', 'minecraft:mangrove_boat', '红树木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'mangrove_boat', description: '红树木制小船。' }),
  def('mangrove_chest_boat', 'minecraft:mangrove_chest_boat', '运输船（红树木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'mangrove_chest_boat', description: '红树木箱子船。' }),
  def('cherry_boat', 'minecraft:cherry_boat', '樱花木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'cherry_boat', description: '樱花木制小船。' }),
  def('cherry_chest_boat', 'minecraft:cherry_chest_boat', '运输船（樱花木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'cherry_chest_boat', description: '樱花木箱子船。' }),
  def('pale_oak_boat', 'minecraft:pale_oak_boat', '苍白橡木船', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'pale_oak_boat', description: '苍白橡木制小船。' }),
  def('pale_oak_chest_boat', 'minecraft:pale_oak_chest_boat', '运输船（苍白橡木）', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'pale_oak_chest_boat', description: '苍白橡木箱子船。' }),
  def('bamboo_raft', 'minecraft:bamboo_raft', '竹筏', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { iconItem: 'bamboo_raft', description: '竹制木筏，可载两格实体。' }),
  def('bamboo_chest_raft', 'minecraft:bamboo_chest_raft', '运输竹筏', 'vehicle', [1.375, 0.5625, 1.375], 0,
    { hasInventory: true, slots: 27, iconItem: 'bamboo_chest_raft', description: '带 27 格箱子存储的竹筏。' }),

  // ---- 掉落物 ----
  def('item', 'minecraft:item', '掉落物', 'display', [0.25, 0.25, 0.25], 0,
    { iconItem: 'item_frame', description: '地面上的掉落物品实体（可带自定义物品）。' }),

  // ======================================================================
  // 全量原版生物（Phase 9）
  // ======================================================================

  // ---- 人形 / 村民 / 灾厄 / 猪灵 ----
  def('villager', 'minecraft:villager', '村民', 'passive', [0.6, 1.95, 0.6], 0,
    { iconItem: 'villager_spawn_egg', description: '可交易的村民实体，按群系/职业显示不同服饰。' }),
  def('wandering_trader', 'minecraft:wandering_trader', '流浪商人', 'passive', [0.6, 1.95, 0.6], 0,
    { iconItem: 'wandering_trader_spawn_egg', description: '周期性出现的流浪商人，可交易稀有物品。' }),
  def('zombie', 'minecraft:zombie', '僵尸', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'zombie_spawn_egg', description: '经典亡灵敌对生物，双臂前举。' }),
  def('husk', 'minecraft:husk', '尸壳', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'husk_spawn_egg', description: '沙漠中的僵尸变种，不会在阳光下燃烧。' }),
  def('drowned', 'minecraft:drowned', '溺尸', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'drowned_spawn_egg', description: '水中的僵尸变种，含外层衣物。' }),
  def('zombie_villager', 'minecraft:zombie_villager', '僵尸村民', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'zombie_villager_spawn_egg', description: '可被治愈的僵尸村民，保留群系与职业外观。' }),
  def('skeleton', 'minecraft:skeleton', '骷髅', 'hostile', [0.6, 1.99, 0.6], 0,
    { iconItem: 'skeleton_spawn_egg', description: '使用弓箭的亡灵敌对生物。' }),
  def('wither_skeleton', 'minecraft:wither_skeleton', '凋灵骷髅', 'hostile', [0.7, 2.4, 0.7], 0,
    { iconItem: 'wither_skeleton_spawn_egg', description: '下界要塞中的高大黑色骷髅，1.2 倍体型。' }),
  def('stray', 'minecraft:stray', '流浪者', 'hostile', [0.6, 1.99, 0.6], 0,
    { iconItem: 'stray_spawn_egg', description: '寒冷生物群系中的骷髅变种，含外层衣物。' }),
  def('bogged', 'minecraft:bogged', '沼骸', 'hostile', [0.6, 1.99, 0.6], 0,
    { iconItem: 'bogged_spawn_egg', description: '沼泽中的骷髅变种，发射毒箭。' }),
  def('parched', 'minecraft:parched', '焦骸', 'hostile', [0.6, 1.99, 0.6], 0,
    { iconItem: 'parched_spawn_egg', description: '炽热荒漠中的骷髅变种。' }),
  def('piglin', 'minecraft:piglin', '猪灵', 'neutral', [0.6, 1.95, 0.6], 0,
    { iconItem: 'piglin_spawn_egg', description: '下界中立猪灵，可进行以物易物。' }),
  def('piglin_brute', 'minecraft:piglin_brute', '猪灵蛮兵', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'piglin_brute_spawn_egg', description: '堡垒遗迹中的猪灵战士，始终敌对。' }),
  def('zombified_piglin', 'minecraft:zombified_piglin', '僵尸猪灵', 'neutral', [0.6, 1.95, 0.6], 0,
    { iconItem: 'zombified_piglin_spawn_egg', description: '下界僵尸化猪灵，成群时会被激怒。' }),
  def('witch', 'minecraft:witch', '女巫', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'witch_spawn_egg', description: '投掷药水的敌对女巫，戴尖顶帽。' }),
  def('pillager', 'minecraft:pillager', '掠夺者', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'pillager_spawn_egg', description: '使用弩的灾厄村民。' }),
  def('vindicator', 'minecraft:vindicator', '卫道士', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'vindicator_spawn_egg', description: '手持铁斧的灾厄村民。' }),
  def('evoker', 'minecraft:evoker', '唤魔者', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'evoker_spawn_egg', description: '可召唤尖牙与恼鬼的灾厄村民。' }),
  def('illusioner', 'minecraft:illusioner', '幻术师', 'hostile', [0.6, 1.95, 0.6], 0,
    { iconItem: 'evoker_spawn_egg', description: '会制造分身的灾厄村民（未自然生成）；26.3 无幻术师刷怪蛋，图标复用唤魔者刷怪蛋。' }),
  def('vex', 'minecraft:vex', '恼鬼', 'hostile', [0.4, 0.8, 0.4], 0,
    { iconItem: 'vex_spawn_egg', description: '唤魔者召唤的小型飞行恼鬼。' }),
  def('ravager', 'minecraft:ravager', '劫掠兽', 'hostile', [1.95, 2.2, 1.95], 0,
    { iconItem: 'ravager_spawn_egg', description: '体型巨大的劫掠兽，拥有巨角与下颚。' }),
  def('enderman', 'minecraft:enderman', '末影人', 'neutral', [0.6, 2.9, 0.6], 0,
    { iconItem: 'enderman_spawn_egg', description: '极长四肢的末影人，拥有发光紫眼。' }),

  // ---- 经典敌对 / 下界 / 末地 / 深暗 / 试炼 ----
  def('creeper', 'minecraft:creeper', '苦力怕', 'hostile', [0.6, 1.7, 0.6], 0,
    { iconItem: 'creeper_spawn_egg', description: '会自爆的苦力怕，四短足与直立躯干。' }),
  def('spider', 'minecraft:spider', '蜘蛛', 'hostile', [1.4, 0.9, 1.4], 0,
    { iconItem: 'spider_spawn_egg', description: '八足敌对蜘蛛，拥有发光红眼。' }),
  def('cave_spider', 'minecraft:cave_spider', '洞穴蜘蛛', 'hostile', [0.7, 0.5, 0.7], 0,
    { iconItem: 'cave_spider_spawn_egg', description: '废弃矿井中的小型蜘蛛，0.7 倍体型。' }),
  def('iron_golem', 'minecraft:iron_golem', '铁傀儡', 'neutral', [1.4, 2.7, 1.4], 0,
    { iconItem: 'iron_golem_spawn_egg', description: '保护村民的高大铁傀儡。' }),
  def('snow_golem', 'minecraft:snow_golem', '雪傀儡', 'passive', [0.7, 1.9, 0.7], 0,
    { iconItem: 'snow_golem_spawn_egg', description: '由雪球与南瓜头组成的雪傀儡。' }),
  def('copper_golem', 'minecraft:copper_golem', '铜傀儡', 'passive', [0.49, 0.98, 0.49], 0,
    { iconItem: 'copper_golem_spawn_egg', description: '1.21.9 铜傀儡，头顶带避雷针。' }),
  // shulker：EntityTypes 中为 sized(fconst_1, fconst_1) = 1.0×1.0（Bytecode 已核实）
  def('shulker', 'minecraft:shulker', '潜影贝', 'hostile', [1.0, 1.0, 1.0], 0,
    { iconItem: 'shulker_spawn_egg', description: '潜影箱的来源，支持 16 种颜色。' }),
  def('blaze', 'minecraft:blaze', '烈焰人', 'hostile', [0.6, 1.8, 0.6], 0,
    { iconItem: 'blaze_spawn_egg', description: '下界烈焰人，12 根环绕烈焰棒环绕。' }),
  def('ghast', 'minecraft:ghast', '恶魂', 'hostile', [4, 4, 4], 0,
    { iconItem: 'ghast_spawn_egg', description: '下界巨型漂浮恶魂，9 条触手。' }),
  def('happy_ghast', 'minecraft:happy_ghast', '快乐恶魂', 'passive', [4, 4, 4], 0,
    { iconItem: 'happy_ghast_spawn_egg', description: '可被骑乘的快乐恶魂。' }),
  def('slime', 'minecraft:slime', '史莱姆', 'hostile', [0.52, 0.52, 0.52], 0,
    { iconItem: 'slime_spawn_egg', description: '半透明外层的史莱姆（尺寸为 EntityType 默认 0.52×0.52，游戏内随 Size 缩放）。' }),
  // 类别沿用“对玩家行为”口径：SulfurCube.canDealDamage() 恒为 false 且 addTargetingGoals() 为空，
  // 不会主动追猎或伤害玩家，因此保持 passive（不因 MobCategory=MONSTER 改为 hostile）。
  def('sulfur_cube', 'minecraft:sulfur_cube', '硫方怪', 'passive', [0.49, 0.49, 0.49], 0,
    { iconItem: 'sulfur_cube_spawn_egg', description: '具有半透明外壳和内核的硫方怪（尺寸为 EntityType 默认 0.49×0.49，游戏内随 Size 缩放）。' }),
  // 类别沿用“对玩家行为”口径：CamelHusk 继承 Camel，无攻击/追猎玩家目标，可喂食/拴绳/骑乘，保持 passive。
  def('camel_husk', 'minecraft:camel_husk', '骆驼尸壳', 'passive', [1.7, 2.375, 1.7], 0,
    { iconItem: 'camel_husk_spawn_egg', description: '沙漠中的亡灵骆驼。' }),
  // 类别沿用“对玩家行为”口径：ZombieNautilus 可驯服，仅在受伤后记仇（setAngerTarget）或攻击水生敌对目标
  // （NAUTILUS_HOSTILES 标签在 26.3 仅含 pufferfish），不会主动追猎玩家，保持 neutral。
  def('zombie_nautilus', 'minecraft:zombie_nautilus', '僵尸鹦鹉螺', 'neutral', [0.875, 0.95, 0.875], 0,
    { iconItem: 'zombie_nautilus_spawn_egg', description: '水下亡灵坐骑，有珊瑚变种。' }),
  def('magma_cube', 'minecraft:magma_cube', '岩浆怪', 'hostile', [0.52, 0.52, 0.52], 0,
    { iconItem: 'magma_cube_spawn_egg', description: '下界岩浆怪，分层熔岩外观（尺寸为 EntityType 默认 0.52×0.52，游戏内随 Size 缩放）。' }),
  def('guardian', 'minecraft:guardian', '守卫者', 'hostile', [0.85, 0.85, 0.85], 0,
    { iconItem: 'guardian_spawn_egg', description: '海底神殿的独眼守卫者。' }),
  def('elder_guardian', 'minecraft:elder_guardian', '远古守卫者', 'boss', [1.9975, 1.9975, 1.9975], 0,
    { iconItem: 'elder_guardian_spawn_egg', description: '海底神殿 Boss，1.9975×1.9975 倍体型。' }),
  def('phantom', 'minecraft:phantom', '幻翼', 'hostile', [0.9, 0.5, 0.9], 0,
    { iconItem: 'phantom_spawn_egg', description: '夜间袭击失眠玩家的幻翼，宽翼与发光绿眼。' }),
  def('hoglin', 'minecraft:hoglin', '疣猪兽', 'hostile', [1.3964844, 1.4, 1.3964844], 0,
    { iconItem: 'hoglin_spawn_egg', description: '下界疣猪兽，大獠牙与鬃毛。' }),
  def('zoglin', 'minecraft:zoglin', '僵尸疣猪兽', 'hostile', [1.3964844, 1.4, 1.3964844], 0,
    { iconItem: 'zoglin_spawn_egg', description: '僵尸化的疣猪兽。' }),
  def('silverfish', 'minecraft:silverfish', '蠹虫', 'hostile', [0.4, 0.3, 0.4], 0,
    { iconItem: 'silverfish_spawn_egg', description: '七节身体的蠹虫。' }),
  def('endermite', 'minecraft:endermite', '末影螨', 'hostile', [0.4, 0.3, 0.4], 0,
    { iconItem: 'endermite_spawn_egg', description: '四节紫色虫体的末影螨。' }),
  def('warden', 'minecraft:warden', '监守者', 'boss', [0.9, 2.9, 0.9], 0,
    { iconItem: 'warden_spawn_egg', description: '深暗之域的盲眼 Boss，双角与发光心口。' }),
  def('breeze', 'minecraft:breeze', '旋风人', 'hostile', [0.6, 1.77, 0.6], 0,
    { iconItem: 'breeze_spawn_egg', description: '试炼密室的风旋体，拥有风环与发光眼。' }),
  def('creaking', 'minecraft:creaking', '嘎枝', 'hostile', [0.9, 2.7, 0.9], 0,
    { iconItem: 'creaking_spawn_egg', description: '苍白之园的木质嘎枝，发光橘眼。' }),
  def('wither', 'minecraft:wither', '凋灵', 'boss', [0.9, 3.5, 0.9], 0,
    { iconItem: 'wither_spawn_egg', description: '三头 Boss 凋灵，肋骨脊柱与尾。' }),
  def('ender_dragon', 'minecraft:ender_dragon', '末影龙', 'boss', [16, 8, 16], 0,
    { iconItem: 'ender_dragon_spawn_egg', description: '末地 Boss 末影龙，龙首、巨翼与多节龙尾。' }),

  // ---- 友好 / 中立 / 宠物 / 坐骑 / 水生 / 新版 ----
  def('cow', 'minecraft:cow', '牛', 'passive', [0.9, 1.4, 0.9], 0,
    { iconItem: 'cow_spawn_egg', description: '提供皮革与牛奶的牛。' }),
  def('mooshroom', 'minecraft:mooshroom', '哞菇', 'passive', [0.9, 1.4, 0.9], 0,
    { iconItem: 'mooshroom_spawn_egg', description: '蘑菇岛的哞菇，支持红/棕变种。' }),
  def('pig', 'minecraft:pig', '猪', 'passive', [0.9, 0.9, 0.9], 0,
    { iconItem: 'pig_spawn_egg', description: '提供猪肉的猪。' }),
  def('sheep', 'minecraft:sheep', '绵羊', 'passive', [0.9, 1.3, 0.9], 0,
    { iconItem: 'sheep_spawn_egg', description: '可染色的羊，提供羊毛。' }),
  def('chicken', 'minecraft:chicken', '鸡', 'passive', [0.4, 0.7, 0.4], 0,
    { iconItem: 'chicken_spawn_egg', description: '提供鸡蛋与羽毛的鸡。' }),
  def('wolf', 'minecraft:wolf', '狼', 'neutral', [0.6, 0.85, 0.6], 0,
    { iconItem: 'wolf_spawn_egg', description: '可驯服的狼/狗实体。' }),
  def('cat', 'minecraft:cat', '猫', 'passive', [0.6, 0.7, 0.6], 0,
    { iconItem: 'cat_spawn_egg', description: '宠物猫实体。' }),
  def('ocelot', 'minecraft:ocelot', '豹猫', 'neutral', [0.6, 0.7, 0.6], 0,
    { iconItem: 'ocelot_spawn_egg', description: '丛林中的豹猫，细长身与尾。' }),
  def('fox', 'minecraft:fox', '狐狸', 'neutral', [0.6, 0.7, 0.6], 0,
    { iconItem: 'fox_spawn_egg', description: '大耳与蓬松大尾的狐狸。' }),
  def('rabbit', 'minecraft:rabbit', '兔子', 'passive', [0.49, 0.6, 0.49], 0,
    { iconItem: 'rabbit_spawn_egg', description: '长耳与蓬尾的兔子。' }),
  def('horse', 'minecraft:horse', '马', 'passive', [1.3964844, 1.6, 1.3964844], 0,
    { iconItem: 'horse_spawn_egg', description: '可骑乘的马。' }),
  def('donkey', 'minecraft:donkey', '驴', 'passive', [1.3964844, 1.5, 1.3964844], 0,
    { iconItem: 'donkey_spawn_egg', description: '可背负箱子的驴。' }),
  def('mule', 'minecraft:mule', '骡', 'passive', [1.3964844, 1.6, 1.3964844], 0,
    { iconItem: 'mule_spawn_egg', description: '马与驴的杂交骡。' }),
  def('skeleton_horse', 'minecraft:skeleton_horse', '骷髅马', 'passive', [1.3964844, 1.6, 1.3964844], 0,
    { iconItem: 'skeleton_horse_spawn_egg', description: '亡灵骷髅马。' }),
  // 类别沿用“对玩家行为”口径：ZombieHorse 仅 FloatGoal/TemptGoal，无攻击玩家目标，保持 passive。
  def('zombie_horse', 'minecraft:zombie_horse', '僵尸马', 'passive', [1.3964844, 1.6, 1.3964844], 0,
    { iconItem: 'zombie_horse_spawn_egg', description: '亡灵僵尸马。' }),
  def('llama', 'minecraft:llama', '羊驼', 'neutral', [0.9, 1.87, 0.9], 0,
    { iconItem: 'llama_spawn_egg', description: '可运输物品的羊驼。' }),
  def('trader_llama', 'minecraft:trader_llama', '行商羊驼', 'passive', [0.9, 1.87, 0.9], 0,
    { iconItem: 'trader_llama_spawn_egg', description: '流浪商人的行商羊驼。' }),
  def('camel', 'minecraft:camel', '骆驼', 'passive', [1.7, 2.375, 1.7], 0,
    { iconItem: 'camel_spawn_egg', description: '沙漠中的高大骆驼，双峰。' }),
  def('goat', 'minecraft:goat', '山羊', 'neutral', [0.9, 1.3, 0.9], 0,
    { iconItem: 'goat_spawn_egg', description: '双角与胡须的山羊。' }),
  def('panda', 'minecraft:panda', '熊猫', 'passive', [1.3, 1.25, 1.3], 0,
    { iconItem: 'panda_spawn_egg', description: '黑白圆润的熊猫。' }),
  def('polar_bear', 'minecraft:polar_bear', '北极熊', 'neutral', [1.4, 1.4, 1.4], 0,
    { iconItem: 'polar_bear_spawn_egg', description: '大型北极熊。' }),
  def('bee', 'minecraft:bee', '蜜蜂', 'neutral', [0.55, 0.5, 0.55], 0,
    { iconItem: 'bee_spawn_egg', description: '采蜜的方块蜂。' }),
  def('bat', 'minecraft:bat', '蝙蝠', 'passive', [0.5, 0.9, 0.5], 0,
    { iconItem: 'bat_spawn_egg', description: '展翼小蝙蝠。' }),
  def('parrot', 'minecraft:parrot', '鹦鹉', 'passive', [0.5, 0.9, 0.5], 0,
    { iconItem: 'parrot_spawn_egg', description: '彩羽鹦鹉。' }),
  def('turtle', 'minecraft:turtle', '海龟', 'passive', [1.2, 0.4, 1.2], 0,
    { iconItem: 'turtle_spawn_egg', description: '龟壳与四鳍的海龟。' }),
  def('dolphin', 'minecraft:dolphin', '海豚', 'neutral', [0.9, 0.6, 0.9], 0,
    { iconItem: 'dolphin_spawn_egg', description: '流线海豚，背鳍与胸鳍。' }),
  def('squid', 'minecraft:squid', '鱿鱼', 'passive', [0.8, 0.8, 0.8], 0,
    { iconItem: 'squid_spawn_egg', description: '八条触手的鱿鱼。' }),
  def('glow_squid', 'minecraft:glow_squid', '发光鱿鱼', 'passive', [0.8, 0.8, 0.8], 0,
    { iconItem: 'glow_squid_spawn_egg', description: '身体和触手会发光的鱿鱼。' }),
  def('cod', 'minecraft:cod', '鳕鱼', 'passive', [0.5, 0.3, 0.5], 0,
    { iconItem: 'cod_spawn_egg', description: '常见鱼类。' }),
  def('salmon', 'minecraft:salmon', '鲑鱼', 'passive', [0.7, 0.4, 0.7], 0,
    { iconItem: 'salmon_spawn_egg', description: '洄游的鲑鱼。' }),
  def('pufferfish', 'minecraft:pufferfish', '河豚', 'passive', [0.7, 0.7, 0.7], 0,
    { iconItem: 'pufferfish_spawn_egg', description: '鼓起的河豚。' }),
  def('tropical_fish', 'minecraft:tropical_fish', '热带鱼', 'passive', [0.5, 0.4, 0.5], 0,
    { iconItem: 'tropical_fish_spawn_egg', description: '色彩缤纷的热带鱼。' }),
  def('tadpole', 'minecraft:tadpole', '蝌蚪', 'passive', [0.4, 0.3, 0.4], 0,
    { iconItem: 'tadpole_spawn_egg', description: '青蛙幼体蝌蚪。' }),
  def('nautilus', 'minecraft:nautilus', '鹦鹉螺', 'passive', [0.875, 0.95, 0.875], 0,
    { iconItem: 'nautilus_spawn_egg', description: '带壳鹦鹉螺。' }),
  def('axolotl', 'minecraft:axolotl', '美西螈', 'passive', [0.75, 0.42, 0.75], 0,
    { iconItem: 'axolotl_spawn_egg', description: '带腮羽的美西螈。' }),
  def('frog', 'minecraft:frog', '青蛙', 'passive', [0.5, 0.5, 0.5], 0,
    { iconItem: 'frog_spawn_egg', description: '扁身鼓眼的青蛙。' }),
  def('allay', 'minecraft:allay', '悦灵', 'passive', [0.35, 0.6, 0.35], 0,
    { iconItem: 'allay_spawn_egg', description: '带双翼的小仙灵悦灵。' }),
  def('sniffer', 'minecraft:sniffer', '嗅探兽', 'passive', [1.9, 1.75, 1.9], 0,
    { iconItem: 'sniffer_spawn_egg', description: '六足大嗅探兽，大垂耳。' }),
  def('armadillo', 'minecraft:armadillo', '犰狳', 'passive', [0.7, 0.65, 0.7], 0,
    { iconItem: 'armadillo_spawn_egg', description: '装甲壳犰狳。' }),
  def('strider', 'minecraft:strider', '炽足兽', 'passive', [0.9, 1.7, 0.9], 0,
    { iconItem: 'strider_spawn_egg', description: '下界熔岩上的炽足兽。' })
])

/** 按 `id` 索引的实体词典。 */
export const ENTITY_MAP = Object.freeze(Object.fromEntries(ENTITY_CATALOG.map(e => [e.id, e])))

// 兼容别名（旧代码可能用 MC 全名查找）
const MC_ALIAS = new Map(ENTITY_CATALOG.map(e => [e.mcId, e.id]))

/**
 * 规范化实体 ID：去掉 `minecraft:` 前缀、小写、去空白；空值返回 ''。
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeEntityId(raw) {
  if (typeof raw !== 'string') return ''
  let id = raw.trim().toLowerCase()
  if (!id) return ''
  if (id.startsWith(MINECRAFT)) id = id.slice(MINECRAFT.length)
  return id
}

function prettify(id) {
  // 兜底：把未知 ID 变成友好的中文占位名称（去掉命名空间）
  const short = id.includes(':') ? id.split(':').pop() : id
  return short.split('_').filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join(' ')
}

/**
 * 解析实体信息：已知 ID 返回 ENTITY_CATALOG 中的记录；未知 ID 优雅兜底（不返回 null）。
 * @param {string} raw
 * @returns {{ id: string, mcId: string, name: string, category: string, size: [number, number, number], yOffset: number, hasInventory: boolean, slots: number, iconItem: string, description: string, known: boolean }}
 */
export function resolveEntityInfo(raw) {
  const id = normalizeEntityId(raw)
  if (!id) {
    return {
      id: '', mcId: '', name: '未知实体', category: 'other', size: [0.6, 1.0, 0.6], yOffset: 0,
      hasInventory: false, slots: 0, iconItem: '', description: '', known: false
    }
  }
  const found = ENTITY_MAP[id]
  if (found) return { ...found, known: true }
  // 尝试通过 MC 全名别名（如传 `minecraft:hopper_minecart`）
  const alias = MC_ALIAS.get(id)
  if (alias && ENTITY_MAP[alias]) return { ...ENTITY_MAP[alias], known: true }
  // 未知实体：根据命名空间/关键词推断类别
  const isMinecart = /_minecart$|^minecart$/.test(id)
  const isBoat = /_boat$|_chest_boat$|^boat$/.test(id)
  const category = isMinecart || isBoat ? 'vehicle' : 'other'
  return {
    id,
    mcId: id.includes(':') ? id : MINECRAFT + id,
    name: prettify(id),
    category,
    size: [0.6, 1.0, 0.6],
    yOffset: isMinecart ? 0.0625 : 0,
    hasInventory: /chest|hopper/.test(id),
    slots: /chest/.test(id) ? 27 : /hopper/.test(id) ? 5 : 0,
    iconItem: id,
    description: '未收录实体（按默认规格处理）',
    known: false
  }
}

/**
 * 把“按槽位对象”的装备/物品映射（如 `{ head, chest, legs, feet, mainhand, offhand, item }`
 * 或任意带 id 的对象）统一转换为标准 `items` 条目数组：`{ slot, id, count }`。
 * 与 `store.mjs` / `exporters.mjs` / `voxel-renderer.js` 的 `items` 契约保持一致。
 * @param {object} source - 槽位 → 物品（null/undefined/空数组表示空槽）
 * @param {string[]} [order] - 槽位输出顺序（缺省按对象键序）
 * @returns {Array<{ slot: string, id: string, count: number }>}
 */
export function equipmentToItems(source, order = null) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return []
  const keys = order ?? Object.keys(source)
  const out = []
  for (const slot of keys) {
    let value = source[slot]
    if (value === undefined || value === null) continue
    if (typeof value === 'string') {
      const id = value.trim()
      if (!id) continue
      out.push({ slot, id, count: 1 })
      continue
    }
    if (Array.isArray(value)) {
      // 兼容 NBT 风格 `[{ id, count }]`（取首个）
      if (!value.length) continue
      value = value[0]
    }
    if (!value || typeof value !== 'object') continue
    const id = String(value.id ?? value.item ?? value.type ?? '').trim()
    if (!id) continue
    const count = Math.max(1, Math.floor(Number(value.count ?? value.Count ?? 1)) || 1)
    out.push({ slot, id, count })
  }
  return out
}

/**
 * 创建符合统一契约的新实体对象。
 *
 * @param {string} id - 实体 ID（可带 `minecraft:` 前缀）
 * @param {object} [options]
 * @param {number} [options.x=0]
 * @param {number} [options.y=0]
 * @param {number} [options.z=0]
 * @param {number} [options.yaw=0] - 单位度，归一化到 [-180, 180)
 * @param {number} [options.pitch=0]
 * @param {string} [options.customName] - 自定义名称
 * @param {Array} [options.items] - 物品列表（容器/展示实体）
 * @param {object} [options.equipment] - 按槽位（head/chest/legs/feet/mainhand/offhand/item）的装备对象；
 *   传入时会同步转换为标准 `items` 条目（`{ slot, id, count }`），不保留 per-slot `equipment` 字段。
 * @param {object} [options.armorStand] - 盔甲架属性（showArms/noBasePlate/pose 等）
 * @returns {object}
 */
export function createEntity(id, { x = 0, y = 0, z = 0, yaw = 0, pitch = 0, customName, items, equipment, armorStand } = {}) {
  const info = resolveEntityInfo(id)
  const entity = {
    id: info.id || normalizeEntityId(id),
    type: info.id || normalizeEntityId(id),
    x: round3(x),
    y: round3(y),
    z: round3(z),
    yaw: normalizeYaw(yaw),
    pitch: clampPitch(pitch)
  }
  if (customName) entity.customName = String(customName)

  // 装备统一走 items 契约：{ slot, id, count }
  let mergedItems = null
  if (Array.isArray(items)) mergedItems = items.map(item => (item && typeof item === 'object' ? { ...item } : item))
  const standSrc = armorStand && typeof armorStand === 'object' ? armorStand : {}
  const equipmentSources = []
  if (equipment && typeof equipment === 'object') equipmentSources.push(equipment)
  if (standSrc.equipment && typeof standSrc.equipment === 'object') equipmentSources.push(standSrc.equipment)
  if (equipmentSources.length) {
    const converted = []
    for (const src of equipmentSources) converted.push(...equipmentToItems(src))
    if (converted.length) {
      // 已存在的 items 优先，同槽位不重复
      const existingSlots = new Set((mergedItems ?? []).map(it => it && typeof it === 'object' ? it.slot : undefined))
      mergedItems = [...(mergedItems ?? []), ...converted.filter(it => !existingSlots.has(it.slot))]
    }
  }
  if (mergedItems) entity.items = mergedItems

  // 盔甲架默认属性
  if (entity.id === 'armor_stand' || armorStand) {
    entity.armorStand = {
      showArms: standSrc.showArms !== undefined ? Boolean(standSrc.showArms) : false,
      noBasePlate: Boolean(standSrc.noBasePlate),
      small: Boolean(standSrc.small),
      marker: Boolean(standSrc.marker),
      invisible: Boolean(standSrc.invisible),
      showName: Boolean(standSrc.showName),
      pose: standSrc.pose && typeof standSrc.pose === 'object' ? { ...standSrc.pose } : {}
    }
  }
  // 物品展示框 / 荧光展示框：默认带朝向与物品
  if (info.id === 'item_frame' || info.id === 'glow_item_frame') {
    entity.facing = entity.facing || 'north'
  }
  return entity
}

function normalizeYaw(deg) {
  const n = Number(deg)
  if (!Number.isFinite(n)) return 0
  let v = ((n % 360) + 360) % 360
  if (v >= 180) v -= 360
  return Math.round(v * 1e6) / 1e6
}

function clampPitch(deg) {
  const n = Number(deg)
  if (!Number.isFinite(n)) return 0
  return Math.max(-90, Math.min(90, n))
}

function round3(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return 0
  return Math.round(v * 1e6) / 1e6
}

// ============================================================================
// 容器规格与物品元数据
// ============================================================================

function spec(id, name, slots, labels = null, extra = {}) {
  return { id, name, slots, labels, ...extra }
}

/**
 * 容器方块/实体规格表：
 *   { id, name, slots, labels } —— labels 为槽位语义标签（如熔炉 [输入, 燃料, 输出]）
 */
export const CONTAINER_SPECS = Object.freeze({
  chest: spec('chest', '箱子', 27),
  trapped_chest: spec('trapped_chest', '陷阱箱', 27),
  barrel: spec('barrel', '木桶', 27),
  hopper: spec('hopper', '漏斗', 5),
  furnace: spec('furnace', '熔炉', 3, ['输入', '燃料', '输出']),
  blast_furnace: spec('blast_furnace', '高炉', 3, ['输入', '燃料', '输出']),
  smoker: spec('smoker', '烟熏炉', 3, ['输入', '燃料', '输出']),
  dispenser: spec('dispenser', '发射器', 9),
  dropper: spec('dropper', '投掷器', 9),
  shulker_box: spec('shulker_box', '潜影盒', 27),
  brewing_stand: spec('brewing_stand', '酿造台', 5, ['药水槽1', '药水槽2', '药水槽3', '原料', '燃料']),
  crafter: spec('crafter', '合成器', 9),
  hopper_minecart: spec('hopper_minecart', '漏斗矿车', 5),
  chest_minecart: spec('chest_minecart', '箱子矿车', 27),
  oak_chest_boat: spec('oak_chest_boat', '运输船（橡木）', 27),
  spruce_chest_boat: spec('spruce_chest_boat', '运输船（云杉木）', 27),
  birch_chest_boat: spec('birch_chest_boat', '运输船（白桦木）', 27),
  jungle_chest_boat: spec('jungle_chest_boat', '运输船（丛林木）', 27),
  acacia_chest_boat: spec('acacia_chest_boat', '运输船（金合欢木）', 27),
  dark_oak_chest_boat: spec('dark_oak_chest_boat', '运输船（深色橡木）', 27),
  mangrove_chest_boat: spec('mangrove_chest_boat', '运输船（红树木）', 27),
  cherry_chest_boat: spec('cherry_chest_boat', '运输船（樱花木）', 27),
  bamboo_chest_raft: spec('bamboo_chest_raft', '运输竹筏', 27),
  pale_oak_chest_boat: spec('pale_oak_chest_boat', '运输船（苍白橡木）', 27),
  vinyl_chest_boat: spec('vinyl_chest_boat', '运输船（紫珀木）', 27)
})

function shortContainerId(id) {
  if (typeof id !== 'string') return ''
  const s = id.trim().toLowerCase()
  return s.startsWith(MINECRAFT) ? s.slice(MINECRAFT.length) : s
}

/** 判断某方块/实体 ID 是否为容器。 */
export function isContainerBlock(blockId) {
  return Boolean(CONTAINER_SPECS[shortContainerId(blockId)])
}

/** 获取容器规格；非容器返回 null。 */
export function getContainerSpec(blockId) {
  const id = shortContainerId(blockId)
  if (!id) return null
  if (CONTAINER_SPECS[id]) return CONTAINER_SPECS[id]
  // 熔炉变体（如 custom:furnace）不识别；潜影盒有 16 种颜色
  if (/_shulker_box$/.test(id)) return CONTAINER_SPECS.shulker_box
  if (/_chest_boat$/.test(id)) return CONTAINER_SPECS.oak_chest_boat
  if (/_chest_raft$/.test(id)) return CONTAINER_SPECS.bamboo_chest_raft
  return null
}

// 常见物品堆叠上限（用于把数量换算成“组”）
const STACK_MAX = 64
const STACK_16 = new Set(['bucket', 'water_bucket', 'lava_bucket', 'milk_bucket', 'ender_pearl', 'snowball', 'egg', 'ender_eye'])

function stackSizeFor(itemId) {
  const id = shortContainerId(itemId)
  if (STACK_16.has(id)) return 16
  if (/_boat$/.test(id) || /_sign$/.test(id) || id === 'minecart' || /_minecart$/.test(id) || id === 'saddle' || id === 'bed' || id === 'shield') return 1
  return STACK_MAX
}

function itemName(item) {
  if (typeof item === 'string') return prettify(shortContainerId(item))
  const id = shortContainerId(item?.id || item?.type || item?.Name || item?.item || '')
  return prettify(id) || '未知物品'
}

/**
 * 汇总容器内物品：
 *   { totalItems, uniqueTypes, entries: [{ id, name, count, stacksText }], stacksText }
 * 物品条目可以是 `{ id/count }`、`{ id, Count }` 或 `{ item: 'id', amount }`。
 *
 * @param {Array} items
 * @returns {{ totalItems: number, uniqueTypes: number, entries: Array, stacksText: string }}
 */
export function summarizeContainerItems(items) {
  const list = Array.isArray(items) ? items : []
  const counts = new Map()
  let totalItems = 0
  for (const item of list) {
    if (item === null || item === undefined) continue
    let id, count
    if (typeof item === 'string') {
      id = shortContainerId(item)
      count = 1
    } else if (typeof item === 'object') {
      id = shortContainerId(item.id || item.type || item.item || item.Name || 'unknown')
      count = Number(item.count ?? item.Count ?? item.amount ?? item.Counted ?? 1)
    } else continue
    if (!Number.isFinite(count) || count <= 0) continue
    count = Math.floor(count)
    if (count <= 0) continue
    counts.set(id, (counts.get(id) ?? 0) + count)
    totalItems += count
  }
  const entries = Array.from(counts, ([id, count]) => {
    const stack = stackSizeFor(id)
    const stacks = Math.floor(count / stack)
    const rest = count % stack
    const stacksText = rest > 0
      ? `${stacks > 0 ? stacks + ' 组 + ' : ''}${rest}`
      : `${stacks} 组`
    return { id, name: prettify(id), count, stacksText }
  }).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))

  let groups = 0, rest = 0
  for (const e of entries) {
    const stack = stackSizeFor(e.id)
    groups += Math.floor(e.count / stack)
    rest += e.count % stack
  }
  const stacksText = rest > 0
    ? (groups > 0 ? `${groups} 组 + ${rest} 个` : `${rest} 个`)
    : (groups > 0 ? `${groups} 组` : '0 个')
  return { totalItems, uniqueTypes: counts.size, entries, stacksText }
}

/**
 * 统计蓝图中所有实体与容器内预装物品，供「材料清单」展示。
 *
 * @param {Array} [entities=[]]
 * @param {Array} [tileEntities=[]]
 * @returns {{
 *   entityCount: number,
 *   entitiesByType: Record<string, number>,
 *   entityItems: Array<{ id: string, mcId: string, name: string, count: number }>,
 *   totalEntities: number,
 *   containerCount: number,
 *   nonEmptyContainers: number,
 *   totalStoredItems: number,
 *   storedByType: Record<string, number>,
 *   storedDetails: Array<{ id: string, name: string, count: number }>,
 *   storedItems: Array<{ id: string, name: string, count: number }>,
 *   stacksText: string
 * }}
 */
export function computeEntityAndContainerMaterials(entities = [], tileEntities = []) {
  const ents = Array.isArray(entities) ? entities : []
  const tes = Array.isArray(tileEntities) ? tileEntities : []

  const entitiesByType = {}
  for (const e of ents) {
    if (!e) continue
    const id = normalizeEntityId(e.id || e.type || e.name || 'unknown') || 'unknown'
    entitiesByType[id] = (entitiesByType[id] ?? 0) + 1
  }
  // 实体清单（按数量降序、同数按 id 排序）：供材料清单「实体清单」分组展示
  const entityItems = Object.entries(entitiesByType)
    .map(([id, count]) => {
      const info = resolveEntityInfo(id)
      return { id, mcId: info.mcId, name: info.name, count }
    })
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))

  // 容器：方块实体（type/id 为容器）+ 实体（矿车/箱子船等带库存）
  let containerCount = 0
  let nonEmptyContainers = 0
  const collected = []

  const considerContainer = (entry) => {
    if (!entry) return
    const raw = entry.id || entry.type || entry.Name || entry.block || ''
    const spec = getContainerSpec(raw)
    if (!spec) return
    containerCount++
    const items = Array.isArray(entry.items) ? entry.items : Array.isArray(entry.Inventory) ? entry.Inventory : []
    // 兼容历史 `equipment` 槽位对象（如 `{ head: { id }, mainhand: { id } }`）
    const equipped = entry.equipment && typeof entry.equipment === 'object' && !Array.isArray(entry.equipment)
      ? equipmentToItems(entry.equipment) : []
    const sum = summarizeContainerItems(items.length ? items : equipped)
    if (sum.totalItems > 0) {
      nonEmptyContainers++
      for (const e of sum.entries) collected.push({ id: e.id, count: e.count })
    }
  }
  for (const te of tes) considerContainer(te)
  for (const e of ents) {
    if (getContainerSpec(e?.id || e?.type)) considerContainer(e)
  }

  // 汇总全部容器物品（去重合并、按数量降序）
  const stored = summarizeContainerItems(collected)
  const storedItems = stored.entries.map(e => {
    let name = e.name
    try {
      const info = resolveBlockInfo(e.id)
      if (info && info.name) name = info.name
    } catch { /* 保持默认美化名 */ }
    return { id: e.id, name, count: e.count, stacksText: e.stacksText }
  })

  return {
    entityCount: ents.length,
    totalEntities: ents.length,
    entitiesByType,
    entityItems,
    containerCount,
    nonEmptyContainers,
    totalStoredItems: stored.totalItems,
    storedByType: Object.fromEntries(stored.entries.map(e => [e.id, e.count])),
    storedDetails: storedItems,
    storedItems,
    stacksText: stored.stacksText
  }
}

// ============================================================================
// Phase 9：实体可视化元数据提取（TAG 类型化 NBT 与普通字段双兼容）
// ============================================================================

/** 是否为 TAG 类型化值 `[tagType, value]`（tagType 为字符串或数值） */
function isTagged(v) {
  return Array.isArray(v) && v.length === 2 &&
    (typeof v[0] === 'string' || typeof v[0] === 'number') &&
    !Array.isArray(v[0])
}

/** 解开一层 TAG 包装（支持多重嵌套） */
function unwrapValue(v) {
  let cur = v
  let guard = 0
  while (isTagged(cur) && guard++ < 8) {
    const tag = String(cur[0]).toLowerCase()
    const val = cur[1]
    // Compound / List 保持原样返回其 value（由调用方递归）
    if (tag === 'compound' || tag === 'list' || tag === 'int_array' || tag === 'long_array' || tag === 'byte_array') {
      return val
    }
    cur = val
  }
  return cur
}

/** 读取对象上的字段（普通对象键，或大小写不敏感匹配） */
function prop(obj, key) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  if (obj[key] !== undefined) return obj[key]
  const lower = key.toLowerCase()
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === lower) return obj[k]
  }
  return undefined
}

/** 把任意 NBT 值转成布尔；无法判断时返回 undefined */
function toBool(v) {
  if (v === undefined || v === null) return undefined
  const raw = unwrapValue(v)
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase()
    if (s === 'true' || s === '1') return true
    if (s === 'false' || s === '0' || s === '') return false
  }
  return undefined
}

/** 把任意 NBT 值转成字符串（去命名空间） */
function toStringValue(v) {
  if (v === undefined || v === null) return ''
  const raw = unwrapValue(v)
  if (Array.isArray(raw)) {
    // 兼容 RGB 整数数组（如 [255, 0, 0]）或嵌套列表
    if (raw.length === 3 && raw.every(n => typeof n === 'number')) {
      return '#' + raw.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')
    }
    if (raw.length === 1) return toStringValue(raw[0])
    return ''
  }
  if (raw && typeof raw === 'object') {
    // 兼容 TAG Compound 文本组件 / `{ value }` 包装
    const inner = prop(raw, 'value') ?? prop(raw, 'text')
    if (inner !== undefined && inner !== raw) return toStringValue(inner)
    return ''
  }
  let s = String(raw).trim()
  if (s.toLowerCase().startsWith(MINECRAFT)) s = s.slice(MINECRAFT.length)
  return s
}

/** 把数字/带类型的数字转成有限数字 */
function toNumber(v) {
  if (v === undefined || v === null) return undefined
  const raw = unwrapValue(v)
  if (typeof raw === 'boolean') return raw ? 1 : 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

/** 16 种染料颜色名（索引 0..15 与 NBT Color / CollarColor 数值一致） */
const DYE_COLORS = Object.freeze([
  'white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
  'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black',
])

/**
 * 把 NBT 数值染料色（0..15，16 表示默认无色）或颜色名归一为颜色名。
 * 非数字颜色名保持规范化后的字符串，空值返回 ''。
 */
function normalizeDyeColor(raw) {
  if (raw === undefined || raw === null || raw === '') return ''
  const unwrapped = unwrapValue(raw)
  if (typeof unwrapped === 'number' && Number.isFinite(unwrapped)) {
    const i = Math.trunc(unwrapped)
    if (i >= 0 && i < 16) return DYE_COLORS[i]
    if (i === 16) return 'default'
    return ''
  }
  const s = normalizeEntityId(toStringValue(raw))
  if (!s) return ''
  if (/^\d+$/.test(s)) {
    const i = Number(s)
    if (i >= 0 && i < 16) return DYE_COLORS[i]
    if (i === 16) return 'default'
    return ''
  }
  return s
}

/** 把字符串/JSON 文本/原始文本 JSON 对象转换为纯文本 */
function textValue(v) {
  if (v === undefined || v === null) return ''
  const raw = unwrapValue(v)
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return ''
    if (s.startsWith('{') || s.startsWith('"')) {
      try {
        const parsed = JSON.parse(s)
        if (typeof parsed === 'string') return parsed
        if (parsed && typeof parsed === 'object') return textOf(parsed)
      } catch { /* 保留原始文本 */ }
    }
    return s
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return textOf(raw)
  if (Array.isArray(raw)) {
    if (raw.length === 2 && typeof raw[0] === 'string' && typeof raw[1] === 'string') {
      return textValue([raw[0], raw[1]])
    }
    return raw.map(item => textValue(item)).filter(Boolean).join('')
  }
  return String(raw)
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (Array.isArray(node)) return node.map(textValue).filter(Boolean).join('')
  if (typeof node === 'object') {
    // 文本组件 { text }, { translate... }, { extra: [...] }
    const parts = []
    if (node.text !== undefined) parts.push(String(node.text))
    if (Array.isArray(node.extra)) parts.push(node.extra.map(textValue).filter(Boolean).join(''))
    if (node.translate && !node.text) parts.push(String(node.translate))
    return parts.join('')
  }
  return ''
}

/** 提取实体 NBT（兼容 nbt / NBT / 根对象直接存放） */
function entityNbt(entity) {
  if (!entity || typeof entity !== 'object') return {}
  const direct = entity.nbt ?? entity.NBT
  if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
    const unwrapped = isTagged(direct) ? unwrapValue(direct) : direct
    if (unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)) return unwrapped
  }
  // 某些调用方直接把 NBT 字段放在实体对象上
  return entity
}

/** 提取装备/物品列表（slot, id, count），支持 Litematica 样式 */
function extractItemsFrom(entry) {
  const out = []
  const source = entry && typeof entry === 'object' ? entry : null
  if (!source) return out
  const candidates = [
    prop(source, 'items'),
    prop(source, 'Inventory'),
    prop(source, 'equipment'),
  ]
  for (const list of candidates) {
    const raw = unwrapValue(list)
    if (!Array.isArray(raw)) continue
    for (const item of raw) {
      const it = unwrapValue(item)
      if (!it) continue
      if (typeof it === 'string') {
        const id = normalizeEntityId(it)
        if (id) out.push({ slot: '', id, count: 1 })
        continue
      }
      if (typeof it !== 'object') continue
      let id = prop(it, 'id') ?? prop(it, 'item') ?? prop(it, 'type')
      const slot = extractSlot(it)
      if (id === undefined) {
        // `{ head: { id, count } }` 形式的槽位映射
        for (const key of Object.keys(it)) {
          const inner = unwrapValue(it[key])
          if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
            const innerId = prop(inner, 'id') ?? prop(inner, 'item')
            if (innerId !== undefined) {
              const normalized = normalizeEntityId(toStringValue(innerId))
              const count = toNumber(prop(inner, 'count') ?? prop(inner, 'Count') ?? 1) ?? 1
              if (normalized) out.push({ slot: key, id: normalized, count: Math.max(1, Math.floor(count)) })
            } else {
              const normalized = normalizeEntityId(toStringValue(inner))
              if (normalized) out.push({ slot: key, id: normalized, count: 1 })
            }
          }
        }
        continue
      }
      const normalizedId = normalizeEntityId(toStringValue(id))
      if (!normalizedId) continue
      const count = toNumber(prop(it, 'count') ?? prop(it, 'Count') ?? prop(it, 'amount') ?? 1) ?? 1
      let slotName = slot
      if (!slotName && Array.isArray(raw)) slotName = ''
      out.push({ slot: slotName, id: normalizedId, count: Math.max(1, Math.floor(count)) })
    }
  }
  return out
}

function extractSlot(item) {
  if (!item || typeof item !== 'object') return ''
  const slotRaw = prop(item, 'slot') ?? prop(item, 'Slot')
  if (slotRaw === undefined) return ''
  const raw = unwrapValue(slotRaw)
  if (typeof raw === 'string') return normalizeEntityId(raw)
  if (typeof raw === 'number') {
    // 原版头盔/胸甲/护腿/靴子/主手/副手 槽位索引
    const map = { 103: 'head', 102: 'chest', 101: 'legs', 100: 'feet', 98: 'mainhand', 99: 'offhand' }
    return map[raw] ?? ''
  }
  return ''
}

/** 提取单个实体的可视化元数据（递归用于乘客） */
function extractOneVisual(entity) {
  if (!entity || typeof entity !== 'object' || Array.isArray(entity)) return null
  const nbt = entityNbt(entity)

  const rawId = entity.id ?? entity.type ?? prop(nbt, 'id')
  const id = normalizeEntityId(toStringValue(rawId))

  // VillagerData compound（顶层或乘客 NBT）
  let villagerType = ''
  let villagerProfession = ''
  const vd = unwrapValue(prop(nbt, 'VillagerData') ?? prop(entity, 'VillagerData'))
  if (vd && typeof vd === 'object' && !Array.isArray(vd)) {
    villagerType = normalizeEntityId(toStringValue(prop(vd, 'type')))
    villagerProfession = normalizeEntityId(toStringValue(prop(vd, 'profession')))
  }

  // 朝向与展示框旋转
  const facingRaw = prop(nbt, 'Facing') ?? entity.facing
  const facing = facingRaw === undefined || facingRaw === null ? null : unwrapValue(facingRaw)
  const itemRotationRaw = prop(nbt, 'ItemRotation') ?? entity.itemRotation
  const itemRotation = itemRotationRaw === undefined || itemRotationRaw === null
    ? null : (toNumber(itemRotationRaw) ?? null)

  // 变体：与渲染主链路口径一致，同时读取实体字段与 NBT variant / Variant / Type
  const variantRaw = entity.variant ?? prop(nbt, 'variant') ?? prop(nbt, 'Variant') ?? prop(nbt, 'Type') ?? entity.boatType
  let boatType = ''
  let variant = ''
  const variantText = normalizeEntityId(toStringValue(variantRaw))
  const boatIds = new Set(['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak', 'bamboo'])
  if (boatIds.has(variantText)) boatType = variantText
  else variant = variantText

  // 幼年
  const isBaby = toBool(prop(nbt, 'IsBaby') ?? entity.isBaby) ?? false
  const invisible = toBool(prop(nbt, 'Invisible') ?? entity.invisible) ?? false
  const colorNbt = prop(nbt, 'Color')
  const isShulker = id === 'shulker'

  const meta = {
    id,
    isBaby,
    facing,
    itemRotation,
    invisible,
    boatType,
    variant,
    villagerType,
    villagerProfession,
    // 数值 0..15（NBT Color / CollarColor）映射为颜色名，同时兼容颜色名输入
    sheepColor: isShulker ? '' : normalizeDyeColor(colorNbt ?? entity.sheepColor ?? entity.color),
    shulkerColor: normalizeDyeColor(entity.shulkerColor ?? (isShulker ? colorNbt : '')),
    collarColor: normalizeDyeColor(prop(nbt, 'CollarColor') ?? entity.collarColor),
    displayState: entity.displayState ?? null,
    passengers: [],
  }
  return { meta, entity, nbt }
}

/** 解析乘客列表（支持 Litematica 嵌套 Passengers） */
function extractPassengers(entity) {
  const nbt = entityNbt(entity)
  const rawList = prop(nbt, 'Passengers') ?? prop(entity, 'passengers')
  const list = unwrapValue(rawList)
  if (!Array.isArray(list)) return []
  const out = []
  for (const entry of list) {
    const p = unwrapValue(entry)
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue
    const parsed = extractOneVisual(p)
    if (!parsed) continue
    const { meta, nbt: pNbt } = parsed
    const rot = unwrapValue(prop(pNbt, 'Rotation'))
    let yaw = 0
    let pitch = 0
    if (Array.isArray(rot) && rot.length >= 2) {
      pitch = toNumber(rot[0]) ?? 0
      yaw = toNumber(rot[1]) ?? 0
    } else {
      yaw = toNumber(p.yaw) ?? 0
      pitch = toNumber(p.pitch) ?? 0
    }
    const customNameRaw = prop(pNbt, 'CustomName') ?? p.customName
    const customName = customNameRaw === undefined ? '' : textValue(customNameRaw)
    const armorStandRaw = prop(pNbt, 'ArmorStand')
    const armorStand = armorStandRaw !== undefined ? parseArmorStand(armorStandRaw)
      : meta.id === 'armor_stand' ? parseArmorStand(pNbt) : undefined
    const entryMeta = {
      id: meta.id,
      yaw,
      pitch,
      customName,
      items: extractItemsFrom(p),
      isBaby: meta.isBaby,
      variant: meta.variant,
      villagerType: meta.villagerType,
      villagerProfession: meta.villagerProfession,
      armorStand: armorStand !== undefined ? parseArmorStand(armorStand) : undefined,
      nbt: p,
    }
    // 递归：嵌套乘客（船里僵尸等）
    const nested = extractPassengers(p)
    if (nested.length) entryMeta.passengers = nested
    out.push(entryMeta)
  }
  return out
}

function parseArmorStand(raw) {
  const data = unwrapValue(raw)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const pose = unwrapValue(prop(data, 'Pose'))
  const poseOut = {}
  if (pose && typeof pose === 'object') {
    for (const key of Object.keys(pose)) {
      let value = unwrapValue(pose[key])
      if (value && typeof value === 'object' && Array.isArray(value.items)) value = value.items
      if (Array.isArray(value) && value.length >= 3) {
        const rotation = value.slice(0, 3).map(toNumber)
        if (rotation.every(Number.isFinite)) poseOut[key] = rotation
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const rotation = ['x', 'y', 'z'].map(axis => toNumber(prop(value, axis)))
        if (rotation.every(Number.isFinite)) poseOut[key] = rotation
      }
    }
  }
  return {
    showArms: toBool(prop(data, 'ShowArms')) ?? false,
    noBasePlate: toBool(prop(data, 'NoBasePlate')) ?? false,
    small: toBool(prop(data, 'Small')) ?? false,
    marker: toBool(prop(data, 'Marker')) ?? false,
    invisible: toBool(prop(data, 'Invisible')) ?? false,
    showName: toBool(prop(data, 'ShowName')) ?? false,
    pose: poseOut,
  }
}

/**
 * 从实体对象及其 `nbt` 安全提取可视化元数据（支持 TigerPath/typed NBT `[tagType, value]` 与普通字段）。
 *
 * @param {object} entity
 * @returns {{
 *   id: string, isBaby: boolean, facing: any, itemRotation: number|null, invisible: boolean,
 *   boatType: string, variant: string, villagerType: string, villagerProfession: string,
 *   sheepColor: string, shulkerColor: string, collarColor: string, displayState: any,
 *   passengers: Array
 * }}
 */
export function extractEntityVisualMeta(entity) {
  const empty = {
    id: '',
    isBaby: false,
    facing: null,
    itemRotation: null,
    invisible: false,
    boatType: '',
    variant: '',
    villagerType: '',
    villagerProfession: '',
    sheepColor: '',
    shulkerColor: '',
    collarColor: '',
    displayState: null,
    passengers: [],
  }
  if (!entity || typeof entity !== 'object' || Array.isArray(entity)) return empty
  const parsed = extractOneVisual(entity)
  if (!parsed) return empty
  const { meta } = parsed
  const passengers = extractPassengers(entity)
  return {
    id: meta.id,
    isBaby: Boolean(meta.isBaby),
    facing: meta.facing ?? null,
    itemRotation: meta.itemRotation ?? null,
    invisible: Boolean(meta.invisible),
    boatType: meta.boatType ?? '',
    variant: meta.variant ?? '',
    villagerType: meta.villagerType ?? '',
    villagerProfession: meta.villagerProfession ?? '',
    sheepColor: meta.sheepColor ?? '',
    shulkerColor: meta.shulkerColor ?? '',
    collarColor: meta.collarColor ?? '',
    displayState: meta.displayState ?? null,
    passengers,
  }
}
