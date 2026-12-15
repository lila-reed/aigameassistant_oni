import { FILTER_SECONDS, CALL_LIMIT } from './new_game.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Lesson } from './sqlite/oni_lesson_store.js';
import type { ChannelMessage } from './channels.js';

/** 评价独立于验收，只有续做可以携带本轮授权。 */
export const ASSESSMENT=z.strictObject({
  id:z.uuid(),revision:z.number().int().positive(),
  op:z.enum(['comment','approve','abort','retry','resumeStudy','stopStudy','publishDocument','reviseDocument']),
  text:z.string().trim().max(900).default(''),
  developerAction:z.enum(['followup','exit']).optional(),
  session:z.string().min(1).max(80).optional(),
  model:z.string().min(1).max(512).optional(),
  librarian:z.string().min(1).max(512).optional(),
  maxCalls:CALL_LIMIT.optional(),timeoutSeconds:FILTER_SECONDS.optional(),control:z.boolean().optional(),scripts:z.boolean().default(false),
}).refine(v=>{
  const documentAction=v.op==='publishDocument'||v.op==='reviseDocument';
  if(documentAction && (!v.session || v.developerAction || (v.op==='reviseDocument'?!v.text:!!v.text)))return false;
  if(v.op!=='retry' && (v.timeoutSeconds||v.maxCalls||v.control||v.scripts||v.model||v.librarian||
      (v.session&&!documentAction)))return false;
  return !!v.text || (v.op!=='comment' && v.developerAction!=='followup') || v.developerAction==='exit';
});
export type Assessment=z.infer<typeof ASSESSMENT>;
const LABEL={publishDocument:'确认文档',reviseDocument:'修订文档',resumeStudy:'继续学习',stopStudy:'停止问答',comment:'玩家评价',approve:'玩家通过',abort:'玩家中止',retry:'退回续做'};
const ACTION={followup:'【开发者后续】',exit:'【开发者退出】'};

/** 首行完全由平台构造，开发者命令只取自显式选择。 */
export function lessonMessage(item:Lesson,action?:Assessment):ChannelMessage {
  const decision=action?.op==='retry' && item.phase==='waiting'?'开始训练':action && LABEL[action.op];
  const heading=action ? '【'+decision+'】'+(action.developerAction?ACTION[action.developerAction]:''):'';
  const text=action ? heading+'\n'+(action.text||decision) :
    '【等待玩家讲解 · '+(item.type==='theory'?'理论问答':'工程实践')+'】\n'+item.prompt+(item.developer?'\n\n开发者\n'+item.developer:'');
  return {id:randomUUID().replaceAll('-',''),taskId:item.id,channel:'dispatch',sender:'player',source:'game',
    kind:action?'feedback':'assignment',utc:new Date().toISOString(),text};
}

/** 续做只传入原题、玩家指定的补充和必要的上一轮上下文，不继承旧授权。 */
export function lessonPrompt(item:Lesson,extra='') {
  const type=item.type==='theory'?'理论问答。复述原理、回答问题，不做工程操作。':'工程实践。按本轮授权操作并说明验证依据。';
  return type+'\n'+item.prompt+(extra?'\n本轮补充要求\n'+extra:'');
}
