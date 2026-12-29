/** 每次委派独立计费，未收到的用量字段保留为空。 */
export interface JobUsage {
  id: number;
  role: string;
  status: 'done' | 'failed' | 'cancelled' | 'timeout';
  input?: number;
  output?: number;
  cached?: number;
  calls: number;
  elapsedMs: number;
  sections: number;
  via?: number[];
  reused: number;
  repeated: number;
}

/** 可供 Codex / Mastra usage 事件读取的 token 计数格式。 */
export interface OniUsageSnapshot {
  /** 累计输入 token；从未收到有效字段时为 undefined。 */
  input?: number;
  /** 累计缓存输入 token；从未收到有效字段时为 undefined。 */
  cached?: number;
  /** 累计输出 token；从未收到有效字段时为 undefined。 */
  output?: number;
  /** 已完成的模型步骤数。 */
  calls: number;
  /** 本任务实际发起的搜索调用数，与模型调用分开统计。 */
  searchCalls: number;
  /** 搜索及筛选模型的独立 token 统计，不计入主模型 input/cached/output。 */
  searchUsage?: Pick<OniUsageSnapshot, 'input' | 'cached' | 'output'>;
  /** 子助手的独立会话，不与主线程的累计用量相互覆盖。 */
  jobs?: JobUsage[];
  /** 从统计器创建起经过的毫秒数。 */
  elapsedMs: number;
}

type UsageRecord = Record<string, unknown>;

/** 仅接受非负有限数值，避免把缺失、null 或无效值误计为零。 */
function readNumber(record: UsageRecord, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

/** 统一读取 Codex snake_case 与 AI SDK camelCase usage 字段。 */
function readUsage(value: unknown): Pick<OniUsageSnapshot, 'input' | 'cached' | 'output'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const usage = value as UsageRecord;
  const input = readNumber(usage, 'input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens');
  const cached = readNumber(
    usage,
    'cached_input_tokens',
    'cachedInputTokens',
    'cache_read_input_tokens',
    'cacheReadInputTokens',
  );
  const output = readNumber(usage, 'output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens');
  return {
    ...(input !== undefined && { input }),
    ...(cached !== undefined && { cached }),
    ...(output !== undefined && { output }),
  };
}

/** 独立统计单个 Oni 任务的模型调用，兼容 Codex 累计量和 Mastra 单步量。 */
export class OniUsage {
  private readonly startedAt: number;
  private readonly now: () => number;
  private calls = 0;
  private readonly jobs: JobUsage[] = [];

  addJob(job: JobUsage) {
    this.jobs.push({...job,...(job.via&&{via:[...job.via]})});
  }
  private searchCalls = 0;
  private readonly searchTotals: Pick<OniUsageSnapshot, 'input' | 'cached' | 'output'> = {};
  private readonly totals: Pick<OniUsageSnapshot, 'input' | 'cached' | 'output'> = {};
  private readonly previous: Pick<OniUsageSnapshot, 'input' | 'cached' | 'output'> = {};

  /** 同一任务再次创建单步会话时，累计量从新会话的零点重新计算。 */
  nextSession() {
    Object.assign(this.previous, this.totals);
    this.observedStepIds.clear();
    this.hasCumulative.clear();
  }
  private readonly observedStepIds = new Set<string>();
  private readonly hasCumulative = new Set<'input' | 'cached' | 'output'>();

  /** 创建本任务统计器；now 参数用于确定性测试，也可注入单调时钟。 */
  constructor(now: () => number = Date.now) {
    this.now = now;
    this.startedAt = now();
  }

  /** 消费 runtime 的事件；step-finish 的 usage 是单步值，totalUsage 是累计值。 */
  observe(type: string, data: unknown): void {
    if (type !== 'step-finish' || !data || typeof data !== 'object' || Array.isArray(data)) return;
    const event = data as UsageRecord;
    const stepIdValue = event.stepRunId ?? event.stepNumber ?? event.step;
    const stepId = stepIdValue === undefined ? undefined : String(stepIdValue);
    if (stepId !== undefined && this.observedStepIds.has(stepId)) return;
    if (stepId !== undefined) this.observedStepIds.add(stepId);

    this.calls++;
    const cumulative = readUsage(event.totalUsage);
    const perStep = readUsage(event.usage);
    for (const key of ['input', 'cached', 'output'] as const) {
      if (cumulative[key] !== undefined) {
        this.totals[key] = (this.previous[key] ?? 0) + cumulative[key];
        this.hasCumulative.add(key);
      } else if (!this.hasCumulative.has(key) && perStep[key] !== undefined) {
        this.totals[key] = (this.totals[key] ?? 0) + perStep[key]!;
      }
    }
  }

  /** 累加独立搜索/筛选模型用量；不改变主模型 token 或调用数。 */
  addSearch(usage: object) {
    const delta = readUsage(usage);
    for (const key of ['input', 'cached', 'output'] as const) {
      if (delta[key] === undefined) continue;
      this.searchTotals[key] = (this.searchTotals[key] ?? 0) + delta[key]!;
    }
  }

  /** 记录一次实际发起的搜索；即使服务未返回 token 用量也计数。 */
  recordSearch(): void {
    this.searchCalls++;
  }

  /** 返回累计快照；尚未观测到的 token 维度保持 undefined。 */
  snapshot(): OniUsageSnapshot {
    return {
      ...this.totals,
      calls: this.calls,
      ...(this.jobs.length && {jobs:this.jobs.map(j=>({...j,...(j.via&&{via:[...j.via]})})).sort((a,b)=>a.id-b.id)}),
      searchCalls: this.searchCalls,
      ...(Object.keys(this.searchTotals).length > 0 && { searchUsage: { ...this.searchTotals } }),
      elapsedMs: Math.max(0, this.now() - this.startedAt),
    };
  }
}
