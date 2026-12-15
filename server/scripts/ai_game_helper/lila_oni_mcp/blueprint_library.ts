import { readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { z } from 'zod';
import { parseBlueprint, projectBlueprint, type OniBlueprint } from './blueprint.js';
import type { OniTransport } from './transport.js';

const ROOT = new URL('../../../config/agents/game_helper/oni_library/blueprints/', import.meta.url);
export const BLUEPRINT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ID = BLUEPRINT_ID;

/** 仅认可知识库中可由标准蓝图解析器读取的普通文件。 */
export function validBlueprintReference(id:string) {
  if (!ID.test(id)) return false;
  const path=new URL(id+'.json',ROOT);
  try {
    return lstatSync(path).isFile() && !!parseBlueprint(readFileSync(path,'utf8'));
  } catch {return false;}
}
const PAGE = { offset:z.int().min(0).default(0), limit:z.int().min(1).max(64).default(24) };
const SOURCE = { id:z.string().regex(ID).optional() };
const FILTER = {
  ...SOURCE,...PAGE,
  kind:z.enum(['building','wall','pipe','wire','matter']).optional(),
  prefab:z.string().min(1).max(128).optional(),
};
const ORIGIN = z.int().min(0).max(65535);
const QUERY = z.string().trim().min(1).max(100).optional();
const REQUEST = z.union([
  z.strictObject({op:z.literal('list'),query:QUERY,...PAGE}),
  z.strictObject({op:z.literal('read').optional(),query:QUERY,...SOURCE}),
  z.strictObject({op:z.literal('markers'),...SOURCE,...PAGE}),
  z.strictObject({op:z.literal('items'),...FILTER}),
  z.strictObject({op:z.literal('project'),...FILTER,x:ORIGIN,y:ORIGIN}),
  z.strictObject({op:z.literal('present'),source:z.enum(['library','shared','discussion','inline']).optional(),id:z.string().regex(ID).optional(),blueprint:z.unknown().optional()}),
]);

/** 仅枚举维护者放在知识库的普通文件。模型不能指定文件路径或写入知识库。 */
async function ids() {
  return (await readdir(ROOT,{withFileTypes:true}))
    .filter(entry=>entry.isFile() && entry.name.endsWith('.json'))
    .map(entry=>entry.name.slice(0,-5)).filter(id=>ID.test(id)).sort();
}

// 管理页面与助手只读取同一个经过校验的库，不访问玩家本地收藏。
export async function libraryBlueprint(id:string) {
  if (!ID.test(id) || !(await ids()).includes(id)) throw Error('蓝图不存在');
  return load(id);
}

/** 对库中数据和玩家分享的数据执行相同的格式校验。 */
async function load(id:string) {
  return parseBlueprint(await readFile(new URL(id+'.json',ROOT),'utf8'));
}

/** 分页不会把单条 JSON 从中间截断。超大单条记录保留位置，并标出省略。 */
function page<T extends object>(rows:readonly T[], offset:number, limit:number, budget=9000) {
  const entries:object[]=[];
  for(const row of rows.slice(offset,offset+limit)) {
    const length=JSON.stringify(row).length+1;
    if(length>budget) {
      if(!entries.length) {
        const {x,y,prefab,kind}=row as Record<string,unknown>;
        entries.push({x,y,prefab,kind,omitted:'单项超长，请查看原始 JSON'});
      }
      break;
    }
    entries.push(row);
    budget-=length;
  }
  const end=offset+entries.length;
  return {total:rows.length,offset,entries,nextOffset:end<rows.length?end:null};
}

/** 同版本的数据不必再取全量，便于跨来源核对。 */
function fingerprint(bp:OniBlueprint) {
  return createHash('sha256').update(JSON.stringify(bp)).digest('hex').slice(0,16);
}

/** 只用固定目录的本地记录匹配，列出的摘要附版本指纹。 */
async function search(query?:string,signal?:AbortSignal) {
  const matches=[];
  for (const id of await ids()) {
    signal?.throwIfAborted();
    try {
      const sheet=await load(id);
      const {size,notes:{title,function:description}}=sheet;
      if(!query || [id,title,description].join(' ').toLowerCase().includes(query.toLowerCase()))
        matches.push({id,version:fingerprint(sheet),title,size,description:description.slice(0,160)});
    } catch { /* 单份损坏不影响其他蓝图，按 id 读取时明确报错。 */ }
  }
  return matches;
}

/** 只读摘要保留作者说明和常见设备坐标，气体与密集线路按需检索。 */
function summary(bp:OniBlueprint) {
  const counts: Record<string,number> = Object.create(null);
  const devices=[];
  for(const item of bp.items) {
    const name=item.kind==='matter'?'matter':item.prefab;
    counts[name]=(counts[name]??0)+1;
    if(item.kind==='building' && item.ports?.length) devices.push([item.prefab,item.x,item.y]);
  }
  const compact=JSON.stringify(bp.notes).length>4000;
  return {
    notes:bp.notes, items:bp.items.length,
    counts:page(Object.entries(counts),0,compact?8:40,compact?480:1600),
    devices:page(devices,0,compact?4:24,compact?320:1400),
    markers:page(bp.markers,0,compact?1:12,compact?1200:3000),
    coordinates:'左下为 (0,0)，x 向右，y 向上。设备坐标为锚点，端口和占地为相对锚点的偏移。',
  };
}

/** 不带筛选的投影先读设备和线路，忽略无关的逐格气体与库存。按层压缩为坐标与连接位。 */
function layout(items:ReturnType<typeof projectBlueprint>['items'],offset:number,limit:number) {
  const devices=[];
  const nets=new Map<string,number[][]>();
  for (const item of items) {
    if (item.kind==='matter') continue;
    if (item.connections!==undefined) {
      if (!nets.has(item.layer)) nets.set(item.layer,[]);
      nets.get(item.layer)!.push([item.x,item.y,item.connections]);
    }
    if (!item.ports?.length) continue;
    const {x,y,prefab,orientation,ports,settings}=item;
    devices.push({x,y,prefab,orientation,ports,settings});
  }
  const networks=Object.fromEntries(nets);
  const lines=JSON.stringify(networks).length<=2900?networks:'线路过长，请用 kind=pipe 或 wire 分页核对';
  return {devices:page(devices,offset,limit,4400),networks:lines,
    legend:'线路每项为 [x,y,连接位]，左1右2上4下8。此概览仅含有端口的设备与连接位，筛 kind 或 prefab 看完整条目。'};
}

/** 解析已分享的 MOD 草稿或只读知识库条目，不执行蓝图内的文本与游戏操作。 */
export async function blueprintResult(
  args:Record<string,unknown>, transport:Pick<OniTransport,'call'>, signal?:AbortSignal,
  discussionBlueprint?:OniBlueprint,
):Promise<{ok:boolean;data:unknown}> {
  const parsed=REQUEST.safeParse(args);
  if(!parsed.success) return {ok:false,data:'蓝图参数无效，请核对 op、id、分页与投影原点。'};
  const q=parsed.data;
  try {
    if(q.op==='list') {
      const matches=await search(q.query,signal);
      return {ok:true,data:page(matches,q.offset,q.limit)};
    }
    if(q.op==='present') return {ok:false,data:'请通过宿主提交蓝图。'};
    let bp:OniBlueprint;
    if(q.id) {
      if(!(await ids()).includes(q.id)) return {ok:false,data:'未找到该知识库蓝图。'};
      bp=await load(q.id);
    } else if(discussionBlueprint) {
      bp=parseBlueprint(discussionBlueprint);
    } else {
      const response=await transport.call('oni_blueprint',{},signal);
      if(!response.ok) return response;
      bp=parseBlueprint(response.data);
    }
    const version=fingerprint(bp);
    const base={source:q.id?'library':'shared',id:q.id,version,size:bp.size};
    if(q.op==='markers') return {ok:true,data:{...base,...page(bp.markers,q.offset,q.limit)}};
    if(q.op==='items'||q.op==='project') {
      const projected=q.op==='project'?projectBlueprint(bp,q.x,q.y):undefined;
      const records=(projected?.items??bp.items).filter(i=>
        (!q.kind || i.kind===q.kind) && (!q.prefab || (i.kind!=='matter'&&i.prefab===q.prefab)));
      const placement=projected?{
        bounds:projected.constraints.bounds,origin:projected.origin,
        markers:projected.markers.map(m=>[m.number,m.x,m.y]),
        warning:'仅投影锚点与标记，端口和占地仍为偏移。未验证场地、资源或连通性，未下单。',
      }:{};
      const detail=projected && !q.prefab && !q.kind ? layout(projected.items,q.offset,q.limit) : page(records,q.offset,q.limit,projected?7600:9200);
      return {ok:true,data:{...base,...placement,...detail}};
    }
    const matches=q.query?page(await search(q.query,signal),0,4,1500):undefined;
    const data={...base,...summary(bp),matches};
    if(JSON.stringify(data).length>11500) return {ok:false,data:'说明转义后过长，请缩短说明，仍可用 items 和 markers。'};
    return {ok:true,data};
  } catch {
    signal?.throwIfAborted();
    return {ok:false,data:'蓝图不可用，请核对 MOD 版本、分享状态或知识库 JSON 格式。'};
  }
}

/** Resolve and present a validated blueprint without returning its JSON to the model. */
export async function presentBlueprint(
  args:Record<string,unknown>, transport:Pick<OniTransport,'call'>, signal:AbortSignal,
  discussionBlueprint:OniBlueprint|undefined, onBlueprint:(blueprint:OniBlueprint)=>void|Promise<void>,
):Promise<{ok:boolean;data:unknown}> {
  const parsed=REQUEST.safeParse(args);
  if(!parsed.success || parsed.data.op!=='present') return {ok:false,data:'蓝图提交参数无效。'};
  const request=parsed.data;
  const source=request.source ?? (request.blueprint!==undefined?'inline':request.id?'library':discussionBlueprint?'discussion':'shared');
  if ((source==='library') !== (request.id!==undefined) || (source==='inline') !== (request.blueprint!==undefined) ||
      (source==='shared' && (request.id!==undefined || request.blueprint!==undefined)) ||
      (source==='discussion' && (request.id!==undefined || request.blueprint!==undefined)))
    return {ok:false,data:'蓝图来源与参数不匹配。'};
  try {
    signal.throwIfAborted();
    let blueprint:OniBlueprint;
    if(source==='library') {
      if(!(await ids()).includes(request.id!)) return {ok:false,data:'未找到该知识库蓝图。'};
      blueprint=await load(request.id!);
    } else if(source==='inline') {
      blueprint=parseBlueprint(request.blueprint);
    } else if(source==='discussion') {
      if(!discussionBlueprint) return {ok:false,data:'当前讨论没有附加蓝图。'};
      blueprint=parseBlueprint(discussionBlueprint);
    } else {
      const response=await transport.call('oni_blueprint',{},signal);
      if(!response.ok) return response;
      blueprint=parseBlueprint(response.data);
    }
    signal.throwIfAborted();
    await onBlueprint(blueprint);
    return {ok:true,data:{presented:true,source,id:source==='library'?request.id:undefined,
      title:blueprint.notes.title,size:blueprint.size,items:blueprint.items.length,markers:blueprint.markers.length,
      version:fingerprint(blueprint)}};
  } catch(error) {
    signal.throwIfAborted();
    return {ok:false,data:error instanceof TypeError?'蓝图格式无效，未提交。':'蓝图无法提交。'};
  }
}
