import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** 计划只描述目标和一次只读现场探针。 */
const PLAN_BASE = z.strictObject({
  goal: z.string().trim().min(1).max(240),
  afterCycles: z.number().int().min(0).max(1000),
  probe: z
    .strictObject({
      kind: z.enum(['cell', 'machine']),
      x: z.number().int().min(0).max(99999),
      y: z.number().int().min(0).max(99999),
      field: z.string().min(1).max(80),
      op: z.enum(['eq', 'gte', 'lte']),
      value: z.union([z.string().min(1).max(80), z.number().finite(), z.boolean()]),
    })
    .optional(),
});
/** 字段对应 MOD 的具体数据类型，避免把字符串和数值作宽松比较。 */
const FIELD_TYPES: Record<string, 'string' | 'number' | 'boolean'> = {
  element: 'string',
  massKg: 'number',
  operational: 'boolean',
  working: 'boolean',
  'details.powered': 'boolean',
  'details.wattsUsed': 'number',
};
/** 0 周期表示仅探针驱动的持续等待；所有探针字段和值都受配置和类型约束。 */
export const PLAN = PLAN_BASE.superRefine((plan, ctx) => {
  if (plan.afterCycles === 0 && !plan.probe)
    ctx.addIssue({ code: 'custom', path: ['afterCycles'], message: 'zero cycles requires a probe' });
  const probe = plan.probe;
  if (!probe) return;
  if (!settings.fields[probe.kind].includes(probe.field))
    ctx.addIssue({ code: 'custom', path: ['probe', 'field'], message: 'field is not enabled' });
  const expected = FIELD_TYPES[probe.field];
  if (!expected || typeof probe.value !== expected)
    ctx.addIssue({ code: 'custom', path: ['probe', 'value'], message: 'value type does not match field' });
  if (probe.op !== 'eq' && expected !== 'number')
    ctx.addIssue({ code: 'custom', path: ['probe', 'op'], message: 'ordered comparison requires a numeric field' });
});
/** 延迟验收计划。 */
export type VerificationPlan = z.infer<typeof PLAN>;

const SETTINGS_SCHEMA = z.strictObject({
  pollMs: z.number().int().min(1000).max(3600000),
  events: z.strictObject({
    cycle: z.boolean(),
    probe: z.boolean(),
    relatedKnowledge: z.boolean(),
    relatedProblem: z.boolean(),
  }),
  problemKeywords: z.array(z.string().min(1)),
  maxPerPoll: z.number().int().min(1).max(100),
  fields: z.strictObject({ cell: z.array(z.string()), machine: z.array(z.string()) }),
});
/** 从专用 JSON 加载轮询、事件和探针字段白名单。 */
export const settings = SETTINGS_SCHEMA.parse(
  JSON.parse(
    readFileSync(new URL('../../../config/agents/game_helper/oni_verification.json', import.meta.url), 'utf8'),
  ),
);

/** 根据已校验计划生成一个 MOD 查询组；字段不在配置白名单时拒绝生成。 */
export function probeQuery(plan: VerificationPlan, world: number): Record<string, unknown> | undefined {
  if (!plan.probe || !Number.isInteger(world) || !settings.fields[plan.probe.kind].includes(plan.probe.field)) return;
  return plan.probe.kind === 'cell'
    ? { group: 'cells', x: plan.probe.x, y: plan.probe.y, width: 1, height: 1 }
    : { group: 'machine', world, x: plan.probe.x, y: plan.probe.y };
}

/** 按 MOD 的 cells.items 与 machine 顶层结构读取值；缺字段绝不算通过。 */
export function evaluateProbe(
  plan: VerificationPlan,
  data: unknown,
): { matched: boolean | null; actual?: string | number | boolean } {
  const probe = plan.probe;
  if (!probe || !settings.fields[probe.kind].includes(probe.field) || !data || typeof data !== 'object')
    return { matched: null };
  let source: unknown = data;
  if (probe.kind === 'cell') {
    const items = (data as { items?: unknown }).items;
    if (!Array.isArray(items) || items.length !== 1 || !items[0] || typeof items[0] !== 'object')
      return { matched: null };
    if ((items[0] as Record<string, unknown>).visible !== true) return { matched: null };
    source = items[0];
  } else {
    if ((data as Record<string, unknown>).found !== true) return { matched: null };
  }
  let actual: unknown = source;
  for (const key of probe.field.split('.')) {
    if (!actual || typeof actual !== 'object' || !(key in actual)) return { matched: null };
    actual = (actual as Record<string, unknown>)[key];
  }
  if (
    !(
      typeof actual === 'string' ||
      typeof actual === 'boolean' ||
      (typeof actual === 'number' && Number.isFinite(actual))
    )
  )
    return { matched: null };
  if (typeof actual !== typeof probe.value) return { matched: null };
  if (probe.op === 'eq') return { matched: actual === probe.value, actual };
  if (typeof actual !== 'number' || typeof probe.value !== 'number' || !Number.isFinite(probe.value))
    return { matched: null };
  return { matched: probe.op === 'gte' ? actual >= probe.value : actual <= probe.value, actual };
}
