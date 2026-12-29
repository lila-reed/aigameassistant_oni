import { transferInputs } from '../../common/oni_helper/oni_reference_transfers.js';
import { openTransfer } from './oni_reference_transfers.js';
import { kinds, normalize,findEntries } from '../../common/oni_helper/oni_reference_index.js';
import { exampleLine,ingredientChoices,examples,lineChoices,feedChoices,ratedFlows } from '../../common/oni_helper/oni_reference_flow.js';
import { fmt,unit } from '../../common/oni_helper/oni_reference_values.js';
import { el,button,anchor,field,select,numeric,checkbox,icon,urlFor,table,say,sectionTitle } from './oni_reference_ui.js';

const needKind={need:'复制人',building:'建筑',recipe:'加工配方',plant:'植物',critter:'动物',food:'食物热量'};
const suffix=period=>period==='cycle'?'周期':'秒';
export function balanceExample(index) {
  const {title,...data}=examples[index]??examples[0];
  return structuredClone(data);
}
const title=(ref,id)=>ref.byId.get(id)?.title??(id==='need:oxygen'?'普通复制人 · 呼吸':'普通复制人 · 口粮');
function stepLink(ref,id,index) {
  const t=ref.byId.get(id),name=(index+1)+'. '+title(ref,id);
  return t ? anchor(urlFor(id),'',name) : el('span','',name);
}
function picker(ref,add) {
  const panel=el('details','add-lines',el('summary','',icon('plus'),'添加生产项'));
  const filter=el('input','input');
  filter.setAttribute('aria-label','查找生产项');
  filter.type='search';filter.placeholder='建筑、材料、食物或动物';
  const kind=select('生产项类型',[['','全部类型'],...Object.entries(needKind)],'',()=>render());
  const entries=lineChoices(ref);
  const items=el('div','picker-list');
  const render=()=>{
    const term=normalize(filter.value);
    const matches=term?new Set(findEntries(ref,filter.value).map(t=>t.id)):null;
    const rows=entries.filter(([id,name])=>(!kind.value || id.startsWith(kind.value+':')) &&
      (!matches || matches.has(id) || normalize(name).includes(term)));
    items.replaceChildren();
    const append=(start=0)=>{
      for (const [id,name] of rows.slice(start,start+30)) {
        const key=id.split(':')[0];
        const row=button('picker-option','添加 '+name,()=>add(id),el('small','',needKind[key]),el('span','',name),icon('plus',15));
        row.dataset.line=id;
        row.title=id;
        items.append(row);
      }
      if (start+30<rows.length) {
        const more=button('more','展开更多',()=>{more.remove();append(start+30);});
        items.append(more);
      }
    };
    if (rows.length) append();
    else items.append(el('p','muted','未找到可可靠折算的项目。试试具体配方或专用计算器。'));
  };
  filter.oninput=render;
  panel.ontoggle=()=>{if(panel.open){render();filter.focus();}};
  panel.append(el('div','picker-controls',kind,filter),items);
  return panel;
}

