import { SHARED_SCOPE } from '../shared_scope.js';
import type { SqliteDatabase } from '@aigameassistant/sdk/sqlite';

/** 仅保留共享分区和存档最近的检索线索。完整任务在本地日志中。 */
const MAX_RETRIEVALS = 2000;
const CREATE_ONI_MEMORY_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS oni_memory_hits (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL, save_id TEXT NOT NULL,
    memory_id TEXT NOT NULL, task_id TEXT NOT NULL, version INTEGER NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE(owner_id,save_id,task_id,memory_id,version)
  );
  CREATE INDEX IF NOT EXISTS oni_memory_hits_scope ON oni_memory_hits(owner_id, save_id, seq DESC);
  CREATE TABLE IF NOT EXISTS oni_memory (
    owner_id INTEGER NOT NULL,
    save_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (owner_id, save_id, memory_id)
  )
`;
const CREATE_ONI_MEMORY_HISTORY_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS oni_memory_history (
    history_id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    save_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS oni_memory_history_scope_id
    ON oni_memory_history(owner_id, save_id, memory_id, history_id DESC)
`;
const CREATE_ONI_VERIFICATIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS oni_verifications (
    id TEXT NOT NULL,
    owner_id INTEGER NOT NULL,
    save_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
    payload TEXT NOT NULL,
    updated_at REAL NOT NULL DEFAULT (julianday('now')),
    PRIMARY KEY (owner_id, save_id, memory_id, id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS oni_verifications_one_pending ON oni_verifications(owner_id,save_id,memory_id) WHERE pending=1;
  CREATE INDEX IF NOT EXISTS oni_verifications_pending ON oni_verifications(pending, owner_id, save_id);
  CREATE INDEX IF NOT EXISTS oni_verifications_scope ON oni_verifications(owner_id, save_id, memory_id)
`;
const CREATE_ONI_MEMORY_REVIEW_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS oni_memory_reviews (
    id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL, decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS oni_memory_reviews_owner_status ON oni_memory_reviews(owner_id,status,created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS oni_memory_reviews_dedupe ON oni_memory_reviews(owner_id,fingerprint) WHERE status='pending'
`;
const PUT_ONI_VERIFICATION_SQL = `
  INSERT INTO oni_verifications (id, owner_id, save_id, memory_id, pending, payload) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(owner_id, save_id, memory_id,id) DO UPDATE SET
    pending = excluded.pending, payload = excluded.payload, updated_at = julianday('now')
`;
const LIST_PENDING_ONI_VERIFICATIONS_SQL =
  'SELECT id, owner_id AS owner, save_id AS saveId, memory_id AS memoryId, pending, payload FROM oni_verifications WHERE pending = 1 ORDER BY rowid';
const VERIFICATION_SELECT = `
  SELECT id, owner_id AS owner, save_id AS saveId, memory_id AS memoryId, pending, payload
  FROM oni_verifications WHERE owner_id = ? AND save_id = ?
`;
const ORDER_CHECKS = ' ORDER BY updated_at DESC, rowid DESC';
const LIST_ONI_VERIFICATIONS_SQL = VERIFICATION_SELECT + ORDER_CHECKS;
const LIST_ONI_VERIFICATIONS_FOR_MEMORY_SQL = VERIFICATION_SELECT + ' AND memory_id = ?' + ORDER_CHECKS;

/** 一条缺氧存档的延迟验收记录。 */
export interface VerificationRow {
  /** 验收记录编号。 */
  id: string;
  /** 所属用户编号。 */
  owner: number;
  /** 存档编号。 */
  saveId: string;
  /** 关联的记忆卡编号。 */
  memoryId: string;
  /** 是否仍待后台验收。 */
  pending: boolean;
  /** 序列化 JSON 载荷。 */
  payload: string;
}

interface StoredVerificationRow extends Omit<VerificationRow, 'pending'> {
  pending: number;
}
const LIST_ONI_MEMORY_SQL =
  'SELECT payload FROM oni_memory WHERE owner_id = ? AND save_id = ? ORDER BY memory_id';
const PUT_ONI_MEMORY_SQL = `
  INSERT INTO oni_memory (owner_id, save_id, memory_id, payload) VALUES (?, ?, ?, ?)
  ON CONFLICT(owner_id, save_id, memory_id) DO UPDATE SET payload = excluded.payload
`;
const REMOVE_ONI_MEMORY_SQL = 'DELETE FROM oni_memory WHERE owner_id = ? AND save_id = ? AND memory_id = ?';
const READ_ONI_MEMORY_SQL = 'SELECT payload FROM oni_memory WHERE owner_id = ? AND save_id = ? AND memory_id = ?';
const APPEND_ONI_MEMORY_HISTORY_SQL =
  'INSERT INTO oni_memory_history (owner_id, save_id, memory_id, payload) VALUES (?, ?, ?, ?)';
const LIST_ONI_MEMORY_HISTORY_SQL =
  'SELECT history_id AS historyId, payload FROM oni_memory_history WHERE owner_id = ? AND save_id = ? AND memory_id = ? ORDER BY history_id DESC';
const LIST_ONI_MEMORY_HISTORY_HEADS_SQL = `
  SELECT payload FROM (
    SELECT payload, memory_id, ROW_NUMBER() OVER (PARTITION BY memory_id ORDER BY history_id DESC) AS row_number
    FROM oni_memory_history WHERE owner_id = ? AND save_id = ?
  ) WHERE row_number = 1 ORDER BY memory_id
`;

/** 存放按档知识及审核、命中和验收记录。owner 参数统一映射到分区 1。 */
export class OniMemoryStore {
  /** 复用项目的 SQLite 数据库连接。 */
  readonly #database: SqliteDatabase;

  /** 绑定项目现有的 SQLite 连接。 */
  public constructor(database: SqliteDatabase) {
    this.#database = database;
  }

  /** 创建共享记忆、存档范围索引及审核记录表。 */
  public initialize(): void {
    this.#database.exec(
      `${CREATE_ONI_MEMORY_TABLE_SQL}; ${CREATE_ONI_MEMORY_HISTORY_TABLE_SQL}; ${CREATE_ONI_VERIFICATIONS_TABLE_SQL}; ${CREATE_ONI_MEMORY_REVIEW_TABLE_SQL}`,
    );
    // 只迁移缺字段的既有卡片、人工候选及可恢复版本，不覆盖已有模型。
    for (const [table,path] of [
      ['oni_memory','$'],['oni_memory_reviews','$.content'],
      ['oni_memory_history','$.before'],['oni_memory_history','$.after'],
    ]) {
      this.#database.prepare(
        "UPDATE "+table+" SET payload=json_insert(payload,?,?) "+
        "WHERE json_valid(payload) AND json_type(payload,?)='text' AND json_type(payload,?) IS NULL"
      ).run(path+'.summaryModel','gpt-6.1-terra',path+'.layer',path+'.summaryModel');
    }
  }

  /** 保存共享的人工审核草稿；草稿不会进入记忆检索表。 */
  public addPendingReview(owner: number, id: string, fingerprint: string, payload: string): string {
    owner = SHARED_SCOPE;
    const existing = this.#database.prepare("SELECT id FROM oni_memory_reviews WHERE owner_id=? AND fingerprint=? AND status='pending'").get(owner, fingerprint) as { id: string } | undefined;
    if (existing) return existing.id;
    this.#database.prepare("INSERT INTO oni_memory_reviews(id,owner_id,fingerprint,payload,status,created_at) VALUES(?, ?, ?, ?, 'pending', ?)")
      .run(id, owner, fingerprint, payload, new Date().toISOString());
    return id;
  }

  /** 图书馆管理员的驳回与人工审批分开标记，不参与待审去重。 */
  public recordRejection(owner: number, id: string, payload: string) {
    owner = SHARED_SCOPE;
    const at = new Date().toISOString();
    this.#database.prepare(
      "INSERT INTO oni_memory_reviews(id,owner_id,fingerprint,payload,status,created_at,decided_at) VALUES(?,?,?,?,'rejected',?,?)"
    ).run(id, owner, 'librarian:' + id, payload, at, at);
  }

  /** 查询共享驳回记录，行号游标不受新提交影响。 */
  public rejections(owner: number, before?: number) {
    owner = SHARED_SCOPE;
    return this.#database.prepare(
      "SELECT rowid AS cursor,id,payload,created_at AS createdAt FROM oni_memory_reviews " +
      "WHERE owner_id=? AND status='rejected' AND fingerprint LIKE 'librarian:%' AND rowid < ? ORDER BY rowid DESC LIMIT 21"
    ).all(owner, before ?? Number.MAX_SAFE_INTEGER) as Array<{cursor:number; id:string; payload:string; createdAt:string}>;
  }

  /** 返回共享分区中仍待审的草稿。 */
  public pendingReviews(owner: number): Array<{ id: string; payload: string; createdAt: string }> {
    owner = SHARED_SCOPE;
    return this.#database.prepare("SELECT id,payload,created_at AS createdAt FROM oni_memory_reviews WHERE owner_id=? AND status='pending' ORDER BY created_at,id")
      .all(owner) as Array<{ id: string; payload: string; createdAt: string }>;
  }

  /** 只允许将同一条 pending 记录决定一次。 */
  public decideReview(owner: number, id: string, decision: 'approved' | 'rejected'): boolean {
    owner = SHARED_SCOPE;
    const result = this.#database.prepare("UPDATE oni_memory_reviews SET status=?,decided_at=? WHERE owner_id=? AND id=? AND status='pending'")
      .run(decision, new Date().toISOString(), owner, id);
    return result.changes === 1;
  }

  /** 写入失败时释放审核 claim，供玩家稍后重试。 */
  public reopenReview(owner: number, id: string): void {
    owner = SHARED_SCOPE;
    this.#database.prepare("UPDATE oni_memory_reviews SET status='pending',decided_at=NULL WHERE owner_id=? AND id=? AND status='approved'").run(owner, id);
  }

  /** 返回共享待审核数量，供管理平台提醒。 */
  public pendingReviewCount(owner: number): number {
    owner = SHARED_SCOPE;
    return (this.#database.prepare("SELECT COUNT(*) AS n FROM oni_memory_reviews WHERE owner_id=? AND status='pending'").get(owner) as { n: number }).n;
  }

  /** 同一任务、同一条目和版本只记一次，重复检索不累加热度。 */
  public hit(owner: number, saveId: string, id: string, taskId: string, version: number, payload: string) {
    owner = SHARED_SCOPE;
    const inserted = this.#database
      .prepare(
        `INSERT OR IGNORE INTO oni_memory_hits
      (owner_id,save_id,memory_id,task_id,version,payload) VALUES(?,?,?,?,?,?)`,
      )
      .run(owner, saveId, id, taskId, version, payload);
    if (!inserted.changes) return false;
    this.#database
      .prepare(
        `DELETE FROM oni_memory_hits WHERE owner_id=? AND save_id=? AND seq <=
      (SELECT seq FROM oni_memory_hits WHERE owner_id=? AND save_id=? ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
      )
      .run(owner, saveId, owner, saveId, MAX_RETRIEVALS);
    return true;
  }
  /** 按存档读取共享检索记录。 */
  public hits(owner: number, saveId: string) {
    owner = SHARED_SCOPE;
    return this.#database
      .prepare(
        `SELECT memory_id AS id,task_id AS taskId,version,payload FROM oni_memory_hits
      WHERE owner_id=? AND save_id=? ORDER BY seq DESC`,
      )
      .all(owner, saveId) as { id: string; taskId: string; version: number; payload: string }[];
  }
  /** 在同一连接中执行可回滚的同步事务。 */
  public transaction<T>(fn: () => T): T {
    this.#database.exec('BEGIN');
    try {
      const result = fn();
      this.#database.exec('COMMIT');
      return result;
    } catch (error) {
      this.#database.exec('ROLLBACK');
      throw error;
    }
  }

  /** 精确读取指定范围内的一条记忆。 */
  public read(owner: number, saveId: string, id: string): string | undefined {
    if (!saveId) return undefined;
    owner = SHARED_SCOPE;
    const row = this.#database.prepare(READ_ONI_MEMORY_SQL).get(owner, saveId, id) as { payload: string } | undefined;
    return row?.payload;
  }

  /** 判断旧资料是否已登记，无须反复读取所有历史快照。 */
  public hasHistory(owner: number, saveId: string, id: string): boolean {
    owner = SHARED_SCOPE;
    return !!this.#database
      .prepare('SELECT 1 FROM oni_memory_history WHERE owner_id=? AND save_id=? AND memory_id=? LIMIT 1')
      .get(owner, saveId, id);
  }

  /** 追加知识审计日志；兼容 owner 参数固定映射到共享分区 1。 */
  public appendHistory(owner: number, saveId: string, id: string, payload: string): void {
    owner = SHARED_SCOPE;
    this.#database.prepare(APPEND_ONI_MEMORY_HISTORY_SQL).run(owner, saveId, id, payload);
  }

  /** 倒序读取指定知识条目的完整 JSON 日志。 */
  public history(owner: number, saveId: string, id: string): string[] {
    return this.historyRows(owner, saveId, id).map((row) => row.payload);
  }

  /** 管理页面使用持久化历史主键精确指定某一版。 */
  public historyRows(owner: number, saveId: string, id: string): Array<{ historyId: number; payload: string }> {
    owner = SHARED_SCOPE;
    return this.#database.prepare(LIST_ONI_MEMORY_HISTORY_SQL).all(owner, saveId, id) as Array<{
      historyId: number;
      payload: string;
    }>;
  }

  /** 按当前隔离分区读取一个精确历史快照。 */
  public historyEntry(owner: number, saveId: string, id: string, historyId: number): string | undefined {
    owner = SHARED_SCOPE;
    const row = this.#database
      .prepare('SELECT payload FROM oni_memory_history WHERE owner_id=? AND save_id=? AND memory_id=? AND history_id=?')
      .get(owner, saveId, id, historyId) as { payload: string } | undefined;
    return row?.payload;
  }

  /** 返回共享和指定存档分区中各知识条目的最新日志。 */
  public historyHeads(owner: number, saveId: string): string[] {
    owner = SHARED_SCOPE;
    const scopes = [[owner, ''], ...(saveId === '' ? [] : [[owner, saveId]])];
    return scopes.flatMap(([scopeOwner, scopeSave]) =>
      (
        this.#database.prepare(LIST_ONI_MEMORY_HISTORY_HEADS_SQL).all(scopeOwner, scopeSave) as Array<{
          payload: string;
        }>
      ).map(({ payload }) => payload),
    );
  }

  /** 返回指定存档的 payload JSON 字符串。 */
  public list(owner: number, saveId: string): string[] {
    if (!saveId) return [];
    owner = SHARED_SCOPE;
    return (this.#database.prepare(LIST_ONI_MEMORY_SQL).all(owner, saveId) as Array<{ payload: string }>).map(
      ({ payload }) => payload,
    );
  }

  /** 新增或替换一条存档知识。 */
  public put(owner: number, saveId: string, id: string, payload: string): void {
    if (!saveId) throw new Error('存档记忆必须指定 saveId');
    let value: unknown;
    try { value = JSON.parse(payload); }
    catch { value = undefined; /* 保留既有的 opaque payload 行为，非 JSON 格式由读取方处理。 */ }
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        'layer' in value && (value.layer === 'document' || value.layer === 'work'))
      throw new Error('document 和 work 记忆不能写入存档表');
    owner = SHARED_SCOPE;
    this.#database.prepare(PUT_ONI_MEMORY_SQL).run(owner, saveId, id, payload);
  }

  /** 删除指定存档中的记忆。 */
  public remove(owner: number, saveId: string, id: string): void {
    if (!saveId) throw new Error('删除存档记忆必须指定 saveId');
    owner = SHARED_SCOPE;
    this.#database.prepare(REMOVE_ONI_MEMORY_SQL).run(owner, saveId, id);
  }

  /** 保存或更新同一存档和记忆卡的验收记录。 */
  public putVerification(row: VerificationRow): void {
    row={...row,owner: SHARED_SCOPE};
    this.#database
      .prepare(PUT_ONI_VERIFICATION_SQL)
      .run(row.id, row.owner, row.saveId, row.memoryId, row.pending ? 1 : 0, row.payload);
  }

  /** 列出所有共享待处理验收，供后台调度器使用。 */
  public pendingVerifications(): VerificationRow[] {
    return (this.#database.prepare(LIST_PENDING_ONI_VERIFICATIONS_SQL).all() as StoredVerificationRow[]).map((row) => ({
      ...row,
      owner: SHARED_SCOPE,
      pending: row.pending === 1,
    }));
  }

  /** 按存档读取验收，可选限定记忆卡，最近写入优先。 */
  public verifications(owner: number, saveId: string, memoryId?: string): VerificationRow[] {
    owner = SHARED_SCOPE;
    const statement = memoryId === undefined ? LIST_ONI_VERIFICATIONS_SQL : LIST_ONI_VERIFICATIONS_FOR_MEMORY_SQL;
    const parameters = memoryId === undefined ? [owner, saveId] : [owner, saveId, memoryId];
    return (this.#database.prepare(statement).all(...parameters) as StoredVerificationRow[]).map((row) => ({
      ...row,
      owner: SHARED_SCOPE,
      pending: row.pending === 1,
    }));
  }

  /** 重置 ONI 记忆和审核记录表。 */
  public reset(): void {
    this.#database.exec(
      'DROP TABLE IF EXISTS oni_memory_reviews; DROP TABLE IF EXISTS oni_verifications; DROP TABLE IF EXISTS oni_memory_history; DROP TABLE IF EXISTS oni_memory_hits; DROP TABLE IF EXISTS oni_memory',
    );
  }
}
