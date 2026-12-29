import { climateEligible } from '../../common/oni_helper/oni_reference_climate.js';
import { fmt } from '../../common/oni_helper/oni_reference_values.js';
import { el,button,numeric,field,select,icon,anchor,urlFor } from './oni_reference_ui.js';

const range = t=>fmt(t.lowC)+' 至 '+fmt(t.highC)+' °C';
const position={above:'高于范围',below:'低于范围',inside:'在范围内',partial:'部分重合',conflict:'目标冲突'};
export function climateEditor(ref,input,change,rebuild) {
  const options=ref.entries.filter(climateEligible).map(t=>[t.id,(t.kind==='plant'?'植物 · ':'动物 · ')+t.title]);
  const rows=input.layers;
  const group=el('div','zone-editor wide',el('h3','','楼层顺序'),
    el('p','muted','按相邻顺序排列。植物可留空目标，动物请按水体、饲料或实际需求设定环境温区。'));
  for (const [i,row] of rows.entries()) {
    const label='第 '+(i+1)+' 层';
    const subject=select(label+' 对象',options,row.id,id=>{rows[i]={id};rebuild();});
    const move=(delta,caption,name)=>{
      const b=button('more',caption+label,()=>{
        [rows[i],rows[i+delta]]=[rows[i+delta],rows[i]];
        rebuild();
      },icon(name,16));
      b.disabled=!rows[i+delta];
      return b;
    };
    const remove=button('more','移除'+label,()=>{rows.splice(i,1);rebuild();},'移除');
    remove.disabled=rows.length===1;
    const number=(key,title)=>field(title,numeric(label+' '+title,row[key],n=>{
      if (n==null) delete row[key]; else row[key]=n;
      change();
    },{optional:true,min:-273.15,max:100000}));
    const animal=row.id.startsWith('critter:');
    group.append(el('section','zone-edit',
      el('div','zone-title',el('strong','',label),move(-1,'前移','up'),move(1,'后移','down'),remove),subject,
      el('div','zone-numbers'+(animal?' triple':''),number('targetLowC','目标低温 °C'),number('targetHighC','目标高温 °C'),
        animal && number('bodyC','实测体温 °C'))));
  }
  const add=button('more','添加一层',()=>{rows.push({id:'plant:BasicSingleHarvestPlant'});rebuild();},'+ 添加一层');
  add.disabled=rows.length>=16;
  group.append(add);
  return group;
}
function interval(label,r,limit,cls) {
  const bar=el('span','zone-band '+cls);
  bar.style.left=((r.lowC-limit.lowC)/limit.width*100)+'%';
  bar.style.width=((r.highC-r.lowC)/limit.width*100)+'%';
  return el('div','zone-plot',el('div','zone-label',label,el('span','',range(r))),el('div','zone-track',bar));
}
export function climateView(ref,r) {
  const source=r.source==='generation'?ref.raw.biome.get(r.biome).name+' · 生成温区':'实测参考范围';
  const valid=r.rows.filter(row=>row.window);
  const lowC=Math.floor(Math.min(r.reference.lowC,...valid.map(t=>t.window.lowC))/5)*5;
  const highC=Math.ceil(Math.max(r.reference.highC,...valid.map(t=>t.window.highC))/5)*5;
  const limit={lowC,highC,width:Math.max(1,highC-lowC)};
  const graph=el('section','result-group zones',el('h3','','温度范围对照'),
    el('p','muted','同一横轴，数值越靠右温度越高。下列区间已扣除余量。'),interval(source,r.reference,limit,'ref'));
  for (const row of r.rows) {
    const label=anchor(urlFor(row.id),'',row.index+' · '+row.title);
    if (row.window) graph.append(interval(label,row.window,limit,row.needsTarget?'pending':row.window.lowC>r.reference.highC?'hot':''));
    else graph.append(el('div','zone-label',label,el('span','',row.conflict==='margin'?'余量过大':'目标与允许区间不相交')));
    graph.append(el('p','muted',row.window && (row.needsTarget?'仅筛外界致伤风险':'参考温度')+' · '+position[row.status],
      row.zone!=null && ' · 温区 '+row.zone, row.needsTarget && (row.candidateZones.length?' · 候选 '+row.candidateZones.join(' / '):' · 待定')));
    if (row.bodyComfort) graph.append(el('p','muted','体温舒适区 '+range(row.bodyComfort)+' · '+
      (row.body?fmt(row.body.measuredC)+' °C '+position[row.body.position]:'未测体温')));
  }
  const layout=el('section','result-group zones',el('h3','',r.minimumZones==null?'已明确约束的楼层':'可重排时至少 '+r.minimumZones+' 个温区'));
  for (const [i,z] of r.zones.entries()) layout.append(el('div','zone-card',
    el('strong','','温区 '+(i+1)+' · 第 '+z.layers.join('、')+' 层'),el('span','',range(z))));
  if (!r.zones.length) layout.append(el('p','muted','尚无可分组的楼层，请补齐目标或核对余量。'));
  for (const m of r.sandwiches) layout.append(el('p','warning','第 '+m.middle+' 层形成'+(m.kind==='hot'?'热':'冷')+
    '夹层。两侧可共用 '+range(m.outerBand)+' 的设定点。'));
  if (r.boundaries.length) layout.append(el('p','muted','当前相邻温区无交集的边界为 '+r.boundaries.map(v=>v.join(' / ')).join('、')+' 层。'));
  const caution=r.rows.filter(v=>v.status!=='inside' || v.body && v.body.position!=='inside').map(v=>v.index);
  const summary=r.sandwiches.length?'第 '+r.sandwiches.map(m=>m.middle).join('、')+' 层与两侧温区冲突。':
    caution.length?'第 '+caution.join('、')+' 层的温度或目标需进一步核对。':
    r.pending.length?'尚有动物未指定环境目标。':'参考温度在已选区间内，请另核对其他生长条件。';
  return [el('p',caution.length||r.pending.length?'warning':'muted',summary),graph,layout];
}
