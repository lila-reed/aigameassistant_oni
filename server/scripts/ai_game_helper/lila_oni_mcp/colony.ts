import { z } from 'zod';

/** 复用已鉴权、带日志的调用入口。 */
type Call = (method: string, args: Record<string, unknown>) => Promise<any>;
/** 模型返回值必须经过动作专用校验。 */
type Decide = (instructions: string, evidence: unknown) => Promise<unknown>;
const CYCLE_SECONDS = 600;
const ALGAE_PER_SECOND = 0.55;
const OXYGEN_PER_SECOND = 0.5;
const NORMAL_BREATH = 0.1;
const MEALWOOD_PER_PERSON = 5;
const DIRT_PER_PLANT = 10;
const TECH_LIMIT = 200;
/** U60 MinionIdentity.GetCalorieBurnMultiplier 的基础倍率。 */
const HUNGER: Record<string,number> = {Disabled:0,Easy:0.5,Default:1,Hard:1.5,VeryHard:2};
const RESEARCH = z.object({ techId:z.string().nullable(), reason:z.string().max(240) }).strict();
const SITE = z.object({ index:z.number().int(), reason:z.string().max(240) }).strict();

/** 固定公式只用于普通复制人和满产粗估。缺失库存保留未知，不能当成零。 */
export function estimate(population: number, algaeKg?: number, seeds?: number) {
  const plants = population * MEALWOOD_PER_PERSON;
  const algaePerCycle = CYCLE_SECONDS * ALGAE_PER_SECOND;
  return {
    standardDuplicants: population,
    diffuser: { fullLoadAlgaeKgPerCycle:algaePerCycle, oxygenGramsPerSecond:OXYGEN_PER_SECOND*1000,
      demandGramsPerSecond:population*(NORMAL_BREATH*1000),
      fullLoadCycles:algaeKg == null ? null : Number((algaeKg/algaePerCycle).toFixed(2)) },
    rawMealwood: { plants, dirtKgPerCycle:plants*DIRT_PER_PLANT, missingSeeds:seeds == null ? null : Math.max(0,plants-seeds) },
  };
}

/** 把相关数据一次取回，仅交给模型计算依据、可用量与缺口。 */
export async function budgetSnapshot(call: Call, checkDiffuser: boolean) {
  const tags = ['Algae','BasicSingleHarvestPlantSeed','Dirt','Cuprite'];
  const [status,difficulty,people,...inventory] = await query(call, {group:'status'}, {group:'difficulty'},
    {group:'duplicants',limit:200}, ...tags.map(tag => ({group:'world_resources',tag})));
  const amounts = inventory.map((row:{present:boolean;amount:number;inventoryReady?:boolean}) => row.inventoryReady!==false && row.present ? row.amount : undefined);
  // 只借用已探索的原点查材料定义，不把它当作施工建议。
  let build;
  if (checkDiffuser) {
    const [map] = await query(call,{group:'survey',width:1,height:1});
    const prefab = 'MineralDeoxidizer';
    const [check] = await query(call,{group:'build_check',world:map.world,...map.origin,prefab});
    const cost = check.massKg[0];
    const copper = check.choices[0].includes('Cuprite') ? amounts[tags.indexOf('Cuprite')] : undefined;
    build = { prefab, metalOreCostKg:cost, acceptsCuprite:check.choices[0].includes('Cuprite'),
      cupriteShortfallKg:copper == null ? null : Math.max(0,Number((cost-copper).toFixed(2))) };
  }
  const hunger = difficulty.levels.CalorieBurn;
  const multiplier = HUNGER[hunger];
  const bionic = people.items.filter((p:{prefab:string})=>p.prefab==='BionicMinion').length;
  const diners = status.duplicants - bionic;
  const baseline = estimate(status.duplicants,amounts[0],amounts[1]);
  // 未读取完整名单或遇到 MOD 扩展难度时，不将缺失数据算作普通难度。
  const plants = people.items.length === status.duplicants && Number.isFinite(multiplier)
    ? Math.ceil(diners * MEALWOOD_PER_PERSON * multiplier) : null;
  return { build, stock:Object.fromEntries(tags.map((tag,i)=>[tag,amounts[i] ?? null])),
    population:status.duplicants, bionic, diners, hunger, multiplier, diffuser:baseline.diffuser,
    rawMealwood: plants == null ? null : {plants,dirtKgPerCycle:plants*DIRT_PER_PLANT,
      missingSeeds:amounts[1] == null ? null : Math.max(0,plants-amounts[1])} };

}

