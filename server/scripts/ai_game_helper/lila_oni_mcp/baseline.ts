import { createHash } from 'node:crypto';
import type { AgentRuntime } from '@aigameassistant/sdk';
import type { OniTransport } from './transport.js';
import type { OniJournal } from './journal.js';
import { RETRIEVAL_VERSION } from './knowledge_terms.js';

type Sample = Awaited<ReturnType<OniTransport['memoryContext']>>;
const END_TIMEOUT_MS = 1200;

/** 只记录允许对照的字段，不落盘完整 MOD 响应。 */
function snapshot(sample?: Sample) {
  if (!sample) return null;
  return {
    saveId: sample.saveId || null,
    session: sample.session,
    build: sample.build ?? null,
    modVersion: sample.modVersion ?? null,
    dlc: sample.dlc ?? null,
    sandbox: sample.sandbox,
    levels: sample.levels,
    timeline: sample.timeline ?? null,
    paused: sample.paused ?? null,
    speed: sample.speed ?? null,
    duplicants: sample.duplicants ?? null,
  };
}

/** 读档会话、世界、时间线不连续时，禁止把差值算作本任务经过的模拟秒数。 */
export function simulationElapsed(start?: Sample, end?: Sample) {
  if (
    !start?.saveId ||
    start.saveId !== end?.saveId ||
    start.session !== end.session ||
    !start.timeline ||
    !end.timeline ||
    start.timeline.world !== end.timeline.world ||
    start.timeline.cycle > end.timeline.cycle ||
    start.timeline.timeSeconds > end.timeline.timeSeconds
  )
    return null;
  return end.timeline.timeSeconds - start.timeline.timeSeconds;
}

/** 复用任务首次记忆查询，结束时最多追加一次限时只读采样。 */
export class TaskBaseline {
  /** 起点未知时不补猜。 */
  private start?: Sample;
  constructor(private readonly journal: Pick<OniJournal, 'write'>) {}

  /** 将起点及时写盘，中断时仍能复查。 */
  async begin(sample?: Sample) {
    this.start = sample;
    await this.journal.write({ kind: 'baseline', retrieval: RETRIEVAL_VERSION, start: snapshot(sample) });
  }

  /** 只对已进入任务的会话采样，不因游戏断开改变任务结果。 */
  async finish(game: Partial<Pick<OniTransport, 'memoryContext'>>, signal: AbortSignal) {
    if (!this.start) return;
    const end =
      !signal.aborted && game.memoryContext
        ? await game
            .memoryContext(AbortSignal.any([signal, AbortSignal.timeout(END_TIMEOUT_MS)]))
            .catch(() => undefined)
        : undefined;
    await this.journal.write({
      kind: 'measurement',
      end: snapshot(end),
      simulationSeconds: simulationElapsed(this.start, end),
    });
  }

  /** 分别标识实际装配的指令和工具契约，排除连接信息、绑定、会话编号和运行时对象。 */
  runtime(role: 'assistant' | 'librarian', runtime: AgentRuntime): AgentRuntime {
    return {
      supportsInputPng: runtime.supportsInputPng,
      webSearch: runtime.webSearch,
      createSession: async (definition, bindings) => {
        const { instructions, tools, skills, maxSteps } = definition;
        const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
        await this.journal.write({
          kind: 'configuration',
          role,
          instructionsHash: hash({ instructions, skills, maxSteps }),
          toolsHash: hash(tools ?? {}),
        });
        return runtime.createSession(definition, bindings);
      },
    };
  }
}
