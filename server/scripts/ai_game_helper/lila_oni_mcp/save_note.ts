import type { AgentRuntime } from '@aigameassistant/sdk';
import { z } from 'zod';
import config from '../../../config/agents/game_helper/oni_librarian.json' with {type:'json'};
import { CONTENT, type MemoryShelf, summary } from './memory_store.js';
import type { OniUsage } from './usage.js';

const labels={preference:'玩家偏好',setting:'存档设定',map:'地图观察',plan:'规划理由'};
const NOTE=CONTENT.pick({title:true,tags:true,text:true}).extend({
  kind:z.enum(['preference','setting','map','plan']),
  replace:z.strictObject({id:z.uuid(),version:z.int().positive()}).optional(),
}).strict();
const DECISION=z.strictObject({decision:z.enum(['save','skip']),reason:z.string().trim().min(1).max(240)});
const secrets=/密码|口令|令牌|密钥|api[_ -]?key|cookie|bearer\s|sk-[a-z0-9_-]{16,}|[\w.+-]+@[\w.-]+|[a-z]:[\\/]|\.sav\b/i;

export const SAVE_GUIDE='对当前存档有跨轮价值的信息用 oni_save_note {kind,title,tags,text} 单独记录。'+
  '玩家明确要求记住个人建造风格时用 preference。发现本档设定 setting、已核实的地图特征 map 或长期规划取舍 plan 时，即使玩家没有说记住，也应主动保存值得下次复用的结论。'+
  '写清星体、依据和限制，区分已知事实与拟议方案。title 最多48字，tags 为1至8个检索词，text 最多240字。'+
  '查明影响长期规划的固定资源时，在回复前查重并保存新发现的稳定事实（星体、坐标、资源种类、已分析的长期参数）。优先记录有利用价值的泉口、火山、油井及关键地形，合并同类，不保存瞬时读数。'+
  '临时工单不入库。无需读取临时草稿来保存玩家风格。先用已有上下文或 oni_knowledge 查重，明确修订时附 replace:{id,version}。仅本档管理员自动核对，按回执报告，不提交公共稿，不要求玩家再确认。';

/** 从成功分组单独保留简短的位置证据，避免同批的状态或库存占满回执。 */
export function mapObservation(data:unknown){
  const results=(data as {results?:unknown[]}|null)?.results;
  if(!Array.isArray(results))return;
  const samples:{group:string;items:Record<string,unknown>[]}[]=[];
  for(const result of results){
    const row=result as {group?:string;data?:{items?:unknown[]};error?:unknown};
    if(row?.error || !row?.group || !Array.isArray(row.data?.items))continue;
    const items:Record<string,unknown>[]=[];
    for(const value of row.data.items){
      const item=value as Record<string,unknown>;
      if(!item || item.visible===false || !Number.isInteger(item.x) || !Number.isInteger(item.y))continue;
      const {world,x,y,name,prefab,element,emission,outputK,analyzed,averageKgPerSecond}=item;
      items.push({world,x,y,name,prefab,element,emission,outputK,analyzed,averageKgPerSecond});
      if(items.length===8)break;
    }
    if(items.length)samples.push({group:row.group,items});
  }
  if(!samples.length)return;
  const fixed=samples.find(row=>row.group==='geysers');
  return {fixed:!!fixed,text:'oni_query 位置回执 '+JSON.stringify(fixed??samples[0]).slice(0,1400)};
}

/** 专用管理员只裁定这条原文是否值得在本档留存。没有写库、转人工或指定范围的工具。 */
export async function reviewSaveNote(input:Record<string,unknown>, shelf:MemoryShelf, source:{
  runtime:()=>Promise<AgentRuntime>; usage:OniUsage; model:string; prompt:string; requested:boolean;
  evidence:string[]; mapRead:boolean; current:(signal:AbortSignal)=>Promise<boolean>; signal?:AbortSignal;
}){
  const note=NOTE.parse(input);
  const {scope}=shelf;
  const signal=AbortSignal.any([AbortSignal.timeout(75000),...(source.signal?[source.signal]:[])]);
  const verify=async()=>{
    if(shelf.closed || !scope.saveId || !await source.current(signal) || !scope.timeline || shelf.closed)
      throw Error('已换档或无法确认当前存档时间');
    signal.throwIfAborted();
    return scope.timeline;
  };
  if((note.kind==='preference'||note.replace)&&!source.requested)
    throw Error('记录个人偏好或修改旧条目需要玩家明确要求');
  if(secrets.test([note.text,note.title,...note.tags].join(' ')))throw Error('不能记录凭据、账号或文件路径');
  if(note.kind==='map'&&!source.mapRead&&!source.requested)
    throw Error('请先查询本档地图，区分现场和推测');
  const timeline=await verify();
  shelf.refresh();
  const prior=note.replace?shelf.get(note.replace.id):undefined;
  if(note.replace&&(!prior||prior.layer!=='save'||prior.version!==note.replace.version))
    throw Error('请重新查询本档原文和版本');
  const matches=shelf.search(note.title,'save',5);
  const same=matches.find(card=>card.title===note.title);
  if(same && same.id!==prior?.id){
    if(same.text!==note.text)throw Error('本档已有同名条目，先查原文再决定是否修订');
    return {ok:true as const,data:{saved:true,unchanged:true,entry:same}};
  }
  const runtime=await source.runtime();
  const reviewer=await runtime.createSession({
    id:'oni_save_librarian',name:config.name,tools:{},maxSteps:1,instructions:config.saveInstructions.join('\n'),
  },{handlers:{}});
  const result=await reviewer.generate(JSON.stringify({
    layer:'save',note,playerRequest:source.prompt,explicitRequest:source.requested,levels:scope.levels,
    sandbox:scope.sandbox,timeline,evidence:source.evidence,existing:prior?[summary(prior,timeline)]:matches,
  }),{abortSignal:signal,onEvent:(type,data)=>source.usage.observe(type,data)});
  signal.throwIfAborted();
  const decision=DECISION.parse(JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi,'')));
  if(decision.decision==='skip')return {ok:false as const,data:{saved:false,reason:decision.reason}};
  const current=await verify();
  if(current.world!==timeline.world||current.timeSeconds<timeline.timeSeconds-1)
    throw Error('星体或时间线已变化，请重新核对');
  const tags=[...new Set([labels[note.kind],...note.tags])].slice(0,8);
  const card=shelf.commit({layer:'save',difficulty:'all',environment:[],title:note.title,text:note.text,
    tags,summaryModel:source.model},prior,false,undefined,{actor:'librarian',timeline,reason:decision.reason,
    report:note.text,evidence:source.evidence});
  return {ok:true as const,data:{saved:true,entry:summary(card,timeline)}};
}
