import {z} from 'zod';

const cell = z.tuple([z.int().nonnegative(),z.int().nonnegative()]);
const group = z.strictObject({
  action:z.enum(['build','plant','priority','harvest','mop','cancel_mop']),
  args:z.looseObject({world:z.int().nonnegative(),points:z.array(cell).min(1).max(16)}),
});
const priorityMustBeSeparate = new Set(['build','build_line','dig_area','deconstruct_layer']);

function rejectInlinePriority(item:any) {
  if(priorityMustBeSeparate.has(item?.action) && item?.args && Object.hasOwn(item.args,'priority'))
    throw Error(`${item.action} 的 args 不接受 priority。请先单独提交原生订单，再用 priority(world,x,y,priority) 或 priority 的 points 批次调整；仅在目标格实际有可调整对象时使用。`);
}

/** 仅把 plant_seeds 的返回字段转换成 plant 要求的参数；不猜测植物或种子 ID。 */
function seedArgument(item:any) {
  if(item?.action!=='plant' || !item.args || !Object.hasOwn(item.args,'seedId'))return item;
  const {seedId,...args}=item.args;
  if(typeof seedId!=='string'||!seedId.trim()||Object.hasOwn(args,'seed'))
    throw Error('plant 只传一个非空字符串 seed，值取自 plant_seeds 的 seedId。');
  return {...item,args:{...args,seed:seedId}};
}

/** 保持原次序，一格一个原生订单，后续仍走完整授权和批量校验。 */
export function expandColonyPoints(actions:unknown) {
  if(!Array.isArray(actions))return actions;
  if(actions.length>16)throw Error('单次最多 16 项。');
  const expanded=[];
  for(const raw of actions) {
    const item=seedArgument(raw);
    rejectInlinePriority(item);
    if(!item?.args||!Object.hasOwn(item.args,'points'))expanded.push(item);
    else {
      const parsed=group.safeParse(item);
      if(!parsed.success)throw Error('points 只可用于 build、plant、priority、harvest、mop、cancel_mop，须同时传 world 和 1–16 对整数坐标。');
      const {action,args}=parsed.data;
      if(['x','y','x2','y2','connections','guard'].some(key=>Object.hasOwn(args,key)))
        throw Error('points 必须替代单点坐标，不能传连接位或操作凭证。');
      const {points,...common}=args;
      if((action==='mop'||action==='cancel_mop')&&Object.keys(common).some(key=>key!=='world'))
        throw Error('批量拖地或撤单仅传 world 和 points。');
      if(new Set(points.map(([x,y])=>x+','+y)).size!==points.length)throw Error('points 中存在重复坐标。');
      for(const [x,y] of points)expanded.push({action,args:{...common,x,y}});
    }
    if(expanded.length>16)throw Error('展开坐标后超过 16 项，请拆分批次。');
  }
  return expanded;
}
