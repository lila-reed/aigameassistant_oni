import { showChapter } from './oni_chapter.js';
import { kinds,tables } from '../../common/oni_helper/oni_reference_index.js';
import { valueGroups,celsius,fmt } from '../../common/oni_helper/oni_reference_values.js';
import { compareEntries,sourceType,sourcesFor } from '../../common/oni_helper/oni_reference_api.js';
import { packName } from '../../common/oni_helper/oni_content_packs.js';
import { el,anchor,external,button,icon,urlFor,standalone,copy,thumb,table,sectionTitle } from './oni_reference_ui.js';

export const compareAllowed = t => Object.hasOwn(tables,t.kind);
export function badges(t) {
  return t.editions.map(pack=>el('span','pack'+(pack==='COMMON'?' neutral':''),packName(pack)));
}
export function commonActions(t,actions,mini=false) {
  const controls=el('div','quick-actions');
  controls.dataset.actions=t.id;
  controls.dataset.mini=String(mini);
  const toggle=(name,active,add,remove,cb)=>{
    const label=active ? remove : add;
    const b=button('action'+(active?' on':''),label+' · '+t.title,cb,icon(name,17),mini?null:el('span','',label));
    b.setAttribute('aria-pressed',String(active));
    if (name==='star' && active) b.querySelector('svg').setAttribute('fill','currentColor');
    return b;
  };
  if (compareAllowed(t)) controls.append(toggle('compare',actions.compared.includes(t.id),'加入对比','移出对比',()=>actions.compare(t)));
  controls.append(toggle('star',actions.stars.includes(t.id),'收藏','已收藏',()=>actions.star(t)));
  if (!mini) controls.append(button('action','复制条目链接',()=>copy(location.href),icon('share',17),'复制链接'));
  return controls;
}
export function articleHeading(ref,t,actions) {
  const breadcrumb=el('div','crumb',anchor('#home','','首页'),' / ',anchor('#kind='+t.kind,'',kinds[t.kind]),' / ',sourceType(t));
  return el('div','article-head',breadcrumb,el('div','title-row',
    t.kind!=='calc' && thumb(ref,t,'large'),el('div','article-title',el('h1','',t.title),
    el('div','subline',badges(t),t.row.en && el('span','',t.row.en),
      button('id-copy','复制条目 ID',()=>copy(t.id),t.id,icon('share',13)))),
    commonActions(t,actions)));
}
export function sources(ref,t) {
  const links=sourcesFor(t);
  return el('footer','article-sources',el('span','',sourceType(t)+' · '+ref.data.build),
    links.map(({title,url})=>external(url,'',title+' ↗')));
}
export function links(ref,t) {
  const groups=new Map();
  for (const {id,label} of t.links) {
    const related=ref.byId.get(id);
    const category=related.kind==='calc' ? '计算' : label;
    if (!groups.has(category)) groups.set(category,new Map());
    groups.get(category).set(id,related);
  }
  const widgets=el('aside','related');
  for (const [title,items] of groups) {
    const section=el('section','frame relation',el('div','section-title',el('h3','',title),el('small','',items.size)));
    const links=el('div','relation-list');
    const list=[...items.values()];
    const addLink=r=>{
      const link=anchor(urlFor(r.id,r.kind==='calc' ? {from:t.id}:{}),'rel-row',
        r.kind==='calc' ? icon('calc',16):icon(r.kind,16),
        el('span','',r.title),icon('right',14));
      link.title=r.kind==='recipe' ? r.summary : r.title;
      return link;
    };
    links.append(...list.slice(0,6).map(addLink));
    section.append(links);
    if (list.length>6) {
      const more=button('more','展开其余 '+(list.length-6)+' 条',()=>{
        links.append(...list.slice(6).map(addLink));
        more.remove();
      });
      section.append(more);
    }
    widgets.append(section);
  }
  return widgets;
}
function temperatureBand(t) {
  const {warningLow,warningHigh,lethalLow,lethalHigh}=t.row.temperatureK??{};
  const temperatures=[lethalLow,warningLow,warningHigh,lethalHigh].map(celsius);
  if (temperatures.some(v=>v==null) || temperatures[3]<=temperatures[0] ||
      temperatures.some((v,i)=>i && v<temperatures[i-1])) return;
  const animal=t.kind==='critter';
  const span=(from,to,label,cls)=>{
    const bar=el('div','thermal-strip');
    const arr=animal?[from,to]:temperatures;
    if (animal) bar.append(el('div','bar '+cls));
    else for (let i=0;i<3;i++) {
      const b=el('div','bar '+['cold','ok','hot'][i]);
      b.style.flexGrow=String(temperatures[i+1]-temperatures[i]);
      bar.append(b);
    }
    return el('div','range-vis',el('div','section-title',el('span','',label),el('strong','',fmt(from)+' 至 '+fmt(to)+' °C')),bar,
      el('div','ends',el('span','',fmt(arr[0])+'°'),el('span','',fmt(arr.at(-1))+'°')));
  };
  const [low,lo,hi,high]=temperatures;
  const node=el('section','frame visual',el('h2','',animal ? '两种温度分别看' : '植株温区'),
    span(lo,hi,animal?'舒适体温':'生长适温','ok'));
  if (animal) node.append(el('p','muted','外温致死边界为 '+fmt(low)+' 至 '+fmt(high)+' °C。体温和占格外温的取样不同。'));
  else node.append(el('p','muted','绿色表示生长适温，条带两端为生存边界。按植株本体温度判断。'));
  return node;
}
function conversion(ref,t) {
  const p=t.kind==='recipe' ? t.row : t.kind==='building' ? ref.process.get(t.key) : undefined;
  if (!p?.inputs?.length || !p?.outputs?.length) return;
  const draw=rows=>el('div','substances',rows.map(v=>{
    const unit=t.kind==='recipe' ? v.unit==='unit'?'件':'kg' : 'kg/s';
    const value=el('strong','',fmt(v.rateKgPerS??v.amount)+' '+unit);
    const id=ref.native.get(v.id);
    return id?anchor(urlFor(id),'material',ref.name(v.id),value):el('div','material',ref.name(v.id),value);
  }));
  return el('section','frame visual',el('h2','',t.kind==='recipe'?'每批加工':'额定物料流量'),
    el('div','converts',draw(p.inputs),icon('right',27),draw(p.outputs)));
}

