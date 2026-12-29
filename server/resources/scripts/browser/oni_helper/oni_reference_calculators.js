import { sweepEditor } from './oni_reference_sweep_view.js';
import { skillEditor,skillGoal } from './oni_reference_skills.js';
import { researchEditor } from './oni_reference_research.js';
import { supportLabel } from '../../common/oni_helper/oni_reference_site.js';
import { transferEditor,fromTransfer } from './oni_reference_transfers.js';
import { climateEditor } from './oni_reference_climate.js';
import { fieldChoices,runCalculator,sampleInputs } from '../../common/oni_helper/oni_reference_models.js';
import { exampleLine,canBalance } from '../../common/oni_helper/oni_reference_flow.js';
import { fmt,celsius } from '../../common/oni_helper/oni_reference_values.js';
import { articleHeading,links,sources } from './oni_reference_article.js';
import { el,anchor,button,icon,select,numeric,checkbox,field,thumb,urlFor,say,copy,getKey,setKey,sectionTitle } from './oni_reference_ui.js';
import { balanceExample,productionEditor } from './oni_reference_production.js';
import { renderAnswer } from './oni_reference_results.js';

function rocketPreset(ref,id) {
  const engine=ref.raw.rocket.get(id);
  const modules=[id];
  let fuel=engine.physicalFuelCapacityKg??engine.physicalParticleCapacity;
  if (!fuel) {
    modules.push('LiquidFuelTankCluster');
    fuel=ref.raw.rocket.get('LiquidFuelTankCluster').physicalFuelCapacityKg;
  }
  if (engine.engine.requiresOxidizer) modules.push('SmallOxidizerTank');
  modules.push('HabitatModuleSmall');
  return {modules,fuel,oxidizer:engine.engine.requiresOxidizer?'OxyRock':'none',
    oxidizerKg:engine.engine.requiresOxidizer?fuel/engine.engine.oxidizerEfficiencies.OxyRock:0,piloting:0,dataBanks:0};
}
function addModule(ref,input,id) {
  const row=ref.raw.rocket.get(id);
  if (row.topOnly) input.modules[input.modules.length-1]=id;
  else input.modules.splice(-1,0,id);
}
function rocketEditor(ref,input,rebuild,replace) {
  const engines=ref.data.rockets.filter(v=>v.engine?.mainEngine);
  const stack=el('div','stack-view');
  const engine=engines.find(t=>input.modules.includes(t.id));
  const height=input.modules.reduce((a,k)=>a+ref.raw.rocket.get(k).heightCells,0);
  const heading=el('div','stack-heading',el('strong','','从顶部往下排列'),
    el('span','',height+' / '+fmt(engine?.engine.maxHeight)+' 格'));
  const preset=select('选择引擎示例',[['','按引擎重建示例…'],...engines.map(t=>[t.id,t.name])],'',
    key=>{if(key) replace(rocketPreset(ref,key));});
  stack.append(preset,heading);
  for (let i=input.modules.length-1;i>=0;i--) {
    const key=input.modules[i], row=ref.raw.rocket.get(key),t=ref.byId.get('rocket:'+key);
    const shift=(by)=>{
      const action=button('icon-only',(by>0?'上移':'下移')+'模块 '+(i+1),()=>{
        const j=i+by;
        [input.modules[i],input.modules[j]]=[input.modules[j],input.modules[i]];
        rebuild();
      },icon(by>0?'up':'down',14));
      action.disabled=i+by<0 || i+by>=input.modules.length;
      return action;
    };
    const remove=button('icon-only','移除模块 '+(i+1),()=>{input.modules.splice(i,1);rebuild();},icon('cross',16));
    remove.disabled=input.modules.length<2;
    const choice=select('模块 '+(i+1),ref.data.rockets.map(v=>[v.id,v.name]),key,id=>{input.modules[i]=id;rebuild();});
    const rank=el('span','',row.heightCells+' 格 · 负担 '+fmt(row.performance.burden));
    const part=el('div','rocket-part',anchor(urlFor(t.id),'',thumb(ref,t)),el('div','part-meta',choice,rank),
      el('div','stack-actions',shift(1),shift(-1),remove));
    part.dataset.module=key;
    stack.append(part);
  }
  const more=select('插入模块',[['','添加模块…'],...ref.data.rockets.filter(t=>!t.engine).map(t=>[t.id,t.name])],
    '',id=>{
      if (!id) return;
      if (input.modules.length>=32) return say('模块数达到上限');
      addModule(ref,input,id);
      rebuild();
    });
  stack.append(more,el('small','muted','普通模块插在顶层下方，前锥替换顶层。切换引擎示例会重置装配和装载量。'));
  return stack;
}
function geyserSample(r,input) {
  const mean=(a,b)=>(a+b)/2;
  input.periodSeconds=mean(r.minIterationSeconds,r.maxIterationSeconds);
  const fraction=mean(r.minEruptionFraction,r.maxEruptionFraction);
  input.eruptSeconds=input.periodSeconds*fraction;
  input.yearCycles=mean(r.minYearSeconds,r.maxYearSeconds)/600;
  input.activeCycles=input.yearCycles*mean(r.minActiveFraction,r.maxActiveFraction);
  input.rateKgPerS=mean(r.minActiveAverageKgPerSecond,r.maxActiveAverageKgPerSecond)/fraction;
  input.layers=Math.min(input.layers,r.tuning?.maxLayers??0);
}
function resetCells(ref,input) {
  const r=ref.raw.plant.get(input.plant),e=r.pressure.elements?.find(k=>ref.raw.element.has(k))??'Oxygen';
  const material=ref.raw.element.get(e);
  input.cells=r.pressure.cellOffsets.map(()=>({element:e,kg:material?.state==='liquid' ?
    (material.defaultMassKg||1) : Math.max(1,r.pressure.warningLowKg??0)}));
  const {warningLow,warningHigh,lethalLow,lethalHigh}=r.temperatureK??{};
  if (Number.isFinite(warningLow) && Number.isFinite(warningHigh))
    input.plantC=celsius((Math.max(warningLow,lethalLow??warningLow)+Math.min(warningHigh,lethalHigh??warningHigh))/2);
  else delete input.plantC;
  input.support='unchecked';
  for (const field of ['priorKg','priorSafe','steps','lux','radiation']) delete input[field];
}
function plantEditor(ref,input,change,rebuild) {
  const {pressure:p,site}=ref.raw.plant.get(input.plant);
  const allowed=new Set(p.elements);
  const choices=ref.data.elements.map(t=>[t.id,t.name+(allowed.has(t.id)?' · 允许':''),
    allowed.has(t.id)?0:t.state==='gas'?1:t.state==='liquid'?2:3]).sort((a,b)=>a[2]-b[2]).map(([id,n])=>[id,n]);
  const group=el('div','cell-inputs',
    el('small','muted','支撑要求 · '+supportLabel(site)),
    el('small','muted','填每格实际质量。1 g = 0.001 kg。换植物会按占格重建示例并清空历史。'));
  if (input.plant==='CarrotPlant') {
    const example=(label,trace,priorKg,steps=2,below=false)=>button('chip',label,()=>{
      const oxygen={element:'Oxygen',kg:0.2};
      input.cells=below?[{...trace},oxygen]:[oxygen,{...trace}];
      input.priorKg=priorKg;
      input.steps=steps;
      delete input.priorSafe;
      rebuild();
    });
    group.append(el('div','example-strip',
      example('1 g 天然气',{element:'Methane',kg:0.001},0.2),
      example('1 g 污染氧',{element:'ContaminatedOxygen',kg:0.001},0.2),
      example('恢复供氧',{element:'Oxygen',kg:0.2},0.1005)),
      el('small','muted','以上对照按两次采样推算。切换示例会重置两格介质与历史参数，保留本体温度等输入。'),
      el('div','example-strip',
        example('下格 1 g 二氧化碳',{element:'CarbonDioxide',kg:0.001},1,10,true),
        example('上格 1 g 氢气',{element:'Hydrogen',kg:0.001},1,10)),
      el('small','muted','沙盒对照 · 另一格为 200 g 氧。两组均从刚种下时读到的 1 kg/格起算，模拟十次采样。次数与游戏秒数分开看。'));
  }
  group.append(el('div','cell-row head',el('span','','偏移'),el('span','','介质'),el('span','','质量 kg')));
  for (const [i,cell] of input.cells.entries()) {
    const {x,y}=p.cellOffsets[i];
    const element=select('格 '+(i+1)+' 元素',choices,cell.element,key=>{
      cell.element=key;
      delete cell.aboveElement;
      if (key==='Vacuum') cell.kg=0;
      rebuild();
    });
    const n=numeric('格 '+(i+1)+' 质量 kg',cell.kg,v=>{cell.kg=v;change();},{min:0});
    n.disabled=cell.element==='Vacuum';
    group.append(el('div','cell-row',el('span','','('+x+', '+y+')'),element,n));
    if (site?.drowning && ref.raw.element.get(cell.element)?.state==='liquid' &&
        !p.cellOffsets.some(v=>v.x===x&&v.y===y+1)) {
      const label='格 '+(i+1)+' 上方元素';
      group.append(field(label+'（可选）',select(label,[['','未知'],...choices],cell.aboveElement,key=>{
        if (key) cell.aboveElement=key; else delete cell.aboveElement;
        change();
      })));
    }
  }
  return group;
}
// 仅保留本标签页内的在编参数。带来源的算例单独保存，刷新不会将未保存的输入写入磁盘。
const drafts=new Map();
function initial(ref,t,params) {
  const input=sampleInputs(t.row),from=ref.byId.get(params.get('from'));
  const uptime=Number(params.get('uptime'));
  if (t.key==='shipping' && fromTransfer(params)) return fromTransfer(params);
  if (t.key==='spom' && params.has('uptime') && Number.isFinite(uptime) && uptime>0 && uptime<=100)
    input.uptimePercent=uptime;
  if (t.key==='balance' && params.has('example')) return balanceExample(Number(params.get('example')));
  if (!from || !from.links.some(link=>link.id===t.id)) return input;
  if (t.key==='skills' && from.kind==='skill') return skillGoal(from.key);
  if (t.key==='research' && (from.kind==='tech' || from.links.some(l=>l.label==='需要科技'))) {
    input.targets=[from.id];
    return input;
  }
  if (t.key==='climate') {
    if (from.kind==='world' && from.row.starts) input.cluster=from.row.starts[0];
    if (from.kind==='cluster') input.cluster=from.key;
    if (['plant','critter'].includes(from.kind)) input.layers=[{id:from.id}];
    return input;
  }
  if (t.key==='balance' && canBalance(ref,from)) return {period:'cycle',lines:[exampleLine(ref,from.id)],targets:[]};
  if (t.key==='rocket' && from.kind==='rocket') {
    if (from.row.engine) return rocketPreset(ref,from.key);
    if (from.key==='HabitatModuleMedium' || from.key==='RoboPilotModule') {
      input.modules.splice(-1,1,from.key,'NoseconeBasic');
      if (from.key==='RoboPilotModule') input.dataBanks=10;
    } else if (!input.modules.includes(from.key)) addModule(ref,input,from.key);
    return input;
  }
  for (const f of t.row.fields) if (f.source===from.kind && fieldChoices(ref,f,input).some(([id])=>id===from.key)) {
    input[f.key]=from.key;
    if (f.source==='critter') input.food=fieldChoices(ref,t.row.fields.find(k=>k.key==='food'),input)[0][0];
    if (f.source==='geyser') geyserSample(from.row,input);
    if (t.key==='atmosphere') resetCells(ref,input);
    if (t.key==='wall') break;
  }
  return input;
}

