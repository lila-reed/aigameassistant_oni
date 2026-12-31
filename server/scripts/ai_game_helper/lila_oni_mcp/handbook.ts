import { type DocumentLibrary, type SearchPurpose, rankDocuments } from './documents.js';
import { builtinIndex, readChapter, BOOK_ID } from './builtin_handbook.js';
import { splitDocumentSections } from './document_sections.js';

export { handbook, readChapter, BOOK_ID, builtinIndex, readBuiltin, BUILTIN_ID, tips } from './builtin_handbook.js';

type Title = {section:string;title:string};
const headings = new Map<string,Title[]>();

/** 随包内容只缓存节号和标题，玩家原文留给选读时按版本取。单份手册损坏不应阻断其余检索。 */
function titles(id:string) {
  const cached=headings.get(id);
  if(cached)return cached;
  try {
    const sections=splitDocumentSections(readChapter(id).text,id).map(({section,title})=>({section,title}));
    headings.set(id,sections);
    return sections;
  } catch { return []; }
}

/** 标题可补足关键词之外的精确命中，不让一个泛词把玩家资料挤出前八条。 */
export function searchDocuments(
  query: string,
  library: Pick<DocumentLibrary, 'search'>,
  include?: (entry: (typeof builtinIndex)[number]) => boolean,
  purpose:SearchPurpose='lookup',
) {
  const builtIns = include ? builtinIndex.filter(include) : builtinIndex;
  const normalized = query.trim().toLocaleLowerCase();
  const hits=new Map<string,Title[]>();
  if (normalized.length >= 2) for(const entry of builtIns){
    if(!BOOK_ID.test(entry.id))continue;
    const matches=titles(entry.id).filter(t=>t.title.toLocaleLowerCase().includes(normalized));
    if(matches.length)hits.set(entry.id,matches);
  }
  const ranked=rankDocuments(query,[...library.search(query,undefined,undefined,purpose),...builtIns],entry=>{
    const matches=hits.get(entry.id);
    if(!matches)return 0;
    return matches.some(t=>t.title.toLocaleLowerCase()===normalized)?95:42;
  },purpose);
  return ranked.map(entry=>{
    const matches=hits.get(entry.id);
    return matches?{...entry,matchedSections:matches.slice(0,2)}:entry;
  });
}
