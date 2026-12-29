// 句子中的对象和问题往往不相邻。目录、浏览器与助手首轮摘录共用同一组意图。
// 每行需同时命中对象和属性。加分只供排序，不代替读表。
const topics=[
  [/技能点|前置技能|士气期望|士气需求|学习技能|应用科学研究|机电工程|技能树|研究员|兴趣组/,/几级|怎么学|学会|技能|经验|士气|兴趣|几[个]?点|多少点|升级|上岗/,'calc:skills book_opening_crew'],
  [/核研究|材料研究|应用科学研究|辐射粒子|人力粒子|radbolt/,/几发|多少发|铀矿|开几|批|实收|损失|库存|容量|耗材|需要多少|几次/,'calc:radbolts mechanic:radbolts calc:research'],
  [/核研究|材料研究终端|辐射粒子|人力粒子|radbolt/,/打不到|丢失|命中|接合板|穿透|实收|过量|发射|伤人|射线|朝向/,'mechanic:radbolts calc:radbolts book_advanced_materials'],
  [/甜素甲虫|虫果果虫|虫果芽|虫木|虫果|wormplant|grubfruit|sweetle/,/进度|倒退|变种|转种|转化|变身|照料|重置|变慢|授粉|几株|加速|速度|变成|催熟|生长率|掉果|落果|挂果|成熟后/,'mechanic:grubfruit calc:grubfruit book_ranches'],
  [/脱盐器|净水器|净水机|混水|污染浓盐水|desalinator|watersieve/,/直连|串联|前后顺序|谁在前|需要筛选|液体筛选|混着|直通|损坏|会坏|过滤器|混水|堵塞|断砂|断电|停电|失电|不通水|排液|过水/,'mechanic:waterline book_water_vents calc:waterline'],
  [/脱盐|净水|盐水|污水|污染水|混水/,/供砂|产水量|出水量|耗砂|需要多少砂|过滤介质用量|几台|耗材|每秒产|用电量|产盐量|清盐|多久满|满仓|盐仓/,'calc:waterline book_water_vents mechanic:waterline'],
  [/库存|储量|余量|存量|断供|剩余|补给/,/耗尽|触阈|多久|多长|见底|阈值|净耗|还能撑|能撑|什么时候补|何时补|补给时机|提前量/,'calc:reserve book_irrigation_heat'],
  [/作物|成熟|种植|收获|自然|植株|棕榈|掉果|挂留|掉落/,/挂留|掉落|落木|自动收获|自行脱落|多久掉|掉果|采收间隔|等几(?:个)?周期/,'calc:croptime book_irrigation_heat calc:harvest'],
  [/清扫器|清扫臂|自动臂|机械臂|sweeper/,/选址|遮挡|覆盖|布置|范围|布臂|放哪|够不到|接收点|可达|供肥|送料|几台/,'calc:sweep book_farm_expansion building:SolidTransferArm'],
  [/研究点|研究路线|科技树|科研|前置科技|研究耗材|解锁|研究顺序|科技路线/,/研究|路线|前置|耗材|解锁|怎么|哪些|多少|顺序|成本|科技树/,'calc:research'],
  [/背[景板]?墙|天然背板|backwall/,/传热|换热|导热|散热|保温|热量|温度/,'mechanic:backwall calc:wall book_natural_backwall'],
  [/绒[玛犸毛]兔|猛犸兔|bammoth|icebelly/,/隔热|保温|体温|低温|冷棚|升温|热图|皮厚|产热/,'mechanic:insulation critter:IceBelly book_ranch_climate'],
  [/夹层|楼层|温区|分区|冷热相间|冷热交错/,/温控|冷|热|种植|牧场|养殖|农牧|分层|布局|合并|分组|重排|起始生态/,'calc:climate mechanic:zoning book_thermal_zoning'],
  [/植物|种植|农作物|作物|果薯|植株|米虱|小麦|毛刺花|蘑菇|水生/,/压力|气压|气体|浸水|溺水|枯萎|萎蔫|不长|停长|杂气|淹没|逐格|环境诊断|背墙|支撑|光照/,'mechanic:atmosphere calc:atmosphere book_crops'],
  [/养殖|牧场|动物|兔|壁虎|哈奇|帕库|啃食|活株/,/饲料|消耗|喂养|啃食|喂几|能养|多少株|几株|吃什么|吃多少|要吃|活株|代谢/,'calc:ranch mechanic:rations book_ranch_feed'],
  [/帕库|pacu|鱼池/,/养殖|自动|拥挤|繁殖|挤压|转运|计数|换代|幼鱼|鱼苗|放生|补鱼/,'critter:Pacu book_pacu_audit book_pacu_lift'],
  [/口粮|食物|热量需求/,/种植|多少株|供应|人数|几人|面积/,'calc:harvest mechanic:rations'],
  [/压力|温度|起始|开局|尺寸|地形|生态|特质/,/星体|群星|星群|星球|小行星|谷神星|汪洋星|古迹星|金属富足/,'mechanic:start_climate calc:climate'],
  [/开局|初始|开荒|排班|工作优先/,/人选|选人|复制人|排班|特质|兴趣|优先|设置|三人/,'book_opening_crew book_first_five'],
  [/金属精炼|炼钢|炼铁|一炉/,/炉|温升|冷却|升温|加热|温度|爆管|炸管|回用/,'calc:refinery mechanic:steel book_steel'],
  [/气泵|氢电|自供电|制氧|电解器|电解水|spom/,/耗|产|多少|每秒|周期|供应|人数|功率|氢气|氧气|几台|用水|需要/,'calc:spom mechanic:oxygen book_spom'],
  [/气液|液管|气管|管道|运力|运输|物流|跨区|送水|分流|中转/,/跨区|瓶颈|优先|供需|缺水|运量|运力|中转|单向|并联|分配/,'calc:shipping calc:throughput'],
  [/产线|生产链|供需|平衡|制氧与氢电|产量目标/,/当量|联立|反推|平衡|生产链|供需|净流量/,'calc:balance mechanic:production'],
  [/喷泉|间歇泉|喷孔|火山|水泉|调谐|增幅/,/调谐|平均|产量|产出|活跃|储备|休眠|流量|喷发|冷却/,'calc:geyser mechanic:geotune book_geotuning'],
  [/航天|火箭|太空|推进剂|星舰/,/航程|速度|燃料|能飞|氧化剂|引擎|推进剂|搭配|高度|载重|消耗|耗水/,'calc:rocket mechanic:rocket book_spaceflight'],
  [/液冷|调温器|冷媒|液温调节/,/冷量|功率|移热|耗电|温差|旁通|出口/,'calc:coolant book_aquatuner_bypass'],
  [/汽轮|蒸汽涡轮/,/热量|发电|回热|耗汽|功率|冷却/,'calc:turbine book_steam_return'],
  [/保鲜|冰箱|腐烂|变质/,/温度|食物|冷冻|无菌|保鲜/,'mechanic:pantry'],
];
const attributes=[
  [/沸点|沸腾|汽化|熔点|凝固|冰点|熔化|成蒸汽|结冰|比热|导热率|相变|热容/,'element'],
  [/耗水|耗电|发热|功率|电量|需要多少电|建筑尺寸|过热|建造材料|建筑材料/,'building'],
  [/种植|植株|作物|挂留|自然掉落|落木|不长|生长|停长|萎蔫|枯萎|灌溉|施肥|杂气|气压|开花|支撑|光照|浸水|淹水/,'plant'],
  [/保温|隔热|喂养|饲料|养殖|体温|吃什么|吃多少|产蛋|繁殖|舒适温度|啃食/,'critter'],
  [/星群|星球|开局温度|起始温区|混入/,'cluster'],
  [/喷发|调谐|休眠/,'geyser'],[/食谱|做法|怎么做|配方|烹饪/,'recipe'],
  [/世界特质|互斥/,'worldTrait'],[/士气|特质|负面反应/,'trait'],
  [/每份|腐败|卡路里|保质期/,'food'],[/房间|格数|面积要求/,'room'],
];
export function questionTopics(q) {
  const ranks=new Map();
  for (const [topic,property,ids] of topics) if (topic.test(q)&&property.test(q)) {
    const strength=/为什么|原因|机制|怎么回事|原理/.test(q)?'mechanic':/试算|计算|多少|几台|几株|反推/.test(q)?'calc':'';
    for (const [i,id] of ids.split(' ').entries()) {
      const rank=76-i*3+(strength && id.startsWith(strength+':')?10:0);
      ranks.set(id,Math.max(ranks.get(id)??0,rank));
    }
  }
  return ranks;
}
const generic=new Set(['种植','养殖','食物','动物','植物','物品','通用','火箭','特质','金属','绝缘','绝热','生产','隔热','常用','元素','建筑','保温','材料','机械']);
const single=/^[水钢铁冰氧油盐氢煤铜金铅]$/;
export function sentenceMatch(q,filter) {
  if (q.length<4 || q.length>100 || !/\p{Script=Han}/u.test(q)) return ()=>0;
  const ranked=questionTopics(q);
  const related=attributes.filter(([re])=>re.test(q)).map(([,kind])=>kind);
  const value=q.replace(/^(?:麻烦|请问|请查|帮我查一下|帮我查|如何|怎么|求问|我想知道|查一下|查询)/,'');
  return item=>{
    let score=ranked.get(item.id)??0;
    const {kind,terms,normalized}=item;
    const focused=related.includes(kind);
    if (filter && filter!==kind) return 0;
    if (['guide','mechanic','calc'].includes(kind)) {
      // 同一对象的别名不能重复投票。推荐文章至少需要两个不同的线索。
      const matches=terms.filter(term=>term.length>=2&&!generic.has(term)&&q.includes(term));
      if (matches.some(a=>matches.some(b=>!a.includes(b)&&!b.includes(a)))) score=Math.max(score,50);
      return score;
    }
    if (!focused && !ranked.size && !/怎样|什么|数值|属性|条件|需要|适合|怎么|要求|多少|有什么|用量/.test(q)) return 0;
    for (const term of terms) {
      if (generic.has(term)&&term!==normalized || !value.includes(term)) continue;
      if (term.length<2 && !(single.test(term)&&value.startsWith(term)&&focused)) continue;
      if (/^[a-z\d]+$/i.test(term) && term.length<3) continue;
      if (!focused && (term.length<3 || generic.has(term))) continue;
      const direct=term===normalized || term===item.key.toLowerCase();
      const points=(focused?60:32)+Math.min(term.length,7)*4+(direct?7:0)+(value.startsWith(term)?8:0);
      score=Math.max(score,points);
    }
    return score;
  };
}
