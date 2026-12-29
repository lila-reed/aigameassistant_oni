import { researchLinks,researchPlan } from '../../common/oni_helper/oni_reference_research.js';
import { fmt } from '../../common/oni_helper/oni_reference_values.js';
import { el,button,field,numeric,checkbox,select,anchor,table,icon,urlFor,sectionTitle } from './oni_reference_ui.js';

export function researchEditor(ref,input,change,rebuild) {
  const unlock=researchLinks(ref);
  const idFor=value=>unlock.get(value)??value;
  const name=id=>ref.raw.tech.get(id).name;
  const techs=[...ref.raw.tech.values()].sort((a,b)=>a.tier-b.tier||a.name.localeCompare(b.name,'zh'));
  const chosen=input.targets;
  const known=input.completed??[];
  const spent=input.spent??[];
  const list=el('div','zone-editor research-editor');
  const remove=(name,rows,i)=>button('more','移除'+name,()=>{rows.splice(i,1);rebuild();},'移除');
  const items=ref.entries.filter(t=>unlock.has(t.id))
    .map(t=>[t.id,(t.kind==='tech'?'科技 · ':'建筑 · ')+t.title,t.terms]);
  items.sort((a,b)=>a[1].localeCompare(b[1],'zh'));
  list.append(sectionTitle('解锁目标',el('span','muted',chosen.length+' / 32')));
  for (const [i,key] of chosen.entries()) {
    const t=ref.byId.get(key)??ref.byId.get('tech:'+key);
    const drop=remove('目标 '+(i+1),chosen,i);
    drop.disabled=chosen.length<=1;
    list.append(el('div','research-item',anchor(urlFor(t.id),'',t.title),
      t.kind==='building' ? el('small','muted',name(idFor(key))) : null,drop));
  }
  const query=el('input','input');
  query.setAttribute('aria-label','筛选研究目标');
  query.placeholder='按科技、建筑名或原生 ID 筛选';
  query.type='search';
  const picker=el('div');
  function update() {
    const q=query.value.trim().toLowerCase();
    const options=items.filter(([key,label,terms])=>!chosen.includes(key) &&
      (!q || label.includes(q) || terms.some(k=>k.includes(q)) || key.toLowerCase().includes(q)));
    const choose=select('添加研究目标',[['',options.length?'添加目标…':'没有匹配的解锁项'],...options.map(([id,label])=>[id,label])],
      '',key=>{if(key){chosen.push(key);rebuild();}});
    choose.disabled=!options.length || chosen.length>=32;
    picker.replaceChildren(choose);
  }
  query.oninput=update;
  update();
  list.append(query,picker,checkbox('计入获取研究点所需的设备解锁',input.includeStations!==false,
    v=>{input.includeStations=v;rebuild();}),el('p','muted','已具备研究设备或另有研究点来源时，可取消勾选，只算科技树里的直接和间接前置。'));
  let pending=[];
  try {pending=researchPlan(ref,{...input,spent:[]}).steps.map(s=>s.id);} catch { /* 结果区会提示不完整输入。 */ }
  const menu=[...new Set([...pending,...techs.map(t=>t.id)])];
  const doneOptions=menu.filter(id=>!known.some(value=>idFor(value)===id)).map(id=>[id,
    (pending.includes(id)?'本次 · ':'第 '+ref.raw.tech.get(id).tier+' 层 · ')+name(id)]);
  const tags=el('div','example-strip');
  for (const [i,id] of known.entries()) {
    const text=name(idFor(id));
    tags.append(el('span','stored',text,button('icon-only','移除已完成 '+text,()=>{
      known.splice(i,1);rebuild();
    },icon('cross',13))));
  }
  list.append(el('h3','','已经完成'),el('p','muted','选中已完成的科技后，也会扣除它的前置科技。正在研究的项目请在下方填写已投入点数。'),
    tags,select('添加已完成科技',[['','添加已完成科技…'],...doneOptions],'',id=>{
      if (!id) return;
      input.completed=[...known,id];
      rebuild();
    }));
  list.append(el('h3','','部分进度'));
  for (const [i,record] of spent.entries()) {
    const id=idFor(record.id);
    const fields=el('div','input-grid');
    for (const [type,max] of Object.entries(ref.raw.tech.get(id).costsByResearchType)) if (max>0) {
      const title=ref.name(type);
      fields.append(field(title+' / '+max,numeric(name(id)+' 已投入'+title,record[type]??0,v=>{
        if (v==null) delete record[type]; else record[type]=v;
        change();
      },{min:0,max,integer:true,optional:true})));
    }
    list.append(el('div','zone-edit',sectionTitle(name(id),remove('进度 '+name(id),spent,i)),fields));
  }
  const open=pending.filter(id=>!spent.some(v=>idFor(v.id)===id));
  const progress=select('添加部分进度',[['',open.length?'登记未完成项目的研究点…':'没有其他在研项目'],...open.map(id=>[id,name(id)])],'',id=>{
    if (id) {input.spent=[...spent,{id}];rebuild();}
  });
  progress.disabled=spent.length>=32||!open.length;
  list.append(progress);
  return list;
}

export function researchView(ref,r) {
  const link=id=>anchor(urlFor('tech:'+id),'more',ref.raw.tech.get(id).name);
  if (!r.steps.length) return [el('p','estimate','所选目标已全部研究。'),el('div','example-strip',r.goals.map(link))];
  const section=(label,ids)=>ids.length ? el('div','research-route',el('strong','',label),
    el('div','example-strip',ids.map(link))) : null;
  const top=el('div','zone-edit',
    section('目标',r.goals),section('已完成的目标',r.alreadyMet),section('可先研究',r.next),
    section('研究设备额外需要',r.stationExtras));
  const costs=el('div','stats',r.requirements.map(q=>{
    const title=ref.name(q.type);
    return el('div','stat',el('span','',title+' · '+q.points+' 点'),
      el('strong','',ref.name(q.material)+' '+fmt(q.total)+' '+q.unit),
      anchor(urlFor('building:'+q.building),'more',ref.name(q.building)+' · '+q.perPoint+' '+q.unit+'/点'));
  }));
  const steps=el('section','result-group',el('h3','','研究次序 · '+r.steps.length+' 项'),
    el('p','muted','共用前置只算一次。选择科技名查看解锁项目，数字是尚需投入的点数。'),
    table(['科技',...r.requirements.map(t=>ref.name(t.type).replace('研究','').replace('材料科学','材料').replace('数据分析','数据'))],
      r.steps.map((s,i)=>[el('span','',(i+1)+'. ',link(s.id)),...r.requirements.map(t=>s.points[t.type]??'—')]),'ledger'));
  return [costs,top,steps];
}
