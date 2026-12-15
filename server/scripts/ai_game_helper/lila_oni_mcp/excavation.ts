/** 从真实可见的原生区域快照，复核普通开挖和建筑占地附近的积液。 */
export interface ExcavationPoint {
  /** 全局横坐标。 */
  x: number;
  /** 全局纵坐标。 */
  y: number;
}

/** production_meter 区域的最小只读投影。 */
export interface ExcavationCell extends ExcavationPoint {
  /** 实际所属世界。 */
  world: number;
  /** 原生可见性。 */
  visible: boolean;
  /** 固液气状态。 */
  state?: string;
  /** 原生元素 ID。 */
  element?: string;
  /** 实际质量。 */
  massKg?: number;
  /** 当前天然实心格上方落地或下方悬挂的设备。 */
  supportsBuilding?: string;
}

const FALLING = new Set(['Sand','Regolith','Snow','CrushedRock','CrushedIce','ToxicSand']);
const CHUNK_WIDTH=12;
const CHUNK_HEIGHT=8;
const LOOK_ABOVE=8;
const MAX_CHUNKS=64;
const MAX_DIG_AREA=48;
/** 使同一建筑的不同原生朝向拥有独立占地记录。 */
export const excavationFootprintKey=(prefab:string,orientation:string)=>JSON.stringify([prefab,orientation]);
/** 部分 0.16.x 查询包含原生附加标记。与 Element.IsLiquid 等相同，只取状态的低两位。 */
function phase(state:string|undefined){
  return state&&/^\d+$/.test(state)?['Vacuum','Gas','Liquid','Solid'][Number(state)&3]:state;
}
const position=(x:number,y:number)=>x+','+y;

/** 按预检占地或模型指定的掘进范围取得待挖坐标，避免对空格、越界指令做无界循环。 */
export function excavationPoints(orders:ReadonlyArray<{action:string;args:Record<string,unknown>}>,
  sites:ReadonlyArray<{data?:{wouldDig?:boolean}}>,offsets:Map<string,ExcavationPoint[]>) {
  const points=new Map<string,ExcavationPoint>();
  let index=0;
  function add(x:number,y:number){
    if(!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x<0||y<0)throw Error('开挖坐标无效');
    points.set(position(x,y),{x,y});
  }
  for(const {action,args} of orders){
    const x=Number(args.x),y=Number(args.y);
    if(action==='build'){
      if(!sites[index++]?.data?.wouldDig)continue;
      const footprint=offsets.get(excavationFootprintKey(String(args.prefab),String(args.orientation??'Neutral')));
      if(!footprint?.length)throw Error('自动开挖占地未确认');
      for(const o of footprint)add(x+o.x,y+o.y);
    }else if(action==='dig'||action==='dig_area'){
      const w=Number(args.width??1),h=Number(args.height??1);
      if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<=0||h<=0||w*h>MAX_DIG_AREA)
        throw Error('开挖范围无效');
      for(let i=0;i<w;i++)for(let j=0;j<h;j++)add(x+i,y+j);
    }
  }
  return [...points.values()];
}

/** 每块至多 14×16，留出左右邻格与上方落沙柱，不读取迷雾里的元素。 */
export function excavationQueries(points:ExcavationPoint[],world:number,width:number,height:number) {
  const chunks=new Map<string,ExcavationPoint>();
  for(const p of points){
    if(!(p.x<width&&p.y<height))throw Error('无法核实开挖边界');
    const x=Math.max(0,p.x-p.x%CHUNK_WIDTH-1),y=p.y-p.y%CHUNK_HEIGHT;
    chunks.set(position(x,y),{x,y});
  }
  if(chunks.size>MAX_CHUNKS)throw Error('开挖跨度过大，请分段核实');
  return [...chunks.values()].map(({x,y})=>({group:'production_meter',op:'region',world,x,y,
    width:Math.min(width-x,CHUNK_WIDTH+2),height:Math.min(height-y,CHUNK_HEIGHT+LOOK_ABOVE)}));
}

/** 移除实心格可能破坏设备支撑、直接放液，或使上方沙柱和液体失去支撑。 */
export function excavationRisks(points:ExcavationPoint[],cells:ExcavationCell[],world:number) {
  const map=new Map(cells.filter(c=>c.visible&&c.world===world).map(c=>[position(c.x,c.y),c]));
  const removed=new Set(points.map(p=>position(p.x,p.y)));
  const risks: {x:number;y:number;reason:string}[]=[];
  for(const {x,y} of points){
    const terrain=map.get(position(x,y));
    if(!terrain){risks.push({x,y,reason:'开挖格不可见'});continue;}
    if(phase(terrain.state)!=='Solid')continue;
    if(terrain.supportsBuilding){
      risks.push({x,y,reason:'可能破坏建筑支撑 '+terrain.supportsBuilding});
      continue;
    }
    const check=(c:ExcavationCell|undefined)=>{
      if(!c||phase(c.state)!=='Liquid'||!(Number(c.massKg)>0))return false;
      risks.push({x,y,reason:'可能失去挡液支撑 '+c.element+' ('+c.x+','+c.y+')'});
      return true;
    };
    if(check(map.get(position(x-1,y)))||check(map.get(position(x+1,y))))continue;
    for(let dy=1;dy<=LOOK_ABOVE;dy++){
      const k=position(x,y+dy),above=map.get(k);
      if(!above||check(above)||(!removed.has(k)&&!FALLING.has(above.element??''))) break;
    }
  }
  return risks;
}