function controls(ref,t,input,change,rebuild,replace) {
  if (t.key==='sweep') return sweepEditor(input,change);
  if (t.key==='skills') return skillEditor(ref,t.row,input,change,rebuild,replace);
  if (t.key==='research') return researchEditor(ref,input,change,rebuild);
  if (t.key==='shipping') return transferEditor(ref,t.row,input,change,rebuild,replace,()=>sampleInputs(t.row));
  if (t.key==='balance') return productionEditor(ref,input,change,rebuild,replace);
  const box=el('div','input-grid'),spec=t.row;
  for (const f of spec.fields) {
    const v=input[f.key];
    if (t.key==='atmosphere') {
      const row=ref.raw.plant.get(input.plant);
      if ((f.key==='lux' && row.lightThresholdLux==null) ||
          (f.key==='radiation' && row.minRadiation==null && row.maxRadiation==null) ||
          (f.key==='support' && !row.site?.support?.enabled)) continue;
    }
    let control,title=f.label;
    const set=value=>{
      if (value==null) delete input[f.key];
      else input[f.key]=value;
      change();
    };
    if (f.type==='choice') {
      control=select(title,fieldChoices(ref,f,input),v,id=>{
        input[f.key]=id;
        if (f.key==='critter') {
          const food=spec.fields.find(k=>k.key==='food');
          input.food=fieldChoices(ref,food,input)[0]?.[0];
        }
        if (f.key==='plant' && t.key==='atmosphere') resetCells(ref,input);
        if (f.key==='geyser') geyserSample(ref.raw.geyser.get(id),input);
        if (f.key==='front' && id==='Vacuum') input.frontKg=0;
        rebuild();
      });
    } else if (f.type==='boolean') {
      box.append(checkbox(title,v,set));continue;
    } else if (f.type==='layers') {
      box.append(climateEditor(ref,input,change,rebuild));continue;
    } else if (f.type==='cells') {
      box.append(plantEditor(ref,input,change,rebuild));continue;
    } else if (f.type==='modules') {
      box.append(rocketEditor(ref,input,rebuild,replace));continue;
    } else {
      if (t.key==='rocket' && f.key==='fuel') {
        const module=ref.raw.rocket.get(input.modules.find(id=>ref.raw.rocket.get(id)?.engine));
        if (module) title=ref.name(module.engine.fuelTag)+(module.performance.fuelUnit==='kg'?' kg':' · 粒子数');
      }
      control=numeric(title,v,set,f);
      if (f.optional) title+='（可选）';
      if (f.key==='frontKg' && input.front==='Vacuum') control.disabled=true;
    }
    control.dataset.field=f.key;
    control.name=f.key;
    box.append(field(title,control,['recipe','geyser','cluster'].includes(f.key)?'wide':''));
    if (f.key==='geyser') box.append(el('small','wide muted','换泉时会按原生范围中值重建示例。请用未调谐的分析读数替换。'));
  }
  return box;
}

