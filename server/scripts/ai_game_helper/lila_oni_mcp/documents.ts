import { DATA_ROOT } from '@aigameassistant/sdk';
import { ENGINEERING, matchesDimensions, type Engineering } from './engineering.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIBRARY_ROOT = join(DATA_ROOT, 'oni_helper', 'library');
const GUIDE_PATH = fileURLToPath(new URL('../../../config/agents/game_helper/oni_library/guide.md', import.meta.url));
const MAX_TEXT = 24_000;
const MAX_TITLE = 100;
const MAX_KEYWORDS = 24;
const MAX_KEYWORD = 64;
const MAX_SUMMARY = 800;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VERSION = /^[0-9a-f]{64}$/;

/** 供 Agent 按需检索的索引字段。id 同时是正文文件的固定名称。 */
export interface DocumentIndexEntry {
  id: string;
  title: string;
  keywords: string[];
  summary: string;
}

interface StoredDocumentEntry extends DocumentIndexEntry {
  managedMetadata?: Record<string, unknown>;
}

export interface ManagedDocument {
  id: string;
  title: string;
  keywords: string[];
  text: string;
  metadata: Record<string, unknown>;
}

export interface DocumentGuidance {
  environment: string[];
  difficulty: 'all' | Record<string, string>;
  theory?: true;
  script?: boolean;
  version: number;
  builds?: string[];
  difficultyPending?: boolean;
  review?: string;
  engineering?: Engineering;
  confidence?: unknown;
  acceptance?: unknown;
  verification?: unknown;
  unavailableReferences?: string[];
}

/** 仅管理员可见的服务器路径和并发校验版本。 */
export interface ListedDocument extends DocumentIndexEntry {
  path: string;
  version: string;
  managed?: true;
  archived?: boolean;
  guidance?: DocumentGuidance;
}

/** 选中一篇文档后才读取对应的 Markdown 原文。 */
export interface ReadDocument extends ListedDocument {
  text: string;
}

export interface DocumentContent {
  title: string;
  keywords: string[];
  summary: string;
  text: string;
}

type ChangeInput =
  | { action: 'create'; title: string; keywords: string[]; summary: string; text: string }
  | { action: 'update'; id: string; version: string; title: string; keywords: string[]; summary: string; text: string }
  | { action: 'delete'; id: string; version: string };

/** 玩家文档独立存储，元数据在 index.json，正文是纯 Markdown。 */
export class DocumentLibrary {
  readonly indexPath: string;
  readonly root: string;
  readonly documentsPath: string;

  constructor(root = LIBRARY_ROOT) {
    this.root = resolve(root);
    this.indexPath = resolve(this.root, 'index.json');
    this.documentsPath = resolve(this.root, 'documents');
  }

  /** 元数据列表含绝对正文路径和基于索引/文件状态的并发版本。 */
  list(): ListedDocument[] {
    const { entries, stats } = this.snapshot();
    return entries.map(entry => this.listed(entry, stats.get(entry.id)!));
  }

  /** 按 UUID 读取原文，不接收文件路径。 */
  read(id: string): ReadDocument {
    assertUuid(id);
    const { entries } = this.snapshot();
    const entry = entries.find(item => item.id === id.toLowerCase());
    if (!entry) throw new Error('找不到该文档');
    if (entry.managedMetadata?.archived === true) throw new Error('已归档文档不可读取');
    const body = this.readBodySnapshot(entry.id);
    const expected = entry.managedMetadata?.bodyHash;
    if (expected !== undefined && expected !== createHash('sha256').update(body.text).digest('hex'))
      throw new Error('短文档正文与审核版本不匹配');
    const doc=this.listed(entry, body.stat);
    if (doc.guidance && entry.managedMetadata?.engineering)
      doc.guidance.engineering=ENGINEERING.parse(entry.managedMetadata.engineering);
    return { ...doc, text: body.text };
  }

