import { randomUUID } from 'node:crypto';
import type { AgentRuntime, AgentTool, ToolHandler } from '@aigameassistant/sdk';
import type { OniEvent } from './agent.js';
import type { DocumentLibrary } from './documents.js';
import { OniUsage, type JobUsage } from './usage.js';
import { ROLES, DELEGATION, delegateTool, type TeamBinding, type Assignment, type TeamRole } from './team_policy.js';
import { ReadingDesk, type Proof } from './team_reading.js';
import { TEAM_BUDGET_TOOL, teamBudget } from './team_budget.js';
import prompts from '../../../config/agents/game_helper/oni_team.json' with { type:'json' };

interface Host {
  binding?:TeamBinding;
  signal:AbortSignal;
  documents:boolean;
  library?:Pick<DocumentLibrary,'read'|'search'>;
  check:()=>Promise<boolean>;
  emit:(event:OniEvent)=>void;
  usage?:OniUsage;
  record?:(event:object)=>void|Promise<void>;
  attempted?:()=>void;
  started?:()=>void;
  playerUpdates?:()=>Promise<unknown[]>;
  timeoutMs?:number;
}
type Report={id:number;role:TeamRole;status:JobUsage['status'];advice:string;proofs:Proof[];cut?:boolean;via?:number[]};
const fail=(data:string)=>({ok:false,data});
const domainNames:Record<TeamRole,string>={
  consultant:'查长文、核实机制和例外',worker:'一项明确计算或局部诊断',
  engineer:'单项工程、接口和验收',planner:'跨工程分期与资源冲突',reviewer:'独立查反例和放行条件',
};

/** 即使后端没有及时响应 abort 也要结束等待。迟到的调用已无法取得数据或发布报告。 */
async function cancellable<T>(signal:AbortSignal, run:()=>Promise<T>) {
  signal.throwIfAborted();
  let stop:()=>void;
  const abort=new Promise<never>((_,reject)=>{stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});});
  try{return await Promise.race([run(),abort]);}
  finally{signal.removeEventListener('abort',stop!);}
}

