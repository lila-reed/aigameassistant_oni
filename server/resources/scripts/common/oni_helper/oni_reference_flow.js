import { solveFlows } from './oni_reference_balance.js';
import { ranchPlan } from './oni_reference_ranch.js';

export function objectKeys(input, keys, label) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(input))) throw new Error(label+'需要对象。');
  const unknown = Object.keys(input).filter(k => !keys.includes(k));
  if (unknown.length) throw new Error(label+'含未知字段 '+unknown[0].slice(0,48)+'。');
}
export function validNumber(n,min,max,label,integer=false) {
  if (!Number.isFinite(n) || n<min || n>max || (integer && !Number.isSafeInteger(n)))
    throw new Error(label+'应为 '+min+' 至 '+max+' 之间的'+(integer?'整数':'数值')+'。');
  return n;
}
const stop = message => {throw new Error(message);};
const growth = id => 'growth:'+id;
const allowedKinds = ['building','recipe','plant','critter','food'];
const specials = Object.freeze({
  'need:oxygen':{name:'普通复制人 · 呼吸',inputs:[{id:'Oxygen',rate:0.1}],outputs:[{id:'CarbonDioxide',rate:0.002}]},
  'need:food':{name:'普通复制人 · 标准热量',inputs:[{id:'calories',rate:1000/600}],outputs:[]},
});
const selectable = p => !!p && p.kinds.some(k => ['elementConverter','energyGenerator','steamTurbine'].includes(k)) &&
  (p.outputs.some(x=>x.rateKgPerS>0) || p.powerW>0) &&
  p.inputs.concat(p.outputs).every(i => typeof i.id==='string' && Number.isFinite(i.rateKgPerS) && i.rateKgPerS>=0);
// 元素始终以 kg 计。原生标签可计数并不意味着该元素以件计量。
const materialUnit = (ref,id,unit) => ref.raw.element.has(id) || ref.raw.food.has(id) ? 'kg' :
  unit==='unit' || ref.raw.item.get(id)?.countable ? '件' : 'kg';
const materialAmount = (ref,id,amount,unit) => {
  if (unit==='unit' && ref.raw.food.has(id) && !ref.raw.element.has(id)) {
    const mass = ref.raw.food.get(id).kgPerUnit;
    if (!(mass>0)) stop('缺少 '+ref.name(id)+' 的单件质量。');
    return amount*mass;
  }
  return amount;
};
function massFlow(ref,id,kg,flow) {
  if (ref.raw.element.has(id) || ref.raw.food.has(id)) return flow(id,kg);
  const item = ref.raw.item.get(id);
  if (!item) stop('缺少 '+ref.name(id)+' 的物料质量资料。');
  if (!item.countable) return flow(id,kg);
  if (!(item.massPerUnitKg>0)) stop('缺少 '+ref.name(id)+' 的单件质量，无法纳入净流量。');
  return flow(id,kg/item.massPerUnitKg,'件');
}
function usableFeed(ref,id,food) {
  try {
    const q = ranchPlan(ref.data,{critter:id,food,count:1,metabolismPercent:100,availabilityPercent:100});
    if (q.growthUnitsPerCycle==null) massFlow(ref,food,q.feedKgPerCycle,()=>{});
    if (q.output) massFlow(ref,q.output.id,q.output.kgPerCycle,()=>{});
    return true;
  } catch { return false; }
}
export function standardCrop(p) {
  return !!(p.crop?.renewable && p.crop?.products?.length && p.growthSeconds>0 && p.crop.seconds===p.growthSeconds &&
    !['ForestTree','SpaceTree','ButterflyPlant','CritterTrapPlant','FlyTrapPlant','UrchinPlant'].includes(p.id));
}
export function canBalance(ref,item) {
  const r = item.row;
  switch (item.kind) {
    case 'recipe': return !!r.machines?.length && r.machines.every(id=>ref.raw.building.has(id)) &&
      Number.isFinite(r.timeS) && r.timeS>0 && r.inputs.length>0 && r.outputs.length>0 &&
      !r.inputs.some(x=>x.doNotConsume || x.alternatives?.length>1) &&
      // 外观衣物共用 prefab ID，发布目录没有区分外观的物料键。
      ![...r.inputs,...r.outputs].some(x=>x.id==='CustomClothing') &&
      [...r.inputs,...r.outputs].every(x=>ref.native.has(x.id) && Number.isFinite(x.amount) && x.amount>0);
    case 'building': return selectable(ref.process.get(item.key)) || (Number.isFinite(r.pumpKgPerS) && r.pumpKgPerS>0);
    case 'plant': return standardCrop(r) &&
      r.crop.products.every(x=>ref.native.has(x.id) && Number.isFinite(x.quantity) && x.quantity>0) &&
      (r.inputs ?? []).every(x=>ref.native.has(x.id) && Number.isFinite(x.kgPerSecond) && x.kgPerSecond>=0);
    case 'critter': return !r.id.endsWith('Baby') && r.kcalPerSecond>0 &&
      feedChoices(ref,r.id).length>0;
    case 'food': return Number.isFinite(r.kcalPerKg) && r.kcalPerKg>0;
    default: return false;
  }
}
export function lineChoices(ref) {
  return [...Object.entries(specials).map(([id,v])=>[id,v.name]),
    ...ref.entries.filter(e => allowedKinds.includes(e.kind) && canBalance(ref,e))
      .map(e=>[e.id,e.kind==='food' ? e.title+' · 折为热量' : e.kind==='recipe' ?
        ref.name(e.row.machines[0])+' · '+e.title : e.title])];
}
export function feedChoices(ref,id) {
  const diet = ref.raw.critter.get(id)?.diet ?? [];
  return [...new Set(diet.filter(x=>x.kcalPerKg>0 && ['EatPlantDirectly','EatSolid'].includes(x.foodType))
    .flatMap(x=>x.consumed))].filter(key=>usableFeed(ref,id,key)).map(key=>[key,ref.name(key)]);
}

