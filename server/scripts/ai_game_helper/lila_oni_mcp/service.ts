import { OniSpeech, SPEECH_CHANGE } from './speech.js';
import { DEFAULT_TEAM, TEAM_SETTINGS, type TeamBinding } from './team_policy.js';
import { DEFAULT_TOOLS, TOOL_SETTINGS } from './tool_settings.js';
import { SHARED_SCOPE } from './shared_scope.js';
import { agentSettings } from '@aigameassistant/sdk/agents';
import { conversationRuntime } from './conversation.js';
import { publishTrainingDocument } from './training_documents.js';
import { knowledgeReply, requestsKnowledge } from './knowledge_proposals.js';
import { reflectionMessage, reflectionPrompt, type ReflectionDecision } from './reflection.js';
import { ASSESSMENT, lessonMessage, lessonPrompt, type Assessment } from './lesson.js';
import { type AgentContext, type HTTPResponse } from '@aigameassistant/sdk';
import type { Lesson } from './sqlite/oni_lesson_store.js';
import { DEFAULT_CALLS, DEFAULT_SECONDS, FILTER_SECONDS, CALL_LIMIT, SETUP_REQUEST, ENABLED_MODE, ClusterApplyError } from './new_game.js';
import { ChannelPlatform, PLATFORM_CHANGE, TRAINING_ERROR, TRAINING_DEVELOPER_ERROR } from './platform.js';
import { developerOnline } from './developer_presence.js';
import type { Listener } from './sqlite/oni_channel_store.js';
import type { ChannelMessage } from './channels.js';
import { directTrainingChat, messageParts, soloTraining, trainingChannel, deliver, DISPATCH, PLAYER_CHANNEL, playerChat, type Inbox } from './channels.js';
import { draftUsage } from './plan_versions.js';
import { readOnlyGoal } from './decision.js';
import { mapQuestion } from '../../../resources/scripts/common/oni_helper/oni_range.js';
import { supplyQuestion } from './material_advice.js';
import { Dashboard } from './dashboard.js';
import { libraryBlueprint } from './blueprint_library.js';
import { blueprintFootprint } from '../../../resources/scripts/common/oni_helper/oni_footprint.js';
import { blueprintProfile } from './content_packs.js';
import { BlueprintThread, exampleSheet } from './blueprint_chat.js';
import { ONI_BLUEPRINT_MAX_JSON_LENGTH, parseBlueprint, type OniBlueprint } from './blueprint.js';
import { TaskBaseline } from './baseline.js';
import { playerRollback } from './rollback.js';
import { DutyController, DUTY_REQUEST } from './duty.js';
import { scopedTransport, guardFrom, type DutyRun } from './duty_protocol.js';
import { VerificationWorker } from './verification_worker.js';
import { settings } from './verification_rules.js';
import { DocumentLibrary, guideFile } from './documents.js';
import { BUILTIN_ID, builtinIndex, readBuiltin } from './handbook.js';
import { manageLibrary, rejectedSubmissions } from './library_admin.js';
import { getOniStore, getSqliteManager } from './sqlite/sqlite_manager.js';
import { MemoryShelf, PublishedDocuments } from './memory_store.js';
import { ReviewQueue, TaskMemory } from './memory.js';
import { OniUsage, type OniUsageSnapshot } from './usage.js';
import { randomUUID } from 'node:crypto';
import { ToolStatistics, taskStatistics } from './tool_statistics.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LessonJournals, lessonPath } from './lesson_journal.js';
import { OniJournal, JOURNAL_ROOT } from './journal.js';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { ONI_API, ONI_PHASE } from '../../../resources/scripts/common/oni_helper/oni_helper_protocol.js';
import { runOniTask, type OniEvent } from './agent.js';
import { listModels, createRuntime } from './models.js';
import { searchSettings } from '@aigameassistant/sdk/search';
import { OniTransport } from './transport.js';

const BODY_LIMIT = 16 * 1024;
/** Markdown 正文、索引字段与 JSON 转义的独立请求上限。 */
const DOCUMENT_BODY_LIMIT = 192 * 1024;
const TIMEOUT_MS = 180_000;
const SECOND_MS = 1000;

/** 仅识别已知的 Codex 响应格式契约错误，不向日志或客户端暴露原始异常。 */
const SCHEMA_REJECTION = z.object({error:z.object({
  code:z.literal('invalid_json_schema'), param:z.literal('text.format.schema'),
  message:z.string().regex(/^Invalid schema for response_format ['"]codex_output_schema['"]:/),
})});
export function isStructuredOutputContractError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const start = error.message.indexOf('{');
  const end = error.message.lastIndexOf('}');
  if (start < 0 || end < start) return false;
  try {
    return SCHEMA_REJECTION.safeParse(JSON.parse(error.message.slice(start, end + 1))).success;
  } catch {
    return false;
  }
}

const START = z.strictObject({
  maxCalls:CALL_LIMIT.optional(),timeoutSeconds:FILTER_SECONDS.optional(),
  chat: z.literal(true).optional(),
  channel: z.enum(['player-ai','group']).optional(),
  session: z.string().min(1).max(80).optional(),
  dispatch: DISPATCH.optional(),
  rangeReplySession: z.string().min(1).max(80).optional(),
  blueprint: z.unknown().optional(),
  model: z.string().min(1).max(512),
  librarian: z.string().min(1).max(512).optional(),
  screener: z.string().min(1).max(512).optional(),
  prompt: z.string().trim().min(1).max(ONI_API.maxPrompt).optional(),
  messageId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  control: z.boolean().optional(),
  scripts: z.boolean().default(false),
  replace: z.uuid().optional(),
});
const CONTEXT = z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('configure'),model:z.string().min(1).max(128),threshold:z.int().positive().nullable()}),
  z.strictObject({op:z.literal('compact'),id:z.uuid()}),
]);
const CANCEL = z.strictObject({ id: z.uuid() });
const MODEL_SELECTION = z.strictObject({ model: z.string().max(128), screener: z.string().max(128), librarian: z.string().max(128) });
const TOOL_SETTING = 'oni.tools';
const TEAM_SETTING = 'oni.team';
const MODEL_SETTING = 'oni.models';
const MESSAGE = z.strictObject({ maxCalls:CALL_LIMIT.optional(),timeoutSeconds:FILTER_SECONDS.optional(), channel: PLAYER_CHANNEL.default('player-ai'),
  session: z.string().min(1).max(80).optional(), text: z.string().trim().min(1).max(ONI_API.maxMessage) });

/** 只保存在进程内的单次任务，不记录授权令牌或 SDK 原始事件。 */
interface Task {
  /** 仅游戏助手主线程拥有压缩控制，历史记录保留最后一次采样。 */
  context?:AgentContext;
  /** 开局会话内选人操作的调用上限。 */
  maxCalls?:number;
  /** 每次筛选的墙钟时限。 */
  timeoutSeconds?:number;
  /** 发送给模型服务的实际模型名，与账户选项哈希和展示名分离。 */
  requestModel?:string;
  /** 只有明确投递到存档信道的任务才发送回信。 */
  channel?: 'player-ai'|'ai-dev'|'group'|'dispatch';
  /** 收件触发的任务。普通存档信道需明确调用发信工具。 */
  incoming?: boolean;
  /** 当前来信由开发者发出，不能替玩家提交或确认知识。 */
  developerMessage?: boolean;
  /** 玩家明确请求将答复投回信道。 */
  publishReply?: boolean;
  /** 单一材料咨询由宿主投递最终回答，仍使用原存档的游戏信道。 */
  advice?: boolean;
  /** 派发给开发者的独立职责。 */
  developer?: string;
  /** 派发时的训练模式，最终控制权仍由 MOD 逐条核对。 */
  training?: boolean;
  /** 普通讨论也要带上知识自查提示，不扩大权限。 */
  teaching?:boolean;
  /** 训练委托号不随续做轮次改变。 */
  lessonId?:string;
  /** 训练期间的讲解会话也归入当前任务，不赋予执行权限。 */
  logLessonId?:string;
  /** 已完成训练的学习会话编号，与实际游戏委托分开。 */
  reflectionId?:string;
  /** 记录课型，传给终审区分理论与现场观察。 */
  theoryLesson?:boolean;
  /** 该轮模型的显式选择。 */
  decision?:ReflectionDecision;
  /** 教学阶段暂缓写库。 */
  deferReport?:boolean;
  /** 本次最终报告在 MOD 历史中的消息编号。 */
  answerIds?: string[];
  /** 本信道最近上下文，不跨私聊。 */
  recent?: string;
  /** 可选的当前玩家会话，仅存于本管理员的有限任务历史。 */
  thread?: BlueprintThread;
  /** 自动框选提问需要复核区域码。 */
  replyToRange?: boolean;
  /** 最终回复时间，避免轮询导致消息反复跳动。 */
  replied?: number;
  /** 仅值守任务带有主机授权，序列化时禁止泄露。 */
  duty?: DutyRun;
  /** 玩家或紧急事件打断的原因。 */
  interruption?: string;
  /** 任务编号。 */
  id: string;
  /** 由管理员选定的玩家消息编号。 */
  messageId?: string;
  /** 游戏消息只绑定选中它时的读档会话。 */
  messageSession?: string;
  /** 请求入口已对照游戏会话核实的持久档位。 */
  verifiedSaveId?:string;
  /** 本次任务实际消耗。 */
  usage?: OniUsageSnapshot;
  /** 发起管理员。 */
  owner: number;
  /** 提交时间。 */
  time: number;
  /** 用户输入。 */
  prompt: string;
  /** 本轮权限。 */
  control: boolean;
  /** 仅对明确授权的沙盒任务开放纯计算脚本。 */
  scripts: boolean;
  /** 任务日志需等待独立审核完成后再下载。 */
  memory?: TaskMemory;
  /** 提交时的模型名称。 */
  model: string;
  /** 图书馆管理员独立模型。 */
  librarian: string;
  /** 可选的任务筛选路由编号。 */
  screener?: string;
  /** 独立展示审核结论及用量。 */
  reviews: object[];
  /** 运行状态。 */
  phase: keyof typeof ONI_PHASE;
  speechId?:string;
  /** 最终回复或可公开的失败原因。 */
  text: string;
  /** 可检查的工具调用记录。 */
  events: OniEvent[];
}

/** 禁止缓存管理员数据。 */
function reply(statusCode: number, data: object): HTTPResponse {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(data),
  };
}

/** 独立服务仅允许回环地址访问。 */
function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.toLowerCase().replace(/^::ffff:/, '');
  return normalized === '::1' || /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

/** 限制请求大小，避免把任意数据交给模型。 */
async function readBody(request: IncomingMessage, limit = BODY_LIMIT) {
  let bytes = 0;
  const parts: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      request.resume();
      throw new RangeError();
    }
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}

