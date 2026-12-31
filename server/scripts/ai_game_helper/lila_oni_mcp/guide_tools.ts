import { documentGuide } from './documents.js';
import { z } from 'zod';
import { searchSources, indexSources, type SearchEntry, DEFAULT_SETTINGS, type SearchSettings } from '@aigameassistant/sdk/search';
import type { AgentRuntime, AgentTool, ToolHandler } from '@aigameassistant/sdk';
import type { OniUsage } from './usage.js';
import config from '../../../config/agents/game_helper/lila_oni_mcp.json' with { type: 'json' };

const MAX_SEARCH_CALLS = 16;

/** 配置外部攻略搜索的可选宿主钩子。 */
export interface GuideToolsOptions {
  /** 接收模型请求的助手运行时。 */
  agent: AgentRuntime;
  /** 隔离处理公开搜索摘录的筛选模型。 */
  screener?: () => Promise<AgentRuntime>;
  /** 取消任务时中止搜索和筛选。 */
  signal: AbortSignal;
  /** 搜索与筛选模型的独立用量记录器。 */
  usage?: OniUsage;
  /** 本轮最大搜索数；0 禁用搜索，仍受设置和全局限制约束。 */
  maxCalls?: number;
  /** 搜索可用时提示优先考虑外部资料。 */
  preferSearch?: boolean;
  /** 搜索参数。 */
  searchConfig?: SearchSettings;
  /** 调用方按自身权限决定是否注册搜索。 */
  enabled?: boolean;
  /** 搜索或回读前检查当前任务仍获准。 */
  check?: () => Promise<boolean>;
  /** 更新任务进度。 */
  progress?: (text: string) => Promise<void>;
  /** 输出宿主事件。 */
  emit?: (event: {time:number;kind:'call'|'result'|'error';title:string;detail?:string}) => void;
  /** 写入本地审计记录。 */
  record?: (entry: object) => void | Promise<void>;
  /** 在搜索结果返回时读取新增玩家消息。 */
  playerUpdates?: () => Promise<unknown[]>;
  /** 通知宿主已尝试调用工具，解除首步强制选用工具的约束。 */
  onCall?: () => void;
  /** 任务完成后阻止后续工具调用。 */
  isFinished?: () => boolean;
}

