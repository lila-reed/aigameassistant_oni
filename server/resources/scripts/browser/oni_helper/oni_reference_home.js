import { referenceSources } from '../../common/oni_helper/oni_reference_notes.js';
import { PACK_NAMES } from '../../common/oni_helper/oni_content_packs.js';
import { fmt } from '../../common/oni_helper/oni_reference_values.js';
import { el,anchor,external,icon,svgNode,asset,sectionTitle,rowLink,urlFor } from './oni_reference_ui.js';

function oxygenDemo(ref) {
  const p=ref.process.get('Electrolyzer');
  const o=p.outputs.find(v=>v.id==='Oxygen').rateKgPerS,h=p.outputs.find(v=>v.id==='Hydrogen').rateKgPerS;
  const water=p.inputs.find(v=>v.id==='Water').rateKgPerS;
  const slider=el('input');
  slider.type='range'; slider.min=0; slider.max=100; slider.step=1; slider.value=90;
  slider.id='demo-rate';
  slider.setAttribute('aria-label','电解器开工率百分比');
  const percent=el('output','');
  percent.htmlFor.add(slider.id);
  const load=el('strong','');
  const go=anchor(urlFor('calc:spom'),'hero-link','按人数反算设备',icon('right',16));
  const diagram=svgNode('svg',{viewBox:'0 0 450 219',role:'img','aria-label':'电解器进水及氧气、氢气的平均产量'});
  const draw=(type,attrs,...children)=>{const t=svgNode(type,attrs,...children);diagram.append(t);return t;};
  const label=(x,y,t,cls)=>draw('text',{x,y,'text-anchor':'middle',class:cls},t);
  const pipe=(path,tone)=>{
    draw('path',{d:path,fill:'none',stroke:'#0f2f3d','stroke-width':13,'stroke-linejoin':'round'});
    draw('path',{d:path,fill:'none',stroke:tone,'stroke-width':5,'stroke-linejoin':'round'});
    draw('path',{d:path,fill:'none',stroke:'#effff7','stroke-width':2,opacity:.72,'stroke-dasharray':'5 13'});
  };
  pipe('M78 109H189','#82d7fc');
  pipe('M232 97H291V53H361','#82e3bf');
  pipe('M232 121H291V167H361','#f6b984');
  for (const [x,y] of [[94,109],[291,53],[291,167],[291,109]]) {
    draw('circle',{cx:x,cy:y,r:6,fill:'#163944',stroke:'#7ca3ab','stroke-width':2});
    draw('circle',{cx:x,cy:y,r:2,fill:'#deefe9'});
  }
  const io=(x,y,material,name,tone)=>{
    const g=svgNode('a',{href:urlFor('element:'+material),class:'flow-node','aria-label':'查看'+name},
      svgNode('rect',{x:x-46,y:y-31,width:92,height:62,rx:11,fill:'#153945',stroke:tone,'stroke-width':1.4}),
      svgNode('text',{x,y:y-6,'text-anchor':'middle',fill:tone,class:'io-label'},name));
    const rate=svgNode('text',{x,y:y+16,'text-anchor':'middle',class:'io-rate'});
    g.append(rate);diagram.append(g);return rate;
  };
  const source=io(51,109,'Water','水','#95ddff'), oxy=io(396,53,'Oxygen','氧气','#9eefd0'), hyd=io(396,167,'Hydrogen','氢气','#ffbf8c');
  for (const r of [84,74]) draw('circle',{cx:201,cy:109,r,stroke:'#92cbc6','stroke-width':1,opacity:0.35,'stroke-dasharray':r===84?'2 5':'none',fill:'none'});
  const url=asset('Electrolyzer.png');
  const link=svgNode('a',{href:urlFor('building:Electrolyzer'),'aria-label':'查看电解器'});
  link.append(svgNode('circle',{cx:201,cy:109,r:65,fill:'#244e58',stroke:'#70b4ac','stroke-width':2}));
  if (url) link.append(svgNode('image',{href:url,x:149,y:57,width:104,height:104,preserveAspectRatio:'xMidYMid meet'}));
  else link.append(svgNode('text',{x:201,y:114,'text-anchor':'middle',class:'io-rate'},'电解器'));
  diagram.append(link);
  label(201,209,'1 台  ·  '+fmt(p.activePowerW)+' W 运行功率','io-foot');
  slider.oninput=()=>{
    const share=Number(slider.value)/100;
    percent.value=slider.value+'%';
    load.textContent=fmt(o*share/0.1);
    source.textContent=fmt(water*share*1000)+' g/s';
    oxy.textContent=fmt(o*share*1000)+' g/s';
    hyd.textContent=fmt(h*share*1000)+' g/s';
    if (Number(slider.value)>0) {
      go.href=urlFor('calc:spom',{uptime:slider.value});
      go.firstChild.textContent='按人数反算设备';
    } else {
      go.href=urlFor('calc:spom');
      go.firstChild.textContent='停机无产出，查看供氧示例';
    }
  };
  slider.oninput();
  const left=el('div','demo-info',
    el('span','eyebrow',el('i','dot'),'制氧算例'),
    el('h1','','一台电解器能供几人？'),
    el('p','demo-number','相当于 ',load,' 人的平均耗氧量'),
    el('div','range-row',el('span','','开工率'),slider,percent),
    el('p','demo-hint','每人按 100 g/s 计。实际供氧还受抽气、供水和背压限制。'),
    go);
  return el('section','demo',left,el('div','demo-figure',diagram));
}

