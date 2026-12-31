import { z } from 'zod';

const section = z.enum(['schedule','priorities','medicine','disinfection']);
export const openingMedicine = z.enum(['BasicBooster','BasicRadPill','IntermediateBooster']);
const shifts = z.union([z.literal(4),z.literal(6),z.literal(8)]);
const prefix = z.string().trim().min(1).max(35).regex(/^[^<>\p{Cc}]+$/u);
const blocks = z.int().min(2).max(8);
const layout = {
  shifts, prefix:prefix.default('母星日程表'), firstSleep:z.int().min(0).max(23).default(22),
  sleepBlocks:blocks.default(2), recreationBlocks:blocks.default(2),
};
export const schedulePlan = z.strictObject({
  ...layout, assignments:z.array(z.strictObject({id:z.int().positive(),shift:z.int().positive()})).min(1).max(256),
}).refine(a=>a.assignments.every(p=>p.shift<=a.shifts) && new Set(a.assignments.map(p=>p.id)).size===a.assignments.length);
const request = z.strictObject({openingSettings:z.strictObject({
  ...layout, shifts:shifts.default(6), sections:z.array(section).min(1).max(4),
  // 玩家或助手可按实际分工指定主岗，不改变急务、临时任务及最低档。
  roles:z.array(z.strictObject({id:z.int().positive(),category:z.string().min(1)})).default([]),
})});
type Options = z.infer<typeof request>['openingSettings'];
type Action = {action:string;args:Record<string,unknown>};
type Call = (method:'oni_query'|'oni_execute', args:Record<string,unknown>)=>Promise<any>;

const baseline:Record<string,number> = {
  LifeSupport:5,MedicalAid:5,Rocketry:5,Combat:4,Toggle:4,Basekeeping:4,Storage:3,
  Cook:2,Research:2,MachineOperating:2,Farming:2,Ranching:2,Build:2,Dig:2,Art:1,Hauling:1,
};
const careers:Record<string,string> = {
  Building:'Build',Mining:'Dig',Digging:'Dig',Research:'Research',Cooking:'Cook',Farming:'Farming',
  Ranching:'Ranching',Technicals:'MachineOperating',Operating:'MachineOperating',
};
const level = z.int().min(0).max(5);
const crewRow = z.object({
  id:z.int().positive(),name:z.string(),prefab:z.string(),
  skills:z.array(z.object({id:z.string()})),workPriorities:z.record(z.string(),level),
  schedule:z.object({name:z.string(),blocks:z.array(z.string())}).nullable(),
});
const defaultsRow = z.object({
  priorities:z.array(z.object({choreGroup:z.string(),priority:level})).min(1),
  forbiddenDietTags:z.array(z.string()),availableDietTags:z.array(z.string()),
});
const scheduleRow = z.object({
  name:z.string(),alarmActivated:z.boolean(),isDefaultForBionics:z.boolean(),
  blocks:z.array(z.object({groupId:z.string()})),
});
const medicineRow = z.object({
  world:z.int().nonnegative(),prefab:openingMedicine,medicine:z.literal(true),
  items:z.array(z.object({id:z.int().positive(),permitted:z.boolean(),restricted:z.boolean()})),
});

function sameDay(actual:string[], start:number, opt:Options) {
  return actual.length===24 && actual.every((block,i)=>{
    const t=(i-start+24)%24;
    return block===(t<opt.sleepBlocks?'Sleep':t>=24-opt.recreationBlocks?'Recreation':'Worktime');
  });
}

