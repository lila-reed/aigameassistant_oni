const RANGE_PATTERN = /^ONI1\[([0-9a-f]{32})\/(0|[1-9][0-9]{0,4})\/(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4}):(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4})\]$/;
const MAX_COORDINATE = 65535;
const MAX_EDGE = 64;

/** 严格解析同一格式的存档绝对区域。两个端点均包含在结果内。
 * @param {string} code 当前区域码
 */
export function parseRange(code) {
  if (typeof code !== 'string') throw new Error('范围必须是字符串');
  const match = RANGE_PATTERN.exec(code);
  if (!match) throw new Error('范围字符串格式无效');
  const [, saveId, worldText, x1Text, y1Text, x2Text, y2Text] = match;
  const world = Number(worldText);
  const x = Number(x1Text);
  const y = Number(y1Text);
  const x2 = Number(x2Text);
  const y2 = Number(y2Text);
  if ([world, x, y, x2, y2].some((value) => value > MAX_COORDINATE)) throw new Error('世界和坐标范围必须是 0 到 65535');
  if (x2 < x || y2 < y) throw new Error('范围必须从左下到右上');
  const width = x2 - x + 1;
  const height = y2 - y + 1;
  if (width > MAX_EDGE || height > MAX_EDGE) throw new Error('范围每边最多 64 格');
  return { saveId, world, x, y, width, height };
}

/** 在聊天文本里提取规范引用，保留顺序并对相同引用去重。
 * @param {string} text 玩家或模型的纯文本消息
 */
export function findMapRanges(text) {
  const found = new Map();
  for (const code of String(text ?? '').match(/ONI1\[[^\]\s]{1,80}\]/g) ?? []) {
    try {
      found.set(code, parseRange(code));
    } catch { /* 无效区域保留为普通正文。 */ }
  }
  return [...found].map(([code, area]) => ({code, ...area}));
}

/** 只有 MOD 快捷提问可由已授权的控制台直接代接。
 * @param {string} text 消息原文
 */
export function mapQuestion(text) {
  const prefix = '请只依据框内现场数据判断这里的功能，说明证据、风险和仍需核实之处。 ';
  if (typeof text !== 'string' || !text.startsWith(prefix)) return;
  const area = findMapRanges(text)[0];
  return area && text === prefix + area.code ? area.code : undefined;
}
