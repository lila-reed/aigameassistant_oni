import { z } from 'zod';
import { BLUEPRINT_ID } from './blueprint_library.js';

/** 自定义维度允许嵌套工况、单位和多个候选材料。 */
type Value = string | number | boolean | Value[] | { [key:string]: Value };
const MAX_DEPTH = 5;
const MAX_FIELDS = 24;
const MAX_CHARS = 2400;
const RESERVED = new Set(['__proto__','prototype','constructor']);
const TEXT = /^[^\x00-\x1f<>]+$/u;

/** 只接受非空数据，不接受路径式对象操作或无限制深嵌套。 */
function valid(value:unknown, depth=0):boolean {
  if (depth>MAX_DEPTH) return false;
  if (typeof value==='boolean' || Number.isFinite(value)) return true;
  if (typeof value==='string') return !!value.trim() && value.length<=320 && TEXT.test(value);
  if (!value || typeof value!=='object') return false;
  const entries=Object.entries(value);
  return (depth===0 || entries.length>0) && entries.length<=MAX_FIELDS &&
    entries.every(([key,item])=>!!key.trim() && key===key.trim() && key.length<=48 &&
      !RESERVED.has(key) && TEXT.test(key) && valid(item,depth+1));
}

/** 同一数据格式用于存储和检索条件，保留原始数值、布尔类型。 */
export const DIMENSIONS = z.custom<Record<string,Value>>(input =>
  !!input && typeof input==='object' && !Array.isArray(input) && valid(input) &&
  JSON.stringify(input).length<=MAX_CHARS, '工程维度应为有限的 JSON 对象');

const LINK = z.strictObject({
  kind:z.enum(['knowledge','script','blueprint']),
  id:z.string().max(64),
  role:z.string().trim().min(1).max(80).regex(TEXT),
}).refine(link=>link.kind==='blueprint' ? BLUEPRINT_ID.test(link.id) : z.uuid().safeParse(link.id).success);

/** 引用只携带库内编号和用途，不能指定 URL、代码或文件位置。 */
export const ENGINEERING = z.strictObject({
  dimensions:DIMENSIONS,
  references:z.array(LINK).max(12).optional(),
}).refine(value=>(Object.keys(value.dimensions).length || value.references?.length) &&
  JSON.stringify(value).length<=MAX_CHARS,'工程信息不能为空，合计最多 2400 字符');
/** 供知识条目、报告和审核共享的可选工程数据。 */
export type Engineering = z.infer<typeof ENGINEERING>;

/** 结构化条件为子集匹配，数组可指定其中一项，数值和布尔值严格区分。 */
export function matchesDimensions(actual:Value|undefined, wanted:Value):boolean {
  if (Array.isArray(actual)) {
    const values=Array.isArray(wanted)?wanted:[wanted];
    return values.every(value=>actual.some(item=>matchesDimensions(item,value)));
  }
  if (typeof wanted==='object' && !Array.isArray(wanted)) {
    return !!actual && typeof actual==='object' && Object.entries(wanted).every(
      ([key,value])=>Object.hasOwn(actual,key) && matchesDimensions(actual[key],value));
  }
  return actual===wanted;
}

/** 索引字段名、值和关系，不将 JSON 协议字段或目标代码拼到关键词里。 */
export function engineeringTerms(info?:Engineering) {
  const words:string[]=[];
  function append(value:Value) {
    if(Array.isArray(value)) value.forEach(append);
    else if(typeof value==='object') {
      for(const [key,child] of Object.entries(value)){ words.push(key); append(child); }
    } else words.push(String(value));
  }
  if(info) {
    append(info.dimensions);
    for(const ref of info.references??[]) words.push(ref.id,ref.role);
  }
  return words;
}