export function article(ref,t,container,actions) {
  const heading=articleHeading(ref,t,actions);
  const details=el('div','facts');
  const special=conversion(ref,t) ?? (['plant','critter'].includes(t.kind) && temperatureBand(t));
  if (special) details.append(special);
  if (t.kind==='mechanic') details.append(el('p','lead',t.summary));
  if (t.kind==='guide') {
    const offline=globalThis.ONI_REFERENCE_GUIDES?.[t.id];
    if (standalone && offline) {
      const body=el('article','frame prose offline-article');
      showChapter(body,offline,id=>{location.hash=urlFor(id);},urlFor);
      details.append(body);
    }
    else if (!standalone) details.append(external('/html/oni_helper.html#'+t.id,'primary','阅读手册全文',icon('right',16)));
    else details.append(el('p','notice','可在缺氧助手的文档库按编号查阅全文。'));
  }
  for (const {title,rows} of valueGroups(ref,t)) {
    const list=el('dl',t.kind==='mechanic'?'fact-list notes':'fact-list');
    for (const [label,value] of rows) list.append(el('div','fact',el('dt','',label),el('dd','',value)));
    details.append(el('section','frame fact-group',el('h2','',title),list));
  }
  if (compareAllowed(t)) {
    const source=el('details','frame raw',el('summary','','查看原始字段'));
    source.ontoggle=()=>{
      if (!source.open || source.children.length>1) return;
      const values={...t.row};
      if (t.kind==='building' && ref.process.has(t.key)) values.process=ref.process.get(t.key);
      source.append(el('pre','',JSON.stringify(values,null,2)));
    };
    details.append(source);
  }
  const aside=links(ref,t);
  container.append(heading,el('div','article-grid'+(aside.childElementCount?'':' single'),details,aside),sources(ref,t));
}

export function comparisons(ref,ids,container,actions) {
  const heading=el('div','section-title',el('h1','','条目对比'),
    ids.length?button('secondary','清空对比',actions.clear):null);
  container.append(heading);
  const first=ref.byId.get(ids[0]);
  const search=anchor(first?'#kind='+first.kind:'#kind=element','secondary',icon('plus',16),first?'添加同类条目':'选择条目');
  const picked=ids.map(id=>{
    const item=ref.byId.get(id);
    return el('div','chosen',anchor(urlFor(item.id),'',thumb(ref,item),item.title),
      button('icon-only','移出对比 · '+item.title,()=>actions.compare(item),icon('cross',15)));
  });
  container.append(el('p','muted','选择 2 至 4 个同类条目。按属性对齐，未列出的值保留为空。'),
    el('div','picked',picked,ids.length<4 && search));
  if (ids.length<2) {
    const samples=[['常用冷却液','element:Water','element:DirtyWater','element:Petroleum','element:SuperCoolant'],
      ['绒犸兔与皇犸兔','critter:IceBelly','critter:GoldBelly'],
      ['驯化作物','plant:BasicSingleHarvestPlant','plant:CarrotPlant','plant:BeanPlant']];
    container.append(el('div','frame samples',el('h2','','试试这些对比'),
      samples.filter(([, ...items])=>items.every(id=>ref.byId.has(id))).map(([label,...items])=>
        button('secondary',label,()=>actions.replace(items)))));
    return;
  }
  const {columns,groups}=compareEntries(ref,ids);
  const groupsBox=el('div','comparisons');
  const only=el('input');only.type='checkbox';
  const show=()=>{
    groupsBox.replaceChildren();
    for (const g of groups) {
      const rows=g.rows.filter(r=>!only.checked || new Set(r.slice(1)).size>1);
      if (rows.length) groupsBox.append(el('section','frame comparison',table(
        [g.title,...columns.map(t=>anchor(urlFor(t.id),'',t.title))],rows,'compare-table')));
    }
    if (!groupsBox.childElementCount) groupsBox.append(el('p','notice','所列属性都相同。'));
  };
  only.onchange=show;
  show();
  container.append(el('label','tick',only,'只看有差异的属性'),groupsBox);
}
