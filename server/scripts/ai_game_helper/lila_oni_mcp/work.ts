import { randomUUID } from 'node:crypto';
import type { OniTransport } from './transport.js';

type OniCall = Pick<OniTransport, 'call' | 'status'>;
type QueryRecord = Record<string, unknown>;
type WorkResult = { ok: boolean; data: unknown };

const LAST_EVENT = 2_147_483_647;
const POLL_MS = 1_000;
const CLEANUP_TIMEOUT_MS = 5_000;

/** 将一次查询的首条记录读为对象。 */
function firstRecord(data: unknown): QueryRecord | undefined {
  if (Array.isArray(data)) {
    const item = data[0];
    return item && typeof item === 'object' && !Array.isArray(item) ? item as QueryRecord : undefined;
  }
  if (!data || typeof data !== 'object') return undefined;
  const value = data as QueryRecord;
  if (Array.isArray(value.items)) return firstRecord(value.items);
  if (Array.isArray(value.results)) return firstRecord(value.results);
  return value;
}

/** 从查询回执中取出符合契约的游戏状态或目标。 */
function readQuery(data: unknown): QueryRecord | undefined {
  const record = firstRecord(data);
  if (!record) return undefined;
  if (record.ok === false || record.error) return undefined;
  const payload = record.data;
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as QueryRecord : record;
}

/** 等待一小段真实时间，同时允许 AbortSignal 即时唤醒。 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() { signal.removeEventListener('abort', abort); resolve(); }
    function abort() { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** 单次调用具备幂等请求标识，并将 MCP 错误作为失败处理。 */
async function execute(transport: OniCall, actions: Record<string, unknown>[], signal?: AbortSignal): Promise<WorkResult> {
  return transport.call('oni_execute', { requestId: randomUUID(), actions }, signal);
}

