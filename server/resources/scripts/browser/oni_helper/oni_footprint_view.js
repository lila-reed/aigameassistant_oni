import { fitFootprint } from '../../common/oni_helper/oni_footprint.js';
import { node } from './oni_chapter.js';

// A count is strictly physical. Dormant beds, empty farm tiles and unpowered machines still count.
const labels = {
  Electrolyzer: '电解器', GasPump: '气泵', GasFilter: '气体过滤器',
  FarmTile: '土培砖', HydroponicFarm: '液培砖', PlanterBox: '种植箱',
  Bed: '床位', DiningTable: '餐桌', Outhouse: '户外厕所', FlushToilet: '抽水马桶',
  SuitLocker: '气压服存放点', LiquidPump: '液泵', LiquidConditioner: '液冷机',
  SteamTurbine2: '蒸汽机', MetalRefinery: '金属精炼器', OilRefinery: '原油精炼器',
  HydrogenGenerator: '氢气发电机', GasReservoir: '储气库', LiquidReservoir: '储液库',
  SolidTransferArm: '自动清扫器', SolidConduitInbox: '运输装载器', GeoTuner: '地质调谐仪',
};
const presets = {
  book_hydra_bank: ['Electrolyzer', 10, 20, 17],
  book_farm_expansion: ['FarmTile', 19, 22, 13],
  book_hydra: ['Electrolyzer', 2, 20, 9],
  book_spom: ['Electrolyzer', 2, 24, 18],
};

function diagram(summary, plan, {width, height, gapX, gapY}) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.setAttribute('aria-hidden', 'true');
  const box = (x,y,w,h,fill) => {
    const rect = document.createElementNS(svg.namespaceURI, 'rect');
    for (const [key,value] of Object.entries({x,y,width:w,height:h,fill})) rect.setAttribute(key,String(value));
    rect.setAttribute('stroke', '#ffffff');
    rect.setAttribute('stroke-width', '1');
    rect.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(rect);
  };
  const placed = Math.min(plan.copies, plan.capacity);
  const fill = plan.fits ? '#197765' : '#b44d27';
  box(0,0,width,height,'#dfe8ec');
  const [w,h] = summary.size;
  if (placed > 80) box(0,height-plan.usedHeight,plan.usedWidth,plan.usedHeight,fill);
  else for(let i=0;i<placed;i++)
    box(i % plan.cols * (w+gapX),height-h-Math.floor(i/plan.cols)*(h+gapY),w,h,fill);
  return svg;
}

/** Compare independent copies. The same function powers the plug-in and the exported book. */
export function showFootprints(host, related, open, chapter) {
  const parts = related.filter(row=>row.footprint?.requires);
  const entries = related.filter(row=>row.footprint && row.title && !row.footprint.requires);
  if (!entries.length) return;
  const panel=node('details','');
  panel.className='handbook-estimate sheet-fit';
  panel.append(node('summary','按可用空间比较蓝图'));
  const line=node('div','');
  line.className='row';
  const unit=node('label','按什么计数');
  const choose=node('select','');
  const option=(id,name)=>{
    const item=node('option',name);
    item.value=id;
    choose.append(item);
  };
  option('','整张图');
  for (const [id,label] of Object.entries(labels))
    if(entries.some(b=>b.footprint.counts[id])) option(id,label);
  const [initial, amount, width, height]=presets[chapter] ?? ['',1,32,21];
  choose.value=initial;
  if (choose.selectedIndex<0) choose.value='';
  choose.onchange=update;
  unit.append(choose);
  line.append(unit);
  const inputs={};
  for (const [key,label,value,space] of [
    ['target','目标数量',amount],['width','可用宽',width],['height','可用高',height],
    ['gapX','两列间距',0,true],['gapY','两行间距',0,true],
  ]) {
    const field=node('label',label);
    const box=node('input','');
    box.type='number';
    box.step='1';
    box.min=space?'0':'1';
    box.max=space?'100':'1024';
    box.value=String(value);
    box.required=true;
    box.name=key;
    box.oninput=update;
    inputs[key]=box;
    field.append(box);
    line.append(field);
  }
  const message=node('small','');
  message.setAttribute('role','status');
  const results=node('div','');
  results.className='fit-results';
  panel.append(line,message,results,node('small','图中灰色为可用地块，色块从左下开始排。超过 80 份只画总外框。按原方向独立摆放，含间距与末行空位。共墙、气密、外接管线、材料和实产另核。'));
  for(const part of parts) {
    const line=node('small',part.title+' 不单独计入容量。'+part.footprint.requires);
    panel.append(line);
  }
  host.prepend(panel);
  panel.ontoggle=()=>{ if(panel.open) update(); };

  function update() {
    results.replaceChildren();
    if (Object.values(inputs).some(box=>!box.validity.valid)) {
      message.textContent='宽、高和目标数量填 1 至 1024 的整数，间距填 0 至 100 的整数。';
      return;
    }
    const opts={prefab:choose.value};
    for (const [k,field] of Object.entries(inputs)) opts[k]=field.valueAsNumber;
    const rows=entries.map(row=>({...row,plan:fitFootprint(row.footprint,opts)}))
      .filter(row=>row.plan.perSheet>0)
      .sort((a,b)=>Number(b.plan.fits)-Number(a.plan.fits) ||
        (a.plan.fits ? a.plan.area-b.plan.area : b.plan.capacity*b.plan.perSheet-a.plan.capacity*a.plan.perSheet));
    message.textContent=rows.filter(row=>row.plan.fits).length+' / '+rows.length+' 种布局能放下。'+
      (opts.prefab?'按图中的实物数量比较，只列含该设备的图。':'每张图的用途可能不同。');
    for(const {library,title,footprint,plan} of rows) {
      const row=node('div','');
      row.className='fit-line';
      row.dataset.plan=library;
      const text=node('div','');
      const view=node('button',title);
      view.type='button';
      view.onclick=()=>open(library);
      const placed=Math.min(plan.copies,plan.capacity);
      const total=placed*plan.perSheet;
      const budget=plan.fits?'放得下':'差 '+(opts.target-total);
      const badge=node('strong',budget);
      if(!plan.fits) badge.className='short';
      text.append(view, node('small',footprint.size.join('×')+' · 每份 '+plan.perSheet+' · 需 '+plan.copies+' 份 · 最多放 '+plan.capacity+' 份'));
      text.append(node('span',placed ? '摆 '+plan.cols+' 列 × '+plan.rows+' 行，共 '+placed+' 份。外框 '+
        plan.usedWidth+'×'+plan.usedHeight+'，占 '+plan.area+' 格。' : '当前宽高容不下一份。'));
      row.append(diagram(footprint,plan,opts),text,badge);
      results.append(row);
    }
  }
}
