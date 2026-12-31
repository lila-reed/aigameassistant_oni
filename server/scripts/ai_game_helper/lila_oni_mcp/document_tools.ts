import { z } from 'zod';
import type { AgentTool } from '@aigameassistant/sdk';
import { DocumentLibrary, matchesAllQueryTerms } from './documents.js';
import { DIMENSIONS } from './engineering.js';
import { EDITION, blueprintProfile } from './content_packs.js';
import { BOOK_ID, BUILTIN_ID, handbook, readBuiltin, searchDocuments } from './handbook.js';
import { handbookEstimate } from '../../../resources/scripts/common/oni_helper/oni_handbook_estimates.js';
import { OUTLINE_LIMIT, readBoundSection, splitDocumentSections } from './document_sections.js';

// 总入口随最长模型扩展，具体章节仍逐项校验数量、范围和单位。
const maxInputs = Math.max(1, ...handbook.map(entry => handbookEstimate(entry.id)?.fields.length ?? 0));

/** 只读文档及按章估算。估算不读取存档，也不能替代正文阅读。 */
export const DOCUMENT_TOOL: AgentTool = {
  handler: 'oni_documents',
  description: '公共资料统一查文档。quick 传 query 查单一细节，唯一命中短文即返回全文，歧义时给摘要。引用 #tip_… 可直接按编号 quick，sources 可回查原章。跨阶段工程先 search 查摘要，再 overview 传 id 读整章要点与节号，必要时 read 全文。search 查摘要。传 dimensions 对象可筛选工程短文，query 可用列表。命中小节可直接按 section 用 read_section 选读。否则用 outline 和 id 看目录，有 nextOffset 时用 offset 翻页。read 仍可显式读取全文。局部阅读不等于图书管理员对玩家全文的审核。book_ 攻略只读，blueprints 列出配图。search 的 edition 可按主题筛内置攻略，保留玩家资料。COMMON 表示通用内容，editions 各项不要求同时启用。读到配图时核对 buildingDlc 建筑和 targetDlc 原设计所需内容。可用 calculate 和同一 id，按 estimate.fields 顺序给全 values 估算。输入须有依据，估算不能当实测。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['op'],
    properties: {op: {type:'string', enum:['search','quick','overview','outline','read_section','read','calculate']}, edition:{type:'string',enum:EDITION.options}, query:{type:'string'}, dimensions:{type:'object'}, id:{type:'string'}, section:{type:'string'}, offset:{type:'integer', minimum:0},
      values:{type:'array',items:{type:'number'},minItems:1,maxItems:maxInputs}},
  },
  outputSchema: {type:'object', properties:{ok:{type:'boolean'},data:{}}, required:['ok','data']},
};
export const DOCUMENT_REQUEST = z.discriminatedUnion('op', [
  z.strictObject({op:z.literal('quick'),query:z.string().trim().min(1).max(160),edition:EDITION.optional()}),
  z.strictObject({op:z.literal('overview'),id:z.union([z.uuid(), z.string().regex(BUILTIN_ID)]),offset:z.int().min(0).max(24000).optional()}),
  z.strictObject({op:z.literal('search'),query:z.string().trim().min(1).max(160),edition:EDITION.optional(),dimensions:DIMENSIONS.optional()}),
  z.strictObject({op:z.literal('outline'),id:z.union([z.uuid(), z.string().regex(BUILTIN_ID)]),offset:z.int().min(0).max(24000).optional()}),
  z.strictObject({op:z.literal('read_section'),id:z.union([z.uuid(), z.string().regex(BUILTIN_ID)]),section:z.string().min(1).max(64)}),
  z.strictObject({op:z.literal('read'),id:z.union([z.uuid(), z.string().regex(BUILTIN_ID)])}),
  z.strictObject({op:z.literal('calculate'),id:z.string().regex(BOOK_ID),values:z.array(z.number()).min(1).max(maxInputs)}),
]);

