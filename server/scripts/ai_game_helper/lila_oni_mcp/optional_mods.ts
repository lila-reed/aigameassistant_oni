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
// 特质操作仅用于开局，档内打印舱沿用 DSS_EDIT。
export const OPENING_DSS_EDIT=z.union([DSS_EDIT,z.strictObject({
  candidateId:z.int().min(0).max(32),fingerprint:ID,
  trait:z.strictObject({from:ID,to:ID}).refine(t=>t.from!==t.to),
})]);
const PLANET=z.strictObject({
  id:ID, traits:z.array(ID).max(48).refine(ids=>new Set(ids).size===ids.length).optional(), geysers:z.array(ID).max(48).optional(),
  sunlight:ID.optional(), radiation:ID.optional(),
  size:ID.optional(), ratio:ID.optional(), minRing:z.int().min(1).optional(), maxRing:z.int().min(1).optional(),
}).refine(p=>Object.keys(p).length>1 && (p.minRing===undefined?p.maxRing===undefined:p.maxRing!==undefined && p.minRing<=p.maxRing));
const POINT=z.strictObject({id:ID,r:z.int(),q:z.int()});
const CGM_EDIT=z.strictObject({
  revision:ID, starterPlanet:ID.optional(), warpPlanet:ID.optional(),
  rings:z.int().min(6).max(25).optional(),rerollFragments:z.literal(true).optional(),
  mixing:z.record(ID,ID).refine(values=>Object.keys(values).length>0).optional(),
  removePois:z.array(POINT).min(1).max(128).optional(),
  addPois:z.array(z.strictObject({id:ID,r:z.int().optional(),q:z.int().optional(),near:z.enum(['starter','warp']).optional(),minRing:z.int().positive(),maxRing:z.int().positive()})
    .refine(p=>p.minRing<=p.maxRing && (p.r===undefined)===(p.q===undefined))).min(1).max(128).optional(),
  outerPlanets:z.array(ID).max(48).optional(), planets:z.array(PLANET).min(1).max(48).optional(),
}).refine(p=>(p.addPois?.length??0)+(p.removePois?.length??0)<=128 && Object.keys(p).length>1 && (!p.rerollFragments || Object.keys(p).length===2) && new Set(p.planets?.map(e=>e.id)).size===(p.planets?.length??0)
  && new Set(p.outerPlanets).size===(p.outerPlanets?.length??0));
export const PROPOSAL=z.strictObject({reason:z.string().trim().min(1).max(700),changes:CGM_EDIT});
const PINS=z.array(z.object({id:ID,planet:z.boolean(),index:z.int().optional(),r:z.int(),q:z.int(),ring:z.int().nonnegative(),distance:z.int().nonnegative()})).max(176);
export type Proposal=z.infer<typeof PROPOSAL>&{id:string,names:Record<string,string>,pins?:z.infer<typeof PINS>};

// Validate the submitted IDs against the actual editor, including installed DLC. The
// bridge still checks the revision, layout, world mixing and per-planet restrictions.
const SKY_OPTIONS=z.array(z.object({id:ID,value:z.number()}));
export const CLUSTER=z.object({
  canRollFragments:z.boolean().optional(),canPinResources:z.boolean().optional(),
  ringLimits:z.object({min:z.int(),max:z.int()}).nullish(),
  skyOptions:z.object({sunlight:SKY_OPTIONS,radiation:SKY_OPTIONS}).optional(),
  mixing:z.array(z.object({id:ID,name:z.string(),levels:z.array(ID)})).optional(),
  poiEditLimit:z.int().optional(),
  specialPois:z.array(z.object({id:ID,name:ID,unique:z.boolean()})).optional(),
  resourcePois:z.array(z.object({id:ID,name:z.string()})).optional(),
  active:z.literal(true),revision:ID,canValidate:z.boolean().optional(),planets:z.array(z.object({
    id:ID,name:z.string(),category:z.string(),mixed:z.boolean(),
  })),
  sizes:z.array(ID),ratios:z.array(ID),availableTraits:z.array(ID),availableGeysers:z.array(ID),
  selected:z.object({starterPlanet:z.string().nullish(),warpPlanet:z.string().nullish(),
    outerPlanets:z.array(ID),rings:z.number()}),
});

