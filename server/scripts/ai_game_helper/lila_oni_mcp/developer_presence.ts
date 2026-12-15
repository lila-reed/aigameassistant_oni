import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DATA_ROOT } from '@aigameassistant/sdk';
import { join } from 'node:path';

/** 在线状态允许的最大心跳间隔。 */
export const DEVELOPER_PRESENCE_TTL_MS = 10_000;
/** 心跳刷新周期，明显短于在线状态过期时间。 */
export const DEVELOPER_PRESENCE_HEARTBEAT_MS = 2_000;
const PRESENCE_ROOT = join(DATA_ROOT, 'oni_helper/developer_presence');
const FILE_PREFIX = 'presence-';

interface PresenceRecord {
  id: string;
  pid: number;
  saveId: string;
  session: string;
  heartbeat: number;
}

function validRecord(value: unknown): value is PresenceRecord {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<PresenceRecord>;
  return typeof row.id === 'string' && /^[a-f0-9-]{36}$/i.test(row.id) &&
    Number.isSafeInteger(row.pid) && (row.pid ?? 0) > 0 && typeof row.saveId === 'string' &&
    row.saveId.length > 0 && typeof row.session === 'string' && row.session.length > 0 &&
    Number.isFinite(row.heartbeat);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 本地开发者终端在线租约管理器。可注入独立目录供离线测试使用。 */
export class DeveloperPresence {
  constructor(private readonly root = PRESENCE_ROOT, private readonly now = Date.now) {}

  /** 注册当前 CLI 进程，并返回续租和清理句柄。 */
  start(saveId: string, session: string): { refresh(): void; close(): void } {
    if (!saveId || !session) throw new Error('开发者在线状态缺少存档或会话');
    mkdirSync(this.root, { recursive: true });
    const id = randomUUID();
    const path = join(this.root, `${FILE_PREFIX}${id}.json`);
    let closed = false, published=false;
    const refresh = () => {
      if (closed) return;
      const row: PresenceRecord = { id, pid: process.pid, saveId, session, heartbeat: this.now() };
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(row), { encoding: 'utf8', mode: 0o600 });
        renameSync(temporary, path);
        published=true;
      } catch(error) {
        // Windows 读取租约的瞬间可能禁止替换。保留旧心跳，下一次刷新重试，
        // 超过 TTL 仍不可写时由平台判为离线，不让定时器异常打断模型任务。
        if(!published || !['EPERM','EACCES','EBUSY'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      } finally {
        try { rmSync(temporary, { force: true }); } catch { /* 清理临时文件尽力而为。 */ }
      }
    };
    refresh();
    return {
      refresh,
      close: () => {
        if (closed) return;
        closed = true;
        try { rmSync(path, { force: true }); } catch { /* 进程退出时租约也会过期。 */ }
      },
    };
  }

  /** 查询匹配档位的有效租约，并清理失效或过期记录。 */
  online(saveId: string, session: string): boolean {
    let names: string[];
    try { names = readdirSync(this.root); } catch { return false; }
    const now = this.now();
    let found = false;
    for (const name of names) {
      if (!name.startsWith(FILE_PREFIX) || !name.endsWith('.json')) continue;
      const path = join(this.root, name);
      let row: PresenceRecord | undefined;
      try {
        const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
        if (validRecord(parsed)) row = parsed;
      } catch { /* 不完整或损坏的租约会被移除。 */ }
      if (!row || now - row.heartbeat > DEVELOPER_PRESENCE_TTL_MS || row.heartbeat > now + 1_000 || !processIsAlive(row.pid)) {
        // 避免并发续租刚替换同名文件时误删新状态。
        try {
          const current = JSON.parse(readFileSync(path, 'utf8')) as Partial<PresenceRecord>;
          if (!row || current.id === row.id && current.heartbeat === row.heartbeat) rmSync(path, { force: true });
        } catch { /* 文件已由并发关闭清理。 */ }
        continue;
      }
      if (row.saveId === saveId && row.session === session) found = true;
    }
    return found;
  }
}

/** 查询当前仓库 `.bin` 下是否有仍存活且匹配档位的开发者终端。 */
export function developerOnline(saveId: string, session: string): boolean {
  return new DeveloperPresence().online(saveId, session);
}

