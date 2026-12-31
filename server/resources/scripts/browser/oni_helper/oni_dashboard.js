import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';
import { createDisplay } from './dashboard_display.js';
import { crewAlert, gameTime, inventoryView, reading, reserves, selectedWorld, shares, timeFields, timeLabels } from '../../common/oni_helper/oni_dashboard.js';
import { createMonitor } from './dashboard_monitor.js';

const $=id=>document.getElementById(id);
const api=ONI_API.root+ONI_API.dashboard;
const paths={
  sort:'M6 20V4m-4 4 4-4 4 4M18 4v16m-4-4 4 4 4-4',
  grip:'M9 5h.1M15 5h.1M9 12h.1M15 12h.1M9 19h.1M15 19h.1',
  top:'M5 4h14M12 20V8m-5 5 5-5 5 5',up:'M12 20V4m-6 6 6-6 6 6',down:'M12 4v16m-6-6 6 6 6-6',
  bell:'M4 17h16l-2-3v-4a6 6 0 0 0-12 0v4Zm6 3a2.5 2.5 0 0 0 4 0M12 2v2',
  refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  research:'M9 3h6M10 3v7L4 19q-1 2 1 2h14q2 0 1-2l-6-9V3M7 15h10M10 18h1',
  food:'M12 8C3 3 1 12 6 19q2 3 6 1 4 2 6-1C23 12 21 3 12 8ZM12 8Q11 2 17 2Q17 6 12 6',
  battery:'M4 6h14q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V8q0-2 2-2M22 10v4M12 9l-3 4h4l-2 3',
  comet:'M19 3l-12 6a6.5 6.5 0 1 0 8.5 8.5L22 5M19 3l-4 6 7-4M8 14h.2M12 17h.2M4 5l4-2M19 20l2-3',
  idle:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Zm0 4v5l3 2',
  warning:'M10 4q2-3 4 0l8 14q1 2-2 2H4q-3 0-2-2ZM12 9v4m0 3v.1',
  stock:'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M8 4.3l9 5',
  people:'M9 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8M2 20v-1q0-4 7-4t7 4v1M16 5a3.5 3.5 0 0 1 0 7m2 3q4 .5 4 5',
  report:'M4 3v18h17M9 16v-5m5 5V5m5 11V8',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
  left:'m15 6-6 6 6 6',right:'m9 6 6 6-6 6',close:'m6 6 12 12M6 18 18 6',
  planet:'M5 15a8 8 0 1 1 3 4M3 13q-9 10 10 2T20 8',
  rocket:'M7 12Q11 3 21 3Q21 13 12 17ZM7 12l-4-1 3-4 5-1m1 11 1 4 4-3 1-5M4 20l3-3M15 9h.1',
  drop:'M12 2Q5 11 5 15a7 7 0 0 0 14 0Q19 11 12 2ZM9 15l1 2',
  seed:'M12 21v-6Q10 5 3 7q1 9 9 8M12 13Q12 3 21 3q0 9-9 10',
  ore:'m3 16 2-9 9-4 7 6-3 10-9 2Zm2-9 7 5 9-3m-9 3-3 9',
  layers:'m12 3 10 5-10 5L2 8Zm-9 9 9 5 9-5M3 16l9 5 9-5'
};
function node(tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  return el;
}
function icon(key){
  const el=document.createElementNS('http://www.w3.org/2000/svg','svg');
  el.setAttribute('viewBox','0 0 24 24');
  el.setAttribute('aria-hidden','true');
  const path=document.createElementNS(el.namespaceURI,'path');
  path.setAttribute('d',paths[key]);
  el.append(path);
  return el;
}
for(const el of document.querySelectorAll('[data-icon]'))el.append(icon(el.dataset.icon));
const numeric=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1});
const precise=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3});
function number(value){
  if(!Number.isFinite(value))return '—';
  if(value>0&&value<0.001)return '<0.001';
  return (value<10?precise:numeric).format(value);
}
function metric(el,value,unit=''){
  const text=String(value);
  if(el.textContent===text+(unit?' '+unit:''))return;
  el.replaceChildren(text);
  if(unit)el.append(node('span','unit',' '+unit));
}
function energy(el,joules){
  if(!Number.isFinite(joules)){el.removeAttribute('title');return metric(el,'—');}
  const [scale,unit]=joules>=1e6?[1e6,'MJ']:joules>=1000?[1000,'kJ']:[1,'J'];
  metric(el,number(joules/scale),unit);
  el.title=number(joules)+' J';
}
function calories(el,kcal){
  if(!Number.isFinite(kcal)){el.removeAttribute('title');return metric(el,'—');}
  el.title=number(kcal)+' 千卡';
  if(kcal>=1e6)return metric(el,number(kcal/1e4),'万千卡');
  metric(el,number(kcal),'千卡');
}
function setOptions(select,rows,value){
  const key=JSON.stringify(rows);
  if(select.dataset.list!==key){
    select.replaceChildren(...rows.map(([id,label])=>new Option(label,id)));
    select.dataset.list=key;
  }
  select.value=rows.some(([id])=>String(id)===value)?value:String(rows[0]?.[0]??'');
}
function locationName(w){
  return w.isModuleInterior?'火箭 · '+(w.name||w.id):(w.name||'星球 '+w.id);
}
function groupIcon(name){
  if(/可食|烹饪|食物|食材/.test(name))return 'food';
  if(/种子|农业|可耕|种植/.test(name))return 'seed';
  if(/液|水|气体/.test(name))return 'drop';
  if(/矿|金属|石/.test(name))return 'ore';
  if(/电池/.test(name))return 'battery';
  return 'layers';
}
let snapshot,world='',field='amount',crewFilter='',seenStock='',seenPeople='',reportKey='',reportPending='',history,reportId=0;
const monitor=createMonitor({$,node,number,locationName,setOptions,refresh:()=>refresh()});