/** 只取成功回执的数据，部分出错立即停止。 */
async function query(call: Call,...queries: object[]) {
  const response = await call('oni_query',{queries});
  if (!response.ok || response.results.length !== queries.length) throw Error('查询不完整');
  return response.results.map((row:{data:unknown})=>row.data);
}

/** 基础科研只把一阶科技和指定设施的直接解锁项交给模型。 */
export async function researchPlan(prompt:string,decide:Decide,call:Call) {
  const [tech,queue] = await query(call,{group:'technologies',limit:TECH_LIMIT},{group:'research'});
  const options = tech.items.filter((item: {unlocks:string[]; prerequisites:string[]; complete:boolean}) =>
    !item.complete && (!item.prerequisites.length || item.unlocks.some(id => ['PlanterBox','FarmTile','Electrolyzer','FlushToilet'].includes(id))));
  const replace = /允许替换|允许覆盖|改为|改成/.test(prompt) && !/不允许|不要|禁止|仅在|若为空|不得|保留现有|不替换|不覆盖/.test(prompt);
  if (queue.total && !replace) return '保留原队列 '+queue.items.map((t:{techId:string})=>t.techId).join('、')+'，未获替换授权。';
  // 解释后续解锁条件的附加问题不应把“只研究第一步”变成排完整条科技链。
  const firstOnly = /(?:第一步|一阶科技|最基础|只研究前置|只设置前置)/.test(prompt);
  const goal = firstOnly ? prompt.split(/(?:并|再|另外|同时)?(?:说明|解释|告诉我)/,1)[0] : prompt;
  const requested = [['土培砖','FarmTile'],['种植箱','PlanterBox'],['电解器','Electrolyzer'],['抽水马桶','FlushToilet']]
    .filter(([keyword]) => goal.includes(keyword));
  let local;
  if (/泥土|研究站/.test(prompt)) {
    const [dirt,map] = await query(call,{group:'world_resources',tag:'Dirt'},{group:'survey',width:33,height:21});
    const points = Object.entries(map.buildings).filter(([,prefab])=>prefab==='ResearchCenter').slice(0,3)
      .map(([key])=>key.split(',').map(Number));
    const stations = points.length ? await query(call,...points.map(([x,y])=>({group:'machine',world:map.world,x,y}))) : [];
    local = { dirt, world:map.world, center:map.origin, width:33, height:21, stations };
  }
  const answer = RESEARCH.parse(await decide('服务器已核实本轮设置权限。要求直接解锁建筑时应选择对应科技，游戏会自动安排前置。若只要一阶或第一步，选择前置已完成的基础目标，不因追问后续解锁时间而越级。local 仅为调查范围内的库存和至多三座研究站，未找到不能断言全星球没有。该目标已经排队、只咨询或无合适选项时返回 null。仅返回 {"techId":"候选中的ID","reason":"简要依据"}。', {queue:queue.items,replaceAuthorized:replace,options,local}));
  const describe = (items:{techId:string;status:string}[])=>items.map(t=>t.techId+' ('+t.status+')').join('、') || '空';
  const id = answer.techId;
  if (!id || queue.items.some((t:{techId:string})=>t.techId===id)) return '队列未改动，当前为'+describe(queue.items)+'。'+answer.reason;
  const chosen = options.find((t:{techId:string})=>t.techId===id);
  if (!chosen) return '未执行，科技不在候选中。';
  if (firstOnly && chosen.prerequisites.some((id:string)=>!tech.items.some((item:{techId:string;complete:boolean})=>item.techId===id&&item.complete)))
    return '未执行，本次只选基础目标，候选仍有未完成的前置科技。';
  if (requested.length === 1 && !chosen.unlocks.includes(requested[0][1]))
    return '未执行，所选科技没有直接解锁目标建筑。';
  const [fresh] = await query(call,{group:'research'});
  if (describe(fresh.items)!==describe(queue.items)) return '未执行，科研队列已经变化。';
  await call('oni_execute',{actions:[{action:'research_target',args:{techId:id}}]});
  const [actual] = await query(call,{group:'research'});
  if (!actual.items.some((t:{techId:string})=>t.techId===id)) return '执行受阻，队列未包含目标。';
  return '科研队列已核实，'+describe(actual.items)+'。尚未完成研究。'+answer.reason;
}