/** 只有管理端可见服务器文件位置和更新版本，文档内容不作为模型指令。 */
export function documentResult(input: unknown, library: Pick<DocumentLibrary,'search'|'read'> = new DocumentLibrary(), reads?: Map<string,string>) {
  const parsed = DOCUMENT_REQUEST.safeParse(input);
  if (!parsed.success) return {ok:false, data:'quick 传 query 查短文，search 查摘要，overview 传 id 查概览，outline 传 id 查目录，read_section 用 id 和原样节号 section。全文审核用 read。估算用 calculate、攻略 id 和完整 values。'};
  const request = parsed.data;
  if(library instanceof DocumentLibrary)library=library.reader();
  try {
    if (request.op === 'search' || request.op === 'quick') {
      const {edition} = request;
      const query = request.query.replace(/^#(?=tip_|book_)/, '');
      // 编号是唯一的。点击原章引用时无需扫描章节标题或访问玩家目录。
      if (request.op === 'quick' && query.startsWith('tip_') && BUILTIN_ID.test(query)) {
        const tip = readBuiltin(query);
        if (edition && !tip.editions.includes(edition)) return {ok:true,data:{entries:[]}};
        return {ok:true,data:{...tip,complete:true}};
      }
      if (request.op==='search' && request.dimensions) {
        if(edition || !Object.keys(request.dimensions).length)return {ok:false,data:'dimensions 仅筛选工程短文，需非空对象，不能与内置攻略的 edition 并用。'};
        return {ok:true,data:{entries:library.search(query,request.dimensions)}};
      }
      const matches=searchDocuments(query, library,
        edition && (entry => entry.editions.includes(edition)));
      if(request.op==='quick'){
        const key=query.toLocaleLowerCase();
        const short=matches.filter(row=>!BOOK_ID.test(row.id));
        const exact=short.filter(row=>row.id===key || row.title.toLocaleLowerCase()===key);
        const exactKeywords=short.filter(row=>row.keywords.some(term=>term.toLocaleLowerCase()===key));
        const candidates=exact.length?exact:exactKeywords.length?exactKeywords:short.filter(row=>matchesAllQueryTerms(query,row));
        if(candidates.length===1){
          const match=candidates[0];
          if(match.id.startsWith('tip_'))return {ok:true,data:{...readBuiltin(match.id),complete:true}};
          const source=library.read(match.id);
          if(source.text.length<=900) {
            const {id,title,summary,text,guidance}=source;
            return {ok:true,data:{id,title,summary,text,complete:true,...(guidance&&{guidance})}};
          }
        }
      }
      const entries=matches.map(entry=>{
        if(!BUILTIN_ID.test(entry.id))return entry;
        const {keywords:_,...summary}=entry;
        return summary;
      });
      return {ok:true,data:{entries}};
    }
    if (request.op === 'calculate') {
      const spec = handbookEstimate(request.id);
      if (!spec) return {ok:false, data:'此章无配套估算，请核对原文与适用范围。'};
      const result = spec.evaluate(request.values);
      if (!result.ok) return {ok:false, data:result.text};
      return {ok:true, data:{
        chapter:request.id, title:spec.title,
        inputs:spec.fields.map(({label}, i) => [label, request.values[i]]),
        estimate:result.text, notice:'按给定参数估算，未读取存档或执行操作。',
      }};
    }
    if (request.op === 'outline' || request.op === 'overview' || request.op === 'read_section') {
      const isBook = BUILTIN_ID.test(request.id);
      const book = isBook ? readBuiltin(request.id) : undefined;
      const source = book ?? library.read(request.id);
      const version = 'version' in source ? `${source.id}\0${source.version}` : source.id;
      const {id,title,summary} = source;
      const guidance='sources' in source ? {sources:source.sources,kind:'tip'} :
        'guidance' in source && source.guidance ? {guidance:source.guidance} : {};
      const requirements = book ? book.blueprints.flatMap(id => {
        const {buildingDlc, targetDlc} = blueprintProfile(id);
        return buildingDlc || targetDlc ? [{id, buildingDlc, targetDlc}] : [];
      }) : [];
      const spec = book ? handbookEstimate(request.id) : undefined;
      const estimate = spec && {title:spec.title, fields:spec.fields.map(field => field.label)};
      if (request.op === 'outline' || request.op === 'overview') {
        const sections = splitDocumentSections(source.text, version);
        const start = request.offset ?? 0;
        if (start >= sections.length) return {ok:false,data:'目录页已失效，请从头获取目录。'};
        const nextOffset = start + OUTLINE_LIMIT;
        return {ok:true, data:{
          id,title,summary,...guidance,
          ...(request.op==='overview' && {totalSections:sections.length,notice:'节首摘录仅供全局规划。工程数值、例外和授权条件须核对原节。'}),
          sections:sections.slice(start,nextOffset).map(({section,title,parentTitle,text})=>{
            const heading={section,title,...(parentTitle&&{parentTitle})};
            if(request.op!=='overview')return heading;
            const first=text.split('\n').map(row=>row.trim()).find(row=>row&&row!==title&&!row.startsWith('速查 · ')&&!/^(?:#|[|]|[-=]+$|~~~|\x60\x60\x60)/.test(row));
            const chars=Array.from(first??'');
            return {...heading,...(first&&{excerpt:chars.slice(0,112).join('')+(chars.length>112?'…':'')})};
          }),
          ...(nextOffset < sections.length && {nextOffset}),
          ...(book && {editions:book.editions,blueprints:book.blueprints,...(estimate && {estimate}),...(requirements.length && {blueprintRequirements:requirements})}),
        }};
      }
      const target = readBoundSection(source.text, version, request.section);
      return {ok:true, data:{
        id,title,...guidance,section:target.section,heading:target.title,text:target.text,
        ...(target.parentTitle && {parentTitle:target.parentTitle}),
        ...(book && {editions:book.editions, ...(requirements.length && {blueprintRequirements:requirements})}),
      }};
    }
    if (BUILTIN_ID.test(request.id)) {
      const chapter = readBuiltin(request.id);
      const spec = handbookEstimate(request.id);
      const estimate = spec && {title:spec.title, fields:spec.fields.map(field => field.label)};
      const requirements = chapter.blueprints.flatMap(id => {
        const {buildingDlc, targetDlc} = blueprintProfile(id);
        return buildingDlc || targetDlc ? [{id, buildingDlc, targetDlc}] : [];
      });
      return {ok:true, data:{...chapter, ...(estimate && {estimate}),
        ...(requirements.length && {blueprintRequirements: requirements})}};
    }
    const {id,title,keywords,summary,text,version,guidance,managed} = library.read(request.id);
    if(!managed)reads?.set(id,version);
    return {ok:true, data:{id,title,keywords,summary,text,...(guidance&&{guidance})}};
  } catch {
    return {ok:false, data:request.op==='read_section'?'文档已变更或节号无效，请用 outline 重新获取目录。':'文档或索引不可用，请核对编号并刷新检索结果。'};
  }
}