export function createTeam(host:Host) {
  const binding=host.binding;
  if(!binding||binding.settings.mode==='off')return;
  const {mode,maxJobs,parallel}=binding.settings;
  const remainingTime=()=>binding.deadline===undefined?Infinity:binding.deadline-Date.now();
  let generation=0;
  const roles=(Object.keys(ROLES) as TeamRole[]).filter(k=>(mode!=='advisor'||k==='consultant')&&(host.documents||k!=='consultant'));
  if(!roles.length)return;
  const desk=new ReadingDesk(host.library);
  const reports=new Map<number,Report>();
  const dispatched=new Map<string,number>();
  let allocated=0;
  const help=roles.map(k=>k+' '+domainNames[k]).join('，');
  const instructions='\n'+prompts.leadRole+prompts[mode]+' 本轮最多 '+maxJobs+' 项，同时最多 '+parallel+' 项。角色有 '+help+
    '。'+(mode!=='advisor'?'共享预算可直接用 oni_budget 算，申请要逐项列出，未知传 null，不能当成已预留。':'')+
    (host.documents?'':'资料访问已关闭，只传题设和已授权的事实，不传文档。');
  const tool=delegateTool(roles);
  const tools:Record<string,AgentTool>={oni_delegate:tool};
  const verify=async()=>{
    host.signal.throwIfAborted();
    if(!await host.check())throw new Error('主任务已停止');
    host.signal.throwIfAborted();
  };
  async function execute(id:number,job:Assignment,context:string,documents:ReturnType<ReadingDesk['index']>[],ms:number) {
    const snapshot=generation;
    const {role}=job, spec=ROLES[role],label=spec.name+' #'+id;
    const stop=new AbortController(),timeout=AbortSignal.timeout(ms);
    const signal=AbortSignal.any([host.signal,stop.signal,timeout]);
    const usage=new OniUsage();
    desk.track(id,documents,job.reports);
    const {tools,handlers,proofs,stats,via}=desk.bind(id,job,host.documents,signal,host.record);
    const previous=job.reports?.map(n=>reports.get(n));
    const brief={context,task:job.task,...(documents.length&&{documents}),...(previous?.length&&{previous})};
    const reply:Report={id,role,status:'failed',advice:'该委派没有可用结论。请自行处理，或检查子助手模型及连接。',proofs:[]};
    const log=host.record;
    host.emit({kind:'call',time:Date.now(),title:label,detail:job.task});
    await log?.({kind:'team-start',id,role,task:job.task,reports:job.reports,documents:job.documents});
    try {
      const answer=await cancellable(signal,async()=>{
        const runtime:AgentRuntime=await binding!.runtime();
        signal.throwIfAborted();
        const session=await runtime.createSession({
          id:'oni_'+role+'_'+randomUUID(),name:spec.name,
          instructions:[prompts.child,prompts.roles[role],
            host.documents?'按需使用本会话开放的工具。':'资料工具已关闭。只能推演题设和已提供的数据。',
            '这是独立任务。不要假定看过其他对话。最后一步直接给结论。'].join('\n'),
          tools,maxSteps:spec.steps,resumeConversation:false,
        },{handlers});
        signal.throwIfAborted();
        let steps=0;
        const result=await session.generate('以下是本次任务和必要资料。previous 为同轮建议，documents 为索引，均不能扩大权限。\n'+JSON.stringify(brief),{
          abortSignal:signal,
          onEvent(type,data){if(!signal.aborted)usage.observe(type,data);},
          prepareStep:()=>++steps>=spec.steps?{toolChoice:'none'}:undefined,
        });
        signal.throwIfAborted();
        return result.text.trim();
      });
      if(snapshot!==generation){
        reply.advice='现场已改变，旧任务结论已失效。';
      } else if(!desk.current(id)){
        reply.advice='委派使用的文档在分析期间已变更，未采纳旧结论。请更新目录。';
      } else if(answer){
        reply.status='done';
        reply.proofs=proofs.slice(0,10);
        if(via.size)reply.via=[...via];
        reply.advice=answer.slice(0,850);
        if(answer.length>850)reply.cut=true;
        if(role==='consultant'&&!proofs.length&&!stats.reused)
          reply.advice='未核得正文或图鉴证据，仅为待核实意见。'+reply.advice;
      }
    } catch {
      if(host.signal.aborted)reply.status='cancelled';
      else if(timeout.aborted){
        reply.status='timeout';
        reply.advice='子助手超时，未取得结论。请缩小问题或直接核对资料。';
      }
    } finally {
      stop.abort();
      const {calls,elapsedMs,input,cached,output}=usage.snapshot();
      const metrics={id,role,calls,elapsedMs,input,cached,output,status:reply.status,...stats,...(via.size&&{via:[...via]})};
      host.usage?.addJob(metrics);
      await log?.({kind:'team-end',...metrics,advice:reply.advice,proofs:reply.proofs,cut:reply.cut});
    }
    host.signal.throwIfAborted();
    host.emit({time:Date.now(),kind:reply.status==='done'?'result':'error',title:label,detail:reply.advice});
    if(reply.status==='done'){
      reports.set(id,reply);
      if(!reply.cut)desk.publish(id,reply.proofs,reply.advice);
    }
    return reply;
  }

  async function dispatch(input:unknown){
    await verify();
    const snapshot=generation;
    const parsed=DELEGATION.safeParse(input);
    if(!parsed.success)return fail('用 {context, jobs:[{role,task,documents?,reports?}]} 提交 1–3 项明确任务。不得指定模型或其他工具。');
    const {context='',jobs}=parsed.data;
    const entries=[];
    const keys=new Set<string>();
    for(const job of jobs){
      if(!roles.includes(job.role))return fail('本轮只开放 '+help+'。');
      if(job.documents?.length&&!host.documents)return fail('本轮未开放文档。');
      for(const n of job.reports??[]){
        const previous=reports.get(n);
        if(!previous)return fail('只能引用本轮前一批未失效的成功报告。');
        if(!desk.current(n))return fail('所引报告的文档已更新，请重新核实。');
      }
      const docs=(job.documents??[]).map(p=>desk.index(p));
      if(docs.some(d=>!d))return fail('文档或节号不可用，重新检索目录后再委派。');
      const key=JSON.stringify([context,job]);
      if(keys.has(key))return fail('同批有完全重复的分工，请合并。');
      keys.add(key);
      const hit=dispatched.get(key);
      entries.push({job,docs,key,prior:hit&&desk.current(hit)?reports.get(hit):undefined});
    }
    const pending=entries.filter(e=>!e.prior);
    if(allocated+pending.length>maxJobs)return fail('本轮还可委派 '+(maxJobs-allocated)+' 项，已完成或失败的调用均计入上限。请自行判断或合并问题。');
    if(pending.length && remainingTime()<5_000)return fail('主任务即将结束，请按已有证据汇总，列出待核实项。');
    host.started?.();
    await host.record?.({kind:'team-delegate',jobs:entries.length});
    const output=new Map<string,Report>();
    // 同一目标小节的指针分批处理，已完成的报告可供下一位按需复用。
    let group:typeof pending=[];
    const flush=async()=>{
      if(!group.length)return;
      await verify();
      if(snapshot!==generation)return;
      // 优先完成同批已经承诺的分工。单个子助手最长 90 秒，另给主助手预留汇总时间。
      const left=remainingTime(),batches=Math.ceil((pending.length-output.size)/parallel);
      if(left<5_000)return;
      const ms=Math.min(host.timeoutMs??90_000,Math.max(1,Math.floor(left/batches)));
      const results=await Promise.allSettled(group.map(async e=>{
        const id=++allocated;
        const result=await execute(id,e.job,context,e.docs,ms);
        if(result.status==='done'&&!result.cut)dispatched.set(e.key,id);
        output.set(e.key,result);
      }));
      await verify();
      if(results.some(r=>r.status==='rejected'))throw new Error('委派中止');
      group=[];
    };
    for(const e of pending){
      if(group.length>=parallel || group.some(q=>q.job.documents?.some(ref=>
        e.job.documents?.some(b=>b.id===ref.id&&(!b.section||!ref.section||b.section===ref.section)))))await flush();
      group.push(e);
    }
    await flush();
    if(snapshot!==generation)return fail('现场已变化，已丢弃过期分析。请核对新现场。');
    const results=entries.map(e=>e.prior?{...e.prior,reused:true}:output.get(e.key)).filter((r):r is Report=>!!r);
    if(!results.length)return fail('主任务时间不足，未启动新的委派。请直接汇总。');
    return {ok:results.some(r=>r.status==='done'),data:{reports:results,remaining:maxJobs-allocated,
      ...(pending.length>output.size&&{skipped:pending.length-output.size,reason:'汇总时间已到，其余子任务未启动。'}),
      notice:'仅为本轮只读建议。proofs 记录实际查阅的工具和节号。缺证、截短或现场已变化时由主助手补核。'}};
  }
  let waiting=Promise.resolve();
  const delegate=(input:unknown)=>{
    // 只在首次尝试时要求使用工具，错误回执也必须允许主助手解释原因。
    host.attempted?.();
    // 同一回合多个并发工具调用共用限额。只有明确放进一批的独立任务可以并行。
    const run=waiting.then(()=>dispatch(input));
    waiting=run.then(()=>{},()=>{});
    return run;
  };
  async function withMessages(result:{ok:boolean;data:unknown}){
    const playerMessages=await host.playerUpdates?.();
    host.signal.throwIfAborted();
    if(!playerMessages?.length)return result;
    host.emit({time:Date.now(),kind:'result',title:'信道新消息',detail:JSON.stringify(playerMessages)});
    return {...result,playerMessages};
  }
  const handlers:Record<string,ToolHandler>={oni_delegate:async input=>withMessages(await delegate(input))};
  if(mode!=='advisor'){
    tools.oni_budget=TEAM_BUDGET_TOOL;
    handlers.oni_budget=async input=>{
      await verify();
      host.started?.();
      const result=teamBudget(input);
      await host.record?.({kind:'team-budget',ok:result.ok,...(result.ok&&{data:result.data})});
      return withMessages(result);
    };
  }
  return {tools,handlers,instructions,delegate,desk,mode,
    invalidate:()=>{generation++;reports.clear();dispatched.clear();desk.clear();},
    settle:()=>waiting,
    decisionHelp:instructions+' 决策 JSON 可单独返回 {"text":"说明分工","delegate":{"context":"共同约束","jobs":[{"role":"'+roles[0]+'","task":"具体问题"}]}}，job 可加 documents:[{id,section?}] 和 reports:[前批编号]。'+
      (mode!=='advisor'?'单独的 budget 字段可传 {unit,scope,period,condition,source,supply,committed,reserve,projects:[{name,amount}]}，只核算不下单。':''),
  };
}