const ISSUES=z.array(z.object({id:ID,incompatibleTraits:z.array(ID),geyserCount:z.int(),maxGeysers:z.int()})).max(48);
export const VALIDATION=z.object({validated:z.boolean(),revision:ID,applied:z.literal(false),issues:ISSUES,pins:PINS.nullish(),
  capacities:z.array(z.object({id:ID,geyserCount:z.int(),maxGeysers:z.int()})).max(48).optional()});

/** 只返回已知原因和本次方案中的名称，不把底层异常传给玩家或下轮模型。 */
export function clusterFailure(data:unknown,plan:Pick<Proposal,'changes'|'names'>) {
  const parsed=VALIDATION.safeParse(data);
  if(parsed.success && parsed.data.issues.length){
    const details=parsed.data.issues.map(issue=>{
      const edit=plan.changes.planets?.find(p=>p.id===issue.id);
      const traits=issue.incompatibleTraits.filter(id=>edit?.traits?.includes(id));
      const problems=[traits.length?'特质不兼容 '+traits.join('、'):'',
        issue.geyserCount>issue.maxGeysers?'指定泉 '+issue.geyserCount+' 个，最多 '+issue.maxGeysers+' 个':''].filter(Boolean);
      return edit && problems.length?plan.names[edit.id]+'（'+problems.join('，')+'）':'';
    }).filter(Boolean);
    if(details.length)return 'CGM 未写入。请逐星调整后再提案。'+details.join('，');
  }
  const reason=z.object({error:z.string()}).safeParse(data).data?.error??'';
  if(reason==='CGM regolith conflict: expansion1::worlds/MiniRegolithMoonlet')return '迷你浮土星必须保留原生地形和泉。请在该星提案中设置 traits:[] 和 geysers:[]，说明将清空自定义项，待玩家确认。';
  if(reason==='CGM regolith conflict: expansion1::worlds/RegolithMoonlet')return '标准浮土星没有通用泉位，请将该星 geysers 设为空数组，特质按候选池选择。';
  if(reason.startsWith('CGM duplicate unique POI: '))return (reason.endsWith('TemporalTear')?'时空裂口':'罗素的茶壶')+'只能有一个。请先按原坐标删除，可在同一提案重新放置。';
  if(reason==='CGM POI mismatch')return '删除坐标与星图对象不符或重复删除，请重读 layout.placed。';
  if(reason==='CGM POI coordinate unavailable')return '指定格已占用或不在目标环带内，请重新选位。';
  if(reason==='CGM incomplete layout')return '当前星图缺少星球，请先在 CGM 中检查星图预览。';
  if(reason==='CGM finish roster first')return '请先单独确认换星或缩圈，重读星图后再按主星或传送星定位采集点。';
  if(reason==='CGM warp location missing')return '星图中没有可定位的传送星，请核对传送目标。';
  if(reason==='CGM no free layout')return '没有找到符合要求的空位，未写入。请放宽外星或采集点环带，或减少新增点数。';
  if(reason.startsWith('Separate fragment roll'))return '碎片重抽需单独确认，且当前星图不能已有混搭星球。';
  if(reason==='CGM layout blocked')return 'CGM 预览无法生成该布局，已恢复。请扩大星图或放宽环带，检查时空裂隙和星球间距。';
  if(reason.startsWith('CGM resource placement failed: ')){
    const poi=plan.changes.addPois?.find(row=>reason.endsWith(': '+row.id));
    return '采集点'+(poi?plan.names[poi.id]:'')+'未能放入指定环带，已恢复。请放宽环带或减少采集点。';
  }
  if(reason.startsWith('CGM configuration changed'))return '星图自上次读取后已变化。请重新读取当前配置再提案。';
  if(/visible configuration window|Open the CGM editor|Opening has ended/.test(reason))return 'CGM 编辑器已关闭或不可见，请打开编辑器后重读星图。';
  if(reason.startsWith("Keep the player's manually placed"))return '星图已有手动布局，不能直接重排。省略不变的星球名单与总环数，按当前桥接支持的范围调整。';
  if(reason.startsWith("Keep the player's custom dimensions"))return '请保留玩家自定义的尺寸，省略大小和宽高比。';
  if(reason.startsWith('CGM restore failed'))return 'CGM 回退失败，请先检查游戏内配置，暂勿生成地图。';
  if(reason.includes('readback differs'))return 'CGM 回读与方案不一致，已尝试恢复。请核对当前配置并重新读取。';
  if(reason.startsWith('Too many geysers'))return '指定泉数量超过新尺寸和特质允许的上限。请减少数量再提案。';
  for(const edit of plan.changes.planets??[]){
    for(const trait of edit.traits??[]){
      if(reason==='Trait is incompatible with planet '+edit.id+': '+trait)
        return 'CGM 未写入。'+plan.names[edit.id]+' 不支持特质组合中的 '+trait+'，请逐星调整。';
    }
  }
  if(reason.startsWith('Opening adapter') || reason==='Opening operation cancelled')return '开局桥接繁忙或不可用，请等编辑器就绪后重读。';
}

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
  const rings=changes.rings??current.rings;
  if(changes.rerollFragments&&!snapshot.canRollFragments)return;
  if(changes.rings!==undefined && (!snapshot.ringLimits || rings<snapshot.ringLimits.min || rings>snapshot.ringLimits.max))return;
  const additions=changes.addPois??[];
  const removals=changes.removePois??[];
  if(additions.length+removals.length>(snapshot.poiEditLimit??16))return;
  if(!snapshot.poiEditLimit && (removals.length||additions.some(p=>p.r!==undefined)||new Set(additions.map(p=>p.id)).size!==additions.length))return;
  for(const poi of [...removals,...additions]){
    const entry=snapshot.resourcePois?.find(p=>p.id===poi.id)??snapshot.specialPois?.find(p=>p.id===poi.id);
    if(!entry)return;
    names.set(entry.id,entry.name);
  }
  for(const poi of additions){
    if(!snapshot.ringLimits || poi.maxRing>rings || (poi.near&&!snapshot.canPinResources))return;
  }
  for(const [id,value] of Object.entries(changes.mixing??{})){
    const entry=snapshot.mixing?.find(p=>p.id===id);
    if(!entry?.levels.includes(value))return;
    names.set(id,entry.name);
  }
  if(changes.starterPlanet&&!include(changes.starterPlanet,'Starter') ||
    changes.warpPlanet&&!include(changes.warpPlanet,'Warp') ||
    changes.outerPlanets?.some(id=>!include(id,'Outer')))return;
  const chosen=new Set([changes.starterPlanet??current.starterPlanet,changes.warpPlanet??current.warpPlanet,
    ...changes.outerPlanets??current.outerPlanets]);
  for(const planet of changes.planets??[]){
    for(const key of ['sunlight','radiation'] as const){
      const id=planet[key];
      if(id===undefined)continue;
      const option=snapshot.skyOptions?.[key].find(p=>p.id===id);
      if(!option)return;
      names.set(id,String(option.value)+(key==='sunlight'?' lux':' rad/周期'));
    }
    if(!chosen.has(planet.id)||!include(planet.id) ||
      planet.size&&!snapshot.sizes.includes(planet.size) ||
      planet.ratio&&(planet.ratio==='Custom'||!snapshot.ratios.includes(planet.ratio)) ||
      planet.maxRing&&(planet.maxRing>rings||planets.get(planet.id)?.category!=='Outer') ||
      planet.traits?.some(id=>!snapshot.availableTraits.includes(id)) ||
      planet.geysers?.some(id=>!snapshot.availableGeysers.includes(id)))return;
  }
  return Object.fromEntries(names);
}

