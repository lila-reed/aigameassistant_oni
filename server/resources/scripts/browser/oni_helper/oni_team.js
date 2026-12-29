import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const get=id=>document.getElementById('team-'+id);
const hints={
  off:'主助手仍可检索摘要和选读小节。关闭后不会发起新的委派。',
  advisor:'适合需要跨章节核对机制的长任务。顾问查资料并交回短结论和出处。',
  team:'主助手按需创建文档顾问、专项专员、工程负责人、阶段规划员或独立审查员。简单问题可自行处理。',
  lead:'长对话或多项工程中，主助手优先把独立查证分给子助手，自己综合取舍。通常能少占主对话，但可能会增加总用量。',
};
const names={off:'关闭',advisor:'文档顾问',team:'按任务分工',lead:'主助手统筹'};
const roles={consultant:'文档顾问',worker:'专项专员',engineer:'工程负责人',planner:'阶段规划员',reviewer:'独立审查员'};
const states={done:'完成',failed:'失败',timeout:'超时',cancelled:'取消'};
const choices=n=>Array.from({length:n},(_,i)=>new Option((i+1)+' 项',String(i+1)));

/** 不跟随主模型，不帮用户挑选付费渠道。只有保存成功后才变更折叠栏摘要。 */
export function setupTeam(api) {
  const fields=get('fields'),mode=get('mode'),model=get('model'),jobs=get('jobs'),parallel=get('parallel');
  const save=document.getElementById('save-team');
  let saved,models=[],busy=false;
  jobs.replaceChildren(...choices(6));

  function note(message,state='') {
    get('note').textContent=message;
    get('note').dataset.state=state;
  }
  function limits(count) {
    const max=Math.min(3,Number(jobs.value));
    parallel.replaceChildren(...choices(max));
    parallel.value=String(Math.min(max,Number(count)||1));
  }
  function draft() {
    return {mode:mode.value,model:model.value,maxJobs:Number(jobs.value),parallel:Number(parallel.value)};
  }
  function render() {
    const value=draft(),off=value.mode==='off';
    get('hint').textContent=hints[value.mode];
    get('config').hidden=off;
    const selected=models.find(m=>m.id===value.model);
    const charge=selected?.credentialType==='subscription'?'订阅账户':selected?.credentialType==='api'?'API 密钥':'所选配置';
    get('charge').textContent=selected?charge+' · '+selected.label:'';
    get('charge').dataset.source=selected?.credentialType??'';
    parallel.disabled=value.maxJobs===1;
    const missing=!off&&!value.model;
    const dirty=Object.entries(value).some(([key,v])=>saved?.[key]!==v);
    save.disabled=busy||missing||!dirty;
    if (missing) {
      note(!models.length?'请先在系统设置中添加可用模型，刷新后再选择。':
        saved?.model&&!models.some(m=>m.id===saved.model)?'原模型已不可用，请重新选择或关闭分工。':'请明确选择子助手使用的供应商和模型。','error');
    } else note(dirty?'更改尚未保存。':'');
  }
  function present(settings) {
    saved=settings;
    mode.value=saved.mode;
    model.value=models.some(m=>m.id===saved.model)?saved.model:'';
    jobs.value=String(saved.maxJobs);
    limits(saved.parallel);
    const enabled=saved.mode!=='off';
    get('summary').textContent=names[saved.mode]+(enabled?
      (model.value?' · 每轮最多 '+saved.maxJobs+' 项 · '+(saved.parallel>1?saved.parallel+' 项并行':'串行'):' · 模型不可用'):'');
    render();
  }
  fields.onchange=event=>{
    if(event.target===jobs)limits(parallel.value);
    render();
  };
  save.onclick=async()=>{
    if(busy||save.disabled)return;
    fields.disabled=busy=true;
    note('正在保存…');
    try {
      const result=await api(ONI_API.team,draft());
      busy=false;
      present(result.team);
      note('已保存，下轮生效。','saved');
    } catch(error) {
      note('保存失败。'+error.message,'error');
    } finally {
      fields.disabled=busy=false;
    }
  };
  return {
    documents(allowed) { get('permission').hidden=allowed!==false; },
    async load(available) {
      if(busy)return;
      fields.disabled=busy=true;
      try{
        const result=await api(ONI_API.team);
        models=available;
        model.replaceChildren(new Option('请选择供应商与模型',''),...models.map(m=>{
          const prefix=m.credentialType==='subscription'?'订阅 · ':m.credentialType==='api'?'API · ':'';
          return new Option(prefix+m.label,m.id);
        }));
        fields.disabled=busy=false;
        present(result.team);
      }catch(error){
        busy=false;
        fields.disabled=true;
        get('summary').textContent='未能加载';
        note('无法读取分工设置，请刷新连接。'+error.message,'error');
      }
    },
  };
}

export function showTeamUsage(usage) {
  const list=usage?.jobs;
  get('usage').hidden=!list?.length;
  if(!list?.length)return;
  const sum=key=>list.every(job=>Number.isFinite(job[key]))?list.reduce((n,job)=>n+job[key],0):'—';
  get('cost').textContent='子助手 '+list.length+' 项 · '+sum('calls')+' 次调用 · Token 输入 '+sum('input')+
    '（含缓存 '+sum('cached')+'） / 输出 '+sum('output');
  get('breakdown').replaceChildren(...[...list].sort((a,b)=>a.id-b.id).map(job=>{
    const item=document.createElement('li');
    item.textContent=(roles[job.role]??job.role)+' · '+(states[job.status]??job.status)+' · '+(job.elapsedMs/1000).toFixed(1)+
      ' 秒 · 输入 '+(job.input??'—')+' / 输出 '+(job.output??'—')+(job.via?.length?' · 引用报告 #'+job.via.join('、#'):'')+
      ' · 读 '+job.sections+' 节 · 复用小节 '+job.reused+' 次 · 复查 '+job.repeated+' 次';
    return item;
  }));
}