function savedPlans(ref,t,current,replace) {
  const key='plans.'+t.id;
  const wrapper=el('div','plan-tools');
  const saved=getKey(key,[]);
  const list=Array.isArray(saved)?saved.filter(x=>typeof x?.name==='string' && x?.build===ref.data.build).slice(0,20):[];
  function save(){
    const input=current();
    if (!input) return;
    const name=window.prompt('给这组参数起个名字',t.title+' '+(list.length+1))?.trim().slice(0,46);
    if (!name) return;
    const index=list.findIndex(v=>v.name===name);
    if (index>=0) {
      if (!window.confirm('要覆盖同名方案吗？')) return;
      list.splice(index,1);
    }
    if (list.length>=20) return say('本计算器已保存 20 组，请先移除不再使用的方案。');
    list.unshift({name,build:ref.data.build,inputs:structuredClone(input)});
    if (!setKey(key,list)) say('浏览器无法保存，请导出 JSON。');
    else say('已保存在本机浏览器');
    render();
  }
  function restore(plan) {
    try {
      runCalculator(ref,t.id,plan.inputs);
      replace(structuredClone(plan.inputs));
    } catch (e) { say('方案不可用。'+e.message); }
  }
  const exportPlan=()=>{
    const inputs=current();
    if (!inputs) return;
    const json=JSON.stringify({build:ref.data.build,id:t.id,inputs},null,2);
    const url=URL.createObjectURL(new Blob([json],{type:'application/json'}));
    const a=anchor(url,'');a.download='oni_'+t.key+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
  };
  const upload=el('input');upload.type='file';upload.accept='.json';upload.hidden=true;
  upload.onchange=async()=>{
    const file=upload.files?.[0];
    if (!file) return;
    try {
      if (file.size>65536) throw Error('请选择不超过 64 KB 的图鉴方案。');
      const o=JSON.parse(await file.text());
      if (o?.build!==ref.data.build || o?.id!==t.id || !o.inputs) throw Error('请选择同一版本和计算器导出的 JSON。');
      restore(o);
    } catch (e) {say('导入失败。'+e.message);}
    upload.value='';
  };
  const render=()=>{
    const buttons=el('div','example-strip',button('chip','保存方案',save),button('chip','导入 JSON',()=>upload.click()),
      button('chip','导出 JSON',exportPlan),button('chip','复制 MCP 参数',()=>{
        const inputs=current();
        if (!inputs) return;
        const json=JSON.stringify({op:'calculate',id:t.id,inputs});
        if (json.length>8192) return say('已超出单次工具请求限制，请拆分方案或导出 JSON。');
        void copy(json);
      }),upload);
    wrapper.replaceChildren(buttons);
    if (list.length) wrapper.append(el('div','stored-plans',list.map((plan,i)=>
      el('span','stored',button('more',plan.name,()=>restore(plan)),
        button('icon-only','移除方案 '+plan.name,()=>{
          if (!confirm('移除已保存的方案“'+plan.name+'”？')) return;
          list.splice(i,1);setKey(key,list);render();
        },icon('cross',13))))));
  };
  render();
  return wrapper;
}

