const fail = message => { throw new Error(message); };

function object(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    fail(label+'须为普通对象。');
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) fail(label+'含未知字段。');
    const descriptor = Object.getOwnPropertyDescriptor(value,key);
    if (!descriptor || !Object.hasOwn(descriptor,'value')) fail(label+'不能含访问器。');
  }
  for (const key of keys) if (!Object.hasOwn(value,key)) fail(label+'缺少 '+key+'。');
  return value;
}

function array(value, min, max, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value)!==Array.prototype ||
      value.length<min || value.length>max) fail(label+'数量须在 '+min+' 至 '+max+' 之间。');
  for (const key of Reflect.ownKeys(value))
    if (key!=='length' && (typeof key!=='string' || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key)>=value.length))
      fail(label+'不能含额外字段。');
  for (let i=0;i<value.length;i++) {
    const d=Object.getOwnPropertyDescriptor(value,String(i));
    if (!d || !Object.hasOwn(d,'value')) fail(label+'不能含空项或访问器。');
  }
  return value;
}

function quantity(n,label) {
  if (!Number.isFinite(n) || n<0 || n>1e9) fail(label+'须为 0 至 1000000000 的有限数值。');
  return n;
}

function integer(n,min,max,label) {
  if (!Number.isSafeInteger(n) || n<min || n>max) fail(label+'须为 '+min+' 至 '+max+' 的整数。');
  return n;
}

// 每条正向边对应一条反向残量边，反向容量记录当前流量。
function connect(graph,from,to,capacity) {
  const forward={to,rev:graph[to].length,cap:capacity};
  const reverse={to:from,rev:graph[from].length,cap:0};
  graph[from].push(forward);
  graph[to].push(reverse);
  return {forward,reverse};
}

function augment(graph,source,sink) {
  // Edmonds–Karp 使用最短增广路，允许反向边撤销以前的运输。
  let iterations=0;
  while (true) {
    if (++iterations>100000) fail('运输网络数值不稳定，请调整容量精度。');
    const prev=Array(graph.length).fill(null);
    const queue=[source];
    prev[source]={from:source};
    for (let i=0;i<queue.length && !prev[sink];i++) {
      const from=queue[i];
      for (const edge of graph[from]) {
        if (edge.cap>0 && !prev[edge.to]) {
          prev[edge.to]={from,edge};
          queue.push(edge.to);
          if (edge.to===sink) break;
        }
      }
    }
    if (!prev[sink]) return;
    let amount=Infinity;
    for (let v=sink;v!==source;v=prev[v].from) amount=Math.min(amount,prev[v].edge.cap);
    for (let v=sink;v!==source;v=prev[v].from) {
      const {from,edge}=prev[v];
      edge.cap=Math.max(0,edge.cap-amount);
      graph[v][edge.rev].cap+=amount;
    }
  }
}

// 运输边中的循环不满足任何额外需求，消去后保留各站净流量。
function removeCycles(routes,flows,n) {
  const outgoing=Array.from({length:n},()=>[]);
  routes.forEach((r,i)=>outgoing[r.from-1].push(i));
  while (true) {
    const state=Array(n).fill(0), path=[];
    let cycle=null;
    function visit(v) {
      state[v]=1;
      for (const i of outgoing[v]) {
        if (!(flows[i]>0)) continue;
        const to=routes[i].to-1;
        if (state[to]===1) {
          const start=path.findIndex(j=>routes[j].from-1===to);
          cycle=[...(start<0 ? [] : path.slice(start)),i];
          return true;
        }
        if (state[to]===0) {
          path.push(i);
          if (visit(to)) return true;
          path.pop();
        }
      }
      state[v]=2;
      return false;
    }
    for (let v=0;v<n && !cycle;v++) if (state[v]===0) visit(v);
    if (!cycle) return;
    const amount=Math.min(...cycle.map(i=>flows[i]));
    for (const i of cycle) flows[i]=Math.max(0,flows[i]-amount);
  }
}

// 十进制分流产生的舍入尾差不应报缺。只与本项的量级比较，保留真正的小流量。
export function remainder(needed,delivered) {
  const rest=needed-delivered;
  return rest>Math.max(needed,delivered)*32*Number.EPSILON ? rest : 0;
}

/** 单一物料运输。站点先就地使用，余量可中转，优先级从 9 到 1。 */
export function shippingPlan(request) {
  object(request,['sites','routes'],'运输计划');
  const names=new Set();
  const sites=array(request.sites,2,16,'站点').map(s=>{
    object(s,['name','supply','demand','priority'],'站点');
    if (typeof s.name!=='string' || !s.name.trim() || s.name.trim().length>64)
      fail('站点名称须为非空短名，最多 64 字符。');
    const name=s.name.trim();
    if (names.has(name)) fail('站点名称重复。');
    names.add(name);
    return {name:s.name,supply:quantity(s.supply,'供给'),demand:quantity(s.demand,'需求'),
      priority:integer(s.priority,1,9,'优先级')};
  });
  const routes=array(request.routes,0,32,'路线').map(r=>{
    object(r,['from','to','capacity'],'路线');
    const from=integer(r.from,1,sites.length,'起点'),to=integer(r.to,1,sites.length,'终点');
    if (from===to) fail('路线不能自环。');
    return {from,to,capacity:quantity(r.capacity,'容量')};
  });
  const n=sites.length, source=n+9,sink=n+10;
  const graph=Array.from({length:n+11},()=>[]);
  const supplyEdges=[],demandEdges=[];
  const local=sites.map(s=>Math.min(s.supply,s.demand));
  for (let i=0;i<n;i++) {
    supplyEdges.push(connect(graph,source,i,sites[i].supply-local[i]));
    demandEdges.push(connect(graph,i,n+sites[i].priority-1,sites[i].demand-local[i]));
  }
  const routeEdges=routes.map(r=>connect(graph,r.from-1,r.to-1,r.capacity));
  const levels=Array.from({length:9},(_,i)=>connect(graph,n+i,sink,0));
  // 旧级别的汇总边流量不会减少。其站点分配仍可通过组内反向边改道。
  for (let priority=9;priority>=1;priority--) {
    levels[priority-1].forward.cap=sites.reduce((sum,s,i)=>
      sum+(s.priority===priority ? s.demand-local[i] : 0),0);
    augment(graph,source,sink);
  }
  const flows=routeEdges.map(e=>e.reverse.cap);
  removeCycles(routes,flows,n);
  const received=Array(n).fill(0),sent=Array(n).fill(0);
  routes.forEach((r,i)=>{sent[r.from-1]+=flows[i];received[r.to-1]+=flows[i];});
  const result=sites.map((s,i)=>{
    const used=local[i]+demandEdges[i].reverse.cap;
    const shortage=remainder(s.demand,used);
    return {...s,local:local[i],received:received[i],sent:sent[i],used:shortage ? used : s.demand,
      shortage,surplus:remainder(s.supply,local[i]+supplyEdges[i].reverse.cap)};
  });
  const sum=key=>result.reduce((a,s)=>a+s[key],0);
  return {sites:result,routes:routes.map((r,i)=>({...r,flow:flows[i]})),
    totalSupply:sum('supply'),totalDemand:sum('demand'),totalUsed:sum('used'),
    totalShortage:sum('shortage'),totalSurplus:sum('surplus')};
}
