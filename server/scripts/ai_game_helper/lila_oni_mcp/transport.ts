import { DUTY_STATE } from './duty_protocol.js';
import { z } from 'zod';
import { LEVELS } from './memory_store.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { open, readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TIMELINE, type Timeline } from './timeline.js';

/** 只根据 MOD 响应推断状态。 */
export interface OniStatus {
  /** 游戏连接状态。 */
  state: 'offline' | 'menu' | 'playing';
  /** 面向管理页面和 Agent 的中文说明。 */
  message: string;
  /** MOD 菜单阶段及进程标识，用于识别新建连接能力。 */
  phase?:string;
  bootId?:string;
  /** 存档模拟是否暂停。 */
  paused?: boolean;
  /** 游戏窗口是否处于前台。 */
  focused?: boolean;
  /** 当前周期。 */
  cycle?: number;
  /** 当前复制人数。 */
  duplicants?: number;
}

// 仅识别本机游戏日志头部的正式构建号，不向模型转交日志。
let detected: { session: string; build?: string } | undefined;
async function gameBuild(session: string) {
  if (detected?.session === session) return detected.build;
  const file = await open(
    join(homedir(), 'AppData', 'LocalLow', 'Klei', 'Oxygen Not Included', 'Player.log'),
    'r',
  ).catch(() => undefined);
  try {
    const header = await file?.read(Buffer.alloc(32768), 0, 32768, 0);
    const build = header?.buffer.toString('utf8', 0, header.bytesRead).match(/Build: (U[0-9]+-[0-9]+)/)?.[1];
    detected = { session, build };
    return build;
  } finally {
    await file?.close();
  }
}
const ENDPOINT = new URL('http://127.0.0.1:18741/mcp/');
const TOKEN_FILE = 'Lila.OniMcp/control.txt';
const TIMEOUT_MS = 5000;
const DIFFICULTY = z.object({
  planLinked: z.boolean().optional(),
  planRefs: z.record(z.string().regex(/^[1-9][0-9]*$/),z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  saveId: z
    .string()
    .regex(/^[a-f0-9]{32}$/i)
    .nullish(),
  session: z.string().min(1),
  sandbox: z.boolean(),
  levels: LEVELS,
  trainingFeedback: z.boolean(),
  modVersion: z.string().optional(),
  dlc: z.string().optional(),
});
const STATUS_QUERY = z.object({
  cycle: z.number(),
  timeSeconds: z.number(),
  activeWorld: z.number(),
  paused: z.boolean().optional(),
  speed: z.number().optional(),
  duplicants: z.number().optional(),
});
const STATUS_TIMEOUT_MS = 1500;
const ALLOWED_TOOLS = new Set([
  'oni_get_status',
  'oni_catalog',
  'oni_blueprint',
  'oni_query',
  'oni_execute',
  'oni_watch',
  'oni_unwatch',
  'oni_events',
  'oni_watches',
  'oni_messages',
  'oni_send_message',
  'oni_alert',
  'oni_history',
  'oni_record',
]);

/** 仅连接本机固定端点，不访问游戏进程。 */
export class OniTransport {
  /** 只在服务端读取本地令牌。 */
  private async token(): Promise<string> {
    const root = process.env.LOCALAPPDATA;
    if (!root) throw new Error('LOCALAPPDATA is unavailable');
    const token = (await readFile(`${root}/${TOKEN_FILE}`, 'utf8')).trim();
    if (!token) throw new Error('控制令牌不可用');
    return token;
  }

  /** 每次独立连接，超时或取消时停止 SDK 内部请求。 */
  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; data: unknown }> {
    if (!ALLOWED_TOOLS.has(name)) throw new Error('ONI tool is not allowed');
    const result = await this.request(name, args, signal);
    // 管理员编号及版本引用仅供宿主 memoryContext 使用。
    if (name === 'oni_query') {
      const rows = (result.data as { results?: unknown[] } | null)?.results;
      if (Array.isArray(rows)) for (const row of rows) {
        const data = (row as { data?: Record<string, unknown> } | null)?.data;
        if (data && typeof data === 'object') {
          delete data.planRefs;
          delete data.planLinked;
        }
      }
    }
    return result;
  }

  /** 管理平台的专用宿主入口，不加入通用工具白名单。 */
  stockMonitor(args:Record<string,unknown>,signal?:AbortSignal){
    return this.request('oni_stock_monitor',args,signal);
  }

  /** 开局界面专用入口。 */
  setup(name:'oni_new_game'|'oni_starting_crew',args:Record<string,unknown>,signal?:AbortSignal) {
    return this.request(name,args,signal);
  }

  /** 平台心跳不在游戏助手工具白名单内。 */
  async platform(args: Record<string,unknown>) {
    const reply=await this.request('oni_platform',args,AbortSignal.timeout(TIMEOUT_MS));
    if(!reply.ok) throw Error('平台心跳未确认');
    return reply.data;
  }

  /** 同批读取档位、难度和游戏主线程提供的当前时间线。 */
  async memoryContext(signal?: AbortSignal) {
    const result = await this.request('oni_query', { queries: [{ group: 'difficulty' }, { group: 'status' }] }, signal);
    const parsed = z
      .object({ results: z.array(z.object({ group: z.string().optional(), data: z.unknown().optional() })) })
      .safeParse(result.data);
    if (!result.ok || !parsed.success || !parsed.data.results.length) throw new Error('MOD 不支持存档记忆');
    const difficultyResult = parsed.data.results.find((row) => row.group === 'difficulty') ?? parsed.data.results[0];
    const difficulty = DIFFICULTY.safeParse(difficultyResult.data);
    if (!difficulty.success) throw new Error('MOD 不支持存档记忆');
    const status = parsed.data.results.find((row) => row.group === 'status');
    const statusData = STATUS_QUERY.safeParse(status?.data);
    const timeline: Timeline | undefined = statusData.success
      ? TIMELINE.parse({
          cycle: statusData.data.cycle,
          timeSeconds: statusData.data.timeSeconds,
          world: statusData.data.activeWorld,
        })
      : undefined;
    const data = difficulty.data;
    const build = await gameBuild(data.session).catch(() => undefined);
    const sample = statusData.success
      ? { paused: statusData.data.paused, speed: statusData.data.speed, duplicants: statusData.data.duplicants }
      : {};
    return {
      ...data,
      ...sample,
      ...(build ? { build } : {}),
      saveId: data.saveId ?? '',
      ...(timeline ? { timeline } : {}),
    };
  }

  /** SSE 只负责唤醒。重连从当前水位开始，未解除的事件由主线程快照补齐，不重放旧玩家消息。 */
  async listen(signal: AbortSignal, notify: (command?: string) => void) {
    const snapshot = await this.call('oni_events', { after: 2147483647 }, signal);
    const head = z.object({ session: z.string(), last: z.int().nonnegative() }).parse(snapshot.data);
    const response = await fetch(new URL('events/', ENDPOINT), {
      headers: { 'X-ONI-Control': await this.token(), 'Last-Event-ID': String(head.last) },
      redirect: 'error',
      signal,
    });
    if (!response.ok || !response.body) throw new Error('MOD 事件流不可用');
    let pending = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      if (pending.length > 262144) throw new Error('事件流长度异常');
      let end;
      while ((end = pending.indexOf('\n\n')) !== -1) {
        const line = pending
          .slice(0, end)
          .split('\n')
          .find((row) => row.startsWith('data: '));
        pending = pending.slice(end + 2);
        if (!line) continue;
        const entry = JSON.parse(line.slice(6));
        if (entry.gap || entry.session !== head.session) {
          notify();
          return;
        }
        if (
          [
            'incident',
            'incident_resolved',
            'assistant_decision',
            'assistant_settings',
            'player_control',
            'unloaded',
          ].includes(entry.kind)
        )
          notify();
        if (
          entry.kind === 'message' &&
          entry.data?.source === 'game' &&
          !entry.data.taskId && (!entry.data.channel || entry.data.channel==='player-ai') &&
          typeof entry.data.text === 'string' &&
          /^\/(停止值守|停止任务|改目标\s+[\s\S]+)$/.test(entry.data.text.trim())
        )
          notify(entry.data.text.trim());
      }
    }
  }

  /** 原生回退提案通道不注册为 Agent 方法，任何文字都不能替代玩家点击。 */
  async rollback(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const response = await this.request('oni_rollback', args, signal);
    if (!response.ok) throw new Error('回退申请不可用');
    return response.data;
  }

  /** 值守使用独立的主机接口，不能从 Agent 工具列表访问。 */
  async assist(args: Record<string, unknown> = {}, signal?: AbortSignal) {
    const response = await this.request('oni_assist', args, signal);
    if (!response.ok) throw new Error('值守会话已失效或正在由其他服务器管理。');
    return DUTY_STATE.parse(response.data);
  }

  /** 只供管理员开关和后台审核结果调用，不下放给助手。 */
  async training(args: { enabled: boolean } | { session: string; text: string }) {
    const result = await this.request('oni_training', args);
    if (!result.ok) throw new Error('反馈不可用');
    return z.object({ enabled: z.boolean(), delivered: z.boolean() }).parse(result.data);
  }

  /** 宿主专用，禁止模型伪造任务进度。 */
  async taskStatus(id: string, phase: 'start' | 'update' | 'end', text: string) {
    await this.request(
      'oni_task_status',
      phase === 'end' ? { id, phase } : { id, phase, text },
      AbortSignal.timeout(STATUS_TIMEOUT_MS),
    );
  }

  /** 仅由实验宿主在布置完成后调用，不接受模型参数。 */
  async capture(signal: AbortSignal) {
    const reply = await this.request('oni_screenshot', {}, signal);
    if (
      !reply.ok ||
      !reply.data ||
      typeof reply.data !== 'object' ||
      !('path' in reply.data) ||
      typeof reply.data.path !== 'string'
    )
      throw new Error('MOD 截图请求失败');
    return reply.data.path;
  }

  /** 传输层共享固定地址、凭证和取消机制。 */
  private async request(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const client = new Client({ name: 'aiparadise-oni-helper', version: '1.0.0' });
    try {
      const token = await this.token();
      combined.throwIfAborted();
      const transport = new StreamableHTTPClientTransport(ENDPOINT, {
        requestInit: { headers: { 'X-ONI-Control': token }, redirect: 'error' },
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            redirect: 'error',
            signal: AbortSignal.any([combined, ...(init?.signal ? [init.signal] : [])]),
          }),
      });
      await client.connect(transport);
      combined.throwIfAborted();
      const result = await client.callTool({ name, arguments: args }, undefined, { signal: combined });
      return { ok: result.isError !== true, data: result.structuredContent ?? result.content };
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  /** 主菜单下 MOD 会同时返回 isError=true 和有效的 phase，须先检查阶段。 */
  async status(signal?: AbortSignal): Promise<OniStatus> {
    try {
      const { ok, data } = await this.call('oni_get_status', {}, signal);
      const value = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      if (value.phase === 'menu' || value.phase === 'loading' || value.phase === 'starting' || value.phase === 'blocked' || value.phase === 'draft')
        return {
          state: 'menu',phase:value.phase,
          bootId:typeof value.bootId==='string'?value.bootId:undefined,
          message: value.bootId ? '可连接新建游戏助手，或载入已有存档。' : '游戏尚未进入存档，请先进入存档并等待加载完成。',
          focused: typeof value.focused === 'boolean' ? value.focused : undefined,
        };
      if (!ok || (value.phase !== undefined && value.phase !== 'playing')) {
        return { state: 'offline', message: '游戏或 MCP 连接尚未就绪。' };
      }
      if (typeof value.paused !== 'boolean' || typeof value.cycle !== 'number') {
        return { state: 'offline', message: '无法读取游戏状态，或当前未加载存档。' };
      }
      return {
        state: 'playing',
        message: '已进入游戏存档。',
        paused: value.paused,
        focused: typeof value.focused === 'boolean' ? value.focused : undefined,
        cycle: value.cycle,
        duplicants: typeof value.duplicants === 'number' ? value.duplicants : undefined,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { state: 'offline', message: '无法连接缺氧游戏服务，请确认游戏已启动且 MOD 通信正常。' };
    }
  }
}
