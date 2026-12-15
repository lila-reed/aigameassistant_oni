import { ENGINEERING, engineeringTerms, matchesDimensions, type Engineering } from './engineering.js';
import { validBlueprintReference } from './blueprint_library.js';
import { terms, normalizeQuestion, matchesTopic } from './knowledge_terms.js';
import { reviewStatus, matchReasons } from './review_policy.js';
import { createMetrics, METRICS, verifiedMetrics } from './metrics.js';
import { readCheck, signalChecks, syncChecks, sameConditions } from './verification.js';
import type { VerificationPlan } from './verification_rules.js';
import { assessTimeline, TIMELINE, type Timeline } from './timeline.js';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { OniMemoryStore } from './sqlite/oni_memory_store.js';
import rawLibrary from '../../../config/agents/game_helper/oni_knowledge.json' with { type: 'json' };
import { lookup, MAX_CARDS, MAX_CHARS } from './knowledge.js';
import { DocumentLibrary, LIBRARY_ROOT as ROOT } from './documents.js';

type ManualKnowledgeCard = {
  id: string; title: string; terms: string[]; text: string; summaryModel: string;
  category: string; engineering?: Record<string, unknown>;
};
const library: { build: string; verified: string; baseline?: unknown; cards: ManualKnowledgeCard[] } = rawLibrary;

const SHARED = ['foundation', 'practice'] as const;
export const LAYER = z.enum([...SHARED, 'save', 'work']);
export const SCRIPT = z.strictObject({
  source: z.string().min(1).max(3200),
  examples: z
    .array(z.strictObject({ input: z.json(), expected: z.json() }))
    .min(2)
    .max(5),
});
export const LEVELS = z.record(z.string().regex(/^[A-Za-z0-9_]+$/), z.string().min(1).max(80));
const plain = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^<>\x00-\x1f]+$/);
const multiline = z.string().trim().min(1).max(900).regex(/^[^<>\x00-\x08\x0b\x0c\x0e-\x1f]+$/);
/** 实际请求中的模型名，不使用账号、展示标签或路由哈希。 */
export const SUMMARY_MODEL = z.string().trim().min(1).max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/).refine(id=>!/^([a-f0-9]{64}|https?:)/i.test(id));
export const CONTENT = z.object({
  /** 来自纯理论讲解，不能据此推定实测成功。 */
  theory: z.literal(true).optional(),
  summaryModel: SUMMARY_MODEL,
  layer: LAYER,
  title: plain(48),
  text: plain(240),
  tags: z.array(plain(24)).min(1).max(8),
  environment: z.array(plain(48)).max(4),
  engineering: ENGINEERING.optional(),
  difficulty: z.union([z.literal('all'), LEVELS]),
});
/** 成功和失败使用拉普拉斯平滑，未定结果不参与分母。 */
export const STATS = z.strictObject({
  success: z.int().nonnegative(),
  failure: z.int().nonnegative(),
  uncertain: z.int().nonnegative(),
});
export const EMPTY_STATS = { success: 0, failure: 0, uncertain: 0 };
export function confidence(card: Pick<Card, 'stats' | 'layer'>) {
  if (card.layer !== 'practice') return;
  const stats = card.stats ?? EMPTY_STATS;
  return { ...stats, score: Math.round((100 * (stats.success + 1)) / (stats.success + stats.failure + 2)) };
}
/** 对存档知识记录写入时的实际游戏时间。 */
export const CARD = CONTENT.extend({
  text: multiline,
  tags: z.array(plain(32)).min(1).max(24),
  archived: z.boolean().optional(),
  metrics: METRICS.optional(),
  acceptance: STATS.optional(),
  stats: STATS.optional(),
  saveId: z.string().min(1).optional(),
  timeline: TIMELINE.optional(),
  id: z.uuid(),
  version: z.int().positive(),
  updated: z.iso.datetime(),
  source: z.string().max(64),
  script: SCRIPT.optional(),
}).strict();
/** 审核后的卡片，条件由宿主校验，不信任模型提供的存储位置。 */
export type Card = z.infer<typeof CARD>;
/** 一次任务的真实游戏边界。 */
export interface Scope {
  /** 本次加载的存档是否有规划版本字段。 */
  planLinked?: boolean;
  /** 宿主解析当前存档头的版本引用。 */
  planRefs?: Record<string,string>;
  /** 游戏实际加载的 MOD 和 DLC 组合。 */
  modVersion?: string;
  /** 排序后的内容包标识。 */
  dlc?: string;
  /** 当前游戏构建。 */
  build?: string;
  /** 旧存档兼容分区号。 */
  owner: number;
  /** 当前游戏内进度。 */
  timeline?: Timeline;
  /** 存档标识，空值禁用存档库。 */
  saveId: string;
  /** 单次读档标识。 */
  session: string;
  /** 当前世界难度项。 */
  levels: Record<string, string>;
  /** 游戏侧沙盒是否开启。 */
  sandbox: boolean;
}

