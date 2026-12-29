import { z } from 'zod';
import type { AgentTool, ToolHandler } from '@aigameassistant/sdk';
import { documentResult, DOCUMENT_TOOL, DOCUMENT_REQUEST } from './document_tools.js';
import { OUTLINE_LIMIT, sectionOffset, type DocumentSection } from './document_sections.js';
import { type DocumentLibrary } from './documents.js';
import { referenceResult, REFERENCE_TOOL } from './reference_tools.js';
import { blueprintResult } from './blueprint_library.js';
import { teamBudget, TEAM_BUDGET_TOOL } from './team_budget.js';
import { ROLES, type Assignment } from './team_policy.js';

type Result = {ok:boolean; data:unknown};
type Tool = (input:unknown)=>Result|Promise<Result>;
type Library = Pick<DocumentLibrary,'search'|'read'>;
export type Proof = {tool:string; op:string; id?:string; ids?:string[]; section?:string};
type Log = (entry:object)=>void|Promise<void>;
const error=(data:string):Result=>({ok:false,data});
const noGame={call:async():Promise<never>=>{throw new Error('只可读内置蓝图');}};
const record=z.record(z.string(),z.unknown());
// batch 外层成功只表示批次已处理。按回执逐项取证，检索、失败项和空页都不算查到数值。
function referenceProofs(input:Record<string,unknown>,output:unknown):Proof[] {
  const tool=REFERENCE_TOOL.handler;
  const single=(q:Record<string,unknown>,data:unknown):Proof[]=>{
    const {op,id,ids}=q;
    const result=record.safeParse(data);
    if(!result.success)return [];
    const row=result.data;
    const nonempty=(page:unknown)=>!!page&&typeof page==='object'&&'entries' in page&&Array.isArray(page.entries)&&page.entries.length>0;
    if(op==='compare'&&Array.isArray(ids)&&nonempty(row.rows))return [{tool,op,ids}];
    if(typeof id!=='string'||row.id!==id)return [];
    if(op==='calculate'||(op==='read'&&(!('facts' in row)||nonempty(row.facts)))||(op==='raw'&&nonempty(row)))return [{tool,op,id}];
    return [];
  };
  if(input.op!=='batch')return single(input,output);
  const results=record.safeParse(output).data?.results;
  if(!Array.isArray(input.requests)||!Array.isArray(results))return [];
  return input.requests.flatMap((request,i)=>results[i]?.ok===true?single(request,results[i].data):[]);
}

const {properties}=DOCUMENT_TOOL.inputSchema as {properties:Record<string,unknown>};
const sections:AgentTool={
  ...DOCUMENT_TOOL,
  description:'search 用 query 搜摘要，matchedSections 可直接选读。跨阶段方案用 overview 和 id 看各节要点，outline 用 id 看小节目录和配图，若有 nextOffset 传 offset 翻页。read_section 用 id、section 选读原文。有 estimate 才按字段顺序给 values 用 calculate。复用足够的旧结论，确需核对时在 read_section 加 verify:true。',
  inputSchema:{...DOCUMENT_TOOL.inputSchema,properties:{...properties,
    op:{type:'string',enum:['search','outline','overview','read_section','calculate']},verify:{type:'boolean'}}},
};
const facts:AgentTool={
  ...REFERENCE_TOOL,
  description:'查静态图鉴。search 传具体实体名 query、可选 kind，read 用完整 id 看数值。compare 传同类 ids，calculate 传 calc:… 与 inputs。batch 可在 requests 内合并 2–4 项。不能读取 book_ 攻略，文档只在有权限时用 oni_documents 选读。',
};
const assignedSections:AgentTool={
  ...sections,
  description:'只读简报中指定的文档。给定节号时只允许 read_section 原样传入 id、section。只有 id 时可以 outline 翻目录并选节。复查用 verify:true。',
  inputSchema:{...sections.inputSchema,properties:{
    op:{type:'string',enum:['outline','read_section']},id:{type:'string'},section:{type:'string'},
    verify:{type:'boolean'},offset:{type:'integer',minimum:0},
  },required:['op','id']},
};
const plans:AgentTool={
  handler:'oni_blueprint',
  description:'只读内置图。list 用 query 查编号，read 读占地、说明和验证范围，markers/items 看标记或部件。后三者必须传 id。fit 传 ids、width、height 和 target 比较占地。',
  inputSchema:{
    type:'object',required:['op'],additionalProperties:false,
    properties:{
      op:{type:'string',enum:['list','read','items','markers','fit']}, id:{type:'string'}, query:{type:'string'},
      offset:{type:'integer'},limit:{type:'integer',minimum:1,maximum:16},prefab:{type:'string'},
      ids:{type:'array',items:{type:'string'},minItems:1,maxItems:12},width:{type:'integer'},height:{type:'integer'},target:{type:'integer'},
      gapX:{type:'integer'},gapY:{type:'integer'},
    },
  },
  outputSchema:DOCUMENT_TOOL.outputSchema,
};