const shortcuts=[
  ['balance','生产链平衡','由供需反推台数','recipe'],
  ['ranch','动物与饲料','活株、喂料与空间','critter'],
  ['coolant','液冷机与旁通','单包温差与耗电','heat'],
  ['rocket','火箭与航程','装配、燃料与氧化剂','rocket'],
  ['atmosphere','植物逐格诊断','区分杂气和低压','plant'],
  ['geyser','间歇泉开发','调谐、产量与储备','geyser'],
  ['wall','天然背景墙','同格换热与平衡','element'],
  ['climate','农牧温区','找出冷热夹层','biome'],
];
export function home(ref,container,recent) {
  const count=ref.entries.length.toLocaleString('zh-CN');
  const intro=el('div','page-intro',el('div','eyebrow','本地资料库',el('span','line-sep'),ref.data.build),
    el('span','muted',count+' 条资料与工具 · '+ref.data.packs.length+' 个内容包'));
  const gallery=el('div','shortcuts',shortcuts.map(([id,title,body,i])=>
    anchor(urlFor('calc:'+id),'shortcut',el('span','glyph',icon(i,23)),
      el('span','row-meta',el('strong','',title),el('small','',body)),icon('right',17))));
  const calculators=el('section','start-calcs',sectionTitle('常用计算',anchor('#kind=calc','more','全部 '+ref.counts.calc+' 项',icon('right',15))),gallery);
  const features=el('section','featured',sectionTitle('机制速查',anchor('#kind=mechanic','more','全部机制',icon('right',15))),
    el('div','frame link-list',['insulation','atmosphere','backwall','zoning','pantry','geotune'].map(key=>{
      const t=ref.byId.get('mechanic:'+key);
      return anchor(urlFor(t.id),'feature-row',el('strong','',t.title),icon('right',16));
    })));
  const popular=recent.length?recent.slice(0,6):['element:Water','building:Electrolyzer','critter:IceBelly','plant:CarrotPlant','element:Steel','building:LiquidConditioner'];
  container.append(intro,oxygenDemo(ref),
    el('div','start-grid',calculators,features),
    el('section','popular',sectionTitle(recent.length?'最近浏览':'常查条目'),
      el('div','frame recent-list',popular.map(id=>rowLink(ref,ref.byId.get(id))))));
}

export function about(ref,container) {
  const {data,counts}=ref;
  const title=el('div','article-title',el('span','eyebrow','数据版本'),el('h1','','资料来源与适用范围'));
  const summary=el('section','frame prose',el('h2','','本机游戏配置 · '+data.build),
    el('p','','静态数据取自这一版本全内容包启用后的主菜单，涵盖 '+data.packs.map(id=>PACK_NAMES[id]).join('、')+'。未读取玩家存档。游戏更新后须重新生成并核对。'),
    el('p','','内容包筛选包含配置要求和主题关联。未标出专属内容的条目标为通用。实际能否建造、出现和解锁，请检查存档、星体、科技与模组。'),
    el('p','','收录 '+counts.element+' 个元素、'+counts.building+' 个建筑、'+counts.recipe+' 条配方等。配方和连续生产的统计方式不同。只列有可靠换算的可计算项目，未收录的数值保留未知。'),
    el('h2','','计算和判读'),
    el('p','','每周期 '+data.cycleSeconds+' 模拟秒。面板温度以 °C 显示，温差可用 K。原始数据中的温度字段名以 K 结尾时为开尔文。配置值和公式描述理想条件，现场还要检查可达性、停机、温度分布和实际吞吐。'),
    el('p','','计算器中的初始数值均为示例。收藏、浏览记录和保存的方案只留在当前浏览器。图鉴和计算在本地完成，点击下方外部资料链接时才访问相应网站。'));
  const links=el('section','frame prose',el('h2','','延伸阅读'),
    el('p','','机制说明会区分本机配置、官方改动、社区实验和估算假设。生产链与航天工具参考 ONI Canvas 提出的问题和公开算例。'),
    el('div','sources',Object.values(referenceSources).map(([title,url])=>external(url,'source',title,' ↗'))));
  container.append(title,summary,links);
}
