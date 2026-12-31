import type { OniTransport } from './transport.js';
import { z } from 'zod';

type World = {
  id:number; inventoryReady:boolean; rows:unknown[]; sampleSeconds:number;
  foodKcal?:number|null; batteryJ?:number|null;
};
type Snapshot = { session:string;cycle:number;worlds:World[];catalog:unknown[];crew:unknown[] };
type Readings = {
  inventory?:{seconds:number;rows:unknown[]};
  foodKcal?:{seconds:number;value:number};
  batteryJ?:{seconds:number;value:number};
};
const identity={session:z.string().min(1).max(128),revision:z.int().min(0).max(2147483647)};
const id=z.string().regex(/^[a-f0-9]{32}$/);
const rule={...identity,op:z.literal('set'),id:id.optional(),world:z.int().min(0).max(2147483647),
  comparison:z.enum(['lt','gt']),threshold:z.number().min(0).max(1e15)};
const changeSchema=z.union([
  z.strictObject({...rule,metric:z.enum(['amount','total']),item:z.string().trim().min(1).max(128)}),
  z.strictObject({...rule,metric:z.enum(['foodKcal','batteryJ'])}),
  z.strictObject({...identity,op:z.literal('enabled'),id,enabled:z.boolean()}),
  z.strictObject({...identity,op:z.literal('remove'),id}),
  z.strictObject({...identity,op:z.literal('planning'),enabled:z.boolean()}),
]);
type Report = { session:string;cycle:number;cycles:number[];report:unknown };
type Response = { status:number; body:object };
const fail=(status:number,error:string):Response=>({status,body:{error}});

/** 页面读取与玩家的规则操作分开。监控在游戏运行，不需要网页或模型持续在线。 */
export class Dashboard {
  private pending?:Promise<Response>;
  private last?:{expires:number;result:Response};
  private session?:string;
  private cycle?:number;
  private readonly reports=new Map<string,Promise<Response>>();
  private readings=new Map<number,Readings>();
  private readingsSession?:string;

  constructor(private readonly transport:Pick<OniTransport,'call'|'status'> & Partial<Pick<OniTransport,'stockMonitor'>>) {}

  async change(input:unknown):Promise<Response>{
    const parsed=changeSchema.safeParse(input);
    if(!parsed.success)return fail(400,'请检查监控地点、项目、阈值和单位。');
    if(!this.transport.stockMonitor)return fail(503,'此连接不支持监控设置。');
    if(parsed.data.session!==this.session)return fail(409,'存档已切换，请刷新看板后重试。');
    try{
      const result=await this.transport.stockMonitor(parsed.data,AbortSignal.timeout(5000));
      const data=result.data as {session?:string;monitor?:unknown;error?:string};
      if(!result.ok || !data?.monitor || data.session!==parsed.data.session || this.session!==data.session){
        const message=typeof data?.error==='string'&&/^[\u4e00-\u9fff]/.test(data.error)?data.error:'游戏未确认设置，请刷新后核对。';
        return fail(409,message);
      }
      return {status:200,body:data};
    }catch{return fail(503,'连接中断，请刷新后核对游戏中的规则。');}
    finally{
      // 等待修改前发出的快照落地，避免确认后立刻读回旧配置。
      if(this.pending)await this.pending;
      this.last=undefined;
    }
  }

  // 只为页面保留本次读档中各地点的上次有效样本。历史样本从不传回游戏参与判定。
  private withReadings(data:Snapshot){
    if(this.readingsSession!==data.session){
      this.readings.clear();
      this.readingsSession=data.session;
    }
    const next=new Map<number,Readings>();
    const worlds=data.worlds.map(world=>{
      const previous=this.readings.get(world.id)??{};
      const readings={...previous},fallback:Readings={};
      const seconds=world.sampleSeconds;
      if(world.inventoryReady && Array.isArray(world.rows) && Number.isFinite(seconds))
        readings.inventory={seconds,rows:world.rows};
      else if(!world.inventoryReady)fallback.inventory=previous.inventory;
      for(const key of ['foodKcal','batteryJ'] as const){
        const value=world[key];
        if(world.inventoryReady && typeof value==='number' && Number.isFinite(value) && Number.isFinite(seconds))
          readings[key]={seconds,value};
        else fallback[key]=previous[key];
      }
      next.set(world.id,readings);
      return {...world,fallback};
    });
    this.readings=next;
    return {...data,worlds};
  }

  async read(params:URLSearchParams):Promise<Response>{
    const report=params.get('report');
    if(!report && !params.size){
      if(this.last && Date.now()<this.last.expires)return this.last.result;
      // 多窗口打开时共享同一个主线程请求。只在有页面访问时更新。
      return this.pending??=this.live().then(result=>{
        this.last={result,expires:Date.now()+1800};
        return result;
      }).finally(()=>{this.pending=undefined;});
    }
    if(params.size!==2 || !report || !params.has('session') || !/^(latest|[1-9]\d{0,7})$/.test(report))
      return fail(400,'请选择有效的历史周期。');
    if(!this.session || params.get('session')!==this.session)return fail(409,'游戏会话已更换，请刷新看板。');
    const key=this.session+'/'+this.cycle+'/'+report;
    const pending=this.reports.get(key);
    if(pending)return pending;
    const promise=this.history(this.session,this.cycle!,report).then(result=>{
      if(result.status!==200)this.reports.delete(key);
      return result;
    });
    if(this.reports.size>=12)this.reports.delete(this.reports.keys().next().value!);
    this.reports.set(key,promise);
    return promise;
  }

  private async query(group:'dashboard'|'dashboard_report',cycle?:number){
    const result=await this.transport.call('oni_query',{queries:[{group,...(cycle==null?{}:{cycle})}]},AbortSignal.timeout(4500));
    const row=(result.data as {results?:{group?:string;data?:unknown}[]})?.results?.[0];
    if(!result.ok || row?.group!==group || !row.data)throw Error('no data');
    return row.data;
  }

  private async live():Promise<Response>{
    try{
      const data=await this.query('dashboard') as Snapshot;
      if(!data.session || !Number.isInteger(data.cycle) || !Array.isArray(data.worlds) || !Array.isArray(data.crew) || !Array.isArray(data.catalog))
        throw Error('invalid snapshot');
      if(this.session!==data.session || this.cycle!==data.cycle)this.reports.clear();
      this.session=data.session;
      this.cycle=data.cycle;
      return {status:200,body:this.withReadings(data)};
    }catch{
      this.session=undefined;
      this.reports.clear();
      const status=await this.transport.status().catch(()=>undefined);
      if(status?.state==='playing')return fail(503,'看板读数暂不可用，请检查是否已加载 0.55.0 或更新版本的助手 MOD。');
      return fail(503,status?.state==='menu'?'请先载入殖民地，读档完成后将自动连接。':'等待游戏连接，请确认缺氧和助手 MOD 已启动。');
    }
  }

  private async history(session:string,current:number,report:string):Promise<Response>{
    try{
      const data=await this.query('dashboard_report',report==='latest'?undefined:Number(report)) as Report;
      if(session!==this.session || current!==this.cycle || data.session!==session || data.cycle!==current)
        return fail(409,'存档或周期已变化，请等待下一次刷新。');
      if(!Array.isArray(data.cycles))throw Error('invalid history');
      return {status:200,body:data};
    }catch{return fail(503,'暂时无法读取游戏的周期报告。');}
  }
}
