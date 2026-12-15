import { spriteUrl } from '../../common/oni_helper/oni_atlas.js';
import { SIDES, LAYERS } from '../../common/oni_helper/oni_blueprint_map.js';

const Z_ORDER = ['matter','wall','building','tube','solid','gas','liquid','power','logic'];
const TURN = new Map([['R90',1],['R180',2],['R270',3]]);
const MAX_SCALE = 192;
const MARGIN = 34;
const cache = new Map();

/** Local sprites are local same-origin resources, never URLs supplied in blueprints. */
function texture(name, repaint) {
  if (!cache.has(name)) {
    const image = new Image();
    image.onload = image.onerror = repaint;
    image.src = name;
    cache.set(name,image);
  }
  const image = cache.get(name);
  return image.naturalWidth ? image : null;
}

/** Draw utility runs using their actual connection bits, with separate tracks for stacked layers. */
function conduit(g, row, layer, size, offset) {
  const radius = (row.kind === 'wire' ? .064 : .106) * size;
  const mask = row.connections ?? 0;
  const border = Math.max(1,size*.032);
  g.save();
  g.translate(offset*size,offset*size);
  g.lineCap = 'round';
  for (const [width,color] of [[radius*2+border,'#142335'],[radius*2,LAYERS[layer][1]],[radius*.46,'#ffffff56']]) {
    g.lineWidth = width;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.beginPath();
    for (const [bit,x,y] of SIDES) {
      if (!(mask & bit)) continue;
      g.moveTo(0,0);
      g.lineTo(x*size*.5-(x?offset*size:0),-y*size*.5-(y?offset*size:0));
    }
    g.stroke();
    g.beginPath();
    g.arc(0,0,width*.59,0,2*Math.PI);
    g.fill();
  }
  g.restore();
}

/** Draw a rotated or reflected sprite into its already rotated bounding box. */
function building(g, entry, atlas, index, size, repaint) {
  const {row,left,right,top,bottom} = entry;
  const data = atlas.buildings[row.prefab];
  const tile = data?.tiles;
  const url = spriteUrl(atlas,row.prefab,tile ? index.tileMask(row) : undefined);
  const sprite = url && texture(url, repaint);
  const turns = TURN.get(row.orientation) ?? 0;
  const w = size*(right-left), h = size*(top-bottom);
  if (!sprite) {
    g.fillStyle = '#405a70';
    g.fillRect(-w*.46,-h*.46,w*.92,h*.92);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.font = 'bold '+ Math.max(1,Math.min(size*.27,16)) + 'px sans-serif';
    g.fillText(data?.name || row.prefab,0,4,.88*w);
    return;
  }
  if (tile) {
    g.drawImage(sprite,-.75*size,-.75*size,1.5*size,1.5*size);
    return;
  }
  g.rotate(turns*Math.PI/2);
  g.scale(row.orientation === 'FlipH' ? -1 : 1, row.orientation === 'FlipV' ? -1 : 1);
  const scale = Math.min((turns%2 ? h : w)/sprite.width, (turns%2 ? w : h)/sprite.height);
  const dw = sprite.width*scale, dh = sprite.height*scale;
  g.drawImage(sprite,-dw/2,-dh/2,dw,dh);
}

