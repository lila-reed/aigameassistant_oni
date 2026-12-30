/** 只给模型的工程复查要点。原生回执、动作权限和玩家验收状态均保持不变。 */
const checks = {
  rooms: {
    match: /寝室|宿舍|卧室|床位|造床|建床|首日床|床厕|厕所|如厕|卫生间|盥洗|卫浴|旱厕|洗手|公共厕所|Barracks|Latrine/i,
    book: 'book_first_cycle',
    text: '床厕先保可用，选址即留门墙，首晚后优先分室。逐区查房型 room.roomTypeId 和面积，Neutral 仍是临时设施。复核床可达、出口必经洗手、补料与实际使用。',
  },
  ranch: {
    match: /哈奇|牧场|畜舍|养殖|供肉|补栏|运蛋|取肉|收肉|动物搬运|牧业|Hatch|RanchStation/i,
    book: 'book_ranches',
    text: '建栏就查运输科技和 ConveyorBuild。第一次取肉前隔离或安排立即收肉，防同栏取食。清扫器接装载器和固体轨道，肉出栏保鲜、蛋分流落地。用 sweeper_reach 核掉落点与装载口，查实际到货和满仓。移取点只管活体。',
  },
  power: {
    match: /煤机|煤电|氢电|发电|燃料机|智能电池|智能蓄电池|供电|电网|电力|Generator|BatterySmart/i,
    book: 'book_power',
    text: '燃料机投运时逐网查 power、machine.details.logicPorts 和智能电池上下限。实测低电启动、高电有燃料仍停。补煤滑块不控启停。临时手停须列改造时机，消纳余氢先验满储去路。',
  },
  pod: {
    match: /打印[舱仓]|招[募人]|扩员|补人|招收|补给包|printing_pod/i,
    book: 'book_first_cycle',
    text: '开局、换周期或冷却到期查 printing_pod。就绪时按缺口评估补给与人选，满编也复查。无授权不开舱，物资包由玩家领取，禁止用招募动作代领。说明暂缓原因和复查时机。',
  },
  oxygen: {
    match: /制氧|电解|氧[氢舱]|高压氧|封舱|封口|液封|Hydra|Electrolyzer|主舱|氢舱/i,
    book: 'book_hydra',
    text: '制氧封最后一格、注液或通水前，先排人、清散物和拆料。layers.Pickupables 定位，items 核落地堆和送达，复查上下舱、透气砖及泵下。已封严禁为清场直接开舱。复测液封、气纯和实际交付。',
  },
  suits: {
    match: /气压服|服柜|换装|出舱|穿服|SuitLocker|Atmo_Suit/i,
    book: 'book_suit_reserve',
    text: '换班复查 suit_dock 可用满氧服、在外穿戴和磨损服 Worn_Atmo_Suit。查维修材料和返程空位，空柜不一定缺服，柜数不能代替可出勤数。',
  },
};
type Topic=keyof typeof checks;
const topics=Object.keys(checks) as Topic[];

export function requestsPatrol(prompt:string) {
  if(/(?:不要|不必|不用|无需|禁止|别|不准|不)[^，。！？、,\n]{0,8}(?:读|查|巡检|体检|验收|访问|连接)|(?:仅|只)(?:讨论|讲|设计|规划)|怎么|如何|离线|示例|假设|其他存档|历史存档|巡检(?:提醒|清单|方案|功能|文档|教程|模板|流程)/.test(prompt))
    return false;
  // “巡检基地的卧室”“基地餐厅验收”等局部任务仍走定点查询。
  return /(?:基地|殖民地|全站|全局|全岛)(?:做|来|进行|一次|一下|全面|整体|全局|只读|例行|的|\s)*(?:巡检|巡查|体检|验收)|(?:巡检|巡查|体检|验收)(?:一下|当前|整个|全|我的|这座|\s)*(?:基地|殖民地)(?=$|[\s，,。！!？?、]|并|然后|整体|全局)/.test(prompt);
}