const display=createDisplay({$,node,icon,locationName,setOptions,redraw(part){
  if(!snapshot)return;
  if(part==='crew'){
    seenPeople='';
    document.querySelector('.people-scroll').scrollTop=0;
    people();
  }else{
    seenStock=stockShape='';
    if(part==='order')$('stock-panel').scrollTop=0;
    inventory();
  }
}});

function scrollButtons(){
  const strip=$('world-tabs');
  const overflow=strip.scrollWidth>strip.clientWidth+2;
  $('world-prev').hidden=$('world-next').hidden=!overflow;
  $('world-prev').disabled=strip.scrollLeft<2;
  $('world-next').disabled=strip.scrollLeft+strip.clientWidth>=strip.scrollWidth-2;
}
function selectPlanet(value,focus=false){
  world=String(value);
  for(const tab of $('world-tabs').children){
    const active=tab.dataset.world===world;
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex=active?0:-1;
    if(active){
      if(focus)tab.focus({preventScroll:true});
      $('stock-panel').setAttribute('aria-labelledby',tab.id);
      const strip=$('world-tabs');
      const left=tab.offsetLeft-strip.scrollLeft;
      if(left<0||left+tab.offsetWidth>strip.clientWidth)strip.scrollLeft+=left-(strip.clientWidth-tab.offsetWidth)/2;
    }
  }
  localSummary();
  filter();
  scrollButtons();
}
function planets(){
  const strip=$('world-tabs');
  const key=JSON.stringify(snapshot.worlds.map(w=>[w.id,w.name,w.isModuleInterior]));
  const selected=String(selectedWorld(snapshot,world)?.id??'');
  if(key===strip.dataset.list && selected===world && strip.querySelector('[aria-selected=true]'))return;
  strip.dataset.list=key;
  strip.replaceChildren(...snapshot.worlds.map(w=>{
    const tab=node('button','planet-tab');
    tab.append(icon(w.isModuleInterior?'rocket':'planet'),node('span','',locationName(w)));
    tab.id='world-'+w.id;
    tab.dataset.world=String(w.id);
    tab.setAttribute('role','tab');
    tab.setAttribute('aria-controls','stock-panel');
    tab.title=locationName(w)+' · W'+w.id;
    tab.onclick=()=>selectPlanet(w.id);
    return tab;
  }));
  selectPlanet(selected);
}
$('world-tabs').onkeydown=e=>{
  const tabs=Array.from($('world-tabs').children);
  const i=tabs.indexOf(e.target);
  const next={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:tabs.length-1}[e.key];
  if(i>=0&&Number.isInteger(next)){
    e.preventDefault();
    selectPlanet(tabs[(next+tabs.length)%tabs.length].dataset.world,true);
  }
};
$('world-tabs').onscroll=scrollButtons;
for(const dir of ['prev','next'])$('world-'+dir).onclick=()=>{
  const strip=$('world-tabs');
  strip.scrollBy({left:(dir==='prev'?-1:1)*strip.clientWidth*.75,behavior:'smooth'});
};
new ResizeObserver(scrollButtons).observe($('world-tabs'));
function summary(){
  const {colony,cycle,cycleFraction,paused,research,impactCycles,idle,trapped}=snapshot;
  $('colony').textContent=colony||'当前殖民地';
  $('cycle').textContent='第 '+cycle+' 周期';
  $('cycle').title='本周期已过 '+Math.round(cycleFraction*100)+'%';
  $('simulation').textContent=paused?'已暂停':'运行中';
  $('simulation').classList.toggle('live',!paused);
  const hasProgress=Number.isFinite(research?.progress);
  $('research').textContent=research?.name||'暂无项目';
  $('research').title=$('research').textContent;
  $('progress').value=hasProgress?research.progress*100:0;
  $('percent').textContent=hasProgress?Math.round(research.progress*100)+'%':'—';
  localSummary();
  metric($('impact'),impactCycles==null?'—':impactCycles.toFixed(1),impactCycles==null?'':'周期');
  $('impact-info').textContent=impactCycles==null?'暂无撞击预警':'预计距撞击';
  $('impact').classList.toggle('urgent',impactCycles!=null&&impactCycles<10);
  metric($('idle'),idle,'人');
  metric($('trapped'),trapped,'人');
  $('trapped').classList.toggle('urgent',trapped>0);
}

