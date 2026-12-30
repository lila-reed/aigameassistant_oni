import type { FollowUp } from './duty_follow.js';
import { z } from 'zod';
import type { OniTransport } from './transport.js';

/** 仅接受 MOD 自己生成的事件，不把外部消息解释为警报。 */
const incident = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  subject: z.string(),
  priority: z.number().int().min(1).max(4),
  summary: z.string(),
  data: z.record(z.string(), z.unknown()),
  session: z.string(),
});
/** 主线程确认后的实时状态。模式、批准、玩家暂停次数均以此为准。 */
export const DUTY_STATE = z.object({
  busy: z.boolean().optional(),
  taskActive: z.boolean().optional(),
  session: z.string().min(1),
  saveId: z.string().nullable(),
  revision: z.number().int(),
  playerEpoch: z.number().int(),
  world: z.number().int(),
  cycle: z.number(),
  timeSeconds: z.number(),
  speed: z.number(),
  paused: z.boolean(),
  emergency: z.boolean(),
  emergencyPaused: z.boolean(),
  online: z.boolean(),
  mode: z.enum(['standby', 'assist', 'takeover', 'training']),
  active: z.array(incident).max(64),
  offer: z
    .object({
      id: z.string(),
      state: z.enum(['waiting', 'approved', 'rejected']),
      text: z.string(),
      incidents: z.array(z.string()),
    })
    .nullish(),
});
/** 读档及事件快照。 */
export type DutyState = z.infer<typeof DUTY_STATE>;
/** 单条仍在发生的事件。 */
export type Incident = z.infer<typeof incident>;
/** 宿主发起的操作范围，只在发往 MOD 时注入，永不提供给模型。 */
export interface OperationGuard {
  /** 读档会话和存档身份。 */
  session: string;
  saveId: string | null;
  /** 玩家改变暂停状态、切换世界后旧指令失效。 */
  playerEpoch: number;
  world: number;
  /** 后台值守须具有租约、设置版本及对应事件。 */
  training?: true;
  /** 仅当前辅助模式下的派发。 */
  dispatch?: true;
  host?: string;
  revision?: number;
  incidents?: string[];
  offer?: string;
}
/** 辅助模式只允许按原样提交玩家确认的这一批操作。 */
export type GameAction = { action: string; args?: Record<string, unknown> };
/** 值守任务与实机写操作之间的约束。 */
export interface DutyRun {
  /** 从现场取得的校验信息。 */
  guard: OperationGuard;
  /** 建议预演、批准执行、自主处理、只读检查。 */
  phase: 'suggest' | 'approved' | 'act' | 'inspect';
  /** 触发任务的事件。 */
  incidents: Incident[];
  /** 长期任务或中断后续办的编号。 */
  goalId?: string;
  /** 程序跟进的目标与唤醒上限。 */
  follow?: FollowUp['condition'];
  round?: number;
  /** 待批准或已批准的单批指令，仅进程内保留。 */
  actions?: GameAction[];
  /** 辅助规划的原始约束，批准后按当时现场再核验；进程结束即丢弃。 */
  proposal?: Record<string, unknown>;
  /** 向 MOD 发送前记录，发生断线时禁止重放。 */
  beforeWrite?: (actions: GameAction[]) => void;
  /** 异步选择模型返回时重新确认请求仍有效。 */
  canStart?: () => boolean;
  /** 是否收到主线程成功回执。 */
  committed?: boolean;
  /** 离开游戏前标记不确定的写入，不再提交同一批。 */
  sent?: boolean;
  /** 先读现场再提交。 */
  queried?: boolean;
  /** 是否拿到过非基础状态的有效读数。 */
  sceneRead?: boolean;
}

const MUTATIONS = new Set(['oni_execute', 'oni_watch', 'oni_unwatch', 'oni_alert', 'oni_send_message', 'oni_record']);
const AUTOMATIC = new Set([
  'move_duplicant',
  'dig',
  'priority',
  'sweep',
  'harvest',
  'auto_harvest',
  'plant',
  'connect',
  'build',
  'building_enabled',
  'research_target',
  'work_priority',
  'schedule',
]);
const MAX_BACKGROUND_BATCH = 8;
const MAX_PREVIEW_CHARS = 540;

