import { isDeepStrictEqual } from 'node:util';
import { reviewStatus } from './review_policy.js';
import { readCheck, saveCheck, sameConditions } from './verification.js';
import { PLAN } from './verification_rules.js';
import { z } from 'zod';
import { CARD, CONTENT, type MemoryShelf, summary } from './memory_store.js';
import type { OniMemoryStore } from './sqlite/oni_memory_store.js';

const FIELDS = CONTENT.extend({ text: CARD.shape.text, tags: CARD.shape.tags }).strict();
const COMMAND = z.strictObject({
  action: z.enum([
    'review',
    'merge',
    'split',
    'create',
    'update',
    'archive',
    'enable',
    'remove',
    'restore',
    'schedule',
    'cancelVerification',
    'pass',
    'fail',
  ]),
  second: z.strictObject({ id: z.uuid(), version: z.int().positive() }).optional(),
  part: FIELDS.optional(),
  plan: PLAN.optional(),
  verificationId: z.uuid().optional(),
  id: z.uuid().optional(),
  version: z.int().positive().optional(),
  historyId: z.int().positive().optional(),
  saveId: z.string().max(80).optional(),
  session: z.string().max(96).optional(),
  content: FIELDS.optional(),
  reason: z.string().trim().min(1).max(240),
  decision: z.enum(['approve', 'reject']).optional(),
});