/** 一台游戏同一时间只执行一个任务。不同管理员不共享对话。 */
export class OniHelper {
  private readonly dashboard:Dashboard;
  /** 独立于值守、网页和模型会话的信道同步。 */
  private readonly platform?:ChannelPlatform;
  /** 审核队列与前台任务分开调度。 */
  private readonly archives:LessonJournals;
  private readonly statistics:ToolStatistics;
  private readonly reviews = new ReviewQueue();
  /** 仅正式 MOD 支持持续值守。 */
  private readonly duty?: DutyController;
  /** 服务器独立调度，页面关闭后仍会采样。 */
  private worker?: VerificationWorker;
  private timer?: NodeJS.Timeout;
  /** 首次使用时加载公共短文索引。 */
  private shared?: PublishedDocuments;
  /** 文档管理不需要加载普通卡片、蓝图或个人记忆。 */
  private readonly documents: DocumentLibrary;
  /** 等待本轮学习读取的控制台附件，不跨进程保存。 */
  private readonly studySheets=new Map<string,OniBlueprint>();
  /** 最近的任务，按用户隔离。 */
  private readonly history = new Map<number, Task[]>();
  private readonly speech?:OniSpeech;
  private toolSettings = DEFAULT_TOOLS;
  private teamSettings = DEFAULT_TEAM;
  /** 当前任务及其取消句柄。 */
  private active?: { task: Task; cancel: AbortController; done: Promise<void> };

  /** 可注入离线替身，生产环境使用固定回环 MCP 和项目模型目录。 */
  constructor(
    private readonly transport: Pick<OniTransport, 'status' | 'call'> &
      Partial<
        Pick<OniTransport, 'setup' | 'stockMonitor' | 'taskStatus' | 'memoryContext' | 'training' | 'assist' | 'listen' | 'rollback' | 'platform'>
      > = new OniTransport(),
    private readonly models = { listModels, createRuntime },
    private readonly journalRoot = JOURNAL_ROOT,
    library?: PublishedDocuments,
    listening=developerOnline,
    speech?:OniSpeech,
  ) {
    this.shared = library;
    this.dashboard=new Dashboard(transport);
    this.documents = library?.documents ?? new DocumentLibrary();
    this.archives=new LessonJournals(journalRoot);
    this.statistics=new ToolStatistics(journalRoot);
    if (transport.platform) {
      this.teamSettings = TEAM_SETTINGS.safeParse(agentSettings().read(TEAM_SETTING)).data ?? DEFAULT_TEAM;
      this.toolSettings = TOOL_SETTINGS.safeParse(agentSettings().read(TOOL_SETTING)).data ?? DEFAULT_TOOLS;
      const db=getSqliteManager();
      this.speech=speech??new OniSpeech(getOniStore(db).channels);
      this.platform=new ChannelPlatform(getOniStore(db).channels,
        {call:transport.call.bind(transport),platform:transport.platform.bind(transport),setup:transport.setup?.bind(transport)},
        async binding=>{
          if(binding.owner!==SHARED_SCOPE) return false;
          const options=await this.models.listModels();
          return [binding.model,binding.librarian].every(id=>options.some(item=>item.id===id)) &&
            (!binding.screener||options.some(item=>item.id===binding.screener));
        },listening,(binding,session,row)=>this.wake(binding,session,row),()=>!!this.active||this.waitingForAnswer(),saveId=>this.stopLesson(saveId),
        (listener,session,saveId)=>this.study(listener,session,saveId),
        async (listener,session,prompt,levels)=>{
          const game=this.transport;
          if(!game.memoryContext||!game.training)throw Error('此连接不支持开局知识审核。');
          const options=await this.models.listModels();
          const source=options.find(option=>option.id===listener.model)?.requestModel;
          if(!source)throw Error('无法核实开局助手模型。');
          const id=randomUUID();
          const journal=new OniJournal(id,game,this.journalRoot,true);
          const shelf=new MemoryShelf({owner:listener.owner,saveId:'',session,sandbox:false,levels},
            this.shared??=new PublishedDocuments(),getOniStore(db).memory,id,options.find(option=>option.id===listener.librarian)?.label);
          return new TaskMemory(shelf,this.reviews,()=>this.models.createRuntime(listener.librarian),
            {memoryContext:game.memoryContext.bind(game),training:game.training.bind(game)},prompt,false,
            entry=>journal.write(entry),()=>{},source);
        });
      this.platform.start();
    }
    if (transport.assist) {
      const db = getSqliteManager();
      this.duty = new DutyController(
        getOniStore(db).duty,
        {
          call: transport.call.bind(transport),
          assist: transport.assist.bind(transport),
          listen: transport.listen?.bind(transport),
          taskStatus: transport.taskStatus?.bind(transport),
        },
        {
          authorized: (owner) => owner===SHARED_SCOPE,
          available: async (binding) => {
            const choices = await this.models.listModels();
            return [binding.model, binding.librarian].every((id) => choices.some((c) => c.id === id));
          },
          active: () => {
            const current = this.active;
            if (!current) return;
            const { owner, id, prompt, control, duty } = current.task;
            const sent = current.task.events.some(
              (event) =>
                event.kind === 'call' &&
                ['oni_execute', 'oni_work', 'oni_watch', 'oni_unwatch', 'oni_commit'].includes(event.title),
            );
            return {
              owner,
              id,
              prompt,
              control,
              sent,
              automatic: !!duty,
              interrupt: (why) => {
                current.task.interruption = why;
                current.cancel.abort();
              },
            };
          },
          launch: async (binding, duty, prompt) => {
            const choices = await this.models.listModels();
            const model = choices.find((c) => c.id === binding.model);
            const reviewer = choices.find((c) => c.id === binding.librarian);
            if (
              !model ||
              !reviewer ||
              this.active ||
              !duty.canStart?.() ||
              getOniStore(db).duty.binding()?.owner !== binding.owner
            )
              throw new Error('值守已改变');
            const task: Task = {
              id: randomUUID(),
              time: Date.now(),
              owner: binding.owner,
              model: model.label,requestModel:model.requestModel,
              librarian: reviewer.label,
              screener: this.platform?.state()?.screener,
              prompt,
              control: duty.phase !== 'inspect',
              scripts: false,
              messageSession: duty.guard.session,
              duty,
              reviews: [],
              phase: 'running',
              text: '',
              events: [],
            };
            await this.launch(task, model.id, reviewer.id);
            return { phase: task.phase, text: task.text };
          },
        },
      );
      this.duty.start();
    }
    if (transport.memoryContext) {
      const game = {
        memoryContext: transport.memoryContext.bind(transport),
        call: transport.call.bind(transport),
        training: transport.training?.bind(transport),
      };
      this.timer = setInterval(() => {
        try {
          const db = getOniStore().memory;
          if (!this.worker && !db.pendingVerifications().length) return;
          this.worker ??= new VerificationWorker(db, (this.shared ??= new PublishedDocuments()), game);
          void this.worker.tick().catch((error) => console.warn('缺氧验收失败', error.name));
        } catch (error) {
          console.warn('缺氧验收尚未就绪', error instanceof Error ? error.name : '');
        }
      }, settings.pollMs);
      this.timer.unref();
    }
  }

  /** 等待玩家私聊时保留学习会话，但不占用模型执行槽。 */
  private waitingForAnswer() {
    const state=this.platform?.state();
    return state?.mode==='training' && getOniStore().lessons.learning(state.saveId)?.reflection?.phase==='waiting';
  }

  /** 仅在同一游戏、原存档、训练双方在线时由平台心跳继续。 */
  private study(binding:Listener,session:string,saveId:string) {
    if(this.active || binding.owner!==SHARED_SCOPE)return;
    const store=getOniStore().lessons;
    const item=store.learning(saveId,binding.owner);
    if(!item?.reflection || item.reflection.phase==='running')return;
    const ref=item.reflection;
    const answers=ref.questionId?store.answers(saveId,ref.questionId):[];
    if(ref.phase==='waiting' && !answers.length)return;
    const sheet=answers.map(row=>this.studySheets.get(row.id)).findLast(Boolean);
    for(const answer of answers) {
      this.platform!.consumed(answer.id);
      this.studySheets.delete(answer.id);
    }
    const id=randomUUID();
    ref.phase='running';
    ref.runId=id;
    delete ref.questionId;
    delete ref.note;
    if(answers.length)ref.turns.push('玩家 · '+answers.map(row=>row.text).join('\n'));
    store.write(item);
    const task:Task={id,owner:binding.owner,time:Date.now(),prompt:reflectionPrompt(item),
      reflectionId:item.id,theoryLesson:item.type==='theory',channel:'player-ai',messageSession:session,teaching:true,
      messageId:answers.at(-1)?.id,thread:new BlueprintThread(session,sheet),control:false,scripts:false,
      model:binding.model,librarian:binding.librarian,screener:binding.screener,phase:'running',text:'',reviews:[],events:[]};
    void this.launch(task,binding.model,binding.librarian);
  }

  /** 决策和信道消息同时落盘，崩溃或取消后不自动重试模型提交。 */
  private finishStudy(task:Task) {
    const store=getOniStore().lessons;
    const item=store.current(task.reflectionId);
    const ref=item?.reflection;
    if(!item||!ref||ref.phase!=='running'||ref.runId!==task.id)return;
    const decision=task.decision;
    if(!decision || task.phase!=='done') {
      ref.phase='paused';
      ref.note=task.phase==='done'?'未收到文档草稿、提问或结束决定，请继续整理。':task.text;
      store.write(item);
      return;
    }
    const message=reflectionMessage(item,decision);
    if(decision.op==='draft') {
      ref.phase='draft';
      ref.draft=decision.draft;
      delete ref.revisionRequest;
      ref.note=message.text;
    } else if(decision.op==='ask') {
      ref.phase='waiting';
      ref.questionId=message.id;
      ref.turns.push('助手 · '+decision.question);
    } else {
      ref.phase='done';
      delete ref.draft;
      delete ref.revisionRequest;
      ref.note=message.text;
    }
    task.answerIds=[message.id];
    store.write(item,message);
    if(decision.op==='ask')this.speech?.enqueue(item.saveId,'player-ai',decision.question,message.id,id=>task.speechId=id);
    void this.platform?.publish(item.saveId,message);
  }

  /** 私聊委托只在本轮生效。区域提问、讲解和显式只读请求不能触发游戏操作。 */
  private privateChatControl(channel:string,text:string,defer:boolean){
    return channel==='player-ai' && !!this.transport.assist && !defer && !mapQuestion(text) &&
      !readOnlyGoal(text) && !/先别动|(?:不要|先不|暂不|别)(?:直接|实际)?(?:动手|改动|修改|调整|操作)|只(?:给|提)(?:建议|方案)/.test(text);
  }

