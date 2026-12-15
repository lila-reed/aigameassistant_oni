import { DATA_ROOT } from '@aigameassistant/sdk';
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

/** 仅管理员可见的服务器路径和并发校验版本。 */
export interface ListedDocument extends DocumentIndexEntry {
  path: string;
  version: string;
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
    const body = this.readBodySnapshot(entry.id);
    return { ...this.listed(entry, body.stat), text: body.text };
  }

  /** 按标题、关键字和摘要搜索，正文和文件路径不会进入候选或结果。 */
  search(query: string): DocumentIndexEntry[] {
    if (typeof query !== 'string') throw new Error('检索词必须是文本');
    if (query.length > 160) throw new Error('检索词不能超过 160 字');
    if (!query.trim()) return [];
    this.assertNoWriteLock();
    const normalized = query.trim().toLocaleLowerCase();
    const queryTerms = tokens(normalized);
    return this.readIndex().map(({ id, title, keywords, summary }) => {
      const titleText = title.toLocaleLowerCase();
      const keywordText = keywords.join(' ').toLocaleLowerCase();
      const summaryText = summary.toLocaleLowerCase();
      let score = 0;
      if (titleText.includes(normalized)) score += 100;
      if (keywordText.includes(normalized)) score += 80;
      if (summaryText.includes(normalized)) score += 35;
      const titleTerms = tokens(titleText);
      const keywordTerms = tokens(keywordText);
      const summaryTerms = tokens(summaryText);
      for (const term of queryTerms) {
        if (titleTerms.has(term)) score += 12;
        if (keywordTerms.has(term)) score += 8;
        if (summaryTerms.has(term)) score += 2;
      }
      return { id, title, keywords, summary, score };
    }).filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
      .slice(0, 8)
      .map(({ id, title, keywords, summary }) => ({ id, title, keywords, summary }));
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

  private snapshot(insideWrite = false): { entries: DocumentIndexEntry[]; stats: Map<string, Stats> } {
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

  private readIndex(): DocumentIndexEntry[] {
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
    if (new Set(entries.map(item => titleKey(item.title))).size !== entries.length) throw new Error('文档索引有重复标题');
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
    return {
      ...entry,
      keywords: [...entry.keywords],
      path: this.bodyPath(entry.id),
      version: this.version(entry, stat),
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

/** 所有 Agent 先读唯一指引，文档库优先于普通知识库，索引不自动附加。 */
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

function parseIndexEntry(value: unknown, index: number): DocumentIndexEntry {
  if (!isRecord(value) || !hasExactKeys(value, ['id', 'title', 'keywords', 'summary']))
    throw new Error(`文档索引第 ${index + 1} 条字段无效`);
  return {
    id: parseId(value.id),
    title: parseBoundedText(value.title, '标题', 1, MAX_TITLE),
    keywords: parseKeywords(value.keywords),
    summary: parseBoundedText(value.summary, '摘要', 1, MAX_SUMMARY),
  };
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

function serializeIndex(entries: DocumentIndexEntry[]) {
  return JSON.stringify(entries, null, 2) + '\n';
}

function tokens(text: string): Set<string> {
  const result = new Set<string>();
  const words = text.match(/[\p{Script=Han}]+|[a-z0-9_-]+/giu) ?? [];
  for (const word of words) {
    const value = word.toLocaleLowerCase();
    if (!/^[\p{Script=Han}]+$/u.test(value) || value.length < 2) result.add(value);
    else for (let index = 1; index < value.length; index++) result.add(value.slice(index - 1, index + 1));
  }
  return result;
}

