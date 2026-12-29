import { objectKeys,validNumber } from './oni_reference_flow.js';

// U60-766861 眼冒金星模式。使用四台设备实际每点扣料字段，通用 ResearchType 的配方量并不等同。
// ResearchCenter.mass_per_point、NuclearResearchCenter.materialPerPoint 和数据磁盘的单位质量。
export const researchStations=Object.freeze({
  basic:{building:'ResearchCenter',material:'Dirt',amount:50,unit:'kg'},
  advanced:{building:'AdvancedResearchCenter',material:'Water',amount:50,unit:'kg'},
  nuclear:{building:'NuclearResearchCenter',material:'HighEnergyParticle',amount:10,unit:'粒'},
  orbital:{building:'DLC1CosmicResearchCenter',material:'OrbitalResearchDatabank',amount:1,unit:'张'},
});
const types=Object.keys(researchStations);
const fail=message=>{throw new Error(message);};

// 一个目标可以是科技本身，也可以是由它解锁的建筑。没有解锁记录不能据此判为开局可建。
export function researchLinks(ref) {
  const keys=new Map();
  for (const t of ref.data.techs) {
    keys.set('tech:'+t.id,t.id);
    for (const b of t.unlockedItemIds??[]) {
      if (!ref.raw.building.has(b)) continue;
      if (keys.has('building:'+b)) fail('建筑有多项解锁方式，请先核对本版科技树。');
      keys.set('building:'+b,t.id);
    }
  }
  return keys;
}
export function researchPlan(ref,{targets,completed=[],includeStations=true,spent=[]}) {
  const unlock=researchLinks(ref);
  const resolve=id=>{
    if (typeof id!=='string') fail('请填写科技编号或可解锁的完整建筑编号。');
    return ref.raw.tech.has(id) ? id : unlock.get(id) ?? fail('未找到目标的科技记录。请用科技编号或 building:… 解锁项。');
  };
  const goals=[...new Set(Array.from(targets,resolve))];
  const done=new Set();
  const mark=id=>{
    if (done.has(id)) return;
    done.add(id);
    for (const pre of ref.raw.tech.get(id).requiredTechIds??[]) mark(pre);
  };
  // 完成某项只推断其硬性前置完成。不能据此断定取得点数的设备和供应系统已经存在。
  for (const id of completed) mark(resolve(id));
  const paid=new Map();
  for (const entry of spent) {
    objectKeys(entry,['id',...types],'已投入研究点');
    const id=resolve(entry.id);
    if (paid.has(id) || done.has(id)) fail('重复填报研究进度或该科技已完成。');
    const budget=ref.raw.tech.get(id).costsByResearchType;
    for (const type of types) if (Object.hasOwn(entry,type))
      validNumber(entry[type],0,budget[type]??0,ref.name(type)+'已投入点数',true);
    paid.set(id,entry);
  }
  const remaining=id=>{
    const cost=ref.raw.tech.get(id).costsByResearchType;
    const points={};
    for (const [type,n] of Object.entries(cost)) {
      if (!types.includes(type)) fail('当前快照暂不支持这一研究点类型。');
      const need=n-(paid.get(id)?.[type]??0);
      if (need>0) points[type]=need;
    }
    return points;
  };
  const nodes=new Map(),learning=new Set(),techOnly=new Set();
  const collect=id=>{
    if (done.has(id) || techOnly.has(id)) return;
    techOnly.add(id);
    for (const pre of ref.raw.tech.get(id).requiredTechIds??[]) collect(pre);
  };
  goals.forEach(collect);
  const visit=id=>{
    if (done.has(id) || nodes.has(id)) return;
    if (learning.has(id)) fail('研究前置出现循环，无法安排次序。');
    learning.add(id);
    const row=ref.raw.tech.get(id),points=remaining(id);
    if (!Object.keys(points).length && paid.has(id)) fail('该科技点数已满，请移入已完成列表。');
    const required=new Set(row.requiredTechIds??[]);
    if (includeStations) for (const type of Object.keys(points)) {
      const pre=unlock.get('building:'+researchStations[type].building);
      if (pre) required.add(pre);
    }
    const before=[...required].filter(k=>!done.has(k));
    before.forEach(visit);
    learning.delete(id);
    nodes.set(id,{id,name:row.name,before,points});
  };
  goals.forEach(visit);
  for (const id of paid.keys()) if (!nodes.has(id)) fail('填报的研究进度不在本次研究路径中。');
  // 每轮选前置已满足的最低层科技，在同一层按编号排序。给出一种可行顺序，不预言实际研究队列。
  const todo=new Set(nodes.keys()),steps=[];
  while (todo.size) {
    const next=[...todo].filter(id=>!nodes.get(id).before.some(k=>todo.has(k)))
      .sort((a,b)=>ref.raw.tech.get(a).tier-ref.raw.tech.get(b).tier || (a<b?-1:a>b?1:0))[0];
    if (!next) fail('未能排出研究次序。');
    steps.push(nodes.get(next));
    todo.delete(next);
  }
  const requirements=types.map(type=>{
    const points=steps.reduce((n,s)=>n+(s.points[type]??0),0);
    const {building,material,amount,unit}=researchStations[type];
    return {type,points,building,material,unit,perPoint:amount,total:points*amount};
  }).filter(row=>row.points);
  const warnings=[];
  if (!includeStations && requirements.some(v=>{
    const id=unlock.get('building:'+v.building);
    return id && !done.has(id) && !techOnly.has(id);
  })) warnings.push('当前仅算科技树硬性前置，未计取得研究点所需的部分研究设备解锁。');
  if (requirements.some(t=>t.type==='nuclear')) warnings.push('辐射粒子按终端实际接收量计算，应另留发射和传输损失。');
  if (requirements.some(t=>t.type==='orbital')) warnings.push('数据磁盘按虚拟天象仪消耗计算，生产磁盘所需的飞行、物资与人员另计。');
  return {goals,alreadyMet:goals.filter(id=>done.has(id)),includeStations,
    stationExtras:steps.filter(t=>!techOnly.has(t.id)).map(t=>t.id),
    next:steps.filter(t=>!t.before.length).map(t=>t.id),steps,requirements,warnings};
}