  /** 新消息复用互斥任务槽，只给当前信道上下文，不继承上一轮操作权限。 */
  private wake(binding:Listener,session:string,row:ChannelMessage) {
    if(this.active) return false;
    const state=this.platform?.state();
    if(!state?.online||state.session!==session||!state.ai||
      binding.owner!==SHARED_SCOPE) return false;
    const channel=row.channel??'player-ai';
    if(soloTraining(state) && !trainingChannel(channel))return false;
    if(channel==='player-dev'||channel==='dispatch') return false;
    const defer=this.deferring(binding.owner,state.saveId);
    const advice=!defer && state.mode!=='training' && channel==='player-ai' && playerChat(row) && !!supplyQuestion(row.text);
    const direct=!advice && ENABLED_MODE.safeParse(state.mode).success && playerChat(row) &&
      this.privateChatControl(channel,row.text,defer);
    const task:Task={id:randomUUID(),owner:binding.owner,time:Date.now(),prompt:row.text,
      developerMessage: row.sender === 'developer',
      advice,publishReply:advice || directTrainingChat(state) || (state.mode==='training' && direct) || playerChat(row) && (requestsKnowledge(row.text) || knowledgeReply(row.text)),
      channel,training:false,teaching:state.mode==='training',deferReport:defer,incoming:true,messageId:row.id,messageSession:session,
      thread:new BlueprintThread(session),control:direct,scripts:false,
      model:binding.model,librarian:binding.librarian,screener:binding.screener,phase:'running',text:'',reviews:[],events:[]};
    void this.launch(task,binding.model,binding.librarian);
    return true;
  }

  /** 讲解和追问阶段不能绕过结课整理直接提交知识。 */
  private deferring(owner:number,saveId:string) {
    const store=getOniStore().lessons;
    const current=store.current();
    return (current?.owner===owner && current.saveId===saveId)||!!store.learning(saveId,owner);
  }

  /** 来自游戏私聊或取消按钮的中止，不追溯执行历史指令。 */
  private stopLesson(saveId?:string,id?:string) {
    const item=getOniStore().lessons.current();
    if(item && (id?item.id===id:item.saveId===saveId))
      this.recordAssessment(item,{id:item.id,revision:item.revision,op:'abort',text:'玩家已中止任务。',control:false,scripts:false});
  }

  /** 先持久化再发送。中止只取消对应轮次，不影响并行的普通讨论或其他任务。 */
  private recordAssessment(item:Lesson,input:Assessment,runId?:string) {
    const row=lessonMessage(item,input);
    const next={...item,feedback:input.text||item.feedback};
    if(input.op==='approve') {
      next.phase='approved';
      const discussion=getOniStore().channels.lessonDiscussion(item.saveId,item.created,soloTraining(this.platform!.state()));
      next.reflection={phase:'queued',turns:[],context:[...discussion,item.feedback,input.text].filter(Boolean).join('\n')};
    }
    if(input.op==='abort')next.phase='aborted';
    if(runId) {
      if(item.phase==='review' && item.result) {
        const prior=['第 '+item.rounds+' 轮',item.result,'玩家反馈',item.feedback,input.text].filter(Boolean).join('\n');
        next.priorRounds=[...(item.priorRounds??[]),prior];
      }
      next.phase='running';next.runId=runId;next.rounds++;
    }
    getOniStore().lessons.write(next,row);
    if(input.op==='abort' && this.active?.task.lessonId===item.id) {
      this.active.task.interruption='玩家已中止任务，已发出的订单保留。';
      this.active.cancel.abort();
    }
    if(['approve','abort'].includes(input.op) && this.active?.task.logLessonId!==item.id)
      this.archiveLesson(next);
    void this.platform?.publish(item.saveId,row);
    return row;
  }

  /** 自动归档失败时保留源文件与索引，允许管理员重试下载。 */
  private archiveLesson(item:Lesson) {
    void this.archives.save(getOniStore().lessons,item).catch(()=>{
      this.archiveErrors.add(item.id);
    });
  }
  private readonly archiveErrors=new Set<string>();

  /** 玩家评价不调用模型。只有显式开始或退回才创建新会话，按原任务号汇报。 */
  private async assess(owner:number,input:Assessment) {
    const retry=input.op==='retry';
    const documentAction=input.op==='publishDocument'||input.op==='reviseDocument';
    if(retry || documentAction) await this.platform?.poll();
    const models=retry?await this.models.listModels():[];
    const p=this.platform?.state();
    const item=getOniStore().lessons.current(input.id);
    if(!p || !item || item.owner!==owner || item.saveId!==p.saveId)return reply(404,{error:'找不到本档训练任务。'});
    if(input.developerAction && (!item.developer || soloTraining(p)))return reply(409,{error:'本次训练没有开发者参与。'});
    if(item.revision!==input.revision)return reply(409,{error:'任务有更新，请核对最新状态后重试。'});
    if(documentAction) {
      const ref=item.reflection;
      if(item.phase!=='approved'||ref?.phase!=='draft'||!ref.draft||p.mode!=='training'||!p.online||
          !p.session||p.session!==input.session||this.active)
        return reply(409,{error:'请在原档训练模式下核对当前草稿，等待本轮结束后再操作。'});
      if(input.op==='reviseDocument') {
        ref.phase='queued';
        ref.revisionRequest=input.text;
        ref.note='已退回，等待按玩家意见修订全文。';
      } else {
        try {
          ref.documentId=publishTrainingDocument(ref.draft,this.documents).id;
        } catch(error) {
          return reply(409,{error:error instanceof Error && !('code' in error)?error.message:'文档未写入，请核对文档库。'});
        }
        ref.phase='done';
        ref.note='《'+ref.draft.title+'》已按玩家确认的全文写入文档库。';
        delete ref.draft;
      }
      getOniStore().lessons.write(item);
      return reply(200,{id:item.id,documentId:ref.documentId});
    }
    if(input.op==='resumeStudy'||input.op==='stopStudy') {
      const ref=item.reflection;
      if(!ref || ref.phase==='done' || ref.phase==='running' || (input.op==='resumeStudy' && ref.phase!=='paused'))
        return reply(409,{error:'学习阶段已变化，请刷新。'});
      ref.phase=input.op==='resumeStudy'?'queued':'done';
      ref.note=ref.phase==='done'?'玩家已停止整理，未写入文档库。':undefined;
      if(ref.phase==='done') {delete ref.draft;delete ref.revisionRequest;}
      getOniStore().lessons.write(item);
      return reply(200,{id:item.id});
    }
    if((input.op==='approve' && item.phase!=='review') ||
       (retry && !['waiting','review'].includes(item.phase)) ||
       (input.op==='abort' && ['approved','aborted'].includes(item.phase)))
      return reply(409,{error:'当前阶段不允许此操作，仍可单独发送评价。'});
    if(!retry) {
      this.recordAssessment(item,input);
      return reply(200,{id:item.id});
    }
    if(this.active || p.mode!=='training' || !p.online || !p.session || p.session!==input.session)
      return reply(409,{error:'请等待会话结束，并确认原存档处于训练模式。'});
    if(!p.ai||p.model!==input.model)return reply(409,{error:TRAINING_ERROR});
    if((!soloTraining(p)&&!p.developer)||soloTraining(p)===!!item.developer)return reply(409,{error:TRAINING_DEVELOPER_ERROR});
    if(p.newGame && (input.scripts||input.librarian!==p.librarian))return reply(409,{error:'请核对开局设置和管理员。'});
    const control=p.newGame || (input.control??(item.type==='practice'));
    if(input.maxCalls&&!p.newGame)return reply(400,{error:'选人次数上限只适用于开局。'});
    if(!p.newGame && item.type==='theory' && (input.control||input.scripts))return reply(400,{error:'理论问答只允许只读操作。'});
    const model=models.find(m=>m.id===input.model);
    const reviewer=models.find(m=>m.id===(input.librarian??input.model));
    if(!model||!reviewer)return reply(409,{error:'请重新核对模型选择。'});
    const discussion=getOniStore().channels.lessonDiscussion(item.saveId,item.created,soloTraining(p));
    const attachment=this.history.get(owner)?.find(t=>t.time>=item.created && t.thread?.session===p.session &&
      t.thread?.input && (t.channel==='player-ai'||t.channel==='group'))?.thread?.input;
    const id=randomUUID();
    const row=this.recordAssessment(item,input,id);
    const task:Task={id,owner,time:Date.now(),prompt:lessonPrompt(item,input.text),
      developer:item.developer,training:true,lessonId:item.id,channel:'dispatch',messageId:row.id,
      messageSession:p.session,maxCalls:input.maxCalls,timeoutSeconds:input.timeoutSeconds,recent:JSON.stringify({discussion,lastResult:item.result,feedback:item.feedback}),
      thread:new BlueprintThread(p.session,attachment),control,scripts:input.scripts,
      model:model.label,requestModel:model.requestModel,librarian:reviewer.label,screener:p.screener,reviews:[],phase:'running',text:'',events:[]};
    void this.launch(task,model.id,reviewer.id);
    return reply(202,{id,lessonId:item.id});
  }

  /** 停机时关闭模型会话并等待工具退出。 */
  async stop() {
    clearInterval(this.timer);
    await this.platform?.stop();
    await this.duty?.shutdown();
    this.active?.cancel.abort();
    await this.active?.done;
    await this.speech?.drain();
    await this.reviews.drain();
    await this.archives.drain();
    await this.worker?.drain();
  }

  /** 手动与自动任务共用互斥槽、日志和模型用量统计。 */
  private launch(task: Task, model: string, librarian: string) {
    if (this.active) throw new Error('已有任务');
    if(this.platform && (task.lessonId || task.teaching) && !task.reflectionId) {
      const store=getOniStore().lessons;
      const lesson=store.current(task.lessonId);
      if(lesson && lesson.owner===task.owner && lesson.saveId===this.platform.state()?.saveId) {
        store.registerRun(lesson,task.id);
        task.logLessonId=lesson.id;
      }
    }
    const tasks = this.history.get(task.owner) ?? [];
    tasks.unshift(task);
    tasks.length = Math.min(tasks.length, ONI_API.maxHistory);
    this.history.set(task.owner, tasks);
    const cancel = new AbortController();
    if(task.messageId) this.platform?.consumed(task.messageId);
    const lobby=this.platform?.opening(task.owner,task.messageSession);
    const done = this.perform(task, model, librarian, cancel).finally(()=>{
      if(lobby)lobby.running=undefined;
      if(this.active?.task===task)this.active=undefined;
      if(task.reflectionId)this.finishStudy(task);
      if(task.lessonId)getOniStore().lessons.finish(task.lessonId,task.id,task.text);
      if(task.logLessonId) {
        const item=getOniStore().lessons.current(task.logLessonId);
        if(item && ['approved','aborted'].includes(item.phase))this.archiveLesson(item);
      }
    });
    if(lobby)lobby.running=done;
    this.active = { task, cancel, done };
    return done;
  }