/** 按词取候选，以标题、标签和工程字段优先排序；正文重叠需有多词证据。 */
class Index {
  /** 一条 ID 只对应一个当前版本。 */
  readonly cards = new Map<string, Card>();
  /** 词元到卡片编号。 */
  private readonly postings = new Map<string, Set<string>>();
  /** 更新时先删除旧索引。 */
  change(card: Card, remove = false) {
    const old = this.cards.get(card.id);
    if (old) {
      this.cards.delete(old.id);
      for (const term of terms([old.title, ...old.tags, old.text, ...engineeringTerms(old.engineering)].join(' '))) {
        const bucket = this.postings.get(term);
        bucket?.delete(old.id);
        if (!bucket?.size) this.postings.delete(term);
      }
    }
    if (remove) return;
    this.cards.set(card.id, card);
    for (const term of terms([card.title, ...card.tags, card.text, ...engineeringTerms(card.engineering)].join(' '))) {
      const bucket = this.postings.get(term) ?? new Set<string>();
      bucket.add(card.id);
      this.postings.set(term, bucket);
    }
  }
  /** 精确编号以及标签优先。 */
  find(query: string, automatic = false) {
    const question = automatic ? normalizeQuestion(query) : query.toLowerCase().replace(/初始选人|开局人选/g, '开局选人');
    const words = automatic ? [] : question.trim().split(/\s+/).filter(word => word.length >= 2);
    const keys = terms(question);
    // 单字标签（如“床”）在连续中文中不会生成双字索引键。
    if (automatic)
      for (const char of question) if (/\p{Script=Han}/u.test(char) && this.postings.has(char)) keys.add(char);
    const explicitIds = new Set<string>();
    const scores = new Map<string, number>();
    for (const id of question.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi) ?? []) {
      if (this.cards.has(id)) {
        explicitIds.add(id);
        scores.set(id, 0);
      }
    }
    for (const term of keys) {
      for (const id of this.postings.get(term) ?? []) scores.set(id, (scores.get(id) ?? 0) + 1);
    }
    const ranked = [];
    for (const [id, overlap] of scores) {
      const card = this.cards.get(id)!;
      const engineering = engineeringTerms(card.engineering);
      const titleHit = matchesTopic(question, keys, card.title);
      const tagCount = card.tags.filter(tag => matchesTopic(question, keys, tag)).length;
      const engineeringHit = engineering.some(value =>
        value.length >= 2 && !/^(true|false|[0-9.]+)$/.test(value) && matchesTopic(question, keys, value));
      // 自动上下文沿用经过验证的优先级；避免正文词频改变设施别名的首选条目。
      const explicitId = explicitIds.has(id);
      if (automatic) {
        if (!explicitId && !titleHit && !tagCount && !engineeringHit) continue;
        ranked.push({card, score:(explicitId ? 10000 : 0) + (titleHit ? 100 : 0) + tagCount * 5 +
          (engineeringHit ? 4 : 0) + overlap});
        continue;
      }
      const titleTerms = terms(card.title);
      const tagTerms = terms(card.tags.join(' '));
      const bodyTerms = terms(card.text);
      const titleOverlap = [...keys].filter(term => titleTerms.has(term)).length;
      const tagOverlap = [...keys].filter(term => tagTerms.has(term)).length;
      const bodyOverlap = [...keys].filter(term => bodyTerms.has(term));
      const exactId = question.trim() === id.toLowerCase();
      // “兴趣”“选人”等短主题可命中更长标题或标签，单个正文词不足以建立相关性。
      const shortTopic = words.some(term => keys.has(term) && (tagTerms.has(term) || titleTerms.has(term)));
      if (!explicitId && !shortTopic && !titleHit && !tagCount && !engineeringHit && bodyOverlap.length < 2) continue;
      let score = explicitId ? 10000 : 0;
      if (exactId) score += 10000;
      if (titleHit) score += 160;
      score += titleOverlap * 18;
      if (tagCount) score += 48;
      score += tagOverlap * 8;
      if (engineeringHit) score += 32;
      // 逆文档频率降低“基地”“材料”等泛词对排序的影响。
      for (const term of bodyOverlap) {
        const frequency = this.postings.get(term)?.size ?? 1;
        score += Math.log((this.cards.size + 1) / (frequency + 1)) + 1;
      }
      ranked.push({ card, score });
    }
    return ranked;
  }
}

