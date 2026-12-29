import { PACK_NAMES } from './oni_content_packs.js';
import { entryBrief, findEntries, kinds, normalize, tables } from './oni_reference_index.js';
import { valueGroups } from './oni_reference_values.js';
import { referenceSources } from './oni_reference_notes.js';
import { describeCalculator, runCalculator } from './oni_reference_models.js';
import { canBalance, exampleLine, ingredientChoices, flowMaterials, objectKeys, validNumber } from './oni_reference_flow.js';

export const operations = Object.freeze({
  help:[], batch:['requests'], search:['query','kind','edition','offset','limit'], read:['id','offset','limit'],
  links:['id','query','kind','offset','limit'], raw:['id','offset','limit'],
  compare:['ids','offset','limit'], calculate:['id','inputs'],
});
export const referenceHelp = '缺氧本地资料与计算，无需读档。search 传 query（对象名、俗名或英文）或 kind，read 传完整 id 读数值或算例。独立图鉴读取攻略时用 read 按 chapter.nextOffset 翻页。compare 传同类 ids 数组。calculate 传 calc:… 的 id 和完整 inputs 对象，示例值不代表现场。可用 {op:"batch",requests:[…]} 合并 2 至 4 个独立请求。帮助用 help，关联与原始值用 links、raw。';

const no = message => { throw new Error(message); };
const need = (ok,message) => { if (!ok) no(message); };
function page(all, args, defaultCount, cap) {
  const offset = validNumber(args.offset ?? 0,0,1e6,'offset',true);
  const limit = validNumber(args.limit ?? defaultCount,1,cap,'limit',true);
  return {total:all.length,offset,...(offset+limit<all.length ? {nextOffset:offset+limit} : {}),
    entries:all.slice(offset,offset+limit)};
}
function requireItem(ref,id) {
  need(typeof id==='string' && id.length<=180,'请提供 search 返回的完整 id。');
  return ref.byId.get(id) ?? no('找不到该 id，请先 search 并保留返回的类型前缀。');
}
const native = item => Object.hasOwn(tables,item.kind);
export function sourcesFor(item) {
  const keys = item.row.sources ?? [];
  return [...new Set([...keys,...(native(item) ? ['hotfix'] : [])])].map(key=>{
    const [title,url] = referenceSources[key];
    return {title,url};
  });
}
export function sourceType(item) {
  if (native(item)) return '本机游戏配置';
  if (item.kind==='calc') return item.key.startsWith('book_') ? '章节估算' : '参数模型';
  return item.kind==='guide' ? '内置攻略索引' : '机制与核对方法';
}
function related(ref,item) {
  return item.links.map(({id,label})=>({id,label,title:ref.byId.get(id).title}));
}
export function compareEntries(ref,ids) {
  need(Array.isArray(ids) && ids.length>=2 && ids.length<=4 && new Set(ids).size===ids.length,
    '请给出 2 至 4 个不同的同类条目 id。');
  const items = ids.map(id=>requireItem(ref,id));
  need(items.every(item=>native(item) && item.kind===items[0].kind),'只能并排比较同类游戏配置。');
  const groups = new Map();
  items.forEach((item,n)=>{
    for (const {title,rows} of valueGroups(ref,item)) {
      if (!groups.has(title)) groups.set(title,new Map());
      const map = groups.get(title);
      for (const [label,value] of rows) {
        if (!map.has(label)) map.set(label,Array(items.length).fill(null));
        const cells = map.get(label);
        cells[n] = cells[n]==null ? value : cells[n]+'、'+value;
      }
    }
  });
  return {columns:items.map(t=>({id:t.id,title:t.title})),groups:[...groups].map(([title,map])=>({
    title,rows:[...map].map(([label,cells])=>[label,...cells]),
  }))};
}
function rawRows(ref,item) {
  need(native(item),'raw 只用于游戏配置，请对计算器、机制与攻略使用 read。');
  const r = {...item.row};
  if (item.kind==='building' && ref.process.has(item.key)) r.process=ref.process.get(item.key);
  return Object.entries(r).flatMap(([field,value])=>
    Array.isArray(value) && value.length>3 ? value.map((part,index)=>({field,index,value:part})) : [{field,value}]);
}
function lineExample(ref,item) {
  if (!canBalance(ref,item)) return;
  const line=exampleLine(ref,item.id);
  const ingredients=item.kind==='building'?ingredientChoices(ref,item.key):[];
  try {
    return {line,...(ingredients.length && {ingredients}),materials:flowMaterials(ref,line).map(([id,name,unit])=>[id,name,unit])};
  } catch { return; }
}
// 优先在自然换行处分段，不省略段落、表格行或边界空白。分页偏移按块编号计。
function chapterParts(text) {
  const result=[];
  while (text.length>1550) {
    let end=text.lastIndexOf('\n',1549)+1;
    if (end<760) {
      end=1550;
      if (/[\ud800-\udbff]/.test(text[end-1]) || text[end-1]==='\r') end--;
    }
    result.push(text.slice(0,end));
    text=text.slice(end);
  }
  if (text) result.push(text);
  return result;
}
function readEntry(ref,args,item,chapterReader) {
  const links=related(ref,item);
  const common={...entryBrief(item),source:sourceType(item),sources:sourcesFor(item),
    links:links.slice(0,8),...(links.length>8 && {totalLinks:links.length})};
  if (item.kind==='calc') return {...common,...describeCalculator(ref,item.row)};
  if (item.kind==='guide' && chapterReader) {
    const book=chapterReader(item.id);
    return {...common,blueprints:book.blueprints,chapter:page(chapterParts(book.text),args,1,3)};
  }
  const rows=valueGroups(ref,item).flatMap(g=>g.rows.map(([field,value])=>[g.title,field,value]));
  return {...common,...(native(item)?{key:item.key,english:item.row.en,balance:lineExample(ref,item)}:{}),
    ...(item.kind==='guide' ? {open:'有 oni_documents 时用 outline 和此 id 看目录，再用 read_section 选读小节。'} : {}),
    facts:page(rows,args,24,32)};
}