  /** 按标题、关键字和摘要搜索，正文和文件路径不会进入候选或结果。 */
  search(query: string, dimensions?: Engineering['dimensions'], allowed?: (id: string, guidance?: DocumentGuidance) => boolean,
    purpose:SearchPurpose='lookup'): Array<DocumentIndexEntry & { managed?: true; guidance?: DocumentGuidance }> {
    if (typeof query !== 'string') throw new Error('检索词必须是文本');
    if (query.length > 160) throw new Error('检索词不能超过 160 字');
    if (!query.trim()) return [];
    this.assertNoWriteLock();
    const eligible=this.readIndex().filter(({id,managedMetadata:metadata})=>{
      if (!metadata) return !dimensions;
      if (metadata.archived || (allowed && !allowed(id,publicGuidance(metadata).guidance))) return false;
      if (!dimensions) return true;
      const actual=ENGINEERING.safeParse(metadata.engineering);
      return actual.success && matchesDimensions(actual.data.dimensions,dimensions);
    });
    const matches=dimensions && query.trim()==='列表' ? eligible.slice(0,8) : rankDocuments(query,eligible,undefined,purpose);
    return matches.map(entry => {
      const { managedMetadata: _metadata, ...publicEntry } = entry;
      return entry.managedMetadata ? { ...publicEntry, managed: true as const, ...publicGuidance(entry.managedMetadata) } : publicEntry;
    });
  }

  /** 不接触现场时仅查无难度和沙盒限制的公共资料。在排序前筛选，直接按编号读取也须通过相同条件。 */
  reader(allowed: (id:string, guidance?:DocumentGuidance)=>boolean = (_, guidance) =>
    guidance?.difficulty === 'all' && !guidance.environment.some(condition=>/沙盒实验|仅沙盒/.test(condition))): Pick<DocumentLibrary,'search'|'read'> {
    return {
      search:(query,dimensions,_,purpose)=>this.search(query,dimensions,allowed,purpose),
      read:id=>{
        const doc=this.read(id);
        if(doc.managed && !allowed(doc.id,doc.guidance))throw Error('当前存档不满足文档适用条件');
        return doc;
      }
    };
  }

  /** 内部托管文档读取接口，metadata 仅供调用方审核，绝不进入普通 API。 */
  managed(): ManagedDocument[] {
    const { entries } = this.snapshot();
    return entries.filter(entry => entry.managedMetadata).map(entry => ({
      id: entry.id, title: entry.title, keywords: [...entry.keywords],
      text: this.readBodySnapshot(entry.id).text, metadata: structuredClone(entry.managedMetadata!),
    }));
  }

  /** 以 metadata.version 做乐观并发校验；允许补偿写回任意版本号。 */
  writeManaged(id: string, content: DocumentContent | null, metadata: Record<string, unknown>, expectedVersion: number | null): void {
    const normalizedId = parseId(id);
    if (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) throw new Error('托管文档预期版本无效');
    const cleanMetadata = parseManagedMetadata(metadata);
    const cleanContent = content === null ? null : validateDocumentContent(content);
    this.withLock(() => {
      const { entries } = this.snapshot(true);
      const position = entries.findIndex(entry => entry.id === normalizedId);
      const current = position >= 0 ? entries[position] : undefined;
      if (expectedVersion === null ? !!current : !current || current.managedMetadata?.version !== expectedVersion)
        throw new Error('托管文档版本已变化');
      if (current && !current.managedMetadata) throw new Error('普通文档不能由托管接口覆盖');
      if (cleanContent && entries.some((entry, index) => index !== position && !entry.managedMetadata && titleKey(entry.title) === titleKey(cleanContent.title)))
        throw new Error('已存在同名普通文档');
      if (!cleanContent && !current) throw new Error('找不到该托管文档');
      const next = entries.slice();
      if (cleanContent) {
        const entry: StoredDocumentEntry = { id: normalizedId, title: cleanContent.title, keywords: cleanContent.keywords, summary: cleanContent.summary, managedMetadata: cleanMetadata };
        if (position >= 0) next[position] = entry; else next.push(entry);
      } else next.splice(position, 1);
      this.commitManaged(next, normalizedId, cleanContent?.text ?? null);
    });
  }

