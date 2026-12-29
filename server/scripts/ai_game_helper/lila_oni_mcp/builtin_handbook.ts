import { lstatSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { EDITION } from './content_packs.js';
import catalog from '../../../config/agents/game_helper/oni_library/handbook/catalog.json' with { type: 'json' };

import colony from '../../../config/agents/game_helper/oni_library/handbook/tips/colony.json' with { type: 'json' };
import ecology from '../../../config/agents/game_helper/oni_library/handbook/tips/ecology.json' with { type: 'json' };
import industry from '../../../config/agents/game_helper/oni_library/handbook/tips/industry.json' with { type: 'json' };
import utilities from '../../../config/agents/game_helper/oni_library/handbook/tips/utilities.json' with { type: 'json' };

const ROOT = new URL('../../../config/agents/game_helper/oni_library/handbook/', import.meta.url);
export const BOOK_ID = /^book_[a-z][a-z0-9_]{0,47}$/;
const chapter = z.strictObject({
  id: z.string().regex(BOOK_ID),
  title: z.string().min(1).max(100),
  keywords: z.array(z.string().min(1).max(64)).min(1).max(36),
  summary: z.string().min(1).max(800),
  // 这是正文或配图实际讨论的主题集合，不要求同时启用。
  editions: z.array(EDITION).min(1).max(EDITION.options.length)
    .refine(values => new Set(values).size === values.length).default(['COMMON']),
  blueprints: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)).max(12),
});

/** 只读资料的编号与玩家 UUID 分离。不向玩家索引复制、迁移或回写内置条目。 */
export const handbook = z.array(chapter).parse(catalog).map(entry => ({
  ...entry, source: 'handbook' as const,
}));

/** 按随包索引选定固定文件，永不接受模型或管理页面的路径。 */
export function readChapter(id: string) {
  const entry = handbook.find(item => item.id === id);
  if (!entry) throw new Error('找不到该攻略');
  const file = new URL(entry.id.slice(5) + '.md', ROOT);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 96_000) throw new Error('内置攻略文件无效');
  const text = readFileSync(file, 'utf8');
  if (!text.trim() || text.length > 24_000 || text.includes('\0')) throw new Error('内置攻略正文无效');
  return { ...entry, text };
}

export const BUILTIN_ID = /^(?:book|tip)_[a-z][a-z0-9_]{0,47}$/;
const tip = chapter.omit({blueprints:true}).extend({
  id: z.string().regex(/^tip_[a-z][a-z0-9_]{0,47}$/),
  sources: z.array(z.string().regex(BOOK_ID)).min(1),
  text: z.string().trim().min(1).max(900),
});

// 正文随包分主题维护。对外目录与攻略共用，禁止经玩家编辑或训练草稿写回。
const byId = new Map<string, z.infer<typeof tip>>();
export const tips = z.array(tip).parse([...colony,...ecology,...industry,...utilities]).map(entry=>{
  if (byId.has(entry.id) || entry.sources.some(id=>!handbook.some(book=>book.id===id)))
    throw Error('短文编号重复或来源无效 ' + entry.id);
  byId.set(entry.id,entry);
  const {text:_,...index}=entry;
  return {...index, source:'handbook' as const, kind:'tip' as const, blueprints:[] as string[]};
});
export const builtinIndex = [...handbook,...tips];

export function readBuiltin(id:string) {
  if (BOOK_ID.test(id)) return readChapter(id);
  const entry=byId.get(id);
  if(!entry) throw Error('找不到该短文');
  return {...entry,source:'handbook' as const,kind:'tip' as const,blueprints:[] as string[]};
}