  /** 直接对话先在本档持久化，游戏界面通过平台心跳同步，无需模型发信。 */
  private appendDirect(saveId:string,taskId:string,sender:'player'|'assistant',text:string) {
    const rows:ChannelMessage[]=messageParts(text).map(part=>({
      id:randomUUID().replaceAll('-',''),utc:new Date().toISOString(),source:'external',
      sender,channel:'player-ai',kind:'chat',taskId,text:part,
    }));
    getOniStore().channels.ingest(saveId,rows);
    for(const row of rows)void this.platform!.publish(saveId,row);
    return rows.map(row=>row.id);
  }

  /** 在请求结束后继续处理；关闭或刷新浏览器不打断已提交任务。 */
  private async perform(task: Task, modelId: string, reviewerId: string, cancel: AbortController) {
    const lobby=this.platform?.opening(task.owner,task.messageSession);
    const dispatched=task.channel==='dispatch';
    const platformState=this.platform?.state();
    const solo=soloTraining(platformState);
    const directChat=directTrainingChat(platformState) && task.channel==='player-ai' &&
      platformState?.session===task.messageSession && !task.reflectionId;
    if(directChat)task.publishReply=true;
    // 只使用服务器已核对的存档。读档连接号变化不改变长期会话的归属。
    let saveId=task.verifiedSaveId??(platformState?.session && platformState.session===task.messageSession ? platformState.saveId : undefined);
    const rollbackTask = !task.teaching && !lobby && !task.reflectionId && !dispatched && !task.duty && task.control && playerRollback(task.prompt);
    const duration=TIMEOUT_MS + (rollbackTask ? 90_000 : lobby ? (task.maxCalls??DEFAULT_CALLS)*(task.timeoutSeconds??DEFAULT_SECONDS)*SECOND_MS : 0);
    const signal = AbortSignal.any([cancel.signal,AbortSignal.timeout(duration)]);
    const usage = new OniUsage();
    const settings={...this.teamSettings};
    const team:TeamBinding|undefined=settings.mode==='off'?undefined:{
      settings,deadline:Date.now()+duration-25_000,runtime:()=>this.models.createRuntime(settings.model),
    };
    const journal = new OniJournal(task.id, this.transport, this.journalRoot,solo);
    const count=taskStatistics(this.journalRoot,task.id);
    const baseline = new TaskBaseline(journal);
    const assistantRuntime=async()=>{
      const runtime=await this.models.createRuntime(modelId);
      if(runtime.bindContext){
        const configured=getOniStore().channels.contextLimit(task.owner,modelId);
        const maximum=runtime.contextMax;
        task.context={phase:'running',threshold:configured===undefined||!maximum?configured:Math.min(configured,maximum),
          defaultThreshold:configured===undefined?maximum:undefined};
      }
      const assistant=saveId && !task.duty && !rollbackTask ? conversationRuntime(runtime,task.context,
        getOniStore().channels,{
          owner:task.owner,model:modelId,saveId,channel:task.channel??'player-ai',
          mode:task.teaching||task.training?'training':platformState?.mode??'assist',solo,
        },task.prompt,task.messageId) : runtime;
      if(task.context)runtime.bindContext?.(task.context);
      return assistant;
    };
    try {
      if(task.incoming || task.reflectionId) {
        const options=await this.models.listModels();
        const ai=options.find(item=>item.id===modelId), review=options.find(item=>item.id===reviewerId);
        if(!ai||!review) throw Error('助手连接已失效');
        task.model=ai.label;
        task.requestModel=ai.requestModel;
        task.librarian=review.label;
      }
      await journal.write({
        kind: 'user',
        ...(team && {teamSettings:settings}),
        lessonId:task.logLessonId??task.lessonId,reflectionId:task.reflectionId,
        ...(task.logLessonId && {recent:task.recent,attachment:task.thread?.input}),
        channel: task.channel, developer: task.developer, training: task.training,
        text: task.prompt,
        messageId: task.messageId,
        owner: task.owner,
        model: task.model,
        librarian: task.librarian,
        control: task.control,
        scripts: task.scripts,
        automation: task.duty?.phase,
        sourceEvents: task.duty?.incidents.map((i) => i.id),
        goalId: task.duty?.goalId,
      });
      if(lobby){
        await lobby.check();
        // 按本轮候选界面的 DSS 状态注册工具，不能依赖上一次心跳。
        if(!task.reflectionId)await lobby.read();
        if(directChat&&!task.messageId)task.messageId=lobby.append('player',task.prompt)[0];
        if(dispatched&&!task.messageId)
          task.messageId=lobby.append('player',task.prompt,'dispatch',task.lessonId??task.id)[0];
        task.text=await lobby.answer('玩家',
          assistantRuntime,{
            prompt:task.prompt,signal,usage,calls:task.maxCalls,theoryLesson:task.theoryLesson,timeoutSeconds:task.timeoutSeconds??DEFAULT_SECONDS,defer:!!task.lessonId||task.deferReport,
            toolSettings:this.toolSettings,team,record:entry=>journal.write(entry),
            studyLibrary:task.reflectionId?this.documents:undefined,
            reflect:task.reflectionId?decision=>{task.decision=decision;}:undefined,
            screener:task.screener?()=>this.models.createRuntime(task.screener!):undefined,
            output:text=>{task.text=text;},
            emit:event=>{task.events.push(event);void journal.write(event);},
          });
        signal.throwIfAborted();
        task.phase='done';
        return;
      }
      let guard = task.duty?.guard;
      if (!guard && this.transport.assist && (task.control || task.replyToRange || dispatched)) {
        const state = await this.transport.assist({}, signal).catch(() => undefined);
        if (state) {
          const directTraining=task.teaching && task.control && !dispatched && task.channel==='player-ai';
          if (task.channel && ((dispatched && !['assist','training'].includes(state.mode)) || task.training !== (state.mode==='training' && dispatched) ||
              (task.control && !dispatched && (state.mode==='training')!==!!directTraining))) {
            task.phase='blocked';
            task.text='模式已改变。请确认处于辅助或训练模式，再重新派发。';
            return;
          }
          guard = guardFrom(state);
          if(task.training||directTraining) Object.assign(guard,{training:true,revision:state.revision});
          else if(dispatched) Object.assign(guard,{dispatch:true,revision:state.revision});
        }
        else {
          const status = await this.transport.status(signal);
          task.phase = 'blocked';
          task.text = status.state === 'playing' ? '无法核对游戏控制权限，请更新或重新连接 MOD。' : status.message;
          return;
        }
      }
      if (task.messageSession && guard && task.messageSession !== guard.session) {
        task.phase = 'blocked';
        task.text = '所选读档会话已结束。';
        return;
      }
      // 任务槽已锁定。先确认派单或提问落入同一存档，再允许模型执行。
      if(directChat && saveId && !task.messageId) {
        task.messageId=this.appendDirect(saveId,task.id,'player',task.prompt)[0];
      }
      if (task.channel && task.messageSession && !task.messageId && (dispatched||task.publishReply)) {
        const text = dispatched
          ? '游戏助手（'+(task.control?'已授权本次操作':'只读')+'）\n'+task.prompt+(task.developer?'\n\n开发者\n'+task.developer:'')
          : task.prompt;
        try {
          const sent = await deliver(this.transport,task.messageSession,{sender:'player',channel:task.channel,
            kind:dispatched?'assignment':'chat',taskId:task.lessonId??task.id,text},signal);
          task.messageId=sent.ids[0];
          this.platform?.capture(sent.inbox);
          await journal.write({kind:'published',ids:sent.ids});
        } catch {
          if (signal.aborted) throw signal.reason;
          task.phase='blocked';
          task.text='未确认派单或提问送达，助手没有执行。请核对存档消息。';
          return;
        }
      }
      const result = await runOniTask({
        team,
        toolSettings:this.toolSettings,
        rollback:
          rollbackTask && guard && this.transport.rollback && this.transport.assist
            ? {
                guard,
                request: this.transport.rollback.bind(this.transport),
                assist: this.transport.assist.bind(this.transport),
                call: this.transport.call.bind(this.transport),
                resume: () => journal.resume(),
              }
            : undefined,
        duty: task.duty,
        draftDirectory: join(this.journalRoot,'drafts'),
        openMemory: async () => {
          const game = this.transport;
          if (!game.memoryContext || !game.training) return;
          const context = await game.memoryContext(signal).catch(() => undefined);
          if(context?.saveId && context.session===task.messageSession)saveId=context.saveId;
          await baseline.begin(context);
          if (context && !task.duty && !task.thread)
            task.thread = new BlueprintThread(context.session);
          if (task.messageSession && task.messageSession !== context?.session) {
            task.events.push({ kind: 'error', time: Date.now(), title: '所选玩家消息的读档会话已结束。' });
            throw new Error('存档已切换');
          }
          try {
            if (!context) throw new Error('无法读取记忆范围');
            const scope = { ...context, owner: task.owner };
            const shelf = new MemoryShelf(
              scope,
              (this.shared ??= new PublishedDocuments()),
              getOniStore().memory,
              task.id,
              task.librarian,
            );
            task.memory = new TaskMemory(
              shelf,
              this.reviews,
              async () => baseline.runtime('librarian', await this.models.createRuntime(reviewerId)),
              { memoryContext: game.memoryContext.bind(game), training: game.training.bind(game) },
              task.prompt,
              task.scripts,
              async (entry) => {
                if ('kind' in entry && entry.kind === 'librarian') {
                  const { text, usage, decision, delivered } = entry as Record<string, unknown>;
                  task.reviews.push({ time: Date.now(), text, usage, decision, delivered });
                }
                await journal.write(entry);
              },
              (title, knowledgeId) => task.events.push({ kind: 'step', time: Date.now(), title, knowledgeId }),
              task.requestModel,
              !task.duty && !task.teaching && !task.reflectionId && !task.developerMessage && !task.lessonId,
            );
            return task.memory;
          } catch {
            task.events.push({
              kind: 'error',
              time: Date.now(),
              title: '未能打开记忆库，无法确认条目启用状态，本轮仅查通用文档，不使用存档知识或脚本。',
            });
          }
        },
        playerNickname: '玩家',
        prompt: task.prompt,
        deferReport:!!task.lessonId||task.deferReport,
        studyLibrary:task.reflectionId?this.documents:undefined,
        searchLimit:this.platform?.state()?.searchLimit,
        preferSearch:this.platform?.state()?.preferSearch,
        onReflection:task.reflectionId?decision=>{task.decision=decision;}:undefined,
        onSent:this.speech && saveId ? (id,channel,text)=>{
          this.speech?.enqueue(saveId!,channel,text,id);
        } : undefined,
        communication: task.channel && task.messageSession ? {channel:task.channel,solo,direct:directChat || task.advice,
          session:task.messageSession, taskId:task.reflectionId??task.lessonId??task.id, teaching:task.teaching, training:!!task.training,incoming:task.incoming && !task.publishReply} : undefined,
        discussionBlueprint: task.thread?.input,
        onBlueprint: task.duty ? undefined : (sheet) => {
          if (!task.thread) throw new Error('无法确认讨论会话');
          task.thread.present(sheet);
          if(task.logLessonId)void journal.write({kind:'blueprint',sheet});
        },
        historyStore:saveId?{store:getOniStore().channels,saveId}:undefined,
        recentChat: task.recent,
        control: task.control,
        usage,
        transport: scopedTransport(this.transport, guard, task.duty),
        signal,
        runtime: async () => {
          await journal.watch();
          signal.throwIfAborted();
          return baseline.runtime('assistant', await assistantRuntime());
        },
        screener: task.screener ? () => this.models.createRuntime(task.screener!) : undefined,
        searchConfig: searchSettings(),
        record: async (entry) => {
          await journal.write(entry);
          await count(saveId||task.duty?.guard?.saveId||undefined,entry);
          // 已批准的固定批次不再打开模型或记忆库。
          if (
            task.duty?.phase === 'approved' &&
            'kind' in entry &&
            entry.kind === 'status' &&
            this.transport.memoryContext
          )
            await baseline.begin(await this.transport.memoryContext(signal).catch(() => undefined));
        },
        playerUpdates: async () => {
          if(task.reflectionId||directChat)return [];
          const updates=(await journal.playerUpdates()).filter(row=>!solo || trainingChannel((row as ChannelMessage).channel));
          const rows=task.channel && !dispatched?updates.filter(row=>((row as ChannelMessage).channel??'player-ai')===task.channel):updates;
          for(const row of rows) this.platform?.consumed((row as ChannelMessage).id);
          return rows;
        },
        emit: (event) => {
          task.events.push(event);
          if (event.kind === 'step' || event.kind === 'error') void journal.write({ kind: 'event', event });
        },
      });
      task.phase = result.blocked ? 'blocked' : 'done';
      task.text = result.text;
      if (task.replyToRange && !result.blocked && !task.text.endsWith(mapQuestion(task.prompt) ?? '')) {
        task.phase='blocked';
        task.text='未确认原区域引用，已停止自动回信。';
      }
    } catch (error) {
      task.phase = cancel.signal.aborted ? 'cancelled' : 'failed';
      const schemaRejected = !cancel.signal.aborted && !signal.aborted && isStructuredOutputContractError(error);
      if (schemaRejected) await journal.write({kind:'model-error',code:'invalid_json_schema',param:'text.format.schema'});
      task.text =
        (cancel.signal.aborted
          ? (task.interruption ?? '已停止任务。')
          : signal.aborted
            ? '任务已超时。'
            : schemaRejected
              ? 'Codex 拒绝了助手的工具参数格式。请检查助手版本，若问题持续请提供任务编号。'
              : '任务失败，请检查模型连接、额度或工具回执。') +
        (task.control ? '已提交给游戏的操作不会撤销，请核对游戏状态。' : '');
    } finally {
      // 取消、超时也要汇报。发送时独立限时并绑定最初会话，绝不转投新档。
      if(task.context)task.context.phase='closed';
      task.usage=usage.snapshot();
      if (task.channel && task.messageSession && task.messageId && (dispatched||task.publishReply)) {
        try {
          const {input,output,cached,elapsedMs}=task.usage;
          const head=task.training&&task.phase==='done'?'本轮已结束，等待玩家评价':ONI_PHASE[task.phase];
          const metrics='耗时 '+(elapsedMs/1000).toFixed(1)+' 秒 · Tokens 输入 '+(input??'未知')+
            '（含缓存 '+(cached??'未知')+'） · 输出 '+(output??'未知')+
            (dispatched?' · 搜索调用 '+task.usage.searchCalls+' 次':'')+
            (task.usage.jobs?.length?' · 子助手 '+task.usage.jobs.length+' 项，另计输入/输出 '+
              task.usage.jobs.map(j=>(j.input??'未知')+'/'+(j.output??'未知')).join('、'):'');
          const text=dispatched ? '【'+head+'】'+task.text+'\n'+metrics :
            task.phase!=='done'?'【'+head+'】'+task.text:task.text;
          if(lobby){
            if(this.platform?.opening(task.owner,task.messageSession)!==lobby)throw Error('开局会话已结束');
            task.answerIds=lobby.append('assistant',text,dispatched?'dispatch':'player-ai',dispatched?task.lessonId??task.id:undefined);
          }else if(directChat && saveId){
            task.answerIds=this.appendDirect(saveId,task.id,'assistant',text);
          }else{
            const result=await deliver(this.transport,task.messageSession,{channel:task.channel,sender:'assistant',
              taskId:task.lessonId??task.id,kind:dispatched?'report':'chat',text},AbortSignal.timeout(12_000));
            task.answerIds=result.ids;
            this.platform?.capture(result.inbox);
          }
          await journal.write({kind:'reported',ids:task.answerIds});
        } catch {
          const title='未确认回复送达原存档，请查看执行记录，不要重复执行。';
          task.events.push({kind:'error',time:Date.now(),title});
          await journal.write({kind:'delivery-failed',title});
          // 投递失败单独显示，不改写模型原文或执行结果。
        }
      }
      // 只朗读面向玩家的最终正文。自动收件的内部结论与显式发信分开处理。
      if(task.phase==='done' && saveId && !task.reflectionId && !task.duty && (!task.incoming || task.publishReply))
        this.speech?.enqueue(saveId,task.channel??'player-ai',task.text,task.answerIds?.at(-1),id=>task.speechId=id);
      task.replied = Date.now();
      if(!lobby)await baseline.finish(this.transport, signal);
      await journal.finish({ kind: 'assistant', usage: task.usage, text: task.text, phase: task.phase });
      if (journal.failed) task.events.push({ kind: 'error', time: Date.now(), title: '本地日志写入失败' });
    }
  }