/** 共享 JSON 只在首次打开时读取，之后写入同步刷新索引。 */
export class SharedLibrary extends Index {
  /** 复用同一配置根目录，文档不进入知识卡的索引、计数或自动上下文。 */
  readonly documents: DocumentLibrary;
  /** 一个文件对应一条知识，提交时可以逐条审阅。 */
  constructor(
    private readonly root = ROOT,
    readonly includesManual = root === ROOT,
  ) {
    super();
    this.documents = new DocumentLibrary(root);
    if (includesManual) {
      // 保留人工原稿，修改和反馈只写同编号的覆盖文件。
      for (const row of library.cards) {
        const hex = createHash('sha256')
          .update('oni-manual:' + row.id)
          .digest('hex');
        const id = [
          hex.slice(0, 8),
          hex.slice(8, 12),
          '5' + hex.slice(13, 16),
          '8' + hex.slice(17, 20),
          hex.slice(20, 32),
        ].join('-');
        this.change(
          CARD.parse({
            id,
            metrics: library.baseline,
            stats: { ...EMPTY_STATS, success: 1 },
            title: row.title,
            summaryModel: row.summaryModel,
            text: row.text,
            ...(row.engineering && {engineering:row.engineering}),
            tags: [...new Set([row.id, ...row.terms])],
            layer: row.category === '实测' ? 'practice' : 'foundation',
            environment: [library.build],
            difficulty: 'all',
            source: 'oni_knowledge.json#' + row.id,
            version: 1,
            updated: library.verified + 'T00:00:00.000Z',
          }),
        );
      }
    }
    for (const layer of SHARED) {
      const directory = join(root, layer);
      if (!existsSync(directory)) continue;
      for (const name of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
        // 仅在读取既有磁盘记录时迁移。新建和审核均无默认值。
        const raw = JSON.parse(readFileSync(join(directory, name), 'utf8'));
        const legacy = !Object.hasOwn(raw,'summaryModel');
        const card = CARD.parse(legacy ? {...raw,summaryModel:'gpt-6.1-terra'} : raw);
        if (
          card.layer !== layer ||
          name !== card.id + '.json' ||
          (this.cards.has(card.id) && this.cards.get(card.id)?.source !== card.source)
        )
          throw new Error('共享知识编号冲突');
        if (!card.metrics || legacy) this.save(card.metrics ? card : migrate(card), false);
        else this.change(card);
      }
    }
  }
  /** 同目录原子替换，不允许模型决定文件名。 */
  save(card: Card, remove: boolean) {
    CARD.parse(card);
    const directory = join(this.root, card.layer);
    mkdirSync(directory, { recursive: true });
    const file = join(directory, card.id + '.json');
    if (remove) unlinkSync(file);
    else {
      const temp = file + '.' + randomUUID() + '.tmp';
      writeFileSync(temp, JSON.stringify(card, null, 2) + '\n', { flag: 'wx' });
      renameSync(temp, file);
    }
    this.change(card, remove);
  }
}

/** 只补齐缺少统计的旧记录，保留已有样本。 */
function migrate(card: Card): Card {
  const stats =
    card.stats && card.stats.success + card.stats.failure ? card.stats : { ...(card.stats ?? EMPTY_STATS), success: 1 };
  return CARD.parse({ ...card, stats, metrics: createMetrics(true) });
}

/** 对外仅返回可阅读的摘要，脚本按编号另取。 */
export function summary(card: Card, current?: Timeline) {
  const { id, layer, title, text, tags, difficulty, environment, script, version } = card;
  const time =
    layer === 'save' ? { recorded: card.timeline, current, ...assessTimeline(card.timeline, current) } : undefined;
  return {
    id,
    layer,
    title,
    text,
    tags,
    difficulty,
    environment,
    version,
    summaryModel: card.summaryModel,
    ...(card.theory && { theory: card.theory }),
    script: !!script,
    ...(card.engineering && {engineering:card.engineering}),
    confidence: confidence(card),
    acceptance: card.acceptance && confidence({ layer: card.layer, stats: card.acceptance }),
    time,
  };
}

/** 写入来源只保留在 SQLite 审计表。 */
export interface Audit {
  /** 只在本机数据库中持久化的计划。 */
  plan?: VerificationPlan;
  /** 同步结算指定记录。 */
  verificationId?: string;
  /** 提交审核时的游戏时钟。 */
  timeline?: Timeline;
  /** 这次变动的原因。 */
  reason: string;
  /** 审核前的材料摘要，保留在本机审核记录。 */
  report?: string;
  /** 工具回读。 */
  evidence?: string[];
  /** 来源类型。 */
  actor?: 'admin' | 'librarian' | 'teaching' | 'feedback' | 'import' | 'verification';
  /** 审核后的结果。 */
  verdict?: keyof typeof EMPTY_STATS;
  /** 指定要复原的可信历史统计快照。 */
  restoreSnapshot?: Card;
  /** 恢复目标历史记录的唯一键。 */
  restoreHistoryId?: number;
  /** 仅限宿主纠正最近一次误判的反馈，保留原审核历史。普通反馈和管理员编辑不传此项。 */
  supersedesFeedbackId?: number;
  /** 人工合并或拆分原文及其版本，原件继续保留全部证据。 */
  relation?: { operation: 'merge' | 'split'; sources: { id: string; version: number }[]; group: string };
  /** 审核前的使用报告。 */
  outcome?: keyof typeof EMPTY_STATS;
}

