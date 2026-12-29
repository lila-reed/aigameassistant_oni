import { transportCapacity } from '../../common/oni_helper/oni_reference_transfers.js';
import { fieldChoices } from '../../common/oni_helper/oni_reference_models.js';
import { el,button,select,numeric,field,table,icon,anchor,urlFor,sectionTitle } from './oni_reference_ui.js';
import { fmt } from '../../common/oni_helper/oni_reference_values.js';

const symbol=state=>({solid:'运输轨道',gas:'气管',liquid:'液管'})[state];
const suffix=period=>period==='second'?'kg/s':'kg/周期';
const drafts=new Map();
export function openTransfer(input) {
  const transfer=crypto.randomUUID();
  drafts.set(transfer,input);
  if (drafts.size>16) drafts.delete(drafts.keys().next().value);
  location.hash=urlFor('calc:shipping',{transfer});
}
export function fromTransfer(params) {
  return drafts.get(params.get('transfer'));
}

export function transferEditor(ref,spec,input,change,rebuild,replace,sample) {
  const {period,material,sites,routes}=input;
  const {lineCapacity,state}=transportCapacity(ref,material,period);
  const name=i=>(i+1)+' · '+sites[i].name;
  const time=select('运输计量周期',[['second','每秒'],['cycle','每周期']],period,v=>{
    if (v===period) return;
    const factor=v==='cycle'?ref.data.cycleSeconds:1/ref.data.cycleSeconds;
    for (const o of [...sites,...routes]) for (const key of ['supply','demand','capacity']) {
      if (Number.isFinite(o[key])) o[key]*=factor;
    }
    input.period=v;
    rebuild();
  });
  const pick=select('运输物料',fieldChoices(ref,spec.fields.find(t=>t.key==='material')),material,id=>{
    input.material=id;
    rebuild();
  });
  const box=el('div','transport-editor',sectionTitle('物料和时间',time),
    field('运输物料',pick),
    el('p','muted','单条'+symbol(state)+'满包参考 '+fmt(lineCapacity)+' '+suffix(period)+'。换物料保留已填流量，按需调整线路。'));
  function amount(title,obj,key) {
    return numeric(title,obj[key],v=>{obj[key]=v;change();},{min:0,max:1e9});
  }
  const station=button('chip','添加站点',()=>{
    let n=sites.length+1;
    while (sites.some(t=>t.name==='站点 '+n)) n++;
    sites.push({name:'站点 '+n,supply:0,demand:0,priority:5});
    rebuild();
  },'+ 添加站点');
  station.disabled=sites.length>=16;
  box.append(sectionTitle('本地供需 · '+suffix(period),station),
    el('p','muted','先留本地自用，再按接收方优先级分配。9 最高，1 最低。'));
  for (const [i,t] of sites.entries()) {
    const title='站点 '+(i+1);
    const remove=button('more','移除'+title+'及关联线路',()=>{
      const k=i+1;
      sites.splice(i,1);
      input.routes=routes.filter(r=>r.from!==k && r.to!==k);
      for (const r of input.routes) {
        if (r.from>k) r.from--;
        if (r.to>k) r.to--;
      }
      rebuild();
    },'移除');
    remove.disabled=sites.length===2;
    const label=el('input','input');
    label.type='text';label.maxLength=20;label.value=t.name;
    label.setAttribute('aria-label',title+' 名称');
    label.oninput=()=>{
      t.name=label.value;
      for (const o of box.querySelectorAll('.route-ends select')) o.options[i].textContent=name(i);
      change();
    };
    const priority=select(title+' 优先级',Array.from({length:9},(_,n)=>[String(9-n),String(9-n)]),
      String(t.priority),v=>{t.priority=Number(v);change();});
    box.append(el('section','zone-edit',el('div','site-title',el('strong','',String(i+1)),label,remove),
      el('div','zone-numbers triple',field('供给',amount(title+' 供给',t,'supply')),
        field('需求',amount(title+' 需求',t,'demand')),field('优先级',priority))));
  }
  const add=button('chip','添加单向线路',()=>{
    const candidates=sites.flatMap((s,i)=>sites.flatMap((d,j)=>i===j?[]:[{from:i+1,to:j+1,score:
      (s.supply>s.demand?2:0)+(d.demand>d.supply?1:0)}]));
    candidates.sort((a,b)=>b.score-a.score);
    const {from,to}=candidates.find(c=>!routes.some(v=>v.from===c.from&&v.to===c.to))??candidates[0];
    routes.push({from,to,capacity:lineCapacity});rebuild();
  },'+ 添加线路');
  add.disabled=routes.length>=32;
  box.append(sectionTitle('单向线路',add),el('p','muted','每行只表示一个方向。可新建并联支路，也可通过其他站点中转。'));
  for (const [i,t] of routes.entries()) {
    const title='线路 '+(i+1);
    const terminal=(key,text)=>select(title+' '+text,sites.map((_,j)=>[String(j+1),name(j)]),
      String(t[key]),v=>{t[key]=Number(v);change();});
    const swap=button('more','反转'+title+'方向',()=>{[t.from,t.to]=[t.to,t.from];rebuild();},icon('right',18));
    box.append(el('section','zone-edit',
      el('div','route-ends',terminal('from','起点'),swap,terminal('to','终点')),
      el('div','route-limit',field('有效容量 · '+suffix(period),amount(title+' 容量',t,'capacity')),
        button('more',title+' 按一条满包线路',()=>{t.capacity=lineCapacity;rebuild();},'满包'),
        button('more','移除'+title,()=>{routes.splice(i,1);rebuild();},'移除'))));
  }
  if (!routes.length) box.append(el('p','warning','各站暂未连接。请按实际管路添加线路。'));
  box.append(button('chip','载入净水中转示例',()=>replace(sample())));
  return box;
}
export function transferView(ref,r) {
  const u=suffix(r.period);
  const stat=(name,n)=>el('div','stat',el('span','',name),el('strong','',fmt(n)+' '+u));
  const site=id=>r.sites[id-1].name;
  const warnings=r.blocked>0?'有余量却送不到。可优先检查下方满载线路和独立站点。':
    r.totalShortage>0?'总供给偏低，请先补足产能。':'当前需求已满足。';
  const balance=el('section','result-group',el('h3','','站点收支 · '+u),
    table(['站点','就地使用','收到','送出','缺口','剩余'],
      r.sites.map(s=>[s.name,fmt(s.local),fmt(s.received),fmt(s.sent),el('span',s.shortage>0?'negative':'',fmt(s.shortage)),fmt(s.surplus)]),'ledger'),
    el('p','muted','收到和送出包含中转量。供给加收到，等于使用、剩余和送出之和。'));
  const graph=el('section','result-group',el('h3','','线路利用率'),
    el('p','muted','每条'+symbol(r.state)+'的满包参考为 '+fmt(r.lineCapacity)+' '+u+'。线路数按实际分配量向上取整。'));
  if (r.blocked>0 && r.routes.length) graph.append(el('p','muted',
    '逐条试算并联一条满包线路后能减少多少总缺口。每次只改一条，各项不能相加。'));
  for (const t of r.routes) {
    const percent=t.capacity ? t.flow/t.capacity*100 : 0;
    const bar=el('span','zone-band '+(t.saturated?'hot':'ref'));
    bar.style.width=Math.min(100,percent)+'%';
    if (!percent) bar.hidden=true;
    graph.append(el('div','zone-plot',el('div','zone-label',el('strong','',site(t.from)+' → '+site(t.to)),
      el('span','',fmt(t.flow)+' / '+fmt(t.capacity)+' '+u)),el('div','zone-track',bar),
      el('small','muted',t.capacity===0?'线路关闭':(t.saturated?'已满载':fmt(percent)+'%')+' · 至少 '+t.lines+' 条'+symbol(r.state)),
      r.blocked>0 && (t.saturated || t.capacity===0) ? el('small',t.extraLineGain?'positive':'muted',
        t.extraLineGain==null?'试算超出容量范围':t.extraLineGain>0?'单独扩容可少缺 '+fmt(t.extraLineGain)+' '+u:'单独扩容无增益') : null));
  }
  if (!r.routes.length) graph.append(el('p','muted','还没有跨区传输。'));
  return [el('p',r.totalShortage>0?'warning':'muted',warnings),
    el('div','stats',stat('已供给需求',r.totalUsed),stat('总需求',r.totalDemand),
      stat('受运输限制的缺口',r.blocked),stat('总产能缺口',r.minimumShortage)),
    graph,balance,el('p','muted',anchor(urlFor(ref.native.get(r.material)),'',ref.name(r.material)),
      ' 合计供给 '+fmt(r.totalSupply)+' '+u+'，余量 '+fmt(r.totalSurplus)+' '+u+'。')];
}
