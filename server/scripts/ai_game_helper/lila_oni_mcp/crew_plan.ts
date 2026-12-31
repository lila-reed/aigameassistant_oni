import { z } from 'zod';
import { schedulePlan } from './opening_settings.js';

/** 新成员的默认值与已有复制人的个人设置使用不同参数。 */
const ID=z.string().trim().min(1).max(160);
const DEFAULT_SETTINGS={
  schedule_plan:schedulePlan,
  duplicant_default_priority:z.strictObject({choreGroup:ID,priority:z.int().min(0).max(5)}),
  duplicant_default_diet:z.strictObject({tag:ID,permitted:z.boolean()}),
  door_default_permission:z.strictObject({world:z.int().nonnegative(),x:z.int().nonnegative(),y:z.int().nonnegative(),
    layer:ID.optional(),tag:ID,permission:z.enum(['Both','GoLeft','GoRight','Neither'])}),
};

/** 在任何写入发生前整批检查参数，最终有效性由游戏现场复核。 */
export function validateDefaultAction(action:string,args:unknown){
  if(!Object.hasOwn(DEFAULT_SETTINGS,action))return;
  const result=DEFAULT_SETTINGS[action as keyof typeof DEFAULT_SETTINGS].safeParse(args);
  if(!result.success){
    const issue=result.error.issues[0];
    throw new Error(action+' 参数 '+(issue.path.join('.')||'args')+' 不合法，请用 oni_catalog 核对参数。');
  }
}

type JsonObject = Record<string, unknown>;
type CrewAction = { action: 'rename' | 'schedule' | 'work_priority'; args: JsonObject };

const MAX_ACTIONS = 16;

/** 以当前殖民地证据为边界，规划并执行一次经严格校验的复制人管理决策。 */
export async function crewPlan(
  prompt: string,
  decide: (instructions: string, evidence: unknown) => Promise<unknown>,
  call: (method: string, args: Record<string, unknown>) => Promise<any>,
): Promise<string> {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) return '未执行：任务说明为空或过长。';

  const initial = await readCrew(call);
  const compact = initial.map(dupe => ({
    id: dupe.id,
    name: dupe.name,
    ...(dupe.prefab ? { prefab: dupe.prefab } : {}),
    attributes: dupe.attributes,
    skills: dupe.skills,
    workPriorities: dupe.workPriorities,
    schedule: dupe.schedule,
  }));
  if (compact.length === 0) return '未执行：当前没有可管理的存活复制人。';

  const instructions = [
    '根据用户任务和给出的复制人证据，决定是否需要执行复制人改名、作息错峰或任务类别优先级调整。只规划明确属于用户任务的最小必要改动；证据不足或任务不涉及这些操作时返回空 actions。',
    '只返回 JSON 对象：{"actions":[...] }，最多 16 项。允许：',
    '- {"action":"rename","args":{"id":复制人数字ID,"name":"新名字"}}',
    '- {"action":"schedule","args":{"id":复制人数字ID,"offset":0到23整数}}，可找回 MCP 标记对应的原日程时相对原表整体顺移，不累加，0 回原表。否则相对当前表。每 24 格独立轮转，仿生人 72 格表须核三天的维护窗口。偏移不增加睡眠或休息格。',
    '- {"action":"work_priority","args":{"id":复制人数字ID,"categories":[可用工作类别ID...],"priority":0到5整数}}；一次可给同一人多个类别。',
    'categories 只能选该复制人 workPriorities 对象中已有的类别键。不要发明 ID、动作、字段或证据；不要输出解释文字。',
    '用户任务只授权对应类型的操作。优先级 3 普通、4 高、5 最高，不禁用基本工作。若原表不明且偏移要求有歧义，保留现状。',
  ].join('\n');
  let raw: unknown;
  try { raw = await decide(instructions, compact); }
  catch { return '未执行：模型未返回可用的决策，请检查模型连接和输出格式。'; }

  let actions: CrewAction[];
  try { actions = validateDecision(raw, initial); }
  catch (error) { return `未执行：决策格式或权限校验失败（${message(error)}）。`; }
  if (actions.some(({action}) => !(action === 'rename' ? /改名|重命名|命名/ : action === 'schedule' ? /作息|排班|错开|错峰/ : /优先级|分工/).test(prompt)))
    return '未执行：方案包含未请求的操作类型。';
  if (actions.length === 0) return '未执行：没有需要调整的复制人事项。';

  try {
    await call('oni_execute', { actions });
  } catch (error) {
    return `执行受阻：${message(error)}。未能确认本批操作完成。`;
  }

  let updated: Crew[];
  try { updated = await readCrew(call); }
  catch (error) { return `已提交 ${actions.length} 项操作，但回读受阻：${message(error)}。`; }

  const byId = new Map(updated.map(dupe => [dupe.id, dupe]));
  let mismatched = false;
  const lines = actions.map(action => {
    const dupe = byId.get(action.args.id as number);
    const before = initial.find(person => person.id === action.args.id)!;
    if (!matches(action, before, dupe)) mismatched = true;
    if (!dupe) return `ID ${action.args.id}：操作后未在存活复制人列表中找到，无法回读。`;
    if (action.action === 'rename') return `${dupe.name}（ID ${dupe.id}）：姓名已回读。`;
    if (action.action === 'schedule') return `${dupe.name}（ID ${dupe.id}）：作息 ${dupe.schedule?.name ?? '不可用'}，偏移 ${action.args.offset} 小时。`;
    const categories = action.args.categories as string[];
    const values = categories.map(category => `${category}=${String(dupe.workPriorities[category] ?? '未回读')}`);
    return `${dupe.name}（ID ${dupe.id}）：任务优先级 ${values.join('、')}。`;
  });
  if (mismatched) return '执行受阻：回读状态与预期不一致，请核对已提交的操作。\n' + lines.join('\n');
  return `已提交并回读 ${actions.length} 项操作：\n${lines.join('\n')}`;
}