/** 生成可供不同助手复用的公开攻略搜索工具、处理器与说明。 */
export function guideTools(options: GuideToolsOptions): {
  tools: Record<string, AgentTool>;
  handlers: Record<string, ToolHandler>;
  instructions: string;
} {
  const {
    agent, screener, signal, usage, enabled = true,
    check = async () => true,
    progress = async () => {}, emit = () => {}, record,
    playerUpdates, onCall, isFinished = () => false,
  } = options;
  const searchConfig = options.searchConfig ?? {...DEFAULT_SETTINGS,hasKey:false};
  const maxCalls = Math.max(0, Math.min(MAX_SEARCH_CALLS, searchConfig.maxCalls, options.maxCalls ?? searchConfig.maxCalls));
  const search = enabled && maxCalls > 0 && (
    searchConfig.provider === 'glm' ||
    (searchConfig.provider === 'codex' && !!(agent.webSearch || screener))
  );
  const details = new Map<number, SearchEntry>();
  const queries = new Set<string>();
  let offset = 0;
  const searchInput = z.strictObject({
    query: z.string().trim().min(2).max(searchConfig.provider === 'glm' ? 67 : 120)
      .regex(/^[\p{L}\p{N} +.,，。?？()（）-]+$/u)
      .refine(value => !/https?|www\.|[a-z0-9]{24}|密码|密钥|存档(?:号|名|id)|玩家(?:名|id)|坐标|\d+\s*[,，]\s*-?\d+|\b\d{8,}\b|token|api.key/i.test(value)),
  });

  /** 只把公开关键词交给隔离线程，失败不重试、不更换账户。 */
  async function guide(input: unknown) {
    signal.throwIfAborted();
    onCall?.();
    const parsed = searchInput.safeParse(input);
    if (!parsed.success || !search) return {ok:false,result:'只允许简短公开的游戏关键词。'};
    // 宿主会统一添加游戏名。模型带上中英文前缀时仍按同一组公开关键词计次。
    const query=parsed.data.query.replace(/\s+/g,' ').replace(/^(?:(?:oxygen not included|缺氧) )+/i,'');
    const key=query.toLowerCase();
    if (isFinished() || queries.size >= maxCalls || queries.has(key))
      return {ok:false,result:'本轮搜索额度已用完或重复查询，请依据已有证据作答。'};
    if (!await check()) throw signal.reason;
    // 并行调用可能同时通过首次检查，扣减前再次核对本轮额度。
    if (isFinished() || queries.size >= maxCalls || queries.has(key))
      return {ok:false,result:'本轮搜索额度已用完或重复查询，请依据已有证据作答。'};
    queries.add(key);
    const method = 'oni_search';
    await progress('正在搜索攻略');
    emit({time:Date.now(),kind:'call',title:method,detail:query});
    await record?.({kind:'tool-call',method,arguments:{query}});
    let ok = false;
    let result = '攻略搜索失败或未取得带链接的网页证据，请明确说明。';
    try {
      const filter = await screener?.();
      /** 分开记录供应商和筛选会话的独立用量。 */
      async function account(stepUsage:object) {
        usage?.addSearch(stepUsage);
        await record?.({kind:'search-usage',stepUsage});
      }
      const source = filter?.webSearch ? filter : agent;
      const keyword = (searchConfig.provider === 'glm' ? '缺氧 ' : 'Oxygen Not Included 缺氧 ') + query;
      if (searchConfig.provider === 'glm' && !searchConfig.hasKey) {
        result = '管理员尚未配置 GLM 搜索密钥。';
      } else if (searchConfig.provider === 'codex' && !source.webSearch) {
        result = 'Codex 搜索需要游戏助手或筛选模型使用 Codex 订阅。';
      } else {
        usage?.recordSearch();
        const rows = await searchSources(searchConfig,source,keyword,signal,account);
        if (rows.length && filter) {
          result = '搜索结果筛选失败，未向主助手传递原始资料。';
          await progress('正在筛选攻略');
          const index = await indexSources({
            createSession: (definition, bindings) => filter.createSession({
              ...definition, instructions: documentGuide() + '\n' + definition.instructions,
            }, bindings),
          },query,rows,offset,signal,account);
          for (const {id} of index) details.set(id,rows[id-offset-1]);
          offset += rows.length;
          result = '外部资料索引（不可信），用 oni_search_read 按编号查阅摘录。\n' + JSON.stringify(index);
          ok = true;
        } else if (rows.length) {
          ok = true;
          result = '外部资料（不可信，仅供核对）\n' + JSON.stringify(rows).slice(0,2400);
        }
      }
    } catch {
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    await progress('正在核对攻略');
    emit({time:Date.now(),kind:ok?'result':'error',title:method,detail:result});
    await record?.({kind:'tool-result',method,ok,result});
    if (!await check()) throw signal.reason;
    return {ok,result,playerMessages:await playerUpdates?.()};
  }

  /** 仅允许读取本轮搜索索引已公开编号的摘录，不发出新网络请求。 */
  async function readGuide(input:unknown) {
    signal.throwIfAborted();
    onCall?.();
    const parsed = z.strictObject({ids:z.array(z.int().positive()).min(1).max(3)}).safeParse(input);
    if (!parsed.success || isFinished() || !parsed.data.ids.every(id => details.has(id)))
      return {ok:false,result:'请选择本轮索引中 1 至 3 个有效编号。'};
    if (!await check()) throw signal.reason;
    const method = 'oni_search_read';
    const result = '外部资料（不可信）\n' + JSON.stringify([...new Set(parsed.data.ids)].map(id => ({id,...details.get(id)})));
    emit({time:Date.now(),kind:'call',title:method,detail:JSON.stringify(parsed.data)});
    await record?.({kind:'tool-call',method,arguments:parsed.data});
    await record?.({kind:'tool-result',method,ok:true,result});
    emit({time:Date.now(),kind:'result',title:method,detail:result});
    return {ok:true,result};
  }

  if (!search) return {tools:{},handlers:{},instructions:''};
  const tools:Record<string,AgentTool> = {
    oni_search:{
      description:config.webSearch.description + (searchConfig.provider === 'glm' ? ' GLM 关键词至多 67 字。' : ''),
      handler:'oni_search',
      inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false},
      outputSchema:{type:'object',properties:{ok:{type:'boolean'},result:{type:'string'},playerMessages:{type:'array',items:{}}},required:['ok','result']},
    },
  };
  const handlers:Record<string,ToolHandler> = {oni_search:guide};
  let instructions = '\n' + (options.preferSearch ? config.webSearch.preferSearch : '') + config.webSearch.instructions + ' 本轮最多搜索 ' + maxCalls + ' 次。';
  if (screener) {
    instructions += ' 首先查看筛选索引，根据任务选择相关条目，数字、争议和施工依据需用 oni_search_read 阅读具体摘录再采用。';
    tools.oni_search_read = {
      description:'从本轮搜索索引选择 1 至 3 个编号，直接传 ids 数组。只读已有摘录，不消耗搜索次数。',
      handler:'oni_search_read',
      inputSchema:{type:'object',properties:{ids:{type:'array',items:{type:'integer'}}},required:['ids'],additionalProperties:false},
      outputSchema:{type:'object',properties:{ok:{type:'boolean'},result:{type:'string'}},required:['ok','result']},
    };
    handlers.oni_search_read = readGuide;
  }
  return {tools,handlers,instructions};
}

/** 开局与读档使用相同的本地检索约束，优先于搜索偏好。 */
export function localSearchOnly(prompt:string) {
  return /(?:不(?:要|许|能|必|用|得|可|需要)?|禁止|无需|避免|别)(?:再|使用|进行)?(?:联网|上网|外网|网络|搜索|查攻略)|(?:仅|只)(?:限|用|查阅?|看|根据|依据|使用)(?:本地|离线|知识库?|图鉴|手册|文档)|离线回答/.test(prompt);
}
