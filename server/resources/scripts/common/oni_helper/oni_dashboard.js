/** 以游戏的模拟秒数标记采样时间，周期从 1 开始。 */
export function gameTime(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '时间未知';
  return '第 '+(Math.floor(seconds/600)+1)+' 周期 '+Math.floor(seconds%600)+' 秒';
}

export function selectedWorld(data,world=''){
  return data.worlds.find(w=>String(w.id)===String(world))??
    data.worlds.find(w=>w.id===data.activeWorld)??data.worlds[0];
}

const collate=new Intl.Collator('zh-CN',{numeric:true});
const compare=collate.compare;
export const palette={red:'红色',orange:'橙色',yellow:'黄色',green:'绿色',blue:'蓝色',purple:'紫色'};
export function colorOf(marks,id){
  const key=marks?.[id];
  return typeof key==='string'&&Object.hasOwn(palette,key)?key:'none';
}
export function colorName(labels,key){
  return key==='none'?'未标色':labels?.[key]||palette[key];
}
const colors=Object.keys(palette);
const colorIndex=key=>key==='none'?colors.length:colors.indexOf(key);
function rank(ids=[]){
  const order=new Map(ids.map((id,i)=>[id,i]));
  return id=>order.get(id)??ids.length;
}

/** 已清点的地点才能对稀疏库存补零。未清点的地点只允许显示上次采样。 */
export function inventoryView(data,options={}){
  const {world='',category='',search='',zeros=true,field='amount',color='',marks,labels}=options;
  const location=selectedWorld(data,world);
  const fresh=!!location?.inventoryReady;
  const last=location?.fallback?.inventory;
  const rows=fresh?location.rows:last?.rows;
  const loaded=Array.isArray(rows);
  const sampleSeconds=fresh?location.sampleSeconds:last?.seconds;
  const index=new Map((rows??[]).map(row=>[row.id,row]));
  const categories=new Set(),visible=[];
  const words=search.trim().toLowerCase().split(/\s+/);
  for(const entry of data.catalog){
    categories.add(entry.category);
    if(!loaded || (category&&category!==entry.category))continue;
    const mark=colorOf(marks,entry.id);
    if(color&&(color==='marked'?mark==='none':color!==mark))continue;
    const row=index.get(entry.id);
    const item={...entry,amount:location.hasCrew===false?0:row?.amount??0,total:row?.total??0};
    if(!zeros&&item[field]<=0)continue;
    const match=[item.name,item.id,item.category,mark==='none'?'':colorName(labels,mark)].join(' ').toLowerCase();
    if(!words.every(w=>match.includes(w)))continue;
    visible.push(item);
  }
  return {groups:groupInventory(visible,options),categories:[...categories].sort(compare),count:visible.length,loaded,fresh,sampleSeconds};
}

/** 排序编辑器可直接使用发现目录，避免筛选时漏项。按库存排序时只比较同一计量单位。 */
export function groupInventory(items,options={}){
  const {field='amount',marks,labels,byColor=false,categoryOrder='name',itemOrder='name',
    manualCategories,manualColors,manualItems}=options;
  const groups=new Map(),markedCount=new Map();
  for(const item of items){
    const mark=colorOf(marks,item.id);
    const group=byColor?mark:item.category;
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group).push(item);
    if(mark!=='none')markedCount.set(group,(markedCount.get(group)??0)+1);
  }
  const categoryRank=categoryOrder==='manual'?rank(byColor?manualColors:manualCategories):null;
  const itemRank=itemOrder==='manual'?rank(manualItems):null;
  const sorted=[...groups].sort(([a,aa],[b,bb])=>{
    if(categoryRank)return categoryRank(a)-categoryRank(b)||(byColor?colorIndex(a)-colorIndex(b):compare(a,b));
    if(byColor&&(a==='none'||b==='none'))return a==='none'?1:-1;
    const names=byColor?compare(colorName(labels,a),colorName(labels,b)):compare(a,b);
    if(categoryOrder==='reverse')return -names;
    if(categoryOrder==='most')return bb.length-aa.length||names;
    if(categoryOrder==='fewest')return aa.length-bb.length||names;
    if(categoryOrder==='marked')return (markedCount.get(b)??0)-(markedCount.get(a)??0)||names;
    return names;
  });
  for(const [,items] of sorted)items.sort((a,b)=>{
    const names=compare(a.name,b.name)||compare(a.id,b.id);
    if(itemOrder==='reverse')return -names;
    if(itemRank)return itemRank(a.id)-itemRank(b.id)||names;
    if(itemOrder==='marked')return colorIndex(colorOf(marks,a.id))-colorIndex(colorOf(marks,b.id))||names;
    if(itemOrder==='most'||itemOrder==='fewest')
      return compare(a.unit,b.unit)||(a[field]-b[field])*(itemOrder==='most'?-1:1)||names;
    return names;
  });
  return sorted;
}

