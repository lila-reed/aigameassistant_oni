import type {OniTransport} from './transport.js';

type Query = {group:string;[key:string]:unknown};
type Point = {x:number;y:number};
type Site = Point & {prefab:string;id:number;world:number;enabled?:boolean};
type Scope = {saveId?:string;session?:string;world?:number};
export interface ColonyPatrol {
  cycle:number;
  seconds:number;
  world:number;
  sampledBuildings:number;
  totalBuildings:number;
  partial:boolean;
  podDueAt?:number;
  notes:string[];
}
/** 同档本周期已查时不重抽。冷却结束、切世界、重载或回退后，下次调用重新核实。 */
export function patrolDue(previous:unknown,session:string,now:{cycle:number;timeSeconds:number;world:number}){
  if(!previous||typeof previous!=='object')return true;
  const last=previous as Partial<ColonyPatrol>&{session?:string};
  return last.session!==session||last.world!==now.world||last.cycle!==now.cycle||
    typeof last.seconds!=='number'||!Number.isFinite(last.seconds)||last.seconds>now.timeSeconds||
    (typeof last.podDueAt==='number'&&now.timeSeconds>=last.podDueAt);
}
const xy=({x,y}:Point)=>'('+x+','+y+')';
const grid=(p:any)=>p?.connected===true&&Number.isSafeInteger(p.circuit)?'，电网'+p.circuit:'';
const at=(group:string,{x,y}:Point):Query=>({group,x,y});
const validPoint=(t:any)=>Number.isSafeInteger(t?.x)&&Number.isSafeInteger(t?.y);
const PAGE=200;
const MAX_PAGES=12;
const fuels:Record<string,string>={Generator:'煤机',HydrogenGenerator:'氢机',PetroleumGenerator:'石油机',MethaneGenerator:'天然气机'};

/**
 * 只读、单次暂停快照。首尾校验身份和模拟时刻，限制全图分页、每类抽查数和二次查物数。
 * 仅输出固定判断和原生数值，不传播存档名、道具名、账号或任意游戏文本。
 */
