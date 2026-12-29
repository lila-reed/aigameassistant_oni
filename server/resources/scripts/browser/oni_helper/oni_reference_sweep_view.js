import { el,button,checkbox,select,svgNode,table } from './oni_reference_ui.js';

const kinds={
  '.':['空格','empty'],'#':['实墙','wall'],'+':['占位','held'],
  S:['供料点','supply'],T:['实心目标','tile'],t:['非实心目标','port'],
};
const presets=[
  ['八株米虱木',['..........','..........','.++++++++.','S++++++++.','#TTTTTTTT#']],
  ['粘胶棕榈 · 贴近底板',['##T###T###T#','..S.........']],
  ['粘胶棕榈 · 三格高通道',['##T###T###T#','............','............','..S.........']],
  ['气囊芦荟 · 两段送料',['..............','..++.++.++.++.','..++S++.++.++.','##T##T##T##T##']],
];
const point=p=>'('+p.join(', ')+')';
const symbol=c=>el('span','sweep-symbol '+kinds[c][1],c);

export function sweepEditor(input,change) {
  const root=el('div','sweep-editor');
  const board=el('div','sweep-board'), scroll=el('div','sweep-scroll',board);
  const legend=el('div','sweep-palette'),at=el('small','muted');
  let brush='#';
  const options=Object.keys(kinds).map(c=>button('sweep-tool',kinds[c][0],()=>{
    brush=c;
    options.forEach((b,i)=>b.setAttribute('aria-pressed',String(Object.keys(kinds)[i]===c)));
  },symbol(c),kinds[c][0]));
  legend.append(...options);
  options.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===1)));
  const undoStack=[];
  const undo=button('more','撤销上次改动',()=>{
    if (undoStack.length) setMap(undoStack.pop(),false);
  },'撤销');
  undo.disabled=true;
  const raw=el('textarea','input sweep-text');
  raw.rows=6;
  raw.setAttribute('aria-label','房间文本图');
  raw.spellcheck=false;
  raw.maxLength=1600;
  const error=el('span','error');
  error.setAttribute('role','alert');
  const apply=button('secondary','应用文本图',()=>{
    const lines=raw.value.replace(/\n+$/,'').split('\n');
    if (!lines.length || lines.length>32 || !lines[0].length || lines[0].length>48 ||
        !lines.every(r=>r.length===lines[0].length && /^[.#+STt]+$/.test(r))) {
      error.textContent='请输入 1–32 行等宽格子，每行 1–48 格，只用上面六种符号。';
      return;
    }
    setMap(lines);
  });
  const textEdit=el('details','sweep-import',el('summary','','编辑或复制文本图'),
    el('p','muted','第一行是最上层。调整行数和列数可改变房间大小。'),raw,error,apply);
  const current=()=>presets.findIndex(([,v])=>v.join('\n')===input.layout.join('\n'));
  const pick=select('载入清扫器示例',[['-1','自定义剖面',true],...presets.map(([n],i)=>[String(i),n])],
    String(current()),value=>{if(presets[value]) setMap([...presets[value][1]]);});
  const dimensions=el('strong');
  const setMap=(rows,remember=true,focus=-1)=>{
    if (remember) {
      undoStack.push(input.layout);
      if (undoStack.length>40) undoStack.shift();
    }
    input.layout=rows;
    undo.disabled=!undoStack.length;
    pick.value=String(current());
    draw(focus);
    change();
  };
  function draw(focus=-1) {
    const w=input.layout[0].length,h=input.layout.length;
    dimensions.textContent=w+' × '+h+' 格';
    board.style.setProperty('--columns',String(w));
    board.style.minWidth=(w*(w<=14?23:26))+'px';
    board.style.maxWidth=(w*40)+'px';
    board.replaceChildren();
    error.textContent='';
    raw.value=input.layout.join('\n');
    for (const [j,row] of input.layout.entries()) for(let x=0;x<w;x++) {
      const c=row[x],label=point([x,h-j-1])+' '+kinds[c][0];
      const index=j*w+x;
      const cell=button('sweep-cell '+kinds[c][1],label,()=>{
        if(brush===c)return;
        const rows=input.layout.map(r=>brush==='S'?r.replaceAll('S','.'):r);
        rows[j]=rows[j].slice(0,x)+brush+rows[j].slice(x+1);
        setMap(rows,true,index);
      },c);
      cell.tabIndex=index===Math.max(focus,0)?0:-1;
      cell.onfocus=cell.onpointerenter=()=>{at.textContent=label;};
      cell.onkeydown=e=>{
        const offset={ArrowLeft:x>0?-1:0,ArrowRight:x+1<w?1:0,ArrowUp:j>0?-w:0,ArrowDown:j+1<h?w:0}[e.key];
        if(!offset)return;
        e.preventDefault();
        const next=board.children[index+offset];
        cell.tabIndex=-1;
        next.tabIndex=0;
        next.focus();
      };
      board.append(cell);
    }
    if (focus>=0) board.children[focus].focus({preventScroll:true});
    else at.textContent='左下角 (0, 0)';
  }
  draw();
  root.append(pick,el('div','sweep-heading',dimensions,at,undo),scroll,legend,
    el('p','muted','选符号后点格子，宽图可横向滚动。占位格不能放臂，允许伸臂穿过。用 T 标宽砖中心，两侧填 #。'),
    checkbox('允许竖放清扫器',input.vertical,v=>{input.vertical=v;change();}),textEdit);
  return root;
}

function drawPlan(input,r) {
  const view=svgNode('svg',{viewBox:'0 0 '+r.width*32+' '+r.height*32,
    role:'img','aria-label':'清扫器建议位置，数字标出臂心，圆点为接收点，叉号为未覆盖目标'});
  view.style.minWidth=(r.width*22)+'px';
  view.style.maxWidth=(r.width*42)+'px';
  const xy=([x,y])=>[x*32+16,(r.height-y)*32-16];
  const words=(p,content,color)=>svgNode('text',{x:p[0],y:p[1]+5,'text-anchor':'middle',fill:color,'font-size':15,'font-weight':700},content);
  for(const [j,row] of input.layout.entries()) for (let i=0;i<row.length;i++) {
    const c=row[i],fill={'#':'#667c78',T:'#536d67',t:'#e3f1ed','.':'#f0f4f2','+':'#dfebe5',S:'#ffdeb4'}[c];
    view.append(svgNode('rect',{x:i*32+1,y:j*32+1,width:30,height:30,rx:4,fill}));
    if(c==='+')view.append(words([i*32+16,j*32+16],'+','#78988b'));
  }
  const [sx,sy]=xy(r.source);
  r.arms.forEach((a,i)=>{
    const [x,y]=xy([a.x,a.y]),c=['#03755b','#365eba'][i];
    view.append(svgNode('line',{x1:x,y1:y,x2:sx,y2:sy,stroke:c,'stroke-width':2,'stroke-dasharray':'4 3'}));
    for(const t of a.targets) {
      const [u,v]=xy(t);
      view.append(svgNode('line',{x1:x,y1:y,x2:u,y2:v,stroke:c,'stroke-width':1.6,opacity:.82}),
        svgNode('circle',{cx:u,cy:v,r:6,fill:c,stroke:'white','stroke-width':2}));
    }
    const dx=a.vertical?0:32,dy=a.vertical?32:0;
    view.append(svgNode('rect',{x:x-dx-12,y:y-dy-12,width:dx*2+24,height:dy*2+24,rx:11,fill:c}),
      words([x,y],String(i+1),'white'));
  });
  for(const p of r.uncovered){
    const [cx,cy]=xy(p);
    view.append(svgNode('circle',{cx,cy,r:11,fill:'#af381f'}),words([cx,cy],'×','white'));
  }
  view.append(words([sx,sy],'S','#773802'));
  return el('div','sweep-scroll',view);
}

export function sweepView(input,r) {
  const n=r.covered.length,missing=r.uncovered.length;
  const content=[el('div','sweep-count'+(missing?' short':''),
    el('strong','',n+' / '+r.targets.length+' 个目标可达'),el('span','',r.arms.length+' 台清扫器')),
    drawPlan(input,r),el('p','muted','S 供料 '+point(r.source)+'，虚线取料，实线送料。数字为臂心，实心圆为建议分工。')];
  if (missing) content.push(el('p','warning','未覆盖 '+r.uncovered.map(point).join('、')+'。把料口移近中间，或检查通往目标的实心格与放臂净空。'));
  if (r.arms.length) content.push(table(['臂心','方向','分配给本臂的目标'],r.arms.map((a,i)=>[
    (i+1)+' 号 '+point([a.x,a.y]),a.vertical?'竖向':'横向',a.targets.map(point).join('、')]),'sweep-answer'));
  content.push(el('p','muted','共找到 '+r.candidates+' 个至少能服务一个目标的单臂位置和方向。'));
  return content;
}

