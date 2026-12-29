import { celsius } from './oni_reference_values.js';
import { validNumber,objectKeys } from './oni_reference_flow.js';

const need = (ok,msg)=>{ if (!ok) throw new Error(msg); };
const tidy = n=>Number(n.toFixed(6));
const band = (lowC,highC)=>({lowC,highC});
const overlap = (a,b)=>band(Math.max(a.lowC,b.lowC),Math.min(a.highC,b.highC));
const invalid = r=>r.lowC>r.highC;
const apart = (a,b)=>invalid(overlap(a,b));
export const climateEligible = item => ['plant','critter'].includes(item?.kind) &&
  ['warningLow','warningHigh','lethalLow','lethalHigh'].every(key=>Number.isFinite(item.row.temperatureK?.[key]));

function manual(a,b,label) {
  if (a===undefined && b===undefined) return;
  need(a!==undefined && b!==undefined,label+'上下限要同时提供。');
  validNumber(a,-273.15,100000,label+'最低温');
  validNumber(b,a,100000,label+'最高温');
  return band(a,b);
}
function coverage(reference,window) {
  if (invalid(window)) return 'conflict';
  if (reference.highC<window.lowC) return 'below';
  if (reference.lowC>window.highC) return 'above';
  if (reference.lowC<window.lowC || reference.highC>window.highC) return 'partial';
  return 'inside';
}
function layerInfo(ref,r,index,margin,ambient) {
  const label='第 '+index+' 层';
  objectKeys(r,['id','targetLowC','targetHighC','bodyC'],label);
  const item=ref.byId.get(r.id);
  need(climateEligible(item),label+'请使用有温度参数的 plant:… 或 critter:… 完整编号。');
  const critter=item.kind==='critter';
  const t=item.row.temperatureK;
  const survival=band(celsius(t.lethalLow),celsius(t.lethalHigh));
  const warning=band(celsius(t.warningLow),celsius(t.warningHigh));
  const bounds=critter?survival:overlap(survival,warning);
  const conservative=!critter && (bounds.lowC!==warning.lowC || bounds.highC!==warning.highC);
  const safe=band(tidy(bounds.lowC+margin),tidy(bounds.highC-margin));
  const target=manual(r.targetLowC,r.targetHighC,label+'设计温区');
  const window=target?overlap(safe,target):safe;
  let body;
  if (Object.hasOwn(r,'bodyC')) {
    need(critter,label+'仅动物填写体温。');
    const n=validNumber(r.bodyC,-273.15,100000,label+'体温');
    body={measuredC:n,position:coverage(band(n,n),warning)};
  }
  const status=coverage(ambient,window);
  return {index,id:item.id,title:item.title,basis:critter?'externalSurvival':'growthAndSurvival',
    ...(conservative && {conservative}),...(critter && {bodyComfort:warning}),...(body && {body}),
    ...(target && {target}),...(critter && !target && {needsTarget:true}),status,...(invalid(window)?{conflict:invalid(safe)?'margin':'target'}:{window})};
}
// 区间按右端点递增排列。取最早结束的一项，其右端点能覆盖同组所有区间。
// 每次收走所有仍含此点的区间，得到可自由重排时独立温区数的下界和一个可行分组。
function partition(rows) {
  const groups=[];
  for (const r of rows.filter(r=>r.window&&!r.needsTarget).sort((a,b)=>a.window.highC-b.window.highC || a.index-b.index)) {
    let group=groups.at(-1);
    if (!group || r.window.lowC>group.highC) {
      group={...r.window,layers:[]};
      groups.push(group);
    }
    group.lowC=Math.max(group.lowC,r.window.lowC);
    group.layers.push(r.index);
    r.zone=groups.length;
  }
  return groups.map(g=>({...g,layers:g.layers.sort((a,b)=>a-b),midC:tidy((g.lowC+g.highC)/2)}));
}

export function planClimate(ref,{cluster,measuredLowC,measuredHighC,marginC,layers}) {
  const home=ref.raw.cluster.get(cluster);
  need(home,'需要星群坐标前缀。');
  need(Array.isArray(layers) && layers.length>=1 && layers.length<=16,'请按物理顺序填入 1 至 16 层。');
  validNumber(marginC,0.1,100,'温度余量');
  const measured=manual(measuredLowC,measuredHighC,'参考实测温度');
  const generated=band(celsius(home.start.lowK),celsius(home.start.highK));
  const reference=measured ?? generated;
  const rows=layers.map((r,i)=>layerInfo(ref,r,i+1,marginC,reference));
  const zones=partition(rows),boundaries=[],sandwiches=[];
  const pending=rows.filter(r=>r.needsTarget && r.window);
  for (const row of pending) row.candidateZones=zones.flatMap((z,i)=>apart(z,row.window)?[]:[i+1]);
  for (let i=1;i<rows.length;i++) {
    const prev=rows[i-1].window,cur=rows[i].window,next=rows[i+1]?.window;
    if (!prev || !cur || !apart(prev,cur)) continue;
    boundaries.push([i,i+1]);
    if (next && !rows.slice(i-1,i+2).some(r=>r.needsTarget) && apart(next,cur) && !apart(prev,next)) sandwiches.push({
      middle:i+1,kind:cur.lowC>prev.highC?'hot':'cold',outerBand:overlap(prev,next),
    });
  }
  const warnings=[];
  const critters=rows.filter(r=>r.basis==='externalSurvival');
  if (critters.length) warnings.push('动物按非真空环境致伤阈值筛除极端条件。舒适区比较的是体温，未测体温时不能保证舒适。请另核对饲料、液体相态和保温。');
  if (pending.length) warnings.push('未填环境目标的动物只列可能相交的温区，不参与分组。请根据实测、饲料或水体补足设计温度。');
  if (rows.some(r=>r.conservative)) warnings.push('发现生长阈值越过存活范围的原生配置，已取两者交集后再留余量。');
  const conflicts=rows.filter(r=>!r.window).map(r=>r.index);
  if (conflicts.length) warnings.push('第 '+conflicts.join('、')+' 层没有可用交集，未参与分组。先检查目标或余量。');
  if (sandwiches.length) warnings.push('相邻三层中外侧两层可合并温区，中层应另分区。先估算移位和隔热的代价，再决定是否改造。');
  if (zones.some(z=>z.lowC===z.highC)) warnings.push('有温区仅在单一设定点相交。若控制有波动，请扩大余量再试。');
  const status=rows.some(r=>r.status!=='inside'||(r.body && r.body.position!=='inside'))?'warning':'screened';
  return {cluster,biome:home.start.id,source:measured?'measurement':'generation',reference,
    rows,zones,minimumZones:conflicts.length||pending.length?null:zones.length,pending:pending.map(t=>t.index),conflicts,boundaries,sandwiches,status,warnings};
}