/** 只读预检管理操作，返回规范化参数，不生成施工票据，也不执行写入。 */
export async function previewManagement(input:JsonObject,call:Parameters<typeof crewPlan>[2]) {
  if(Object.keys(input).some(key=>key!=='op'&&key!=='actions') ||
    !Array.isArray(input.actions)||!input.actions.length||input.actions.length>MAX_ACTIONS)
    throw new Error('管理预检仅传 {actions:[{action,args}]}，每批 1–16 项。施工用 {op:"validate",world,steps}。挖掘步骤传 {action:"dig",x,y}，确认允许挖掘再在顶层设 allowDig:true。');
  // 仅预览接受旧的扁平 type 写法，执行接口仍严格校验 action 和 args。
  const rows=input.actions.map((item,index)=>{
    if(!isObject(item))throw new Error('第 '+(index+1)+' 项须为动作对象。');
    if(!['rename','schedule','work_priority','disinfection',...Object.keys(DEFAULT_SETTINGS)].includes(String(item.type??item.action)))
      throw new Error('第 '+(index+1)+' 项不支持。管理预检支持 rename、schedule、schedule_plan、work_priority、disinfection 和新复制人默认设置。建造和挖掘请传 {op:"validate",world,steps}。');
    if('type' in item){
      const {type,...args}=item;
      return {action:type,args};
    }
    return item;
  });
  const crew=rows.some(row=>['rename','schedule','work_priority'].includes(String(row.action)))?await readCrew(call):[];
  const byId=new Map(crew.map(item=>[item.id,item]));
  const actions=rows.map((row,index)=>{
    try {
      if(typeof row.action==='string' && Object.hasOwn(DEFAULT_SETTINGS,row.action)){
        exactKeys(row,['action','args']);
        validateDefaultAction(row.action,row.args);
        return row;
      }
      if(row.action==='disinfection'){
        exactKeys(row,['action','args']);
        if(!isObject(row.args)||typeof row.args.enabled!=='boolean')throw new Error('全局自动消毒需要 enabled 布尔值。');
        exactKeys(row.args,['enabled']);
        return row;
      }
      return validateCrewAction(row,byId);
    }catch(error){throw new Error('第 '+(index+1)+' 项：'+message(error));}
  });
  return {actions,executed:false,hint:'仅校验参数和复制人资料，未执行。工作组、食物标签和门禁以现场查询为准。获授权后将 actions 交给 oni_execute，随后回读。'};
}

/** 回读姓名、每项优先级和实际日程格，避免仅凭成功回执报告完成。 */
function matches(action: CrewAction, before: Crew, after?: Crew): boolean {
  if (!after) return false;
  if (action.action === 'rename') return after.name === action.args.name;
  if (action.action === 'work_priority') return (action.args.categories as string[]).every(key => after.workPriorities[key] === action.args.priority);
  if (!before.schedule || !after.schedule || before.schedule.blocks.length !== after.schedule.blocks.length) return false;
  const previous = Number(before.schedule.name.match(/^\[MCP crew:[A-F0-9]+:(\d{2})\]$/)?.[1] ?? 0);
  const delta = Number(action.args.offset) - previous;
  return after.schedule.blocks.every((block,i) => block === before.schedule!.blocks[i - i%24 + (i%24 - delta + 24)%24]);
}