/** 仅保留本轮成功报告的有版本节号。不同档位、任务、进程绝不共享报告。 */
export class ReadingDesk {
  private readonly readBy=new Map<string,number>();
  private readonly summaries=new Map<string,{job:number;advice:string}>();
  // 记录报告依赖的节号，包括转引、仅传目录和读取索引后没有继续读正文的情形。
  private readonly sources=new Map<number,Map<string,string>>();
  constructor(private readonly library?:Library) {}

  clear(){this.readBy.clear();this.summaries.clear();this.sources.clear();}

  private key(id:string,section:string){return id+'#'+section;}

  private remember(job:number,id:string,section:string){
    const map=this.sources.get(job)??new Map<string,string>();
    // 同一章节的所有节号带同一份内容摘要。保留第一次引用，使中途更新也能被发现。
    if(!map.has(id))map.set(id,section);
    this.sources.set(job,map);
  }

  inherit(job:number,previous:number){
    for(const [id,section] of this.sources.get(previous)??[])this.remember(job,id,section);
  }

  current(job:number){
    for(const [id,section] of this.sources.get(job)??[])if(!this.index({id,section}))return false;
    return true;
  }

  observeMain(input:Record<string,unknown>,result:Result) {
    if(result.ok && input.op==='read_section' && typeof input.id==='string' && typeof input.section==='string'){
      this.readBy.set(this.key(input.id,input.section),0);
    }
    return this.annotate(result);
  }

  /** 标记已读范围，不在目录里重复发送报告或代替有意的原文复核。 */
  private annotate(result:Result){
    if(!result.ok||!result.data||typeof result.data!=='object'||!('id' in result.data)||typeof result.data.id!=='string'||
      !('sections' in result.data)||!Array.isArray(result.data.sections))return result;
    const id=result.data.id;
    const sections=result.data.sections.map((entry:DocumentSection)=>{
      const key=this.key(id,entry.section),prior=this.summaries.get(key);
      if(prior && this.current(prior.job))return {...entry,report:prior.job};
      return this.readBy.get(key)===0?{...entry,readByMain:true}:entry;
    });
    return {...result,data:{...result.data,sections}};
  }

  /** 指针只交付简短索引，目录和正文分开。失效时不把新节冒充旧证据。 */
  index(pointer:{id:string;section?:string}) {
    const offset=pointer.section ? sectionOffset(pointer.section) : 0;
    if(offset<0)return;
    const q=documentResult({op:'outline',id:pointer.id,offset:Math.floor(offset/OUTLINE_LIMIT)*OUTLINE_LIMIT},this.library);
    if(!q.ok || typeof q.data!=='object' || !q.data || !('sections' in q.data))return;
    const {id,title,summary}=q.data;
    const sections:DocumentSection[]=q.data.sections;
    const section=pointer.section ? sections.find(s=>s.section===pointer.section) : undefined;
    if(pointer.section && !section)return;
    return {id,title,summary,...(section ? {section:section.section,heading:section.title,
      ...(this.readBy.get(this.key(id,section.section))===0&&{readByMain:true})} :
      {sections:sections.slice(0,16).map(s=>[s.section,s.title] as const),more:sections.length>16||!!q.data.nextOffset})};
  }

  track(job:number,documents:ReturnType<ReadingDesk['index']>[],parents?:number[]){
    for(const doc of documents)if(doc){
      const stamp='section' in doc?doc.section:doc.sections[0]?.[0];
      if(stamp)this.remember(job,doc.id,stamp);
    }
    for(const parent of parents??[])this.inherit(job,parent);
  }

  publish(id:number,proofs:Proof[],advice:string) {
    for(const p of proofs)if(p.tool==='oni_documents'&&p.id&&p.section){
      this.remember(id,p.id,p.section);
      this.summaries.set(this.key(p.id,p.section),{job:id,advice});
    }
  }

