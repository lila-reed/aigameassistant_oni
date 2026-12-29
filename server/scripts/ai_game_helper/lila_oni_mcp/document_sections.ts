import { createHash } from 'node:crypto';

const MAX_SECTION_CHARS = 6_000;
export const OUTLINE_LIMIT = 20;

export interface DocumentSection {
  section: string;
  title: string;
  parentTitle?: string;
}

interface ParsedSection extends DocumentSection {
  text: string;
}

/** 节号与文档、版本和内容绑定。单节只包含本标题下的文字，不递归拼接子节。 */
export function splitDocumentSections(text: string, version = ''): ParsedSection[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const headings: { line: number; level: number; title: string }[] = [];
  let fence: { char: string; length: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fence) fence = { char:marker[0]!, length:marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      continue;
    }
    if (fence) continue;
    const match = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*$/);
    if (match) headings.push({ line: i, level: match[1]!.length, title: cleanTitle(match[2]!) });
    else if (line.trim() && /^(?:=+|-+)\s*$/.test(lines[i + 1] ?? '') && !/^\s*\|/.test(line))
      headings.push({ line: i, level: (lines[i + 1] ?? '').trimStart().startsWith('=') ? 1 : 2, title: cleanTitle(line) });
  }

  const raw: { title: string; parentTitle?: string; text: string }[] = [];
  if (!headings.length) {
    const whole = lines.join('\n').trim();
    if (whole) raw.push({ title: '正文', text: whole });
  } else {
    if (headings[0]!.line > 0) {
      const preface = lines.slice(0, headings[0]!.line).join('\n').trim();
      if (preface) raw.push({title:'前言',text:preface});
    }
    const parents: { level: number; title: string }[] = [];
    for (let h = 0; h < headings.length; h++) {
      const heading = headings[h]!;
      while (parents.length && parents.at(-1)!.level >= heading.level) parents.pop();
      const parentTitle = parents.at(-1)?.title;
      const end = headings[h + 1]?.line ?? lines.length;
      const ownText = lines.slice(heading.line, end).join('\n').trim();
      raw.push({ title: heading.title, ...(parentTitle && { parentTitle }), text: ownText || `# ${heading.title}` });
      parents.push({ level: heading.level, title: heading.title });
    }
  }

  const digest = createHash('sha256').update(version).update('\0').update(text).digest('hex').slice(0, 20);
  const result: ParsedSection[] = [];
  for (const part of raw) {
    const chunks = boundedChunks(part.text);
    for (const [chunkIndex, chunk] of chunks.entries()) {
      const index = result.length + 1;
      const title = chunks.length > 1 ? `${part.title.slice(0, 140)}（续 ${chunkIndex + 1}）` : part.title;
      result.push({ section: `s${index}_${digest}`, title, ...(part.parentTitle && { parentTitle: part.parentTitle }), text: chunk });
    }
  }
  return result;
}

/** 分页和精确定位共用同一份版本绑定，不接受旧目录中的节号。 */
export function sectionOffset(section: string) {
  return /^s[1-9]\d{0,4}_[a-f0-9]{20}$/.test(section) ? Number(section.slice(1, section.indexOf('_'))) - 1 : -1;
}

export function readBoundSection(text: string, version: string, section: string): ParsedSection {
  const index = sectionOffset(section);
  if (index < 0) throw new Error('小节引用无效，请重新获取目录');
  const match = splitDocumentSections(text, version)[index];
  if (!match || match.section !== section) throw new Error('文档内容已变化，请重新获取目录');
  return match;
}

function cleanTitle(value: string) {
  return value.replace(/\s+#+\s*$/, '').trim().slice(0, 120).replace(/[\uD800-\uDBFF]$/, '') || '未命名小节';
}

function boundedChunks(block: string): string[] {
  const atoms = splitBlocks(block);
  const chunks: string[] = [];
  let current = '';
  for (const atom of atoms) {
    if (atom.length > MAX_SECTION_CHARS) {
      if (current) chunks.push(current);
      current = '';
      chunks.push(...splitLongAtom(atom));
      continue;
    }
    if (current && current.length + atom.length + 2 > MAX_SECTION_CHARS) {
      chunks.push(current);
      current = '';
    }
    current += (current ? '\n\n' : '') + atom;
  }
  if (current) chunks.push(current);
  return chunks;
}

function splitBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: { char: string; length: number } | undefined;
  for (const line of text.split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = { char:marker[0]!, length:marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      current.push(line);
      continue;
    }
    if (fence) { current.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    current.push(line);
  }
  flush();
  return blocks;
  function flush() {
    const value = current.join('\n').trim();
    if (value) blocks.push(value);
    current = [];
  }
}

function splitLongAtom(atom: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of atom.split('\n')) {
    if (line.length > MAX_SECTION_CHARS) {
      if (current) chunks.push(current);
      current = '';
      for (let offset = 0; offset < line.length;) {
        let end = Math.min(line.length, offset + MAX_SECTION_CHARS);
        if (end < line.length && /[\uD800-\uDBFF]/.test(line[end-1]!)) end--;
        chunks.push(line.slice(offset, end));
        offset = end;
      }
    } else if (current && current.length + line.length + 1 > MAX_SECTION_CHARS) {
      chunks.push(current);
      current = line;
    } else current += (current ? '\n' : '') + line;
  }
  if (current) chunks.push(current);
  return chunks;
}