export async function readColonyPatrol(transport:Pick<OniTransport,'call'>,signal:AbortSignal,scope:Scope={}):Promise<ColonyPatrol> {
  let partial=false;
  const ask=async(q:Query[])=>{
    const data:any[]=[];
    for(let i=0;i<q.length;i+=16){
      signal.throwIfAborted();
      const queries=q.slice(i,i+16);
      const answer=await transport.call('oni_query',{queries},signal);
      signal.throwIfAborted();
      const rows=(answer.data as any)?.results;
      if(!Array.isArray(rows)||rows.length!==queries.length)throw Error('巡检回执不完整');
      for(const [j,row] of rows.entries()){
        if(!row || row.group!==queries[j].group || row.error || !row.data){
          partial=true;
          data.push(undefined);
        }else data.push(row.data);
      }
    }
    return data;
  };
  const stamp=[{group:'status'},{group:'difficulty'}];
  const page=(n:number)=>({group:'buildings',offset:n*PAGE,limit:PAGE});
  const [s,id,pod,first,crew]=await ask([...stamp,{group:'printing_pod'},page(0),{group:'crew'}]);
  if(s?.paused!==true || !Number.isFinite(s.timeSeconds)|| !Number.isSafeInteger(s.activeWorld)||
    !Number.isSafeInteger(s.cycle)||!id?.session||!id.saveId||
    (scope.session!==undefined && scope.session!==id.session)||
    (scope.saveId!==undefined && scope.saveId!==id.saveId)||
    (scope.world!==undefined && scope.world!==s.activeWorld))throw Error('巡检需要同一档位、世界和暂停现场');
  const world:number=s.activeWorld;
  const notes:string[]=[];
  const total=first?.total;
  if(!Number.isSafeInteger(total)||total<0)throw Error('巡检无法确认建筑分页');
  const pages=Math.ceil(total/PAGE);
  const count=Math.min(pages,MAX_PAGES);
  // 大型后期世界每轮轮换可见建筑页，始终按抽样处理，不据此断言不存在某种建筑。
  const offset=pages>MAX_PAGES ? ((s.cycle-1)*(MAX_PAGES-1))%(pages-1) : 0;
  const others=Array.from({length:Math.max(0,count-1)},(_,i)=>1+(offset+i)%(pages-1));
  const inventory=[first];
  for(let i=0;i<others.length;i+=4)inventory.push(...await ask(others.slice(i,i+4).map(page)));
  const sites=new Map<number,Site>();
  for(const item of inventory){
    if(item?.total!==total||!Array.isArray(item?.items)){partial=true;continue;}
    for(const b of item.items){
      if(!Number.isSafeInteger(b?.id)||!Number.isSafeInteger(b?.world)||!validPoint(b)||typeof b.prefab!=='string'){
        partial=true;continue;
      }
      sites.set(b.id,b);
    }
  }
  if(sites.size!==total)partial=true;
  const local=[...sites.values()].filter(b=>b.world===world);
  const take=(pool:Site[],limit:number)=>{
    if(pool.length<=limit)return pool;
    partial=true;
    return Array.from({length:limit},(_,i)=>pool[((s.cycle-1)*limit+i)%pool.length]);
  };
  const assigned=new Set<number>((Array.isArray(crew?.items)?crew.items:[]).map((t:any)=>t?.bedId).filter(Number.isSafeInteger));
  const beds=local.filter(b=>assigned.has(b.id)||['Bed','LuxuryBed'].includes(b.prefab));
  const used=beds.filter(b=>assigned.has(b.id));
  if(used.length<assigned.size)partial=true;
  const roomChecks=[
    {label:used.length?'分配床位':'床',pool:used.length?used:beds,ids:['Barracks','Bedroom','Private Bedroom','PrivateBedroom']},
    {label:'未禁用厕所',pool:local.filter(b=>['Outhouse','FlushToilet'].includes(b.prefab)&&b.enabled!==false),ids:['Latrine','PlumbedBathroom']},
  ];
  const probes:Query[]=[];
  const read=(q:Query)=>probes.push(q)-1;
  const rooms=roomChecks.map(c=>({...c,spots:take(c.pool,8)
    .map(b=>({b,index:read({...at('room',b),world})}))}));
  const pens=take(local.filter(b=>b.prefab==='RanchStation'),3).map(b=>({b,index:read({...at('room',b),world})}));
  const meat=pens.length?read({group:'pickup_stacks',world,prefab:'Meat',limit:24}):-1;
  const logistics=pens.length?['SolidTransferArm','SolidConduitInbox','SolidConduit'].map(prefab=>read({group:'blueprint',prefab})):[];
  const engines=take(local.filter(b=>Object.hasOwn(fuels,b.prefab)),8).map(b=>({
    b,machine:read({...at('machine',b),world}),power:read(at('power',b)),
  }));
  const batteries=engines.length?take(local.filter(b=>b.prefab==='BatterySmart'),4).map(b=>({
    b,settings:read({...at('device_settings',b),world}),power:read(at('power',b)),
  })):[];
  const oxygen=take(local.filter(b=>b.prefab==='Electrolyzer'),3).map(b=>({
    b,index:read({group:'layers',x:Math.max(0,b.x-3),y:Math.max(0,b.y-3),width:7,height:8}),
  }));
  const worn=read({group:'pickup_stacks',world,prefab:'Worn_Atmo_Suit',limit:6});
  const data=await ask(probes);
  for(const {label,spots,ids} of rooms){
    if(!spots.length)continue;
    const neutral:Site[]=[];
    let recognized=0;
    for(const {b,index} of spots){
      const room=data[index];
      if(room?.found!==true||room.world!==world||room.x!==b.x||room.y!==b.y)continue;
      if(room.roomTypeId==='Neutral')neutral.push(b);
      if(ids.includes(room.roomTypeId))recognized++;
    }
    const unknown=spots.length-recognized-neutral.length;
    if(unknown)partial=true;
    notes.push(label+'抽查'+spots.length+'处，匹配专用房'+recognized+
      (neutral.length?'，杂间'+neutral.length+'处如'+xy(neutral[0])+'，查门墙、面积和冲突设施，整改后复查 room':'')+
      (unknown?'，待核'+unknown+'处':'')+'。');
  }
  const transfers:{source:Point;loader:Site}[]=[];
  const stacks=data[meat];
  if(pens.length&&(!Array.isArray(stacks?.items)||stacks.total>stacks.items.length))partial=true;
  for(const {b,index} of pens){
    const r=data[index];
    if(!r?.found||r.world!==world||r.x!==b.x||r.y!==b.y||r.roomTypeId!=='CreaturePen'){
      notes.push('梳理站'+xy(b)+'未确认畜舍，查 room 和封边。');partial=true;continue;
    }
    if(![r.minX,r.maxX,r.minY,r.maxY].every(Number.isSafeInteger)||r.minX>b.x||r.maxX<b.x||r.minY>b.y||r.maxY<b.y){
      notes.push('畜舍'+xy(b)+'边界待核。');partial=true;continue;
    }
    const inBounds=(t:Point)=>t.x>=r.minX&&t.x<=r.maxX&&t.y>=r.minY&&t.y<=r.maxY;
    const inside=local.filter(inBounds);
    const n=(name:string)=>inside.filter(t=>t.prefab===name).length;
    notes.push('畜舍'+xy(b)+'外接矩形内见清扫器'+n('SolidTransferArm')+'、装载器'+n('SolidConduitInbox')+
      '、固体轨道'+n('SolidConduit')+'格。核室外设备、覆盖与肉蛋实际去向，未确认收肉前先隔离。');
    const source=stacks?.items?.find?.((t:any)=>t?.world===world&&validPoint(t)&&t.prefab==='Meat'&&
      t.location==='ground'&&t.massKg>0&&inBounds(t));
    if(source){
      notes.push('畜舍范围内有落地生肉'+xy(source)+'，立即核同栏取食风险和接货人。');
      // 外接矩形及最近装载器只是线索。即使覆盖，两端过滤、供电、取货和到货仍需跟踪。
      const distance=(t:Point)=>Math.max(Math.abs(t.x-source.x),Math.abs(t.y-source.y));
      const loader=local.filter(t=>t.prefab==='SolidConduitInbox'&&distance(t)<=8)
        .sort((a,b)=>distance(a)-distance(b))[0];
      if(loader)transfers.push({source,loader});
    }
  }
  const missingTech=logistics.some(i=>data[i]?.techComplete===false);
  const missingSkill=logistics.some(i=>data[i]?.constructionSkill?.perkId==='ConveyorBuild'&&
    data[i]?.constructionSkill?.availableInWorld===false);
  if(missingTech||missingSkill)notes.push('运输改造待办：'+[missingTech?'补齐科技':'',missingSkill?'培养有 ConveyorBuild 的工程师':''].filter(Boolean).join('、')+'。先核士气和材料，保留人工收运。');
  for(const {b,machine,power} of engines){
    const m=data[machine],p=data[power];
    const port=m?.details?.logicPorts?.find?.((t:any)=>t?.direction==='input');
    if(!m?.found||m.world!==world||m.x!==b.x||m.y!==b.y||m.prefabId!==b.prefab||
      typeof port?.hasWire!=='boolean'||typeof m.working!=='boolean'){
      partial=true;notes.push(fuels[b.prefab]+xy(b)+'控制待核。');continue;
    }
    const full=p?.connected===true&&p.capacityJ>0&&p.storedJ>=p.capacityJ;
    const disabled=m.details.falseFlags?.includes?.('building_enabled');
    const lamp=port.logic?.initialized===true?port.logic.signal:undefined;
    const state=disabled?'已禁用':m.working?(full?'满电仍运行，复测耗料及余量出口':'运行'):'停机';
    const wiring=port.hasWire?(lamp===0?'红信号':lamp===1?'绿信号':'已接线'):'未接信号线';
    notes.push(fuels[b.prefab]+xy(b)+grid(p)+'，'+wiring+'，'+state+'。');
  }
  for(const {b,settings,power} of batteries){
    const t=data[settings];
    const low=t?.activateAtOrBelowPercent,high=t?.deactivateAtOrAbovePercent;
    if(t?.kind!=='smart_battery'||t.id!==b.id||t.world!==world||t.x!==b.x||t.y!==b.y||
      !Number.isFinite(low)||!Number.isFinite(high)){partial=true;continue;}
    notes.push('智能电池'+xy(b)+grid(data[power])+'，设定'+low+'%启、'+high+'%停，需沿信号线核对机组并实测。');
  }
  const candidates=new Map<number,{point:Point;station:Site}>();
  for(const {b,index} of oxygen){
    const tiles=data[index]?.items;
    if(!Array.isArray(tiles)||tiles.length!==56){partial=true;continue;}
    const nearby=tiles.filter((t:any)=>t?.visible===true&&t.world===world&&validPoint(t));
    if(nearby.length!==tiles.length)partial=true;
    const items=nearby.filter((t:any)=>Number.isSafeInteger(t.layers?.Pickupables?.id)&&t.layers.Pickupables.id>0);
    if(items.length>6)partial=true;
    for(const tile of items.slice(0,6)){
      candidates.set(tile.layers.Pickupables.id,{point:tile,station:b});
    }
  }
  const picks=[...candidates];
  const results=await ask([...picks.map(([id])=>({group:'items',id})),
    ...transfers.map(({source,loader})=>({...at('sweeper_reach',source),world,toX:loader.x,toY:loader.y})),...stamp]);
  const [end,last]=results.slice(-2);
  if(end?.paused!==true||end.timeSeconds!==s.timeSeconds||end.activeWorld!==world||last?.session!==id.session||
    last?.saveId!==id.saveId)throw Error('巡检期间档位、世界或时刻已变化');
  for(const [i,{source,loader}] of transfers.entries()){
    const r=results[picks.length+i];
    if(r?.world!==world||r.x!==source.x||r.y!==source.y||r.toX!==loader.x||r.toY!==loader.y||
      !Number.isSafeInteger(r.both)){partial=true;continue;}
    notes.push('生肉'+xy(source)+'与附近装载器'+xy(loader)+'两端均覆盖的清扫器'+r.both+'台，核过滤、供电和实际到货。');
  }
  const debris=new Map<Site,string[]>();
  for(const [i,[itemId,{point,station}]] of picks.entries()){
    const t=results[i]?.items?.find?.((v:any)=>v?.id===itemId&&v.world===world&&v.x===point.x&&v.y===point.y);
    if(!t){partial=true;continue;}
    if(t.location==='ground'&&Number.isFinite(t.massKg)&&t.massKg>0)
      debris.set(station,[...(debris.get(station)??[]),xy(point)]);
  }
  for(const {b} of oxygen){
    const piles=debris.get(b);
    notes.push('电解器'+xy(b)+'近区抽查'+(piles?.length?'见地面堆'+piles.slice(0,3).join('')+'，核舱界与用途，封口前清场':'未确认落地物，仍须逐舱核实')+'。');
  }
  const pile=data[worn]?.items?.find?.((v:any)=>v?.prefab==='Worn_Atmo_Suit'&&v.world===world&&v.location==='ground'&&validPoint(v));
  if(pile)notes.push('发现磨损气压服'+xy(pile)+'，核维修和替补。');
  let podDueAt:number|undefined;
  if(pod?.state==='ready'&&pod.immigrantsAvailable===true&&pod.telepadOperational===true)
    notes.push(pod.screenOpen===true?'打印舱界面已开启，保留玩家选择。':'打印舱已就绪，满编也评估补给。物资包需玩家领取，无授权不开舱。');
  else if(pod?.telepadOperational===false)notes.push('当前世界打印舱不可运行，查设备与世界。');
  else if(pod?.state==='cooldown'&&pod.immigrantsAvailable===false&&Number.isFinite(pod.timeRemaining)&&pod.timeRemaining>0){
    podDueAt=s.timeSeconds+pod.timeRemaining;
    notes.push('打印舱剩余约'+Math.ceil(pod.timeRemaining)+'游戏秒，到期复查。');
  }
  else {partial=true;notes.push('打印舱状态待核。');}
  return {cycle:s.cycle,seconds:s.timeSeconds,world,sampledBuildings:sites.size,totalBuildings:total,partial,podDueAt,notes};
}
