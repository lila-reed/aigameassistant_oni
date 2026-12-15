import { SHARED_SCOPE } from './shared_scope.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DATA_ROOT } from '@aigameassistant/sdk';
import config from '../../../config/agents/game_helper/oni_planning.json' with {type:'json'};

export const DRAFT_ROOT = join(DATA_ROOT, 'oni_helper/drafts');
const HASH = /^[a-f0-9]{64}$/;
const KEY = /^[a-f0-9]{32}$/;
export const MAX_DRAFT_BYTES = config.maxDraftBytes;
if (!Number.isSafeInteger(MAX_DRAFT_BYTES) || MAX_DRAFT_BYTES<1) throw Error('maxDraftBytes 必须是正整数');

/** 只由宿主解析存档头。未安装版本支持的旧 MOD 不允许悄悄覆盖新版本。 */
export interface DraftIdentity {
  /** 兼容旧调用，草稿按存档共享。 */
  owner?: number;
  /** MOD 分配的可靠存档号。 */
  saveId: string;
  /** 每次读档重新生成，服务器重启不变。 */
  session: string;
  /** 读档时的引用，旧 MOD 无此字段。 */
  planRefs?: Record<string,string>;
  /** 区分旧档与明确未存草稿的新版存档。 */
  planLinked?: boolean;
}

/** 正式环境用 MOD 也能读取的本机目录。测试目录完全隔离。 */
function headRoot(root:string) {
  return resolve(root)===resolve(DRAFT_ROOT) && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA,'Lila.OniMcp','plan-heads') : join(root,'heads');
}

/** 完整写入后才替换指针，游戏存档永远不会读到半份引用。 */
function atomic(path:string,text:string) {
  mkdirSync(dirname(path),{recursive:true});
  const tmp=path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(tmp,text,{encoding:'utf8',flag:'wx',mode:0o600});
    renameSync(tmp,path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

/** 版本文件不接受目录或客户端自选的历史编号。 */
function digest(text:string) {
  return createHash('sha256').update(text,'utf8').digest('hex');
}

/** 每个读档会话单独维护工作指针。保存时 MOD 将其固定在存档头中。 */
export class DraftVersions {
  private readonly folder:string;
  private readonly head?:string;
  private readonly legacy:string;
  private readonly archives:string[];
  private readonly base?:string;

  constructor(private readonly scope:DraftIdentity,root:string,private readonly limit=MAX_DRAFT_BYTES) {
    if (!KEY.test(scope.saveId)) throw Error('无效规划身份');
    this.folder = join(root, 'saves', scope.saveId);
    this.legacy = join(this.folder, 'plan_drafts.json');
    this.archives = !existsSync(root) ? [] : readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^owner_\d+$/.test(entry.name))
      .map(entry => join(root, entry.name, scope.saveId));
    if (scope.planRefs!==undefined) {
      if (!KEY.test(scope.session)) throw Error('读档会话无效');
      // MOD 存档头保留数字槽位格式。所有新写入只使用同一个槽位。
      this.head = join(headRoot(root), scope.saveId, scope.session, SHARED_SCOPE+'.ref');
      const refs = Object.values(scope.planRefs);
      this.base = scope.planRefs[String(SHARED_SCOPE)] ?? refs.find(hash => HASH.test(hash) &&
        this.archives.some(folder => existsSync(join(folder, 'versions', hash + '.json')))) ?? refs[0];
      if (this.base!==undefined && !HASH.test(this.base)) throw Error('存档规划引用无效');
    }
  }

  /** 本次会话的编辑优先，否则只使用本次读档引用。 */
  private current() {
    return this.head && existsSync(this.head) ? readFileSync(this.head,'utf8').trim() : this.base;
  }

  /** 校验正文完整性。迁移前的旧存档首次访问时发布原有本地草稿。 */
  read(version?:string):string|undefined {
    const hash=version ?? this.current();
    if (hash===undefined) {
      if (this.scope.planLinked) return;
      const path = existsSync(this.legacy) ? this.legacy : this.archives
        .map(folder => join(folder, 'plan_drafts.json')).filter(file => existsSync(file))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
      if (!path) return;
      const legacy = readFileSync(path, 'utf8');
      if (this.head) {
        // 同一份旧草稿可能被多个旧存档载入，迁移时分配独立版本，避免跨会话回收。
        const migrated=JSON.stringify({...JSON.parse(legacy),revision:randomUUID()});
        if (Buffer.byteLength(migrated)<=this.limit) this.publish(migrated);
      }
      return legacy;
    }
    if (!HASH.test(hash)) throw Error('规划版本无效');
    const path = [this.folder, ...this.archives].map(folder => join(folder, 'versions', hash + '.json')).find(file => existsSync(file));
    if (!path) throw Error('本机缺少存档引用的规划版本，请恢复本地草稿备份。');
    const text=readFileSync(path,'utf8');
    if (digest(text)!==hash) throw Error('本地规划版本校验失败，已停止写入。');
    return text;
  }

  /** 仅在核验玩家同意的目标档后，用于标识目标档当时的版本。 */
  checkpoint() { return this.base; }

  /** 更新前校验实际 UTF-8 文件大小。未保存的中间版本在换指针后回收。 */
  publish(text:string) {
    const bytes=Buffer.byteLength(text);
    if (bytes>this.limit) throw Error('规划草稿 '+bytes+' 字节超过上限 '+this.limit+' 字节，本次未写入。必须先清理无用内容并简化草稿，再重试。');
    if (!this.head) return atomic(this.legacy,text);
    const hash=digest(text);
    const previous=this.current();
    if (hash===previous) return;
    const file=join(this.folder,'versions',hash+'.json');
    const created=!existsSync(file);
    if (created) atomic(file,text);
    else this.read(hash);
    try { atomic(this.head,hash); }
    catch(error) { if(created) unlinkSync(file); throw error; }
    if (!previous || previous===this.base || !HASH.test(previous)) return;
    const pin=join(dirname(this.head),SHARED_SCOPE+'.'+previous+'.saved');
    if (!existsSync(pin)) {
      try { unlinkSync(join(dirname(file),previous+'.json')); } catch { /* 回收失败不撤销已发布版本。 */ }
    }
  }
}

/** 按钮触发的统计。仅遍历草稿、历史版本及本机引用，不跟随符号链接。 */
export async function draftUsage(root=DRAFT_ROOT) {
  let files=0,bytes=0;
  async function visit(path:string):Promise<void> {
    const entries=await readdir(path,{withFileTypes:true}).catch(error=>{
      if(error.code==='ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      const file=join(path,entry.name);
      if(entry.isDirectory()) await visit(file);
      if(!entry.isFile()) continue;
      const info=await stat(file).catch(error=>{if(error.code!=='ENOENT') throw error;});
      if(info){ files++; bytes+=info.size; }
    }
  }
  await visit(root);
  const refs=headRoot(root);
  if (refs!==join(root,'heads')) await visit(refs);
  return {bytes,files,maxDraftBytes:MAX_DRAFT_BYTES};
}