  bind(job:number,assignment:Assignment,allowDocs:boolean,signal:AbortSignal,log?:Log) {
    const role=ROLES[assignment.role], tools:Record<string,AgentTool>={},handlers:Record<string,ToolHandler>={};
    const proofs:Proof[]=[],stats={sections:0,reused:0,repeated:0};
    const via=new Set<number>(assignment.reports);
    let calls=0;
    function register(tool:AgentTool,invoke:Tool) {
      const name=tool.handler;
      tools[name]=tool;
      handlers[name]=async(input:unknown)=>{
        signal.throwIfAborted();
        if(++calls>role.steps*2)return error('本次工具次数已用完，请按已有证据总结。');
        const obj=record.safeParse(input);
        if(!obj.success)return error('请传入对象。');
        const {op,id,section}=obj.data;
        const result=await invoke(input);
        signal.throwIfAborted();
        const metadata:Proof={tool:name,op:typeof op==='string'?op.slice(0,32):'calculate',
          ...(typeof id==='string'&&{id:id.slice(0,180)}),...(typeof section==='string'&&{section:section.slice(0,64)})};
        const reused=result.ok&&typeof result.data==='object'&&result.data&&'reused' in result.data;
        const tooLong=JSON.stringify(result.data).length>10500;
        if(result.ok&&!tooLong&&!reused){
          if(name===REFERENCE_TOOL.handler)proofs.push(...referenceProofs(obj.data,result.data));
          else if(['read','read_section','calculate','fit','items','markers'].includes(metadata.op))proofs.push(metadata);
        }
        await log?.({kind:'team-tool',job,...metadata,ok:result.ok&&!tooLong,reused:!!reused});
        return tooLong?error('结果过长。请按范围或分页缩小查询。'):result;
      };
    }
    if(role.budget)register(TEAM_BUDGET_TOOL,teamBudget);
    if(allowDocs){
      const scoped=role.docs==='assigned';
      if(!scoped||assignment.documents?.length)register(scoped?assignedSections:sections,input=>{
        const {verify,...args}=record.parse(input);
        const requested=DOCUMENT_REQUEST.safeParse(args);
        if(!requested.success||requested.data.op==='read'||requested.data.op==='quick'||(verify!==undefined&&(typeof verify!=='boolean'||args.op!=='read_section')))
          return error('请先 search、outline，再用 id 和原样节号 read_section。');
        const q=requested.data;
        if(scoped&&((q.op!=='outline'&&q.op!=='read_section')||!assignment.documents?.some(
          ref=>ref.id===q.id&&(!ref.section||(q.op==='read_section'&&ref.section===q.section))
        )))return error('只允许读取任务简报中明确指定的文档范围。');
        const result=documentResult(q,this.library);
        if(result.ok&&(q.op==='outline'||q.op==='overview')&&typeof result.data==='object'&&'sections' in result.data){
          const first=result.data.sections[0];
          if(first)this.remember(job,q.id,first.section);
          return this.annotate(result);
        }
        if(!result.ok||q.op!=='read_section')return result;
        this.remember(job,q.id,q.section);
        const key=this.key(q.id,q.section),prior=this.summaries.get(key),owner=this.readBy.get(key);
        if(!verify&&assignment.role!=='reviewer'){
          if(prior && this.current(prior.job)){
            this.inherit(job,prior.job);
            via.add(prior.job);
            stats.reused++;
            return {ok:true,data:{reused:true,...prior,notice:'此报告涉及该节。仅作建议，若不能回答本次问题请加 verify:true 独立查原文。'}};
          }
          if(owner===job)return error('本次已读该节，请使用前面的回执或加 verify:true 复查。');
        }
        if(owner!==undefined)stats.repeated++;
        stats.sections++;
        this.readBy.set(key,job);
        return result;
      });
      register(facts,input=>{
        const q=record.parse(input);
        const requests=q.op==='batch'&&Array.isArray(q.requests)?q.requests:[q];
        if(requests.some(a=>a&&typeof a==='object'&&a.op==='read'&&/^(book|tip)_/i.test(String(a.id).trimStart())))
          return error('攻略请在有文档权限的角色中按小节查阅。');
        return referenceResult(input);
      });
      if(role.plans)register(plans,async input=>{
        const q=record.parse(input);
        if(!['list','read','items','markers','fit'].includes(String(q.op)) ||
          (q.op!=='fit'&&q.op!=='list'&&(!q.id||typeof q.id!=='string')))
          return error('只能查内置蓝图。请用 list、fit 或指定图纸 id。');
        if(q.op==='items'||q.op==='markers'||q.op==='list')q.limit??=8;
        return blueprintResult(q,noGame,signal);
      });
    }
    return {tools,handlers,proofs,stats,via};
  }
}
