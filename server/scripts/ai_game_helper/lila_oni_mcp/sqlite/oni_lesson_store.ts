import { SHARED_SCOPE } from '../shared_scope.js';
import type { SqliteDatabase } from '@aigameassistant/sdk/sqlite';
import type { OniChannelStore } from './oni_channel_store.js';
import type { ChannelMessage } from './oni_types.js';

/**
 * 同一派发号下的学习会话。消息原文另有信道历史，模型只携带有限的最近问答。
 */
export interface Reflection {
  /** 验收后可追问、拟稿和等待玩家确认。中断后不自动重试。 */
  phase:'queued'|'running'|'waiting'|'draft'|'paused'|'done';
  /** 仅玩家可确认的文档完整候选，修订时保留上一稿。 */
  draft?:{title:string;keywords:string[];summary:string;text:string;id?:string;version?:string};
  /** 玩家最近一次要求修改文档的内容。 */
  revisionRequest?:string;
  /** 成稿入库后的固定编号。 */
  documentId?:string;
  /** 当前模型轮次标识，防止旧回执覆盖新状态。 */
  runId?:string;
  /** 等待回答的信道消息。 */
  questionId?:string;
  /** 学习记录，按问答顺序排列。 */
  turns:string[];
  /** 结论或中断说明。 */
  note?:string;
  /** 玩家通过时的讲解和反馈。 */
  context:string;
}

/** 训练委托跨模型会话存续，不持久化游戏操作权限。 */
export interface Lesson {
  /** 首轮派发号。 */
  id:string;
  /** 所属管理员。 */
  owner:number;
  /** 存档的稳定标识。 */
  saveId:string;
  /** 原始学习目标。 */
  prompt:string;
  /** 独立的开发者职责。 */
  developer:string;
  /** 理论问答或实践。 */
  type:'theory'|'practice';
  /** 最新状态，只有玩家操作能关闭任务。 */
  phase:'waiting'|'running'|'review'|'approved'|'aborted';
  /** 保护多标签页并发修改。 */
  revision:number;
  /** 开始时间。 */
  created:number;
  /** 已启动的轮数。 */
  rounds:number;
  /** 最近执行日志编号。 */
  runId?:string;
  /** 上轮反馈给玩家的输出。 */
  result?:string;
  /** 退回续做前的实践结果和修正意见，供课后整理还原失败原因。 */
  priorRounds?:string[];
  /** 最近的玩家评价。 */
  feedback?:string;
  /** 完成任务后继续的知识问答。 */
  reflection?:Reflection;
}

/** A compact, indexed event used to assemble a lesson-wide journal. */
export interface LessonJournalEvent {
  /** Event insertion time in UTC. */
  utc: string;
  /** Lifecycle event category. */
  kind: string;
  /** Model execution round associated with the event. */
  runId?: string;
  /** Small structured event details; large execution logs remain in JSONL files. */
  [key: string]: unknown;
}

/** One model execution registered against a lesson. */
export interface LessonJournalRun {
  /** Lesson identifier. */
  lessonId: string;
  /** Model execution identifier. */
  runId: string;
  /** One-based lesson round number. */
  round: number;
  /** Registration time in UTC. */
  utc: string;
}

const RECENT=20, MAX_RESULT=4000;
/** 同一游戏实例只接受一个未关闭的训练任务。 */
export class OniLessonStore {
  constructor(private readonly db: SqliteDatabase,private readonly channels:OniChannelStore) {}

