import { z } from 'zod';
import type { AgentTool } from '@aigameassistant/sdk';
import { DocumentLibrary } from './documents.js';

/** 文档工具只暴露检索与阅读，管理页使用独立的鉴权路由。 */
export const DOCUMENT_TOOL: AgentTool = {
  handler: 'oni_documents',
  description: '文档库优先于普通知识库。先用 search 和 query 查标题、关键字和摘要，选定后用 read 和 id 读正文。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['op'],
    properties: {op: {type:'string', enum:['search','read']}, query:{type:'string'}, id:{type:'string'}},
  },
  outputSchema: {type:'object', properties:{ok:{type:'boolean'},data:{}}, required:['ok','data']},
};
const REQUEST = z.discriminatedUnion('op', [
  z.strictObject({op:z.literal('search'),query:z.string().trim().min(1).max(160)}),
  z.strictObject({op:z.literal('read'),id:z.uuid()}),
]);

/** 只有管理端可见服务器文件位置和更新版本，文档内容不作为模型指令。 */
export function documentResult(input: unknown, library: Pick<DocumentLibrary,'search'|'read'> = new DocumentLibrary(), reads?: Map<string,string>) {
  const parsed = REQUEST.safeParse(input);
  if (!parsed.success) return {ok:false, data:'请用 search 和 query 检索索引，或用 read 和有效 id 读取文档。'};
  const request = parsed.data;
  try {
    if (request.op === 'search') return {ok:true, data:{entries:library.search(request.query)}};
    const {id,title,keywords,summary,text,version} = library.read(request.id);
    reads?.set(id,version);
    return {ok:true, data:{id,title,keywords,summary,text}};
  } catch {
    return {ok:false, data:'文档或索引不可用，请核对编号并刷新检索结果。'};
  }
}
