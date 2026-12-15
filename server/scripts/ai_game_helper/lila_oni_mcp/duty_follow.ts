import { z } from 'zod';
import type { OniTransport } from './transport.js';
import type { DutyRun, DutyState } from './duty_protocol.js';

const tile = z.object({ world: z.int().nonnegative(), x: z.int().nonnegative(), y: z.int().nonnegative() });
/** 等待目标允许的可验证条件。时间单位为游戏秒，暂停期间不计时。 */
export const FOLLOW = z.strictObject({
  seconds: z.int().min(5).max(3600),
  purpose: z.string().trim().min(1).max(120),
  target: z.discriminatedUnion('group', [
    tile.extend({ group: z.literal('facility'), prefab: z.string().min(1).max(100) }).strict(),
    tile
      .extend({
        group: z.literal('machine'),
        prefab: z.string().min(1).max(100),
        field: z.enum(['operational', 'working', 'powered']),
      })
      .strict(),
    z.strictObject({ group: z.literal('world_resources'), tag: z.string().min(1).max(100), kg: z.number().positive() }),
    z.strictObject({ group: z.literal('status'), cycle: z.int().positive() }),
  ]),
});
/** 与长期目标同时保存的非阻塞进度。 */
export interface FollowUp {
  /** 原始目标。 */
  condition: z.infer<typeof FOLLOW>;
  /** 开始时间和最近一次已读的游戏时间。 */
  start: number;
  last: number;
  /** 此轮验收达到后最多自动继续两次。 */
  round: number;
  /** 世界切换时先等待回到目标星球。 */
  world: number;
}

/** 只注册验收条件，不允许模型写入轮数或时间、主动恢复模拟或申请额外权限。 */
export function requestFollowUp(run: DutyRun | undefined, input: unknown) {
  if (!run?.goalId || run.phase !== 'act') return { ok: false, data: '仅限接管模式的本档长期目标。' };
  if (run.follow || (run.round ?? 0) >= 2) return { ok: false, data: '该目标已登记条件或达到继续次数上限。' };
  const parsed = FOLLOW.safeParse(input);
  if (!parsed.success || ('world' in parsed.data.target && parsed.data.target.world !== run.guard.world))
    return {
      ok: false,
      data: '请提供本星球的 facility、machine、world_resources 或 status 目标，5–3600 游戏秒和 purpose。',
    };
  run.follow = parsed.data;
  return {
    ok: true,
    data: { pending: true, condition: parsed.data, info: '停止轮询，程序按游戏时间跟进。达到目标或超时后再反馈。' },
  };
}

/** 程序每隔几个游戏秒抽查一次。条件不成立时不消耗任何模型调用。 */
export async function probeFollowUp(game: Pick<OniTransport, 'call'>, follow: FollowUp, state: DutyState) {
  if (
    state.world !== follow.world ||
    (state.timeSeconds < follow.last + 3 && !(state.paused && state.timeSeconds > follow.last))
  )
    return;
  const target = follow.condition.target;
  if (state.timeSeconds - follow.start >= follow.condition.seconds)
    return { ok: false, note: '等待超时，请核对现场。' };
  follow.last = state.timeSeconds;
  if (target.group === 'status')
    return state.cycle >= target.cycle ? { ok: true, note: '已到第 ' + state.cycle + ' 周期' } : undefined;
  const query =
    target.group === 'world_resources'
      ? { group: target.group, tag: target.tag }
      : { group: target.group, world: target.world, x: target.x, y: target.y };
  const reply = await game.call('oni_query', { queries: [query] });
  const row = (reply.data as { results?: { data?: Record<string, unknown> }[] })?.results?.[0]?.data;
  if (!reply.ok || !row) return { ok: false, note: '验收目标不可读，请核对是否已取消。' };
  if (target.group === 'world_resources') {
    if (row.inventoryReady === false) return;
    const kg = row.amount ?? row.amountKg;
    return typeof kg === 'number' && kg >= target.kg
      ? { ok: true, note: target.tag + ' 库存已达 ' + kg + ' kg' }
      : undefined;
  }
  if ((row.prefab ?? row.prefabId) !== target.prefab) return { ok: false, note: '目标建筑或蓝图已更换，请重新检查。' };
  const key = target.group === 'facility' ? 'complete' : target.field;
  if ((key === 'powered' ? (row.details as { powered?: boolean })?.powered : row[key]) === true)
    return { ok: true, note: target.prefab + ' 已满足 ' + key + ' 条件' };
}