  /** 旧进程的会话失效后等待玩家选择，不自动重做工程。 */
  initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oni_lessons (
        id TEXT PRIMARY KEY, owner INTEGER NOT NULL, saveId TEXT NOT NULL,
        open INTEGER NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS oni_one_lesson ON oni_lessons(open) WHERE open=1;
      CREATE INDEX IF NOT EXISTS oni_my_lessons ON oni_lessons(owner,saveId);
      CREATE TABLE IF NOT EXISTS oni_lesson_journal_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, lessonId TEXT NOT NULL, utc TEXT NOT NULL,
        kind TEXT NOT NULL, runId TEXT, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oni_lesson_journal_event_page ON oni_lesson_journal_events(lessonId,seq);
      CREATE TABLE IF NOT EXISTS oni_lesson_journal_runs (
        runId TEXT PRIMARY KEY, lessonId TEXT NOT NULL, round INTEGER NOT NULL, utc TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oni_lesson_journal_run_page ON oni_lesson_journal_runs(lessonId,round);
    `);
    for(const row of this.db.prepare("SELECT body FROM oni_lessons WHERE json_extract(body,'$.reflection.phase')='running'").all() as {body:string}[]) {
      const item:Lesson=JSON.parse(row.body);
      this.write({...item,reflection:{...item.reflection!,phase:'paused',note:'文档整理中断，请核对后继续。'}});
    }
    const lesson=this.current();
    // 开局连接仅在内存中存在，重启后失去身份的委托不能占用全局派发槽。
    if(lesson?.saveId.startsWith('new-'))this.write({...lesson,phase:'aborted',feedback:'开局连接已结束。'});
    else if(lesson?.phase==='running') this.finish(lesson.id,lesson.runId!,'服务已重启，请先核对游戏现场再决定是否续做。');
  }

  /** 随平台历史一起重置。 */
  reset() { this.db.exec('DELETE FROM oni_lesson_journal_events; DELETE FROM oni_lesson_journal_runs; DELETE FROM oni_lessons'); }

  /** Register a model execution once, preserving its lesson round order. */
  registerRun(item:Lesson,runId:string):LessonJournalRun {
    if (!runId || !Number.isSafeInteger(item.rounds) || item.rounds < 0) throw Error('Invalid lesson run.');
    const utc=new Date().toISOString();
    const existing=this.db.prepare('SELECT lessonId,runId,round,utc FROM oni_lesson_journal_runs WHERE runId=?').get(runId) as LessonJournalRun|undefined;
    if(existing) {
      if(existing.lessonId!==item.id) throw Error('Run is already registered to another lesson.');
      return existing;
    }
    this.db.prepare('INSERT INTO oni_lesson_journal_runs(lessonId,runId,round,utc) VALUES(?,?,?,?)')
      .run(item.id,runId,item.rounds,utc);
    this.appendJournalEvent(item.id,'run-start',runId,{round:item.rounds});
    return {lessonId:item.id,runId,round:item.rounds,utc};
  }

  /** Return compact lifecycle events for a lesson without scanning log directories. */
  journalEvents(id:string):LessonJournalEvent[] {
    const rows=this.db.prepare('SELECT utc,kind,runId,body FROM oni_lesson_journal_events WHERE lessonId=? ORDER BY seq')
      .all(id) as {utc:string;kind:string;runId:string|null;body:string}[];
    return rows.map(row=>({...JSON.parse(row.body),utc:row.utc,kind:row.kind,...(row.runId?{runId:row.runId}:{})}));
  }

  /** List registered runs in the order shown in a lesson journal. */
  journalRuns(id:string):LessonJournalRun[] {
    return this.db.prepare('SELECT lessonId,runId,round,utc FROM oni_lesson_journal_runs WHERE lessonId=? ORDER BY round,utc')
      .all(id) as LessonJournalRun[];
  }

  /** Return a page of completed lessons, newest first, including legacy rows without journal events. */
  archive(owner:number,saveId:string,offset:number):Lesson[] {
    owner = SHARED_SCOPE;
    if(!Number.isSafeInteger(offset)||offset<0) throw Error('Invalid lesson archive offset.');
    const rows=this.db.prepare(`SELECT body FROM oni_lessons WHERE owner=? AND saveId=?
      AND json_extract(body,'$.phase') IN ('approved','aborted') ORDER BY rowid DESC LIMIT ? OFFSET ?`)
      .all(owner,saveId,RECENT,offset) as {body:string}[];
    return rows.map(row=>JSON.parse(row.body));
  }

  /** Tell the caller whether this lesson has indexed journal data. */
  hasJournal(id:string):boolean {
    return !!this.db.prepare(`SELECT 1 AS found FROM oni_lesson_journal_events WHERE lessonId=? LIMIT 1`).get(id);
  }

  /** Persist a compact lifecycle event in the same transaction as its lesson update. */
  private appendJournalEvent(id:string,kind:string,runId:string|undefined,details:Record<string,unknown>) {
    const utc=new Date().toISOString();
    const body=JSON.stringify(details);
    this.db.prepare('INSERT INTO oni_lesson_journal_events(lessonId,utc,kind,runId,body) VALUES(?,?,?,?,?)')
      .run(id,utc,kind,runId??null,body);
  }

  /** 读取当前任务，或按原派发号读取一条历史。 */
  current(id?:string):Lesson|undefined {
    const row=(id?this.db.prepare('SELECT body FROM oni_lessons WHERE id=?').get(id):
      this.db.prepare('SELECT body FROM oni_lessons WHERE open=1').get()) as {body:string}|undefined;
    return row && JSON.parse(row.body);
  }

  /** 按完成任务的顺序串行处理，防止一条私聊被多个问题消费。 */
  learning(saveId:string,owner?:number):Lesson|undefined {
    owner = SHARED_SCOPE;
    const row=this.db.prepare(`SELECT body FROM oni_lessons WHERE saveId=? AND owner=?
      AND json_extract(body,'$.reflection.phase') IN ('queued','running','waiting')
      ORDER BY CASE WHEN json_extract(body,'$.reflection.phase')='queued' THEN 1 ELSE 0 END,rowid LIMIT 1`)
      .get(saveId,owner) as {body:string}|undefined;
    return row && JSON.parse(row.body);
  }

  /** 按平台入库顺序只认问题之后的玩家私聊，重启也能找回未消费的答复。 */
  answers(saveId:string,questionId:string):ChannelMessage[] {
    const rows=this.db.prepare(`SELECT body FROM oni_channels WHERE saveId=? AND channel='player-ai'
      AND seq>(SELECT seq FROM oni_channels WHERE saveId=? AND id=?)
      AND json_extract(body,'$.sender')='player' AND json_extract(body,'$.taskId') IS NULL
      AND COALESCE(json_extract(body,'$.kind'),'chat')='chat'
      ORDER BY seq`).all(saveId,saveId,questionId) as {body:string}[];
    return rows.map(row=>JSON.parse(row.body) as ChannelMessage).filter(row=>!row.text.trim().startsWith('/'));
  }

  /** 查看当前存档的训练任务。 */
  recent(owner:number,saveId:string):Lesson[] {
    owner = SHARED_SCOPE;
    const rows=this.db.prepare("SELECT body FROM oni_lessons WHERE owner=? AND saveId=? ORDER BY open DESC, COALESCE(json_extract(body,'$.reflection.phase') IN ('queued','running','waiting','draft','paused'),0) DESC,rowid DESC LIMIT ?")
      .all(owner,saveId,RECENT) as {body:string}[];
    return rows.map(row=>JSON.parse(row.body));
  }

  /** 任务变更与评价消息同一事务提交。初次创建的版本号为零。 */
  write(lesson:Lesson,message?:ChannelMessage) {
    lesson={...lesson,owner: SHARED_SCOPE};
    const open=Number(!['approved','aborted'].includes(lesson.phase));
    const {id,owner,saveId,revision}=lesson;
    const body=JSON.stringify({...lesson,revision:revision+1});
    this.db.exec('SAVEPOINT oni_lesson');
    try {
      const previous=revision===0?undefined:this.current(id);
      const result=revision===0 ?
        this.db.prepare('INSERT INTO oni_lessons VALUES(?,?,?,?,1,?)').run(id,owner,saveId,open,body):
        this.db.prepare('UPDATE oni_lessons SET open=?,revision=revision+1,body=? WHERE id=? AND revision=?').run(open,body,id,revision);
      if(!result.changes) throw Error('任务已更新，请刷新。');
      // Post-lesson learning chats are private follow-up conversations, not part of the training archive.
      if(!['approved','aborted'].includes(previous?.phase??'') && (!lesson.reflection || message?.kind==='feedback')) {
        const kind=this.lifecycleKind(lesson,message,revision===0);
        this.appendJournalEvent(id,kind,lesson.runId,{phase:lesson.phase,revision:lesson.revision+1,rounds:lesson.rounds,
          ...(message?{message:{id:message.id,channel:message.channel,kind:message.kind,text:message.text.slice(0,4000)}}:{})});
        if(message?.kind==='feedback' && lesson.phase==='running' && previous?.runId!==lesson.runId)
          this.appendJournalEvent(id,'continued',lesson.runId,{phase:lesson.phase,rounds:lesson.rounds});
      }
      if(lesson.phase==='running' && lesson.runId) this.registerRun(lesson,lesson.runId);
      if(message)this.channels.ingest(saveId,[message]);
      this.db.exec('RELEASE oni_lesson');
    } catch(error) {
      this.db.exec('ROLLBACK TO oni_lesson; RELEASE oni_lesson');
      throw error;
    }
  }

  /** Classify an update using persisted state and the explicit platform message. */
  private lifecycleKind(lesson:Lesson,message:ChannelMessage|undefined,created:boolean):string {
    if(lesson.phase==='aborted') return 'aborted';
    if(lesson.phase==='approved') return 'completed';
    if(message?.kind==='feedback') return 'assessment';
    if(lesson.phase==='waiting') return created?'started-waiting':'waiting';
    if(lesson.phase==='running') return created?'started':'continued';
    if(lesson.phase==='review') return 'round-completed';
    return created?'started':'updated';
  }

  /** 已中止的任务不能被迟到的模型回执重新打开。 */
  finish(id:string,runId:string,text:string) {
    const item=this.current(id);
    if(item?.phase==='running' && item.runId===runId)
      this.write({...item,phase:'review',result:text.slice(0,MAX_RESULT)});
  }
}
