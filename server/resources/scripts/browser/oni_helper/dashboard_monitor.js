import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';
import { gameTime, reading } from '../../common/oni_helper/oni_dashboard.js';

const labels={amount:'可用量',total:'总量',foodKcal:'食物储备',batteryJ:'仿生备用电量'};
const units={
  kg:[[1,'kg'],[1000,'吨']],kcal:[[1,'千卡'],[10000,'万千卡']],
  '件':[[1,'件']],J:[[1,'J'],[1000,'kJ'],[1000000,'MJ']],
};

// 页面只配置提醒，不依据缓存或浏览器计时器控制游戏。
export function createMonitor({$,node,number,locationName,setOptions,refresh}){
  const dialog=$('monitor-dialog'),form=$('rule-form'),item=$('rule-item'),metric=$('rule-metric');
  const planet=$('rule-world'),unit=$('threshold-unit'),threshold=$('threshold');
  let data,online=false,pending=false,editing='',removing='',catalogKey='',listKey='',formRevision=0;
  let items=new Map(),names=new Map();
  function say(text,planning=false){
    const el=$(planning?'planning-error':'rule-error');
    el.hidden=!text;
    el.textContent=text||'';
  }
  function ready(){
    const disabled=!data?.monitor||!online||pending;
    $('open-monitor').disabled=disabled;
    $('planning').disabled=disabled;
    $('rule-fields').disabled=disabled;
    $('rules').inert=disabled;
    if(!pending)$('planning').checked=!!data?.monitor?.planning;
    $('open-monitor').title=data&&!data.monitor?'请安装 0.55.0 或更新版本的助手 MOD':'设置暂停与弹窗条件';
    const count=data?.monitor?.rules.filter(r=>r.enabled).length??0;
    $('rule-count').textContent=count;
    $('rule-count').hidden=!count;
  }
  function world(id){return data.worlds.find(w=>String(w.id)===String(id));}
  function material(){return ['amount','total'].includes(metric.value);}
  function itemInfo(){return names.get(item.value.trim())??items.get(item.value.trim());}
  function scales(key,entry){
    const u=key==='batteryJ'?'J':key==='foodKcal'?'kcal':entry?.unit;
    return units[u]??[[1,'—']];
  }
  function display(value,choices){
    if(!Number.isFinite(value))return '未知';
    const [size,label]=choices.findLast(([scale])=>value>=scale)??choices[0];
    return number(value/size)+' '+label;
  }
  function preview(){
    const entry=itemInfo(),w=world(planet.value);
    $('item-field').hidden=!material();
    item.required=material();
    const choices=scales(metric.value,entry);
    setOptions(unit,choices,unit.value);
    const sample=reading(w,metric.value,entry?.id);
    const value=display(sample.value,choices);
    $('rule-value').textContent=material()&&!entry?'请选择已发现的物品':
      (sample.stale?'上次 '+gameTime(sample.seconds)+' · ':data.monitor.recountSeconds>0?'清点中 · ':'当前 ')+value+
      (w?.hasCrew===false&&metric.value==='amount'?' · 无人驻留':'');
  }
  function syncOptions(){
    setOptions(planet,data.worlds.map(w=>[String(w.id),locationName(w)]),planet.value);
    const key=JSON.stringify(data.catalog);
    if(catalogKey===key)return;
    catalogKey=key;
    items=new Map();
    names=new Map();
    const counts=new Map();
    for(const entry of data.catalog)counts.set(entry.name,(counts.get(entry.name)??0)+1);
    const options=[];
    for(const entry of [...data.catalog].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))){
      const caption=counts.get(entry.name)>1?entry.name+' · '+entry.id:entry.name;
      const row={...entry,caption};
      items.set(entry.id,row);
      names.set(caption,row);
      const option=node('option');
      option.value=caption;
      option.label=entry.category+' · '+entry.id;
      options.push(option);
    }
    $('rule-catalog').replaceChildren(...options);
  }
  function configure(rule){
    editing=rule.id??'';
    removing='';
    formRevision=data.monitor.revision;
    planet.value=String(rule.world);
    metric.value=rule.metric;
    item.value=items.get(rule.item)?.caption??'';
    $('comparison').value=rule.comparison??'lt';
    unit.value='1';
    threshold.value=rule.threshold??'';
    $('save-rule').textContent=editing?'保存修改':'添加监控';
    $('cancel-edit').hidden=!editing;
    say('');
    preview();
  }
  function action(label,handler,cls=''){
    const el=node('button',cls,label);
    el.type='button';
    el.onclick=handler;
    return el;
  }
  function list(){
    const {rules,lastReport,lastSeconds,recountSeconds}=data.monitor;
    const key=JSON.stringify([rules,removing,lastReport,lastSeconds,recountSeconds,data.worlds.map(w=>[w.id,w.name])]);
    if(listKey===key)return;
    listKey=key;
    $('recent-alert').hidden=!lastReport;
    $('recent-alert').textContent=lastReport?'上次预警 · '+gameTime(lastSeconds)+'\n'+lastReport:'';
    $('rules-total').textContent=rules.length+' 条';
    const rows=rules.map(rule=>{
      const row=node('section','rule');
      const w=world(rule.world),entry=items.get(rule.item);
      const choices=scales(rule.metric,entry),caption=(entry?.name??rule.item??'')+labels[rule.metric];
      const detail=node('div','rule-detail');
      const exact=rule.threshold.toLocaleString('zh-CN',{maximumSignificantDigits:15})+' '+choices[0][1];
      const summary=choices.findLast(([scale])=>rule.threshold>=scale);
      const shown=summary&&summary[0]>1&&Number.isInteger(rule.threshold/summary[0]*1000)
        ?(rule.threshold/summary[0]).toLocaleString('zh-CN',{maximumFractionDigits:3})+' '+summary[1]:exact;
      const text=(w?locationName(w):'地点已不可用')+' · '+caption+' '+(rule.comparison==='lt'?'低于 ':'超过 ')+shown;
      detail.append(node('strong','',text));
      detail.title=exact;
      const state=!rule.enabled?'已停用':recountSeconds>0?'读档清点中，还需运行 '+recountSeconds+' 游戏秒':
        !rule.known?'等待有效读数':rule.latched?'已触发，等待恢复':'监控中';
      const status=node('small',rule.enabled&&rule.latched?'fired':'',state);
      if(Number.isFinite(rule.value))status.append(' · '+(rule.known?'当前 ':gameTime(rule.sampleSeconds)+' ')+display(rule.value,choices));
      detail.append(status);
      const controls=node('div','rule-controls');
      const button=action('编辑',()=>{
        configure(rule);
        list();
        form.scrollIntoView({block:'nearest'});
        threshold.focus();
      });
      if(!w)button.disabled=true;
      controls.append(button,action(rule.enabled?'停用':'启用',()=>change({op:'enabled',id:rule.id,enabled:!rule.enabled})));
      if(removing===rule.id){
        controls.append(action('确认删除',()=>change({op:'remove',id:rule.id}),'danger'),
          action('取消',()=>{removing='';list();}));
      }else controls.append(action('删除',()=>{removing=rule.id;list();},'danger'));
      row.append(detail,controls);
      return row;
    });
    $('rules').replaceChildren(...(rows.length?rows:[node('p','empty','还没有监控。也可以直接点击库存中的物品添加。')]));
  }
  async function change(fields){
    if(!data?.monitor||!online||pending)return;
    const {session,monitor}=data;
    const planning=fields.op==='planning';
    say('',planning);
    pending=true;
    ready();
    try{
      const response=await fetch(ONI_API.root+ONI_API.stockMonitor,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({session,revision:fields.op==='set'?formRevision:monitor.revision,...fields}),
        signal:AbortSignal.timeout(8500),
      });
      const reply=await response.json();
      if(data.session!==session)return;
      if(!response.ok||reply.session!==session||!reply.monitor)throw new Error(reply.error||'游戏未确认，请刷新后核对。');
      data.monitor=reply.monitor;
      removing='';
      if(!planning){
        configure({world:planet.value,metric:metric.value,item:itemInfo()?.id});
        list();
      }
    }catch(error){
      if(data.session===session)say(error?.name==='Error'?error.message:'连接中断，请重新核对游戏里的设置。',planning);
    }finally{
      pending=false;
      ready();
      void refresh();
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(!world(planet.value))return say('请选择监控地点。');
    const entry=itemInfo();
    if(material()&&!entry)return say('请选择列表中的物品，或输入完整物品 ID。');
    const limit=Number(threshold.value)*Number(unit.value);
    if(threshold.value===''||!Number.isFinite(limit)||limit<0||limit>1e15)return say('请输入有效的非负阈值。');
    if($('comparison').value==='lt'&&limit===0)return say('库存不会低于 0，请输入大于 0 的阈值。');
    void change({op:'set',...(editing?{id:editing}:{}),world:Number(planet.value),metric:metric.value,
      ...(material()?{item:entry.id}:{}),comparison:$('comparison').value,threshold:limit});
  };
  for(const el of [planet,item,metric])el.addEventListener('input',()=>{say('');preview();});
  $('planning').onchange=()=>change({op:'planning',enabled:$('planning').checked});
  $('cancel-edit').onclick=()=>configure({world:planet.value,metric:metric.value,item:itemInfo()?.id});
  $('close-monitor').onclick=()=>dialog.close();
  return {
    open(id,key,materialId){
      if(!data?.monitor||!online||pending)return;
      syncOptions();
      configure({world:id,metric:key,item:materialId});
      list();
      dialog.showModal();
      dialog.querySelector('.monitor-content').scrollTop=0;
      (materialId?threshold:item).focus();
    },
    update(snapshot){
      if(!online)say('');
      if(data?.session!==snapshot.session){
        dialog.close();
        say('',true);
        listKey=catalogKey='';
      }
      if(data?.session===snapshot.session && data?.monitor?.revision>snapshot.monitor?.revision)
        snapshot.monitor=data.monitor;
      data=snapshot;
      online=true;
      ready();
      if(dialog.open&&data.monitor){
        if(!world(planet.value))return dialog.close();
        if(formRevision!==data.monitor.revision){
          configure({world:planet.value,metric:metric.value,item:itemInfo()?.id});
          say('规则已更新，请核对后再编辑。');
        }
        syncOptions();
        preview();
        list();
      }
    },
    offline(){
      online=false;
      ready();
      if(dialog.open)say('已断开连接，等待重新读取游戏数据。');
    },
  };
}