function rateLine(ref,line,units,notes) {
  objectKeys(line,['id','count','uptime','graze','food','input','wild','metabolismPercent'],'生产行');
  const {id} = line;
  if (typeof id!=='string' || !id.length || id.length>180) stop('生产行需要有效的词条 ID。');
  const item = ref.byId.get(id), r = item?.row, type = item?.kind;
  const known = Object.hasOwn(specials,id);
  if (!known && (!item || !canBalance(ref,item))) stop('所选条目没有可靠的连续配比，换用具体配方或相关专用计算器。');
  if (type!=='critter' && ('food' in line || 'metabolismPercent' in line)) stop('只有动物行可指定饲料和代谢。');
  if (type!=='plant' && ('graze' in line || 'wild' in line)) stop('只有植物行可指定啃食与野生。');
  if (type!=='building' && 'input' in line) stop('只有连续生产建筑可选择输入材料。');
  const row = {id,uptime:validNumber(line.uptime ?? 1,0,1,'开工率'),inputs:[],outputs:[],powerW:0,heatKDTUPerS:0};
  if ('count' in line) row.count = validNumber(line.count,0,1e7,'数量');
  const flow = (key,rate,unit='kg') => {
    if (!key || !Number.isFinite(rate) || rate<0) stop('原生速率缺失，无法列出平衡式。');
    if (units.has(key) && units.get(key)!==unit) stop(ref.name(key)+' 同时以不同单位计量，需先明确单件质量。');
    units.set(key,unit);
    return {id:key,rate};
  };
  if (known) {
    const entry = specials[id];
    row.inputs = entry.inputs.map(x=>flow(x.id,x.rate,x.id==='calories'?'kcal':'kg'));
    row.outputs = entry.outputs.map(x=>flow(x.id,x.rate));
    notes.add('普通复制人按标准设置计算，另核对特质、难度和仿生复制人的需求。');
  } else if (type==='building') {
    const p = ref.process.get(item.key);
    row.powerW = (p?.powerW ?? 0) - r.activePowerW;
    row.heatKDTUPerS = r.selfHeatKDTUPerS + r.exhaustHeatKDTUPerS;
    if (r.pumpKgPerS) {
      if ('input' in line) stop('泵只计电与热，流量由实际利用率决定。');
      notes.add('泵作为搬运设备只计运行功热。请根据实际流量另定泵数及开工率。');
      return row;
    }
    const categories = p.inputs.filter(x=>!ref.native.has(x.id));
    if (categories.length>1) stop('该建筑含多个类别原料，无法用单一输入可靠指定。');
    if ('input' in line && typeof line.input!=='string') stop('类别原料须为原生物料 ID。');
    let used = false;
    row.inputs = p.inputs.map(x => {
      if (!ref.native.has(x.id)) {
        if ('input' in line) {
          if (!ref.raw.element.get(line.input)?.tags?.includes(x.id) && !ref.raw.item.get(line.input)?.tags?.includes(x.id))
            stop('指定物料不属于 '+ref.name(x.id)+'。');
          used = true;
          return flow(line.input,x.rateKgPerS);
        }
        stop('请用 input 指定 '+ref.name(x.id)+' 类别中的具体物料。');
      }
      return flow(x.id,x.rateKgPerS);
    });
    if ('input' in line && !used) stop('该建筑无需指定类别原料。');
    row.outputs = p.outputs.map(x=>flow(x.id,x.rateKgPerS));
    if (p.kinds.includes('steamTurbine')) notes.add('汽轮机仅按额定 850 W、全口额定吸汽估算。实际功率取决于蒸汽温度与开启口数，回热和工作温度请用汽轮机计算器核对。');
    if (p.kinds.includes('oilWellCap')) notes.add('井内天然气须泄压才能取出，不作为连续气源。另计泄压停机。');
    if (r.id==='Desalinator') notes.add('此处只计普通盐水。浓盐水、污染浓盐水或混合进水请用混水直连计算器（calc:waterline）。');
  } else if (type==='recipe') {
    const machine = ref.raw.building.get(r.machines[0]);
    row.powerW = -machine.activePowerW;
    row.heatKDTUPerS = machine.selfHeatKDTUPerS + machine.exhaustHeatKDTUPerS;
    const perSecond = x => flow(x.id,materialAmount(ref,x.id,x.amount,x.unit)/r.timeS,materialUnit(ref,x.id,x.unit));
    row.inputs = r.inputs.map(perSecond); row.outputs = r.outputs.map(perSecond);
    if (r.consumedHep) row.inputs.push(flow('HighEnergyParticle',r.consumedHep/r.timeS,'粒子'));
    if (r.producedHep) row.outputs.push(flow('HighEnergyParticle',r.producedHep/r.timeS,'粒子'));
    notes.add('按原生加工时长折为连续速率。结合操作技能、搬运、冷却液及取料时间调整开工率。');
  } else if (type==='plant') {
    if (['wild','graze'].some(k=>k in line && typeof line[k]!=='boolean')) stop('植物啃食或野生设置应为布尔值。');
    const duration = line.wild ? r.wildGrowthSeconds : r.growthSeconds;
    if (!(duration>0)) stop('缺少这种种植方式的生长时长。');
    row.inputs = line.wild ? [] : (r.inputs ?? []).map(x=>flow(x.id,x.kgPerSecond));
    row.outputs = line.graze ? [flow(growth(r.id),r.crop.seconds/duration/600,'生长单位')] :
      r.crop.products.map(x=>flow(x.id,materialAmount(ref,x.id,x.quantity,x.unit)/duration,materialUnit(ref,x.id,x.unit)));
    notes.add('植物只计满速生长的肥灌和收获或啃食。日照、环境、采收、再生和断供另核。');
    if (r.id==='SuperWormPlant') notes.add('只有转种后的植株按虫果产量估算。照料效果有时限，未覆盖的时段不加速，下轮重新核对物种。');
  } else if (type==='food') {
    row.inputs = [flow(r.id,1/600,'kg')];
    row.outputs = [flow('calories',r.kcalPerKg/600,'kcal')];
    notes.add('食物折算每行以每周期 1 kg 为基准。转为可食热量后不再参与烹饪。');
  } else if (type==='critter') {
    const q = ranchPlan(ref.data,{critter:r.id,food:line.food,count:1,metabolismPercent:validNumber(line.metabolismPercent ?? 100,0.001,10000,'代谢百分比'),availabilityPercent:100});
    const asMass = (id,kg) => massFlow(ref,id,kg/600,flow);
    row.inputs = q.growthUnitsPerCycle!=null ?
      [flow(growth(line.food),q.growthUnitsPerCycle/600,'生长单位')] : [asMass(line.food,q.feedKgPerCycle)];
    if (q.output) row.outputs.push(asMass(q.output.id,q.output.kgPerCycle));
    notes.add('动物只计指定食谱和代谢的基础消耗与排出。啃活株应将种植行切到供啃食，不计剪毛、产蛋和死亡掉落。');
  }
  return row;
}

