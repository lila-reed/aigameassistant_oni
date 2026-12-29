# 文档库维护说明

从本地游戏助手首页打开「缺氧 → 文档库」。无需进入游戏或连接模型。运行时文档库位于平台 `DATA_ROOT/oni_helper/library/`，此页显示服务器上的绝对路径，路径不会发给 Agent。玩家资料不会进入插件源码或 npm 包。`guide.md` 是随插件提供的内置指南，位于本目录。

## 短文与来源

在「文档库 → 短文」搜索标题、关键词或编号。内置速查与玩家确认发布的短文分开标注。攻略中的「速查」链接打开短文，短文下的「回到来源段落」可定位到每篇攻略中的引用。玩家 Markdown 也可以写 `[天然背景墙与哪一格换热](#tip_natural_backwall_heat)` 或 `[原章](#book_natural_backwall)`。

[随包短文](handbook/tips/)按开局与基地、生态、工业和水电管网分文件。每条的 `id` 稳定且以 `tip_` 开头，`sources` 按原文引用列出全部来源章节。正文最多 900 个字符，目录只含摘要和元数据。随包短文只读，不写入玩家资料或数据库。

## 内置攻略与蓝图索引

在「文档库」用主题、建筑名或蓝图编号检索。内置攻略为只读，打开正文上方的蓝图按钮可预览分层、端口和数字标记，点「复制 JSON」再到游戏中导入。没有启动游戏时也可阅读。保存自己的改造方案用「新增文档」，不会覆盖随包资料。

[攻略索引](handbook/catalog.json)中以 `book_` 开头的编号指向 [handbook](handbook/) 内的同名章节，文件名去掉前缀。配套图纸在 [blueprints](blueprints/) 下，使用 `oni.blueprint.v1`。图纸只描述结构与说明，明确标出的液层、阈值、配方、作物、供电和外接管线仍需按现场完成。下表中同一图纸可供多个主题选用。

多数章节开头可以展开估算。初值只供演示，不会读取存档。助手查到含 `estimate` 的正文后，也能按同一组字段核算。在不同档位改用当地人数、消耗和设备读数，先注明缺失条件。计算只使用明确给出的参数。

### 开局与生活

