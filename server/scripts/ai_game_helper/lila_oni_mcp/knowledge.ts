import { normalizeQuestion } from './knowledge_terms.js';
import rawLibrary from '../../../config/agents/game_helper/oni_knowledge.json' with { type: 'json' };

type ManualCard = { id: string; title: string; terms: string[]; text: string; summaryModel: string };
const library: { build: string; cards: ManualCard[]; sources: Record<string, unknown> } = rawLibrary;

/** 一次最多取两个片段。术语和来源只用于本地检索与审计。 */
export const MAX_CARDS = 2;
export const MAX_CHARS = 520;
const MAX_TERM_WEIGHT = 6;

/** 以完整短语为主，避免将「床」误命中「床位」多次。相同分数维持索引顺序。 */
export function lookup(query: string) {
  const question = normalizeQuestion(query);
  const ranked = library.cards.map(card => {
    let remaining = question;
    let score = question.trim() === card.id ? MAX_CHARS : 0;
    const terms = [...new Set(card.terms.map(term => term.toLowerCase()))].sort((a,b) => b.length-a.length);
    for (const term of terms) {
      if (!remaining.includes(term)) continue;
      if (/^[a-z]+$/.test(term) && !new RegExp('\\b' + term + '\\b').test(remaining)) continue;
      score += Math.min(term.length, MAX_TERM_WEIGHT);
      remaining = remaining.replaceAll(term, ' ');
    }
    return { score, card };
  }).filter(row => row.score > 0).sort((a,b) => b.score-a.score);
  const result = [];
  let budget = MAX_CHARS;
  for (const { card: { id, title, text, summaryModel } } of ranked) {
    const cost = text.length + (result.length ? 1 : 0);
    if (budget < cost) continue;
    result.push({ id, title, text, summaryModel });
    budget -= cost;
    if (result.length === MAX_CARDS) break;
  }
  return result;
}

/** 手动查询仅允许本地关键字，绝不解释文件名或外部 URL。 */
export function knowledgeResult(args: Record<string, unknown>) {
  if (Object.keys(args).length !== 1 || typeof args.query !== 'string' || !args.query.trim() || args.query.length > 100)
    return { ok: false, data: { reason: 'query 需要 1 至 100 字的检索词' } };
  return { ok: true, data: { build: library.build, cards: lookup(args.query) } };
}