  /** 损坏的共享条目不能使玩家失去中止入口。 */
  private managedDocumentCount() {
    if(!this.transport.memoryContext)return;
    try {
      return this.documents.list().filter(doc=>doc.managed && !doc.archived).length;
    } catch { return null; }
  }

  /** 返回共享记录的摘要及当前选中项的详情。 */
  private snapshot(owner: number, selected: string | null) {
    const tasks = this.history.get(owner) ?? [];
    const task = tasks.find((item) => item.id === selected) ?? tasks[0];
    const history = tasks.map(({ id, time, prompt, phase, lessonId, channel }) => ({ id, time, prompt: prompt.slice(0, 80), phase, lessonId, dispatched:channel==='dispatch' }));
    return {
      busy: !!this.active,
      waitingForAnswer:!!this.waitingForAnswer(),
      history,
      task: task
        ? {
            id: task.id,
            time: task.time,
            prompt: task.prompt,
            control: task.control,
            reflectionId:task.reflectionId,
            channel:task.channel, training:task.training, lessonId:task.lessonId, developer:task.developer,
            automation: task.duty?.phase,
            model: task.model,
            librarian: task.librarian,
            phase: task.phase,
            usage: task.usage, context:task.context,
            text: task.text,
            speechId:task.speechId,
            events: task.events,
            reviews: task.reviews,
            pending: task.memory?.pending ?? 0,
            journalReady: this.active?.task !== task && !task.memory?.pending,
          }
        : null,
    };
  }

