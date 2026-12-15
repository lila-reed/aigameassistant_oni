import { SHARED_SCOPE } from '../shared_scope.js';
import type { SqliteDatabase } from '@aigameassistant/sdk/sqlite';

/** 《缺氧》值守绑定信息。 */
export interface DutyBinding {
  /** 旧版协议的固定共享分区号。 */
  owner: number;
  /** 存档的持久身份。 */
  saveId: string;
  /** 助手模型路由。 */
  model: string;
  /** 审核模型路由。 */
  librarian: string;
  /** 恢复检查点，不含可执行的批准。 */
  checkpoint: string;
}

/** 值守目标及其当前状态。 */
export interface DutyGoal {
  /** 本档内的目标编号。 */
  id: string;
  /** 设立目标时所在星球。未知时必须先人工重试。 */
  world?: number | null;
  /** 原始委托。 */
  text: string;
  /** 1–9，数值越大优先级越高。 */
  priority: number;
  /** 持久化调度状态。 */
  state: 'ready' | 'waiting' | 'done' | 'stopped';
  /** 最近一次进度或待核实的原因。 */
  note: string;
  /** 最近变动的毫秒时间戳。 */
  updated: number;
}

const CREATE_DUTY_BINDING_SQL = `
  CREATE TABLE IF NOT EXISTS oni_duty_binding (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    owner_id INTEGER NOT NULL,
    save_id TEXT NOT NULL, model TEXT NOT NULL, librarian TEXT NOT NULL, checkpoint TEXT NOT NULL
  )
`;
const CREATE_DUTY_GOALS_SQL = `
  CREATE TABLE IF NOT EXISTS oni_duty_goals (
    owner_id INTEGER NOT NULL,
    save_id TEXT NOT NULL, goal_id TEXT NOT NULL, world INTEGER, text TEXT NOT NULL, priority REAL NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('ready','waiting','done','stopped')),
    note TEXT NOT NULL, updated REAL NOT NULL, PRIMARY KEY(owner_id, save_id, goal_id)
  );
  CREATE INDEX IF NOT EXISTS oni_duty_goals_order ON oni_duty_goals(owner_id, save_id, priority DESC, updated ASC)
`;

/** 将缺氧值守状态和目标列表保存在项目 SQLite 连接中。 */
export class OniDutyStore {
  readonly #database: SqliteDatabase;

  /** 复用项目 SQLite 连接。 */
  public constructor(database: SqliteDatabase) {
    this.#database = database;
  }

  /** 创建值守绑定和目标表。 */
  public initialize(): void {
    this.#database.exec(`${CREATE_DUTY_BINDING_SQL}; ${CREATE_DUTY_GOALS_SQL}`);
    const columns = this.#database.prepare('PRAGMA table_info(oni_duty_goals)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'world')) {
      this.#database.exec('ALTER TABLE oni_duty_goals ADD COLUMN world INTEGER');
      this.#database.exec("UPDATE oni_duty_goals SET state='waiting',note='需在目标星球重新确认' WHERE state='ready'");
    }
  }

  /** 读取当前唯一的全局值守绑定。 */
  public binding(): DutyBinding | undefined {
    const row = this.#database
      .prepare(
        'SELECT owner_id AS owner, save_id AS saveId, model, librarian, checkpoint FROM oni_duty_binding WHERE singleton=1',
      )
      .get() as DutyBinding | undefined;
    return row ? { ...row, owner: SHARED_SCOPE } : undefined;
  }

  /** 创建或更新全局值守。 */
  public bind(row: DutyBinding): void {
    row = { ...row, owner: SHARED_SCOPE };
    this.#database
      .prepare(
        `INSERT INTO oni_duty_binding(singleton,owner_id,save_id,model,librarian,checkpoint) VALUES(1,?,?,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET save_id=excluded.save_id, model=excluded.model, librarian=excluded.librarian, checkpoint=excluded.checkpoint`,
      )
      .run(row.owner, row.saveId, row.model, row.librarian, row.checkpoint);
  }

  /** 仅为当前匹配存档更新原样保存的 JSON 字符串。 */
  public checkpoint(owner: number, saveId: string, value: string): boolean {
    owner = SHARED_SCOPE;
    return (
      this.#database
        .prepare('UPDATE oni_duty_binding SET checkpoint=? WHERE singleton=1 AND owner_id=? AND save_id=?')
        .run(value, owner, saveId).changes > 0
    );
  }

  /** 解除全局值守绑定。 */
  public unbind(owner: number): boolean {
    owner = SHARED_SCOPE;
    return (
      this.#database.prepare('DELETE FROM oni_duty_binding WHERE singleton=1 AND owner_id=?').run(owner).changes > 0
    );
  }

  /** 按优先级和更新时间读取共享分区中按存档区分的目标。 */
  public goals(owner: number, saveId: string): DutyGoal[] {
    owner = SHARED_SCOPE;
    return this.#database
      .prepare(
        'SELECT goal_id AS id,world,text,priority,state,note,updated FROM oni_duty_goals WHERE owner_id=? AND save_id=? ORDER BY priority DESC, updated ASC, goal_id ASC',
      )
      .all(owner, saveId) as DutyGoal[];
  }

  /** 新增或覆盖一个目标。 */
  public putGoal(owner: number, saveId: string, goal: DutyGoal): void {
    owner = SHARED_SCOPE;
    this.#database
      .prepare(
        `INSERT INTO oni_duty_goals(owner_id,save_id,goal_id,world,text,priority,state,note,updated) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner_id,save_id,goal_id) DO UPDATE SET world=excluded.world,text=excluded.text,priority=excluded.priority,state=excluded.state,note=excluded.note,updated=excluded.updated`,
      )
      .run(owner, saveId, goal.id, goal.world ?? null, goal.text, goal.priority, goal.state, goal.note, goal.updated);
  }

  /** 删除指定范围中的目标。 */
  public removeGoal(owner: number, saveId: string, id: string): boolean {
    owner = SHARED_SCOPE;
    return (
      this.#database
        .prepare('DELETE FROM oni_duty_goals WHERE owner_id=? AND save_id=? AND goal_id=?')
        .run(owner, saveId, id).changes > 0
    );
  }

  /** 删除值守表，以配合项目数据库重置。 */
  public reset(): void {
    this.#database.exec('DROP TABLE IF EXISTS oni_duty_goals; DROP TABLE IF EXISTS oni_duty_binding');
  }
}
