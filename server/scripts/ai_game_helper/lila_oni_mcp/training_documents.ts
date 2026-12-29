import type { AgentTool } from '@aigameassistant/sdk';
import {
  DocumentLibrary,
  validateDocumentContent,
  type DocumentContent,
} from './documents.js';

/** 模型训练任务只产生草稿，不写文档文件。 */
export const TRAINING_DOCUMENT_TOOL: AgentTool = {
  handler: 'oni_document_draft',
  description: '拟定或整篇修订一篇缺氧知识文档，供玩家确认。此工具只产生草稿，不保存或发布。摘要概述适用范围和能回答的问题。正文用 Markdown 的 ## 和 ### 按问题分节，每节说明必要条件、结论和验证方式。公共短文只能在审核与存档入口维护。修改现有文档前，必须在本轮先通过 oni_documents read 读取该文档。',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'keywords', 'summary', 'text'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 100 },
      keywords: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 64 } },
      summary: { type: 'string', minLength: 1, maxLength: 800 },
      text: { type: 'string', minLength: 1, maxLength: 24000 },
      id: { type: 'string', format: 'uuid' },
    },
  },
  outputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'data'],
    properties: {
      ok: { type: 'boolean' },
      data: { type: 'string' },
    },
  },
};

/** 经字段校验、标题查重和本轮读取校验后的未发布草稿。 */
export interface TrainingDocumentDraft extends DocumentContent {
  id?: string;
  version?: string;
}

/** 校验训练提交并形成内存草稿；全程只读文档库。 */
export function prepareTrainingDocument(
  input: unknown,
  library: DocumentLibrary,
  reads: ReadonlyMap<string, string>,
): TrainingDocumentDraft {
  if (!isRecord(input)) throw new Error('文档草稿必须是对象');
  const hasId = Object.hasOwn(input, 'id');
  const expected = hasId
    ? ['title', 'keywords', 'summary', 'text', 'id']
    : ['title', 'keywords', 'summary', 'text'];
  if (!hasExactKeys(input, expected)) throw new Error('文档草稿字段无效，不允许路径、版本或其他额外字段');
  const content = validateDocumentContent({
    title: input.title,
    keywords: input.keywords,
    summary: input.summary,
    text: input.text,
  });
  const records = library.list();
  const titleKey = content.title.toLocaleLowerCase();

  if (records.some(row=>row.managed && (row.id===input.id || row.title.toLocaleLowerCase()===titleKey)))
    throw new Error('公共短文只能通过审核与存档维护。另拟长文请使用独立标题。');
  if (!hasId) {
    if (records.some(row => row.title.toLocaleLowerCase() === titleKey)) throw new Error('已有同名文档，需读取后整篇修订');
    return content;
  }

  const id = parseId(input.id);
  const readVersion = reads.get(id);
  if (!readVersion) throw new Error('修改文档前，必须在本轮先读取该文档');
  const current = library.read(id);
  if (current.managed) throw new Error('公共短文不能通过训练草稿修改');
  if (readVersion !== current.version) throw new Error('文档在本轮读取后已发生变化，请重新读取再修订');
  if (records.some(row => row.id !== current.id && row.title.toLocaleLowerCase() === titleKey))
    throw new Error('已有同名文档，请选择原文并整篇修订');
  return { ...content, id: current.id, version: current.version };
}

/** 仅在人类明确确认后调用；库自身会再次核对版本并原子写入。 */
export function publishTrainingDocument(
  draft: TrainingDocumentDraft,
  library: DocumentLibrary,
): { id: string } {
  if (!isRecord(draft)) throw new Error('文档草稿格式无效');
  const hasId = Object.hasOwn(draft, 'id');
  const hasVersion = Object.hasOwn(draft, 'version');
  const expected = hasId
    ? ['title', 'keywords', 'summary', 'text', 'id', 'version']
    : ['title', 'keywords', 'summary', 'text'];
  if (!hasExactKeys(draft, expected) || hasId !== hasVersion)
    throw new Error('发布草稿字段无效');
  const content = validateDocumentContent({
    title: draft.title,
    keywords: draft.keywords,
    summary: draft.summary,
    text: draft.text,
  });
  if (!hasId) return library.change({ action: 'create', ...content });
  return library.change({ action: 'update', id: parseId(draft.id), version: draft.version, ...content });
}

function parseId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    throw new Error('文档编号必须是有效 UUID');
  return value.toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]) {
  const keys = Object.keys(value).sort();
  const allowed = [...expected].sort();
  return keys.length === allowed.length && keys.every((key, index) => key === allowed[index]);
}