/** 仅加载当前档位的现场记录。工作卡永不写盘。 */
export class MemoryShelf {
  /** 人工整理涉及多条卡片。SQLite 失败时同步补偿已写的共享文件与索引。 */
  private batch?: Array<() => void>;
  /** 任务局部索引。 */
  private readonly local = new Index();
  /** 关闭后禁止迟到的工作卡重新进入会话。 */
  closed = false;
  /** 助手与审核员只能按关键字查索引及按编号读正文。 */
  get documents(): Pick<DocumentLibrary, 'search' | 'read'> {
    return this.shared.documents;
  }
  /** 预加载当前存档的存档卡。 */
  constructor(
    readonly scope: Scope,
    private readonly shared: SharedLibrary,
    private readonly db: OniMemoryStore,
    private readonly taskId: string,
    private readonly reviewer?: string,
  ) {
    this.load();
  }
  /** 未收录的提案只保留在本机审计记录中。 */
  recordRejection(report: object, reason: string) {
    this.db.recordRejection(this.scope.owner, randomUUID(), JSON.stringify({
      report, reason, taskId: this.taskId, reviewer: this.reviewer,
    }));
  }
  /** 将候选写入共享的人工审核队列，不进入任何检索索引。 */
  addPendingReview(content: z.infer<typeof CONTENT>, reason: string, report: string, prior?: Card) {
    const id = randomUUID();
    content=CONTENT.parse(content);
    this.checkEngineering(content);
    const target = prior && { id: prior.id, version: prior.version };
    const fingerprint = createHash('sha256').update(JSON.stringify(target ? {content,target} : content)).digest('hex');
    return this.db.addPendingReview(this.scope.owner, id, fingerprint, JSON.stringify({ content, reason, report, target }));
  }
  /** 只登记实际进入模型上下文或执行过的条目。禁止将原始提问写入共享资料。 */
  trace(card: Card, query: string, source: 'context' | 'search' | 'script') {
    if (card.layer === 'work') return;
    const { owner, saveId } = this.scope;
    const hit = {
      at: new Date().toISOString(),
      source,
      reasons: source === 'script' ? ['按编号调用脚本'] : matchReasons(card, query),
    };
    if (this.db.hit(owner, saveId, card.id, this.taskId, card.version, JSON.stringify(hit)))
      return { ...hit, id: card.id, title: card.title, version: card.version, layer: card.layer };
  }
  /** 加载当前存档范围的存档条目。 */
  private load(previous?: ReadonlyMap<string, Card>) {
    const { scope, db } = this;
    // 审核前会同步本档书架。仅在同一分区、版本与全部内容都未改变时复用引用。
    const retain = (card: Card) => {
      const old = previous?.get(card.id);
      this.local.change(old && isDeepStrictEqual(old, card) ? old : card);
    };
    for (const row of db.list(scope.owner, scope.saveId)) {
      let card = CARD.parse(JSON.parse(row));
      if (!card.metrics) {
        card = migrate(card);
        db.put(scope.owner, card.layer === 'save' ? scope.saveId : '', card.id, JSON.stringify(card));
      }
      if (card.layer === 'save' && scope.saveId && (!card.saveId || card.saveId === scope.saveId)) {
        card.saveId = scope.saveId;
        retain(card);
      }
    }
  }
  /** 仅允许在当前分区按编号取卡。 */
  get(id: string, discussion = false) {
    const card = this.local.cards.get(id) ?? this.shared.cards.get(id);
    // 管理员可能在另一个书架里改过存档卡，本任务不再下发失效的旧快照。
    if (card?.layer === 'save') {
      const current = this.db.read(this.scope.owner, this.scope.saveId, id);
      if (!current || JSON.parse(current).version !== card.version) return;
    }
    if (
      !card ||
      card.archived ||
      (!this.scope.sandbox && card.environment.some((condition) => /沙盒实验|仅沙盒/.test(condition))) ||
      (card.layer === 'work' && this.closed)
    )
      return;
    // 尚未选择难度的开局只允许主动检索公开的理论课作对照，不用于执行、脚本或自动修订。
    if (discussion && card.theory && !card.script && (card.layer === 'practice' || card.layer === 'foundation') &&
        !this.scope.saveId && this.scope.session.startsWith('new-') && !Object.keys(this.scope.levels).length) return card;
    if (
      card.difficulty !== 'all' &&
      (!Object.keys(card.difficulty).length ||
        Object.entries(card.difficulty).some(([key, value]) => this.scope.levels[key] !== value))
    )
      return;
    return card;
  }
  /** 相关问题只唤醒当前档案的待验收记录。 */
  problem(text: string) {
    signalChecks(this.db, this.scope, text);
  }
  /** 按档位检索，避免将跨档坐标随共享知识下发。 */
  pending(id: string) {
    const { owner, saveId } = this.scope;
    const row = saveId && this.db.verifications(owner, saveId, id).find((item) => item.pending);
    if (row) {
      const check = readCheck(row);
      if (sameConditions(check, this.scope)) {
        if (this.scope.timeline!.timeSeconds < check.latest.timeSeconds - 1) check.state = 'held';
        return { id: row.id, check };
      }
    }
  }
  /** 每次实际检索重新确认卡片目标，停用或不匹配的脚本不能作为可用依赖。 */
  private linked(kind:'knowledge'|'script',id:string) {
    const target=this.get(id);
    if(kind==='script' && (!target?.script || target.layer!=='practice')) return;
    return target;
  }
  /** 写入前校验关系方向，不允许从共享条目暴露私人卡号或借引用执行代码。 */
  checkEngineering(content:z.infer<typeof CONTENT>, self?:string) {
    if (!content.engineering) return;
    const info=ENGINEERING.parse(content.engineering);
    const text=engineeringTerms(info).join(' ');
    if (/账号密码|密码|令牌|密钥|api[_ -]?key|cookie|bearer\s|https?:|[a-z]:[\\/]|[\w.+-]+@[\w.-]+/i.test(text))
      throw Error('工程信息不能包含凭据或外部路径');
    const shared=content.layer==='foundation'||content.layer==='practice';
    if (shared && /本档|当前存档|这个档|这座基地|我的|预留给|ONI1\[|\.sav\b|\b[0-9a-f]{24,}\b|\b\d{11}\b|[（(]\s*\d+\s*[,，]\s*\d+\s*[）)]|\b[xy]\s*=\s*\d+/i.test(text))
      throw Error('禁止共享私人工程信息或存档坐标');
    const seen=new Set<string>();
    for(const ref of info.references??[]) {
      const key=ref.kind+':'+ref.id;
      if (seen.has(key) || ref.id===self) throw Error('工程引用重复或指向自身');
      seen.add(key);
      if (ref.kind==='blueprint') {
        if (!validBlueprintReference(ref.id)) throw Error('找不到有效的知识库蓝图');
        continue;
      }
      const target=this.linked(ref.kind,ref.id);
      if (!target ||
        (shared && !['foundation','practice'].includes(target.layer)) ||
        (target.layer==='work' && content.layer!=='work') ||
        (target.layer==='save' && !['save','work'].includes(content.layer)))
        throw Error('知识或脚本引用不存在、不可用或超出当前范围');
    }
  }
  /** 环境条件未知时只提供带条件的排查线索，禁止推断现场满足条件。 */
  search(query: string, layer?: Card['layer'], limit = 5, automatic = false, dimensions?:Engineering['dimensions']) {
    const ranked =
      (layer || dimensions) && query === '列表'
        ? [...this.shared.cards.values(),...this.local.cards.values()].map(
            (card) => ({ card, score: 1 }),
          )
        : [...this.local.find(query, automatic), ...this.shared.find(query, automatic)];
    const applicable = ranked.filter(({ card }) => (!layer || card.layer === layer) && this.get(card.id, !automatic) &&
      (!dimensions || matchesDimensions(card.engineering?.dimensions,dimensions)));
    // 精确标题或编号只展开匹配的卡片。同名但范围不同的资料仍一起展示。
    const exact = applicable.filter(({ card }) =>
      [card.id, card.title].some((value) => value.toLowerCase() === query.trim().toLowerCase()),
    );
    return (exact.length ? exact : applicable)
      .sort(
        (a, b) =>
          b.score - a.score ||
          (query === '列表' ? 0 : (confidence(b.card)?.score ?? 50) - (confidence(a.card)?.score ?? 50)) ||
          b.card.updated.localeCompare(a.card.updated),
      )
      .slice(0, limit)
      .map(({ card }) => {
        const check = card.layer === 'practice' ? this.pending(card.id)?.check : undefined;
        const unavailable=card.engineering?.references?.filter(ref=>
          ref.kind!=='blueprint' && !this.linked(ref.kind,ref.id)).map(ref=>ref.id);
        return {
          ...summary(card, this.scope.timeline),
          ...(card.theory && !this.get(card.id) && {difficultyPending:true}),
          ...(unavailable?.length && {unavailableReferences:unavailable}),
          review: reviewStatus(card, this.scope).state,
          verification: check && {
            state: check.state,
            goal: check.plan.goal,
            due: check.origin.cycle + check.plan.afterCycles,
          },
        };
      });
  }
  /** 串行审核可能晚于后续任务打开。审核前刷新存档快照，以免覆盖先前结果。 */
  refresh() {
    const previous = new Map<string, Card>();
    for (const card of this.local.cards.values()) {
      if (card.layer === 'work') continue;
      previous.set(card.id, card);
      this.local.change(card, true);
    }
    this.load(previous);
  }
  /** 任务结束时主动丢弃工作条目，即使历史页面仍保留任务摘要。 */
  close() {
    this.closed = true;
    for (const card of this.local.cards.values()) if (card.layer === 'work') this.local.change(card, true);
  }
  /** 管理界面可见全部共享条目，私人卡仍严格限定分区。 */
  catalog() {
    return [...this.shared.cards.values(), ...this.local.cards.values()].filter((card) => card.layer !== 'work');
  }
  /** 仅允许在现有存档或共享空间查阅日志。 */
  history(id: string, layer: string) {
    const pub = layer === 'foundation' || layer === 'practice';
    if (layer === 'save' && !this.scope.saveId) return [];
    return this.db
      .historyRows(pub ? 0 : this.scope.owner, layer === 'save' ? this.scope.saveId : '', id)
      .map(({ historyId, payload }) => ({ historyId, ...JSON.parse(payload) }))
      .filter((row) => row.layer === layer);
  }
  /** 记录来自 Git 或旧版数据库的可追溯起点，不杜撰历史结论。 */
  baseline(card: Card) {
    const owner = card.layer === 'foundation' || card.layer === 'practice' ? 0 : this.scope.owner;
    if (!this.db.hasHistory(owner, card.layer === 'save' ? this.scope.saveId : '', card.id))
      this.record(undefined, card, { actor: 'import', reason: '首次登记已有资料，来源 ' + card.source });
  }
  /** 快照与理由在独立表中，工作记忆不持久化。 */
  private record(before: Card | undefined, after: Card | undefined, audit: Audit) {
    const card = (after ?? before)!;
    if (card.layer === 'work') return;
    const key = card.layer === 'save' ? this.scope.saveId : '';
    const pub = card.layer === 'foundation' || card.layer === 'practice';
    const { timeline, plan, restoreSnapshot, restoreHistoryId, ...detail } = audit;
    this.db.appendHistory(
      pub ? 0 : this.scope.owner,
      key,
      card.id,
      JSON.stringify({
        owner: this.scope.owner,
        layer: card.layer,
        id: card.id,
        at: new Date().toISOString(),
        taskId: audit.actor === 'admin' || audit.actor === 'import' ? undefined : this.taskId,
        reviewer: audit.actor === 'import' || audit.actor === 'teaching' ? undefined : this.reviewer,
        actor: audit.actor ?? 'librarian',
        adminId: audit.actor === 'admin' ? this.scope.owner : undefined,
        restoredFrom: restoreHistoryId,
        ...detail,
        before,
        after,
        acceptanceBefore: before?.acceptance && confidence({ layer: card.layer, stats: before.acceptance }),
        acceptanceAfter: after?.acceptance && confidence({ layer: card.layer, stats: after.acceptance }),
        from: before && confidence(before),
        to: after && confidence(after),
      }),
    );
  }
  /** 重新核对版本，避免审核期间手动改动被覆盖。 */
  private checkVersion(prior: Card) {
    const stored = this.shared.cards.get(prior.id) ?? this.local.cards.get(prior.id);
    if (stored !== prior) throw new Error('目标条目已变更');
    if (prior.layer === 'save') {
      const row = this.db.read(this.scope.owner, this.scope.saveId, prior.id);
      if (!row || CARD.parse(JSON.parse(row)).version !== prior.version) throw new Error('目标条目已变更');
    }
  }
  /** 正在执行的任务在写入游戏之前，核对已参考版本有无变更或停用。 */
  stillCurrent(cards: Iterable<Card>) {
    for (const card of cards) {
      if (!this.get(card.id)) return false;
      try {
        this.checkVersion(card);
      } catch {
        return false;
      }
    }
    return true;
  }

  /** 新条目由管理员编写。保留旧条目的全部反例和审核日志，新结论不继承未验证的分数。 */
  reorganize(operation: 'merge' | 'split', sources: Card[], contents: z.infer<typeof CONTENT>[], reason: string) {
    const audit: Audit = {
      actor: 'admin',
      reason,
      relation: { operation, group: randomUUID(), sources: sources.map(({ id, version }) => ({ id, version })) },
    };
    return this.atomic(() => {
      for (const original of sources) this.checkVersion(original);
      const created = contents.map((content) => this.commit(content, undefined, false, undefined, audit));
      for (const original of sources) this.commit(original, original, false, undefined, audit, true);
      return created;
    });
  }
  /** 单次终审或人工整理写入同一事务，失败同步撤回文件和内存索引。 */
  atomic<T>(write: () => T): T {
    if (this.batch) throw new Error('整理任务冲突');
    const undo: Array<() => void> = [];
    this.batch = undo;
    try {
      return this.db.transaction(write);
    } catch (error) {
      for (const rollback of undo.reverse()) rollback();
      throw error;
    } finally {
      this.batch = undefined;
    }
  }
  /** 正式索引已包含人工稿，不能再拼入被停用的旧版本。 */
  manual(query: string) {
    return this.shared.includesManual ? [] : lookup(query);
  }
  /** 原证据复审不产生第二个实践样本。仅允许纠正同一所有者、同一版本最近一次独立误判。 */
  private checkedFeedbackCorrection(prior: Card | undefined, audit: Audit) {
    if (audit.supersedesFeedbackId === undefined) return false;
    if (!prior || prior.layer !== 'practice' || prior.script || prior.archived || audit.actor !== 'feedback' ||
        !audit.verdict || audit.verdict === 'failure' || audit.verificationId || audit.restoreSnapshot || !audit.evidence?.length)
      throw Error('仅可复核普通实践反馈的最近一次反例');
    const head = this.db.historyRows(0, '', prior.id)[0];
    if (!head || head.historyId !== audit.supersedesFeedbackId) throw Error('原反馈已非最新记录');
    const record = JSON.parse(head.payload);
    if (record.actor !== 'feedback' || record.verdict !== 'failure' ||
        record.verificationId || record.supersedesFeedbackId || record.taskId === this.taskId ||
        !isDeepStrictEqual(record.after, JSON.parse(JSON.stringify(prior))) ||
        !isDeepStrictEqual(record.evidence, audit.evidence) || record.report !== audit.report || record.outcome !== audit.outcome ||
        (prior.stats?.failure ?? 0) !== (record.before?.stats?.failure ?? 0) + 1)
      throw Error('复核与原反馈的版本、来源或证据不符');
    return true;
  }
  /** 只在受信任的审核提交路径调用，更新和撤回均需匹配读取版本。 */
  commit(
    content: z.infer<typeof CONTENT>,
    prior?: Card,
    remove = false,
    script?: Card['script'],
    audit: Audit = { reason: '审核通过' },
    archive?: boolean,
  ) {
    const { layer } = content;
    const pub = layer === 'foundation' || layer === 'practice';
    const key = layer === 'save' ? this.scope.saveId : '';
    if (layer === 'save' && !key) throw new Error('无法确认存档编号');
    if (layer === 'save' && !remove && archive === undefined && !audit.timeline && !this.scope.timeline)
      throw new Error('无法确认存档时间线');
    if (layer === 'work' && this.closed) throw new Error('工作会话已结束');
    if (!content.theory && !remove && archive === undefined && content.text !== prior?.text) plain(520).parse(content.text);
    if (prior && prior.layer !== layer) throw new Error('不能跨层编辑');
    if (prior) this.checkVersion(prior);
    if (
      prior?.source.startsWith('oni_knowledge.json#') &&
      (remove || (audit.actor !== 'admin' && audit.actor !== 'feedback'))
    )
      throw new Error('人工资料只允许管理员维护和使用复核');
    if (content.difficulty !== 'all' && !Object.keys(content.difficulty).length) throw new Error('缺少难度条件');
    if (!remove && !archive && (!prior || !isDeepStrictEqual(prior.engineering,content.engineering)))
      this.checkEngineering(content, prior?.id);
    const restored = audit.restoreSnapshot;
    const stats = { ...(prior?.stats ?? restored?.stats ?? EMPTY_STATS) };
    if (this.checkedFeedbackCorrection(prior, audit)) {
      if (remove || archive !== undefined || script || content !== prior) throw Error('反馈复核不能同时修改内容或归档');
      stats.failure--;
    }
    const previous = prior?.metrics ?? restored?.metrics ?? createMetrics(false);
    const metrics = audit.verdict === 'success' ? verifiedMetrics(previous, this.scope, content.environment) : previous;
    // 条件达成只验证计划中的单项指标，完整策略由独立的结果复核评分。
    if (audit.verdict && !audit.verificationId) stats[audit.verdict]++;
    const acceptance = prior?.acceptance
      ? { ...prior.acceptance }
      : restored?.acceptance
        ? { ...restored.acceptance }
        : { ...EMPTY_STATS };
    if (audit.verificationId && audit.verdict) acceptance[audit.verdict]++;
    const next = CARD.parse({
      ...content,
      script,
      metrics,
      acceptance: prior?.acceptance || restored?.acceptance || audit.verificationId ? acceptance : undefined,
      stats,
      archived: archive ?? restored?.archived ?? prior?.archived,
      saveId: key || undefined,
      timeline: key
        ? audit.restoreSnapshot
          ? this.scope.timeline
          : archive !== undefined
            ? prior?.timeline
            : (audit.timeline ?? this.scope.timeline)
        : undefined,
      id: prior?.id ?? (audit.restoreSnapshot ? restored?.id : undefined) ?? randomUUID(),
      version: (prior?.version ?? (audit.restoreSnapshot ? restored?.version : undefined) ?? 0) + 1,
      updated: new Date().toISOString(),
      source:
        restored?.source ??
        prior?.source ??
        (audit.actor === 'admin'
          ? 'admin'
          : pub
            ? createHash('sha256').update(this.taskId).digest('hex')
            : this.taskId),
    });
    if (
      !prior &&
      this.catalog().some(
        (item) =>
          item.layer === layer &&
          item.title === next.title &&
          JSON.stringify(item.difficulty) === JSON.stringify(next.difficulty) &&
          JSON.stringify(item.environment) === JSON.stringify(next.environment),
      )
    )
      throw new Error('已有同范围同标题条目');
    if (layer === 'work') {
      this.local.change(next, remove);
      this.batch?.push(() => this.local.change(prior ?? next, !prior));
      return next;
    }
    let written = false;
    try {
      const write = () => {
        if (prior) this.baseline(prior);
        this.record(prior, remove ? undefined : next, audit);
        const settle =
          audit.verificationId && audit.verdict && audit.verdict !== 'uncertain'
            ? { id: audit.verificationId, verdict: audit.verdict, reason: audit.reason }
            : undefined;
        syncChecks(
          this.db,
          { ...this.scope, timeline: audit.timeline ?? this.scope.timeline },
          this.taskId,
          next,
          remove,
          audit.plan,
          settle,
        );
        if (pub) {
          this.shared.save(next, remove);
          written = true;
        } else if (remove) this.db.remove(this.scope.owner, key, next.id);
        else this.db.put(this.scope.owner, key, next.id, JSON.stringify(next));
      };
      if (this.batch) write();
      else this.db.transaction(write);
    } catch (error) {
      if (written) this.shared.save(prior ?? next, !prior);
      throw error;
    }
    if (!pub) this.local.change(next, remove);
    this.batch?.push(() => (pub ? this.shared.save(prior ?? next, !prior) : this.local.change(prior ?? next, !prior)));
    return next;
  }
  /** 手工基础资料和运行时卡片合并，下发的每条附带作用域和适用条件。 */
  context(query: string) {
    const entries = this.search(query, undefined, 5, true).map((card) => {
      const fields = {
        layer: card.layer,
        id: card.layer === 'practice' || card.engineering ? card.id : undefined,
        title: card.title,
        confidence: card.confidence?.score,
        acceptance: card.acceptance?.score,
        verification: card.verification,
        review: card.review === 'current' ? undefined : card.review,
        time: card.time && {
          recheck: card.time.recheck,
          state: card.time.state,
          deltaCycles: card.time.deltaCycles,
          cycle: card.time.recorded?.cycle,
          world: card.time.recorded?.world,
        },
        when: card.environment,
        levels: card.difficulty,
        text: card.text,
        theory: card.theory,
        script: card.script || undefined,
        engineering: card.engineering && Object.keys(card.engineering.dimensions).slice(0,5),
      };
      let text = JSON.stringify(fields);
      // 实测条目带验收任务时可能略超预算。只合并相同难度值，保留逐项名称和完整正文、边界及验收条件。
      if (text.length > MAX_CHARS && fields.levels !== 'all') {
        const groups = new Map<string,string[]>();
        for (const [key,value] of Object.entries(fields.levels)) {
          const keys = groups.get(value) ?? [];
          keys.push(key);
          groups.set(value,keys);
        }
        const levels = Array.from(groups, ([value, keys]) => keys.join(',') + '=' + value);
        const compact = JSON.stringify({ ...fields, levels });
        if (compact.length < text.length) text = compact;
      }
      if (card.engineering && text.length>MAX_CHARS)
        text=JSON.stringify({...fields,engineering:true});
      return { id: card.id, title: card.title, text };
    });
    const manual = this.manual(query);
    // 同时命中时至少给人工规则留一个候选位置。
    const candidates = entries.length ? [entries[0], ...manual, ...entries.slice(1)] : manual;
    const chosen = [];
    let remaining = MAX_CHARS;
    for (const item of candidates) {
      if (item.text.length + (chosen.length ? 1 : 0) > remaining) continue;
      if (chosen.length) remaining--;
      chosen.push(item);
      remaining -= item.text.length;
      if (chosen.length === MAX_CARDS) break;
    }
    return chosen;
  }
}
