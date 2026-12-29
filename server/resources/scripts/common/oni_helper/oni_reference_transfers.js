import { remainder,shippingPlan } from './oni_reference_shipping.js';
import { ratedFlows } from './oni_reference_flow.js';

export function transportState(ref,id) {
  const t=ref.native.get(id);
  if (t==='element:'+id) {
    const kind=ref.raw.element.get(id).state;
    if (['gas','liquid','solid'].includes(kind)) return kind;
  }
  if (t==='food:'+id || t==='item:'+id && !ref.raw.item.get(id).countable) return 'solid';
}
export function transportCapacity(ref,material,period) {
  const state=transportState(ref,material);
  if (!state) throw new Error('请选可按质量运输的物料。');
  if (period!=='cycle' && period!=='second') throw new Error('请选择按周期或按秒计算。');
  return {state,lineCapacity:ref.data.packetsKg[state]*(period==='cycle'?ref.data.cycleSeconds:1)};
}
export function planTransfers(ref,{material,period,sites,routes}) {
  const {state,lineCapacity}=transportCapacity(ref,material,period);
  const result=shippingPlan({sites,routes});
  const shortageIfConnected=remainder(result.totalShortage,result.totalSurplus);
  const blocked=Math.min(result.totalShortage,result.totalSurplus);
  const warnings=[];
  if (shortageIfConnected>0) warnings.push('总供应不足，即使各地完全连通仍有缺口。');
  if (blocked>0) warnings.push('有余量和缺口同时存在，请查线路方向、容量和断点。');
  // 每次只改一条边。串联的两条满管可能要一起改，单独扩任一条都不会增产。
  const evaluated=result.routes.map((t,i)=>{
    const saturated=t.capacity>0 && !remainder(t.capacity,t.flow);
    const lines=t.flow>0 ? Math.max(1,Math.ceil((t.flow/lineCapacity)*(1-32*Number.EPSILON))) : 0;
    let extraLineGain=0;
    if (blocked && (saturated || !t.capacity)) {
      const capacity=t.capacity+lineCapacity;
      if (capacity>1e9) extraLineGain=null;
      else {
        const trial=routes.map((r,j)=>j===i ? {...r,capacity} : r);
        const next=shippingPlan({sites,routes:trial});
        extraLineGain=Math.min(blocked,remainder(result.totalShortage,next.totalShortage));
      }
    }
    return {...t,saturated,lines,extraLineGain};
  });
  if (blocked && evaluated.length && evaluated.every(t=>t.extraLineGain===0))
    warnings.push('单独扩任一条现有线路都不能减少总缺口，请核对串联瓶颈、断点和流向。');
  return {...result,material,state,period,lineCapacity,minimumShortage:shortageIfConnected,blocked,
    routes:evaluated,warnings,sustainable:result.totalShortage===0};
}

// 带入实际的生产行负荷。站点编号跟随可见生产项，任何跨区线路须由玩家显式连接。
export function transferInputs(ref,input,result,material) {
  if (!transportState(ref,material) || !result.resources.some(v=>v.id===material && v.unit==='kg')) return;
  const factor=input.period==='cycle'?ref.data.cycleSeconds:1;
  const sites=[];
  for (const [index,r] of result.rows.entries()) {
    const line=ratedFlows(ref,input.lines[index]);
    const rate=items=>items.filter(t=>t.id===material).reduce((s,v)=>s+v.rate,0)*factor*r.activeCount;
    const supply=rate(line.outputs),demand=rate(line.inputs);
    if (supply>1e9 || demand>1e9) return;
    if (supply || demand) sites.push({name:(index+1)+' '+[...r.title].slice(0,12).join(''),supply,demand,priority:5});
  }
  if (!sites.length || sites.length>16) return;
  if (sites.length===1) sites.push({name:'外部接口',supply:0,demand:0,priority:5});
  return {period:input.period,material,sites,routes:[]};
}
