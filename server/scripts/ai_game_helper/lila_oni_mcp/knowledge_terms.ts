export const RETRIEVAL_VERSION = 'keywords-4';

/** 游戏名本身不表示殖民地缺氧。 */
export function normalizeQuestion(query: string) {
  return query.toLowerCase().replace(/《缺氧》|缺氧游戏|缺氧助手|缺氧助理/g, ' ');
}

/** 自动注入要求匹配完整标签、标题、编号或有效工程词。正文的零散双字仅供主动检索扩召回。 */
export function matchesTopic(question: string, keys: Set<string>, topic: string) {
  const value = topic.toLowerCase();
  if (/^[a-z0-9_-]+$/.test(value)) return keys.has(value);
  return question.includes(value);
}

const STOP = new Set([
  '基地',
  '检查',
  '条件',
  '帮我',
  '查看',
  '实际',
  '有问',
  '问题',
  '正常',
  '任务',
  '玩家',
  '这个',
  '当前',
  '本次',
  '通常',
  '情况',
  '判断',
  '可以',
  '需要',
  '是否',
  '进行',
  '其他',
  '记住',
  '一下',
  '已经',
  '本档',
  '操作',
  '游戏',
  '建议',
]);

/** 中文双字索引与英文标识索引，不将全文带进上下文。 */
export function terms(text: string) {
  const result = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9_-]+/gu) ?? []) {
    if (/^[a-z0-9_-]/.test(word) || word.length < 2) result.add(word);
    else for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1));
  }
  for (const stop of STOP) result.delete(stop);
  return result;
}