  private commitManaged(next: StoredDocumentEntry[], id: string, text: string | null) {
    const bodyPath = this.bodyPath(id);
    const bodyBackup = this.backupPath(bodyPath);
    const bodyTemp = text === null ? undefined : this.writeTemp(this.documentsPath, '.document-', text);
    let indexTemp: string;
    try { indexTemp = this.writeTemp(this.root, '.index-', serializeIndex(next)); }
    catch (error) { if (bodyTemp) this.safeUnlink(bodyTemp); throw error; }
    let bodyMoved = false;
    let bodyInstalled = false;
    try {
      if (existsSync(bodyPath)) { this.assertRegularFile(bodyPath); renameSync(bodyPath, bodyBackup); bodyMoved = true; }
      else if (text === null) throw new Error('托管文档正文不存在');
      if (bodyTemp) { renameSync(bodyTemp, bodyPath); bodyInstalled = true; }
      this.replaceIndex(indexTemp);
    } catch (error) {
      if (bodyTemp) this.safeUnlink(bodyTemp);
      this.safeUnlink(indexTemp);
      if (bodyInstalled) this.safeUnlink(bodyPath);
      if (bodyMoved) renameSync(bodyBackup, bodyPath);
      throw error;
    }
    if (bodyMoved) this.bestEffortUnlink(bodyBackup);
  }

  /** 创建、更新或删除一条文档，并原子维护索引和正文。 */
  change(input: unknown): { id: string } {
    const change = parseChange(input);
    return this.withLock(() => this.applyChange(change));
  }

  private applyChange(change: ChangeInput): { id: string } {
    const { entries, stats } = this.snapshot(true);
    if (change.action === 'create') {
      const id = randomUUID();
      const entry: DocumentIndexEntry = { id, title: change.title, keywords: change.keywords, summary: change.summary };
      if (entries.some(item => titleKey(item.title) === titleKey(entry.title))) throw new Error('已存在同名文档');
      const next = [...entries, entry];
      const bodyPath = this.bodyPath(id);
      const bodyTemp = this.writeTemp(this.documentsPath, '.document-', change.text);
      let indexTemp: string;
      try { indexTemp = this.writeTemp(this.root, '.index-', serializeIndex(next)); }
      catch (error) { this.safeUnlink(bodyTemp); throw error; }
      let bodyInstalled = false;
      try {
        if (existsSync(bodyPath)) throw new Error('文档编号冲突');
        renameSync(bodyTemp, bodyPath);
        bodyInstalled = true;
        this.replaceIndex(indexTemp);
      } catch (error) {
        this.safeUnlink(bodyTemp);
        this.safeUnlink(indexTemp);
        if (bodyInstalled) this.safeUnlink(bodyPath);
        throw error;
      }
      return { id };
    }

    const id = change.id.toLowerCase();
    const position = entries.findIndex(item => item.id === id);
    if (position < 0) throw new Error('找不到该文档');
    const current = entries[position];
    if (current.managedMetadata) throw new Error('托管文档只能由内部托管接口维护');
    const currentStat = stats.get(id);
    if (!currentStat || this.version(current, currentStat) !== change.version) throw new Error('文档已变更，请重新读取后再修改');
    if (change.action === 'delete') {
      const bodyPath = this.bodyPath(id);
      const bodyBackup = this.backupPath(bodyPath);
      const indexTemp = this.writeTemp(this.root, '.index-', serializeIndex(entries.filter(item => item.id !== id)));
      let bodyMoved = false;
      try {
        if (this.version(current, this.fileStat(bodyPath)) !== change.version) throw new Error('文档已变更，请重新读取后再删除');
        renameSync(bodyPath, bodyBackup);
        bodyMoved = true;
        this.replaceIndex(indexTemp);
      } catch (error) {
        this.safeUnlink(indexTemp);
        if (bodyMoved) renameSync(bodyBackup, bodyPath);
        throw error;
      }
      this.bestEffortUnlink(bodyBackup);
      return { id };
    }

    if (current.managedMetadata) throw new Error('托管文档只能由内部托管接口维护');
    if (entries.some((item, index) => index !== position && titleKey(item.title) === titleKey(change.title)))
      throw new Error('已存在同名文档');
    const nextEntry: DocumentIndexEntry = {
      id, title: change.title, keywords: change.keywords, summary: change.summary,
    };
    const next = entries.slice();
    next[position] = nextEntry;
    const bodyPath = this.bodyPath(id);
    const bodyBackup = this.backupPath(bodyPath);
    const bodyTemp = this.writeTemp(this.documentsPath, '.document-', change.text);
    let indexTemp: string;
    try { indexTemp = this.writeTemp(this.root, '.index-', serializeIndex(next)); }
    catch (error) { this.safeUnlink(bodyTemp); throw error; }
    let bodyMoved = false;
    let bodyInstalled = false;
    try {
      // 修改前读取所选正文并复核版本，不读取其他文档的正文。
      const oldBody = this.readBodySnapshot(id);
      if (this.version(current, oldBody.stat) !== change.version)
        throw new Error('文档已变更，请重新读取后再修改');
      if (this.version(current, this.fileStat(bodyPath)) !== change.version)
        throw new Error('文档已变更，请重新读取后再修改');
      renameSync(bodyPath, bodyBackup);
      bodyMoved = true;
      renameSync(bodyTemp, bodyPath);
      bodyInstalled = true;
      this.replaceIndex(indexTemp);
    } catch (error) {
      this.safeUnlink(bodyTemp);
      this.safeUnlink(indexTemp);
      if (bodyInstalled) this.safeUnlink(bodyPath);
      if (bodyMoved) renameSync(bodyBackup, bodyPath);
      throw error;
    }
    this.bestEffortUnlink(bodyBackup);
    return { id };
  }

