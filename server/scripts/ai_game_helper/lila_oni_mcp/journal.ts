import { assistantVisible, type ChannelMessage } from './channels.js';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_ROOT, getLogManager } from '@aigameassistant/sdk';
import type { OniTransport } from './transport.js';

/** 独立于工作目录和网页任务列表，按每次启动的 UUID 保存。 */
export const JOURNAL_ROOT = join(DATA_ROOT, 'oni_helper');
const POLL_MS = 2000;
const LAST_CURSOR = 2147483647;

/** 仅从 MOD 事件队列摘录本轮的双向消息，不记录其他操作或内部认证头。 */
interface Page {
  /** 游戏进程编号。 */
  session: string;
  /** 事件丢失标记。 */
  gap: boolean;
  /** 本页游标。 */
  next: number;
  /** 最新事件序号。 */
  last: number;
  /** 事件载荷。 */
  events: { kind: string; data: unknown }[];
}

/** 顺序追加任务指令、工具、游戏消息和最终回复。 */
export class OniJournal {
  /** 保持文件原始顺序。 */
  private tail = Promise.resolve();
  /** 在同一次任务内独立补读。 */
  private cursor = LAST_CURSOR;
  /** 监测重启，防止其他进程的旧消息混入。 */
  private session?: string;
  /** 同一时刻最多发起一次补读。 */
  private reading?: Promise<void>;
  /** 无网页连接时仍在任务期间继续取消息。 */
  private timer?: NodeJS.Timeout;
  /** 只把当前任务期间新收到的玩家文字附给模型。 */
  private readonly incoming: unknown[] = [];
  /** 本地写入异常已报告。 */
  failed = false;

  /** 任务编号由服务器生成。 */
  constructor(
    private readonly id: string,
    private readonly transport: Pick<OniTransport, 'call'>,
    private readonly root = JOURNAL_ROOT,
    private readonly solo = false,
  ) {}

  /** 按产生顺序写入原始业务数据；仅汇报文件错误，不输出正文。 */
  write(entry: object) {
    const line = JSON.stringify({ utc: new Date().toISOString(), taskId: this.id, ...entry }) + '\n';
    this.tail = this.tail
      .then(async () => {
        await mkdir(this.root, { recursive: true });
        await appendFile(join(this.root, this.id + '.jsonl'), line, { encoding: 'utf8', mode: 0o600 });
      })
      .catch(() => {
        if (!this.failed) getLogManager().warn('journal.ts', '缺氧任务日志写入失败', { taskId: this.id });
        this.failed = true;
      });
    return this.tail;
  }

  /** 初次只读取高水位，之后每次最多追至 256 条历史的末端。 */
  private async poll() {
    try {
      for (let index = 0; index < 8; index++) {
        const response = await this.transport.call('oni_events', { after: this.cursor });
        const page = response.data as Page;
        if (!response.ok || !Array.isArray(page?.events) || !Number.isSafeInteger(page.last)) throw new Error();
        if (this.session !== page.session) {
          if (this.session) await this.write({ kind: 'message-gap', reason: 'restart' });
          this.session = page.session;
          this.cursor = page.last;
          return;
        }
        if (page.gap) await this.write({ kind: 'message-gap', reason: 'expired' });
        for (const event of page.events) {
          if (event.kind === 'message' && assistantVisible(event.data as ChannelMessage,this.solo)) {
            await this.write({ kind: 'message', message: event.data });
            const message = event.data as ChannelMessage;
            if ((message.source === 'game' || message.sender==='developer') && message.channel!=='dispatch' && typeof message.text === 'string' && !/^\/(中止任务|停止任务)$/.test(message.text.trim())) {
              this.incoming.push(message);
            }
          }
          if (event.kind === 'unloaded') {
            clearInterval(this.timer);
            this.session = undefined;
            return;
          }
        }
        this.cursor = page.next;
        if (this.cursor >= page.last) return;
      }
    } catch {
      await this.write({ kind: 'message-gap', reason: 'unavailable' });
    }
  }

  /** 与定时补读串行，避免同一消息被交给模型两次。每轮只附最近的 8 条，完整历史仍在日志中。 */
  async playerUpdates() {
    if (!this.reading && this.session)
      this.reading = this.poll().finally(() => {
        this.reading = undefined;
      });
    await this.reading;
    return this.incoming.splice(0);
  }

  /** 已确认进入存档后，模型开始推理前记录起点。 */
  async watch() {
    await this.poll();
    this.timer = setInterval(() => {
      if (!this.reading)
        this.reading = this.poll().finally(() => {
          this.reading = undefined;
        });
    }, POLL_MS);
  }

  /** 同任务换档只恢复消息监听。保留原日志，跳过旧档里已存在的消息。 */
  async resume() {
    clearInterval(this.timer);
    await this.reading;
    this.session = undefined;
    this.incoming.length = 0;
    this.cursor = LAST_CURSOR;
    await this.watch();
  }

  /** 取走最后一组事件，再落盘完整答复。 */
  async finish(entry: object) {
    clearInterval(this.timer);
    await this.reading;
    if (this.session) await this.poll();
    await this.write(entry);
  }
}
