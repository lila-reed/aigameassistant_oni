import { NewGame, SETUP_REQUEST, MODE, ENABLED_MODE, type OpeningMemory } from './new_game.js';
import { z } from 'zod';
import { soloTraining, trainingChannel, type ChannelMessage, type Inbox } from './channels.js';
import type { ChannelSettings, Listener, OniChannelStore } from './sqlite/oni_channel_store.js';
import type { OniTransport } from './transport.js';

/** 模式变更按档位提交，连接助手还需核实当前读档会话。 */

const ID=z.string().min(1).max(80);
const SEARCH_LIMIT=z.int().min(0).max(16);
export const PLATFORM_CHANGE=z.union([
  z.strictObject({saveId:ID,mode:MODE}),
  z.strictObject({saveId:ID,developerParticipation:z.boolean()}),
  z.strictObject({saveId:ID,dispatchEnabled:z.boolean()}),
  z.strictObject({saveId:ID,preferSearch:z.boolean()}),
  z.strictObject({saveId:ID,searchLimit:SEARCH_LIMIT.nullable()}),
  z.strictObject({saveId:ID,session:ID,model:z.string().min(1).max(512),librarian:z.string().min(1).max(512),screener:z.string().min(1).max(512).optional()}),
  z.strictObject({saveId:ID,disconnect:z.literal(true)}),
]);
const HEARTBEAT=z.object({
  session:ID,saveId:ID,chatRevision:z.number().int(),mode:MODE,
  developerParticipation:z.boolean().optional(),
  request:z.object({id:ID,mode:MODE}).nullish(),
});
const INTERVAL=2500, CHECK_MS=15000, BATCH=12;
export const TRAINING_ERROR='训练需要游戏助手在线，请连接游戏助手。';
export const TRAINING_DEVELOPER_ERROR='本档已选择开发者参与，需要游戏助手和开发者同时在线，请连接助手并启动开发者信道监听。';

/** 只有当前档位新收到的对话才可唤醒，只读处理，派发另走明确授权。 */
export function incoming(row:ChannelMessage) {
  if(row.kind && row.kind!=='chat' || row.taskId || row.source==='host' ||
    /^\s*\/(改目标|中止任务|停止任务|停止值守)/.test(row.text)) return false;
  return row.sender==='developer' ? row.channel==='ai-dev'||row.channel==='group'
    : (row.sender==='player'||(!row.sender && row.source==='game')) && (!row.channel||row.channel==='player-ai'||row.channel==='group');
}

/** 单实例串行心跳。先入库再确认迁移，回灌不经过发送工具。 */
export class ChannelPlatform {
  private timer?: NodeJS.Timeout;
  private tail=Promise.resolve();
  private current?:ChannelSettings;
  private session?:string;
  private revision?:number;
  private online=false;
  private ai=false;
  private developer=false;
  private checked=0;
  private pending:ChannelMessage[]=[];
  private used=new Set<string>();
  private stopped=false;
  private issue='';
  /** 临时连接不覆盖上个存档保存的模式和模型。 */
  private lobby?:NewGame;
  /** 浏览器按会话号只提示一次。 */
  notice?:{id:string;text:string};

  constructor(
    private readonly store:OniChannelStore,
    private readonly game:Pick<OniTransport,'call'|'platform'> & Partial<Pick<OniTransport,'setup'>>,
    private readonly available:(binding:Listener)=>Promise<boolean>,
    private readonly listening:(saveId:string,session:string)=>boolean,
    private readonly wake:(listener:Listener,session:string,message:ChannelMessage)=>boolean,
    private readonly busy:()=>boolean=()=>false,
    private readonly abortLesson:(saveId:string)=>void=()=>{},
    private readonly reflect?:(listener:Listener,session:string,saveId:string)=>void,
    private readonly openingMemory?:OpeningMemory,
  ) { this.current=store.settings(); }

  /** 已持久化的派发或评价按会话回灌，离线时下次重连补齐。 */
  publish(saveId:string,row:ChannelMessage) {
    return this.serial(async()=>{
      if(!this.online||this.current?.saveId!==saveId)return;
      if(this.current.mode==='training'&&this.current.developerParticipation===false&&
        row.channel!=='player-ai'&&row.channel!=='dispatch')return;
      try {await this.beat({messages:[row]});}
      catch {this.online=false;}
    });
  }