| 攻略 | 配套蓝图 JSON |
| --- | --- |
| [版本与 DLC 核查表](handbook/version_notes.md) | 先核查模式、个人需求与当前规则 |
| [开局选人、排班与工作优先级](handbook/opening_crew.md) | 先核查模式、个人需求与当前规则 |
| [开局五周期的排班、动线和口粮](handbook/first_five.md) | [梯井边的两层临时住区](blueprints/starter_spine.json) · [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) · [八株米虱木开放种植带](blueprints/mealwood_row.json) · [寒区刺壳果保冷棚](blueprints/frost_farm.json) |
| [从暂停到第一晚的厕所与宿舍](handbook/first_cycle.md) | [双厕双盆公共厕所](blueprints/starter_latrine.json) · [三人起步的四床宿舍](blueprints/starter_barracks.json) · [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) |
| [按小行星环境安排前几周期](handbook/starts.md) | [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) · [八株米虱木开放种植带](blueprints/mealwood_row.json) · [寒区刺壳果保冷棚](blueprints/frost_farm.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) |
| [封闭基地的分区、房间与出入口](handbook/sealed_base.md) | [八座餐厅与装饰位](blueprints/great_hall.json) · [三柜气压服单向检查口](blueprints/suit_gate.json) · [三人起步的四床宿舍](blueprints/starter_barracks.json) · [低位碳素脱离与净水回路](blueprints/carbon_loop.json) |
| [大基地的预留、通勤与分批启用](handbook/large_base.md) | [梯井边的两层临时住区](blueprints/starter_spine.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) · [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [一格深冻库和旁边的取餐位](blueprints/frozen_pantry.json) |
| [按交付量、占地与通勤时间选扩建方案](handbook/module_scale.md) | [梯井边的两层临时住区](blueprints/starter_spine.json) · [三柜气压服单向检查口](blueprints/suit_gate.json) · [三柜换装厅、独立呼吸供氧与双报警](blueprints/suit_hall.json) · [米虱木中梯三层田](blueprints/mealwood_atrium.json) · [哈奇畜舍 96 格短动线](blueprints/hatch_stable_96.json) · [紧凑高压制氧 · 五机五氧口](blueprints/hydra_five.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [带冷热缓冲的单程炼钢台](blueprints/steel_line.json) · [原油精炼器和独立天然气回收](blueprints/oil_refinery.json) · [火山石油锅 · 滴料、双温控和三程逆流](blueprints/volcano_boiler.json) |
| [小农场和畜舍怎样沿服务口扩建](handbook/farm_expansion.md) | [米虱木共享梯井种植翼](blueprints/mealwood_service_wing.json) · [米虱木中梯三层田](blueprints/mealwood_atrium.json) · [哈奇畜舍 48 格起步](blueprints/hatch_stable_48.json) · [哈奇畜舍 96 格短动线](blueprints/hatch_stable_96.json) · [哈奇畜舍与自动运蛋](blueprints/hatch_ranch.json) · [八株米虱木开放种植带](blueprints/mealwood_row.json) · [八株毛刺花照明水培架](blueprints/bristle_bay.json) · [四层牧场与独立冷暖支路](blueprints/stacked_stables.json) · [米虱木中梯田 · 八株标准层](blueprints/mealwood_deck.json) · [哈奇畜舍 · 48 扩 96 增建件](blueprints/hatch_extension.json) |
| [U 形水门、双液封与热桥](handbook/liquid_locks.md) | [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) · [三柜气压服单向检查口](blueprints/suit_gate.json) |
| [卫生间循环与净水溢流](handbook/plumbing.md) | [双厕净水回用与污水溢流](blueprints/washroom_loop.json) · [双厕双盆公共厕所](blueprints/starter_latrine.json) · [顶针芦苇污水消纳支路](blueprints/reed_outlet.json) |
| [供电、物流与自动化的失效保护](handbook/power.md) | [智能电池控煤电备用机](blueprints/coal_backup.json) · [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) · [带缓冲罐与智能电池的氢电支路](blueprints/hydrogen_bus.json) |

### 制氧、控温与工业

| 攻略 | 配套蓝图 JSON |
| --- | --- |
| [普通制氧与自供电电解系统](handbook/spom.md) | [单电解器分气与双路过滤](blueprints/oxygen_split.json) · [电解制氧与氢气分流 · 开放式样例](blueprints/electrolyzer_open.json) · [带缓冲罐与智能电池的氢电支路](blueprints/hydrogen_bus.json) · [混气筛选与双库验气段](blueprints/gas_sorter.json) |
| [高压制氧的液层、预充与停机](handbook/hydra.md) | [双液层高压电解单元](blueprints/hydra_cell.json) · [带缓冲罐与智能电池的氢电支路](blueprints/hydrogen_bus.json) |
| [紧凑高压制氧与多台电解器扩建](handbook/hydra_bank.md) | [紧凑高压制氧 · 双机双氧口](blueprints/hydra_pair.json) · [紧凑高压制氧 · 三机三氧口](blueprints/hydra_triple.json) · [紧凑高压制氧 · 五机五氧口](blueprints/hydra_five.json) · [紧凑高压制氧 · 双排十机分区供气](blueprints/hydra_ten.json) · [双液层高压电解单元](blueprints/hydra_cell.json) · [七格宽高压制氧 · 单机](blueprints/hydra_slim.json) · [七格宽高压制氧 · 双层独立出气](blueprints/hydra_column.json) · [十机一期 · 下排五机向下出氧](blueprints/hydra_lower.json) · [十机二期 · 上排增建件（缺底墙）](blueprints/hydra_upper.json) |
| [接手旧档时先恢复哪一段](handbook/legacy_colony.md) | [单电解器分气与双路过滤](blueprints/oxygen_split.json) · [富勒烯与超级冷却剂分路工位](blueprints/supercoolant_lab.json) |
| [高压制氧到底该由哪种气体叫停](handbook/electrolysis_balance.md) | [双液层高压电解单元](blueprints/hydra_cell.json) · [带缓冲罐与智能电池的氢电支路](blueprints/hydrogen_bus.json) |
| [温控与液冷蒸汽回路](handbook/temperature.md) | [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [金属轨道测温回流与冷却池](blueprints/rail_cooler.json) |
| [脚下积水、相邻池与降温时间](handbook/pool_inventory.md) | [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) |
| [冷热牧场怎样排层与改造](handbook/thermal_zoning.md) | [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [金属轨道测温回流与冷却池](blueprints/rail_cooler.json) · [三层冷热负荷与四种隔墙试验场](blueprints/thermal_stack.json) |
| [让牧场水温少跳动的独立回路](handbook/buffer_loop.md) | [牧场独立水环与冷源旁通](blueprints/ranch_buffer.json) · [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) |
| [让计量阀每次只放一批水](handbook/liquid_batch.md) | [先断电再复位的单批放液](blueprints/liquid_batch.json) · [有气顶的小液槽与进料许可](blueprints/liquid_guard.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) |
| [过滤门的秒数和气闸的动作](handbook/automation_timing.md) | [有气顶的小液槽与进料许可](blueprints/liquid_guard.json) · [五道错时气闸与低位接收槽](blueprints/magma_step.json) · [火山裂化热开关与首段逆流槽](blueprints/boiler_core.json) · [金属轨道测温回流与冷却池](blueprints/rail_cooler.json) · [双池补鱼闸与人工许可](blueprints/pacu_gate.json) |
| [进料联锁与断阀后的余量](handbook/liquid_guard.md) | [有气顶的小液槽与进料许可](blueprints/liquid_guard.json) · [四株保种田与余液备用库](blueprints/crop_reserve.json) · [火山裂化热开关与首段逆流槽](blueprints/boiler_core.json) |
| [石油锅的实际产量与局部相变](handbook/oil_balance.md) | [火山裂化热开关与首段逆流槽](blueprints/boiler_core.json) · [有气顶的小液槽与进料许可](blueprints/liquid_guard.json) |
| [四株备用田如何跨过一次断供](handbook/crop_reserve.md) | [四株保种田与余液备用库](blueprints/crop_reserve.json) · [羽叶果薯乙醇冷棚](blueprints/squash_row.json) · [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) |
| [液冷机旁通到底绕走多少冷媒](handbook/aquatuner_bypass.md) | [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [牧场独立水环与冷源旁通](blueprints/ranch_buffer.json) · [铌火山的分批冷池和可停采掘端](blueprints/niobium_quench.json) · [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) |
| [同一根冷管，哪一段在加热房间](handbook/pipe_balance.md) | [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [牧场独立水环与冷源旁通](blueprints/ranch_buffer.json) · [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) |
| [冷机停下后还要看多久](handbook/coolant_delay.md) | [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) |
| [把灌溉水的热量留在房外](handbook/irrigation_heat.md) | [房外调温的灌溉支路](blueprints/irrigation_exchanger.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) |
| [辨认精炼器的三批液体，算好下一炉](handbook/refinery_charge.md) | [精炼前的验水罐与人工放行](blueprints/coolant_check.json) · [带冷热缓冲的单程炼钢台](blueprints/steel_line.json) · [先断电再复位的单批放液](blueprints/liquid_batch.json) |
| [从第一炉钢到连续炼钢](handbook/steel.md) | [带冷热缓冲的单程炼钢台](blueprints/steel_line.json) · [石灰与精炼碳备料台](blueprints/lime_kiln.json) |
| [储油石、油井与背压处理](handbook/oil_well.md) | [储油石井口和侧置集油坑](blueprints/oil_well_head.json) |
| [原油精炼器与石油分配](handbook/refinery.md) | [原油精炼器和独立天然气回收](blueprints/oil_refinery.json) · [混气筛选与双库验气段](blueprints/gas_sorter.json) · [聚合物压塑器与冷凝回收槽](blueprints/polymer_press.json) |
| [火山裂化与逆流换热](handbook/boiler.md) | [火山裂化热开关与首段逆流槽](blueprints/boiler_core.json) · [五道错时气闸与低位接收槽](blueprints/magma_step.json) |
| [完整火山石油锅的接线与分段试车](handbook/volcano_boiler.md) | [火山石油锅 · 滴料、双温控和三程逆流](blueprints/volcano_boiler.json) · [火山裂化热开关与首段逆流槽](blueprints/boiler_core.json) · [五道错时气闸与低位接收槽](blueprints/magma_step.json) · [有气顶的小液槽与进料许可](blueprints/liquid_guard.json) |

### 食物、养殖与材料

| 攻略 | 配套蓝图 JSON |
| --- | --- |
| [作物选择与种植模块](handbook/crops.md) | [八株米虱木开放种植带](blueprints/mealwood_row.json) · [八株毛刺花照明水培架](blueprints/bristle_bay.json) · [二氧化碳下沉式夜幕菇窖](blueprints/mushroom_cellar.json) · [顶针芦苇污水消纳支路](blueprints/reed_outlet.json) · [冰霜小麦双管冷室](blueprints/cold_wheat.json) · [冰霜小麦门侧出粮](blueprints/cold_wheat_line.json) · [倒挂火椒与热污水支路](blueprints/pepper_row.json) · [水草浅池与盐水灌溉](blueprints/waterweed_bed.json) · [硫磺牧场与虫果照料带](blueprints/grubfruit_ranch.json) · [寒区刺壳果保冷棚](blueprints/frost_farm.json) |
| [轨道食材的升温、过墙和到货热量](handbook/rail_heat.md) | [牧场出货的架空真空轨和两端测温](blueprints/rail_gap.json) · [一格深冻库和旁边的取餐位](blueprints/frozen_pantry.json) |
| [冷库合堆回温与分批预冷](handbook/batch_chill.md) | [厨房前的分批预冷和手动放行](blueprints/batch_chill.json) · [一格深冻库和旁边的取餐位](blueprints/frozen_pantry.json) · [牧场出货的架空真空轨和两端测温](blueprints/rail_gap.json) |
| [大产量厨房、深冻库与余粮分流](handbook/frozen_pantry.md) | [一格深冻库和旁边的取餐位](blueprints/frozen_pantry.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [八座餐厅与装饰位](blueprints/great_hall.json) |
| [陆生与飞行动物牧场](handbook/ranches.md) | [哈奇畜舍与自动运蛋](blueprints/hatch_ranch.json) · [毛鳞壁虎分层饲养和修剪](blueprints/drecko_ranch.json) · [树鼠与乔木枝条畜舍](blueprints/arbor_pip.json) · [浮油生物二氧化碳与集油池](blueprints/slickster_ranch.json) · [喷浮飞鱼分气牧场](blueprints/puft_ranch.json) · [抛壳蟹就地移蛋与蜕壳回收](blueprints/pokeshell_ranch.json) · [硫磺牧场与虫果照料带](blueprints/grubfruit_ranch.json) · [电弧蛞蝓夜间充电廊](blueprints/slug_loft.json) · [锹环田鼠防钻掘围栏](blueprints/vole_pen.json) |
| [四层大牧场的排布与独立供回液](handbook/ranch_stack.md) | [四层牧场与独立冷暖支路](blueprints/stacked_stables.json) · [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [牧场独立水环与冷源旁通](blueprints/ranch_buffer.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) · [绒犸兔活株繁殖栏与两路乙醇](blueprints/bammoth_graze.json) · [狐鹿牧场与刺壳果饲料带](blueprints/flox_stable.json) |
| [牧场变热了，还是动物换了地方](handbook/exposure_shift.md) | [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [绒犸兔活株繁殖栏与两路乙醇](blueprints/bammoth_graze.json) · [皇犸兔定食修剪栏与独立收发轨](blueprints/bammoth_feed.json) |
| [大动物贴墙时为什么会冻伤](handbook/thermal_footprint.md) | [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [羽叶果薯乙醇冷棚](blueprints/squash_row.json) · [狐鹿牧场与刺壳果饲料带](blueprints/flox_stable.json) |
| [动物体温、饲料和房间温度](handbook/ranch_climate.md) | [狐鹿与哈奇的两条独立温控支路](blueprints/zoned_ranches.json) · [狐鹿牧场与刺壳果饲料带](blueprints/flox_stable.json) · [采光糖心树林与栓角海豹乙醇池](blueprints/bonbon_seal.json) · [羽叶果薯乙醇冷棚](blueprints/squash_row.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [毛鳞壁虎分层饲养和修剪](blueprints/drecko_ranch.json) |
| [从下一次吃到倒推牧场备粮](handbook/feed_reserve.md) | [尖块兽与叶块兽的分栏饲养](blueprints/lumb_stable.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [四株保种田与余液备用库](blueprints/crop_reserve.json) · [壁虎三间房与两种饲草温区](blueprints/drecko_split.json) |
| [备用饲料能不能换，换多少](handbook/feed_substitution.md) | [尖块兽与叶块兽的分栏饲养](blueprints/lumb_stable.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [八株毛刺花照明水培架](blueprints/bristle_bay.json) · [海梳蕨倒挂种植池](blueprints/seakomb_tank.json) |
| [牧场断粮先算饲料到嘴的速度](handbook/ranch_feed.md) | [尖块兽与叶块兽的分栏饲养](blueprints/lumb_stable.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [壁虎三间房与两种饲草温区](blueprints/drecko_split.json) · [帕库鱼浅池与投喂平台](blueprints/pacu_pool.json) |
| [绒犸兔剪毛、狐鹿长角与合格餐](handbook/meal_growth.md) | [绒犸兔活株繁殖栏与两路乙醇](blueprints/bammoth_graze.json) · [皇犸兔定食修剪栏与独立收发轨](blueprints/bammoth_feed.json) · [羽叶果薯乙醇冷棚](blueprints/squash_row.json) · [狐鹿牧场与刺壳果饲料带](blueprints/flox_stable.json) · [牧场独立水环与冷源旁通](blueprints/ranch_buffer.json) |
| [壁虎分房、补种与剪毛](handbook/drecko_split.md) | [壁虎三间房与两种饲草温区](blueprints/drecko_split.json) · [毛鳞壁虎分层饲养和修剪](blueprints/drecko_ranch.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) |
| [塔藻深池与矿甲龟的饲料账](handbook/tower_kelp.md) | [双株塔藻深池与独立调温管](blueprints/tower_kelp.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) |
| [冷棚背后的天然背景墙与预冷负担](handbook/natural_backwall.md) | [天然背景墙与池液换热对照](blueprints/backwall_pools.json) · [四层牧场与独立冷暖支路](blueprints/stacked_stables.json) |
| [寒区融冰、邻格气体与滴水预防](handbook/ice_contact.md) | [寒区冰壁与邻格气体对照室](blueprints/ice_contact.json) · [直落与逐层接水对照井](blueprints/drip_test.json) |
| [落液、在途水量和井底温度](handbook/droplet_balance.md) | [直落与逐层接水对照井](blueprints/drip_test.json) · [低位集水坑与液压启停取水](blueprints/water_intake.json) |
| [烟囱珊瑚和灯喙鱼能给基地多少氧](handbook/coral_balance.md) | [烟囱珊瑚两株供氧池](blueprints/coral_oxygen.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) · [气泉双压力控制与泵前温度保护](blueprints/gas_latch.json) |
| [水产养殖与水生作物](handbook/aquaculture.md) | [帕库鱼浅池与投喂平台](blueprints/pacu_pool.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) · [水生包粘胶棕榈宽株平台](blueprints/wide_farm.json) · [粘胶棕榈下层送硫](blueprints/palm_feeder.json) · [三株粘胶棕榈收木线](blueprints/palm_lumber.json) · [水草浅池与盐水灌溉](blueprints/waterweed_bed.json) · [巨钳蚌双床珍珠浅池](blueprints/clam_bed.json) · [双层墙壁种植箱试验池](blueprints/wall_reef.json) · [烟囱珊瑚两株供氧池](blueprints/coral_oxygen.json) · [海梳蕨倒挂种植池](blueprints/seakomb_tank.json) |
| [种蛋中转、孵化进度与活力](handbook/egg_nursery.md) | [分流来的种蛋、幼体与孵化位](blueprints/egg_nursery.json) · [双池补鱼闸与人工许可](blueprints/pacu_gate.json) · [壁虎三间房与两种饲草温区](blueprints/drecko_split.json) |
| [两间水下畜舍与共池计数](handbook/pond_rooms.md) | [两间水下畜舍共用一池](blueprints/shared_pond.json) · [隔墙双池与帕库鱼单向转运](blueprints/pacu_handoff.json) · [帕库鱼水下移取与上层缓冲池](blueprints/pacu_lift.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) |
| [把移取点夹在两池之间，鱼会到哪里](handbook/pacu_lift.md) | [帕库鱼水下移取与上层缓冲池](blueprints/pacu_lift.json) · [隔墙双池与帕库鱼单向转运](blueprints/pacu_handoff.json) · [双池补鱼闸与人工许可](blueprints/pacu_gate.json) |
| [旧帕库鱼池如何验收与改造](handbook/pacu_audit.md) | [双池补鱼闸与人工许可](blueprints/pacu_gate.json) · [隔墙双池与帕库鱼单向转运](blueprints/pacu_handoff.json) · [帕库鱼浅池与投喂平台](blueprints/pacu_pool.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) · [海梳蕨倒挂种植池](blueprints/seakomb_tank.json) |
| [低温辐射蜂巢的供矿、取铀与检修](handbook/beeta_hive.md) | [辐射蜂冷巢与检修供气](blueprints/beeta_hive.json) · [双 U 形深液封与中间真空段](blueprints/dual_u_lock.json) |
| [寒霜、史前和水生生态生产链](handbook/dlc_ecology.md) | [寒区刺壳果保冷棚](blueprints/frost_farm.json) · [采光糖心树林与栓角海豹乙醇池](blueprints/bonbon_seal.json) · [羽叶果薯乙醇冷棚](blueprints/squash_row.json) · [气囊芦荟冷坑与分段供气](blueprints/ice_oxylite.json) · [狐鹿牧场与刺壳果饲料带](blueprints/flox_stable.json) · [尖块兽与叶块兽的分栏饲养](blueprints/lumb_stable.json) · [漫殖藤单根双向长架](blueprints/ovagro_spine.json) · [巨蕨低温氯气培育室](blueprints/megafrond_room.json) · [水生包粘胶棕榈宽株平台](blueprints/wide_farm.json) · [帕库鱼浅池与投喂平台](blueprints/pacu_pool.json) · [带背景墙的水下畜舍作业面](blueprints/marine_ranch.json) |
| [热水制雪要跑多久](handbook/snow_workshop.md) | [两台制雪机和独立装运间](blueprints/snow_workshop.json) · [采光糖心树林与栓角海豹乙醇池](blueprints/bonbon_seal.json) · [花蜜冻结与蔗糖分流](blueprints/nectar_freezer.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) |
| [糖心树少开一排灯会少收多少花蜜](handbook/nectar_grove.md) | [三株糖心树的两层灯和花蜜出口](blueprints/nectar_grove.json) · [两台制雪机和独立装运间](blueprints/snow_workshop.json) · [采光糖心树林与栓角海豹乙醇池](blueprints/bonbon_seal.json) · [花蜜冻结与蔗糖分流](blueprints/nectar_freezer.json) |
| [栓角海豹吃树上的花蜜，还是另设冻结间](handbook/nectar_freezer.md) | [花蜜冻结与蔗糖分流](blueprints/nectar_freezer.json) · [采光糖心树林与栓角海豹乙醇池](blueprints/bonbon_seal.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) |
| [远程作业坞能省掉哪段路](handbook/remote_work.md) | [同星体双席远程控制走廊](blueprints/remote_console.json) · [常温同层远程梳理与修剪牧场](blueprints/remote_stable.json) · [储油石远程泄压与四路分管](blueprints/remote_well.json) · [储油石井口和侧置集油坑](blueprints/oil_well_head.json) · [原油精炼器和独立天然气回收](blueprints/oil_refinery.json) |
| [仿生复制人的供电、供氧与维护](handbook/bionics.md) | [仿生复制人补能和维护廊](blueprints/bionic_bay.json) |
| [塑料、石灰与超级冷却剂的生产路线](handbook/advanced_materials.md) | [石灰与精炼碳备料台](blueprints/lime_kiln.json) · [聚合物压塑器与冷凝回收槽](blueprints/polymer_press.json) · [毛鳞壁虎分层饲养和修剪](blueprints/drecko_ranch.json) · [双层墙壁种植箱试验池](blueprints/wall_reef.json) · [水生包粘胶棕榈宽株平台](blueprints/wide_farm.json) · [粘胶木材到橡胶密封圈](blueprints/rubber_line.json) · [富勒烯与超级冷却剂分路工位](blueprints/supercoolant_lab.json) · [竖排人力辐射粒子与材料研究](blueprints/materials_study.json) · [带人员联锁的双层材料研究站](blueprints/materials_study_guard.json) |

### 太空与间歇泉

| 攻略 | 配套蓝图 JSON |
| --- | --- |
| [地表太阳能的防陨石、清场与散热](handbook/surface_power.md) | [两扇地堡门与独立检修许可](blueprints/bunker_bay.json) |
| [太空探索时机与火箭推进](handbook/spaceflight.md) | [眼冒金星双端货舱装载平台](blueprints/launch_service.json) |
| [把液氧和液氢送到发射台](handbook/cryo_chamber.md) | [液氧或液氢的单介质冷凝舱](blueprints/cryo_chamber.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) · [眼冒金星双端货舱装载平台](blueprints/launch_service.json) |
| [换装厅缺氧，先看脱服后站在哪里](handbook/suit_hall.md) | [三柜换装厅、独立呼吸供氧与双报警](blueprints/suit_hall.json) · [三柜气压服单向检查口](blueprints/suit_gate.json) · [单电解器分气与双路过滤](blueprints/oxygen_split.json) |
| [出门前给回程留一罐氧](handbook/suit_reserve.md) | [三柜气压服单向检查口](blueprints/suit_gate.json) · [分段接落料的双梯井](blueprints/offset_shaft.json) · [单电解器分气与双路过滤](blueprints/oxygen_split.json) |
| [冰星梯井的落料和回程](handbook/shaft_safety.md) | [分段接落料的双梯井](blueprints/offset_shaft.json) · [三人起步的四床宿舍](blueprints/starter_barracks.json) · [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) |
| [载人飞行与小行星开荒](handbook/colonization.md) | [太空员舱单人短航生活层](blueprints/rocket_living.json) · [手摇起步科研与扩散供氧](blueprints/pioneer_power.json) · [三人起步的四床宿舍](blueprints/starter_barracks.json) |
| [水泉和蒸汽泉的非调谐开发](handbook/water_vents.md) | [低位集水坑与液压启停取水](blueprints/water_intake.json) · [脱盐器与净水器直连](blueprints/brine_treatment.json) · [低温蒸汽喷孔的外冷凝水室](blueprints/steam_condenser.json) · [双机蒸汽取水与退温排液](blueprints/steam_harvest.json) |
| [这口泉应该调几层](handbook/vent_levels.md) | [三台地质调谐仪的实验室](blueprints/geotuner_lab.json) · [双机蒸汽取水与退温排液](blueprints/steam_harvest.json) · [厨房保供与余气发电双库](blueprints/gas_priority.json) · [氢气喷孔的水冷热缓冲与双条件抽气](blueprints/hydrogen_vent.json) · [中等热负荷金属火山双机取料框架](blueprints/metal_tamer.json) · [调谐盐水泉的三路取水和排盐](blueprints/salt_steam.json) |
| [地质调谐仪与水泉的相变收益](handbook/geotuning.md) | [三台地质调谐仪的实验室](blueprints/geotuner_lab.json) · [双机蒸汽取水与退温排液](blueprints/steam_harvest.json) · [低温蒸汽喷孔的外冷凝水室](blueprints/steam_condenser.json) |
| [调谐盐水泉的积汽、排盐与独立取水](handbook/salt_steam.md) | [调谐盐水泉的三路取水和排盐](blueprints/salt_steam.json) · [双机蒸汽取水与退温排液](blueprints/steam_harvest.json) · [低温蒸汽喷孔的外冷凝水室](blueprints/steam_condenser.json) · [三台地质调谐仪的实验室](blueprints/geotuner_lab.json) |
| [铌火山的储热、分批冷池与结砖](handbook/niobium_quench.md) | [铌火山的分批冷池和可停采掘端](blueprints/niobium_quench.json) · [金属轨道测温回流与冷却池](blueprints/rail_cooler.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) |
| [汽轮机回水能不能冷却自己](handbook/steam_return.md) | [单机回水自冷与外冷预留](blueprints/steam_return.json) |
| [金属火山驯化与金属回收](handbook/metal_volcanoes.md) | [中等热负荷金属火山双机取料框架](blueprints/metal_tamer.json) · [金属轨道测温回流与冷却池](blueprints/rail_cooler.json) · [钢液温调节器与汽轮机旁通冷站](blueprints/cooling_loop.json) |
| [气泵为什么一直耗电，管里却只有几克](handbook/pump_energy.md) | [气泉双压力控制与泵前温度保护](blueprints/gas_latch.json) · [气泉缓冲室与双出口筛选](blueprints/gas_intake.json) · [厨房保供与余气发电双库](blueprints/gas_priority.json) · [二氧化碳热喷孔与按库存抽气](blueprints/carbon_vent.json) |
| [天然气喷孔、气室背压与厨房保供](handbook/gas_priority.md) | [厨房保供与余气发电双库](blueprints/gas_priority.json) · [气泉缓冲室与双出口筛选](blueprints/gas_intake.json) · [混气筛选与双库验气段](blueprints/gas_sorter.json) |
| [热喷孔旁养鱼，先看冷却，再看气泵](handbook/carbon_vent.md) | [二氧化碳热喷孔与按库存抽气](blueprints/carbon_vent.json) · [混气筛选与双库验气段](blueprints/gas_sorter.json) · [氢气喷孔的水冷热缓冲与双条件抽气](blueprints/hydrogen_vent.json) · [隔墙双池与帕库鱼单向转运](blueprints/pacu_handoff.json) |
| [气体喷口、其他间歇泉和地热设施](handbook/other_vents.md) | [气泉缓冲室与双出口筛选](blueprints/gas_intake.json) · [氢气喷孔的水冷热缓冲与双条件抽气](blueprints/hydrogen_vent.json) · [低位集水坑与液压启停取水](blueprints/water_intake.json) · [混气筛选与双库验气段](blueprints/gas_sorter.json) |

## 玩家文档的维护

| 文件 | 用途 | 维护方式 |
|---|---|---|
| [guide.md](guide.md) | 主助手自动读取的简短指引 | 在页面点「查看指引」。修改时直接编辑文件，新会话会读取最新内容 |
| `DATA_ROOT/oni_helper/library/index.json` | 索引数组，每条只有 `id`、`title`、`keywords` 和 `summary` | 在「文档库」新增、编辑或删除记录。不会随指引发给模型 |
| `DATA_ROOT/oni_helper/library/documents/` | 一篇文档一个 `<UUID>.md`，内容为 UTF-8 Markdown 原文 | 在编辑框粘贴正文或导入本机 UTF-8 文本，保存后随索引同步生效 |

指引写通用的目标分析、工程取舍和资料查阅方法。具体施工图与详细参数按主题收录到文档库。角色职责、具体权限、工具名与调用格式分别写入对应会话的提示词或工具说明。

玩家文档的标题最多 100 字，关键字 1 至 24 个，每个最多 64 字。摘要最多 800 字，宜说明适用场景、能回答的问题和限制。每篇正文最多 24,000 个 UTF-16 代码单元。正文可保留表格、推导、证据来源和版本条件。共享资料中不要放凭据或私人存档信息。

### 让助手能只读需要的一节

1. 标题写玩家会问的问题。摘要用一两句话说清适用对象和限制。关键词补上常用别名、症状和图号。
2. 每个 `##` 或 `###` 只解决一个判断。单独读这节也应能知道对象、版本、单位、必要条件和失效情形。表格旁写清测量位置与时间窗。父节不会自动带上子节的正文。
3. 过长小节会自动分段，无标题短文按正文处理。建议把诊断、改造、扩建和验收分别设标题。外部条件写在相应结论附近。避免只写“和上面相同”。
4. 目录和命中的标题仅供选读。文档修改后请重新获取节号。修订整篇资料仍需通读旧稿并由玩家确认新稿。

例如可以这样组织一节可独立复核的试验记录。

```markdown
## 混合水直连后，首批为什么少收 4.9 kg

在 U60 短批试车中，脱盐器先把污染浓盐水变成污染水和盐，后接净水器。
92 kg 进料应得到 64.4 kg 水。首批末池为 59.5 kg，净水器内还有 4.9 kg。
先查库存、供电、过滤介质和出口。补入 24 kg 污染水后再收 28.9 kg。
这次只验证了机内滞留。连续供水能力要另测。
```

### 文件与版本

- 新增时由服务器分配固定编号，改标题不改编号或路径。删除前会请求确认，并同时移除该条索引和对应的正文文件。
- 若文件被其他人修改，旧页面无法覆盖新版本。请先复制需要保留的修改，再刷新核对。
- 备份时停机复制平台 `DATA_ROOT/oni_helper/library/`。公共短文、玩家自建长文共用 `index.json` 和 `documents/<UUID>.md`，已审核计算脚本单独存放在 `scripts/`。内置攻略、指引和蓝图随插件更新。短文在「审核与存档」维护，直接修改文件会使正文与审核版本不符。
- 训练中拟定的文档经玩家确认全文后才会写入。图书馆管理员与普通助手只有只读检索权限。助手根据标题、关键词和摘要判断相关性，查询单点条件时可直接取唯一命中的短文。规划整项工作时先浏览概览，复查关键小节或按需读全文。发布方式、知识草稿与确认步骤见[新用户手册](../../../../../doc/README.md#训练与发布知识)。