// 只计算一条清空在途的独立射线。库存扣一次，当前能排的数量按无损发射上界限制。
export function radboltPlan(ref,input) {
  objectKeys(input,['remainingPoints','stored','fuel','receivedPerShot','capacity','perPoint','queued','pathState','pendingPointFraction'],'材料研究');
  const {fuel,remainingPoints,stored,receivedPerShot,pendingPointFraction=0,queued=0,pathState='unchecked',capacity=100,perPoint=researchStations.nuclear.amount}=input;
  if (!['UraniumOre','EnrichedUranium'].includes(fuel)) fail('请选择人力发生器的原生燃料。');
  const recipe=ref.raw.recipe.get('ManualHighEnergyParticleSpawner_I_'+fuel+'_O_DepletedUranium');
  const emitted=recipe?.producedHep,ore=recipe?.inputs.find(v=>v.id===fuel&&v.unit==='kg'),
    residue=recipe?.outputs.find(v=>v.id==='DepletedUranium'&&v.unit==='kg');
  if (!(emitted>0&&ore?.amount>0&&residue?.amount>=0&&recipe.timeS>0)) fail('当前数据没有完整的人力发生器配方。');
  validNumber(remainingPoints,0,1e5,'剩余材料研究点');
  validNumber(capacity,0.01,1e6,'终端容量');
  validNumber(perPoint,0.01,1e4,'每点消耗');
  validNumber(stored,0,capacity,'终端库存');
  validNumber(queued,0,1e9,'已排未发批数',true);
  if (!['unchecked','occupied','cleared'].includes(pathState)) fail('请选择射线路径检查状态。');
  validNumber(receivedPerShot,0,emitted,'单发实收');
  validNumber(pendingPointFraction,0,1,'终端未入账小数');
  if (pendingPointFraction>=1) fail('终端未入账小数须小于 1。');
  // 先减同一终端已消耗粒子形成的进度，再减可用库存。尚未入账的小数不占用储存空间。
  const demand=Math.max(0,remainingPoints-pendingPointFraction)*perPoint,deficit=Math.max(0,demand-stored);
  const stalled=deficit>0&&receivedPerShot===0;
  const estimate=stalled?null:deficit===0?0:deficit/receivedPerShot;
  const shots=estimate==null?null:Math.ceil(estimate*(1-4*Number.EPSILON));
  if (shots!==null&&(!Number.isSafeInteger(shots)||shots>1e9)) fail('预计发射次数过大，请复查实收单位。');
  const room=capacity-stored,safeLimit=Math.floor(room/emitted);
  const nextShots=shots==null?0:Math.min(shots,safeLimit);
  const moreShots=Math.max(0,nextShots-queued),excessShots=Math.max(0,queued-safeLimit);
  const warnings=['仅按一台终端、单一入射源、无在途粒子估算。先清空射线上的人和动物。技能、搬运与实际工时另核。'];
  if (remainingPoints>0&&input.pendingPointFraction==null) warnings.push('未提供终端未入账小数，暂按 0 估计。中途停工可能多算原料。');
  if (pendingPointFraction>0) warnings.push('仅扣本终端接着完成同一任务能用的未入账小数。多台并行、换课题或已在缺口中扣过时另算。');
  const immediateShots=pathState==='cleared'?moreShots:pathState==='occupied'||moreShots===0?0:null;
  if (pathState==='occupied') warnings.push('路径有占用，当前停发且不追加。清场、隔离并核实安全后再按容量补单。');
  if (pathState==='unchecked') warnings.push('尚未核实射线和穿透路径，不能据容量直接发射。单帧无人不证明持续安全。');
  if (excessShots) warnings.push('若无人研究，已排未发批数超过容量上限 '+excessShots+' 批。先停发并复核线路。');
  if (shots!==null && queued>shots) warnings.push('未发订单已超过预计总需求，核对是否还有其他研究目标。');
  if (stalled) warnings.push('单发未测到实收，先查发射格、朝向、接收格、障碍和同期研究消耗，暂不追加。');
  if (shots!==null&&shots>nextShots) warnings.push('总批数超过本轮上限。先消耗库存，再复测容量与单发实收。过量粒子可能穿出终端。');
  if (deficit>0&&capacity<emitted) warnings.push('终端连无损一发也容纳不下。考虑更小的发射量或其他供给路径。');
  return {fuel,capacity,perPoint,stored,remainingPoints,pendingPointFraction,demand,deficit,emitted,receivedPerShot,
    lossPerShot:emitted-receivedPerShot,shots,safeLimit,nextShots,queued,moreShots,excessShots,pathState,immediateShots,
    fuelKg:shots===null?null:shots*ore.amount,depletedUraniumKg:shots===null?null:shots*residue.amount,
    baseWorkSeconds:shots===null?null:shots*recipe.timeS,
    expectedAfterNext:stored+nextShots*receivedPerShot,
    expectedRemainder:shots===null?null:Math.max(0,stored+shots*receivedPerShot-demand),warnings};
}