  /** 接管模式允许玩家随时夺回控制。 */
  private locked() { return this.current?.mode!=='takeover' && this.busy(); }

  /** 与网页生命周期无关。 */
  start() {
    // 游戏载入时请求可能慢于心跳，上一轮完成后再计时，避免积压过期请求。
    const tick=async()=>{
      await this.poll();
      if(this.stopped)return;
      this.timer=setTimeout(tick,INTERVAL);
      this.timer.unref();
    };
    void tick();
  }

  /** 停机后不再启动新任务。 */
  async stop() { this.stopped=true;clearTimeout(this.timer);await this.tail;this.lobby?.stop();await this.lobby?.running; }

  /** 平台离线时仍可管理已确认过的档位。 */
  state() {
    if(this.lobby){
      const {listener,id,draft,phase,running}=this.lobby;
      return {saveId:id,session:id,online:this.online,ai:this.online,connected:true,
        developer:false,developerParticipation:false,mode:this.lobby.mode,issue:this.issue,
        model:listener.model,screener:listener.screener,librarian:listener.librarian,
        newGame:true,proposal:this.lobby.proposal,configurationResult:this.lobby.configurationResult,dispatchEnabled:this.lobby.dispatchEnabled,searchLimit:this.lobby.searchLimit,preferSearch:this.lobby.preferSearch,phase,draft,replying:!!running};
    }
    const current=this.current;
    return current && {newGame:false,librarian:current.listener?.librarian,saveId:current.saveId,session:this.online?this.session:undefined,online:this.online,
      mode:current.mode,dispatchEnabled:current.dispatchEnabled!==false,developerParticipation:current.developerParticipation!==false,
      searchLimit:current.searchLimit,preferSearch:current.preferSearch===true,ai:this.online&&this.ai,developer:this.online&&this.developer,
      connected:!!current.listener,model:current.listener?.model,screener:current.listener?.screener,issue:this.issue};
  }

  /** 历史只读取本档，后台不从存档头重新加载。 */
  history(saveId:string,before?:string) {
    const rows=before ? this.store.older(saveId,before) : this.store.recent(saveId);
    return soloTraining(this.current)?rows.filter(row=>trainingChannel(row.channel)):rows;
  }

  /** 写入已确认的原始回执，避免下一次轮询前切档丢失消息。 */
  capture(box:Inbox) {
    if(this.lobby||!box.saveId||box.saveId!==this.current?.saveId||box.session!==this.session||!Array.isArray(box.messages))return;
    const enabled=this.current?.mode!=='training'||this.current.developerParticipation!==false;
    const messages=enabled?box.messages:box.messages.filter(row=>row.channel==='player-ai'||row.channel==='dispatch');
    const fresh=this.store.ingest(box.saveId,messages);
    if(fresh.some(row=>row.sender==='player' && row.channel==='player-ai' && !row.taskId &&
        (!row.kind||row.kind==='chat') && /^\/(?:中止任务|停止任务)$/.test(row.text.trim())))
      this.abortLesson(box.saveId);
    if(this.current.listener) this.pending.push(...fresh.filter(row=>incoming(row)&&!this.used.has(row.id)&&
      (this.current?.mode!=='training'||this.current.developerParticipation!==false||row.channel==='player-ai')));
  }

  /** 在执行中已被模型接收的补充消息不再单独唤醒。 */
  consumed(id:string) {
    this.used.add(id);
    if(this.used.size>1000) this.used.delete(this.used.values().next().value!);
    this.pending=this.pending.filter(row=>row.id!==id);
  }

  /** 轮询和来自网页的修改共享一个队列，旧回执不能覆盖后来的选择。 */
  private serial(work:()=>Promise<void>) {
    const next=this.tail.then(work);
    this.tail=next.catch(()=>{});
    return next;
  }

  /** 只有检测到能力版本的 MOD 才启用迁移协议。 */
  private async inbox() {
    const response=await this.game.call('oni_messages',{});
    const box=response.data as Inbox;
    if(!response.ok || box?.platformVersion!==1 || !box.saveId || !box.session || !Array.isArray(box.messages))
      throw Error('等待已保存的存档和新版 MOD');
    return {...box,saveId:box.saveId,session:box.session};
  }