// 目标使用净流量。只对玩家选定的配方求解，不自动穿越同种物料的不同物理网络。
export function productionPlan(ref, request) {
  objectKeys(request,['lines','targets','period'],'生产链');
  const {lines,targets=[],period='cycle'} = request;
  if (!Array.isArray(lines) || lines.length<1 || lines.length>32 || !Array.isArray(targets) || targets.length>32)
    stop('填写 1 至 32 行生产项，最多给 32 个目标。');
  if (!['second','cycle'].includes(period)) stop('period 只能是 second 或 cycle。');
  const notes = new Set(), units = new Map(), factor = period==='cycle' ? 600 : 1;
  const rows = lines.map(row=>rateLine(ref,row,units,notes));
  const goals = targets.map(target => {
    objectKeys(target,['id','rate'],'平衡目标');
    if (!units.has(target.id)) stop('目标物料未出现在当前行里。请核对原生物料 ID 和配方。');
    return {id:target.id, rate:validNumber(target.rate,-1e12,1e12,'目标流量')/factor};
  });
  const result = solveFlows(rows,goals);
  return {...result,period, rows:result.rows.map(x=>({...x,title:ref.byId.get(x.id)?.title ?? specials[x.id].name})),
    resources:result.resources.map(x=>({id:x.id,name:resourceName(ref,x.id),unit:units.get(x.id),
      produced:x.produced*factor,consumed:x.consumed*factor,net:Math.abs(x.net)<=1e-10*Math.max(x.produced,x.consumed) ? 0 : x.net*factor})),
    warnings:[...notes,'按选中行的净流量平衡。正数是余量，负数需外供。功率为运行平均值，不含未列设备。热量仅计设备自身与排热参数，不含物料焓差。']};
}
export function resourceName(ref,id) {
  return id.startsWith('growth:') ? ref.name(id.slice(7))+' · 活株生长' : ref.name(id);
}
/** 供给选择与额定行均复用正式平衡逻辑。示例会列出可替代物料。 */
export function ingredientChoices(ref,id) {
  const category=ref.process.get(id)?.inputs?.find(x=>!ref.native.has(x.id));
  if (!category) return [];
  return [...ref.raw.element.values(),...ref.raw.item.values()]
    .filter(v=>v.tags?.includes(category.id)).map(v=>[v.id,ref.name(v.id)]);
}
export function exampleLine(ref,id) {
  const t=ref.byId.get(id),line={id,count:1};
  if (t?.kind==='critter') line.food=feedChoices(ref,t.key)[0]?.[0];
  if (t?.kind==='building') {
    const choices=ingredientChoices(ref,t.key);
    const preferred=choices.find(([id])=>['Petroleum','WoodLog','Sand','ToxicSand'].includes(id));
    if (choices.length) line.input=(preferred??choices[0])[0];
  }
  return line;
}
export function ratedFlows(ref,line) {
  const units=new Map();
  const row=rateLine(ref,line,units,new Set());
  const describe=({id,rate})=>({id,name:resourceName(ref,id),rate,unit:units.get(id)});
  return {...row,inputs:row.inputs.map(describe),outputs:row.outputs.map(describe)};
}
export function flowMaterials(ref, line) {
  const units = new Map();
  rateLine(ref,line,units,new Set());
  return [...units].map(([id,unit])=>[id,resourceName(ref,id),unit]);
}

export const examples = [
  {title:'8 人制氧与氢电',period:'second',lines:[
    {id:'building:Electrolyzer'},{id:'building:HydrogenGenerator'},{id:'need:oxygen',count:8},
  ],targets:[{id:'Oxygen',rate:0},{id:'Hydrogen',rate:0}]},
  {title:'6 只绒犸兔与活株',period:'cycle',lines:[
    {id:'plant:CarrotPlant',graze:true},{id:'critter:IceBelly',count:6,food:'CarrotPlant'},
  ],targets:[{id:'growth:CarrotPlant',rate:0}]},
  {title:'从米虱木到 6 人口粮',period:'cycle',lines:[
    {id:'plant:BasicSingleHarvestPlant'},{id:'food:BasicPlantFood'},{id:'need:food',count:6},
  ],targets:[{id:'BasicPlantFood',rate:0},{id:'calories',rate:0}]},
  {title:'原油到塑料',period:'cycle',lines:[
    {id:'building:OilWellCap'},{id:'building:OilRefinery'},{id:'building:Polymerizer',input:'Petroleum',count:1},
  ],targets:[{id:'CrudeOil',rate:0},{id:'Petroleum',rate:0}]},
];
