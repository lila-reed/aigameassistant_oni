import { z } from 'zod';

/** 普通维修只处理指定世界的一对已建电线。 */
interface Span {
  /** 全局世界编号。 */
  world: number;
  /** 起点横坐标。 */
  x: number;
  /** 起点纵坐标。 */
  y: number;
  /** 终点横坐标。 */
  x2: number;
  /** 终点纵坐标。 */
  y2: number;
}
/** 通过普通任务的权限门禁读写。 */
type Call = (method:string, args:Record<string,unknown>)=>Promise<any>;
/** 单次模型判断，不能指定坐标或动作。 */
type Decide = (instructions:string, evidence:unknown)=>Promise<unknown>;
const DECISION = z.strictObject({repair:z.boolean(),reason:z.string().max(240)});
const MASK = {left:1,right:2,up:4,down:8};

/** 保留与本次操作无关的分支。由宿主计算并独立校验，不让模型覆盖连接掩码。 */
export function connectedMasks(span:Span,first:number,second:number) {
  const {x,y,x2,y2}=span;
  if (Math.abs(x-x2)+Math.abs(y-y2)!==1) throw Error('必须为相邻电线');
  const bits=x!==x2 ? [MASK.right,MASK.left] : [MASK.up,MASK.down];
  if (x>x2 || y>y2) bits.reverse();
  return [first|bits[0],second|bits[1]];
}

/** 只有明确修复且唯一的一对坐标走单次决策。含歧义的请求交还常规会话。 */
export function repairSpan(prompt:string):Span | undefined {
  if (!/电线|断线/.test(prompt) || !/修复|接通|重连/.test(prompt)
    || /不[要得能许需]?修|禁止|暂缓|先别|不要接|不接|能否|如何|怎么|只读|只查|只看|仅查|仅诊断|仅检查|不动|不操作|仅建议|只分析|提醒|发消息|拆除|继续运行/.test(prompt)) return;
  const worlds = [...prompt.matchAll(/世界\s*(\d+)/g)];
  const spans = [...prompt.matchAll(/[（(](\d+)\s*[,，]\s*(\d+)[）)]\s*(?:到|至|→)\s*[（(](\d+)\s*[,，]\s*(\d+)[）)]/g)];
  if (worlds.length!==1 || spans.length!==1) return;
  const [x,y,x2,y2]=spans[0].slice(1).map(Number);
  if (Math.abs(x-x2)+Math.abs(y-y2)!==1) return;
  return {world:Number(worlds[0][1]),x,y,x2,y2};
}

/** 读取双端电路、设备和相向位，提交前再次校验存档、暂停、线路实体及原连接。 */
export async function repairWire(span:Span,decide:Decide,call:Call) {
  const {world,x,y,x2,y2}=span;
  const points=[{x,y},{x:x2,y:y2}];
  const bits=connectedMasks(span,0,0);
  /** 两格独立查询，保留玩家指定的方向。 */
  async function inspect(withPower=false) {
    const queries=[{group:'status'},{group:'difficulty'},...points.map(p=>({group:'layers',...p})),
      ...withPower ? points.flatMap(p=>[{group:'power',...p},{group:'machine',world,...p}]) : []];
    const raw=await call('oni_query',{queries});
    if (!raw.ok || raw.results.length!==queries.length) throw Error('缺少线路数据');
    const [status,difficulty,...rows]=raw.results.map((row:{data:unknown})=>row.data);
    if (!status.paused || !difficulty.colony) throw Error('必须处于暂停存档');
    const endpoints=points.map((p,i)=>{
      const cell=rows[i].items[0];
      const wire=cell?.layers?.Wire;
      if (!cell?.visible || cell.world!==world || cell.x!==p.x || cell.y!==p.y || wire?.prefab!=='Wire'
        || !Number.isInteger(wire.id) || !Number.isInteger(wire.connections)) throw Error('无法核实端点');
      return {...p,layer:'Wire',prefab:wire.prefab,complete:true,id:wire.id,mask:wire.connections,linked:!!(wire.connections & bits[i])};
    });
    // 纯电线格没有主体建筑。只展示实际设备，避免把 machine 的缺省提示当成线路缺失。
    const [powerA,deviceA,powerB,deviceB]=rows.slice(2);
    const devices=[deviceA,deviceB].filter(d=>d?.found).map(d=>({
      x:d.x,y:d.y,prefab:d.prefabId,powered:d.details?.powered,wattsUsed:d.details?.wattsUsed,
    }));
    return {colony:difficulty.colony,endpoints,circuits:[powerA,powerB],devices};
  }
  const before=await inspect(true);
  if (before.endpoints.some(p=>p.linked)) return '未执行，指定两端没有同时断开，请先复查线路。';
  const expected=connectedMasks(span,before.endpoints[0].mask,before.endpoints[1].mask);
  const items=before.endpoints.map(p=>({x:p.x,y:p.y,world,layers:{
    Wire:{id:p.id,prefab:p.prefab,complete:p.complete,connections:p.mask},
  }}));
  const choice=DECISION.parse(await decide(
    '请判断玩家是否要求修复指定的一处断线。已暂停，layers.items 来自当前存档的 layers 查询，已核实两端均为已建电线且相向位已断。circuits 是两端电路，devices 只列实际设备。若玩家明确要求接通且附加条件满足，返回 {"repair":true,"reason":"简要依据"}。未授权、只咨询、条件未满足或有歧义则 repair 为 false。不得扩大范围。',
    {span,layers:{items},circuits:before.circuits,devices:before.devices,expectedConnectedMasks:expected}));
  if (!choice.repair) return '未执行，'+choice.reason;
  const current=await inspect();
  if (before.colony!==current.colony || JSON.stringify(before.endpoints)!==JSON.stringify(current.endpoints))
    return '未执行，存档或线路已变化。';
  const result=await call('oni_execute',{actions:[{action:'connect',args:{...span,layer:'Wire',connected:true}}]});
  if (!result.ok) return '执行受阻，请复查两端。';
  const after=await inspect();
  if (after.colony!==before.colony || !after.endpoints.every((p,i)=>p.id===before.endpoints[i].id && p.mask===expected[i]))
    return '回读受阻，无法确认连接，请勿重复提交。';
  return '已接通指定电线，两端连接位 '+before.endpoints.map(p=>p.mask).join('/')+' → '+after.endpoints.map(p=>p.mask).join('/')+
    '。仍暂停，需获准运行后复核负载供电、功耗和下游实际状态。';
}
