import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { Lesson, OniLessonStore } from './sqlite/oni_lesson_store.js';

/** 只接受宿主生成的任务号，目录与单次运行日志分开。 */
export function lessonPath(root:string,id:string) {
  return join(root,'lessons',z.uuid().parse(id)+'.jsonl');
}

/** 按任务串行归档，玩家中止后等最后的工具回执落盘再生成。 */
export class LessonJournals {
  private readonly pending=new Map<string,Promise<void>>();
  constructor(private readonly root:string) {}

  /** 单次写入失败不影响玩家评价，下载时可从持久索引重建。 */
  save(store:OniLessonStore,item:Lesson) {
    const prior=this.pending.get(item.id)??Promise.resolve();
    const next=prior.catch(()=>{}).then(()=>this.compile(store,item)).finally(()=>{
      if(this.pending.get(item.id)===next)this.pending.delete(item.id);
    });
    this.pending.set(item.id,next);
    return next;
  }

  /** 已完成的归档独立于原始轮次，下载时仅在文件缺失时重建。 */
  async read(store:OniLessonStore,item:Lesson) {
    await this.pending.get(item.id);
    const path=lessonPath(this.root,item.id);
    try { return await readFile(path,'utf8'); }
    catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      await this.save(store,item);
      return readFile(path,'utf8');
    }
  }

  /** 停服前等待已排队的文件替换。 */
  async drain() { await Promise.allSettled(this.pending.values()); }

  /** 分行复制，无须把整个训练过程装进内存。缺失的原始轮次明确标为不完整。 */
  private async compile(store:OniLessonStore,item:Lesson) {
    const path=lessonPath(this.root,item.id);
    const events=store.journalEvents(item.id);
    const temp=path+'.'+randomUUID()+'.tmp';
    await mkdir(join(this.root,'lessons'),{recursive:true});
    const out=await open(temp,'wx',0o600);
    const seen=new Set<string>();
    const missing:string[]=[];
    let calls=0;
    const usage={input:0,output:0,cached:0,searchCalls:0,elapsedMs:0};
    let missingUsage=0;
    // 子会话的用量已经在 assistant.usage.jobs 内。不要再把 team-end 事件相加。
    const teamUsage={jobs:0,completed:0,calls:0,reportedInput:0,reportedOutput:0,reportedCached:0,
      missingUsage:0,missingCached:0,sections:0,reused:0,repeated:0,reportRefs:0};
    /** 保留任务和每轮运行各自的编号。 */
    const write=(entry:object)=>out.writeFile(JSON.stringify({...entry,lessonId:item.id})+'\n');
    try {
      try {
        await write({kind:'lesson',utc:new Date(item.created).toISOString(),type:item.type,
          prompt:item.prompt,developer:item.developer||undefined,phase:item.phase,rounds:item.rounds});
        for(const event of events) {
          await write(event);
          const id=event.runId;
          if(event.kind!=='run-start'||!id||seen.has(id))continue;
          seen.add(z.uuid().parse(id));
          let finished=false;
          try {
            const lines=createInterface({input:createReadStream(join(this.root,id+'.jsonl')),crlfDelay:Infinity});
            for await(const line of lines) {
              const row=JSON.parse(line);
              if(row.taskId!==id || row.message?.channel==='player-dev')continue;
              if(row.kind==='assistant') {
                finished=true;
                if(!Number.isFinite(row.usage?.input)||!Number.isFinite(row.usage?.output))missingUsage++;
                if(Array.isArray(row.usage?.jobs))for(const job of row.usage.jobs){
                  if(!job||typeof job!=='object')continue;
                  teamUsage.jobs++;
                  if(Array.isArray(job.via))teamUsage.reportRefs+=job.via.length;
                  if(job.status==='done')teamUsage.completed++;
                  for(const key of ['calls','sections','reused','repeated'] as const)
                    if(Number.isFinite(job[key]))teamUsage[key]+=job[key];
                  if(!Number.isFinite(job.input)||!Number.isFinite(job.output))teamUsage.missingUsage++;
                  if(Number.isFinite(job.input))teamUsage.reportedInput+=job.input;
                  if(Number.isFinite(job.output))teamUsage.reportedOutput+=job.output;
                  if(Number.isFinite(job.cached))teamUsage.reportedCached+=job.cached;
                  else teamUsage.missingCached++;
                }
                for(const key of Object.keys(usage) as (keyof typeof usage)[])
                  if(Number.isFinite(row.usage?.[key]))usage[key]+=row.usage[key];
              }
              if(row.kind==='tool-call')calls++;
              await write(row);
            }
          } catch(error) {
            if((error as NodeJS.ErrnoException).code!=='ENOENT' && !(error instanceof SyntaxError))throw error;
          }
          if(!finished)missing.push(id);
        }
        await write({kind:'lesson-summary',utc:new Date().toISOString(),phase:item.phase,
          result:item.result,feedback:item.feedback,runs:seen.size,toolCalls:calls,usage,...(teamUsage.jobs&&{teamUsage}),missingUsage,incompleteRuns:missing});
      } finally { await out.close(); }
      await rename(temp,path);
    } finally { await rm(temp,{force:true}); }
  }
}

