import type { AgentRuntime, AgentTool } from '@aigameassistant/sdk';
import { z } from 'zod';
import { BUILTIN_ID } from './builtin_handbook.js';

/** 配置由平台提供，模型不能在工具参数里指定供应商、密钥、运行时或额外权限。 */
export const TEAM_SETTINGS = z.strictObject({
  mode: z.enum(['off','advisor','team','lead']),
  model: z.string().trim().max(128),
  maxJobs: z.int().min(1).max(6),
  parallel: z.int().min(1).max(3),
}).refine(t => (t.mode === 'off' || !!t.model) && t.parallel <= t.maxJobs);
export type TeamSettings = z.infer<typeof TEAM_SETTINGS>;
export const DEFAULT_TEAM: TeamSettings = {mode:'off',model:'',maxJobs:3,parallel:1};
export type TeamBinding = {
  settings: TeamSettings;
  /** 主任务预留汇总时间后，最后一批只读委派应在此时之前返回。 */
  deadline?: number;
  runtime: () => Promise<AgentRuntime>;
};
/** “不要调用子助手”优先于同一轮的角色名称。纯粹询问分工能力不触发付费调用。 */
export function teamIntent(prompt:string) {
  const subject=/(?:子\s*(?:agent|助手)|文档顾问|工程负责人|阶段规划员|独立审查员|专项专员|oni_delegate)/i;
  if(/(?:禁止|不要|不许|不可|不准|不用|不调用|不使用|不让|不启用|不授权|无需|别|不需要|不想|不允许)[^。！？\n]{0,14}(?:子\s*(?:agent|助手)|委派|分工|顾问|专员|规划员|负责人|审查员|oni_delegate)|(?:子\s*(?:agent|助手)|oni_delegate)[^。！？\n]{0,4}(?:禁用|关闭|不要用)/i.test(prompt))return 'off';
  if(/(?:主助手|你)(?:独自|独立|自行|自己)(?:完成|处理|回答)[，。！\s]*(?:不要|不需|无需|别)|仅限主助手|只允许主助手|不委派/.test(prompt))return 'off';
  if(!subject.test(prompt))return 'auto';
  return /(?:请让|请派|让|找|派|用|交给|召集|调用|安排|委托)[^。！？\n]{0,16}(?:子\s*(?:agent|助手)|文档顾问|工程负责人|阶段规划员|独立审查员|专项专员|oni_delegate)(?!的设置|的权限|的功能)/i.test(prompt)
    && !/(?:能否|可以吗|是否|怎么用|如何|为什么|什么是|能不能)[^。！？\n]{0,12}(?:子\s*(?:agent|助手)|oni_delegate)/i.test(prompt) ? 'requested' : 'auto';
}

export const ROLES = {
  consultant: {name:'文档顾问', steps:8, docs:'library', budget:false, plans:false},
  worker: {name:'专项专员', steps:4, docs:'assigned', budget:true, plans:false},
  engineer: {name:'工程负责人', steps:9, docs:'library', budget:true, plans:true},
  planner: {name:'阶段规划员', steps:7, docs:'library', budget:true, plans:false},
  reviewer: {name:'独立审查员', steps:7, docs:'library', budget:true, plans:true},
} as const;
export type TeamRole = keyof typeof ROLES;
const pointer = z.strictObject({
  id:z.union([z.string().regex(BUILTIN_ID),z.uuid()]),
  section:z.string().min(1).max(64).optional(),
});
const job = z.strictObject({
  role:z.enum(['consultant','worker','engineer','planner','reviewer']),
  task:z.string().trim().min(4).max(600),
  documents:z.array(pointer).max(3).optional(),
  reports:z.array(z.int().min(1).max(6)).max(3).optional(),
});
export const DELEGATION = z.strictObject({
  context:z.string().trim().max(1400).optional(),
  jobs:z.array(job).min(1).max(3),
});
export type Assignment = z.infer<typeof job>;

export function delegateTool(roles:TeamRole[]):AgentTool {
  const allowed=z.enum(roles);
  const spec=DELEGATION.extend({jobs:z.array(job.extend({role:allowed})).min(1).max(3)});
  const inputSchema=z.toJSONSchema(spec,{target:'draft-7'});
  delete inputSchema.$schema;
  return {
    handler:'oni_delegate',
    description:'仅委派分析。context 给共同目标、现场快照和不可改变的约束。jobs 每项写 role 与具体 task，可附 documents（文档 id、可选目录节号 section）或 reports（前批成功报告编号）。专员只能查指定文档或小节。同批最多三个独立问题，依赖前一结论时另起一批。不会自动转交整段对话。',
    inputSchema,outputSchema:{type:'object',properties:{ok:{type:'boolean'},data:{}},required:['ok','data']},
  };
}