function localSummary(){
  const location=selectedWorld(snapshot,world);
  const crew=snapshot.crew.filter(m=>m.world===location?.id);
  const {cycles,bionics}=reserves({worlds:location?[location]:[],crew});
  const food=reading(location,'foodKcal'),battery=reading(location,'batteryJ');
  const label=location?locationName(location):'未知地点';
  if(food.value==null){metric($('food'),'未知');$('food').title=label;}
  else calories($('food'),food.value);
  $('supply').textContent=food.stale?'上次 '+gameTime(food.seconds):
    cycles===null?(food.value==null?'等待库存就绪':'无基础热量需求'):'预计可用 '+(cycles<0.1&&cycles>0?'<0.1':cycles.toFixed(1))+' 周期';
  if(battery.value==null){metric($('battery'),'未知');$('battery').title=label;}
  else energy($('battery'),battery.value);
  $('bionics').textContent=battery.stale?'上次 '+gameTime(battery.seconds):bionics+' 名仿生复制人';
  $('bionics').title=label+' · 可供仿生复制人使用的备用电池总电量，不含体内电量。';
  const valid=snapshot.worlds.filter(w=>w.inventoryReady);
  const all=reserves({worlds:valid,crew:snapshot.crew});
  const scope=valid.length===snapshot.worlds.length?'全星区':'已清点 '+valid.length+'/'+snapshot.worlds.length+' 个地点';
  const foodText=all.food==null?'未知':number(all.food)+' 千卡';
  const powerText=all.battery==null?'未知':number(all.battery/1000)+' kJ';
  $('world-supply').textContent=scope+' · 食物 '+foodText+' · 备用电量 '+powerText;
}

