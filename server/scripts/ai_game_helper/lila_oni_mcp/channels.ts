import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { OniTransport } from './transport.js';
import { ONI_API } from '../../../resources/scripts/common/oni_helper/oni_helper_protocol.js';
import type { ChannelMessage } from './sqlite/oni_types.js';
export type { ChannelMessage } from './sqlite/oni_types.js';

/** 玩家只能撰写自己参与的聊天。派发和汇报由宿主构造。 */
export const PLAYER_CHANNEL = z.enum(['player-ai','player-dev','group']);
/** 模型不能指定身份、发送到玩家与开发者私聊或伪造派发结果。 */
export const ASSISTANT_MESSAGE = z.strictObject({
  text: z.string().trim().min(1).max(ONI_API.maxMessage),
  channel: z.enum(['player-ai','ai-dev','group']).default('player-ai'),
});
/** 由玩家填写，开发职责只投递给开发者，不加入助手的任务指令。 */
export const DISPATCH = z.strictObject({
  session: z.string().min(1).max(80),
  developer: z.string().trim().min(1).max(400).optional(),
  type:z.enum(['theory','practice']).optional(),
  wait:z.boolean().optional(),
});

/** 当前存档的原生消息快照。 */
export interface Inbox {
  messages: ChannelMessage[];
  session?: string;
  saveId?: string;
  mode?: string;
  /** 支持平台同步的握手版本。 */
  platformVersion?: number;
  /** 缓存有变化时递增。 */
  chatRevision?: number;
}

/** 两端发言共享身份，禁止选取其他私聊或任务派发作为游戏命令。 */
export function playerChat(row: ChannelMessage) {
  return (row.sender ? row.sender==='player' : row.source==='game') &&
    (!row.channel || row.channel==='player-ai' || row.channel==='group') &&
    (!row.kind || row.kind==='chat');
}

/** 过滤模型不参与的私聊，同时覆盖事件回放和实时推送。 */
export function soloTraining(state?:{mode?:string;developerParticipation?:boolean}) {
  return state?.mode==='training' && state.developerParticipation===false;
}

/** 只有未邀请开发者的训练会话可关闭任务发布。 */
export function directTrainingChat(state?:{mode?:string;developerParticipation?:boolean;dispatchEnabled?:boolean}) {
  return soloTraining(state) && state?.dispatchEnabled===false;
}

/** 双人训练只保留任务和玩家助手私聊。 */
export function trainingChannel(channel?:string) {
  return !channel || channel==='dispatch'||channel==='player-ai';
}

/** 所有模型读取路径均排除玩家与开发者私聊。 */
export function assistantVisible(row: ChannelMessage, solo=false) {
  // 原始派单可能同时含开发者职责。助手已由宿主单独收到自己的题目。
  return !!row && row.channel!=='player-dev' && row.kind!=='assignment' &&
    (!solo || (trainingChannel(row.channel) && row.sender!=='developer'));
}

/** 限制返回给模型的消息，发送回执不重复传回整本聊天记录。 */
export function assistantView(method:string,data:unknown, channel?:string, solo=false, limit=100) {
  const value=data as {messages?:ChannelMessage[];events?:{kind:string;data:ChannelMessage}[];hasMore?:boolean;nextBefore?:string};
  if (method==='oni_send_message') return {delivered:true,channel};
  if (method==='oni_messages' && Array.isArray(value?.messages))
    return {messages:value.messages.filter(m=>assistantVisible(m,solo) && (!channel || (m.channel??'player-ai')===channel)).slice(-limit),
      ...(typeof value.hasMore==='boolean'?{hasMore:value.hasMore,nextBefore:value.nextBefore}: {})};
  if (method==='oni_events' && Array.isArray(value?.events))
    return {...value,events:value.events.filter(e=>e.kind!=='message'||(assistantVisible(e.data,solo)&&(!channel||(e.data.channel??'player-ai')===channel)))};
  return data;
}

/** 长文本在换行处优先分页，避免截断 UTF-16 代理对。 */
export function messageParts(text:string) {
  if (text.length<=ONI_API.maxMessage) return [text.trim()];
  const rows:string[]=[];
  let rest=text.trim();
  const limit=ONI_API.maxMessage-16;
  while (rest.length>limit) {
    const newline=rest.lastIndexOf('\n',limit);
    let end=newline>limit/2 ? newline : limit;
    if (/[\uD800-\uDBFF]/.test(rest[end-1])) end--;
    rows.push(rest.slice(0,end).trim());
    rest=rest.slice(end).trimStart();
  }
  if(rest) rows.push(rest);
  return rows.map((part,i)=>'['+(i+1)+'/'+rows.length+'] '+part);
}

/** 同一消息在 MOD 主线程验证会话后落入唯一历史。只在回执不明时以原编号重试一次。 */
export async function deliver(game:Pick<OniTransport,'call'>,session:string,
  envelope:Required<Pick<ChannelMessage,'sender'|'channel'|'kind'|'text'>> & {taskId?:string},
  signal?:AbortSignal) {
  const ids:string[]=[];
  let inbox:Inbox|undefined;
  for (const text of messageParts(envelope.text)) {
    const id=randomUUID().replaceAll('-','');
    const args={...envelope,text,id,session};
    const send=()=>game.call('oni_send_message',args,signal);
    const response=await send().catch(()=>{signal?.throwIfAborted();return send();});
    inbox=response.data as Inbox;
    if (!response.ok || inbox?.session!==session || !inbox.messages?.some(row=>row.id===id &&
      row.sender===envelope.sender && row.channel===envelope.channel && row.text===text && row.taskId===envelope.taskId))
      throw Error('未确认消息送达，请检查当前存档与 MOD 版本。');
    ids.push(id);
  }
  return {ids,inbox:inbox!};
}