/** 同层的空位不涉及额外挖掘，候选上下文保留洗手路径和呼吸层。 */
export async function outhousePlan(prompt:string,decide:Decide,call:Call) {
  const prefab = 'Outhouse';
  const [map,dirt] = await query(call,{group:'survey',width:33,height:9},{group:'world_resources',tag:'Dirt'});
  if(dirt.inventoryReady===false)return '本星球库存统计尚未就绪，暂不按零库存判断，未下单。';
  const {world,origin:{x:base,y}} = map;
  if (Object.values(map.buildings).some(id=>id===prefab || id===prefab+'*')) return '附近已有户外厕所或施工单，未重复下单。';
  const rows = new Map<number,string>(map.rows.map((row:string) => {
    const [height,cells] = row.split(' ');
    return [Number(height),cells];
  }));
  const at = (x:number,level:number)=>rows.get(level)?.[x-map.leftX] ?? '?';
  const slots = [];
  for (let x=map.leftX;x<map.rightX;x++) {
    if (![x,x+1].every(k => 'R#C='.includes(at(k,y-1)) && [0,1,2].every(h=>at(k,y+h)==='.'))) continue;
    slots.push({world,x,y,prefab});
  }
  const nearby = slots.sort((a,b)=>Math.abs(a.x-base)-Math.abs(b.x-base)).slice(0,10);
  if (!nearby.length) return '未执行，基地同层未找到无需开挖的空地。';
  const checks = await query(call,...nearby.map(site=>({group:'build_check',...site})));
  const candidates = nearby.filter((_,i)=>checks[i].allowed && checks[i].ready && checks[i].available[0]
    .some((item:{tag:string;amount:number})=>item.tag==='SandStone' && item.amount>=checks[i].massKg[0]));
  if (!candidates.length || !dirt.present || dirt.amount<200) return '未执行，未确认砂岩、补给泥土或合法位置，请复查库存。';
  const answer = SITE.parse(await decide('在基地同层选一处建户外厕所，优先回程能经过洗手盆再进生活区。不可推测已封闭。若无合适位置或不应施工，选 -1。仅返回 {"index":从0开始的候选序号,"reason":"选址依据"}。',
    {origin:map.origin, buildings:map.buildings, rows:map.rows, leftX:map.leftX, dirtKg:dirt.amount,candidates}));
  const site = candidates[answer.index];
  if (!site) return '未执行，'+answer.reason;
  await call('oni_execute',{actions:[{action:'build',args:{...site,materials:['SandStone']}}]});
  if (/允许推进模拟/.test(prompt) && !/不允许|不要推进|禁止推进/.test(prompt))
    await call('oni_work',{...site,seconds:120});
  const [actual,stores] = await query(call,{group:'facility',world,x:site.x,y},{group:'storages',limit:200});
  const store = stores.items.find((b:{x:number;y:number;world:number;prefab:string}) =>
    b.world===world && b.x===site.x && b.y===y && b.prefab===prefab);
  if (actual.prefab!==prefab) return '执行受阻，现场未发现匹配的工地。';
  return '户外厕所 ('+site.x+', '+y+') '+(actual.complete?'已完工':'已下单，待施工')+
    (store ? '，储存 '+store.storedKg+' kg（仍需确认泥土补给）':'，补给未确认')+'。'+answer.reason;
}
