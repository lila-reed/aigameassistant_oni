import {createHash} from 'node:crypto';
import {appendFile,mkdir,open} from 'node:fs/promises';
import {join} from 'node:path';

// 只保存调用序号、工具和文档操作，不保存问题、参数、回执或存档名。
const operations=new Set(['search','quick','overview','outline','read','read_section','calculate']);
const methodName=/^oni_[a-z0-9_]{1,64}$/;
function file(root:string,save:string){
  return join(root,'tool_statistics',createHash('sha256').update(save).digest('hex')+'.log');
}
function classify(entry:object){
  const e=entry as {kind?:string;method?:string;tool?:string;arguments?:{op?:string};op?:string};
  const child=e.kind==='team-tool';
  const method=child?e.tool:e.kind==='tool-call'?e.method:e.kind==='team-budget'?'oni_budget':
    e.kind==='team-delegate'?'oni_delegate':undefined;
  if(typeof method!=='string'||!methodName.test(method))return;
  const op=child?e.op:e.arguments?.op;
  return [method,method==='oni_documents'&&op&&operations.has(op)?op:'other',child?1:0] as const;
}

/** 同一任务按业务事件顺序写入，多个来源共用同档台账。 */
export function taskStatistics(root:string,id:string){
  let seq=0;
  let pending=Promise.resolve();
  return (save:string|undefined,entry:object)=>{
    const call=classify(entry);
    if(!save||!call)return;
    const line=JSON.stringify([id,++seq,...call])+'\n';
    pending=pending.then(async()=>{
      await mkdir(join(root,'tool_statistics'),{recursive:true});
      await appendFile(file(root,save),line,{mode:0o600});
    }).catch(()=>{console.warn('本档工具统计写入失败，部分调用可能缺失。');});
    return pending;
  };
}

function empty(){
  return {total:0,team:0,methods:{} as Record<string,number>,documents:{} as Record<string,number>,partial:false};
}

/** 只缓存活动档的数字。按字节增量读，半行留到下次，历史导入按任务序号去重。 */
export class ToolStatistics {
  private current?:{path:string;offset:number;last:Map<string,number>;counts:ReturnType<typeof empty>};
  private pending=Promise.resolve();
  constructor(private readonly root:string){}
  read(save:string){
    const result=this.pending.then(()=>this.update(file(this.root,save)));
    this.pending=result.then(()=>{},()=>{});
    return result;
  }
  private async update(path:string){
    let handle;
    try{
      handle=await open(path,'r');
      const {size}=await handle.stat();
      if(this.current?.path!==path||this.current.offset>size)
        this.current={path,offset:0,last:new Map(),counts:empty()};
      const state=this.current;
      const {counts,last}=state;
      while(state.offset<size){
        const buf=Buffer.alloc(Math.min(size-state.offset,65536));
        const {bytesRead}=await handle.read(buf,0,buf.length,state.offset);
        const end=buf.lastIndexOf(10,bytesRead-1)+1;
        if(!end){
          if(bytesRead===65536){counts.partial=true;state.offset+=bytesRead;continue;}
          break;
        }
        for(const line of buf.toString('utf8',0,end-1).split('\n')){
          try{
            const [task,n,method,op,child]=JSON.parse(line);
            if(typeof task!=='string'||!Number.isSafeInteger(n)||n<1||typeof method!=='string'||!methodName.test(method))
              throw Error();
            const previous=last.get(task)??0;
            if(n<=previous)continue;
            if(n!==previous+1)counts.partial=true;
            last.set(task,n);
            counts.total++;
            if(child===1)counts.team++;
            counts.methods[method]=(counts.methods[method]??0)+1;
            if(method==='oni_documents'){
              const key=operations.has(op)?op:'other';
              counts.documents[key]=(counts.documents[key]??0)+1;
            }
          }catch{counts.partial=true;}
        }
        state.offset+=end;
      }
      return structuredClone(counts);
    }catch(error){
      if((error as NodeJS.ErrnoException).code==='ENOENT'){this.current=undefined;return empty();}
      return null;
    }finally{await handle?.close().catch(()=>{});}
  }
}