export function calculator(ref,t,container,params,actions) {
  const start=initial(ref,t,params);
  const route=JSON.stringify([t.id,params.get('from'),params.get('example'),params.get('uptime'),params.get('transfer')]);
  let input=structuredClone(drafts.get(route)??start),valid=false;
  const tip=el('span','muted');
  const remember=()=>{
    drafts.delete(route);
    if (JSON.stringify(input)!==JSON.stringify(start)) {
      drafts.set(route,structuredClone(input));
      if (drafts.size>24) drafts.delete(drafts.keys().next().value);
      tip.textContent='本页已暂存修改，刷新或关闭前请保存。';
    } else if (t.key==='shipping' && params.has('transfer')) {
      tip.textContent=fromTransfer(params)?'已带入生产链供需，请按实际情况连线。':'原生产链未随链接传递，当前展示净水示例。';
    } else tip.textContent='初始参数为示例，修改后自动重算。';
  };
  const spec=t.row;
  const form=el('div','calculator-inputs');
  const answer=el('div','result-body');
  const status=el('span','calc-status','待计算');
  status.setAttribute('role','status');
  const output=el('section','frame result-pane',sectionTitle('计算结果',status),answer);
  const run=()=>{
    remember();
    valid=false;
    try {
      const result=runCalculator(ref,t.id,input);
      renderAnswer(ref,spec,input,result,answer);
      valid=true;
      status.textContent='已更新';
      status.classList.remove('invalid');
    } catch (err) {
      status.textContent='待核对';
      status.classList.add('invalid');
      answer.replaceChildren(el('p','error',err.message),el('p','muted',spec.formula));
    }
  };
  const rebuild=()=>{
    form.replaceChildren(controls(ref,t,input,run,rebuild,replace));
    run();
  };
  function replace(value){input=value;rebuild();}
  const current=()=>{
    run();
    if (valid) return input;
    say('请先核对参数，使计算通过。');
    return null;
  };
  const jump=button('more jump','查看计算结果',()=>output.scrollIntoView({block:'start'}),'查看结果',icon('down',14));
  output.querySelector('.section-title').append(button('more jump','返回输入参数',()=>left.scrollIntoView({block:'start'}),'改参数',icon('up',14)));
  const actionsRow=savedPlans(ref,t,current,replace);
  const reset=button('more','重置示例',()=>replace(structuredClone(start)));
  const left=el('section','frame calc-pane',sectionTitle('输入参数',el('div','example-strip',jump,reset)),form,actionsRow);
  const lead=spec.summary ?? spec.formula;
  const intro=el('div','calc-lead',el('p','',lead),tip);
  const linkList=links(ref,t);
  if (linkList.childElementCount) linkList.classList.add('lower');
  container.append(articleHeading(ref,t,actions),intro,
    el('div','workbench '+(t.key==='balance'?'balance':''),left,output),linkList,sources(ref,t));
  rebuild();
}