export function openingTools(mods:z.infer<typeof COMPATIBILITY>|undefined) {
  const tools:Record<string,AgentTool>={};
  function add(handler:string,description:string) {
    tools[handler]={handler,description,inputSchema:{type:'object',properties:{argumentsJson:{type:'string'}},
      required:['argumentsJson'],additionalProperties:false},outputSchema:{}};
  }
  if(mods?.dss.state==='ready'){
    add('dss_read','传 argumentsJson 为 {}。查 DSS 候选、兴趣数、主岗属性、禁工和特质。普通开局先筛单兴趣，再优化特质和点数。traitOptions 按旧特质列出可替换 ID。每次操作后重读。');
    add('dss_edit','定制当前一名候选，argumentsJson 传 {candidateId,fingerprint,attributes:{属性ID:等级}}。以 dss_read 为准，保留总点数并遵守 interestAttributeFloors。也可单独用 interests:[兴趣ID] 替代 attributes，传目标完整兴趣列表，canResizeInterests=true 可直接增减至 1–3 项，否则只能等量替换。开局有 traitOptions 时可单独传 trait:{from:旧ID,to:新ID} 替代 attributes，仅选该候选 traitOptions[from] 内的值。三种操作互斥，换兴趣或特质后重读指纹、预算、禁工和实值。消耗一次选人额度，绝不启程。');
  }
  if(mods?.cgm.state==='ready'){
    add('cgm_read','argumentsJson 传 {}。查看 CGM 当前星图与可选 ID。availableTraits 是全局目录。若有 traitPools，每颗星球可单独选择的特质见 traitPools[planet.traitPool]（从 0 计），组合仍须预检。两个浮土星按 ID 区分，MiniRegolithMoonlet 不加特质，两个版本均不指定泉。旧配置有冲突时先说明并提案清空相应数组。复查已选星球可传 {"action":"state"}。未初始化时请玩家点击进入星图设置并打开编辑器。');
    add('cgm_preview','只读试算，不产生待确认方案。argumentsJson 传 {changes}，结构同 cgm_propose。改特质或尺寸并指定泉时先试算，逐星查看 capacities 的 maxGeysers 后再分配，原先 0 位也可能增加。现有星图加点先试排，核对 pins 的环数和实际格距，失败则放宽环带或减少点数。');
    add('cgm_propose','仅暂存方案，不能应用。argumentsJson 传 {reason,changes:{revision,starterPlanet?,warpPlanet?,outerPlanets?,rings?,mixing?:{设置ID:档位ID},addPois?:[{id,minRing,maxRing,near?,r?,q?}],removePois?:[{id,r,q}],planets?:[{id,size?,ratio?,traits?,geysers?,minRing?,maxRing?,sunlight?,radiation?}]}}，使用本次 cgm_read 返回的实际 ID。rings 取 ringLimits 范围。光照和辐射从 skyOptions 按 value 选 ID。生态、碎片用 mixing 的 levels，允许混搭用 TryMixing。kind=biome 是生态，fragment 是碎片。设置可能性会保留当前配对。仅当玩家明确要求实际重抽且 canRollFragments 时，单独提交 changes:{revision,rerollFragments:true}，可能替换已选星球，需说明后果。资源看 resourcePois.resources，遗迹、茶壶、裂口从 specialPois 取实际 ID。支持 poiEditLimit 时增删合计不超该值，同种普通点可重复。先查 layout.placed。删除要匹配原 id,r,q，不删星球。先删后加，罗素的茶壶和时空裂口各限一个，移动须同批删旧加新。单删裂口需告知补回前不能生成。分散摆放给每项指定空格 r,q 和对应环带，pins.index 对应 addPois 下标。旧桥接仅能加最多16个不同资源。若 canPinResources，现有星图加点用 near=starter 或 warp（到传送星实际距离优先），环带始终按主星计。可同时调整外星距离，省略不变的星球列表和总环数。先 cgm_preview 查看 pins 的 ring 和 distance。告知玩家将固定为手动布局，保留未删除的点。换星、缩圈需先单独确认再定点。没有 pins 时只校验参数，不能保证自动排布成功。outerPlanets、traits、geysers 数组整体替换，addPois 则追加。未改字段省略。外星环带同时给上下限。避开混合星。手动星图不可直接重排，仅在 canPinResources 且玩家要求时增删星图点或调整指定外星的环带。逐星核对特质，不能照搬整套。预检拒绝时按 issues 中每颗星的冲突和泉位上限修订后重新提案，说明取舍，只有 pendingPlayerConfirmation=true 才请玩家确认。');
  }
  return tools;
}