  /** 助手在线表示接收器正在运行且指定路由可用，不保留空闲模型会话。 */
  private async presence() {
    const binding=this.current?.listener;
    if(!binding) this.ai=false;
    else if(!this.checked || Date.now()-this.checked>CHECK_MS) {
      this.ai=await this.available(binding).catch(()=>false);
      this.checked=Date.now();
    }
    this.developer=!!this.current &&
      (this.current.mode!=='training'||this.current.developerParticipation!==false) && !!this.session &&
      this.listening(this.current.saveId,this.session);
  }

  /** 一次同步同时传递模式、在线状态、旧消息或本地模式的确认编号。 */
  private async beat(extra:Record<string,unknown>={}) {
    const {mode,saveId}=this.current!;
    const data=HEARTBEAT.parse(await this.game.platform({session:this.session,saveId,mode,
      developerParticipation:this.current!.developerParticipation!==false,
      ai:this.ai,developer:this.developer,busy:this.busy(),migrated:true,...extra}));
    if(data.session!==this.session||data.saveId!==saveId||data.mode!==mode) throw Error('平台与游戏会话不匹配');
    return data;
  }

  /** 只接受当前进程提供的明确来源标记。 */
  private async origin(){
    const result=await this.game.call('oni_get_status',{});
    return z.object({phase:z.string(),bootId:ID,newColony:z.boolean().optional(),session:ID.optional(),saveId:ID.optional()}).parse(result.data);
  }

  /** 开局任务只能绑定发起人的原会话。 */
  opening(owner:number,session?:string){
    const lobby=this.lobby;
    return lobby?.listener.owner===owner&&lobby.id===session?lobby:undefined;
  }

  /** 所有开局设置按平台心跳顺序变更。 */
  setup(owner:number,input:z.infer<typeof SETUP_REQUEST>){
    return this.serial(async()=>{
      if(input.op==='connect'){
        if(input.mode && !ENABLED_MODE.safeParse(input.mode).success)
          throw Error('接管模式仍在建设中。');
        if(!this.game.setup)throw Error('当前连接不支持新建游戏。');
        if(this.lobby||this.busy())throw Error('请先结束已有会话。');
        const {model,librarian,screener}=input;
        const listener={owner,model,librarian,screener};
        if(!await this.available(listener))throw Error('所选模型已不可用。');
        const status=await this.origin();
        if(!['menu','starting','blocked','draft','loading'].includes(status.phase))throw Error('请进入主菜单或新游戏设置界面。');
        this.lobby=new NewGame(listener,status.bootId,{call:this.game.call.bind(this.game),
          setup:this.game.setup.bind(this.game)},this.store,this.openingMemory);
        this.lobby.phase=status.phase;
        this.lobby.searchLimit=input.searchLimit;
        this.lobby.preferSearch=input.preferSearch??false;
        this.lobby.mode=input.mode??'standby';
        // Make optional opening tools available even before the first heartbeat.
        await this.lobby.read().catch(()=>undefined);
        this.notice=undefined;
        this.current=undefined;
        this.session=undefined;
        this.pending=[];
        this.used.clear();
        this.issue='';
        this.online=true;
        return;
      }
      const lobby=this.lobby;
      if(!lobby||lobby.listener.owner!==owner||input.session!==lobby.id)throw Error('新建会话已变化。');
      if(input.op==='options'){
        const next={...lobby.listener,screener:input.screener};
        if(!await this.available(next))throw Error('所选模型已不可用。');
        if(lobby.running)throw Error('请等待本次回复完成。');
        lobby.listener.screener=input.screener;
        lobby.searchLimit=input.searchLimit;
        if(input.preferSearch!==undefined)lobby.preferSearch=input.preferSearch;
      } else if(input.op==='stop'){
        await lobby.check();
        await lobby.stopRolls();
      } else if(input.op==='disconnect'){
        this.abortLesson(lobby.id);
        lobby.stop();
        this.lobby=undefined;
        this.online=false;
      } else await lobby.act(input);
    });
  }