/** 将普通任务限定在最初的存档/世界和玩家控制世代内。 */
export function guardFrom(state: DutyState): OperationGuard {
  return { session: state.session, saveId: state.saveId, world: state.world, playerEpoch: state.playerEpoch };
}

/** 助手和 UI 均不持有宿主令牌，模型参数不得指定 guard。 */
export function scopedTransport(
  transport: Pick<OniTransport, 'call' | 'status'> & Partial<Pick<OniTransport, 'taskStatus'>>,
  guard?: OperationGuard,
  duty?: DutyRun,
) {
  const call: OniTransport['call'] = async (name, args, signal) => {
    signal?.throwIfAborted();
    if ('guard' in args) return { ok: false, data: '禁止指定游戏控制凭证。' };
    if (name === 'oni_record' && !guard) return { ok: false, data: '无法确认当前读档授权，订阅未修改。' };
    if (!MUTATIONS.has(name)) {
      const response = await transport.call(name, args, signal);
      if (duty && name === 'oni_query' && response.ok && (response.data as { ok?: boolean })?.ok !== false) {
        duty.queried = true;
        const rows = (response.data as { results?: { group?: string; data?: unknown; error?: string }[] })?.results;
        if (rows?.some((row) => row.group && row.group !== 'status' && row.data != null && !row.error))
          duty.sceneRead = true;
      }
      return response;
    }
    if (duty && name === 'oni_record') return { ok: false, data: '值守任务不能修改事件订阅。' };
    if (duty) {
      const actions = args.actions as GameAction[];
      if (name !== 'oni_execute' || duty.phase === 'inspect' || !duty.queried)
        return { ok: false, data: '值守只能先查询现场，再提交普通操作。消息及提醒由宿主统一发送。' };
      if (
        !Array.isArray(actions) ||
        !actions.length ||
        actions.length > MAX_BACKGROUND_BATCH ||
        actions.some(
          (a) => !AUTOMATIC.has(a.action) && !(a.action === 'pause' && duty.incidents.some((i) => i.priority === 1)),
        )
      )
        return {
          ok: false,
          data: '值守每批至多 8 项。禁止改变速度、恢复模拟、存档、拆除、整片挖掘、调视角和沙盒操作。仅紧急事件可暂停。',
        };
      if (actions.some((a) => a.args?.world !== undefined && a.args.world !== duty.guard.world))
        return { ok: false, data: '值守不能跨星球操作。' };
      if (duty.sent) return { ok: false, data: '已提交过本次批次，请先核对回执。' };
      if (duty.phase === 'approved') {
        if (JSON.stringify(duty.actions) !== JSON.stringify(actions)) return { ok: false, data: '与批准批次不符。' };
      } else if (duty.actions) return { ok: false, data: '本次已提交一批。继续回读验收，勿重复下单。' };
      if (duty.phase === 'suggest') {
        if (JSON.stringify(actions).length > MAX_PREVIEW_CHARS)
          return { ok: false, data: '请缩小建议批次，使玩家可以查看全部参数。' };
        duty.actions = structuredClone(actions);
        return {
          ok: true,
          data: { preview: true, executed: false, reason: '已收集拟执行指令。尚未发送给游戏，等待玩家批准。' },
        };
      }
      signal?.throwIfAborted();
      duty.actions = structuredClone(actions);
      duty.beforeWrite?.(actions);
      duty.sent = true;
    }
    const result = await transport.call(name, guard ? { ...args, guard } : args, signal);
    if (duty) duty.committed = result.ok && (result.data as { ok?: boolean })?.ok === true;
    return result;
  };
  return { call, status: transport.status.bind(transport), taskStatus: transport.taskStatus?.bind(transport) };
}