/** 从任务匹配章节，避免让无关的单项委托携带整套长程经营提示。 */
export function inspectionGuide(prompt:string, documents:boolean, supervised=false) {
  // 监督任务通常首段重复长程目标，后面才是本轮现场。只缩小提示选择，不删改交给模型的原文。
  const lines=prompt.trim().split(/\r?\n/);
  const current=supervised&&lines.length>1&&/总目标|长期目标|多目标|目标并行/.test(lines[0])
    ?lines.slice(1).join('\n'):prompt;
  const broad=requestsPatrol(current)||/持续(?:建设|发展|建造|经营)|基地(?:发展|建设|经营)|发展基地|开局建设/.test(current);
  const selected=topics.filter(k=>broad||checks[k].match.test(current));
  if (!selected.length && !supervised) return '';
  return [
    '仅在委托范围内检查。区分临时可用、工程收尾和实际交付。安全预警和指定单项优先。遇到未收尾项，写明最紧急的一项、保底办法和复查时机，条件齐备后主动安排。不得代替玩家验收。',
    ...selected.map(k=>(documents?'['+checks[k].book+'] ':'')+checks[k].text),
  ].join('\n');
}

const parts:Record<string,Topic>={
  Bed:'rooms',LuxuryBed:'rooms',Outhouse:'rooms',FlushToilet:'rooms',WashBasin:'rooms',WashSink:'rooms',
  RanchStation:'ranch',CreatureFeeder:'ranch',CritterDropOff:'ranch',CritterPickUp:'ranch',
  Generator:'power',HydrogenGenerator:'power',MethaneGenerator:'power',PetroleumGenerator:'power',BatterySmart:'power',
  Electrolyzer:'oxygen',SuitLocker:'suits',SuitMarker:'suits',
};

/** 按真实工具事件触发，即使玩家只说“继续”也能带出工序交接点。同一任务每条只追加一次。 */
export function inspectionFeedback() {
  const seen=new Set<Topic>();
  return (method:string,args:Record<string,unknown>,raw:any,space=Infinity)=>{
    const hits=new Set<Topic>();
    const add=(k:Topic)=>{if(!seen.has(k))hits.add(k);};
    const part=(v:unknown)=>{if(typeof v==='string'&&Object.hasOwn(parts,v))add(parts[v]);};
    if (!Array.isArray(raw?.results))return [];
    if(method==='oni_execute' && Array.isArray(args.actions)) {
      const actions=args.actions;
      for(const [i,row] of raw.results.entries()){
        const a=actions[i];
        if(!row||row.error||!a||row.action!==a.action||row.result==null)continue;
        if(a.action==='build'||a.action==='build_line')part(a.args?.prefab);
        if(a.action==='attack')add('ranch');
        if(a.action==='generator_setting')add('power');
        if(a.action==='suit_request')add('suits');
        if(a.action==='printing_accept')add('pod');
      }
    }
    if(method==='oni_query')for(const [i,row] of raw.results.entries()){
      const t=row?.data;
      if(!t||row.error)continue;
      if(row.group==='build_check'&&Array.isArray(args.queries)&&args.queries[i]?.group==='build_check')
        part(args.queries[i].prefab);
      if(row.group==='printing_pod'&&t.state==='ready')add('pod');
      if(row.group==='room'&&['Barracks','Bedroom','Private Bedroom','Latrine','PlumbedBathroom'].includes(t.roomTypeId))add('rooms');
      if(row.group==='room'&&t.roomTypeId==='CreaturePen')add('ranch');
      if(row.group==='habitat'&&t.roomTypeId==='CreaturePen')add('ranch');
      if(row.group==='machine'&&t.found!==false)part(t.prefabId);
      if(row.group==='suit_dock'&&t.usable===false)add('suits');
      if(row.group==='blueprint')part(t.prefab);
    }
    const next:string[]=[];
    for(const k of hits){
      const note=checks[k].text;
      const cost=JSON.stringify(note).length+1;
      if(cost>space)continue;
      space-=cost;
      next.push(note);
      seen.add(k);
      if(next.length===3)break;
    }
    return next;
  };
}