  /** 仅提供给本机玩家，拒绝非环回与跨站请求。 */
  async handle(request: IncomingMessage, url: URL): Promise<HTTPResponse> {
    if(!isLoopback(request.socket.remoteAddress))return reply(403,{error:'缺氧助手仅允许本机访问。'});
    const { origin, host, 'sec-fetch-site': site, 'content-type': type } = request.headers;
    if (site === 'cross-site' || (origin && URL.parse(origin)?.host !== host))
      return reply(403, { error: '请从本站发起请求。' });
    const owner=SHARED_SCOPE;

    const path = url.pathname.slice(ONI_API.root.length);
    if(path===ONI_API.stockMonitor){
      if(request.method!=='POST')return reply(405,{error:'请通过看板设置监控。'});
      if(url.search || type?.split(';')[0]!=='application/json')return reply(415,{error:'请使用 JSON 提交设置。'});
      const result=await this.dashboard.change(await readBody(request,4096).catch(()=>null));
      return reply(result.status,result.body);
    }
    if(path===ONI_API.dashboard){
      if(request.method!=='GET')return reply(405,{error:'看板只允许读取。'});
      const result=await this.dashboard.read(url.searchParams);
      return reply(result.status,result.body);
    }
    if(path===ONI_API.speech && this.speech) {
      if(request.method==='GET')return reply(200,this.speech.options());
      if(request.method!=='POST'||type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=SPEECH_CHANGE.safeParse(await readBody(request).catch(()=>null));
      if(!input.success)return reply(400,{error:'请检查语音服务商、模型 ID、音色和示例文字。'});
      try {return reply(200,await this.speech.change(input.data));}
      catch {return reply(502,{error:'语音服务不可用，请检查系统密钥、模型 ID、音色和服务额度。'});}
    }
    if(path===ONI_API.audio && request.method==='POST') {
      if(type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=z.strictObject({id:z.uuid()}).safeParse(await readBody(request).catch(()=>null));
      if(!input.success)return reply(400,{error:'请检查录音编号。'});
      const state=this.platform?.state();
      const parts=state && this.speech?.enabled
        ?getOniStore().channels.claimSpeech(state.saveId,input.data.id,soloTraining(state)):[];
      return reply(200,{parts});
    }
    if(path===ONI_API.audio && request.method==='GET') {
      const state=this.platform?.state();
      const id=z.uuid().safeParse(url.searchParams.get('id'));
      const parts=state && id.success && getOniStore().channels.speechAudio(state.saveId,id.data,soloTraining(state));
      return parts?reply(200,{parts}):reply(404,{error:'本档没有这条录音。'});
    }
    if (path===ONI_API.team) {
      if(request.method==='GET')return reply(200,{team:this.teamSettings});
      if(request.method!=='POST'||type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=TEAM_SETTINGS.safeParse(await readBody(request,2048).catch(()=>null));
      if(!input.success)return reply(400,{error:'请选择分工模式、模型与任务上限。同时进行的项数不能超过每轮上限。'});
      if(input.data.model && !(await this.models.listModels()).some(m=>m.id===input.data.model))
        return reply(400,{error:'子助手模型已失效，请刷新并重新选择。'});
      if(this.platform)agentSettings().save(TEAM_SETTING,input.data);
      this.teamSettings=input.data;
      return reply(200,{team:this.teamSettings});
    }
    if (path===ONI_API.tools && request.method==='POST') {
      if(type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=TOOL_SETTINGS.safeParse(await readBody(request).catch(()=>null));
      if(!input.success)return reply(400,{error:'请检查助手工具设置。'});
      if(this.platform)agentSettings().save(TOOL_SETTING,input.data);
      this.toolSettings=input.data;
      return reply(200,{toolSettings:this.toolSettings});
    }
    if (path===ONI_API.setup && request.method==='POST') {
      if(type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=SETUP_REQUEST.safeParse(await readBody(request).catch(()=>null));
      if(!input.success||!this.platform)return reply(400,{error:'请检查开局设置。'});
      try {
        if('searchLimit' in input.data && (input.data.searchLimit??0)>searchSettings().maxCalls)
          return reply(400,{error:'超过全局搜索次数上限，请先在搜索管理中调整。'});
        await this.platform.setup(owner,input.data);
        return reply(200,{ok:true});
      } catch(error) {
        if(error instanceof ClusterApplyError)return reply(409,{error:error.message});
        return reply(409,{error:error instanceof Error && /^[一-龥，。]+$/.test(error.message)
          ? error.message : '请确认新版 MOD 已启动，且处于主菜单或新游戏设置界面。'});
      }
    }
    if (path===ONI_API.platform && request.method==='POST') {
      if(type?.split(';')[0]!=='application/json')return reply(415,{error:'请发送 JSON 请求。'});
      const input=PLATFORM_CHANGE.safeParse(await readBody(request).catch(()=>null));
      if(!input.success)return reply(400,{error:'请确认档位、模式和模型。'});
      if(!this.platform)return reply(409,{error:'当前连接不支持平台同步。'});
      try {
        if('searchLimit' in input.data && Number(input.data.searchLimit)>searchSettings().maxCalls)
          return reply(400,{error:'超过全局搜索次数上限，请先在搜索管理中调整。'});
        await this.platform.change(owner,input.data);
        return reply(200,this.platform.state()!);
      } catch(error) {
        return reply(409,{error:error instanceof Error && /^[一-龥，。]+$/.test(error.message)
          ? error.message : '同步失败，请核对档位与连接。'});
      }
    }
    if (request.method === 'GET' && path === ONI_API.draftUsage) {
      try {
        const usage = await draftUsage(join(this.journalRoot, 'drafts'));
        return reply(200, usage);
      } catch {
        return reply(500, { error: '无法统计规划文件，请检查目录权限。' });
      }
    }
    if (request.method === 'GET' && path === ONI_API.attachment) {
      const blueprintId=url.searchParams.get('library');
      if (blueprintId!==null) {
        const sheet=await libraryBlueprint(blueprintId).catch(()=>undefined);
        return sheet ? reply(200,sheet) : reply(404,{error:'未找到可用的内置蓝图。'});
      }
      if (url.searchParams.get('sample') === 'electrolyzer_open') {
        const sample = await exampleSheet().catch(() => undefined);
        return sample ? reply(200, sample) : reply(404, { error: '示例蓝图不可用。' });
      }
      const context = await this.transport.memoryContext?.().catch(() => undefined);
      const task = this.history.get(owner)?.find(row => row.id === url.searchParams.get('task'));
      const index = url.searchParams.get('index') ?? '';
      const sheet = context && task?.thread?.session === context.session && /^\d$/.test(index)
        ? task.thread.get(Number(index)) : undefined;
      return sheet ? reply(200, sheet) : reply(404, { error: '该蓝图已失效或不属于当前会话。' });
    }
    if (request.method === 'POST' && path === ONI_API.models) {
      if (type?.split(';')[0] !== 'application/json') return reply(415, { error: '请发送 JSON 请求。' });
      const selected = MODEL_SELECTION.safeParse(await readBody(request, 2048).catch(() => null));
      if (!selected.success) return reply(400, { error: '请选择有效的模型。' });
      const available = new Set((await this.models.listModels()).map(item => item.id));
      if (Object.values(selected.data).some(id => id && !available.has(id))) return reply(400, { error: '模型已失效，请刷新。' });
      agentSettings().save(MODEL_SETTING, selected.data);
      return reply(200, { ok: true });
    }
    if (request.method === 'GET' && path === ONI_API.models)
      return reply(200, { selection: agentSettings().read(MODEL_SETTING), models: (await this.models.listModels()).map(model=>model.codex?
        {...model,threshold:getOniStore().channels.contextLimit(owner,model.id)}:model) });
    // 文档管理只对本地管理员开放，不依赖游戏、存档、模型或审核队列。
    if (path === ONI_API.documents) {
      let input: unknown;
      if (request.method === 'POST') {
        if (type?.split(';')[0] !== 'application/json') return reply(415, {error:'请发送 JSON 请求。'});
        try { input = await readBody(request, DOCUMENT_BODY_LIMIT); }
        catch { return reply(400, {error:'文档请求过大或 JSON 无效。'}); }
      } else if (request.method !== 'GET') return reply(405, {error:'不支持此请求方式。'});
      try {
        const { documents } = this;
        if (request.method === 'POST') return reply(200, documents.change(input));
        const id = url.searchParams.get('id');
        if (id !== null && BUILTIN_ID.test(id)) {
          const chapter = readBuiltin(id);
          const related = await Promise.all(chapter.blueprints.map(async library => {
            const sheet = await libraryBlueprint(library).catch(() => undefined);
            return {library, title: sheet?.notes.title, footprint: sheet && blueprintFootprint(sheet,library), ...blueprintProfile(library)};
          }));
          return reply(200, {...chapter, related});
        }
        if (id !== null) return reply(200, documents.read(id));
        return reply(200, {guide: guideFile(), indexPath: documents.indexPath, entries: documents.list(), handbook:builtinIndex});
      } catch (error) {
        const reason = error instanceof Error && !('code' in error) ? error.message : '请检查文档目录和文件读写权限。';
        return reply(409, {error: reason});
      }
    }
    if (path === ONI_API.library && (request.method === 'POST' || request.method === 'GET')) {
      if (request.method === 'POST' && type?.split(';')[0] !== 'application/json')
        return reply(415, { error: '请发送 JSON 请求。' });
      let body: unknown;
      try {
        if (request.method === 'POST') body = await readBody(request, BODY_LIMIT * 2);
      } catch {
        return reply(400, { error: '请求过大或 JSON 无效' });
      }
      const context = await this.transport.memoryContext?.().catch(() => undefined);
      try {
        const db = getOniStore().memory;
        if (request.method === 'GET' && url.searchParams.has('rejected'))
          return reply(200, rejectedSubmissions(db, owner, url.searchParams.get('before')));
        const scope = { owner, ...(context ?? { saveId: '', session: '', levels: {}, sandbox: false }) };
        const shelf = new MemoryShelf(scope, (this.shared ??= new PublishedDocuments()), db, randomUUID());
        return reply(200, manageLibrary(shelf, db, body, url.searchParams.get('id')));
      } catch (error) {
        if (error instanceof z.ZodError) return reply(400, { error: '请检查条目字段、字数及难度格式' });
        return reply(409, {
          error:
            error instanceof Error && /^[一-龥，。]+$/.test(error.message)
              ? error.message
              : '无法读取或修改条目，请检查存储状态。',
        });
      }
    }
    if (request.method === 'GET' && path === ONI_API.journal) {
      if(url.searchParams.has('archive')||url.searchParams.has('lesson')) {
        const saveId=this.platform?.state()?.saveId;
        if(!saveId)return reply(409,{error:'请先同步训练存档。'});
        const store=getOniStore().lessons;
        if(url.searchParams.has('archive')) {
          const offset=z.coerce.number().int().nonnegative().safeParse(url.searchParams.get('archive'));
          if(!offset.success)return reply(400,{error:'无效页码。'});
          const entries=store.archive(owner,saveId,offset.data).map(item=>({
            id:item.id,created:item.created,prompt:item.prompt.slice(0,80),phase:item.phase,rounds:item.rounds,
            path:store.hasJournal(item.id)?lessonPath(this.journalRoot,item.id):undefined,
            failed:this.archiveErrors.has(item.id),closing:this.active?.task.logLessonId===item.id,
          }));
          return reply(200,{entries,saveId});
        }
        const id=url.searchParams.get('lesson')!;
        const item=z.uuid().safeParse(id).success && store.current(id);
        if(!item||item.owner!==owner||item.saveId!==saveId||!store.hasJournal(id))
          return reply(404,{error:'找不到本档任务日志。'});
        if(!['approved','aborted'].includes(item.phase)||this.active?.task.logLessonId===id)
          return reply(409,{error:'任务日志尚未结束。'});
        try {
          if(this.archiveErrors.has(id))await this.archives.save(store,item);
          const body=await this.archives.read(store,item);
          if(this.platform?.state()?.saveId!==saveId)return reply(403,{error:'本地用户权限或档位已变化。'});
          this.archiveErrors.delete(id);
          return {statusCode:200,body,headers:{'Content-Type':'application/x-ndjson; charset=utf-8',
            'Cache-Control':'no-store','Content-Disposition':'attachment; filename="oni-training-'+id+'.jsonl"'}};
        } catch {return reply(503,{error:'训练日志不可用，请检查本地文件。'});}
      }
      // 只用服务端已登记且属于当前管理员的编号构造路径。
      const task = this.history.get(owner)?.find((item) => item.id === url.searchParams.get('task'));
      if (!task) return reply(404, { error: '找不到任务记录。' });
      if (this.active?.task === task || task.memory?.pending) return reply(409, { error: '任务记录尚未写完。' });
      try {
        const body = await readFile(join(this.journalRoot, task.id + '.jsonl'), 'utf8');
        return {
          statusCode: 200,
          body,
          headers: {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Disposition': 'attachment; filename="oni-' + task.id + '.jsonl"',
          },
        };
      } catch {
        return reply(404, { error: '本地记录不可用。' });
      }
    }
    if (request.method === 'GET' && path === ONI_API.state) {
      const game = await this.transport.status();
      const context =
        game.state === 'playing' ? await this.transport.memoryContext?.().catch(() => undefined) : undefined;
      const platform=this.platform?.state();
      const after=platform && url.searchParams.get('speechSave')===platform.saveId ?
        z.coerce.number().int().nonnegative().safeParse(url.searchParams.get('speechAfter')??undefined).data:undefined;
      return reply(200, {
        speech:this.speech?.status(platform?.saveId,soloTraining(platform),after),
        toolSettings:this.toolSettings,
        searchMaxCalls:this.platform?searchSettings().maxCalls:undefined,
        managedDocumentCount:this.managedDocumentCount(),
        toolStatistics:context?.saveId?await this.statistics.read(context.saveId):undefined,
        pendingReviewCount:this.transport.memoryContext?getOniStore().memory.pendingReviewCount(owner):0,
        platform:this.platform?.state(),
        setupNotice:this.platform?.notice,
        lessons:this.platform?.state()?.saveId ? getOniStore().lessons.recent(owner,this.platform.state()!.saveId).map(item=>({
          ...item,journalAvailable:['approved','aborted'].includes(item.phase) && this.active?.task.logLessonId!==item.id &&
            getOniStore().lessons.hasJournal(item.id),
        })) : [],
        dispatchLocked:!!this.platform && !!getOniStore().lessons.current(),
        game: {
          ...game,
          build: context?.build,
          trainingFeedback: context?.trainingFeedback,
          sandbox: context?.sandbox,
          identified: !!context?.saveId,
          memorySession: context?.session,
        },
        conversation: context ? (this.history.get(owner) ?? [])
          .filter(t => t.thread?.session === context.session && (t.messageSession || t.thread.cards().answers.length))
          .map(t => ({ id: t.id, channel:t.channel, answerIds:t.answerIds, time: t.time, messageId: t.messageId,
            prompt: t.prompt, phase: t.phase, replied: t.replied, text: t.text, ...t.thread!.cards() })) : [],
        duty: this.duty?.snapshot(owner, context?.saveId),
        ...this.snapshot(owner, url.searchParams.get('task')),
      });
    }
    if (path === ONI_API.duty && request.method === 'POST') {
      if (type?.split(';')[0] !== 'application/json') return reply(415, { error: '请发送 JSON 请求。' });
      if (!this.duty) return reply(409, { error: 'MOD 版本尚不支持值守。' });
      try {
        const change = DUTY_REQUEST.parse(await readBody(request));
        const binding=this.platform?.state();
        if (change.op==='start' && binding?.connected && binding.model!==change.model)
          return reply(409,{error:'请使用已连接的助手模型，或先断开连接。'});
        await this.duty.manage(owner, change, () => true);
        return reply(200, { ok: true });
      } catch (error) {
        if (error instanceof z.ZodError) return reply(400, { error: '请检查存档会话、模型和目标字段。' });
        return reply(409, {
          error:
            error instanceof Error && /^[一-龥，。]+$/.test(error.message)
              ? error.message
              : '未能更新值守，请核对权限、存档和 MOD 连接。',
        });
      }
    }
    if (path === ONI_API.training && request.method === 'POST') {
      if (type?.split(';')[0] !== 'application/json') return reply(415, { error: '请发送 JSON 请求。' });
      let settings;
      try {
        settings = z.strictObject({ enabled: z.boolean() }).parse(await readBody(request));
      } catch {
        return reply(400, { error: '无效的反馈设置。' });
      }
      if (!this.transport.training) return reply(409, { error: 'MOD 版本不支持训练反馈。' });
      try {
        return reply(200, await this.transport.training(settings));
      } catch {
        return reply(409, { error: '无法更新训练反馈，请确认已进入存档。' });
      }
    }
    if (path === ONI_API.messages && (request.method === 'GET' || request.method === 'POST')) {
      if (request.method === 'POST' && type?.split(';')[0] !== 'application/json')
        return reply(415, { error: '请发送 JSON 请求。' });
      let body: unknown = {};
      if (request.method === 'POST') {
        try {
          body = await readBody(request);
        } catch {
          return reply(400, { error: '请求过大或 JSON 不合法。' });
        }
      }
      const input = MESSAGE.safeParse(body);
      if (request.method === 'POST' && !input.success) return reply(400, { error: '消息长度应为 1–1000 个字符。' });
      try {
        const platform=this.platform?.state();
        if(request.method==='GET' && platform) {
          const before=url.searchParams.get('before')||undefined;
          if(url.searchParams.get('saveId') && url.searchParams.get('saveId')!==platform.saveId)
            return reply(409,{error:'档位已变化。'});
          const messages=this.platform!.history(platform.saveId,before);
          return reply(200,{...platform,messages:getOniStore().channels.withSpeech(platform.saveId,messages)});
        }
        if(platform?.newGame && input.success){
          if(input.data.channel!=='player-ai')return reply(409,{error:'开局期间仅支持与助手私聊。'});
          const {session,text,maxCalls,timeoutSeconds}=input.data;
          const lobby=this.platform!.opening(owner,session);
          if(!lobby||!platform.online)return reply(409,{error:'请核对开局会话。'});
          await lobby.check();
          if(this.platform!.opening(owner,session)!==lobby||lobby.running||this.active)
            return reply(409,{error:'请核对开局会话，并等待上一条回复完成。'});
          const {model,librarian,screener}=lobby.listener;
          const learning=this.waitingForAnswer();
          const defer=this.deferring(owner,lobby.id);
          const messageId=lobby.append('player',text)[0];
          const id=randomUUID();
          if(learning)this.study(lobby.listener,lobby.id,lobby.id);
          else void this.launch({id,owner,time:Date.now(),prompt:text,messageId,messageSession:lobby.id,
            channel:'player-ai',publishReply:true,teaching:lobby.mode==='training',deferReport:defer,
            control:true,maxCalls,timeoutSeconds,scripts:false,model,librarian,screener,incoming:true,
            phase:'running',text:'',events:[],reviews:[]},model,librarian);
          return reply(200,{...this.platform!.state(),id:this.history.get(owner)?.[0]?.id,messages:this.platform!.history(platform.saveId)});
        }
        if(input.data?.maxCalls||input.data?.timeoutSeconds)return reply(409,{error:'新建会话已结束。'});
        const game = await this.transport.status();
        if (game.state !== 'playing') return reply(409, { error: game.message });
        if(platform && directTrainingChat(platform) && input.success) {
          const context=await this.transport.memoryContext?.();
          if(!context || !platform.ai || platform.session!==context.session || platform.saveId!==context.saveId ||
              (input.data.session && input.data.session!==context.session) || input.data.channel!=='player-ai' ||
              !directTrainingChat(this.platform?.state()) || this.platform?.state()?.session!==context.session)
            return reply(409,{error:'请确认已连接本档助手并使用玩家私聊。'});
          const row:ChannelMessage={id:randomUUID().replaceAll('-',''),utc:new Date().toISOString(),
            source:'external',sender:'player',channel:'player-ai',kind:'chat',text:input.data.text};
          this.platform!.capture({...context,messages:[row]});
          void this.platform!.publish(context.saveId,row);
          return reply(200,{...platform,messages:this.platform!.history(context.saveId)});
        }
        const response=await this.transport.call('oni_messages',{});
        const inbox=response.data as Inbox;
        if (!response.ok || !Array.isArray(inbox?.messages)) return reply(502,{error:'MOD 未返回消息列表。'});
        if (request.method==='GET') return reply(200,inbox);
        if (!inbox.session || (input.data!.session && input.data!.session!==inbox.session))
          return reply(409,{error:'读档已切换或 MOD 不支持信道，请刷新。'});
        if(soloTraining(this.platform?.state()) && !trainingChannel(input.data!.channel))
          return reply(409,{error:'双人训练只开放玩家与助手私聊。'});
        const sent=await deliver(this.transport,inbox.session,{sender:'player',channel:input.data!.channel,
          kind:'chat',text:input.data!.text});
        this.platform?.capture(sent.inbox);
        return reply(200,soloTraining(this.platform?.state())?{
          ...sent.inbox,messages:sent.inbox.messages.filter(row=>trainingChannel(row.channel)),
        }:sent.inbox);
      } catch {
        return reply(503, { error: '无法连接游戏消息服务。' });
      }
    }
    if (request.method !== 'POST' || (path !== ONI_API.run && path !== ONI_API.cancel && path!==ONI_API.assessment && path!==ONI_API.context)) {
      return reply(404, { error: '接口不存在。' });
    }
    if (type?.split(';')[0] !== 'application/json') return reply(415, { error: '请发送 JSON 请求。' });
    let body: unknown;
    try {
      body = await readBody(request, path === ONI_API.run ? BODY_LIMIT + ONI_BLUEPRINT_MAX_JSON_LENGTH * 4 : BODY_LIMIT);
    } catch {
      return reply(400, { error: '请求过大或 JSON 不合法。' });
    }
    if(path===ONI_API.context) {
      const input=CONTEXT.safeParse(body);
      if(!input.success)return reply(400,{error:'压缩阈值应为正整数，留空恢复模型默认值。'});
      const action=input.data;
      if(action.op==='configure'){
        const models=await this.models.listModels();
        const model=models.find(m=>m.id===action.model&&m.codex);
        if(!model)return reply(409,{error:'请选择有效的 Codex SDK 助手模型。'});
        if(action.threshold!==null && model.contextMax && action.threshold>model.contextMax)
          return reply(400,{error:'当前模型的压缩阈值范围为 1–'+model.contextMax.toLocaleString('zh-CN')+' Token。'});
        getOniStore().channels.setContextLimit(owner,action.model,action.threshold);
        return reply(200,{threshold:action.threshold});
      }
      const task=this.active?.task;
      if(!task || task.owner!==owner || task.id!==action.id || task.context?.phase!=='running')
        return reply(409,{error:'当前任务无法压缩，可能已结束或已申请压缩。'});
      task.context.phase='queued';
      return reply(202,{queued:true});
    }
    if(path===ONI_API.assessment) {
      const input=ASSESSMENT.safeParse(body);
      if(!input.success)return reply(400,{error:'请检查评价内容、操作和本轮授权。'});
      return this.assess(owner,input.data);
    }
    if (path === ONI_API.cancel) {
      const input = CANCEL.safeParse(body);
      if (!input.success || this.active?.task.owner !== owner || this.active.task.id !== input.data.id) {
        return reply(404, { error: '任务已结束或不存在。' });
      }
      const previous = this.active;
      if(previous.task.lessonId) this.stopLesson(this.platform?.state()?.saveId,previous.task.lessonId);
      previous.task.interruption = '玩家已取消任务。已发出的订单保留。';
      previous.cancel.abort();
      await this.duty?.cancel(owner, input.data.id);
      return reply(202, { stopping: true });
    }
    const input = START.safeParse(body);
    if (!input.success) return reply(400, { error: '请检查模型和任务内容。' });
    const { messageId, model, scripts } = input.data;
    let control=input.data.control??false;
    const { chat, blueprint, rangeReplySession, dispatch, session } = input.data;
    if ((input.data.channel && !chat) || (dispatch && (chat || messageId || rangeReplySession ||
        input.data.replace || !input.data.prompt || input.data.prompt.length+(dispatch.developer?.length??0)>940)))
      return reply(400,{error:'派发须单独提交职责，合计最多 940 字。'});
    if (dispatch && !this.platform?.state()?.newGame && !this.transport.assist) return reply(409,{error:'无法确认游戏模式。'});
    if (rangeReplySession && (!messageId || control || chat || scripts || input.data.replace || !this.transport.assist))
      return reply(400, {error:'区域回信只允许独立的只读游戏提问。'});
    if ((chat && (control || scripts || input.data.replace || messageId)) || (blueprint !== undefined && !chat))
      return reply(400, { error: '聊天不接受额外操作授权，附件仅可随聊天发送。' });
    let sheet;
    try {
      if (blueprint !== undefined) sheet = parseBlueprint(blueprint);
    } catch {
      return reply(400, { error: '蓝图附件格式或大小无效。' });
    }
    let prompt = input.data.prompt;
    if (!!prompt === !!messageId) return reply(400, { error: '请指定任务或一条游戏消息。' });
    const models = await this.models.listModels();
    const choice = models.find((item) => item.id === model);
    const reviewer = models.find((item) => item.id === (input.data.librarian ?? model));
    const connection = this.platform?.state();
    if (connection?.connected && (model !== connection.model ||
        (input.data.screener !== undefined && input.data.screener !== connection.screener)))
      return reply(409, { error: '请先断开当前连接，再重新选择模型。' });
    const screenerId = connection?.connected ? connection.screener : input.data.screener;
    const screener = screenerId ? models.find((item) => item.id === screenerId) : undefined;
    if (!choice || !reviewer || (screenerId && !screener)) return reply(400, { error: '模型已不可用，请刷新模型列表。' });
    let messageSession: string | undefined;
    let verifiedSaveId:string|undefined;
    let channel:Task['channel'];
    let training=false,teaching=false,advice=false;
    let recent:string|undefined;
    if(connection?.newGame){
      const lobby=this.platform!.opening(owner,session??dispatch?.session);
      if(!lobby||!connection.online||reviewer.id!==lobby.listener.librarian||dispatch&&dispatch.session!==lobby.id)
        return reply(409,{error:'请核对开局会话和模型。'});
      if(chat||messageId||blueprint||input.data.replace||scripts||dispatch?.developer||rangeReplySession)
        return reply(400,{error:'开局只支持双人委托和选人操作。'});
      try {await lobby.check();} catch {return reply(409,{error:'开局界面已变化。'});}
      if(this.platform!.opening(owner,lobby.id)!==lobby||lobby.mode!==connection.mode||lobby.listener.screener!==connection.screener)
        return reply(409,{error:'开局设置已变化，请刷新。'});
      if(dispatch && !['assist','training'].includes(lobby.mode))return reply(409,{error:'仅辅助或训练模式可派发任务。'});
      teaching=lobby.mode==='training';
      training=!!dispatch&&teaching;
      control=true;
      if(!teaching&&(dispatch?.type||dispatch?.wait))return reply(400,{error:'仅训练支持选择题型和等待讲解。'});
      if(this.waitingForAnswer())return reply(409,{error:'请先回复学习问题。'});
      messageSession=lobby.id;
      channel=dispatch?'dispatch':directTrainingChat(connection)?'player-ai':undefined;
    }else if(input.data.maxCalls||session?.startsWith('new-')){
      return reply(409,{error:'新建会话已结束。'});
    }else if (this.transport.memoryContext || chat || messageId || dispatch) {
      const context=await this.transport.memoryContext?.().catch(()=>undefined);
      const direct=directTrainingChat(connection) && connection?.online && context && connection.session===context?.session &&
        connection.saveId===context?.saveId && !messageId;
      const response=direct ? {ok:true,data:{session:context.session,mode:connection.mode,messages:[]}}
        : await this.transport.call('oni_messages',{}).catch(()=>undefined);
      const inbox=response?.data as Inbox|undefined;
      if (!response?.ok || !inbox?.session || !context?.session || context.session!==inbox.session ||
          (session && session!==context.session) || (dispatch && dispatch.session!==context.session))
        return reply(409,{error:'请确认已进入原存档并使用支持信道的 MOD。'});
      messageSession=context.session;
      verifiedSaveId=context.saveId;
      if (inbox.mode && !ENABLED_MODE.safeParse(inbox.mode).success)
        return reply(409,{error:'接管模式建设中，请先切换模式。'});
      teaching=inbox.mode==='training';
      training=!!dispatch && teaching;
      control=input.data.control??(training&&!dispatch?.wait&&dispatch?.type!=='theory');
      if(dispatch && !training && (dispatch.type||dispatch.wait))return reply(409,{error:'只有训练模式支持选择题型和等待讲解。'});
      if(dispatch && (dispatch.wait || dispatch.type==='theory') && (control||scripts))
        return reply(400,{error:'等待讲解和理论问答不能授权游戏操作或脚本。'});
      if(dispatch && !['assist','training'].includes(inbox.mode??''))
        return reply(409,{error:'仅辅助或训练模式可派发任务。'});
      if(dispatch || inbox.mode==='training') {
        await this.platform?.poll();
        const platform=this.platform?.state();
        if(!platform?.online || platform.session!==messageSession || platform.mode!==inbox.mode)
          return reply(409,{error:'请先核对平台与游戏的模式和连接。'});
        if(dispatch && soloTraining(platform)===!!dispatch.developer)
          return reply(400,{error:dispatch.developer?'双人训练请移除开发者职责。':'请填写开发者职责。'});
        if(inbox.mode==='training' && !platform.ai)return reply(409,{error:TRAINING_ERROR});
        if(inbox.mode==='training' && !soloTraining(platform) && !platform.developer)return reply(409,{error:TRAINING_DEVELOPER_ERROR});
        if(inbox.mode==='training' && platform.model!==model)return reply(409,{error:'请使用已连接信道的助手模型。'});
      }
      channel=dispatch ? 'dispatch' : input.data.channel ?? 'player-ai';
      if (messageId) {
        const selected=inbox.messages.find(row=>row.id===messageId && !row.taskId && playerChat(row));
        if (!selected) return reply(409,{error:'该玩家消息已失效，请重新选择。'});
        prompt=selected.text;
        channel=selected.channel==='group'?'group':'player-ai';
        if (rangeReplySession && (messageSession!==rangeReplySession || channel!=='player-ai' || !mapQuestion(prompt)))
          return reply(409,{error:'读档已切换或该消息不是游戏区域提问。'});
        if ([...this.history.values()].some(tasks=>tasks.some(task=>task.messageId===messageId)))
          return reply(409,{error:'此消息已经提交过，请核对执行记录。'});
      }
      if(!dispatch && (teaching || chat)) {
        const defer=this.deferring(owner,context.saveId);
        advice=!!chat && !rangeReplySession && !teaching && !defer && channel==='player-ai' &&
          !input.data.control && !sheet && !!supplyQuestion(prompt??'');
        const direct=!advice && !rangeReplySession && this.privateChatControl(channel,prompt??'',defer);
        if((control&&!direct)||scripts)return reply(409,{error:'当前信道或教学阶段不允许操作，脚本请通过实践任务授权。'});
        control=input.data.control??direct;
      }
      const solo=soloTraining(this.platform?.state());
      if(solo && !trainingChannel(channel))return reply(409,{error:'双人训练不开放群聊。'});
      if (dispatch) {
        // 接续开发者答复和玩家补充，排除历史派单及玩家与开发者的私聊。
        const replies=inbox.messages.filter(row=>(!solo||trainingChannel(row.channel)) && !row.taskId && (row.sender==='developer' || row.sender==='player') &&
          ['player-ai','ai-dev','group'].includes(row.channel??'player-ai'))
          .map(({sender,channel,text})=>({sender,channel,text}));
        if (replies.length) recent=JSON.stringify(replies);
      } else {
        // 轮询可能尚未同步本次请求前的消息。把已核实的同信道记录补入存储。
        const items=inbox.messages.filter(row=>(row.channel??'player-ai')===channel && row.id!==messageId);
        const pending=items.filter(row=>!row.id||!row.text||!Number.isFinite(Date.parse(row.utc??'')));
        const valid=items.filter(row=>!pending.includes(row));
        if(this.platform?.state()?.session===context.session)
          this.platform.capture({...inbox,saveId:context.saveId,messages:valid});
        else getOniStore().channels.ingest(context.saveId,valid);
        if(pending.length)recent=JSON.stringify(pending.map(({sender,source,text})=>({sender:sender??source,text})));
      }
    }
    if (!prompt) return reply(400, { error: '缺少任务内容。' });
    // 控制台的“发送并请助手回复”与 MOD 私聊进入同一学习会话。
    if(chat && channel==='player-ai' && this.waitingForAnswer() && messageSession) {
      const platform=this.platform!;
      const current=platform.state()!;
      const learning=getOniStore().lessons.learning(current.saveId,owner);
      if(learning?.reflection?.phase!=='waiting'||current.session!==messageSession)
        return reply(409,{error:'请在同一游戏与原存档回复学习问题。'});
      try {
        const sent=await deliver(this.transport,messageSession,{channel,sender:'player',kind:'chat',text:prompt});
        if(sheet) {
          if(this.studySheets.size>=ONI_API.maxHistory)this.studySheets.delete(this.studySheets.keys().next().value!);
          this.studySheets.set(sent.ids[0],sheet);
        }
        platform.capture(sent.inbox);
        await platform.poll();
        return reply(202,{id:getOniStore().lessons.current(learning.id)?.reflection?.runId});
      } catch {return reply(503,{error:'未能确认学习回复送达，请核对私聊。'});}
    }
    if (input.data.replace) {
      const current = this.active;
      if (!current || current.task.id !== input.data.replace || current.task.owner !== owner)
        return reply(409, { error: '原任务已改变，请刷新后重试。' });
      if(current.task.channel==='dispatch')return reply(409,{error:'请先中止当前派发任务。'});
      current.task.interruption = '玩家替换了任务，已停止旧请求。';
      current.cancel.abort();
      await this.duty?.replace(owner);
      await current.done;
    }
    if (this.active) return reply(409, { error: '游戏正在执行另一项任务，请稍后再试。' });
    if(this.platform && !chat && !messageId && getOniStore().lessons.current())
      return reply(409,{error:'当前训练任务尚未通过或中止，请先处理原任务。'});
    const task: Task = {
      id: randomUUID(),
      owner,
      time: Date.now(),
      prompt,
      control,
      advice,
      scripts,
      messageId,
      deferReport:teaching && this.deferring(owner,this.platform!.state()!.saveId),
      maxCalls:input.data.maxCalls,timeoutSeconds:input.data.timeoutSeconds,channel,training,teaching,developer:dispatch?.developer,recent,publishReply:!!chat||!!rangeReplySession,
      verifiedSaveId,replyToRange: !!rangeReplySession,
      messageSession,
      thread: messageSession ? new BlueprintThread(messageSession,sheet) : undefined,
      model: choice.label,requestModel:choice.requestModel,
      librarian: reviewer.label,
      screener: screener?.id,
      reviews: [],
      phase: 'running',
      text: '',
      events: [],
    };
    if(dispatch && directTrainingChat(this.platform?.state()))return reply(409,{error:'本档已关闭任务发布。'});
    if(training && dispatch) {
      const lesson:Lesson={id:task.id,owner,saveId:this.platform!.state()!.saveId,created:task.time,
        prompt,developer:dispatch.developer??'',type:dispatch.type??'practice',revision:0,
        phase:dispatch.wait?'waiting':'running',rounds:dispatch.wait?0:1,runId:dispatch.wait?undefined:task.id};
      const message=dispatch.wait?lessonMessage(lesson):undefined;
      getOniStore().lessons.write(lesson,message);
      if(message) {
        await this.platform!.publish(lesson.saveId,message);
        return reply(202,{id:lesson.id,waiting:true});
      }
      task.lessonId=lesson.id;
      task.prompt=lessonPrompt(lesson);
    }
    void this.launch(task, model, reviewer.id);
    return reply(202, { id: task.id });
  }
}