function fieldsForLine(ref,line,i,input,change,rebuild,materials) {
  const item=ref.byId.get(line.id),type=item?.kind??'need',label='第 '+(i+1)+' 行';
  const fixed=Object.hasOwn(line,'count'),pump=!!item?.row.pumpKgPerS;
  const row=el('div','production-row',
    el('div','line-title',el('span','tag',kinds[type]??'需求'),stepLink(ref,line.id,i),
      button('icon-only','删除'+label,()=>{input.lines.splice(i,1);rebuild();},icon('cross',16))));
  const mode=select(label+' 数量方式',[['fixed','固定数量'],['solve','反求数量',pump]],fixed?'fixed':'solve',v=>{
    if (v==='fixed') line.count=1;
    else delete line.count;
    rebuild();
  });
  const count=numeric(label+' 数量',line.count,v=>{line.count=v;change();},{min:0});
  count.disabled=!fixed;
  if (!fixed) count.placeholder='待求';
  const rate=numeric(label+' 开工率',100*(line.uptime??1),v=>{line.uptime=v==null?NaN:v/100;change();},{min:0,max:100});
  row.append(el('div','line-settings',field('数量方式',mode),field(type==='food'?'kg/周期':'数量',count),field('开工率 %',rate)));
  if (type==='plant') row.append(el('div','plant-options',
    checkbox('野生',line.wild,v=>{line.wild=v;rebuild();}),checkbox('供啃食',line.graze,v=>{line.graze=v;rebuild();})));
  if (type==='critter') row.append(el('div','pair',
    field('指定饲料',select(label+' 饲料',feedChoices(ref,item.key),line.food,v=>{line.food=v;rebuild();})),
    field('代谢 %',numeric(label+' 代谢',line.metabolismPercent??100,v=>{line.metabolismPercent=v??NaN;change();},{min:0.001,max:10000}))));
  if (type==='building') {
    const choices=ingredientChoices(ref,item.key);
    if (choices.length) row.append(field('实际原料',select(label+' 原料',choices,line.input,v=>{line.input=v;rebuild();})));
    if (pump) row.append(el('small','muted','泵只计功率与发热，请按实际流量设置开工率。'));
  }
  try {
    const lineData=ratedFlows(ref,{...line,count:1,uptime:1});
    const pieces=[...lineData.inputs,...lineData.outputs];
    for (const data of pieces) materials.set(data.id,data);
    const describe=set=>set.map(v=>v.name+' '+fmt(v.rate*(input.period==='cycle'?600:1))+' '+v.unit).join(' + ')||'—';
    if (pieces.length) row.append(el('div','line-base','单项满速 / '+suffix(input.period)+' · '+describe(lineData.inputs)+' → '+describe(lineData.outputs)));
  } catch (error) { row.append(el('small','negative',error.message)); }
  row.dataset.id=line.id;
  return row;
}
export function productionEditor(ref,input,change,rebuild,replace) {
  const header=el('div','example-strip',examples.map((x,i)=>button('chip',x.title,()=>replace(balanceExample(i)))));
  const pickPeriod=select('显示周期',[['cycle','每周期'],['second','每秒']],input.period,value=>{
    if (value===input.period) return;
    for (const t of input.targets) if(Number.isFinite(t.rate)) t.rate*=value==='second'?1/600:600;
    input.period=value;
    rebuild();
  });
  const materials=new Map();
  const rows=input.lines.map((line,i)=>fieldsForLine(ref,line,i,input,change,rebuild,materials));
  const choices=[...materials].map(([id,v])=>[id,v.name+' · '+v.unit+'/'+suffix(input.period)]);
  const targets=el('div','targets');
  for (let i=0;i<input.targets.length;i++){
    const t=input.targets[i];
    const list=materials.has(t.id)?choices:[[t.id,'已移除 · '+t.id],...choices];
    targets.append(el('div','target-row',select('目标物料 '+(i+1),list,t.id,v=>{t.id=v;rebuild();}),
      numeric('净流量目标 '+(i+1),t.rate,v=>{t.rate=v;change();},{min:-1e12,max:1e12}),
      button('icon-only','移除目标 '+(i+1),()=>{input.targets.splice(i,1);rebuild();},icon('cross',16))));
  }
  const addMaterial=choices.find(([id])=>!input.targets.some(v=>v.id===id));
  const addTarget=button('chip','添加净流量目标',()=>{
    if (addMaterial) {input.targets.push({id:addMaterial[0],rate:0});rebuild();}
  },icon('plus',14),'加目标');
  addTarget.disabled=!addMaterial || input.targets.length>=32;
  const count=input.lines.filter(l=>!Object.hasOwn(l,'count')).length;
  const add=picker(ref,id=>{
    if (input.lines.length>=32) return say('每次最多计算 32 项');
    input.lines.push(exampleLine(ref,id));
    rebuild();
  });
  return el('div','production-form',header,
    sectionTitle('生产项',pickPeriod),el('div','plan-lines',rows),add,
    sectionTitle('净流量目标',addTarget),
    el('p','muted','正为剩余，负为外供，0 表示平衡。每个待求数量通常需要一个独立目标。'),
    targets,el('p','count-hint',count+' 项待求  ·  '+input.targets.length+' 个目标'));
}