/** 整体生成目标，仅为与现场不同的值下单。核验时使用同一份目标，防止把漂移的现场当成新目标。 */
async function inspect(opt:Options, call:Call) {
  const schedule=opt.sections.includes('schedule'), priorities=opt.sections.includes('priorities');
  const medicine=opt.sections.includes('medicine'), disinfection=opt.sections.includes('disinfection');
  const groups=['difficulty',...(schedule||priorities||medicine?['crew']:[]),...(schedule?['schedules']:[]),
    ...(priorities||medicine?['duplicant_defaults']:[]),...(disinfection?['disinfection']:[])];
  const query=async (queries:Record<string,unknown>[])=>{
    const data=await call('oni_query',{queries});
    if(data?.ok===false||data?.results?.length!==queries.length)throw Error('开局设置查询不完整，请检查桥接和现场。');
    return queries.map(({group},i)=>{
      const row=data.results[i];
      if(row?.group!==group||!row.data||row.error)throw Error('未读到 '+group+'。');
      return row.data;
    });
  };
  const rows=await query(groups.map(group=>({group})));
  const get=(name:string)=>rows[groups.indexOf(name)];
  const identity=z.object({saveId:z.string().min(1),session:z.string().min(1),modVersion:z.string()}).parse(get('difficulty'));
  const actions:Action[]=[], notes:string[]=[];
  const target:Record<string,unknown>={sections:opt.sections};
  const crew=groups.includes('crew')?z.array(crewRow).min(1).parse(get('crew').items).sort((a,b)=>a.id-b.id):[];
  if(new Set(crew.map(c=>c.id)).size!==crew.length || (crew.length && crew.length!==get('crew').total))
    throw Error('复制人名单不完整。');
  const defaults=priorities||medicine?defaultsRow.parse(get('duplicant_defaults')):undefined;
  if(schedule){
    const ordinary=crew.filter(c=>c.prefab==='Minion'&&c.schedule?.blocks.length===24);
    if(!ordinary.length)throw Error('没有适用的普通 24 格日程，保留仿生维护班。');
    if(ordinary.length!==crew.length)notes.push('保留仿生及非标准日程，另核维护窗口。');
    const tables=z.array(scheduleRow).parse(get('schedules').items);
    if(tables.length!==get('schedules').total)throw Error('班表未读取完整，请分页核对。');
    const {shifts,prefix,firstSleep,sleepBlocks,recreationBlocks}=opt;
    const assignments=ordinary.map(({id},i)=>({id,shift:i%shifts+1}));
    const starts=Array.from({length:shifts},(_,i)=>(firstSleep+i*(24/shifts))%24);
    const names=starts.map((_,i)=>prefix+(i+1));
    const matches=starts.map((start,i)=>{
      const rows=tables.filter(s=>s.name===names[i]);
      if(rows.length>1||rows[0]?.isDefaultForBionics)throw Error('班名冲突，请换前缀或核实 '+names[i]);
      return rows.length===1 && !rows[0].alarmActivated && sameDay(rows[0].blocks.map(b=>b.groupId),start,opt);
    });
    const assigned=ordinary.every(({schedule:s},i)=>s?.name===names[i%shifts] && sameDay(s.blocks,starts[i%shifts],opt));
    target.schedule={names,starts,sleepBlocks,recreationBlocks,alarm:false,assignments};
    if(!assigned||matches.includes(false))actions.push({action:'schedule_plan',args:{shifts,prefix,firstSleep,sleepBlocks,recreationBlocks,assignments}});
  }
  if(priorities&&defaults){
    const roles=new Map(opt.roles.map(({id,category})=>[id,category]));
    if(roles.size!==opt.roles.length||opt.roles.some(r=>!crew.some(c=>c.id===r.id)))throw Error('主岗人员重复或不存在。');
    const base:Record<string,number>={};
    for(const {choreGroup,priority} of defaults.priorities){
      const desired=priority===0?0:Object.hasOwn(baseline,choreGroup)?baseline[choreGroup]:priority;
      if(priority===0)notes.push('保留新人的禁工 '+choreGroup);
      base[choreGroup]=desired;
      if(desired!==priority)actions.push({action:'duplicant_default_priority',args:{choreGroup,priority:desired}});
    }
    target.defaults=base;
    target.crew=crew.map(c=>{
      const available=c.workPriorities;
      if(!Object.keys(available).length)throw Error('缺少个人优先级行。');
      const primary=roles.get(c.id)??c.skills.map(s=>careers[s.id]).find(k=>baseline[k]===2 && available[k]>0);
      if(primary && (!Object.hasOwn(available,primary)||available[primary]===0||baseline[primary]!==2))throw Error('主岗须为本人可用的常规专业组。');
      const changes=new Map<number,string[]>();
      const row:Record<string,number>={};
      for(const [key,old] of Object.entries(available)){
        const value=old===0?0:key===primary?3:Object.hasOwn(baseline,key)?baseline[key]:old;
        if(old===0)notes.push('保留 '+c.name+' 的禁工 '+key);
        row[key]=value;
        if(old===value)continue;
        const list=changes.get(value)??[];
        list.push(key); changes.set(value,list);
      }
      for(const [priority,categories] of changes)actions.push({action:'work_priority',args:{id:c.id,categories,priority}});
      return {id:c.id,name:c.name,primary,row};
    });
  }
  if(medicine&&defaults){
    const tags=openingMedicine.options.filter(tag=>defaults.availableDietTags.includes(tag));
    const missing=openingMedicine.options.filter(tag=>!tags.includes(tag));
    if(missing.length)notes.push('当前消费菜单未开放，未操作：'+missing.join('、'));
    const rules=tags.length?await query(tags.map(prefab=>({group:'consumable_rules',prefab}))):[];
    target.medicine=tags.map((tag,i)=>{
      const rule=medicineRow.parse(rules[i]);
      if(rule.prefab!==tag||crew.length!==rule.items.length||!crew.every(c=>rule.items.some(r=>r.id===c.id)))
        throw Error('药品名单与存活成员不一致，请按活动星球分开核对。');
      if(!defaults.forbiddenDietTags.includes(tag))actions.push({action:'duplicant_default_diet',args:{tag,permitted:false}});
      for(const {id,permitted,restricted} of rule.items){
        if(restricted&&permitted)throw Error('用药权限与体质限制不一致。');
        if(permitted)actions.push({action:'diet',args:{world:rule.world,id,prefab:tag,permitted:false}});
      }
      return {tag,world:rule.world,defaultPermitted:false,deniedIds:crew.map(c=>c.id)};
    });
  }
  if(disinfection){
    target.disinfection=false;
    if(z.boolean().parse(get('disinfection').enabled))actions.push({action:'disinfection',args:{enabled:false}});
  }
  return {identity,actions,target,notes};
}