  private snapshot(insideWrite = false): { entries: StoredDocumentEntry[]; stats: Map<string, Stats> } {
    if (!insideWrite) this.assertNoWriteLock();
    const entries = this.readIndex();
    const expected = new Set(entries.map(entry => entry.id));
    const stats = new Map<string, Stats>();
    let names: string[] = [];
    try {
      this.assertDirectory(this.documentsPath);
      names = readdirSync(this.documentsPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (entries.length) throw new Error('文档索引有记录但 documents 目录不存在');
    }
    const actual = new Set<string>();
    for (const name of names) {
      if (name === '.gitkeep') continue;
      if (!name.endsWith('.md')) throw new Error(`documents 中有非 Markdown 文件：${name}`);
      const id = name.slice(0, -3).toLowerCase();
      assertUuid(id);
      if (!expected.has(id)) throw new Error(`Markdown 正文没有对应的索引记录：${name}`);
      actual.add(id);
      stats.set(id, this.fileStat(this.bodyPath(id)));
    }
    for (const id of expected) if (!actual.has(id)) throw new Error(`索引记录缺少 Markdown 正文：${id}`);
    return { entries, stats };
  }

  private readIndex(): StoredDocumentEntry[] {
    try {
      this.assertDirectory(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    try {
      this.assertRegularFile(this.indexPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(readFileSync(this.indexPath, 'utf8')); }
    catch { throw new Error('文档索引 JSON 格式无效'); }
    if (!Array.isArray(value)) throw new Error('文档索引必须是数组');
    const entries = value.map((item, index) => parseIndexEntry(item, index));
    if (new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('文档索引有重复 UUID');
    const ordinaryTitles = entries.filter(item => !item.managedMetadata).map(item => titleKey(item.title));
    if (new Set(ordinaryTitles).size !== ordinaryTitles.length) throw new Error('文档索引有重复标题');
    if (entries.some(item => item.managedMetadata && ordinaryTitles.includes(titleKey(item.title)))) throw new Error('普通文档与托管文档不能同名');
    return entries;
  }

  private readBodySnapshot(id: string): { text: string; stat: Stats } {
    const file = this.bodyPath(id);
    this.assertRegularFile(file);
    const fd = openSync(file, 'r');
    try {
      const before = fstatSync(fd);
      const text = readFileSync(fd, 'utf8');
      const after = fstatSync(fd);
      const pathAfter = lstatSync(file);
      if (!before.isFile() || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
          !pathAfter.isFile() || pathAfter.isSymbolicLink() || pathAfter.ino !== after.ino || pathAfter.dev !== after.dev)
        throw new Error('读取期间文档正文发生变化');
      if (!text.trim() || text.length > MAX_TEXT || text.includes('\0'))
        throw new Error(`Markdown 正文必须为 1 至 ${MAX_TEXT} 字符`);
      return { text, stat: after };
    } finally {
      closeSync(fd);
    }
  }

  private listed(entry: DocumentIndexEntry, stat: Stats): ListedDocument {
    const stored = entry as StoredDocumentEntry;
    const { managedMetadata: _managedMetadata, ...publicEntry } = stored;
    return {
      ...publicEntry,
      keywords: [...entry.keywords],
      path: this.bodyPath(entry.id),
      version: this.version(entry, stat),
      ...(stored.managedMetadata ? { managed: true as const, ...(stored.managedMetadata.archived === true ? { archived: true } : {}) } : {}),
      ...publicGuidance(stored.managedMetadata),
    };
  }

  private version(entry: DocumentIndexEntry, stat: Stats): string {
    return createHash('sha256').update(JSON.stringify(entry)).update('\0')
      .update([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')).digest('hex');
  }

  private fileStat(path: string): Stats {
    return this.assertRegularFile(path);
  }

  private bodyPath(id: string): string {
    assertUuid(id);
    const path = resolve(this.documentsPath, `${id.toLowerCase()}.md`);
    if (dirname(path) !== this.documentsPath) throw new Error('文档路径越界');
    return path;
  }

  private ensureDirectories() {
    if (!existsSync(this.root)) mkdirSync(this.root, { recursive: true });
    this.assertDirectory(this.root);
    if (!existsSync(this.documentsPath)) mkdirSync(this.documentsPath);
    this.assertDirectory(this.documentsPath);
  }

  private assertNoWriteLock() {
    if (existsSync(`${this.indexPath}.lock`)) throw new Error('文档库正在被其他写入占用');
  }

  private assertDirectory(path: string) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('文档库目录不能是符号链接或特殊文件');
  }

  private assertRegularFile(path: string) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('文档库文件不能是符号链接或特殊文件');
    return stat;
  }

  private writeTemp(directory: string, prefix: string, text: string): string {
    const path = join(directory, prefix + randomUUID() + '.tmp');
    const fd = openSync(path, 'wx');
    try {
      try { writeFileSync(fd, text, 'utf8'); }
      finally { closeSync(fd); }
    } catch (error) {
      this.safeUnlink(path);
      throw error;
    }
    return path;
  }

  /** 临时索引在同一目录，直接重命名替换以免旧文件先被移走。 */
  private replaceIndex(temp: string) {
    if (existsSync(this.indexPath)) this.assertRegularFile(this.indexPath);
    renameSync(temp, this.indexPath);
  }

  private backupPath(path: string) {
    return `${path}.${randomUUID()}.bak`;
  }

  private safeUnlink(path: string) {
    try { unlinkSync(path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private bestEffortUnlink(path: string) {
    try { unlinkSync(path); } catch { /* 备份清理失败时保留备份，不把已提交的变更报告为失败。 */ }
  }

  private withLock<T>(operation: () => T): T {
    this.ensureDirectories();
    const lock = `${this.indexPath}.lock`;
    let fd: number;
    try { fd = openSync(lock, 'wx'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('文档库正在被其他写入占用');
      throw error;
    }
    try { return operation(); }
    finally {
      closeSync(fd);
      this.safeUnlink(lock);
    }
  }
}

/** 所有 Agent 先读唯一指引，公共资料按需查阅，索引不自动附加。 */
export function documentGuide(): string {
  const guide = guideFile();
  return `开始工作前必须先阅读以下唯一指引。\n\n${guide.text}`;
}

/** 管理页只读展示指引的原始内容和服务器绝对路径。 */
export function guideFile(): { path: string; text: string } {
  const stat = lstatSync(GUIDE_PATH);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('缺氧文档指引必须是普通文件');
  if (stat.size > 64_000) throw new Error('缺氧文档指引超过大小限制');
  return { path: GUIDE_PATH, text: readFileSync(GUIDE_PATH, 'utf8') };
}

function parseChange(input: unknown): ChangeInput {
  if (!isRecord(input) || typeof input.action !== 'string') throw new Error('文档变更格式无效');
  const action = input.action;
  const expected = action === 'create'
    ? ['action', 'title', 'keywords', 'summary', 'text']
    : action === 'update'
      ? ['action', 'id', 'version', 'title', 'keywords', 'summary', 'text']
      : action === 'delete'
        ? ['action', 'id', 'version']
        : [];
  if (!expected.length || !hasExactKeys(input, expected)) throw new Error('文档变更字段无效');
  if (action === 'delete') {
    const id = parseId(input.id);
    const version = parseVersion(input.version);
    return { action, id, version };
  }
  const title = parseBoundedText(input.title, '标题', 1, MAX_TITLE);
  const keywords = parseKeywords(input.keywords);
  const summary = parseBoundedText(input.summary, '摘要', 1, MAX_SUMMARY);
  const text = parseBody(input.text);
  if (action === 'create') return { action, title, keywords, summary, text };
  if (action === 'update')
    return { action, id: parseId(input.id), version: parseVersion(input.version), title, keywords, summary, text };
  throw new Error('文档变更类型无效');
}

/** 复用文档存储端的字段规则，供训练拟稿预检但不产生文件写入。 */
export function validateDocumentContent(input: unknown): DocumentContent {
  if (!isRecord(input) || !hasExactKeys(input, ['title', 'keywords', 'summary', 'text']))
    throw new Error('文档内容字段无效');
  return {
    title: parseBoundedText(input.title, '标题', 1, MAX_TITLE),
    keywords: parseKeywords(input.keywords),
    summary: parseBoundedText(input.summary, '摘要', 1, MAX_SUMMARY),
    text: parseBody(input.text),
  };
}

function parseIndexEntry(value: unknown, index: number): StoredDocumentEntry {
  if (!isRecord(value) || !['id', 'title', 'keywords', 'summary'].every(key => Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !['id', 'title', 'keywords', 'summary', 'managedMetadata'].includes(key)))
    throw new Error(`文档索引第 ${index + 1} 条字段无效`);
  const entry: StoredDocumentEntry = {
    id: parseId(value.id),
    title: parseBoundedText(value.title, '标题', 1, MAX_TITLE),
    keywords: parseKeywords(value.keywords),
    summary: parseBoundedText(value.summary, '摘要', 1, MAX_SUMMARY),
  };
  if (value.managedMetadata !== undefined) entry.managedMetadata = parseManagedMetadata(value.managedMetadata);
  return entry;
}

function parseManagedMetadata(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !Number.isSafeInteger(value.version) || (value.version as number) < 0)
    throw new Error('托管文档 metadata 无效');
  if (value.archived !== undefined && typeof value.archived !== 'boolean') throw new Error('托管文档 archived 无效');
  const encoded = JSON.stringify(value);
  if (encoded === undefined || encoded.length > 64_000) throw new Error('托管文档 metadata 超过大小限制');
  return JSON.parse(encoded) as Record<string, unknown>;
}

function publicGuidance(metadata: Record<string, unknown> | undefined): { guidance?: DocumentGuidance } {
  if (!metadata) return {};
  const environment = Array.isArray(metadata.environment) ? metadata.environment.filter((item): item is string => typeof item === 'string') : [];
  const difficulty = metadata.difficulty;
  if (!Array.isArray(metadata.environment) || !(difficulty === 'all' || isRecord(difficulty))) return {};
  const publicDifficulty = difficulty === 'all' ? 'all' : Object.fromEntries(Object.entries(difficulty).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const guidance: DocumentGuidance = { environment: [...environment], difficulty: publicDifficulty, version: metadata.version as number };
  if (metadata.theory === true) guidance.theory = true;
  if (metadata.scriptHash !== undefined) guidance.script = true;
  const metrics = metadata.metrics;
  if (isRecord(metrics)) {
    const builds=isRecord(metrics.builds)?metrics.builds.values:metrics.builds;
    if(Array.isArray(builds))guidance.builds=builds.filter((item): item is string => typeof item === 'string');
  }
  return { guidance };
}

function parseId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('文档 ID 必须是 UUID');
  return value.toLowerCase();
}

/** 标题去首尾空格并忽略英文大小写后比较。 */
function titleKey(value: string) {
  return value.trim().toLocaleLowerCase();
}

function assertUuid(value: string) {
  if (!UUID.test(value)) throw new Error('文档 ID 必须是 UUID');
}

function parseVersion(value: unknown): string {
  if (typeof value !== 'string' || !VERSION.test(value)) throw new Error('文档版本无效，请重新读取');
  return value;
}

function parseKeywords(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEYWORDS)
    throw new Error(`关键字必须为 1 至 ${MAX_KEYWORDS} 项`);
  const keywords = value.map(item => parseBoundedText(item, '关键字', 1, MAX_KEYWORD));
  if (new Set(keywords.map(item => item.toLocaleLowerCase())).size !== keywords.length)
    throw new Error('关键字不能重复');
  return keywords;
}

function parseBoundedText(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`);
  const text = value.trim();
  if (text.length < min || text.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))
    throw new Error(`${label}必须为 ${min} 至 ${max} 字符`);
  return text;
}

function parseBody(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_TEXT || value.includes('\0'))
    throw new Error(`Markdown 正文必须为 1 至 ${MAX_TEXT} 字符`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]) {
  const keys = Object.keys(value).sort();
  const allowed = [...expected].sort();
  return keys.length === allowed.length && keys.every((key, index) => key === allowed[index]);
}

function serializeIndex(entries: StoredDocumentEntry[]) {
  return JSON.stringify(entries, null, 2) + '\n';
}

/** 忽略询问方式，保留资源、地点和条件。英文标识按完整词匹配，中文用相邻双字容忍简称。 */
function queryTerms(text: string) {
  const subject = text.toLowerCase()
    .replace(/(?:请问|我应该|我该|怎样|如何|怎么|哪里|哪儿|哪种方式|才能|可以|能够|获取|获得|找到|弄到|有哪些|[呢吗呀])+/g, ' ')
    .replace(/(?:^|[\s，、])在(?=[\p{Script=Han}]{2})/gu, ' ')
    .replace(/(星|星体|行星)上(?=[\s，、]|$)/g, '$1 ');
  const terms = new Set<string>();
  for (const value of subject.match(/[\p{Script=Han}]+|[a-z0-9_-]+/gu) ?? []) {
    if (value.length < 2 || /^[a-z0-9_-]/.test(value)) terms.add(value);
    else for (let i = 1; i < value.length; i++) terms.add(value.slice(i - 1, i + 1));
  }
  return [...terms];
}

function matchesTerm(text: string, term: string) {
  if (/^\p{Script=Han}/u.test(term)) return text.includes(term);
  return text.split(/[^a-z0-9_-]+/).includes(term);
}

/** quick 只对完整覆盖查询词项的唯一短文交付正文。 */
export function matchesAllQueryTerms(query: string, entry: DocumentIndexEntry) {
  const terms = queryTerms(query);
  const text = [entry.title, ...entry.keywords, entry.summary].join(' ').toLowerCase();
  return terms.length > 0 && terms.every(term => matchesTerm(text, term));
}

/** 终审用整段候选稿查重，需召回局部重叠的资料。玩家查阅用短关键词，优先完整覆盖。 */
export type SearchPurpose='lookup'|'review';
export function rankDocuments<T extends DocumentIndexEntry & { blueprints?: readonly string[] }>(query: string, entries: readonly T[], boost?: (entry:T)=>number, purpose:SearchPurpose='lookup'): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const terms = queryTerms(normalized);
  const rows = entries.map(entry => {
    const title = entry.title.toLowerCase();
    const keywords = [...entry.keywords, ...(entry.blueprints ?? [])].join(' ').toLowerCase();
    const summary = entry.summary.toLowerCase();
    const exact = entry.id.toLowerCase() === normalized ? 10000 : title === normalized ? 6000 :
      entry.keywords.some(keyword => keyword.toLowerCase() === normalized) ? 3000 : 0;
    const section = boost?.(entry) ?? 0;
    let count = 0, points = 0;
    for (const term of terms) {
      const weight = matchesTerm(title,term) ? 12 : matchesTerm(keywords,term) ? 8 : matchesTerm(summary,term) ? 2 : 0;
      if (weight) { count++; points += weight; }
    }
    const phrase = title.includes(normalized) ? 100 : keywords.includes(normalized) ? 82 : summary.includes(normalized) ? 24 : 0;
    const coverage = count / Math.max(1, terms.length);
    const full = !!(exact || section || phrase || (count && count === terms.length));
    return {entry, full, coverage, score:exact + section + phrase + 45 * coverage + points};
  });
  // 有完整多词命中时不再拿只匹配星名、某一材料或相邻双字的文章凑数。
  const precise = terms.length > 1 && rows.some(row => row.full);
  return rows.filter(row => purpose==='review' ? row.score>0 : row.full || (!precise && row.coverage >= 0.5))
    .sort((a,b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title))
    .slice(0,8).map(row => row.entry);
}
