import {z} from 'zod';
import type {OniTransport} from './transport.js';
import type {RouteCell} from './shift_routes.js';
import {budgetFor} from './plan_budget.js';
import {compileHydraSlimBatch,hydraSlimDirectory} from './colony_blueprint.js';

const identifier=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const selection=z.strictObject({
  id:z.literal('hydra_slim'), fingerprint:z.string().regex(/^[0-9a-f]{16}$/),
  world:z.int().nonnegative(), x:z.int().nonnegative(), y:z.int().nonnegative(),
  numbers:z.array(z.int().positive()).min(1).max(16),
  materialMap:z.record(identifier,identifier).optional(),
});

/** 模型只选图纸、地点、显式序号和材料。端点、支撑和库存均用本次原生回读，预检不下单。 */
export async function preflightColonyBuild(input: unknown, transport: Pick<OniTransport,'call'>, signal:AbortSignal) {
  const parsed=z.strictObject({blueprint:selection}).safeParse(input);
  if(!parsed.success)throw Error('需单独提交 blueprint，包含 id、fingerprint、world、x、y、numbers 和可选 materialMap。');
  const {fingerprint,world,x,y,numbers,materialMap}=parsed.data.blueprint;
  const source=hydraSlimDirectory();
  if(source.fingerprint!==fingerprint)throw Error('图纸版本不符，请重新查 parts。');
  const [width,height]=source.size;
  const request={world,x,y,numbers,materialMap};
  // 坐标、序号、源材料不匹配时无需接触游戏。
  compileHydraSlimBatch(request);
  async function read(queries:Record<string,unknown>[]) {
    signal.throwIfAborted();
    const result=await transport.call('oni_query',{queries},signal);
    signal.throwIfAborted();
    const rows=(result.data as any)?.results;
    if(!Array.isArray(rows)||rows.length!==queries.length)throw Error('原生预检数据不全。');
    const bad=rows.findIndex(r=>r?.error||!r?.data);
    if(bad!==-1)throw Error((queries[bad].group==='layers'?'占地':('图项 '+numbers[bad]))+' 预检失败 '+String(rows[bad]?.error??''));
    if(!result.ok)throw Error('原生预检失败。');
    return rows.map(r=>r.data);
  }
  const [status,area]=await read([{group:'status'},{group:'layers',x,y,width,height}]);
  if(status?.activeWorld!==world)throw Error('活动世界与施工世界不符，请重新读取位置。');
  if(status?.inventoryReady!==true)throw Error('当前世界库存扫描尚未完成，暂不能核实建材。');
  const existing:RouteCell[]=area?.items;
  if(!Array.isArray(existing)||existing.length!==width*height||
     existing.some(c=>c?.visible!==true||c.world!==world||c.x<x||c.x>=x+width||c.y<y||c.y>=y+height)||
     new Set(existing.map(c=>c.x+','+c.y)).size!==width*height)throw Error('图纸区域有隐藏、缺失、重复或跨世界格。');
  const {orders,links}=compileHydraSlimBatch({...request,existing});
  const sites=await read(orders.map(({args:{world,x,y,prefab,orientation}})=>({group:'build_check',world,x,y,prefab,orientation})));
  const budget=budgetFor(sites.map((v,i)=>{
    const item=orders[i], label='图项 '+item.number+' '+item.preview+' ';
    if(!v.allowed)throw Error(label+(v.reason||'占地未获原生许可。'));
    if(!v.techComplete)throw Error(label+'未确认科技已解锁。');
    if(!v.inventoryReady)throw Error(label+'材料库存扫描未就绪。');
    if(!v.ready)throw Error(label+'建造菜单未就绪，requirements='+(v.requirements??'未知')+
      (v.requirements==='Materials'?'。核对原生可用建材及在途用量，待库存刷新再查。':'。')+
      'reachable 仅检查是否有人能站到锚点，不判定邻格施工。');
    if(v.orientation!==item.args.orientation)throw Error(label+'原生朝向与图纸不符。');
    if(v.constructionSkill?.required&&v.constructionSkill.availableInWorld!==true)
      throw Error(label+'需要施工技能 '+v.constructionSkill.perkId);
    if(v.pendingDig||v.wouldDig||!Array.isArray(v.missingSupport)||v.missingSupport.length||
        !Array.isArray(v.undermines)||v.undermines.length)throw Error(label+'请先完成开挖并核对上下支撑。');
    if(!Array.isArray(v.offsets)||v.offsets.length!==item.footprint.offsets.length||
       !item.footprint.offsets.every(([dx,dy])=>v.offsets.some((o:any)=>o?.x===dx&&o?.y===dy)))
      throw Error(label+'原生占地与图纸不符。');
    if(!Array.isArray(v.massKg)||v.massKg.length!==item.args.materials.length)
      throw Error(label+'原生材料质量与分类数量不匹配。');
    return {...v,id:String(item.number),prefab:item.args.prefab,materials:item.args.materials};
  }));
  if(!budget.ok)throw Error('整批材料不足或类型不匹配 '+budget.reasons.join('，'));
  return {actions:orders.map(({action,args})=>({action,args})),links,numbers};
}