/** 管理入口依据服务器确认的当前档位构造书架。 */
export function manageLibrary(shelf: MemoryShelf, db: OniMemoryStore, body?: unknown, id?: string | null) {
  const { scope } = shelf;
  const cards = shelf.catalog();
  if (body === undefined) {
    const hits = new Map<
      string,
      Array<{ taskId: string; version: number; at: string; source: string; reasons: string[] }>
    >();
    for (const row of db.hits(scope.owner, scope.saveId)) {
      const list = hits.get(row.id) ?? [];
      list.push({ taskId: row.taskId, version: row.version, ...JSON.parse(row.payload) });
      hits.set(row.id, list);
    }
    if (id) {
      const card = cards.find((c) => c.id === id);
      if (card) shelf.baseline(card);
      const deleted = card
        ? undefined
        : db
            .historyHeads(scope.owner, scope.saveId)
            .map((row) => JSON.parse(row))
            .find((row) => row.id === id && !row.after);
      if (!card && !deleted) throw new Error('条目已不可用');
      const checks = scope.saveId
        ? db
            .verifications(scope.owner, scope.saveId, id)
            .map((row) => ({ id: row.id, pending: row.pending, ...readCheck(row) }))
        : [];
      return {
        hits: hits.get(id)?.slice(0, 20) ?? [],
        checks,
        history: shelf.history(id, card?.layer ?? deleted.layer),
        script: card?.script,
      };
    }
    const last = db.historyHeads(scope.owner, scope.saveId).map((row) => JSON.parse(row));
    const known = new Set(last.map((row) => row.id));
    const current = new Set(cards.map((row) => row.id));
    const pending = new Set(
      scope.saveId
        ? db
            .verifications(scope.owner, scope.saveId)
            .filter((row) => row.pending)
            .map((row) => row.memoryId)
        : [],
    );
    const entries = cards.map((card) => {
      if (!known.has(card.id)) shelf.baseline(card);
      return {
        ...summary(card, scope.timeline),
        metrics: card.metrics,
        hits: hits.get(card.id)?.length ?? 0,
        review: reviewStatus(card, scope, hits.get(card.id)?.length),
        stats: card.stats,
        pending: pending.has(card.id),
        source: card.source,
        archived: !!card.archived,
        updated: card.updated,
        saveId: card.saveId,
        applicable: !!shelf.get(card.id),
      };
    });
    for (const row of last)
      if (!row.after && row.before && !current.has(row.id)) {
        entries.push({
          ...summary(CARD.parse(row.before), scope.timeline),
          deleted: true,
          hits: hits.get(row.id)?.length ?? 0,
          review: reviewStatus(CARD.parse(row.before), scope, hits.get(row.id)?.length),
          metrics: row.before.metrics,
          stats: row.before.stats,
          pending: false,
          archived: true,
          updated: row.at,
          saveId: row.before.saveId,
          source: row.before.source,
          applicable: false,
        } as (typeof entries)[number]);
      }
    return {
      entries,
      pending: db.pendingReviews(scope.owner).map((row) => ({ id: row.id, ...JSON.parse(row.payload), createdAt: row.createdAt })),
      pendingCount: db.pendingReviewCount(scope.owner),
      build: scope.build,
      dlc: scope.dlc,
      modVersion: scope.modVersion,
      saveId: scope.saveId,
      session: scope.session,
      timeline: scope.timeline,
      levels: scope.levels,
    };
  }
  const {
    second,
    part,
    plan,
    verificationId,
    action,
    id: target,
    version,
    historyId,
    content,
    reason,
    saveId,
    session,
    decision,
  } = COMMAND.parse(body);
  if (action === 'review') {
    if (!target || !decision || second || part || plan || verificationId || version || historyId)
      throw new Error('审核参数无效');
    const row = db.pendingReviews(scope.owner).find((item) => item.id === target);
    if (!row) throw new Error('审核条目不存在或已处理');
    const pending = JSON.parse(row.payload) as { content: z.infer<typeof FIELDS>; reason: string; report: string; target?: {id:string;version:number} };
    let accepted: z.infer<typeof FIELDS> | undefined;
    if (decision === 'approve') {
      accepted = FIELDS.parse(content ?? pending.content);
      if (pending.content.theory) accepted.theory = true;
      if(accepted.summaryModel!==pending.content.summaryModel)throw Error('总结模型与送审记录不一致');
      if (accepted.layer === 'work') throw new Error('工作记忆不能入库');
      if (accepted.layer === 'save' && (!scope.saveId || !scope.timeline || saveId !== scope.saveId || session !== scope.session))
        throw new Error('无法确认当前存档和会话，请刷新');
      if (accepted.layer !== 'save' && (saveId || session)) throw new Error('审核范围参数多余');
      if (accepted.layer === 'save') accepted.difficulty = 'all';
      if (accepted.layer === 'practice' && accepted.difficulty !== 'all' && !Object.keys(accepted.difficulty).length)
        throw new Error('请填写难度');
    }
    if (!db.decideReview(scope.owner, target, decision === 'approve' ? 'approved' : 'rejected'))
      throw new Error('审核条目已被处理');
    if (accepted) {
      try {
        // 审核摘要可能含存档细节，仅保留在本机审核队列，不复制到共享版本历史。
        const prior = cards.find(card => card.id === pending.target?.id);
        if (pending.target && (!prior || prior.version !== pending.target.version || prior.layer !== accepted.layer ||
            prior.archived || prior.script || prior.source.startsWith('oni_knowledge.json#')))
          throw Error('待修订条目版本或分类已变化，请重新审核');
        shelf.commit(accepted, prior, false, undefined, { actor: 'admin', reason });
      } catch (error) {
        db.reopenReview(scope.owner, target);
        throw error;
      }
    }
    return { ok: true, decision, pendingCount: db.pendingReviewCount(scope.owner) };
  }
  const prior = cards.find((card) => card.id === target);
  if (action === 'merge' || action === 'split') {
    const merge = action === 'merge';
    const other = cards.find((c) => c.id === second?.id);
    if (
      !prior ||
      prior.version !== version ||
      prior.layer === 'work' ||
      !content ||
      plan ||
      verificationId ||
      historyId ||
      merge !== !!second ||
      merge === !!part ||
      (merge && (!other || other.id === prior.id || other.version !== second?.version))
    )
      throw new Error('整理参数不匹配或知识版本已变更');
    if (
      prior.layer === 'save' &&
      (!scope.saveId || scope.saveId !== saveId || scope.session !== session || !scope.timeline)
    )
      throw new Error('无法核对存档');
    const sources = other ? [prior, other] : [prior];
    const results = part ? [content, part] : [content];
    if (
      sources.some((row) => row.script || row.archived) ||
      [...sources, ...results].some(
        (row) =>
          row.layer !== prior.layer ||
          !isDeepStrictEqual(row.difficulty, prior.difficulty) ||
          !isDeepStrictEqual([...row.environment].sort(), [...prior.environment].sort()),
      )
    )
      throw new Error('只能整理同层、同难度、同环境的在用非脚本知识');
    const created = shelf.reorganize(action, sources, results, reason);
    return { ok: true, id: created[0].id, version: created[0].version, created: created.map((c) => c.id) };
  }
  if (second || part || (historyId && action !== 'restore')) throw new Error('多余的整理参数');
  if (action === 'restore') {
    if (!target || !version || !historyId || content || plan || verificationId) throw new Error('恢复参数无效');
    const head = db
      .historyHeads(scope.owner, scope.saveId)
      .map((row) => JSON.parse(row))
      .find((row) => row.id === target);
    const layer = prior?.layer ?? head?.layer;
    if (!layer || (layer === 'save' && (!scope.saveId || saveId !== scope.saveId || session !== scope.session)))
      throw new Error('无法确认恢复条目范围');
    const pub = layer === 'practice' || layer === 'foundation';
    const raw = db.historyEntry(pub ? 0 : scope.owner, layer === 'save' ? scope.saveId : '', target, historyId);
    const selected = raw && JSON.parse(raw);
    if (!selected || selected.id !== target || selected.layer !== layer) throw new Error('历史版本无效');
    const snapshot = (selected.after ?? selected.before) as Record<string, any> | undefined;
    if (!snapshot || snapshot.id !== target || snapshot.layer !== layer || !Number.isInteger(snapshot.version))
      throw new Error('历史版本没有可恢复快照');
    const expected = prior?.version ?? (head?.before as Record<string, any> | undefined)?.version;
    if (!expected || expected !== version || (prior && head && !head.after) || (!prior && head?.after))
      throw new Error('条目已变更，请刷新后再操作');
    if (layer === 'save' && !scope.timeline) throw new Error('无法确认当前存档时间线');
    const restored = CARD.parse(snapshot);
    const lastDeleted = head?.before as Record<string, any> | undefined;
    const restoreSnapshot = prior
      ? restored
      : CARD.parse({
          ...restored,
          version: expected,
          stats: lastDeleted?.stats ?? restored.stats,
          acceptance: lastDeleted?.acceptance ?? restored.acceptance,
          metrics: lastDeleted?.metrics ?? restored.metrics,
        });
    const updated = shelf.commit(
      restored,
      prior,
      false,
      restored.script,
      { actor: 'admin', reason, restoreSnapshot, restoreHistoryId: historyId },
      !!(prior?.archived ?? lastDeleted?.archived) || !!restored.archived,
    );
    return { ok: true, id: updated.id, version: updated.version };
  }
  if (action === 'create' ? target || version : !prior || prior.version !== version)
    throw new Error('条目已变更，请刷新后再操作');
  const write = action === 'create' || action === 'update';
  if (write !== !!content) throw new Error('缺少内容或请求包含多余字段');
  if (action === 'schedule' || action === 'cancelVerification' || action === 'pass' || action === 'fail') {
    if (
      !prior ||
      prior.layer !== 'practice' ||
      prior.script ||
      !scope.timeline ||
      !scope.saveId ||
      scope.saveId !== saveId ||
      scope.session !== session
    )
      throw new Error('无法确认验收条目和存档');
    if (action === 'schedule') {
      if (!plan || !shelf.get(prior.id)) throw new Error('缺少计划或当前环境不适用');
      const updated = shelf.commit(prior, prior, false, undefined, { actor: 'admin', reason, plan });
      return { ok: true, id: updated.id, version: updated.version };
    }
    const row = db
      .verifications(scope.owner, scope.saveId, prior.id)
      .find((row) => row.id === verificationId && row.pending);
    if (!row) throw new Error('计划已变更');
    const check = readCheck(row);
    if (action === 'cancelVerification') {
      check.state = 'cancelled';
      saveCheck(db, row, check, reason);
      return { ok: true, id: prior.id };
    }
    if (
      !sameConditions(check, scope) ||
      check.state !== 'review' ||
      scope.timeline.timeSeconds < check.latest.timeSeconds - 1 ||
      !shelf.get(prior.id)
    )
      throw new Error('当前无法人工验收');
    const verdict = action === 'pass' ? 'success' : 'failure';
    const updated = shelf.commit(prior, prior, false, undefined, {
      actor: 'admin',
      reason,
      verificationId,
      verdict,
      report: check.plan.goal,
    });
    return { ok: true, id: updated.id, version: updated.version };
  }
  const item = content ?? prior!;
  if (item.layer === 'work' || (prior && prior.layer !== item.layer)) throw new Error('不可更换记忆归属');
  if (
    item.layer === 'save' &&
    (!scope.saveId || scope.saveId !== saveId || scope.session !== session || !scope.timeline)
  )
    throw new Error('无法确认当前存档和时间线，请刷新');
  if (content && content.layer === 'save') content.difficulty = 'all';
  if (item.layer === 'practice' && item.difficulty !== 'all' && !Object.keys(item.difficulty).length)
    throw new Error('请填写难度');
  const archive = action === 'archive' ? true : action === 'enable' ? false : undefined;
  const updated = shelf.commit(item, prior, action === 'remove', prior?.script, { actor: 'admin', reason }, archive);
  return { ok: true, id: updated.id, version: updated.version };
}

/** 查看历史驳回，不提供修改、重放或转批准的入口。 */
export function rejectedSubmissions(db: OniMemoryStore, owner: number, cursor: string | null) {
  const before = cursor === null ? undefined : z.coerce.number().int().positive().parse(cursor);
  const rows = db.rejections(owner, before);
  const page = rows.slice(0, 20);
  return {
    rejected: page.map(({id, payload, createdAt}) => ({id, createdAt, ...JSON.parse(payload)})),
    next: rows.length > page.length ? page.at(-1)?.cursor : undefined,
  };
}
