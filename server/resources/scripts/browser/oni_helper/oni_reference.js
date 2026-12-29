import { PACK_NAMES } from '../../common/oni_helper/oni_content_packs.js';
import { createReference,kinds,findEntries } from '../../common/oni_helper/oni_reference_index.js';
import { $,el,anchor,button,icon,thumb,getKey,setKey,say,standalone,urlFor } from './oni_reference_ui.js';
import { commonActions,badges,article,compareAllowed,comparisons } from './oni_reference_article.js';
import { about,home } from './oni_reference_home.js';
import { calculator } from './oni_reference_calculators.js';

const sections=[
  ['设计工具','calc','mechanic','guide'],
  ['生产与工程','element','building','recipe','geyser','rocket','room','tech','item'],
  ['星图与地形','cluster','world','biome','worldTrait'],
  ['生态与生活','plant','critter','food','skill','trait','effect','disease','sickness'],
];
const query=$('query'),pack=$('pack'),content=$('content'),rail=$('rail'),menu=$('menu');
const strip=(args)=>Object.fromEntries(Object.entries(args).filter(([,v])=>!!v));
const listing=(q,kind,edition)=>'#'+(new URLSearchParams(strip({q,kind,edition})).toString()||'all');
const resolve=(params,key,object)=>Object.hasOwn(object,params.get(key))?params.get(key):'';
const readIdList=(key,ref)=>{
  const values=getKey(key,[]);
  return Array.isArray(values)?[...new Set(values.filter(v=>ref.byId.has(v)))].slice(0,250):[];
};
function app(ref) {
  const ui={
    stars:readIdList('stars',ref),compared:[],recent:readIdList('recent',ref).slice(0,12),
    star(t) {
      const has=ui.stars.includes(t.id);
      if (has) ui.stars=ui.stars.filter(k=>k!==t.id);
      else ui.stars=[t.id,...ui.stars].slice(0,250);
      if (!setKey('stars',ui.stars)) say('当前浏览器无法保存，收藏仅在此页有效。');
      refreshButtons(t);
    },
    compare(t) {
      if (!compareAllowed(t)) return;
      if (ui.compared.includes(t.id)) ui.compared=ui.compared.filter(k=>k!==t.id);
      else {
        const first=ref.byId.get(ui.compared[0]);
        if (first && first.kind!==t.kind) {
          if (!window.confirm('当前对比的是'+kinds[first.kind]+'。清空后开始对比'+kinds[t.kind]+'？')) return;
          ui.compared=[];
        }
        if (ui.compared.length>=4) return say('最多对比 4 项，请先移出一个条目。');
        ui.compared.push(t.id);
        say('已加入对比 · '+ui.compared.length+' / 4');
      }
      setKey('compare',ui.compared);
      refreshButtons(t);
    },
    clear(){ui.replace([]);},
    replace(ids){ui.compared=ids.slice(0,4);setKey('compare',ui.compared);render(false);},
  };
  const last=readIdList('compare',ref);
  ui.compared=last.filter(k=>compareAllowed(ref.byId.get(k)) && ref.byId.get(k).kind===ref.byId.get(last[0])?.kind).slice(0,4);
  function refreshButtons(t) {
    $('compare-count').textContent=ui.compared.length;
    if (location.hash==='#compare' || location.hash==='#stars') return render(false);
    for (const node of content.querySelectorAll('[data-actions]')) {
      const item=ref.byId.get(node.dataset.actions);
      if (item && (item===t || compareAllowed(item))) node.replaceWith(commonActions(item,ui,node.dataset.mini==='true'));
    }
    const n=$('star-count');
    if (n) n.textContent=ui.stars.length;
  }
  function sidebar(kind,q,edition,hash) {
    pack.value=edition;
    const matches=q||edition ? findEntries(ref,q,{edition}) : ref.entries;
    const counts={};
    for (const e of matches) counts[e.kind]=(counts[e.kind]??0)+1;
    function tab(id,title,href,count,active=false) {
      const countNode=count!=null?el('small','',count):null;
      if (id==='star') countNode.id='star-count';
      const a=anchor(href,'category',icon(id,17),el('span','',title),countNode);
      if (active) a.setAttribute('aria-current','page');
      return a;
    }
    const first=[
      tab('home','首页','#home',null,hash==='home'),
      tab('star','收藏','#stars',ui.stars.length,hash==='stars'),
      tab('recent','最近浏览','#recent',ui.recent.length,hash==='recent'),
      tab('all','全部条目',listing(q,'',edition),matches.length,!kind && (hash==='all'||q||edition)),
    ];
    const groups=sections.map(([label,...ids])=>el('div','side-group',el('h2','',label),
      ids.map(id=>tab(id,kinds[id],listing(q,id,edition),counts[id]??0,id===kind))));
    $('categories').replaceChildren(...first,...groups);
    $('to-calc').classList.toggle('active',kind==='calc');
    $('to-compare').classList.toggle('active',hash==='compare');
    $('compare-count').textContent=ui.compared.length;
    return matches;
  }
  function results(items,label,params) {
    const q=params.get('q')??'',kind=resolve(params,'kind',kinds),edition=resolve(params,'edition',PACK_NAMES);
    const count=el('span','count',items.length+' 项');
    const h=el('div','result-heading',el('h1','',label),count);
    if (q || edition) h.append(anchor(listing('',kind,''),'more','清除筛选',icon('cross',14)));
    content.append(h);
    if (q && kind) content.append(el('p','filter-note','正在「'+kinds[kind]+'」中搜索。 ',anchor(listing(q,'',edition),'','查看全部分类')));
    if (kind==='calc' && !q) {
      const primary=items.filter(t=>!t.key.startsWith('book_')).length;
      content.append(el('p','muted','共 '+primary+' 项专用计算和 '+(items.length-primary)+' 项攻略估算。点击名称调整参数。'));
    }
    if (!items.length) {
      content.append(el('div','frame empty',icon(q?'all':'star',38),
        el('h2','',label==='收藏'?'还没有收藏':label==='最近浏览'?'还没有浏览记录':'没有找到匹配的条目'),
        el('p','muted',label==='收藏'?'点击条目旁的星标，就能在这里快速找到它。':'可以去掉内容包筛选，或把问题缩短为对象名。'),
        anchor(q?listing(q,'',''):'#home','secondary',q?'全库搜索此词':'返回首页')));
      return;
    }
    const rows=el('div','frame search-results');
    content.append(rows);
    const more=button('secondary load-more','显示更多',()=>append());
    let index=0;
    function append(){
      for (const t of items.slice(index,index+24)) {
        if (kind==='calc' && !q && t.key.startsWith('book_') && index && !items[index-1].key.startsWith('book_'))
          rows.append(el('h2','subheading','攻略估算'));
        const a=anchor(urlFor(t.id),'search-link',thumb(ref,t),
          el('div','card-text',el('div','subline',el('strong','',t.title),
            !kind && el('small','type',kinds[t.kind]),badges(t).filter((_,i)=>t.editions[i]!=='COMMON')),
          el('span','',t.summary||t.key)));
        rows.append(el('div','search-hit',a,commonActions(t,ui,true)));
        index++;
      }
      more.hidden=index>=items.length;
      more.textContent='再显示 '+Math.min(24,items.length-index)+' 项（剩余 '+(items.length-index)+'）';
    }
    append();
    content.append(more);
  }

  function render(scroll=true) {
    const hash=location.hash.slice(1)||'home', params=new URLSearchParams(hash);
    const id=params.get('id'),item=ref.byId.get(id);
    const kind=item?.kind??resolve(params,'kind',kinds),edition=resolve(params,'edition',PACK_NAMES);
    const q=(params.get('q')??'').slice(0,160);
    if (query.value!==q) query.value=q;
    if (item && ui.recent[0]!==id) {
      ui.recent=[id,...ui.recent.filter(k=>k!==id)].slice(0,12);
      setKey('recent',ui.recent);
    }
    const list=sidebar(kind,q,edition,hash);
    content.replaceChildren();
    if (hash==='home') home(ref,content,ui.recent);
    else if (hash==='about') about(ref,content);
    else if (hash==='compare') comparisons(ref,ui.compared,content,ui);
    else if (hash==='stars' || hash==='recent') results(ui[hash].map(k=>ref.byId.get(k)),hash==='stars'?'收藏':'最近浏览',params);
    else if (id && !item) content.append(el('p','notice','找不到这个条目。请从搜索结果中重新选择。'));
    else if (item?.kind==='calc') calculator(ref,item,content,params,ui);
    else if (item) article(ref,item,content,ui);
    else results(kind?list.filter(t=>t.kind===kind):list,q?'“'+q+'”':kinds[kind]??'全部条目',params);
    document.title=(item?.title??content.querySelector('h1')?.textContent??'图鉴与计算')+' · 缺氧';
    if (scroll) {
      window.scrollTo(0,0);
      if (document.activeElement!==query) content.focus({preventScroll:true});
    }
    rail.classList.remove('open');
    menu.setAttribute('aria-expanded','false');
  }
  for (const [id,name] of Object.entries(PACK_NAMES)) pack.append(new Option(name,id));
  pack.onchange=()=>{
    const p=new URLSearchParams(location.hash.slice(1));
    const active=resolve(p,'kind',kinds) || ref.byId.get(p.get('id'))?.kind;
    location.hash=listing(query.value,active,pack.value);
    rail.classList.remove('open');menu.setAttribute('aria-expanded','false');
  };
  let timer,composing=false;
  function updateSearch() {
    clearTimeout(timer);
    const p=new URLSearchParams(location.hash.slice(1));
    const kind=resolve(p,'kind',kinds);
    const href=listing(query.value,kind,pack.value);
    if (href===location.hash) return;
    const method=p.has('q')?'replaceState':'pushState';
    history[method](null,'',href);
    render();
  }
  query.oncompositionstart=()=>{composing=true;};
  query.oncompositionend=()=>{composing=false;updateSearch();};
  query.oninput=()=>{
    clearTimeout(timer);
    if (!composing) timer=setTimeout(updateSearch,100);
  };
  $('search-form').onsubmit=event=>{
    event.preventDefault();
    updateSearch();
    if (query.value.trim()) content.querySelector('.search-link')?.click();
  };
  menu.onclick=()=>menu.setAttribute('aria-expanded',String(rail.classList.toggle('open')));
  document.addEventListener('keydown',event=>{
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key==='/' && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)) {
      event.preventDefault();query.focus();query.select();
    }
    if (event.key==='Escape') {
      if (document.activeElement===query && !query.value) query.blur();
      rail.classList.remove('open');menu.setAttribute('aria-expanded','false');
    }
  });
  window.addEventListener('hashchange',()=>{clearTimeout(timer);render();});
  document.querySelector('.skip').onclick=e=>{e.preventDefault();content.focus();};
  $('to-helper').hidden=standalone;
  render();
}

async function init() {
  try {
    let data=globalThis.ONI_REFERENCE_DATA;
    if (!data) {
      const response=await fetch('/config/oni_reference.json');
      if (!response.ok) throw Error('资料响应失败');
      data=await response.json();
    }
    app(createReference(data));
  } catch (error) {
    content.replaceChildren(el('p','notice','图鉴未能载入。请检查插件文件是否完整，刷新后重试。'));
    console.error(error);
  }
}
void init();