const signed=n=>(n>0?'+':'')+fmt(n);
const styled=n=>el('span',n<0?'negative':n===0?'muted':'positive',signed(n));
function ledger(ref,input,r) {
  const steps=input.lines.map(line=>ratedFlows(ref,line));
  const period=suffix(input.period),factor=input.period==='second'?1:600;
  const body=el('div','trace');
  const rows=[];
  const paint=item=>{
    const u=item.unit+'/'+period;
    const column=(type,external)=>{
      const sources=el('div','trace-items');
      for (const [i,step] of steps.entries()){
        const rate=step[type].filter(f=>f.id===item.id).reduce((n,f)=>n+f.rate,0);
        if (!rate) continue;
        const amount=rate*factor*r.rows[i].activeCount;
        sources.append(el('div','trace-step',stepLink(ref,step.id,i),el('strong','',unit(amount,u)),
          el('small','',fmt(rate*factor)+' × '+fmt(r.rows[i].count)+' × '+fmt(step.uptime*100)+'%')));
      }
      if (external>0) sources.append(el('div','trace-step outside',
        type==='outputs'?'需要外供':'剩余待处置',el('strong','',unit(external,u))));
      return sources;
    };
    const linked=ref.native.get(item.id);
    const connector=linked ? anchor(urlFor(linked),'connector',item.name) : el('span','connector',item.name);
    body.replaceChildren(el('div','trace-name','来源',icon('right',15),connector,icon('right',15),'去向'),
      el('div','trace-flow',column('outputs',-item.net),column('inputs',item.net)),
      el('p','muted','每行按单项额定量 × 数量 × 开工率计算。点击名称查看原生配方。'));
    const flow=transferInputs(ref,input,r,item.id);
    if (flow) body.append(button('chip','用'+item.name+'核算跨区运输',()=>openTransfer(flow),'带入跨区运输',icon('right',14)));
    for (const [id,b] of rows) b.setAttribute('aria-pressed',String(id===item.id));
  };
  const resourceTable=table(['物料 / '+period,'产出','消耗','净余量'],
    r.resources.map(item=>{
      const b=button('trace-link','追踪 '+item.name,()=>paint(item),item.name,el('small','',item.unit));
      rows.push([item.id,b]);
      return [b,fmt(item.produced),fmt(item.consumed),styled(item.net)];
    }),'ledger');
  const initial=r.resources.find(t=>t.produced && t.consumed)??r.resources[0];
  if (initial) paint(initial);
  return el('section','ledger-wrap',el('h3','','供需明细'),el('p','muted','点击物料查看对应工序。'),resourceTable,body);
}
export function balanceResult(ref,input,r) {
  const stat=(name,n,u)=>el('div','stat',el('span','',name),el('strong','',unit(n,u)));
  return [
    el('div','stats',stat('平均净功率',r.powerW,'W'),stat('设备发热',r.heatKDTUPerS,'kDTU/s'),
      stat('平均发电',r.generatedW,'W'),stat('平均耗电',r.consumedW,'W')),
    el('section','plan-totals',el('h3','','规模与平均负荷'),
      table(['项目','数量','取整','净电 W'],r.rows.map((v,i)=>[
        stepLink(ref,v.id,i),fmt(v.count),fmt(v.minMachines),styled(v.powerW),
      ]),'ledger'),
      el('p','muted','取整列为容量下限。实际流量按未取整当量计算，整台运行须用开停或缓冲调节。')),
    r.resources.length && ledger(ref,input,r),
  ];
}
