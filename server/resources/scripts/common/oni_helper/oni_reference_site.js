// 静态筛查按 U60 的植物原点、支撑偏移和占格分别取样，不模拟计时器或隐性状态。
import { validNumber } from './oni_reference_flow.js';

const present=v=>v!==undefined && v!==null;
const offsets=cells=>(cells??[]).map(c=>'('+c.x+', '+c.y+')').join(' ');
export function supportLabel(site) {
  const s=site?.support;
  if (!s?.enabled || !s.cells?.length) return '没有独立支撑格检查记录';
  if (s.kind==='backwall') return '需背墙 '+offsets(s.cells);
  if (s.kind!=='solid') return '特殊支撑条件 '+offsets(s.cells);
  const side=s.cells.every(c=>c.y<0)?'下方':s.cells.every(c=>c.y>0)?'上方':'指定位置';
  return side+'固体支撑 '+offsets(s.cells);
}

function immersion(ref,plant,cells) {
  const coords=plant.pressure.cellOffsets;
  const uncertain=[],submerged=[];
  for (const [i,c] of cells.entries()) {
    const material=ref.raw.element.get(c.element);
    if (material.state!=='liquid') {
      if (c.aboveElement!=null) throw new Error('只需对液体占格补填上方元素。');
      continue;
    }
    const p=coords[i];
    const above=coords.findIndex(v=>v.x===p.x && v.y===p.y+1);
    const support=plant.site.support;
    const ceiling=support?.enabled && support.kind==='solid' &&
      support.cells?.some(v=>v.x===p.x && v.y===p.y+1);
    const adjacent=above>=0 ? cells[above].element : undefined;
    if (c.aboveElement!=null && adjacent && adjacent!==c.aboveElement)
      throw new Error('第 '+(i+1)+' 格的上方元素与另一占格不一致。');
    const next=ref.raw.element.get(adjacent ?? c.aboveElement);
    if (c.aboveElement!=null && !next) throw new Error('请核对上方元素的原生编号。');
    // Grid.IsNavigatableLiquidUnsafe 还检查上方格。实际支撑是否存在须由现场确认。
    const threshold=material.defaultMassKg>0 ? Math.fround(Math.fround(material.defaultMassKg)*Math.fround(0.35)) : null;
    if ((threshold!=null && Math.fround(c.kg)>=threshold) || ['liquid','solid'].includes(next?.state)) submerged.push(i+1);
    else if (!next || threshold==null) uncertain.push({cell:i+1,ceiling:!!ceiling});
  }
  return {submerged,uncertain,safe:submerged.length?false:uncertain.length?null:true};
}
export function plantSite(ref,plant,cells,{lux,radiation,support},result) {
  const site=plant.site;
  if (!site) return result;
  const warnings=result.warnings;
  const issue=text=>{result.status='warning';warnings.push(text);};
  const data={support: supportLabel(site),wiltDelayS:site.wiltDelayS,recoveryDelayS:site.recoveryDelayS};
  if (site.support?.enabled) {
    data.supported=support==='supported'?true:support==='unsupported'?false:null;
    if (data.supported===false) issue('支撑条件未满足。请核对'+data.support+'。');
  }
  if (present(plant.lightThresholdLux)) {
    const goal=plant.lightThresholdLux;
    data.light={thresholdLux:goal,darkness:plant.requiresDarkness,met:null};
    if (present(lux)) {
      validNumber(lux,0,1e9,'原点亮度',true);
      data.light.met=plant.requiresDarkness ? lux===0 : lux>=goal;
      if (!data.light.met) issue(plant.requiresDarkness?'原点须为 0 lux，现场有光。':'原点亮度不足，需要至少 '+goal+' lux。');
    }
  }
  if (present(plant.minRadiation) || present(plant.maxRadiation)) {
    data.radiation={low:plant.minRadiation,high:plant.maxRadiation,met:null};
    if (present(radiation)) {
      data.radiation.met=!(radiation<plant.minRadiation || radiation>plant.maxRadiation);
      if (!data.radiation.met) issue('原点辐射超出基础阈值，另查变异与个体修正。');
    }
  }
  if (site.drowning) {
    data.immersion=immersion(ref,plant,cells);
    if (data.immersion.safe===false) issue('占格触发浸水条件。是否已经萎蔫或死亡取决于计时与现场状态。');
    if (data.immersion.safe===null) warnings.push('浅液上方格未知。补填该格上方元素，液体或固体顶盖会影响原生浸水判定。');
  } else if (cells.some(c=>c.aboveElement!=null)) throw new Error('该植株没有对应的浸水检查，请去掉上方元素。');
  data.note='按原生基础条件预筛，未测项目保留未知。还需核实种植方式、肥料、灌溉、特化条件和实际状态。';
  return {...result,site:data};
}