/** 实机复制人的可编辑属性和当前日程。 */
interface Crew {
  id: number;
  name: string;
  prefab?: string;
  attributes: JsonObject;
  skills: unknown[];
  workPriorities: Record<string, number>;
  schedule: { name: string; blocks: unknown[] } | null;
}

/** 读取唯一 crew 分组并规范化字段，忽略无法安全识别的条目。 */
async function readCrew(call: (method: string, args: Record<string, unknown>) => Promise<any>): Promise<Crew[]> {
  const reply = await call('oni_query', { queries: [{ group: 'crew' }] });
  const row = Array.isArray(reply?.results) ? reply.results.find((item: any) => item?.group === 'crew') : undefined;
  const items = row?.data?.items;
  if (!Array.isArray(items)) throw new Error('复制人查询未返回 items');
  return items.filter((item: any) => Number.isInteger(item?.id) && typeof item?.name === 'string').map((item: any) => ({
    id: item.id,
    name: item.name,
    ...(typeof item.prefab === 'string' ? { prefab: item.prefab } : {}),
    attributes: isObject(item.attributes) ? item.attributes : {},
    skills: Array.isArray(item.skills) ? item.skills : [],
    workPriorities: numericMap(item.workPriorities),
    schedule: isObject(item.schedule) && typeof item.schedule.name === 'string' && Array.isArray(item.schedule.blocks)
      ? { name: item.schedule.name, blocks: item.schedule.blocks }
      : null,
  }));
}

/** 只允许白名单动作、白名单人选和查询中真实存在的工作类别。 */
function validateDecision(raw: unknown, crew: Crew[]): CrewAction[] {
  if (!isObject(raw) || Object.keys(raw).some(key => key !== 'actions') || !Array.isArray(raw.actions) || raw.actions.length > MAX_ACTIONS)
    throw new Error('需要仅含 actions 数组且不超过 16 项的 JSON 对象');
  const byId = new Map(crew.map(item => [item.id, item]));
  return raw.actions.map((value, index) => {
    try { return validateCrewAction(value, byId); }
    catch (error) { throw new Error('第 '+(index+1)+' 项：'+message(error)); }
  });
}

/** 直接决策和只读预检使用同一份复制人参数校验。 */
function validateCrewAction(value: unknown, byId: Map<number,Crew>): CrewAction {
  if (!isObject(value) || Object.keys(value).some(key => key !== 'action' && key !== 'args') || !isObject(value.args))
    throw new Error('结构无效');
  if (value.action !== 'rename' && value.action !== 'schedule' && value.action !== 'work_priority')
    throw new Error('动作不允许');
  const args = value.args;
  if (!Number.isInteger(args.id) || !byId.has(args.id as number)) throw new Error('复制人 ID 不在查询证据中');
  const dupe = byId.get(args.id as number)!;
  if (value.action === 'rename') {
    exactKeys(args, ['id', 'name']);
    if (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 40 || /[<>\u0000-\u001f]/.test(args.name)) throw new Error('改名不符合安全长度或字符限制');
    return { action: 'rename', args: { id: dupe.id, name: args.name.trim() } };
  }
  if (value.action === 'schedule') {
    exactKeys(args, ['id', 'offset']);
    if (!Number.isInteger(args.offset) || (args.offset as number) < 0 || (args.offset as number) > 23) throw new Error('作息 offset 必须是 0..23 整数');
    if (!dupe.schedule || dupe.schedule.blocks.length < 24 || dupe.schedule.blocks.length % 24 !== 0) throw new Error('该复制人缺少可用完整日程');
    return { action: 'schedule', args: { id: dupe.id, offset: args.offset as number } };
  }
  if (value.action === 'work_priority') {
    exactKeys(args, ['id', 'categories', 'priority']);
    if (!Number.isInteger(args.priority) || (args.priority as number) < 0 || (args.priority as number) > 5) throw new Error('任务优先级必须是 0..5 整数');
    if (!Array.isArray(args.categories) || args.categories.length < 1 || args.categories.length > 64 || args.categories.some(category => typeof category !== 'string')) throw new Error('categories 需要非空类别 ID 数组');
    const categories = args.categories as string[];
    if (new Set(categories).size !== categories.length || categories.some(category => !Object.hasOwn(dupe.workPriorities, category))) throw new Error('类别不在该复制人的可用工作优先级证据中');
    return { action: 'work_priority', args: { id: dupe.id, categories, priority: args.priority as number } };
  }
  throw new Error('动作不允许');
}

function exactKeys(value: JsonObject, allowed: string[]): void {
  if (Object.keys(value).length !== allowed.length || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('动作参数含未知或缺少字段');
}
function isObject(value: unknown): value is JsonObject { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function numericMap(value: unknown): Record<string, number> {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
