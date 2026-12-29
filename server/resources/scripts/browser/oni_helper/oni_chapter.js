import { handbookEstimate } from '../../common/oni_helper/oni_handbook_estimates.js';

/** 所有文档字段按原文显示。Markdown、文件名和摘要均不解释为 HTML。 */
export function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export const documentId = /^(?:(?:book|tip)_[a-z][a-z0-9_]{0,47}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/;

/** 固定使用同页面文档 ID。保留浏览器在新标签页打开与复制链接的行为。 */
export function documentLink(id, label, navigate, href = '#' + id) {
  if (!documentId.test(id)) return document.createTextNode(label);
  const link = node('a', label);
  link.className = 'document-ref';
  link.href = href;
  link.title = id;
  link.dataset.id = id;
  link.onclick = event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(id);
  };
  return link;
}

/** 玩家文档只识别显式的本地编号引用。其余标记原样显示。 */
export function showDocumentText(body, text, navigate) {
  body.replaceChildren();
  let start=0;
  for (const match of text.matchAll(/\[([^\]\n]+)\]\(#([a-z0-9_-]+)\)/g)) {
    if (!documentId.test(match[2])) continue;
    body.append(text.slice(start,match.index),documentLink(match[2],match[1],navigate));
    start=match.index+match[0].length;
  }
  body.append(text.slice(start));
}

/** 内置攻略识别标题、表格、强调、章节和文档 ID 链接，正文永远不作为 HTML 插入。 */
export function showChapter(body, source, navigate, hrefFor) {
  function appendLine(parent, line) {
    const pattern = /\[([^\]]+)\]\((https:\/\/[^\s)]+|[a-z][a-z0-9_]*\.md|#[a-z0-9_-]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
    let start = 0;
    for (const match of line.matchAll(pattern)) {
      const [raw, label, href, bold, code] = match;
      parent.append(line.slice(start, match.index));
      if (!href) parent.append(node(bold ? 'strong' : 'code', bold ?? code));
      else if (href.startsWith('https://')) {
        const link = node('a', label);
        link.href = href;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        parent.append(link);
      } else {
        const id=href.startsWith('#') ? href.slice(1) : 'book_' + href.slice(0,-3);
        parent.append(documentLink(id,label,navigate,hrefFor?.(id)));
      }
      start = match.index + raw.length;
    }
    parent.append(line.slice(start));
  }
  body.replaceChildren();
  let table;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('|') && line.endsWith('|')) {
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((value) => value.trim());
      if (cells.every((value) => /^:?-+:?$/.test(value))) continue;
      const tag = table ? 'td' : 'th';
      if (!table) {
        const scroll = node('div', '');
        table = node('table', '');
        scroll.append(table);
        body.append(scroll);
      }
      const row = table.insertRow();
      for (const value of cells) {
        const cell = node(tag, '');
        appendLine(cell, value);
        row.append(cell);
      }
      continue;
    }
    table = undefined;
    if (!line || line.startsWith('# ')) continue;
    const block = node(line.startsWith('## ') ? 'h3' : line.startsWith('### ') ? 'h4' : 'p', '');
    appendLine(block, line.replace(/^#{2,3} /, '').replace(/^- /, '• '));
    body.append(block);
  }
}

/** 计算仅在本地运行，不读取存档。示例与玩家提供的数值分开。 */
export function showEstimate(parent, id) {
  const spec = handbookEstimate(id);
  if (!spec) return;
  const panel = node('details', '');
  panel.className = 'handbook-estimate';
  panel.append(node('summary', spec.title));
  const line = node('div', '');
  line.className = 'row';
  const output = node('output', '');
  const controls = spec.fields.map(({ label, example, min, max, integer }) => {
    const field = node('label', label + ' ');
    const box = node('input', '');
    box.type = 'number';
    box.min = String(min);
    box.max = String(max);
    box.step = integer ? '1' : 'any';
    box.value = String(example);
    box.oninput = update;
    field.append(box);
    line.append(field);
    return box;
  });
  function update() {
    output.textContent = spec.evaluate(controls.map((box) => box.valueAsNumber)).text;
  }
  panel.append(node('small', '初值为示例。请按现场数据改算，结果不代表实际产出。'), line, output);
  parent.prepend(panel);
  update();
}