// 同一批物品只改读数，避免在滚动后期的大库存时反复重排分类。
let stockShape='',stockRows=new Map();
function inventory(){
  if(!snapshot)return;
  const location=selectedWorld(snapshot,world);
  const settings={world,category:$('category').value,color:$('color-filter').value,search:$('search').value,field};
  const recount=snapshot.monitor?.recountSeconds??0;
  const key=JSON.stringify([snapshot.catalog,location?.inventoryReady,location?.hasCrew,location?.rows,location?.fallback?.inventory,settings,recount]);
  if(key===seenStock)return;
  seenStock=key;
  const view=inventoryView(snapshot,{...display.prefs,...settings});
  setOptions($('category'),[['','全部分类'],...view.categories.map(c=>[c,c])],settings.category);
  const shape=JSON.stringify(view.groups.map(([title,items])=>[title,items.map(i=>[i.id,i.name])]));
  const rebuild=stockShape!==shape;
  const previous=stockRows;
  const compact=view.groups.length<=4||display.prefs.byColor;
  if(rebuild)stockRows=new Map();
  const groups=[];
  for(const [title,rows] of view.groups){
    if(rebuild){
      const group=node('section','group');
      // 少数分组直接并排，数量悬殊时让大组利用整行，尤其是未标色的长列表。
      group.classList.toggle('wide',compact&&(view.groups.length===1||rows.length>12&&rows.length*2>view.count));
      const h=node('h3');
      if(display.prefs.byColor)h.dataset.mark=title;
      h.append(icon(display.prefs.byColor?'layers':groupIcon(title)),node('span','',display.groupName(title)),node('small','',rows.length));
      group.append(h);
      groups.push(group);
      for(const item of rows){
        // 排序改变时移动已有行，只有新材料和改名的条目需要新建按钮。
        let row=previous.get(item.id);
        if(!row||row.firstElementChild.textContent!==item.name){
          row=node('button','item');
          row.type='button';
          row.onclick=()=>monitor.open(world,field,item.id);
          row.append(node('span','',item.name),node('strong'));
        }
        group.append(display.rowFor(item,row));
        stockRows.set(item.id,row);
      }
    }
    for(const item of rows){
      const row=stockRows.get(item.id);
      const amount=item[field];
      const [n,u]=item.unit==='kg'&&amount>=1000?[amount/1000,'吨']:[amount,item.unit==='kcal'?'千卡':item.unit];
      metric(row.lastElementChild,number(n),u);
      const unit=item.unit==='kcal'?'千卡':item.unit;
      row.title=item.name+' · 可用 '+number(item.amount)+' '+unit+' · 总量 '+number(item.total)+' '+unit+'。点击设置监控';
      row.classList.toggle('depleted',amount===0);
    }
  }
  if(rebuild){
    $('inventory').classList.toggle('compact-groups',compact);
    $('inventory').replaceChildren(...groups);
    stockShape=shape;
  }
  $('stock-empty').hidden=view.count>0;
  const unstaffed=location?.hasCrew===false&&field==='amount';
  $('stock-empty').textContent=!view.loaded?'库存未知，等待游戏清点':unstaffed&&!display.prefs.zeros?'这里没有复制人，可用量为 0。切换到「总量」查看存货。':settings.search||settings.category||settings.color?'没有符合筛选条件的物品':'这个地点暂无库存';
  $('stock-count').textContent=view.loaded?view.count+' 种':'未知';
  const notes=[];
  if(recount>0)notes.push('读档清点中，库存和储备为初值。再运行 '+recount+' 游戏秒后开始监控。');
  if(!view.fresh&&view.loaded)notes.push('暂时无法更新，显示上次读数 · '+gameTime(view.sampleSeconds));
  if(unstaffed&&view.count)notes.push('该地点没有复制人，材料可用量为 0。');
  $('stock-note').hidden=!notes.length;
  $('stock-note').textContent=notes.join('　');
  $('scope-info').textContent=view.groups.length+(display.prefs.byColor?' 个颜色分组':' 个分类')+' · '+(field==='amount'?'已扣除预留物资':'含预留物资')+' · 圆点标色，点击物品设监控';
}
function people(){
  const key=JSON.stringify([crewFilter,snapshot.crew,snapshot.worlds.map(w=>[w.id,w.name,w.isModuleInterior])]);
  if(seenPeople===key)return;
  seenPeople=key;
  const matching=display.crew(crewFilter?snapshot.crew.filter(m=>m[crewFilter]):snapshot.crew);
  for(const status of ['idle','trapped']){
    const button=$('filter-'+status);
    button.disabled=false;
    button.setAttribute('aria-pressed',String(crewFilter===status));
    button.querySelector('small').textContent=crewFilter===status?'显示全部':'查看名单';
  }
  const locations=new Map(snapshot.worlds.map(w=>[w.id,{...w,people:[]}]));
  for(const m of matching){
    if(!locations.has(m.world))locations.set(m.world,{id:m.world,name:'地点待确认',people:[]});
    locations.get(m.world).people.push(m);
  }
  const groups=[];
  const combined=display.prefs.combined;
  for(const w of combined?[{people:matching}]:locations.values()){
    if(crewFilter&&!w.people.length)continue;
    const group=node('section','location');
    if(!combined){
      const heading=node('h3');
      heading.append(icon(w.isModuleInterior?'rocket':'planet'),node('span','',locationName(w)),node('small','',w.people.length+' 人'));
      group.append(heading);
    }
    for(const m of w.people){
      const row=node('div','person');
      const status=node('span','state',m.status);
      status.classList.toggle('idle',m.idle);
      status.classList.toggle('alert',crewAlert(m));
      const name=node('strong','',m.name);
      name.title=m.name;
      const task=m.action+(m.target&&m.target!==m.action?' · '+m.target:'');
      const what=node('span','action',task);
      what.title=task;
      const stateText=m.bionic?'电量 '+(m.batteryPercent==null?'—':Math.round(m.batteryPercent)+'%'):'压力 '+(m.stressPercent==null?'—':Math.round(m.stressPercent)+'%');
      const detail=node('small','detail',stateText);
      if(combined){
        const identity=node('div','identity');
        identity.append(name,node('small','',locationName(locations.get(m.world))));
        row.append(identity);
      }else row.append(name);
      row.append(what,detail,status);
      group.append(row);
    }
    groups.push(group);
  }
  const rockets=snapshot.worlds.filter(w=>w.isModuleInterior).length;
  $('locations').textContent=(snapshot.worlds.length-rockets)+' 颗星球 · '+rockets+' 艘火箭';
  const label=crewFilter==='idle'?'空闲':'受困';
  $('locations').hidden=!!crewFilter;
  $('clear-people').hidden=!crewFilter;
  $('people-label').textContent=crewFilter?label+'的复制人':'复制人分布';
  $('crew-count').textContent=matching.length+' 人';
  $('crew-empty').textContent=crewFilter?'当前没有'+label+'的复制人':'暂无地点数据';
  $('crew-empty').hidden=groups.length>0;
  $('roster').replaceChildren(...groups);
}