export function modArgs(input:unknown){
  const {argumentsJson}=z.strictObject({argumentsJson:z.string().min(2).max(64000)}).parse(input);
  return z.record(z.string(),z.unknown()).parse(JSON.parse(argumentsJson));
}

export const DSS_HINT='DSS 已启用。只用 dss_read 和 dss_edit 原位调整当前人选，禁止重抽，即使操作失败也不得换人。先读候选。canResizeInterests=true 时用 interests 直接提交完整目标列表，例如 ["Research"] 即可把三兴趣改为单研究。旧桥接或设置不允许增减时只等量换兴趣。'+
  '受托选人或优化特质时优先正面收益，建造 ConstructionUp、研究 FastLearner、挖掘 MoleHands。长途可选 Twinkletoes，缺氧可选 DiversLung。避开负面冲突，按 traitOptions 直接换特质。每步重读 fingerprint、预算与下限，最后调点。缺能力或候选不可编辑时保留原人，说明限制。';
export const NATIVE_HINT='DSS 未启用。用原生筛选，先看兴趣、主岗能力和必要禁工。特质只需没有明显短板，普通特质即可接受，不因缺少优质特质而继续重抽。除非玩家明确点名，不指定 requiredTraits 或正面特质组合，不强求游泳等赠送技能。仅排除确实妨碍当前岗位或生存的少量特质。';