/** Canvas size is tied to the viewport, even for 512 × 512 sheets. */
export function blueprintCanvas(get, inspect) {
  const canvas = get('bp-canvas'), g = canvas.getContext('2d');
  let w, h, ox, oy, size, minimum, frame, drag, selected, scene;
  const pos = get('bp-pos');
  /** Coalesce image loads, wheel events and resize callbacks into one frame. */
  function repaint() {
    if (!frame) frame=requestAnimationFrame(draw);
  }
  function fit() {
    if (!scene || !canvas.clientWidth) return;
    w = canvas.clientWidth; h = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(w*ratio); canvas.height = Math.round(h*ratio);
    g.setTransform(ratio,0,0,ratio,0,0);
    const [cols, rows] = scene.sheet.size;
    minimum = Math.min(MAX_SCALE, Math.max(.1,(w-MARGIN*2)/cols), Math.max(.1,(h-MARGIN*2)/rows));
    size = minimum; ox = (w-cols*size)/2; oy = (h+rows*size)/2;
    repaint();
  }
  /** Zoom around a stable cursor or the center of the viewport. */
  function zoom(mult,x=w/2,y=h/2) {
    const prev = size;
    size = Math.min(MAX_SCALE,Math.max(minimum,size*mult));
    if (size === minimum) return fit();
    ox = x-(x-ox)*size/prev; oy = y-(y-oy)*size/prev;
    repaint();
  }
  function draw() {
    frame = 0;
    if (!scene || !w) return;
    const {sheet,index,enabled,atlas,entries} = scene;
    const [cols,rows] = sheet.size;
    const sx = x=>ox+x*size, sy = y=>oy-y*size;
    g.clearRect(0,0,w,h);
    g.fillStyle = '#223549'; g.fillRect(ox,sy(rows),size*cols,size*rows);
    const tracks = Z_ORDER.filter(k => enabled.has(k) && index.counts[k] && !['building','wall','matter'].includes(k));
    for (const e of entries) {
      const {row,layer,left,right,bottom,top} = e;
      if (!enabled.has(layer) || sx(right+1)<0 || sy(bottom-1)<0 || sx(left-1)>w || sy(top+1)>h) continue;
      g.save();
      g.translate(sx((left+right)/2),sy((top+bottom)/2));
      if (layer === 'matter') {
        g.fillStyle = atlas.elements[row.element]?.color || '#91afc0';
        g.globalAlpha = row.massKg > 0 ? Math.min(.86,.15+Math.log10(1+row.massKg)*.3) : .03;
        g.fillRect(-size/2,-size/2,size+.3,size+.3);
      } else if (tracks.includes(layer) && (row.connections != null || /^(?:Wire|LogicWire|GasConduit|LiquidConduit|SolidConduit|TravelTube)$/.test(row.layer))) {
        const slot = tracks.indexOf(layer)-(tracks.length-1)/2;
        conduit(g,row,layer,size,slot*Math.min(.23,.68/tracks.length));
      } else {
        if (layer==='wall') g.globalAlpha=.75;
        building(g,e,atlas,index,size,repaint);
      }
      g.restore();
    }
    if (enabled.has('matter') && size >= 12) {
      for (const {row,layer} of entries) if (enabled.has(layer) && row.contents?.length) {
        const dot = Math.max(2,size*.082);
        g.fillStyle = atlas.elements[row.contents[0].element]?.color || '#d2edfa';
        g.strokeStyle = '#101d2a'; g.lineWidth = 1.4;
        g.beginPath(); g.arc(sx(row.x+.8),sy(row.y+.2),dot,0,Math.PI*2); g.fill(); g.stroke();
      }
    }
    if (enabled.has('grid') && size>5) {
      g.strokeStyle='#bfd9fa33'; g.lineWidth=1; g.beginPath();
      for(let i=0;i<=cols;i++){g.moveTo(sx(i),oy);g.lineTo(sx(i),sy(rows));}
      for(let i=0;i<=rows;i++){g.moveTo(ox,sy(i));g.lineTo(sx(cols),sy(i));}
      g.stroke(); g.fillStyle='#a3bbca'; g.font='11px monospace'; g.textAlign='center';
      const step = Math.ceil(28/size);
      for(let i=0;i<cols;i+=step)g.fillText(i,sx(i+.5),sy(rows)-10);
      for(let i=0;i<rows;i+=step)g.fillText(i,ox-16,sy(i+.5)+4);
    }
    if (enabled.has('pin')) for (const pin of sheet.markers) {
      const r = Math.max(4,Math.min(12,size*.32));
      const x = sx(pin.x+.5),y=sy(pin.y+.5);
      g.fillStyle='#ffcf72'; g.strokeStyle='#352c24';g.lineWidth=1.6;
      g.beginPath();g.arc(x,y,r,0,2*Math.PI);g.fill();g.stroke();
      g.fillStyle='#332619';g.textAlign='center';g.font='bold '+r*1.18+'px sans-serif';
      g.fillText(pin.number,x,y+r*.4,r*1.7);
    }
    if (selected) {
      g.strokeStyle='#80ffda';g.lineWidth=2.5;
      g.strokeRect(sx(selected.x),sy(selected.y+1),size,size);
    }
  }
  function pick(x,y,center=false) {
    if (x<0 || y<0 || x>=scene.sheet.size[0] || y>=scene.sheet.size[1]) return;
    selected={x,y};
    if (center || size<12 || ox+x*size<0 || ox+(x+1)*size>w || oy-y*size>h || oy-(y+1)*size<0) {
      size=Math.max(32,size);ox=w/2-(x+.5)*size;oy=h/2+(y+.5)*size;
    }
    inspect(x,y);repaint();
  }
  canvas.onpointerdown = e=>{
    if (e.button!==0) return;
    canvas.setPointerCapture(e.pointerId);
    drag={x:e.clientX,y:e.clientY,ox,oy};
  };
  canvas.onpointermove = e=>{
    if (drag) {
      ox=drag.ox+e.clientX-drag.x;oy=drag.oy+e.clientY-drag.y;
      repaint();
    }
    const x=Math.floor((e.offsetX-ox)/size),y=Math.floor((oy-e.offsetY)/size);
    pos.textContent=x>=0&&x<scene.sheet.size[0]&&y>=0&&y<scene.sheet.size[1] ? '('+x+', '+y+')' : '点击查看格子 · 拖动平移';
  };
  canvas.onpointerup=e=>{
    if (drag && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4)
      pick(Math.floor((e.offsetX-ox)/size),Math.floor((oy-e.offsetY)/size));
    drag=null;
  };
  canvas.onlostpointercapture=()=>{drag=null;};
  canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY>0?.84:1/.84,e.offsetX,e.offsetY);};
  canvas.onkeydown=e=>{
    const side = ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].indexOf(e.key);
    if(side<0)return;
    e.preventDefault();
    const [,dx,dy]=SIDES[side];
    pick(selected?selected.x+dx:0,selected?selected.y+dy:0);
  };
  get('bp-fit').onclick=fit;
  get('bp-minus').onclick=()=>zoom(.8);
  get('bp-plus').onclick=()=>zoom(1.25);
  new ResizeObserver(fit).observe(canvas);
  return {
    repaint,pick,
    refreshSelection() { if(selected) inspect(selected.x,selected.y); repaint(); },
    show(data) {
      scene={...data,entries:[...data.index.list].sort((a,b)=>Z_ORDER.indexOf(a.layer)-Z_ORDER.indexOf(b.layer))};
      selected=null;fit();
    }
  };
}
