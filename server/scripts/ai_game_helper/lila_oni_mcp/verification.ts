import { createHash, randomUUID } from 'node:crypto';
import type { OniMemoryStore, VerificationRow } from './sqlite/oni_memory_store.js';
import type { Card, Scope } from './memory_store.js';
import type { Timeline } from './timeline.js';
import { PLAN, settings, type VerificationPlan } from './verification_rules.js';

/** 验收记录只留在本机，模块位置不进入公共文档。 */
export interface Verification {
  /** 所属卡片的内容指纹，纯统计更新不影响验收。 */
  fingerprint: string;
  /** 建立计划的任务。 */
  taskId: string;
  /** 关联的知识版本。 */
  version: number;
  /** 关联事件用的关键词。 */
  tags: string[];
  /** 当时的模拟时间。 */
  origin: Timeline;
  /** 防止回档后自动复用结果。 */
  latest: Timeline;
  /** 实验环境。 */
  sandbox: boolean;
  /** 当时难度。 */
  levels: Scope['levels'];
  /** 测量目标。 */
  plan: VerificationPlan;
  /** 等待条件、需要复核、回档搁置或已完成。 */
  state: 'waiting' | 'review' | 'held' | 'success' | 'failure' | 'cancelled';
  /** 等待处理的关联事件。 */
  signal?: string;
  /** 最近事件与判定证据。 */
  events: Array<{ at: string; cycle: number; reason: string }>;
}

/** 已持久化的内容均由服务器创建，计划重新核验后才可生成游戏查询。 */
export function readCheck(row: VerificationRow): Verification {
  return JSON.parse(row.payload);
}

/** 只比较会改变验收意义的属性。 */
export function fingerprint(card: Card) {
  return createHash('sha256')
    .update(JSON.stringify([card.title, card.text, card.difficulty, card.environment, card.script]))
    .digest('hex');
}

/** 事件日志有界，验收结果另有条目级历史。 */
export function saveCheck(db: OniMemoryStore, row: VerificationRow, check: Verification, reason?: string) {
  if (reason) {
    check.events.push({ at: new Date().toISOString(), cycle: check.latest.cycle, reason });
    check.events = check.events.slice(-16);
  }
  db.putVerification({
    ...row,
    pending: ['waiting', 'review', 'held'].includes(check.state),
    payload: JSON.stringify(check),
  });
}

/** 记录同一存档和世界内的新线索。线索只触发核验，不直接计分。 */
export function signalChecks(db: OniMemoryStore, scope: Scope, text: string, sourceId?: string) {
  const problem = !sourceId;
  if (!scope.timeline || !scope.saveId || !text) return;
  if (
    problem
      ? !settings.events.relatedProblem || !settings.problemKeywords.some((word) => text.includes(word))
      : !settings.events.relatedKnowledge
  )
    return;
  for (const row of db.verifications(scope.owner, scope.saveId)) {
    if (!row.pending || sourceId === row.memoryId) continue;
    const check = readCheck(row);
    if (
      check.state === 'held' ||
      check.signal ||
      check.origin.world !== scope.timeline.world ||
      !check.tags.some((tag) => tag.length >= 2 && text.includes(tag))
    )
      continue;
    check.signal = problem ? '关联问题' : '关联知识';
    saveCheck(db, row, check);
  }
}

/** 与知识写入在同一 SQLite 事务中建立计划、作废旧计划或结算。 */
export function syncChecks(
  db: OniMemoryStore,
  scope: Scope,
  taskId: string,
  card: Card,
  remove: boolean,
  plan?: VerificationPlan,
  settle?: { id: string; verdict: 'success' | 'failure'; reason: string },
) {
  if (card.layer === 'work') return;
  const timeline = scope.timeline;
  const eligible = card.layer === 'document' && !card.theory && !card.script && !remove && !card.archived;
  const key = fingerprint(card);
  let settled = false;
  if (card.layer === 'document') {
    for (const row of db.pendingVerifications()) {
      if (row.memoryId !== card.id) continue;
      const check = readCheck(row);
      const own = row.saveId === scope.saveId;
      if (
        own &&
        settle?.id === row.id &&
        timeline &&
        check.state !== 'held' &&
        sameConditions(check, scope) &&
        timeline.timeSeconds >= check.latest.timeSeconds - 1 &&
        timeline.cycle >= check.origin.cycle + check.plan.afterCycles
      ) {
        check.latest = timeline;
        check.state = settle.verdict;
        saveCheck(db, row, check, settle.reason);
        settled = true;
      } else if (!eligible || key !== check.fingerprint || (own && plan)) {
        check.state = 'cancelled';
        saveCheck(db, row, check, '知识内容、状态或验收计划已变更');
      }
    }
  }
  if (settle && !settled) throw new Error('验收记录已变更');
  if (!remove && !card.archived && !settle && card.version === 1)
    signalChecks(db, scope, [card.title, ...card.tags].join(' '), card.id);
  if (!plan) return;
  if (!eligible || !scope.saveId || !timeline) throw new Error('无法为此条目建立验收');
  const check: Verification = {
    fingerprint: key,
    taskId,
    version: card.version,
    tags: [card.title, ...card.tags],
    origin: timeline,
    latest: timeline,
    sandbox: scope.sandbox,
    levels: scope.levels,
    plan: PLAN.parse(plan),
    state: 'waiting',
    events: [],
  };
  saveCheck(
    db,
    { id: randomUUID(), owner: scope.owner, saveId: scope.saveId, memoryId: card.id, pending: true, payload: '' },
    check,
    '已登记验收目标',
  );
}

/** 只允许在记录的存档条件下完成验收。 */
export function sameConditions(check: Verification, scope: Scope) {
  return (
    check.origin.world === scope.timeline?.world &&
    scope.sandbox === check.sandbox &&
    Object.entries(check.levels).every(([key, level]) => scope.levels[key] === level)
  );
}
