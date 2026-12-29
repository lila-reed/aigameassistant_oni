/**
 * Summarize the fixed, unrotated rectangular blueprint envelope.
 * @param {{size:number[],items:Array<{kind:string,prefab?:string}>}} sheet
 * @param {string} [id] Bundled library ID, when known.
 */
export function blueprintFootprint(sheet, id = '') {
  const [width,height]=sheet.size;
  if (![width,height].every(n=>Number.isSafeInteger(n)&&n>0))
    throw new TypeError('Invalid blueprint size');
  const counts=Object.create(null);
  for (const item of sheet.items) {
    if (item.kind==='building' && item.prefab) counts[item.prefab]=(counts[item.prefab]??0)+1;
  }
  const requires = id === 'hydra_upper'
    ? '依赖 hydra_lower 的完整顶墙。相对一期左下角上移 8 格，另核两侧氢管。'
    : id === 'hatch_extension'
      ? '依赖 hatch_stable_48。原点右移 10 格，先补外壳，再拆旧端墙中间四砖。'
      : '';
  return {size:[width,height],area:width*height,counts,...(requires?{requires}:{})};
}

/**
 * Compare copies in a fixed orientation with a gap between adjacent rectangles.
 * @param {{size:number[],area:number,counts:Record<string,number>}} summary
 * @param {{width:number,height:number,target:number,gapX?:number,gapY?:number,prefab?:string}} options
 */
export function fitFootprint(summary,{width,height,target,gapX=0,gapY=0,prefab}) {
  for (const n of [width,height,target]) {
    if (!Number.isInteger(n)||n<1||n>1024) throw new RangeError('Invalid dimension or target');
  }
  for (const n of [gapX,gapY]) {
    if (!Number.isInteger(n)||n<0||n>100) throw new RangeError('Invalid gap');
  }
  if (prefab!==undefined && typeof prefab!=='string') throw new TypeError('Invalid prefab');
  const [w,h]=summary.size;
  if (![w,h].every(n=>Number.isSafeInteger(n)&&n>0)) throw new TypeError('Invalid blueprint size');
  const perSheet=prefab ? (Object.hasOwn(summary.counts,prefab)?summary.counts[prefab]:0) : 1;
  const maxCols=Math.floor((width+gapX)/(w+gapX));
  const maxRows=Math.floor((height+gapY)/(h+gapY));
  const capacity=maxCols*maxRows;
  const empty={perSheet,copies:0,cols:0,rows:0,usedWidth:0,usedHeight:0,area:0,capacity,fits:false};
  if (!perSheet) return empty;
  const copies=Math.ceil(target/perSheet);
  // If the target cannot fit, show the best usable portion of the available space.
  const count=Math.min(copies,capacity);
  if (!count) return {...empty,copies};
  let best;
  for (let cols=1;cols<=Math.min(maxCols,count);cols++) {
    const rows=Math.ceil(count/cols);
    if (rows>maxRows) continue;
    const usedWidth=cols*w+(cols-1)*gapX;
    const usedHeight=rows*h+(rows-1)*gapY;
    const area=usedWidth*usedHeight;
    if (!best || area<best.area || (area===best.area && usedHeight<best.usedHeight))
      best={cols,rows,usedWidth,usedHeight,area};
  }
  return {...empty,...best,copies,fits:copies<=capacity};
}
