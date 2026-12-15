/** 地形勘测中足以核对退路的只读字段。 */
interface PassageSurvey {
  /** 水平起点。 */
  leftX:number;
  /** 各行包含全局 y 和地形编码。 */
  rows:string[];
}

/** 门洞两侧的站立格。 */
interface Footing {
  /** 全局横坐标。 */
  x:number;
  /** 脚下所在格的纵坐标。 */
  y:number;
}

const WALKABLE='.BH';
const SUPPORT='=#RSC';
const offset=(x:number,y:number)=>x+','+y;
const WALL_TILES=new Set(['Tile','InsulationTile','MetalTile','MeshTile','GasPermeableMembrane','PlasticTile']);

/**
 * 只检查两侧原本可通行的门洞。按两格净空、台阶及已完工梯路做局部连通性比较。
 * 这是封墙风险提示，不能证明实际导航可达。未施工的梯子不可作为退路。
 */
export function lostPassages(view:PassageSurvey,builds:ReadonlyArray<{args:Record<string,unknown>}>) {
  const walls=builds.filter(b=>WALL_TILES.has(String(b.args.prefab))).map(b=>({x:Number(b.args.x),y:Number(b.args.y)}));
  const filled=new Set(walls.map(({x,y})=>offset(x,y)));
  if(!walls.length)return [];
  const rows=new Map(view.rows.map(row=>{
    const [y,line]=row.split(' ');
    return [Number(y),line] as const;
  }));
  const before=(x:number,y:number)=>rows.get(y)?.[x-view.leftX]??'?';
  const after=(x:number,y:number)=>filled.has(offset(x,y))?'=':before(x,y);
  const open=(x:number,y:number)=>WALKABLE.includes(after(x,y));
  const stand=(x:number,y:number)=>open(x,y)&&open(x,y+1)&&
    (SUPPORT.includes(after(x,y-1))||after(x,y)==='H'||after(x,y-1)==='H');
  const same=(a:Footing,b:Footing)=>a.x===b.x&&a.y===b.y;
  /** 用稍宽松的跳跃范围避免把可以跨越的一格缺口当成墙。 */
  function connected(start:Footing,end:Footing) {
    const seen=new Set<string>(),queue=[start];
    for(let n=0;n<queue.length;n++){
      const {x,y}=queue[n];
      if(same(queue[n],end))return true;
      for(let dx=-2;dx<=2;dx++)for(let dy=-2;dy<=2;dy++){
        const u=x+dx,v=y+dy,k=offset(u,v);
        if(seen.has(k)||!stand(u,v))continue;
        if(dx===0&&(Math.abs(dy)!==1||![after(x,y),after(u,v)].includes('H')))continue;
        const top=Math.max(y,v);
        if(!open(x,top+1)||!open(u,top+1))continue;
        if(Math.abs(dx)===2&&(!open(x+dx/2,top)||!open(x+dx/2,top+1)))continue;
        seen.add(k);
        queue.push({x:u,y:v});
      }
    }
    return false;
  }
  const risks=[];
  for(const {x,y} of walls){
    if(!filled.has(offset(x,y+1))||!WALKABLE.includes(before(x,y))||
      !WALKABLE.includes(before(x,y+1))||!SUPPORT.includes(before(x,y-1)))continue;
    const side=(u:number)=>[y,y-1,y-2].find(v=>stand(u,v)&&open(u,y+1)&&SUPPORT.includes(before(u,v-1)));
    const left=side(x-1),right=side(x+1);
    if(left===undefined||right===undefined)continue;
    const start={x:x-1,y:left},end={x:x+1,y:right};
    if(!connected(start,end))risks.push({x,y,start,end});
  }
  return risks;
}