function displayTime(parent,row){
  const values=shares(row);
  if(!values){parent.replaceChildren(node('small','muted','该周期没有时间明细'));return;}
  const bar=node('div','bar');
  const legend=node('div','legend');
  values.forEach((percent,i)=>{
    const slice=node('span','slice type'+i);
    slice.style.width=percent+'%';
    const label=node('div','type'+i);
    label.title=number(row[timeFields[i]])+' 秒';
    label.append(node('small','',timeLabels[i]),node('strong','',percent.toFixed(1)+'%'));
    legend.append(label);
    bar.append(slice);
  });
  parent.replaceChildren(bar,legend);
}
function detail(){
  const row=history?.report;
  if(!row)return;
  $('time-title').textContent='第 '+row.cycle+' 周期 · 时间分配';
  const entries=row.crew.map(m=>{
    const entry=node('section','time-person');
    const name=node('h3','',m.name);
    const graph=node('div');
    displayTime(graph,m);
    entry.append(name,graph);
    return entry;
  });
  $('time-detail').replaceChildren(...entries);
}
function showReport(){
  const {cycles,report}=history;
  $('report-warning').hidden=true;
  const i=cycles.indexOf(report?.cycle);
  setOptions($('day'),cycles.length?cycles.map((day,index)=>[String(day),'第 '+day+' 周期'+(index?'':' · 最近')]):[['','上一周期']],String(report?.cycle));
  $('day').disabled=cycles.length<2;
  $('older').disabled=i<0||i>=cycles.length-1;
  $('newer').disabled=i<1;
  $('report').hidden=!report;
  $('report-empty').hidden=!!report;
  if(!report){
    $('report-empty').textContent=cycles.length?'游戏没有保留该周期的明细。':'还没有已完成的周期报告。';
    return;
  }
  calories($('produced-food'),report.foodProducedKcal);
  calories($('used-food'),report.foodConsumedKcal);
  energy($('produced-power'),report.powerProducedJ);
  energy($('used-power'),report.powerConsumedJ);
  energy($('wasted-power'),report.powerWastedJ);
  displayTime($('distribution'),report);
  $('show-time').disabled=!report.crew?.length;
  if($('time-dialog').open)detail();
}
async function get(suffix=''){
  const response=await fetch(api+suffix,{cache:'no-store',signal:AbortSignal.timeout(8500)});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'暂时无法读取数据');
  return data;
}
async function loadHistory(day='latest'){
  if(!snapshot)return;
  const key=snapshot.session+'/'+snapshot.cycle;
  if(reportPending===key)return;
  const id=++reportId;
  reportPending=key;
  for(const control of ['older','newer','day'])$(control).disabled=true;
  try{
    const result=await get('?'+new URLSearchParams({session:snapshot.session,report:day}));
    if(reportId!==id||result.session!==snapshot?.session||result.cycle!==snapshot?.cycle)return;
    history=result;
    reportKey=key;
    showReport();
  }catch{
    if(reportId!==id)return;
    if(history){
      showReport();
      $('report-warning').textContent='切换失败，仍显示原来的报告。';
      $('report-warning').hidden=false;
    }
    else{
      $('report-empty').hidden=false;
      $('report-empty').textContent='报告暂不可用，请稍后刷新。';
    }
    reportKey='';
  }finally{
    if(reportId===id)reportPending='';
  }
}
function resetHistory(){
  ++reportId;reportPending='';reportKey='';history=null;
  $('time-dialog').close();
  $('time-detail').replaceChildren();
  $('day').replaceChildren(new Option('上一周期',''));
  delete $('day').dataset.list;
  for(const control of ['older','newer','day'])$(control).disabled=true;
  $('report').hidden=true;
  $('report-warning').hidden=true;
  $('report-empty').hidden=false;
  $('report-empty').textContent='等待已完成的周期';
}
function resetFilters(){
  $('category').value='';$('search').value='';$('color-filter').value='';
  document.querySelector('.stock-scroll').scrollTop=0;
}
function render(data){
  const changed=snapshot?.session!==data.session;
  if(changed){
    world='';
    delete $('world-tabs').dataset.list;
    resetFilters();
    crewFilter='';
    document.querySelector('.people-scroll').scrollTop=0;
    seenStock='';seenPeople='';
  }
  // 跟随上一周期，正在阅读旧报告时则保持选择。
  const previous=!changed&&history?.report?.cycle!==history?.cycles[0]?history?.report?.cycle:null;
  if(changed||snapshot.cycle!==data.cycle)resetHistory();
  snapshot=data;
  monitor.update(data);
  display.update(data);
  planets();
  summary();
  inventory();
  people();
  if(reportKey!==data.session+'/'+data.cycle)void loadHistory(previous??'latest');
}