/** 对话与独立 MCP 共用的离线协议。所有路径止于只读发布目录。
 * @param {(id:string)=>{text:string,blueprints:string[]}} [chapterReader] 仅由服务器提供的内置攻略读取函数。
 */
export function referenceRequest(ref,args,chapterReader=undefined) {
  need(args && typeof args.op==='string' && Object.hasOwn(operations,args.op),
    'op 应为 '+Object.keys(operations).join('、')+'。');
  const {op} = args;
  objectKeys(args,['op',...operations[op]],op);
  for (const key of Object.keys(args)) if (args[key]==null) no(key+' 不能留空，请删去不用的字段。');
  const {kind,edition,query=''}=args;
  need(typeof query==='string' && query.trim().length<=160 && query.length<=200,'query 须为不超过 160 字的短文本。');
  need(!('kind' in args) || typeof kind==='string' && Object.hasOwn(kinds,kind),'不支持的 kind，用 help 查看可用类别。');
  need(!('edition' in args) || typeof edition==='string' && Object.hasOwn(PACK_NAMES,edition),'不支持的 edition，用 help 查看可用内容包。');
  const header={build:ref.data.build};
  switch (op) {
    case 'batch':{
      const {requests}=args;
      need(Array.isArray(requests) && requests.length>=2 && requests.length<=4 &&
        requests.every(t=>t?.op!=='batch'),'batch 只接受 2 至 4 个独立请求，不可嵌套。');
      const results=requests.map(request=>{
        try {return {ok:true,data:referenceRequest(ref,request,chapterReader)};}
        catch (e) {return {ok:false,data:e?.constructor===Error ? e.message.slice(0,320) : '请核对输入参数。'};}
      });
      need(JSON.stringify(results).length<=11500,'批量结果过长，请缩小范围或分页查询。');
      return {...header,results};
    }
    case 'help':return {...header,usage:referenceHelp,operations,kinds,editions:PACK_NAMES,
      calculators:ref.entries.filter(t=>t.kind==='calc' && !t.key.startsWith('book_')).map(t=>[t.id,t.title]),
      notes:['单个实体请用短名搜索。类别 calc 也含攻略估算，mechanic 是判读方法。edition 仅筛相关主题。','read 的 facts 为分组、字段、数值。分页用 nextOffset 传给 offset。raw 数值按字段单位，K 为开尔文。','材料、饲料、火箭部件等使用 read 返回的原生 key。生产链各行用带类别的 id。缺项不能当零。','本库不读取玩家档。版本或 MOD 不同请核验，估算不能当作实测。']};
    case 'search':{
      need(query.trim() || kind || edition,'请用简短对象名 query、类别 kind 或内容包 edition 检索。');
      const found=findEntries(ref,query,{kind,edition});
      const result=page(found,args,6,12);
      return {...header,...result,entries:result.entries.map(entryBrief),
        ...(!found.length && {hint:'换用单个对象的中文名、英文名或原生编号，必要时去掉筛选条件。'})};
    }
    case 'compare':{
      const {columns,groups}=compareEntries(ref,args.ids);
      return {...header,columns,rows:page(groups.flatMap(g=>g.rows.map(r=>[g.title,...r])),args,20,32),
        note:'值为 null 表示未列出。按分组与属性名对齐，各列顺序同 columns。'};
    }
    case 'read':return {...header,...readEntry(ref,args,requireItem(ref,args.id),chapterReader)};
    case 'raw':{
      const item=requireItem(ref,args.id);
      return {...header,id:item.id, ...page(rawRows(ref,item),args,16,24)};
    }
    case 'links':{
      const item=requireItem(ref,args.id);
      const q=normalize(query);
      const rows=related(ref,item).filter(t=>(!kind || ref.byId.get(t.id).kind===kind) &&
        (!q || normalize(t.id+t.label+t.title).includes(q)));
      return {...header,id:item.id,...page(rows,args,10,24)};
    }
    case 'calculate':{
      const item=requireItem(ref,args.id);
      const result=runCalculator(ref,item.id,args.inputs);
      return {...header,id:item.id,title:item.title,formula:item.row.formula,note:item.row.note,result};
    }
  }
}
