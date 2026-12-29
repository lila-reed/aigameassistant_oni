import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { REFERENCE_TOOL, referenceResult, referenceSchema } from './reference_tools.js';

async function cliInput(args:string[]) {
  const text=args.join(' ').trim();
  if (!text) return {op:'help'};
  if (text==='-' || text.startsWith('{') || text.startsWith('[')) {
    let source=text;
    if (text==='-') {
      source='';
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) {
        source+=chunk;
        if (source.length>65536) throw new Error('输入超过 64 KiB，请拆分查询。');
      }
    }
    try { return JSON.parse(source.trim()); }
    catch { throw new Error('请给 --query 传入有效的 JSON 对象、短名或完整条目编号。'); }
  }
  return /^(?:[a-zA-Z]+:|book_)/.test(text) ? {op:'read',id:text} : {op:'search',query:text};
}
async function main() {
  if (process.argv[2]==='--query') {
    const result = referenceResult(await cliInput(process.argv.slice(3)));
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if (!result.ok) process.exitCode=1;
    return;
  }
  const server = new Server({name:'oni-reference',version:'1.0.0'},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({
    tools:[{
      name:'oni_reference',title:'缺氧图鉴与计算',description:REFERENCE_TOOL.description,inputSchema:referenceSchema,
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    }],
  }));
  server.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    const response=params.name==='oni_reference' ? referenceResult(params.arguments) : {ok:false,data:'仅支持 oni_reference。'};
    return {content:[{type:'text',text:JSON.stringify(response.data)}],
      structuredContent:response,isError:!response.ok};
  });
  await server.connect(new StdioServerTransport());
}
void main().catch(error=>{
  process.stderr.write((error instanceof Error ? error.message : '资料库服务启动失败。')+'\n');
  process.exitCode=1;
});
