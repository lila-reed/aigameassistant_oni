import { SHARED_SCOPE } from '../shared_scope.js';
import type { SqliteDatabase } from '@aigameassistant/sdk/sqlite';
import type { ChannelMessage } from './oni_types.js';

/** 持久的游戏工作模式。 */
export type ChannelMode = 'standby' | 'assist' | 'takeover' | 'training';
/** 当前服务器允许持久化和同步的模式。 */
const ENABLED_MODES: readonly ChannelMode[] = ['standby', 'assist', 'training'];
/** 将旧数据库或旧调用方留下的已停用模式安全归回待机。 */
function safeMode(mode: ChannelMode): ChannelMode {
  return ENABLED_MODES.includes(mode) ? mode : 'standby';
}
/** 只有玩家主动连接后才允许新消息调用选定模型。 */
export interface Listener {
  /** 兼容旧监听记录的共享分区号。 */
  owner: number;
  /** 游戏助手路由编号。 */
  model: string;
  /** 审核路由编号。 */
  librarian: string;
  /** 可选的任务筛选路由编号。 */
  screener?: string;
}
/** 档位级设置，不持久化在线状态或读档授权。 */
export interface ChannelSettings {
  /** 随存档头保存的稳定标识。 */
  saveId: string;
  /** 平台期望的工作模式。 */
  mode: ChannelMode;
  /** 按档保存的开局搜索上限；省略时跟随全局设置。 */
  searchLimit?: number;
  /** 是否在资料稀少时优先执行公开搜索，默认关闭。 */
  preferSearch?: boolean;
  /** 是否参与本档训练中的开发者交流，旧档默认为 true。 */
  developerParticipation: boolean;
  /** 双人训练默认允许发布任务。 */
  dispatchEnabled?:boolean;
  /** 主动接收新消息的模型路由。 */
  listener?: Listener;
}

const CHANNELS = ['player-ai','ai-dev','player-dev','group','dispatch'];
const WINDOW = 100;
/** 平台持久保存信道。顺序按原始 UTC，时间相同再按入库序号。 */
export class OniChannelStore {
  constructor(private readonly db: SqliteDatabase) {}

