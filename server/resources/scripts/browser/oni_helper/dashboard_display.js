import { colorName, colorOf, groupInventory, palette, sortCrew } from '../../common/oni_helper/oni_dashboard.js';

const key='oni.dashboard.display.v1';
const colors=Object.keys(palette);
function read(name,fallback){
  try{return JSON.parse(localStorage.getItem(name))??fallback;}catch{return fallback;}
}
function list(ids){
  return Array.isArray(ids)?ids.filter(id=>typeof id==='string'||Number.isSafeInteger(id)):[];
}

// 只保存显示偏好。材料按游戏 ID 跨地点共用，手动名单另按殖民地保存。
export function createDisplay({$,node,icon,setOptions,locationName,redraw}){
  const picker=$('mark-picker'),order=$('order-dialog'),scope=$('order-scope');
  const saved=read(key,{});
  const option=(select,value,defaultValue)=>Array.from($(select).options).some(o=>o.value===value)?value:defaultValue;
  const prefs={
    marks:Object.create(null),labels:{},zeros:saved.zeros!==false,
    byColor:saved.byColor===true,combined:saved.combined===true,
    itemOrder:option('item-order',saved.itemOrder,'name'),
    categoryOrder:option('category-order',saved.categoryOrder,'name'),
    crewOrder:option('crew-order',saved.crewOrder,'game'),
    manualItems:list(saved.manualItems),manualCategories:list(saved.manualCategories),manualColors:list(saved.manualColors)
  };
  for(const [id,mark] of Object.entries(saved.marks??{})){
    if(typeof mark==='string'&&colors.includes(mark))prefs.marks[id]=mark;
  }
  for(const color of colors){
    const name=saved.labels?.[color];
    if(typeof name==='string'&&name.trim())prefs.labels[color]=name.trim().slice(0,12);
  }
  let data,crewKey,manualCrew=[],target,anchor,draft,crewMode,scopes=[];
  const name=color=>colorName(prefs.labels,color);
  const groupName=group=>prefs.byColor?name(group):group;
  function updateControls(){
    $('zeros').checked=prefs.zeros;
    setOptions($('color-filter'),[['','全部颜色'],['marked','已标色'],...colors.map(c=>[c,name(c)]),['none','未标色']],$('color-filter').value);
    $('stock-sort').classList.toggle('active',prefs.byColor||prefs.itemOrder!=='name'||prefs.categoryOrder!=='name');
    $('crew-sort').classList.toggle('active',prefs.combined||prefs.crewOrder!=='game');
  }
  function commit(part){
    try{
      localStorage.setItem(key,JSON.stringify(prefs));
      if(part==='crew')localStorage.setItem(crewKey,JSON.stringify(manualCrew));
      $('display-warning').hidden=true;
    }catch{$('display-warning').hidden=false;}
    updateControls();
    redraw(part);
  }
  updateControls();
  $('zeros').onchange=()=>{prefs.zeros=$('zeros').checked;commit('stock');};

  function position(){
    if(!picker.matches(':popover-open'))return;
    const r=anchor.getBoundingClientRect();
    const left=Math.min(innerWidth-picker.offsetWidth-10,r.left);
    const top=r.bottom+picker.offsetHeight+12<=innerHeight?r.bottom+3:r.top-picker.offsetHeight-3;
    picker.style.left=Math.max(10,left)+'px';
    picker.style.top=Math.max(10,Math.min(innerHeight-picker.offsetHeight-10,top))+'px';
  }
  function choose(color){
    if(color)prefs.marks[target.id]=color;
    else delete prefs.marks[target.id];
    picker.hidePopover();
    commit('stock');
  }
  function editor(editing){
    $('mark-options').hidden=$('rename-marks').hidden=$('clear-mark').hidden=editing;
    $('mark-labels').hidden=!editing;
    if(editing){
      $('label-fields').replaceChildren(...colors.map(color=>{
        const label=node('label');
        label.dataset.mark=color;
        const input=node('input');
        input.setAttribute('aria-label',palette[color]+'名称');
        input.maxLength=12;
        input.name=color;
        input.placeholder=palette[color];
        input.value=prefs.labels[color]??'';
        input.oninput=()=>{for(const el of $('label-fields').querySelectorAll('input'))el.setCustomValidity('');};
        label.append(input);
        return label;
      }));
    }
    position();
    if(editing)$('label-fields').querySelector('input').focus({preventScroll:true});
  }
  $('mark-labels').onsubmit=e=>{
    e.preventDefault();
    const labels={},unique=new Set(['全部颜色','已标色','未标色']);
    for(const input of $('label-fields').querySelectorAll('input')){
      const title=input.value.trim()||palette[input.name];
      if(unique.has(title)){
        input.setCustomValidity('请为每种颜色使用不同的名称。');
        input.reportValidity();
        return;
      }
      unique.add(title);
      if(title!==palette[input.name])labels[input.name]=title;
    }
    prefs.labels=labels;
    picker.hidePopover();
    commit('stock');
  };
  $('rename-marks').onclick=()=>editor(true);
  $('cancel-labels').onclick=()=>editor(false);
  $('clear-mark').onclick=()=>choose(null);
  function openPicker(item,button){
    target=item;
    anchor=button;
    const active=colorOf(prefs.marks,item.id);
    $('mark-title').textContent=item.name;
    $('clear-mark').disabled=active==='none';
    $('mark-options').replaceChildren(...colors.map(color=>{
      const option=node('button','mark-option',name(color));
      option.dataset.mark=color;
      option.title=name(color)+' · '+palette[color];
      option.setAttribute('aria-pressed',String(color===active));
      option.onclick=()=>choose(color);
      return option;
    }));
    editor(false);
    picker.showPopover();
    position();
    ($('mark-options').querySelector('[aria-pressed=true]')??$('mark-options').firstElementChild).focus({preventScroll:true});
  }
  window.addEventListener('resize',position);
  $('stock-panel').addEventListener('scroll',()=>picker.hidePopover());
  function rowFor(item,button){
    const color=colorOf(prefs.marks,item.id);
    const title=item.name+' · '+name(color)+' · 设置背景颜色';
    const old=button.parentElement;
    if(old?.dataset.mark===color&&old.firstElementChild.title===title)return old;
    const row=node('div','stock-row');
    row.dataset.mark=color;
    const mark=node('button','mark-button');
    mark.title=title;
    mark.setAttribute('aria-label',mark.title);
    mark.setAttribute('aria-haspopup','dialog');
    mark.onclick=()=>openPicker(item,mark);
    row.append(mark,button);
    return row;
  }

  // 编辑时冻结可调整的名单，避免轮询、筛选和实时库存变化打断拖动。
  function collectScopes(){
    scopes=[];
    const add=(id,title,field,rows)=>{if(rows.length)scopes.push({id,title,field,rows});};
    if(crewMode&&$('crew-order').value==='manual'){
      const people=sortCrew(data.crew,'manual',draft.manualCrew);
      const places=new Map(data.worlds.map(w=>[w.id,locationName(w)]));
      if($('crew-group').value==='all'){
        add('all','所有复制人','manualCrew',people.map(m=>[m.id,m.name,places.get(m.world)]));
      }else{
        for(const [id,label] of places)add('w'+id,label,'manualCrew',people.filter(m=>m.world===id).map(m=>[m.id,m.name]));
      }
    }else if(!crewMode&&($('category-order').value==='manual'||$('item-order').value==='manual')){
      const byColor=$('group-by').value==='color';
      const groups=groupInventory(data.catalog,{...draft,byColor,categoryOrder:'manual',itemOrder:'manual'});
      const title=group=>byColor?name(group):group;
      if($('category-order').value==='manual')
        add('groups','分类顺序',byColor?'manualColors':'manualCategories',groups.map(([id])=>[id,title(id)]));
      if($('item-order').value==='manual')for(const [id,items] of groups){
        add('m:'+id,'材料 · '+title(id),'manualItems',items.map(i=>[i.id,i.name,byColor?i.category:null]));
      }
    }
    $('manual-order').hidden=!scopes.length;
    setOptions(scope,scopes.map(s=>[s.id,s.title]),scope.value||'m:'+$('category').value);
    renderRows();
  }

  const rows=$('order-rows');
  let dragging;
  function renderRows(){
    const current=scopes[scope.selectedIndex];
    if(!current){rows.replaceChildren();return;}
    const entries=current.rows;
    function move(from,to,focus){
      if(from===to||from<0||to<0||to>=entries.length)return;
      entries.splice(to,0,entries.splice(from,1)[0]);
      const ids=new Set(entries.map(([id])=>id));
      draft[current.field]=[...ids,...draft[current.field].filter(id=>!ids.has(id))];
      renderRows();
      const destination=rows.children[to];
      destination.scrollIntoView({block:'nearest'});
      if(focus)(destination.querySelector('button.'+focus+':enabled')??destination.querySelector('button:enabled'))?.focus({preventScroll:true});
    }
    rows.replaceChildren(...entries.map(([,title,detail],index)=>{
      const row=node('li');
      row.draggable=true;
      row.append(icon('grip'),node('span','row-name',title));
      if(detail)row.append(node('small','',detail));
      for(const [type,label,to] of [['top','置顶',0],['up','上移',index-1],['down','下移',index+1]]){
        const button=node('button',type);
        button.title=label;
        button.setAttribute('aria-label',label+' '+title);
        button.append(icon(type));
        button.disabled=to===index||to<0||to>=entries.length;
        button.onclick=()=>move(index,to,type);
        row.append(button);
      }
      row.ondragstart=e=>{
        dragging=index;
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('text/plain',title);
      };
      row.ondragover=e=>{
        if(dragging==null||dragging===index)return;
        e.preventDefault();
        row.classList.add(dragging<index?'below':'above');
      };
      row.ondragleave=()=>row.classList.remove('above','below');
      row.ondrop=e=>{
        e.preventDefault();
        if(dragging!=null)move(dragging,index);
        dragging=null;
      };
      row.ondragend=()=>{dragging=null;};
      return row;
    }));
  }
  scope.onchange=renderRows;
  for(const id of ['group-by','category-order','item-order','crew-order','crew-group'])$(id).onchange=collectScopes;
  function configure(reset){
    draft={...prefs,manualCrew};
    scope.replaceChildren();
    delete scope.dataset.list;
    dragging=null;
    if(crewMode){
      if(reset)draft.manualCrew=[];
      $('crew-group').value=!reset&&prefs.combined?'all':'world';
      $('crew-order').value=reset?'game':prefs.crewOrder;
    }else{
      if(reset)draft.manualColors=draft.manualCategories=draft.manualItems=[];
      $('group-by').value=!reset&&prefs.byColor?'color':'category';
      $('category-order').value=reset?'name':prefs.categoryOrder;
      $('item-order').value=reset?'name':prefs.itemOrder;
    }
    collectScopes();
  }
  function openOrder(crew){
    crewMode=crew;
    $('order-caption').textContent=crew?'复制人排序':'库存排序';
    $('stock-orders').hidden=crew;
    $('crew-orders').hidden=!crew;
    configure(false);
    order.showModal();
  }
  $('stock-sort').onclick=()=>openOrder(false);
  $('crew-sort').onclick=()=>openOrder(true);
  $('close-order').onclick=()=>order.close();
  $('reset-order').onclick=()=>configure(true);
  $('apply-order').onclick=()=>{
    if(crewMode){
      prefs.crewOrder=$('crew-order').value;
      prefs.combined=$('crew-group').value==='all';
      manualCrew=draft.manualCrew;
    }else{
      prefs.categoryOrder=$('category-order').value;
      prefs.itemOrder=$('item-order').value;
      prefs.byColor=$('group-by').value==='color';
      prefs.manualCategories=draft.manualCategories;
      prefs.manualItems=draft.manualItems;
      prefs.manualColors=draft.manualColors;
    }
    order.close();
    commit(crewMode?'crew':'order');
  };
  return {prefs,rowFor,groupName,
    crew:members=>sortCrew(members,prefs.crewOrder,manualCrew),
    update(snapshot){
      if(data?.session!==snapshot.session){
        order.close();
        picker.hidePopover();
        crewKey=key+'.crew.'+(snapshot.colony||snapshot.session);
        manualCrew=list(read(crewKey,[]));
      }
      data=snapshot;
      $('stock-sort').disabled=$('crew-sort').disabled=false;
    }
  };
}