let busy=false,timer=0,errors=0;
function schedule(){
  clearTimeout(timer);
  const seconds=Number($('interval').value);
  if(seconds&&!document.hidden)timer=setTimeout(refresh,1000*Math.max(seconds,Math.min(errors*3,15)));
}
async function refresh(){
  if(busy||document.hidden)return;
  busy=true;
  clearTimeout(timer);
  $('refresh').disabled=true;
  try{
    const data=await get();
    if(document.hidden)return;
    render(data);
    errors=0;
    $('connection').dataset.state='ok';
    $('connection').textContent='更新于 '+new Date().toLocaleTimeString('zh-CN',{hour12:false});
    $('warning').hidden=true;
  }catch(e){
    errors++;
    monitor.offline();
    $('connection').dataset.state='offline';
    $('connection').textContent='未连接';
    $('warning').hidden=false;
    const message=e instanceof Error&&!['TypeError','TimeoutError','SyntaxError'].includes(e.name)?e.message:'暂时无法连接助手服务，请确认本地服务已启动。';
    $('warning').textContent=message+(snapshot?' 下方保留上次读数 · '+gameTime(snapshot.timeSeconds)+'。':'');
  }finally{
    busy=false;
    $('refresh').disabled=false;
    schedule();
  }
}
function filter(){
  document.querySelector('.stock-scroll').scrollTop=0;
  inventory();
}
for(const id of ['category','color-filter'])$(id).addEventListener('change',filter);
$('open-monitor').onclick=()=>monitor.open(world,field);
$('search').addEventListener('input',filter);
$('clear').onclick=()=>{resetFilters();inventory();};
function filterPeople(status){
  if(!snapshot)return;
  crewFilter=crewFilter===status?'':status;
  const list=document.querySelector('.people-scroll');
  list.scrollTop=0;
  people();
  if(list.getBoundingClientRect().top>=innerHeight-70)$('people-title').scrollIntoView({block:'start'});
}
$('clear-people').onclick=()=>filterPeople('');
for(const status of ['idle','trapped'])$('filter-'+status).onclick=()=>filterPeople(status);
for(const id of ['available','total'])$(id).onclick=()=>{
  field=id==='available'?'amount':'total';
  for(const k of ['available','total'])$(k).setAttribute('aria-pressed',String(k===id));
  inventory();
};
$('day').onchange=()=>loadHistory($('day').value);
function turn(delta){
  const index=history.cycles.indexOf(history.report.cycle);
  const cycle=history.cycles[index+delta];
  if(cycle)void loadHistory(cycle);
}
$('older').onclick=()=>turn(1);
$('newer').onclick=()=>turn(-1);
$('show-time').onclick=()=>{detail();$('time-dialog').showModal();};
$('close-time').onclick=()=>$('time-dialog').close();
$('refresh').onclick=refresh;
$('interval').onchange=schedule;
document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(!document.hidden&&Number($('interval').value))void refresh();
});
window.addEventListener('pagehide',()=>clearTimeout(timer));
window.addEventListener('pageshow',e=>{if(e.persisted)void refresh();});
void refresh();
