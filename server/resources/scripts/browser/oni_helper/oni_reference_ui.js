import { kinds } from '../../common/oni_helper/oni_reference_index.js';

export const $ = id => document.getElementById(id);
export const standalone = location.protocol==='file:';
export const urlFor = (id,opts={})=>'#'+new URLSearchParams({id,...opts});
export const getKey = (k,fallback) => {
  try { return JSON.parse(localStorage.getItem('oni.reference.v1.'+k)) ?? fallback; }
  catch { return fallback; }
};
export const setKey = (k,v) => {
  try { localStorage.setItem('oni.reference.v1.'+k,JSON.stringify(v));return true; }
  catch { return false; }
};
export function el(tag,cls,...children) {
  const element=document.createElement(tag);
  if (cls) element.className=cls;
  element.append(...children.flat().filter(c=>c!==false && c!=null));
  return element;
}
export function anchor(href,cls,...children) {
  const a=el('a',cls,...children);
  a.href=href;
  return a;
}
export function external(href,cls,...children) {
  const a=anchor(href,cls,...children);
  a.target='_blank';
  a.rel='noopener noreferrer';
  return a;
}
export function button(cls,title,click,...children) {
  const b=el('button',cls,...(children.length ? children : [title]));
  b.type='button';
  b.title=title;
  b.setAttribute('aria-label',title);
  b.onclick=click;
  return b;
}
export function select(title,choices,value,onChange) {
  const s=el('select','input');
  s.setAttribute('aria-label',title);
  for (const [id,label,disabled] of choices) {
    const o=new Option(label,id);
    o.disabled=disabled===true;
    s.append(o);
  }
  s.value=value ?? '';
  s.onchange=()=>onChange(s.value);
  return s;
}
export function numeric(title,value,onInput,{min,max,integer,optional}={}) {
  const n=el('input','input');
  n.type='number';
  n.step=integer?'1':'any';
  n.inputMode=integer?'numeric':'decimal';
  n.value=Number.isFinite(value)?String(Number(value.toPrecision(12))):'';
  if (min!=null) n.min=String(min);
  if (max!=null) n.max=String(max);
  n.required=!optional;
  if (optional) n.placeholder='未提供';
  n.setAttribute('aria-label',title);
  n.oninput=()=>onInput(n.value==='' ? undefined : n.valueAsNumber);
  return n;
}
export const field=(title,control,cls='')=>el('label','field '+cls,el('span','',title),control);
export function checkbox(title,value,onChange) {
  const check=el('input');
  check.type='checkbox'; check.checked=!!value;
  check.onchange=()=>onChange(check.checked);
  return el('label','tick',check,title);
}
export function table(header,rows,cls='') {
  const t=el('table',cls);
  t.append(el('thead','',el('tr','',header.map(v=>el('th','',v)))),
    el('tbody','',rows.map(row=>el('tr','',row.map((v,i)=>el(i?'td':'th','',v??'—'))))));
  return el('div','table-scroll',t);
}
export function svgNode(name,attrs={},...children) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg',name);
  for (const [k,v] of Object.entries(attrs)) svg.setAttribute(k,v);
  svg.append(...children);
  return svg;
}
const icons={
 home:'M3 10 12 3l9 7v10H3zM9 20v-7h6v7',
 all:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 star:'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.9L12 18l-6.2 3.1L7 14.2 2 9.3l6.9-1z',
 recent:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 6v6l4 2',
 calc:'M6 2h12a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM8 6h8v3H8zM9 13h.1m3 0h.1m3 0h.1M9 17h.1m3 0h.1m3 0h.1',
 element:'M9 3h6M10 3v7l-6 9q-1 2 1 2h14q2 0 1-2l-6-9V3M8 14h8',
 building:'M3 21V7h7V3h6v18M16 10h5v11H2m4-10h1m-1 4h1m5-8h1m-1 4h1m-1 4h1',
 recipe:'M3 7h15l-4-4m4 4-4 4m7 6H6l4 4m-4-4 4-4',
 plant:'M12 22v-8C12 6 19 4 22 4q0 11-10 11M12 18C3 18 2 9 2 9s8-1 10 6',
 critter:'M6 16q6-12 12 0c4 7-4 3-6 3s-10 4-6-3M4 8a1.5 2 0 1 0 .1 0M9 3a1.5 2 0 1 0 .1 0M15 3a1.5 2 0 1 0 .1 0M20 8a1.5 2 0 1 0 .1 0',
 food:'M3 13h18q-2 7-9 7t-9-7M8 21h8M8 9q-3-2 0-5m4 5q-3-2 0-5m4 5q-3-2 0-5',
 cluster:'M4 7l7-4 9 6-3 10-9 1-4-13M11 3l6 16M4 7l16 2-12 11M3 7a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
 world:'M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0M1 16Q0 20 12 15T22 7',
 biome:'M2 20l7-15 5 10 3-6 5 11zM6 12l3-2 3 2',
 worldTrait:'M13 2l2 7 7 3-7 2-2 8-3-8-8-2 8-3z',
 geyser:'M2 21l6-9h8l6 9zM12 9V2M7 8 4 4m13 4 3-4',
 rocket:'M7 12Q10 3 21 3q0 11-9 14zM7 12 3 11q2-5 7-4m2 10 1 4q5-2 4-7M3 21l4-4m7-9a1.5 1.5 0 1 0 .1 0',
 room:'M3 20h18V4H3v16ZM7 20V8h7v12m-3-6h.1',
 tech:'M9 4h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 9v4H6v3m6-3h6v3',
 item:'m3 7 9-5 9 5v10l-9 5-9-5zm0 0 9 5 9-5m-9 5v10m-5-17 9 5',
 skill:'M12 3a7 7 0 1 1-.1 0M8 16v6l4-2 4 2v-6m-7-6 2 2 4-4',
 trait:'M12 3a4 4 0 1 1-.1 0M4 21q0-7 8-7t8 7',
 effect:'M2 12h5l3-8 4 16 3-8h5',
 disease:'M12 4a8 8 0 1 1-.1 0M12 2v2m0 16v2M2 12h2m16 0h2M9 9h.1M14 9h.1M12 14h.1',
 sickness:'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',
 mechanic:'M8 16a8 8 0 1 1 8 0v2H8zm1 5h6m-3-3v-7m-3-2 3 2 3-2',
 guide:'M12 6Q5 2 2 5v14q5-2 10 1 5-3 10-1V5q-3-3-10 1v14',
 compare:'M3 5h7v14H3zM14 5h7v14h-7zM6 9h1m10 0h1',
 share:'M8 16H4V4h12v4M8 8h12v12H8z',
 plus:'M5 12h14m-7-7v14',cross:'m6 6 12 12M6 18 18 6',
 right:'M4 12h16m-7-7 7 7-7 7',back:'M20 12H4m7-7-7 7 7 7',
 down:'M12 4v16m7-7-7 7-7-7',up:'M12 20V4m7 7-7-7-7 7',
 heat:'M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0m2-4v7M18 6h3m-3 4h2',
};
export function icon(name,size=19) {
  return svgNode('svg',{class:'i',width:size,height:size,viewBox:'0 0 24 24','aria-hidden':true,
    fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round'},
    svgNode('path',{d:icons[name] ?? icons.all}));
}

export function asset(name) {
  if (!/^[\w./-]+\.png$/.test(name) || name.includes('..')) return null;
  return standalone ? globalThis.ONI_REFERENCE_IMAGES?.[name] : '/image/oni/'+name;
}
export function thumb(ref,t,size='') {
  const badge=el('span','thumb '+size);
  badge.dataset.kind=t.kind;
  const building=t.kind==='recipe' ? t.row.machines[0] : t.kind==='rocket' ? t.key : null;
  const url=asset(t.row.icon ?? ref.raw.building.get(building)?.icon);
  if (url) {
    const img=el('img');
    img.alt=''; img.loading='lazy';
    img.onerror=()=>badge.replaceChildren(icon(t.kind,22));
    img.src=url;
    badge.classList.add('art');
    badge.append(img);
  } else if (t.kind==='element') {
    badge.dataset.state=t.row.state;
    badge.append(icon('element',size==='large'?38:21));
  } else badge.append(icon(t.kind,size==='large'?38:22));
  return badge;
}
let toastTimer;
export function say(text) {
  const target=$('toast');
  target.textContent=text;
  target.hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{target.hidden=true;},3200);
}
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    say('已复制到剪贴板');
  } catch {
    window.prompt('复制以下内容',text);
  }
}
export function rowLink(ref,item,label) {
  return anchor(urlFor(item.id),'row-link',thumb(ref,item),el('span','row-meta',el('strong','',item.title),
    el('small','',label??kinds[item.kind])),icon('right',16));
}
export function sectionTitle(title,...actions) {
  return el('div','section-title',el('h2','',title),...actions);
}