  /** 确认新档后迁移私聊。读档或重启均不把临时信息写入该档。 */
  private async transition(lobby:NewGame){
    const status=await this.origin();
    lobby.phase=status.phase;
    const same=status.bootId===lobby.bootId;
    if(same && status.phase!=='playing'){
      this.online=true;
      this.issue='';
      await lobby.read().catch(()=>{lobby.draft=undefined;});
      if(!lobby.running&&lobby.mode==='training')this.reflect?.(lobby.listener,lobby.id,lobby.id);
      return false;
    }
    if(same && status.newColony===undefined)throw Error('无法判断存档来源');
    if(same && status.newColony){
      if(lobby.running)return false;
      const box=await this.inbox();
      const confirm=await this.origin();
      if(confirm.phase!=='playing'||!confirm.newColony||confirm.bootId!==lobby.bootId||
        confirm.saveId!==box.saveId||confirm.session!==box.session)return false;
      this.store.adoptNewGame(lobby.id,box.saveId,lobby.listener,lobby.mode,lobby.searchLimit,lobby.preferSearch,lobby.dispatchEnabled);
    } else {
      this.abortLesson(lobby.id);
      this.notice={id:lobby.id,text:same?
        '加载了旧存档，会话将切换到该存档所在的会话，本次新建游戏会话将会结束。如误操作，请退回游戏主界面并重新新建会话':
        '游戏已重新启动，本次新建会话已结束。请重新连接。'};
    }
    lobby.stop();
    this.lobby=undefined;
    this.online=false;
    return true;
  }

  /** 断线重连总是先写平台模式，再处理新请求，捕获期间不向其他存档发送。 */
  private async sync() {
    if(this.lobby && !await this.transition(this.lobby))return;
    const reconnect=!this.online;
    if(reconnect) {
      const box=await this.inbox();
      const same=this.session===box.session && this.current?.saveId===box.saveId;
      this.session=box.session;
      const previous=this.store.settings(box.saveId);
      this.current=previous??{saveId:box.saveId,mode:'standby',developerParticipation:true};
      this.store.put(this.current);
      this.checked=0;
      if(!same) {this.pending=[];this.used.clear();}
      // 首次迁移与旧档重载仅归档，不把历史问题当成玩家新指令。
      if(same) this.capture(box);
      else this.store.ingest(box.saveId,box.messages);
      this.revision=box.chatRevision;
      await this.presence();
      const known=new Set(box.messages.map(row=>row.id));
      const missing=this.store.recent(box.saveId).filter(row=>!known.has(row.id)&&
        (this.current?.mode!=='training'||this.current.developerParticipation!==false||row.channel==='player-ai'||row.channel==='dispatch'));
      for(let i=0;i<missing.length;i+=BATCH) await this.beat({messages:missing.slice(i,i+BATCH)});
    } else await this.presence();
    let result=await this.beat();
    this.online=true;
    const request=result.request;
    if(request) {
      if(!reconnect && !this.locked() && !this.store.hasOpenLesson(this.current!.saveId) &&
        ENABLED_MODE.safeParse(request.mode).success &&
        (request.mode!=='training'||this.ai&&(this.current!.developerParticipation===false||this.developer))) {
        this.current!.mode=request.mode;
        if(soloTraining(this.current))this.pending=this.pending.filter(row=>trainingChannel(row.channel));
        this.store.put(this.current!);
      }
      result=await this.beat({ack:request.id});
    }
    if(result.chatRevision!==this.revision) {
      const box=await this.inbox();
      if(box.session!==this.session||box.saveId!==this.current?.saveId) throw Error('存档已切换');
      this.capture(box);
      this.revision=box.chatRevision;
    }
    this.issue=this.current?.mode==='training' && (!this.ai||
      (this.current.developerParticipation!==false&&!this.developer)) ?
        (this.current.developerParticipation===false?TRAINING_ERROR:TRAINING_DEVELOPER_ERROR) : '';
    const listener=this.current?.listener;
    if(!this.stopped && !this.issue && this.ai && listener && this.current?.mode==='training')
      this.reflect?.(listener,this.session!,this.current.saveId);
    if(!this.stopped && !this.issue && this.ai && listener && this.pending.length) {
      const row=this.pending[0];
      if(this.wake(listener,this.session!,row)) this.consumed(row.id);
    }
  }

  /** 传输失败后保留平台设置，下一次重新核实读档身份。 */
  poll() {
    return this.serial(async()=>{
      try { await this.sync(); }
      catch { this.online=false;this.issue=this.lobby?'等待重新连接开局界面。':'尚未同步，等待已保存的存档与 MOD 连接。'; }
    });
  }

