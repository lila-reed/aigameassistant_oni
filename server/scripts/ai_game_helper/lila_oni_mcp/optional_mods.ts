import { z } from 'zod';
import type { AgentTool } from '@aigameassistant/sdk';

const state=z.object({state:z.enum(['ready','disabled','missing','unavailable']),version:z.string().nullish()});
export const COMPATIBILITY=z.object({dss:state,cgm:state,delivery:state});
const ID=z.string().trim().min(1).max(240);
export const DSS_EDIT=z.strictObject({
  candidateId:z.int().min(0).max(32), fingerprint:ID,
  attributes:z.record(ID,z.int().min(0).max(100)).optional(),
  interests:z.array(ID).min(1).max(8).optional(),
}).refine(p=>!!p.interests !== !!p.attributes && (p.interests?.length || Object.keys(p.attributes??{}).length));
const PLANET=z.strictObject({
  id:ID, traits:z.array(ID).max(48).optional(), geysers:z.array(ID).max(48).optional(),
  size:ID.optional(), ratio:ID.optional(), minRing:z.int().min(1).optional(), maxRing:z.int().min(1).optional(),
}).refine(p=>Object.keys(p).length>1 && (p.minRing===undefined?p.maxRing===undefined:p.maxRing!==undefined && p.minRing<=p.maxRing));
const CGM_EDIT=z.strictObject({
  revision:ID, starterPlanet:ID.optional(), warpPlanet:ID.optional(),
  outerPlanets:z.array(ID).max(48).optional(), planets:z.array(PLANET).min(1).max(48).optional(),
}).refine(p=>Object.keys(p).length>1 && new Set(p.planets?.map(e=>e.id)).size===(p.planets?.length??0)
  && new Set(p.outerPlanets).size===(p.outerPlanets?.length??0));
export const PROPOSAL=z.strictObject({reason:z.string().trim().min(1).max(700),changes:CGM_EDIT});
export type Proposal=z.infer<typeof PROPOSAL>&{id:string,names:Record<string,string>};

// Validate the submitted IDs against the actual editor, including installed DLC. The
// bridge still checks the revision, layout, world mixing and per-planet restrictions.
export const CLUSTER=z.object({
  active:z.literal(true),revision:ID,planets:z.array(z.object({
    id:ID,name:z.string(),category:z.string(),mixed:z.boolean(),
  })),
  sizes:z.array(ID),ratios:z.array(ID),availableTraits:z.array(ID),availableGeysers:z.array(ID),
  selected:z.object({starterPlanet:z.string().nullish(),warpPlanet:z.string().nullish(),
    outerPlanets:z.array(ID),rings:z.number()}),
});

export function clusterNames(snapshot:z.infer<typeof CLUSTER>,changes:z.infer<typeof CGM_EDIT>) {
  const planets=new Map(snapshot.planets.map(p=>[p.id,p]));
  const names=new Map<string,string>();
  function include(id:string,category?:string){
    const planet=planets.get(id);
    if(!planet || planet.mixed || (category && planet.category!==category))return false;
    names.set(id,planet.name);
    return true;
  }
  const current=snapshot.selected;
  if(changes.starterPlanet&&!include(changes.starterPlanet,'Starter') ||
    changes.warpPlanet&&!include(changes.warpPlanet,'Warp') ||
    changes.outerPlanets?.some(id=>!include(id,'Outer')))return;
  const chosen=new Set([changes.starterPlanet??current.starterPlanet,changes.warpPlanet??current.warpPlanet,
    ...changes.outerPlanets??current.outerPlanets]);
  for(const planet of changes.planets??[]){
    if(!chosen.has(planet.id)||!include(planet.id) ||
      planet.size&&!snapshot.sizes.includes(planet.size) ||
      planet.ratio&&(planet.ratio==='Custom'||!snapshot.ratios.includes(planet.ratio)) ||
      planet.maxRing&&(planet.maxRing>current.rings||planets.get(planet.id)?.category!=='Outer') ||
      planet.traits?.some(id=>!snapshot.availableTraits.includes(id)) ||
      planet.geysers?.some(id=>!snapshot.availableGeysers.includes(id)))return;
  }
  return Object.fromEntries(names);
}

