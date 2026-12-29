import { ATLAS_CONFIG, atlasWarning, readManifest } from '../../common/oni_helper/oni_atlas.js';
import { parseBlueprint } from '../../common/oni_helper/oni_blueprint.js';
import { indexSheet, LAYERS, SIDES } from '../../common/oni_helper/oni_blueprint_map.js';
import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';
import { blueprintCanvas } from './oni_blueprint_canvas.js';

const get = id => document.getElementById(id);
const NOTES = {function:'功能与效能',construction:'建造',startup:'启动',remarks:'备注'};
const DIRECTIONS = {input:'输入',output:'输出',secondaryOutput:'次级输出'};
const MEDIA = {Gas:'气体',Liquid:'液体',Solid:'固体',logic:'信号',power:'电力'};
/** Never render chat text, imported titles or native labels as HTML. */
function node(tag,text,css) {
  const element=document.createElement(tag);
  element.textContent=text;
  if(css)element.className=css;
  return element;
}

/** One reusable dialog for local paste, the sample and both sides' chat attachments. */
export function setupBlueprint(api,attach) {
  const dialog=get('blueprint-viewer'), side=get('bp-side'), detail=get('bp-inspect');
  const canvas=blueprintCanvas(get,inspect);
  let scene, atlas, gameBuild, revision=0;
  /** A fresh page always rechecks the manifest, independently of cached PNGs. */
  const ready=fetch(ATLAS_CONFIG,{cache:'no-store',credentials:'omit'})
    .then(r=>r.ok?r.json():null).then(readManifest)
    .catch(()=>({buildings:{},elements:{}}))
    .then(data=>{atlas=data;syncVersion(gameBuild);});
  /** Remain visible even after a successful copy or a late connection change. */
  function syncVersion(build) {
    gameBuild=build;
    if (!atlas) return;
    const warning=atlasWarning(atlas,build);
    for (const id of ['atlas-alert','bp-alert']) {
      const target=get(id);
      if (target.textContent!==warning) target.textContent=warning;
      target.hidden=!warning || (id==='atlas-alert' && !build && !!atlas.gameBuild);
    }
  }
  const info=get('bp-info');
  const names=(id)=>atlas.elements[id]?.name || id;
  const contents=r=>names(r.element)+' · '+r.massKg+' kg · '+(r.temperatureK-273.15).toFixed(2)+' °C';
  function status(text='') {
    get('bp-status').textContent=text;
    get('bp-status').hidden=!text;
  }
  function toggle(preview) {
    get('bp-input').hidden=preview;
    for (const id of ['bp-preview','bp-copy','bp-discuss','bp-import']) get(id).hidden=!preview;
    get('bp-back').hidden=!scene;
    get('bp-title').textContent=preview ? scene.sheet.notes.title || '未命名蓝图' : '蓝图查看器';
    info.textContent=preview ? scene.sheet.size.join(' × ')+' · 外框 '+(scene.sheet.size[0]*scene.sheet.size[1])+' 格 · '+scene.sheet.items.length+' 条记录 · '+scene.sheet.markers.length+' 个标记' : '导入 oni.blueprint.v1 文本';
    if(atlas?.gameBuild) info.textContent+=' · 图集 '+atlas.gameBuild;
    status();
    if (!dialog.open) dialog.showModal();
  }
  /** Include hidden layers in the inspection results, clearly identified as such. */
  function inspect(x,y) {
    const {sheet,index}=scene;
    const marker=sheet.markers.find(m=>m.x===x && m.y===y);
    detail.replaceChildren(node('h3','格子  ('+x+', '+y+')'));
    if (marker) detail.append(node('p','标记 '+marker.number+' · '+(marker.note||'无备注'),'pin-info'));
    const rows=index.at(x,y);
    if (!marker && !rows.length) detail.append(node('small','蓝图未记录此格。'));
    for (const {row,layer} of rows) {
      const item=node('section','');
      const name=row.kind==='matter' ? '格内物质' : atlas.buildings[row.prefab]?.name || row.prefab;
      item.append(node('strong',name),node('small',LAYERS[layer][0]+(scene.enabled.has(layer)?'':' · 已隐藏')));
      if (row.kind==='matter') {
        item.append(node('p',contents(row)));
        if(row.disease) item.append(node('p',row.disease+' · '+(row.diseaseCount??'未知数量')));
      } else {
        item.append(node('p',row.prefab+' · '+row.orientation+(row.state==='planned'?' · 计划中':'')),
          node('p','建材  '+(row.materials.map(names).join('、')||'未记录')));
        if (row.connections!==undefined) item.append(node('p','连接  '+(SIDES.filter(([bit])=>row.connections&bit).map(s=>s[3]).join('、')||'无')));
        for(const port of row.ports??[]) if(row.x+port.x===x && row.y+port.y===y)
          item.append(node('p',(MEDIA[port.medium]||port.medium)+' · '+(DIRECTIONS[port.direction]||port.direction)));
        for(const [key,val] of Object.entries(row.settings??{})) item.append(node('p',key+'  '+names(String(val))));
        for(const value of row.contents??[]) item.append(node('p','内含  '+contents(value)));
      }
      detail.append(item);
    }
    side.scrollTop=0;
  }
  function notes() {
    const target=get('bp-notes');
    const {sheet}=scene;
    detail.replaceChildren(node('h3','格子详情'),node('small','点击地图查看所有叠层，或点标记定位。'));
    target.replaceChildren();
    if(sheet.markers.length)target.append(node('h3','数字标记'));
    for(const p of sheet.markers) {
      const button=node('button','');
      button.append(node('b',p.number),node('span',p.note||'('+p.x+', '+p.y+')'));
      button.onclick=()=>canvas.pick(p.x,p.y,true);
      target.append(button);
    }
    for(const [key,label] of Object.entries(NOTES)) if(sheet.notes[key])
      target.append(node('h3',label),node('p',sheet.notes[key]));
    target.append(node('small','坐标以左下角为原点。内容物为采集时快照，彩色圆点表示设备或管内有物质。'));
    side.scrollTop=0;
  }
  function filters() {
    const bar=get('bp-layers'), {enabled,index}=scene;
    bar.replaceChildren();
    const all=node('button','全部显示');
    all.onclick=()=>{for(const k of Object.keys(LAYERS))enabled.add(k);filters();canvas.refreshSelection();};
    const exterior=node('button','建筑外观');
    exterior.onclick=()=>{
      enabled.clear();
      for(const k of ['matter','building','wall'])enabled.add(k);
      filters();canvas.refreshSelection();
    };
    bar.append(all,exterior);
    for(const [key,[label,color]] of Object.entries(LAYERS)) {
      const button=node('button','');
      button.setAttribute('aria-pressed',String(enabled.has(key)));
      button.style.setProperty('--layer',color);
      button.disabled=key!=='grid' && !index.counts[key];
      button.append(node('i',''),node('span',label));
      button.onclick=()=>{
        if(enabled.has(key)) enabled.delete(key); else enabled.add(key);
        button.setAttribute('aria-pressed',String(enabled.has(key)));
        canvas.refreshSelection();
      };
      bar.append(button);
    }
  }
  /** Validate in the browser. No draft is posted by preview or copying. */
  async function show(input) {
    const current=++revision;
    try {
      const sheet=parseBlueprint(input);
      await ready;
      if(current!==revision)return;
      scene={sheet,atlas,index:indexSheet(sheet),enabled:new Set(Object.keys(LAYERS))};
      toggle(true);
      notes();filters();canvas.show(scene);
      get('bp-json').value=JSON.stringify(sheet);
      get('bp-canvas').focus();
    } catch(error) {
      status('无法显示蓝图，请检查格式。'+error.message.slice(0,180));
    }
  }
  async function openCard(query) {
    toggle(false);
    const current=++revision;
    status('正在读取蓝图…');
    try {
      const data=await api(ONI_API.attachment+'?'+new URLSearchParams(query));
      if(current===revision)await show(data);
    } catch(error) { if(current===revision)status(error.message); }
  }
  get('show-blueprint').onclick=()=>toggle(!!scene);
  get('chat-attach').onclick=()=>toggle(false);
  get('bp-render').onclick=()=>show(get('bp-json').value.trim());
  get('bp-example').onclick=()=>openCard({sample:'electrolyzer_open'});
  get('bp-import').onclick=()=>{toggle(false);get('bp-json').select();};
  get('bp-back').onclick=()=>toggle(true);
  get('bp-close').onclick=()=>dialog.close();
  dialog.onclose=()=>{revision++;};
  get('bp-copy').onclick=async()=>{
    try {await navigator.clipboard.writeText(JSON.stringify(scene.sheet));status('已复制蓝图 JSON。');}
    catch {get('bp-import').click();status('文本已选中，请按 Ctrl+C 复制。');}
  };
  get('bp-discuss').onclick=()=>{dialog.close();attach(scene.sheet);};
  return {show,openCard,syncVersion};
}