  /** 网页变更对旧页面做档位保护。离线期间不允许新开训练。 */
  change(owner:number,change:z.infer<typeof PLATFORM_CHANGE>) {
    return this.serial(async()=>{
      if('dispatchEnabled' in change) {
        const state=this.state();
        if((this.lobby && owner!==this.lobby.listener.owner) || !state || change.saveId!==state.saveId || !soloTraining(state))
          throw Error('仅双人训练可以切换任务发布。');
        if(this.busy()||this.lobby?.running||this.store.hasOpenLesson(state.saveId)||this.store.learningActive(state.saveId))
          throw Error('请先结束当前任务和课后问答。');
        if(this.lobby)this.lobby.dispatchEnabled=change.dispatchEnabled;
        else {
          this.current!.dispatchEnabled=change.dispatchEnabled;
          this.store.put(this.current!);
        }
        return;
      }
      if(this.lobby){
        const lobby=this.lobby;
        if(owner!==lobby.listener.owner || change.saveId!==lobby.id || !('mode' in change))
          throw Error('请核对当前开局会话。');
        if(!ENABLED_MODE.safeParse(change.mode).success)throw Error('接管模式仍在建设中。');
        if(lobby.running||this.busy()||this.store.hasOpenLesson(lobby.id))throw Error('请等待本次回复完成。');
        await lobby.check();
        lobby.mode=change.mode;
        return;
      }
      const config=this.current;
      if(!config||change.saveId!==config.saveId) throw Error('档位已变化，请刷新。');
      if('mode' in change) {
        if(!ENABLED_MODE.safeParse(change.mode).success)throw Error('接管模式仍在建设中。');
        if(config.mode!==change.mode && this.locked())
          throw Error('助手会话尚未结束，请稍后再切换模式。');
        if(config.mode!==change.mode && this.store.hasOpenLesson(config.saveId))
          throw Error('当前课时尚未结束，暂时不能切换模式。');
        if(change.mode==='training') {
          this.checked=0;
          await this.presence();
          if(!this.online||!this.ai) throw Error(TRAINING_ERROR);
          if(config.developerParticipation!==false&&!this.developer) throw Error(TRAINING_DEVELOPER_ERROR);
        }
        config.mode=change.mode;
        if(config.mode==='training'&&config.developerParticipation===false)
          this.pending=this.pending.filter(row=>row.channel==='player-ai');
      } else if('developerParticipation' in change) {
        if(config.developerParticipation!==change.developerParticipation && this.busy())
          throw Error('助手会话尚未结束，请稍后再切换开发者参与设置。');
        if(config.developerParticipation!==change.developerParticipation&&this.store.hasOpenLesson(config.saveId))
          throw Error('当前课时尚未结束，暂时不能切换开发者参与设置。');
        config.developerParticipation=change.developerParticipation;
        this.checked=0;
        if(soloTraining(config))this.pending=this.pending.filter(row=>trainingChannel(row.channel));
      } else if('preferSearch' in change) {
        config.preferSearch=change.preferSearch;
      } else if('searchLimit' in change) {
        config.searchLimit=change.searchLimit??undefined;
      } else if('disconnect' in change) {
        delete config.listener;
        this.pending=[];
        this.ai=false;
      } else {
        if(!this.online||change.session!==this.session) throw Error('请先连接当前存档。');
        if(config.listener) throw Error('请先断开当前连接，再重新选择模型。');
        const listener={owner,model:change.model,librarian:change.librarian,screener:change.screener};
        if(!await this.available(listener)) throw Error('所选模型已不可用。');
        const box=await this.inbox();
        if(box.session!==this.session||config.saveId!==box.saveId) throw Error('档位已变化，请刷新。');
        this.store.ingest(config.saveId,box.messages);
        this.pending=[];
        config.listener=listener;
        this.checked=Date.now();
        this.ai=true;
        if(!listener.screener) void this.game.call('oni_alert',{text:'连接助手时未选择筛选模型，请在断开连接后重新选择。'}).catch(()=>{});
      }
      this.store.put(config);
      if(this.online) {
        try {
          await this.presence();
          const reply=await this.beat();
          if(reply.request) await this.beat({ack:reply.request.id});
          this.issue=config.mode==='training'&&(!this.ai||
            (config.developerParticipation!==false&&!this.developer))?
              (config.developerParticipation===false?TRAINING_ERROR:TRAINING_DEVELOPER_ERROR):'';
        } catch {this.online=false;this.issue='设置已保存，等待重新同步。';}
      }
    });
  }
}