export function openingTools(mods:z.infer<typeof COMPATIBILITY>|undefined,write:boolean) {
  const tools:Record<string,AgentTool>={};
  function add(handler:string,description:string) {
    tools[handler]={handler,description,inputSchema:{type:'object',properties:{argumentsJson:{type:'string'}},
      required:['argumentsJson'],additionalProperties:false},outputSchema:{}};
  }
  if(mods?.dss.state==='ready'){
    add('dss_read','传 argumentsJson 为 {}。查 DSS 可见候选、实际兴趣和属性点。操作后重读。');
    if(write)add('dss_edit','定制当前一名候选，argumentsJson 传 {candidateId,fingerprint,attributes:{属性ID:等级}}。以 dss_read 为准，保留总点数并遵守 interestAttributeFloors。也可单独用 interests:[兴趣ID] 替代 attributes，等量换兴趣后先重读。消耗一次选人额度，绝不启程。');
  }
  if(mods?.cgm.state==='ready'){
    add('cgm_read','argumentsJson 传 {}。查看 CGM 当前星图与可选 ID。复查已选星球可传 {"action":"state"}。未初始化时请玩家点击进入星图设置并打开编辑器。');
    add('cgm_propose','仅暂存方案，不能应用。argumentsJson 传 {reason,changes:{revision,starterPlanet?,warpPlanet?,outerPlanets?,planets?:[{id,size?,ratio?,traits?,geysers?,minRing?,maxRing?}]}}，使用本次 cgm_read 返回的实际 ID。数组整体替换，未改字段省略。外星环带同时给上下限。避开混合星与玩家已手动定位星图。');
  }
  return tools;
}

export function modArgs(input:unknown){
  const {argumentsJson}=z.strictObject({argumentsJson:z.string().min(2).max(12000)}).parse(input);
  return z.record(z.string(),z.unknown()).parse(JSON.parse(argumentsJson));
}

export const OPENING_HINT='先看 crew.compatibility。只有 ready 才有相应功能。DSS 可用且获授权选人时优先按难度、禁工、兴趣和分工定制再复核，不能满足时说明限制再考虑原生重抽。'+
  '仅当玩家要求 CGM 开局时，结合玩家对地图大小、资源丰度、温区、星际交通和挑战的偏好给方案。未说明的偏好注明假设。先 cgm_read，再按实有星球、特质、泉位做最小 cgm_propose，说明代价。只有玩家在页面确认才写入，绝不声称已应用或生成。关闭时给原生替代。';

export const PLAY_HINT='打印、招人或自动物流问题先用 oni_query 查询 compatibility，仅 state=ready 才可用。查文档“增员时机”“打印物资”“人工运送”。'+
  '启用 DSS 时在可见打印舱查 dss_candidates，判断是否需要招人，获授权时用 oni_execute 的 dss_edit 传 candidateId,fingerprint,attributes 定制再读，不能接收。也可单独用等量 interests 列表替代 attributes，先读 availableInterests。仅玩家要求才推荐物资，用 dss_candidates 加 packages:true,offset,limit，勿把目录当成已可领取。'+
  '启用 No Manual Delivery，查 manual_delivery 传 world,x,y，可选 layer,id。授权自动化任务内，核实 sweeper_reach、库存、供电及替代路径后用同名动作传 world,x,y,layer,id,direction=store运入或pickup取出,allowManual 布尔。可选 hold:true 先等自动化、超时允许人工，须配 allowManual:true。保留原 holdStore/holdPickup 以便恢复。改后复查。缺料或无法保障时保留或恢复人工。';
