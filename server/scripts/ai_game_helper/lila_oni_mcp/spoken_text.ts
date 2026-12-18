/** 只朗读正文，保留链接标题、数值和单位。原始工具数据不交给语音服务。 */
export function spokenParts(text:string):string[] {
  if(/^\s*[\[{]/.test(text)) {
    try {JSON.parse(text);return [];} catch { /* 混合正文仍按段落处理。 */ }
  }
  const plain=text
    .replace(/(\x60{3}|~~~)[\s\S]*?(?:\1|$)/g,' ')
    .replace(/\bONI1(?:\[[^\]]*\]|:[\w-]+)/g,' ')
    .replace(/!?\[([^\]]*)\]\([^\s)]*\)/g,'$1')
    .replace(/(?:https?:\/\/|\bwww\.)[^\s，。！？；）]+/gi,' ')
    .replace(/^\s*(?:tool|function|arguments(?:Json)?|parameters|input)\s*[:：].*$/gim,' ')
    .replace(/^\s*(?:\{.*\}|\[.*\])\s*$/gm,' ')
    .replace(/\{[^{}]*\}/g,' ').replace(/<[^>\n]*>/g,' ')
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s+/gm,'')
    .replace(/(?:\*\*|__|~~|\x60|\*|\|)/g,'')
    .replace(/\s+/g,' ').trim();
  if(!/[\p{L}\p{N}]/u.test(plain))return [];
  const parts:string[]=[];
  for(let start=0;start<plain.length;) {
    let end=Math.min(start+500,plain.length);
    if(end<plain.length) {
      const boundary=plain.slice(start,end).search(/[。！？!?；][^。！？!?；]*$/);
      if(boundary>=0)end=start+boundary+1;
      else if(/[\uD800-\uDBFF]/.test(plain[end-1]))end--;
    }
    parts.push(plain.slice(start,end).trim());
    start=end;
  }
  return parts;
}
