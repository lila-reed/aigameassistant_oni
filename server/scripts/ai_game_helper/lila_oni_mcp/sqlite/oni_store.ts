import type { SqliteDatabase } from '@aigameassistant/sdk/sqlite';
import { OniMemoryStore } from './oni_memory_store.js';
import { OniDutyStore } from './oni_duty_store.js';
import { OniChannelStore } from './oni_channel_store.js';
import { OniLessonStore } from './oni_lesson_store.js';

/** 协调 ONI 持久化模块的生命周期操作。 */
export class OniStore {
  /** ONI 私有记忆与验证记录。 */
  readonly memory: OniMemoryStore;
  /** 值守绑定与目标记录。 */
  readonly duty: OniDutyStore;
  /** 存档级模式与消息信道。 */
  readonly channels: OniChannelStore;
  /** 训练任务与验收记录。 */
  readonly lessons: OniLessonStore;

  /** 在同一连接上创建存储，课程记录共用信道实例。 */
  constructor(private readonly db: SqliteDatabase) {
    this.memory = new OniMemoryStore(db);
    this.duty = new OniDutyStore(db);
    this.channels = new OniChannelStore(db);
    this.lessons = new OniLessonStore(db, this.channels);
  }

  /** 创建游戏数据表，按需合并旧分区。 */
  initialize(): void {
    this.memory.initialize();
    this.duty.initialize();
    this.channels.initialize();
    this.lessons.initialize();
    this.migrateSharedData();
  }

  /** 随平台重置各类 ONI 存储。 */
  reset(): void {
    this.memory.reset();
    this.duty.reset();
    this.channels.reset();
    this.lessons.reset();
  }

  /** 用户账号删除不再影响单实例共享的 ONI 数据。 */
  deleteUserData(_userId: number): void {}

  /** 合并旧账号分区，并移除值守表对账号表的历史外键。 */
  private migrateSharedData(): void {
    this.db.exec('SAVEPOINT oni_shared_migration');
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS oni_schema_migrations (
        migration_id TEXT PRIMARY KEY, applied_at TEXT NOT NULL
      )`);
      if (this.db.prepare('SELECT 1 FROM oni_schema_migrations WHERE migration_id=?').get('shared_account_data_v1')) {
        this.db.exec('RELEASE oni_shared_migration');
        return;
      }
      // 空档号也用于通用知识的历史记录，只按旧层标识清理。
      this.db.exec(`
        CREATE TEMP TABLE oni_removed_cards AS
          SELECT owner_id,memory_id FROM oni_memory WHERE
            CASE WHEN json_valid(payload) THEN json_extract(payload,'$.layer') END='player'
          UNION
          SELECT owner_id,memory_id FROM oni_memory_history WHERE
            CASE WHEN json_valid(payload) THEN 'player' IN (
              json_extract(payload,'$.layer'),json_extract(payload,'$.before.layer'),json_extract(payload,'$.after.layer')
            ) END;
        DELETE FROM oni_memory_hits WHERE (owner_id,memory_id) IN oni_removed_cards;
        DELETE FROM oni_verifications WHERE (owner_id,memory_id) IN oni_removed_cards;
        DELETE FROM oni_memory_history WHERE (owner_id,memory_id) IN oni_removed_cards;
        DELETE FROM oni_memory WHERE (owner_id,memory_id) IN oni_removed_cards;
        DROP TABLE temp.oni_removed_cards;
        DELETE FROM oni_memory_reviews WHERE
          CASE WHEN json_valid(payload) THEN json_extract(payload,'$.content.layer') ELSE NULL END='player';

        DELETE FROM oni_memory WHERE rowid NOT IN (SELECT MAX(rowid) FROM oni_memory GROUP BY save_id,memory_id);
        DELETE FROM oni_memory_hits WHERE rowid NOT IN (
          SELECT MAX(rowid) FROM oni_memory_hits GROUP BY save_id,task_id,memory_id,version
        );
        DELETE FROM oni_verifications WHERE rowid NOT IN (
          SELECT MAX(rowid) FROM oni_verifications GROUP BY save_id,memory_id,id
        );
        DELETE FROM oni_verifications WHERE pending=1 AND rowid NOT IN (
          SELECT MAX(rowid) FROM oni_verifications WHERE pending=1 GROUP BY save_id,memory_id
        );
        DELETE FROM oni_memory_reviews WHERE rowid NOT IN (
          SELECT MAX(rowid) FROM oni_memory_reviews GROUP BY id
        );
        DELETE FROM oni_memory_reviews WHERE status='pending' AND rowid NOT IN (
          SELECT MAX(rowid) FROM oni_memory_reviews WHERE status='pending' GROUP BY fingerprint
        );
        DELETE FROM oni_context_limits WHERE rowid NOT IN (SELECT MAX(rowid) FROM oni_context_limits GROUP BY model);

        UPDATE oni_memory SET owner_id=1;
        UPDATE oni_memory_hits SET owner_id=1;
        UPDATE oni_memory_history SET owner_id=1;
        UPDATE oni_verifications SET owner_id=1;
        UPDATE oni_memory_reviews SET owner_id=1;
        UPDATE oni_context_limits SET owner=1;
        UPDATE oni_lessons SET owner=1,body=json_set(body,'$.owner',1);
        UPDATE oni_platform SET listener=json_set(listener,'$.owner',1)
          WHERE listener IS NOT NULL AND json_valid(listener);
      `);

      // 重建值守表以移除旧外键。同档目标冲突时保留最近更新的一条。
      this.db.exec(`
        CREATE TABLE oni_duty_binding_shared (
          singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner_id INTEGER NOT NULL,
          save_id TEXT NOT NULL, model TEXT NOT NULL, librarian TEXT NOT NULL, checkpoint TEXT NOT NULL
        );
        INSERT INTO oni_duty_binding_shared
          SELECT singleton,1,save_id,model,librarian,checkpoint FROM oni_duty_binding;
        CREATE TABLE oni_duty_goals_shared (
          owner_id INTEGER NOT NULL, save_id TEXT NOT NULL, goal_id TEXT NOT NULL, world INTEGER,
          text TEXT NOT NULL, priority REAL NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('ready','waiting','done','stopped')),
          note TEXT NOT NULL, updated REAL NOT NULL, PRIMARY KEY(owner_id,save_id,goal_id)
        );
        INSERT INTO oni_duty_goals_shared
          SELECT 1,save_id,goal_id,world,text,priority,state,note,updated FROM (
            SELECT *,ROW_NUMBER() OVER(PARTITION BY save_id,goal_id ORDER BY updated DESC,rowid DESC) AS n
            FROM oni_duty_goals
          ) WHERE n=1;
        DROP TABLE oni_duty_binding;
        DROP TABLE oni_duty_goals;
        ALTER TABLE oni_duty_binding_shared RENAME TO oni_duty_binding;
        ALTER TABLE oni_duty_goals_shared RENAME TO oni_duty_goals;
        CREATE INDEX oni_duty_goals_order ON oni_duty_goals(owner_id,save_id,priority DESC,updated ASC);
      `);
      this.db.prepare('INSERT INTO oni_schema_migrations(migration_id,applied_at) VALUES(?,?)')
        .run('shared_account_data_v1', new Date().toISOString());
      this.db.exec('RELEASE oni_shared_migration');
    } catch (error) {
      this.db.exec('ROLLBACK TO oni_shared_migration; RELEASE oni_shared_migration');
      throw error;
    }
  }
}
