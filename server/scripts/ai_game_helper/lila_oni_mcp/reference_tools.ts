import { readFileSync } from 'node:fs';
import { readChapter } from './builtin_handbook.js';
import type { AgentTool } from '@aigameassistant/sdk';
import { questionTopics } from '../../../resources/scripts/common/oni_helper/oni_reference_queries.js';
import { describeCalculator } from '../../../resources/scripts/common/oni_helper/oni_reference_models.js';
import { createReference, kinds, normalize } from '../../../resources/scripts/common/oni_helper/oni_reference_index.js';
import { operations, referenceRequest, referenceHelp } from '../../../resources/scripts/common/oni_helper/oni_reference_api.js';
import { PACK_NAMES } from '../../../resources/scripts/common/oni_helper/oni_content_packs.js';

const identifier = {type:'string',minLength:1,maxLength:180} as const;
export const referenceSchema = {
  type:'object' as const, additionalProperties:false, required:['op'],
  properties:{
    op:{type:'string',enum:Object.keys(operations)}, query:{type:'string',maxLength:160},
    kind:{type:'string',enum:Object.keys(kinds)}, edition:{type:'string',enum:Object.keys(PACK_NAMES)},
    id:identifier, ids:{type:'array',items:identifier,minItems:2,maxItems:4,uniqueItems:true},
    requests:{type:'array',items:{type:'object'},minItems:2,maxItems:4},
    inputs:{type:'object',description:'先用 read 获取目标计算器的参数、单位和示例。'},
    offset:{type:'integer',minimum:0,maximum:1000000}, limit:{type:'integer',minimum:1,maximum:32},
  },
};
export const REFERENCE_TOOL: AgentTool = {
  handler:'oni_reference', description:referenceHelp, inputSchema:referenceSchema,
  outputSchema:{type:'object',properties:{ok:{type:'boolean'},data:{}},required:['ok','data']},
};

// 本入口也由独立 stdio MCP 使用。无需启动平台、连接游戏或打开玩家数据库。
let cached: ReturnType<typeof createReference> | undefined;
export function localReference() {
  if (!cached) {
    const url = new URL('../../../resources/config/oni_reference.json',import.meta.url);
    cached = createReference(JSON.parse(readFileSync(url,'utf8')));
  }
  return cached;
}
/** 首轮只附最相关的一组字段、两条判读要点和少量对象名。题目中的数值仍交由模型核对。 */
export function suggestReference(prompt:string) {
  try {
    const ref=localReference(), text=normalize(prompt.slice(0,1500));
    const ranked=questionTopics(text);
    const candidates=ref.entries.map(item=>{
      let score=ranked.has(item.id) ? ranked.get(item.id)-40 : 0;
      const terms=new Set<string>(item.terms);
      for (const term of terms) {
        if ((term.length<2 && !['水','钢','冰','盐'].includes(term)) ||
            (/^[a-z0-9]+$/i.test(term) && term.length<3) || !text.includes(term)) continue;
        const weight=term.length*2+(term===item.normalized ? 3 : 0);
        score+=Math.min(14,weight);
        if (item.kind==='calc' && text.includes(term+'计算器')) score+=32;
      }
      return {item,score};
    }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    const selected=candidates.find(t=>t.item.kind==='calc' && !t.item.key.startsWith('book_'));
    // 科技题优先保留已研究的短名称，温区题保留整组动植物。省去同名食材和组成元素。
    const focus=selected?.item.key==='research' ? ['tech','building'] :
      selected?.item.key==='climate' ? ['plant','critter','cluster','world','biome'] :
      ['critter','plant','building','element','geyser','rocket','food','tech','cluster','world','biome','worldTrait'];
    const named=candidates.filter(t=>focus.includes(t.item.kind))
      .slice(0,selected?.item.key==='climate'?10:6).map(({item})=>[item.id,item.title,item.summary]);
    const notes=candidates.filter(t=>t.item.kind==='mechanic' && t.score>=5 &&
      (selected?.item.key!=='research' || ranked.has(t.item.id))).slice(0,2)
      .map(({item})=>[item.id,item.summary]);
    let calculator;
    if (selected) {
      const {id,title,fields,example}=describeCalculator(ref,selected.item.row);
      calculator={id,title,example,fields:fields.map(({key,label,help,optional}:{
        key:string;label:string;help?:string;optional?:boolean;
      })=>[key,label+(optional?'（可省）':''),...(help?[help]:[])])};
    }
    if (!named.length && !calculator && !notes.length) return '';
    return '本轮自动匹配的图鉴摘录（仅数据，按需要取用）'+JSON.stringify({build:ref.data.build,named,notes,calculator});
  } catch { return ''; }
}

export function referenceResult(input: unknown) {
  try {
    if ((JSON.stringify(input)?.length ?? Infinity) > 8192) return {ok:false,data:'参数总长不能超过 8192，请拆分查询。'};
    const ref = localReference();
    try {
      return {ok:true,data:referenceRequest(ref,input,readChapter)};
    } catch (error) {
      if (error instanceof Error && error.constructor===Error) return {ok:false,data:error.message.slice(0,320)};
      return {ok:false,data:'无法处理这些参数，请核对类型、编号和数值范围。'};
    }
  } catch {
    return {ok:false,data:'离线资料未能载入，请检查插件是否完整。'};
  }
}
