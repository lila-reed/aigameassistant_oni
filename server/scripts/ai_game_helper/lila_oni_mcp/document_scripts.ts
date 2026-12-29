import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const hash = (text:string) => createHash('sha256').update(text).digest('hex');

/** 只有审核后的计算脚本可以从这里按摘要取回。文档和工具输出不携带源码。 */
export class DocumentScripts {
  constructor(private readonly root:string) {}

  private path(key:string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw Error('脚本摘要无效');
    const dir=join(this.root,'scripts');
    if (!lstatSync(this.root).isDirectory() || !lstatSync(dir).isDirectory()) throw Error('脚本目录不可用');
    return join(dir,key+'.json');
  }

  read(key:string) {
    const file=this.path(key);
    if (!lstatSync(file).isFile()) throw Error('脚本文件不可用');
    const text=readFileSync(file,'utf8');
    if (hash(text)!==key) throw Error('已审核脚本的内容已变化');
    return JSON.parse(text) as unknown;
  }

  /** 内容寻址，修订和撤回后保留可由历史版本重新引用的样例。 */
  publish(script:object) {
    mkdirSync(this.root,{recursive:true});
    if(!lstatSync(this.root).isDirectory())throw Error('脚本目录不可用');
    mkdirSync(join(this.root,'scripts'),{recursive:true});
    const text=JSON.stringify(script);
    const key=hash(text);
    const path=this.path(key);
    if (!existsSync(path)) writeFileSync(path,text,{flag:'wx'});
    this.read(key);
    return key;
  }
}