  /** 消息 id 仅在本档内去重，避免不同存档互相覆盖。 */
  initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oni_speech (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, saveId TEXT NOT NULL,
        channel TEXT NOT NULL, messageId TEXT, parts TEXT, autoClaimed INTEGER NOT NULL DEFAULT 0, UNIQUE(saveId,messageId)
      );
      CREATE INDEX IF NOT EXISTS oni_speech_feed ON oni_speech(saveId,seq);
      DELETE FROM oni_speech WHERE parts IS NULL;
      CREATE TABLE IF NOT EXISTS oni_player_conversations (
        saveId TEXT NOT NULL, model TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(saveId,model)
      );
      CREATE TABLE IF NOT EXISTS oni_conversation_threads (
        scope TEXT PRIMARY KEY, thread TEXT NOT NULL, seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oni_conversation_turns (
        seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oni_conversation_order ON oni_conversation_turns(scope,seq);
      CREATE TABLE IF NOT EXISTS oni_context_limits (
        owner INTEGER NOT NULL, model TEXT NOT NULL, threshold INTEGER NOT NULL, PRIMARY KEY(owner,model)
      );
      CREATE TABLE IF NOT EXISTS oni_platform (
        saveId TEXT PRIMARY KEY, mode TEXT NOT NULL, listener TEXT, touched INTEGER NOT NULL,
        developerParticipation INTEGER NOT NULL DEFAULT 1, searchLimit INTEGER,
        preferSearch INTEGER NOT NULL DEFAULT 0, dispatchEnabled INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS oni_channels (
        seq INTEGER PRIMARY KEY, saveId TEXT NOT NULL, id TEXT NOT NULL, channel TEXT NOT NULL,
        stamp INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(saveId,id)
      );
      CREATE INDEX IF NOT EXISTS oni_channel_feed ON oni_channels(saveId,channel,stamp,seq);
      CREATE INDEX IF NOT EXISTS oni_channel_page ON oni_channels(saveId,stamp,seq);
    `);
    const speechColumns=this.db.prepare('PRAGMA table_info(oni_speech)').all() as {name:string}[];
    if(!speechColumns.some(column=>column.name==='autoClaimed'))
      this.db.exec('ALTER TABLE oni_speech ADD COLUMN autoClaimed INTEGER NOT NULL DEFAULT 0');
    const columns=this.db.prepare('PRAGMA table_info(oni_platform)').all() as {name:string}[];
    if(!columns.some(column=>column.name==='developerParticipation'))
      this.db.exec('ALTER TABLE oni_platform ADD COLUMN developerParticipation INTEGER NOT NULL DEFAULT 1');
    if(!columns.some(column=>column.name==='searchLimit'))
      this.db.exec('ALTER TABLE oni_platform ADD COLUMN searchLimit INTEGER');
    if(!columns.some(column=>column.name==='dispatchEnabled'))
      this.db.exec('ALTER TABLE oni_platform ADD COLUMN dispatchEnabled INTEGER NOT NULL DEFAULT 1');
    if(!columns.some(column=>column.name==='preferSearch'))
      this.db.exec('ALTER TABLE oni_platform ADD COLUMN preferSearch INTEGER NOT NULL DEFAULT 0');
  }

  /** 按模型候选保存共享的上下文压缩阈值。 */
  contextLimit(owner:number,model:string) {
    owner = SHARED_SCOPE;
    const row=this.db.prepare('SELECT threshold FROM oni_context_limits WHERE owner=? AND model=?').get(owner,model) as {threshold:number}|undefined;
    return row?.threshold;
  }

  /** 清空设置后交还模型默认值。 */
  setContextLimit(owner:number,model:string,limit:number|null) {
    owner = SHARED_SCOPE;
    if(limit===null)this.db.prepare('DELETE FROM oni_context_limits WHERE owner=? AND model=?').run(owner,model);
    else this.db.prepare('INSERT OR REPLACE INTO oni_context_limits VALUES(?,?,?)').run(owner,model,limit);
  }

  /** 保留原生线程所在的目录。升级时选最近使用的旧私聊，之后不再随工作模式分叉。 */
  playerScope(saveId:string,model:string,initial:string,legacy:string[]) {
    const row=this.db.prepare('SELECT scope FROM oni_player_conversations WHERE saveId=? AND model=?')
      .get(saveId,model) as {scope:string}|undefined;
    if(row)return row.scope;
    const recent=this.db.prepare(`SELECT scope FROM oni_conversation_turns WHERE scope IN
      (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1`).get(JSON.stringify(legacy)) as {scope:string}|undefined;
    const scope=recent?.scope??legacy.find(key=>this.conversation(key))??initial;
    this.db.prepare('INSERT INTO oni_player_conversations VALUES(?,?,?)').run(saveId,model,scope);
    return scope;
  }

  /** 以服务端构造的会话范围恢复指针，不对外公开 SDK 线程编号。 */
  conversation(scope:string) {
    return this.db.prepare('SELECT thread,seen FROM oni_conversation_threads WHERE scope=?').get(scope) as
      {thread:string;seen:number}|undefined;
  }

  /** 保存 SDK 回报的线程和已提供给它的消息水位。 */
  bindConversation(scope:string,thread:string,seen:number) {
    this.db.prepare('INSERT OR REPLACE INTO oni_conversation_threads(scope,thread,seen) VALUES(?,?,?)').run(scope,thread,seen);
  }

  /** 只备份实际提问和最终答复，不保存内部提示、调用参数或工具回执。 */
  appendConversation(scope:string,question:string,answer:string) {
    this.db.prepare('INSERT INTO oni_conversation_turns(scope,question,answer) VALUES(?,?,?)').run(scope,question,answer);
  }

  /** 无原生线程时恢复已完成的全部文本轮次。 */
  conversationTurns(scope:string) {
    return this.db.prepare('SELECT question,answer FROM oni_conversation_turns WHERE scope=? ORDER BY seq').all(scope) as
      {question:string;answer:string}[];
  }

  /** 按入库序号补齐离线期间的同信道消息，迟到的记录也能取到。 */
  channelDelta(saveId:string,channel:string,seen:number) {
    const rows=this.db.prepare('SELECT seq,body FROM oni_channels WHERE saveId=? AND channel=? AND seq>? ORDER BY seq')
      .all(saveId,channel,seen) as {seq:number;body:string}[];
    return {seen:rows.at(-1)?.seq??seen,messages:rows.map(row=>JSON.parse(row.body) as ChannelMessage)};
  }

  /** 生成前先绑定档位，启程时连同尚在合成的语音一起迁移。 */
  reserveSpeech(id:string,saveId:string,channel:string,messageId?:string) {
    return this.db.prepare('INSERT OR IGNORE INTO oni_speech(id,saveId,channel,messageId) VALUES(?,?,?,?)')
      .run(id,saveId,channel,messageId??null).changes>0;
  }

  finishSpeech(id:string,parts?:string[]) {
    if(!parts)this.db.prepare('DELETE FROM oni_speech WHERE id=?').run(id);
    else this.db.prepare('UPDATE oni_speech SET parts=? WHERE id=?').run(JSON.stringify(parts),id);
  }

  /** 历史接口只附录音编号，避免把音频带入模型上下文、游戏心跳或常规轮询。 */
  withSpeech(saveId:string,rows:ChannelMessage[]) {
    const clips=this.db.prepare(`SELECT messageId,id FROM oni_speech WHERE saveId=? AND parts IS NOT NULL
      AND messageId IN (SELECT value FROM json_each(?))`).all(saveId,JSON.stringify(rows.map(row=>row.id))) as {messageId:string;id:string}[];
    const ids=new Map(clips.map(row=>[row.messageId,row.id]));
    return rows.map(row=>ids.has(row.id)?{...row,speechId:ids.get(row.id)}:row);
  }

  speechAudio(saveId:string,id:string,solo:boolean) {
    const row=this.db.prepare("SELECT parts FROM oni_speech WHERE saveId=? AND id=? AND (?=0 OR channel!='group')")
      .get(saveId,id,Number(solo)) as {parts:string|null}|undefined;
    return row?.parts ? JSON.parse(row.parts) as string[] : undefined;
  }

  /** 所有页面共享同一次自动朗读。只在音频可播放时领取，整条录音的分段归同一页面。 */
  claimSpeech(saveId:string,id:string,solo:boolean) {
    const row=this.db.prepare(`UPDATE oni_speech SET autoClaimed=1
      WHERE saveId=? AND id=? AND autoClaimed=0 AND parts IS NOT NULL AND (?=0 OR channel!='group')
      RETURNING parts`).get(saveId,id,Number(solo)) as {parts:string}|undefined;
    return row ? JSON.parse(row.parts) as string[] : [];
  }

  speechFeed(saveId:string,solo:boolean,after?:number) {
    const latest=this.db.prepare('SELECT MAX(seq) AS seq FROM oni_speech WHERE saveId=? AND parts IS NOT NULL')
      .get(saveId) as {seq:number|null};
    const cursor=latest.seq??0;
    const rows=after===undefined||after>=cursor ? [] : this.db.prepare(
      "SELECT id FROM oni_speech WHERE saveId=? AND seq>? AND autoClaimed=0 AND parts IS NOT NULL AND (?=0 OR channel!='group') ORDER BY seq"
    ).all(saveId,after,Number(solo)) as {id:string}[];
    return {cursor,ready:rows.map(row=>row.id)};
  }

  /** 仅由全库重置调用。 */
  reset() { this.db.exec('DELETE FROM oni_speech; DELETE FROM oni_player_conversations; DELETE FROM oni_conversation_threads; DELETE FROM oni_conversation_turns; DELETE FROM oni_channels; DELETE FROM oni_platform; DELETE FROM oni_context_limits;'); }

  /** 无连接时供管理台查看最近一次实际连接的档位。 */
  settings(saveId?: string): ChannelSettings | undefined {
    const row = (saveId ? this.db.prepare('SELECT * FROM oni_platform WHERE saveId=?').get(saveId)
      : this.db.prepare('SELECT * FROM oni_platform ORDER BY touched DESC LIMIT 1').get()) as
      { saveId:string; mode:ChannelMode; listener:string|null; developerParticipation?:number; searchLimit?:number|null; preferSearch?:number; dispatchEnabled?:number } | undefined;
    if(row) {
      const mode=safeMode(row.mode);
      if(mode!==row.mode) this.db.prepare('UPDATE oni_platform SET mode=?,touched=? WHERE saveId=?').run(mode,Date.now(),row.saveId);
      const searchLimit=Number.isInteger(row.searchLimit)&&row.searchLimit!>=0&&row.searchLimit!<=16
        ? row.searchLimit??undefined : undefined;
      return {saveId:row.saveId,mode,searchLimit,developerParticipation:row.developerParticipation!==0,
        preferSearch:row.preferSearch===1,dispatchEnabled:row.dispatchEnabled!==0,
        listener:row.listener ? JSON.parse(row.listener) : undefined};
    }
  }

  /** 模式与模型选择整体写入，避免断线期间丢失编辑。 */
  put(value: ChannelSettings) {
    const searchLimit=Number.isInteger(value.searchLimit)&&value.searchLimit!>=0&&value.searchLimit!<=16
      ? value.searchLimit??null : null;
    this.db.prepare('INSERT OR REPLACE INTO oni_platform(saveId,mode,listener,touched,developerParticipation,searchLimit,preferSearch,dispatchEnabled) VALUES(?,?,?,?,?,?,?,?)')
      .run(value.saveId,safeMode(value.mode),value.listener ? JSON.stringify({...value.listener,owner:SHARED_SCOPE}) : null,Date.now(),value.developerParticipation===false?0:1,searchLimit,value.preferSearch===true?1:0,value.dispatchEnabled===false?0:1);
  }

  /** 将开局消息和模型绑定原子转移到确认为新建的档位，不合并旧档。 */
  adoptNewGame(source:string,target:string,listener:Listener,mode:ChannelMode,searchLimit?:number,preferSearch=false,dispatchEnabled=true) {
    if (!source.startsWith('new-') || !target || target.startsWith('new-') || this.settings(target))
      throw Error('无法关联已有档位');
    this.db.exec('SAVEPOINT oni_new_game');
    try {
      this.db.prepare('UPDATE oni_speech SET saveId=? WHERE saveId=?').run(target,source);
      this.db.prepare('UPDATE oni_player_conversations SET saveId=? WHERE saveId=?').run(target,source);
      this.db.prepare('UPDATE oni_channels SET saveId=? WHERE saveId=?').run(target,source);
      this.db.prepare("UPDATE oni_lessons SET saveId=?,body=json_set(body,'$.saveId',?) WHERE saveId=?").run(target,target,source);
      const safe=safeMode(mode);
      this.put({saveId:target,listener,mode:safe,searchLimit,preferSearch,dispatchEnabled,developerParticipation:safe!=='training'});
      this.db.exec('RELEASE oni_new_game');
    } catch(error){
      this.db.exec('ROLLBACK TO oni_new_game; RELEASE oni_new_game');
      throw error;
    }
  }

  /** 课时处于未结束状态时锁定本档参与模式，避免训练进行中切换绕过双人约束。 */
  hasOpenLesson(saveId:string) {
    return !!this.db.prepare('SELECT 1 FROM oni_lessons WHERE saveId=? AND open=1 LIMIT 1').get(saveId);
  }

  /** 课后问答仍需原有的收发流程。 */
  learningActive(saveId:string) {
    return !!this.db.prepare(`SELECT 1 FROM oni_lessons WHERE saveId=? AND
      json_extract(body,'$.reflection.phase') IN ('queued','running','waiting') LIMIT 1`).get(saveId);
  }

  /** 增量入库，只有首次插入的消息可唤起模型。 */
  ingest(saveId:string, messages:ChannelMessage[]) {
    const insert=this.db.prepare('INSERT OR IGNORE INTO oni_channels(saveId,id,channel,stamp,body) VALUES(?,?,?,?,?)');
    const added:ChannelMessage[]=[];
    this.db.exec('SAVEPOINT oni_ingest');
    try {
      for(const message of messages) {
        const stamp=Date.parse(message.utc ?? '');
        if(!Number.isFinite(stamp) || !message.id || !message.text) throw Error('消息缺少有效的编号、时间或正文。');
        if(insert.run(saveId,message.id,message.channel??'player-ai',stamp,JSON.stringify(message)).changes)
          added.push(message);
      }
      this.db.exec('RELEASE oni_ingest');
      return added;
    } catch(error) {
      this.db.exec('ROLLBACK TO oni_ingest; RELEASE oni_ingest');
      throw error;
    }
  }

  /** 课内玩家讲解按档位和开课时间读取，不受 MOD 热缓存大小限制。 */
  lessonDiscussion(saveId:string,created:number,solo:boolean):string[]{
    const rows=this.db.prepare(`SELECT body FROM oni_channels WHERE saveId=? AND stamp>=?
      AND (channel='player-ai' OR (channel='group' AND ?=0))
      AND json_extract(body,'$.sender')='player' AND COALESCE(json_extract(body,'$.kind'),'chat')='chat'
      ORDER BY stamp,seq`).all(saveId,created,Number(solo)) as {body:string}[];
    return rows.map(row=>(JSON.parse(row.body) as ChannelMessage).text);
  }

  /** 每条信道独立取最后一百条，回灌保留首次发言顺序。 */
  recent(saveId:string): ChannelMessage[] {
    const query=this.db.prepare('SELECT body,stamp,seq FROM oni_channels WHERE saveId=? AND channel=? ORDER BY stamp DESC,seq DESC LIMIT ?');
    const rows=CHANNELS.flatMap(channel=>query.all(saveId,channel,WINDOW)) as {body:string;stamp:number;seq:number}[];
    return rows.sort((a,b)=>a.stamp-b.stamp||a.seq-b.seq).map(row=>JSON.parse(row.body));
  }

  /** 管理台按最早一条的编号向前翻页，游标不能跨档。 */
  older(saveId:string,before:string):ChannelMessage[] {
    const rows=this.db.prepare(`SELECT body FROM oni_channels WHERE saveId=? AND channel=(SELECT channel FROM oni_channels WHERE saveId=? AND id=?) AND (stamp,seq) <
      (SELECT stamp,seq FROM oni_channels WHERE saveId=? AND id=?) ORDER BY stamp DESC,seq DESC LIMIT ?`)
      .all(saveId,saveId,before,saveId,before,WINDOW) as {body:string}[];
    return rows.reverse().map(row=>JSON.parse(row.body));
  }

  /** 按存档、允许的对话信道及游标分页；不读取工具事件或其他存档。 */
  historyPage(saveId:string,options:{channels:readonly string[];before?:string;limit:number;solo?:boolean}) {
    const {channels,before,limit,solo=false}=options;
    if(!saveId || !channels.length || channels.some(channel=>!CHANNELS.includes(channel)) ||
      !Number.isInteger(limit) || limit<1 || limit>100)
      throw Error('历史分页参数无效。');
    const placeholders=channels.map(()=>'?').join(',');
    const visible=`channel IN (${placeholders}) AND channel!='player-dev' AND COALESCE(json_extract(body,'$.kind'),'chat') IN ('chat','report','feedback')`;
    const soloFilter=solo?" AND channel IN ('player-ai','dispatch') AND COALESCE(json_extract(body,'$.sender'),'')!='developer'":'';
    let cursor:{stamp:number;seq:number}|undefined;
    if(before!==undefined) {
      cursor=this.db.prepare(`SELECT stamp,seq FROM oni_channels WHERE saveId=? AND id=? AND ${visible}${soloFilter}`)
        .get(saveId,before,...channels) as {stamp:number;seq:number}|undefined;
      if(!cursor) throw Error('历史游标不存在或不属于当前会话信道。');
    }
    const cursorWhere=cursor?' AND (stamp<? OR (stamp=? AND seq<?))':'';
    const rows=this.db.prepare(`SELECT body FROM oni_channels WHERE saveId=? AND ${visible}${soloFilter}${cursorWhere}
      ORDER BY stamp DESC,seq DESC LIMIT ?`).all(saveId,...channels,
        ...(cursor?[cursor.stamp,cursor.stamp,cursor.seq]:[]),limit+1) as {body:string}[];
    const hasMore=rows.length>limit;
    const messages=rows.slice(0,limit).reverse().map(row=>JSON.parse(row.body) as ChannelMessage);
    return {messages,hasMore,nextBefore:hasMore?messages[0]?.id:undefined};
  }
}