/** 对授权的设置子集预览或执行。各批仍由宿主执行原有的操作校验、存档保护与日志。 */
export async function openingSettings(input:unknown, execute:boolean, call:Call) {
  const {openingSettings:opt}=request.parse(input);
  if(new Set(opt.sections).size!==opt.sections.length||(!opt.sections.includes('priorities')&&opt.roles.length))
    throw Error('设置项不能重复，主岗仅适用于优先级。');
  const before=await inspect(opt,call);
  const {target,actions,notes,identity}=before;
  const [major,minor]=identity.modVersion.split('.').map(Number);
  const supported=major>0||major===0&&minor>=51;
  const result={target,notes,changes:actions.length,modVersion:identity.modVersion};
  if(!execute)return {...result,executed:false,supported};
  if(actions.length&&!supported&&(opt.sections.includes('schedule')||opt.sections.includes('medicine')))
    throw Error('完整日程与开局禁药需要 MOD 0.51.0 或更高版本。未执行，请更新桥接。');
  let submitted=0;
  try {
    while(submitted<actions.length){
      const batch=actions.slice(submitted,submitted+16);
      const reply=await call('oni_execute',{actions:batch});
      if(!Array.isArray(reply?.results))throw Error('未收到批次明细。');
      for(let i=0;i<batch.length;i++){
        const row=reply.results[i];
        if(row?.error||!row?.result){
          const reason=typeof row?.error==='string'?row.error.slice(0,300):'缺少成功回执';
          submitted+=i;
          throw Error('第 '+(submitted+1)+' 项 '+batch[i].action+' 未确认，'+reason+'。');
        }
      }
      if(reply.ok!==true||reply.results.length!==batch.length)throw Error('批次状态或回执数量异常。');
      submitted+=batch.length;
    }
    const after=actions.length?await inspect(opt,call):before;
    if(JSON.stringify([identity,target,notes])!==JSON.stringify([after.identity,after.target,after.notes]) || after.actions.length)
      throw Error('回读与计划不符，请核对人员、班表和设置差异。');
    return {...result,executed:submitted>0,verified:true};
  }catch(error){
    throw Error('开局设置未核实完成，已确认回执 '+submitted+' 项。部分操作可能生效，先重新预览差异。'+(error as Error).message);
  }
}