export function crewAlert(m){
  return m.trapped||/窒息|饥饿|烫伤|失去|受困/.test(m.status);
}
function urgency(m){
  return crewAlert(m)?0:m.status==='换气中'?1:m.idle?2:3;
}
/** 游戏顺序原样保留。没有对应压力或电量数据的复制人始终排在有读数的人之后。 */
export function sortCrew(crew,order='game',manual=[]){
  const result=crew.slice();
  if(order==='game')return result;
  const index=rank(manual);
  const battery=order==='batteryLow'||order==='batteryHigh';
  const reading=m=>battery?(m.bionic?m.batteryPercent:null):(m.bionic?null:m.stressPercent);
  return result.sort((a,b)=>{
    if(order==='manual')return index(a.id)-index(b.id);
    const name=compare(a.name,b.name)||compare(String(a.id),String(b.id));
    if(order==='reverse')return -name;
    if(order==='action')return compare(a.action,b.action)||compare(a.target||'',b.target||'')||name;
    if(order==='status')return urgency(a)-urgency(b)||compare(a.status,b.status)||name;
    if(battery||order==='stressHigh'||order==='stressLow'){
      const x=reading(a),y=reading(b);
      if(!Number.isFinite(x)||!Number.isFinite(y))return Number(Number.isFinite(y))-Number(Number.isFinite(x))||name;
      return (x-y)*(order.endsWith('High')?-1:1)||name;
    }
    return name;
  });
}

export function reading(location,metric,itemId){
  if(!location)return {value:null};
  if(metric==='foodKcal'||metric==='batteryJ'){
    if(location.inventoryReady&&Number.isFinite(location[metric]))return {value:location[metric],seconds:location.sampleSeconds};
    const last=location.fallback?.[metric];
    return {value:last?.value??null,seconds:last?.seconds,stale:!!last};
  }
  if(!itemId)return {value:null};
  const last=location.fallback?.inventory;
  const rows=location.inventoryReady?location.rows:last?.rows;
  if(!rows)return {value:null};
  const amount=rows.find(row=>row.id===itemId)?.[metric]??0;
  return {value:metric==='amount'&&location.hasCrew===false?0:amount,
    seconds:location.inventoryReady?location.sampleSeconds:last?.seconds,stale:!location.inventoryReady};
}

export const timeFields=['workSeconds','travelSeconds','restSeconds','idleSeconds'];
export const timeLabels=['工作','步行','休息','空闲'];

/** 四类时长以实际记录时长为分母，按最大余数法保留一位小数，合计 100%。 */
export function shares(row){
  const values=timeFields.map(key=>row[key]);
  if(!values.every(t=>Number.isFinite(t)&&t>=0))return null;
  const total=values.reduce((a,b)=>a+b,0);
  if(!total)return null;
  const exact=values.map(seconds=>seconds*1000/total);
  const tenths=exact.map(Math.floor);
  const order=tenths.map((_,i)=>i).sort((a,b)=>(exact[b]-tenths[b])-(exact[a]-tenths[a]));
  const missing=1000-tenths.reduce((a,b)=>a+b,0);
  for(let i=0;i<missing;i++)tenths[order[i]]++;
  return tenths.map(n=>n/10);
}

export function reserves(data){
  // 不用部分就绪的库存估算全殖民地的食物续航。
  function sum(key){
    return data.worlds.length&&data.worlds.every(w=>w.inventoryReady&&Number.isFinite(w[key]))
      ? data.worlds.reduce((total,w)=>total+w[key],0) : null;
  }
  const food=sum('foodKcal');
  const demand=data.crew.reduce((n,m)=>n+(m.bionic?0:m.kcalPerCycle),0);
  return {food,cycles:food!=null&&demand>0?food/demand:null,battery:sum('batteryJ'),
    bionics:data.crew.filter(m=>m.bionic).length};
}
