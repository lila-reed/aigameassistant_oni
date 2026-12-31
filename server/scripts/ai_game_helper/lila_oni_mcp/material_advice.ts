import { localReference } from './reference_tools.js';

/** 只把单一的材料来源咨询缩成末句。多项委托、选区和显式资料任务走原流程。 */
export function supplyQuestion(prompt:string):string|undefined {
  const text=prompt.trim().replace(/[？?。！!]+$/u,'').trim();
  const question=text.split(/[。！!；;\n]/u).at(-1)?.trim();
  if (!question || question.length>110 || /[?？、]|(?:如何|怎么|怎样|哪里)[\s\S]*(?:如何|怎么|怎样|哪里)/u.test(text))return;
  const obtain=/(?:怎么|怎样|如何|咋|哪[里儿]?|何处).{0,8}(?:获得|获取|找|弄|拿|得到|采|挖|收集|制取|入手|产出)|(?:哪里|哪儿|何处)有/u;
  const origin=/(?:从哪[里儿]?来|怎么来|来源有哪些|获取途径|去哪找|上哪找)[呢吗啊呀的]*$/u;
  if(!obtain.test(question) && !origin.test(question))return;
  if (/ONI1\[|oni_|委托|执行|下单|开挖|动手|设置|标记|施工|拆除|分工|派给|顾问|子助手|记住|记录|存入|入库|知识库|记忆|草稿|蓝图|复盘|脚本/iu.test(text))return;
  if (/手册|文档|图鉴|仅查|只查|别查|不要读|无需进|不读|无需查|联网|上网|搜索|攻略|wiki|计算|比较|对比|原理|顺便|接着|然后|同时|以及|并且|还要|再帮/iu.test(text))return;
  // 背景里可以提到规划或建设。出现独立的操作要求时保留完整会话和工具。
  const command=/(?:请(?!问|教)|帮我|替我|给我|并|需要你|希望你|你来|麻烦|帮忙|代我|^|[，。；\n])\s*(?:先|再|直接|马上|也|去)*(?:把.{1,12})?(?:调整|安排|开采|挖|挪|采收|清理|种|养|建|设计|操作|规划|制作|生产|修改|修建|处理|收集|获取|拿到|采集)/u;
  if(!command.test(text))return question;
}

type Entry=ReturnType<typeof localReference>['entries'][number];

/** 只沿图鉴中确认的来源关系取编号。物种归属不证明本档生成，也不把配方反推为可用库存。 */
export function materialBrief(question:string) {
  const {entries,byId}=localReference();
  const words=question.toLowerCase().match(/[a-z0-9_-]+(?: [a-z0-9_-]+)*/g)??[];
  const names=entries.filter(e=>{
    if(!['item','plant','element','food','critter'].includes(e.kind))return false;
    if (e.title.length>=2 && question.includes(e.title))return true;
    if (e.title.length===1 && question.endsWith(e.title) && /(?:获得|获取|制取|哪里有|找到|弄到).$/u.test(question))return true;
    return words.some(word=>word===e.key.toLowerCase() || word===e.row.en?.toLowerCase());
  });
  const matches=names.filter(e=>!names.some(other=>other.title!==e.title && other.title.includes(e.title)));
  if(matches.length!==1)return;
  const target=matches[0];
  const links=(entry:Entry,labels:string[])=>entry.links.filter((l:{label:string})=>labels.includes(l.label))
    .map((l:{id:string})=>byId.get(l.id)).filter((e:Entry|undefined):e is Entry=>!!e);
  const label=(e:Entry)=>[e.id,e.title];
  const describe=(e:Entry)=>({
    object:label(e),editions:e.editions,...(e.kind==='plant'?{
      seed:links(e,['种子']).map(label),biomes:links(e,['关联生态']).map(label),
    }:{}),
  });
  const sources=links(target,['来自','可种成']).filter((e:Entry)=>!e.key.endsWith('Baby'));
  return {title:target.title,target:describe(target),sources:sources.slice(0,6).map(describe),more:sources.length>6};
}