/** 推进存档直到指定材料或建筑目标达成，并在退出时尽可能恢复暂停与速度。 */
export async function advanceWork(
  transport: OniCall,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<WorkResult> {
  const seconds = args.seconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 1 || seconds > 180) {
    return { ok: false, data: { reason: 'seconds 必须为 1 到 180 的游戏秒数。' } };
  }
  const materialMode = typeof args.material === 'string' && args.material.trim().length > 0;
  const prefabMode = typeof args.prefab === 'string' && args.prefab.trim().length > 0;
  if (materialMode === prefabMode) return { ok: false, data: { reason: 'prefab 与 material 必须且只能提供一个。' } };
  if (materialMode && (typeof args.kg !== 'number' || !Number.isFinite(args.kg) || args.kg <= 0)) {
    return { ok: false, data: { reason: '材料目标必须提供大于零的 kg。' } };
  }
  if (prefabMode && !['x', 'y', 'world'].every(key => Number.isSafeInteger(args[key]))) {
    return { ok: false, data: { reason: '建筑目标必须提供整数 x、y 和 world。' } };
  }

  const targetQuery = materialMode
    ? { group: 'world_resources', tag: args.material }
    : { group: 'facility', x: args.x, y: args.y, world: args.world };
  const targetValue = (record: QueryRecord | undefined): number | boolean | undefined => {
    if (!record) return undefined;
    if (materialMode) {
      const value = record.amount ?? record.amountKg;
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    }
    return typeof record.complete === 'boolean' ? record.complete : undefined;
  };
  const reached = (value: number | boolean | undefined) => materialMode
    ? typeof value === 'number' && value >= (args.kg as number)
    : value === true;

  let registered = false;
  let mayHaveResumed = false;
  let watchId = '';
  let initialSpeed: number | undefined;
  let sessionId: string | undefined;
  let eventCursor: number | undefined;
  let current: number | boolean | undefined;
  let paused = false;
  let cleanupConfirmedPause = false;
  let response: WorkResult = { ok: false, data: { reason: '工作推进未完成。' } };

  try {
    signal.throwIfAborted();
    // 建立会话高水位；后续只看本轮新事件，避免跨存档继续工作。
    const initialEvents = await transport.call('oni_events', { after: LAST_EVENT }, signal);
    const eventPage = firstRecord(initialEvents.data);
    sessionId = typeof eventPage?.session === 'string' ? eventPage.session : undefined;
    eventCursor = typeof eventPage?.last === 'number' && Number.isSafeInteger(eventPage.last) ? eventPage.last : undefined;
    if (!initialEvents.ok || !sessionId || eventCursor === undefined) throw new Error('无法确认当前游戏会话。');

    const initialStatus = await transport.status(signal);
    if (initialStatus.state !== 'playing' || initialStatus.paused !== true) throw new Error('开始推进前必须已暂停且处于存档中。');
    const statusReply = await transport.call('oni_query', { queries: [{ group: 'status' }] }, signal);
    if (!statusReply.ok) throw new Error('读取游戏状态失败。');
    const status = readQuery(statusReply.data);
    if (!status || typeof status.timeSeconds !== 'number' || !Number.isFinite(status.timeSeconds)) throw new Error('无法读取模拟时间。');
    const speedCandidate = status.speedLevel ?? status.speed ?? status.level;
    if (typeof speedCandidate === 'number' && Number.isInteger(speedCandidate) && speedCandidate >= 1 && speedCandidate <= 3) initialSpeed = speedCandidate;

    const targetReply = await transport.call('oni_query', { queries: [targetQuery] }, signal);
    if (!targetReply.ok) throw new Error('读取工作目标失败。');
    const initialTarget = readQuery(targetReply.data);
    current = targetValue(initialTarget);
    if (current === undefined) throw new Error('目标回执缺少有效进度值。');
    if (prefabMode && initialTarget?.prefab !== args.prefab) throw new Error('目标位置没有匹配的建筑规划或建筑。');
    if (prefabMode && initialTarget?.planned !== true && initialTarget?.complete !== true && initialTarget?.complete !== false) {
      throw new Error('目标位置尚未规划建筑。');
    }
    if (reached(current)) {
      response = { ok: true, data: { current, target: materialMode ? args.kg : true, paused: true, complete: true } };
      return response;
    }
    if (initialSpeed === undefined) throw new Error('无法确认原始模拟速度，未开始推进。');

    watchId = 'oni-work-' + randomUUID();
    const watchReply = await transport.call('oni_watch', {
      id: watchId,
      query: { group: 'status' }, path: 'timeSeconds', op: 'gte', value: status.timeSeconds + seconds,
      once: true, action: 'pause',
    }, signal);
    if (!watchReply.ok) throw new Error('注册断线暂停监测失败。');
    registered = true;
    signal.throwIfAborted();
    const started = await execute(transport, [{ action: 'speed', args: { level: 3 } }, { action: 'resume' }], signal);
    if (!started.ok) throw new Error('设置三档速度并恢复模拟失败。');
    mayHaveResumed = true;

    const deadline = Date.now() + Math.max(seconds * 1_000 * 10, 30_000);
    let stopReason = '等待目标完成超时。';
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      await delay(POLL_MS, signal);
      signal.throwIfAborted();

      const pageReply = await transport.call('oni_events', { after: eventCursor }, signal);
      const page = firstRecord(pageReply.data);
      if (!pageReply.ok || !page || page.session !== sessionId || page.gap === true || !Array.isArray(page.events)) {
        stopReason = '游戏会话变化或事件缺失，已停止推进。';
        break;
      }
      eventCursor = typeof page.next === 'number' && Number.isSafeInteger(page.next) ? page.next : eventCursor;
      if (page.events.some(item => item && typeof item === 'object' && (item as QueryRecord).kind === 'unloaded')) {
        stopReason = '存档已卸载，已停止推进。';
        break;
      }

      const gameStatus = await transport.status(signal);
      if (gameStatus.state !== 'playing') { stopReason = '存档连接中断，已停止推进。'; break; }
      const nextTarget = await transport.call('oni_query', { queries: [targetQuery] }, signal);
      if (!nextTarget.ok) { stopReason = '读取工作目标失败，已停止推进。'; break; }
      const record = readQuery(nextTarget.data);
      current = targetValue(record);
      if (current === undefined) { stopReason = '目标回执缺少有效进度，已停止推进。'; break; }
      if (prefabMode && record?.prefab !== args.prefab) { stopReason = '目标工地已取消或被替换。'; break; }
      if (reached(current)) {
        response = { ok: true, data: { current, target: materialMode ? args.kg : true, paused: gameStatus.paused === true, complete: true } };
        break;
      }
      if (gameStatus.paused === true) { stopReason = '模拟已被暂停，目标尚未完成。'; break; }
    }
    if (!response.ok) response = { ok: false, data: { reason: stopReason, current, target: materialMode ? args.kg : true, paused } };
  } catch (error) {
    response = { ok: false, data: { reason: signal.aborted ? '工作推进已取消。' : error instanceof Error ? error.message : '工作推进失败。', current, target: materialMode ? args.kg : true, paused } };
  } finally {
    // 独立清理信号不受调用方取消影响；无法确认暂停时保留兜底规则。
    const cleanupSignal = AbortSignal.timeout(CLEANUP_TIMEOUT_MS);
    if (mayHaveResumed || registered) {
      let sameSession = false;
      try {
        const eventsReply = await transport.call('oni_events', { after: eventCursor ?? LAST_EVENT }, cleanupSignal);
        const page = firstRecord(eventsReply.data);
        sameSession = eventsReply.ok && !!page && page.session === sessionId && page.gap !== true
          && Array.isArray(page.events)
          && !page.events.some(item => item && typeof item === 'object' && (item as QueryRecord).kind === 'unloaded');
      } catch { sameSession = false; }
      if (sameSession) await execute(transport, [{ action: 'pause' }], cleanupSignal).catch(() => undefined);
      try {
        const statusReply = sameSession
          ? await transport.call('oni_query', { queries: [{ group: 'status' }] }, cleanupSignal)
          : undefined;
        const state = statusReply && statusReply.ok ? readQuery(statusReply.data) : undefined;
        paused = state?.paused === true;
        cleanupConfirmedPause = paused;
      } catch { paused = false; }
      if (cleanupConfirmedPause) {
        if (initialSpeed !== undefined) await execute(transport, [{ action: 'speed', args: { level: initialSpeed } }], cleanupSignal).catch(() => undefined);
        if (registered) await transport.call('oni_unwatch', { id: watchId }, cleanupSignal).catch(() => undefined);
      }
    } else {
      const statusReply = await transport.call('oni_query', { queries: [{ group: 'status' }] }, cleanupSignal).catch(() => undefined);
      const state = statusReply && statusReply.ok ? readQuery(statusReply.data) : undefined;
      paused = state?.paused === true;
    }
  }
  const data = response.data && typeof response.data === 'object' ? response.data as QueryRecord : { result: response.data };
  if (response.ok && !paused) return { ok: false, data: { ...data, paused, reason: '目标达成，但未能确认暂停。' } };
  return { ok: response.ok, data: { ...data, paused } };
}