export const OPENING_HINT='先看 crew.compatibility。只有 ready 才有相应功能。选人先核对难度、禁工、特质和主岗属性。普通复制人开局默认单兴趣挖掘、建造、研究各一名，确有兼岗需求可选挖建双兴趣。不要为备用工种凑三兴趣，玩家指定或特殊路线例外，说明代价。仿生人另算。'+
  '仅当玩家要求 CGM 开局时，结合玩家对地图大小、资源丰度、温区、星际交通和挑战的偏好给方案。未说明的偏好注明假设。先 cgm_read。同时改特质和指定泉时先 cgm_preview 按变更后容量配泉，再 cgm_propose。逐项对照玩家需求，不要把旧容量当作上限。只有玩家在页面确认才写入，绝不声称已应用或生成。关闭时给原生替代。';

export const PLAY_HINT='打印、招人或自动物流问题先用 oni_query 查询 compatibility，仅 state=ready 才可用。查文档“增员时机”“打印物资”“人工运送”。'+
  '启用 DSS 时在可见打印舱查 dss_candidates，判断是否需要招人，获授权时用 oni_execute 的 dss_edit 传 candidateId,fingerprint,attributes 定制再读，不能接收。也可单独用等量 interests 列表替代 attributes，先读 availableInterests。仅玩家要求才推荐物资，用 dss_candidates 加 packages:true,offset,limit，勿把目录当成已可领取。'+
  '启用 No Manual Delivery，查 manual_delivery 传 world,x,y，可选 layer,id。授权自动化任务内，核实 sweeper_reach、库存、供电及替代路径后用同名动作传 world,x,y,layer,id,direction=store运入或pickup取出,allowManual 布尔。可选 hold:true 先等自动化、超时允许人工，须配 allowManual:true。保留原 holdStore/holdPickup 以便恢复。改后复查。缺料或无法保障时保留或恢复人工。';
