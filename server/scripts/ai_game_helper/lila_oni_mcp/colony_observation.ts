import {compactShiftData} from './colony_shift.js';

function compactBlockedCrewSkills(item: any) {
  const skills = Array.isArray(item?.skills) ? item.skills : [];
  const mastered = Array.isArray(item?.masteredSkills) ? item.masteredSkills : undefined;
  const blocked = skills.filter((skill: any) => skill?.learnable === false && skill?.mastered === false);
  const limit = 80;
  return {
    columns: ['id', 'name', 'prerequisites', 'missingPrerequisites', 'blockedBy', 'moraleRequired', 'moraleShortfall', 'aptitude'],
    skills: blocked.slice(0, limit).map((skill: any) => {
      const prerequisites = Array.isArray(skill.prerequisites) ? skill.prerequisites : null;
      const missingPrerequisites = prerequisites && mastered
        ? prerequisites.filter((id: unknown) => typeof id === 'string' && !mastered.includes(id))
        : null;
      const name = typeof skill.name === 'string'
        ? skill.name.replace(/<\/?link\b[^>]*>/gi, '').trim()
        : null;
      return [
        typeof skill.id === 'string' ? skill.id : null,
        name,
        prerequisites,
        missingPrerequisites,
        Array.isArray(skill.blockedBy) ? skill.blockedBy : null,
        skill.moraleRequired === null || (typeof skill.moraleRequired === 'number' && Number.isFinite(skill.moraleRequired))
          ? skill.moraleRequired : null,
        skill.moraleShortfall === null || (typeof skill.moraleShortfall === 'number' && Number.isFinite(skill.moraleShortfall))
          ? skill.moraleShortfall : null,
        typeof skill.aptitude === 'boolean' ? skill.aptitude : null,
      ];
    }),
    omitted: Math.max(0, blocked.length - limit),
  };
}

function compactBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : null;
}

function compactWiltReasons(value: unknown) {
  if (!Array.isArray(value) || value.length > 8 || value.some(reason =>
    typeof reason !== 'string' || reason.length > 48 || !/^[A-Za-z0-9_. -]+$/.test(reason))) return null;
  return value;
}

// 碎石机配方回执会附带整本目录，导致同批余下动作和错误被输出长度上限截断。
// 只裁去能通过 recipe_orders 重查且非本次修改的配方。原始日志保留整批回执。
export function colonyActionObservation(raw: any) {
  if (!Array.isArray(raw?.results)) return raw;
  return {...raw, results:raw.results.map((row:any)=>{
    const data=row?.result;
    if (row?.action!=='recipe_order' || row.error || !Array.isArray(data?.recipes) ||
        typeof data.updatedRecipeId!=='string' || !data.updatedRecipeId) return row;
    const recipes=data.recipes.filter((r:any)=>r?.id===data.updatedRecipeId);
    if (recipes.length!==1 || data.recipes.length<=1) return row;
    return {...row,result:{...data,recipes,omittedRecipes:data.recipes.length-1,
      hint:'仅列本次更新的配方，其他配方用 recipe_orders 查询。受理后核实剩余生产次数和实际产物。'}};
  })};
}

// 仅在长期经营中使用。保留可定位的行、原生工地状态和隐藏边界，完整数据仍可用 full 查。
export function colonyObservation(raw: any, queries?:unknown) {
  if (!Array.isArray(raw?.results)) return raw;
  const results = raw.results.map((row: any,index:number) => {
    const page = row?.data;
    if(row.error && Array.isArray(queries)){
      const group=queries[index]?.group;
      if(group==='plant_seeds')
        return {...row,group,hint:'plant_seeds 只接受 world、seed、offset、limit。设施另用 farm(world,x,y)，净空用 cells 和 layers 查对应高度。'};
      if(['reachability','reachable','path','paths','route','navigation','pathfinding','accessibility'].includes(group))
        return {...row,group,hint:'只用 {group:"navigation",world:0,x,y} 查目标脚位，按 items 内成员 id 看 reachable、navigationCost。取物另加当格 pickupId。'};
      if(['buildings','construction','duplicants','building_defs','technologies'].includes(group))
        return {...row,group,hint:'该列表不支持 world、prefab。用 offset、limit(≤200) 分页。已知坐标查 machine(world,x,y) 或 facility(world,x,y)。'};
      if(['summary','beds','sanitation','toilets','overview','population','skills'].includes(group))
        return {...row,group,hint:'概况查 status，逐人查 duplicants，床和班表查 crew，技能查 crew_skills，事件查 crew_audit，厕所余量与洗手查 machine(world,x,y)。'};
    }
    if (!page || row.error) return row;
    if (row.group==='production_meter' && [page.actualCounters,page.powerJoules,page.foodKcal].every(Array.isArray))
      return {...row,data:compactShiftData(row.group,page)};
    if(row.group==='generator_settings' && page.kind==='coal_generator'){
      const {batteryThresholdControlsGeneratorAndFuelDelivery:legacy,...current}=page;
      return {...row,data:{...current,batteryThresholdControlsFuelDelivery:current.batteryThresholdControlsFuelDelivery??legacy,
        sliderMeaning:'煤机的原生电量滑块控制补料，已有煤仍会燃烧，控制机器启停需要外接自动化。'}};
    }
    const {items, ...meta} = page;
    if(row.group==='farm' && page.building==='FarmTile' && page.occupied===false && !Array.isArray(page.above))
      return {...row,data:{...page,hint:'种子类别只表示种植设施兼容。朝上种植芦苇前查 cells 和 layers 的 y+1 到 y+3，三格都须无阻挡。不要为腾出高度挖开水底。'}};
    if (row.group==='farm' && !page.occupied && Array.isArray(page.above)) {
      const uncertain=page.above.some((v:any)=>v?.visible!==true);
      const present=page.above.some((v:any)=>v?.visible===true&&(v.solid===true||v.building));
      if(present||uncertain)return {...row,data:{...page,hint:present
        ?'空箱上方有实体或建筑层占位。梯子与工地即使不挡气也能妨碍播种，核对退路后再决定是否移位。'
        :'上方有未确认格，不能判定净空。'}};
    }
    if (row.group==='farm' && page.occupied && raw.results.length>2) {
      const {world,x,y,building,acceptedSeedCategories,ordered,occupied,plant,plantId,seed,crop,growing,grown,growthPercent,
        wiltSources,temperatureK,stalled,canUproot,isMarkedForUproot}=page;
      return {...row,data:{world,x,y,building,acceptedSeedCategories,ordered,occupied,plant,plantId,seed,crop,growing,grown,
        growthPercent,wiltSources,temperatureK,stalled,canUproot,isMarkedForUproot}};
    }
    if (row.group==='facility' && page.prefab==='LiquidPumpingStation' && page.waterKg===0 && page.dirtyWaterKg>0)
      return {...row,data:{...page,hint:'当前泵有可取的污染水，可供芦苇灌溉。清水另计，核对实际取运和农砖储量。'}};
    if (row.group==='facility' && page.prefab==='LiquidPumpingStation' && page.waterKg===0)
      return {...row,data:{...page,hint:'泵内可用清水读数为零。读档初始可能未刷新，先查 cells 两列，逐层都需通畅，最大深度4格。任一侧被挡会缩短 intakeDepth。两列均有水时核对下游储备，短时运行后复查。'}};
    if (row.group==='machine' && page.details?.washReady===false)
      return {...row,data:{...page,hint:'清洗尚未就绪。查出口、供水及实际水量。手压泵用 facility 核对 intakeDepth、waterKg 和 reachable。'}};
    if (row.group==='recipe_orders' && Array.isArray(page.recipes) &&
        page.recipes.every((r:any)=>Array.isArray(r?.ingredients)&&Array.isArray(r?.outputs)))
      return {...row,data:compactShiftData(row.group,page)};
    if (row.group === 'build_check' || row.group === 'blueprint') {
      const {available,offsets,...base}=page;
      return {...row,data:{...base,offsets:offsets?.map((v:any)=>[v.x,v.y]),
        available:available?.map((group:any[])=>group.map(v=>[v.tag,v.amount]))}};
    }
    if (!Array.isArray(items) || !items.length) return row;
    const table = (columns:string, rows:any[])=>({...row,data:{...meta,columns,rows}});
    switch (row.group) {
      case 'cells':
        if (items.length < 5 || page.particles || items.some(v=>Object.hasOwn(v,'backwall')))
          return {...row,data:{...meta,items:items.map(v=>v.visible===false?{x:v.x,y:v.y,visible:false}:v)}};
        return table('x,y,元素,kg,K,标记(?未揭示 S固体 F地基 U不稳 B埋藏),可选病菌数。透光装饰等用小范围 full:true',
          items.map(v=>v.visible===false?[v.x,v.y,'?']:[v.x,v.y,v.element,v.massKg,
            v.temperatureK==null?null:Math.round(v.temperatureK*10)/10,
            (v.solid?'S':'')+(v.foundation?'F':'')+(v.unstable?'U':'')+(v.buriedMarker?'B':''),
            ...(v.diseaseCount?[v.diseaseCount]:[])]));
      case 'plants':
        return table('x,y,prefab,id,world,温度K,可收获,生长比例,采收单,自动收获,铲除单,野生种植,isGrowing,isGrown,萎蔫,wiltReasons。null为未知，[]表示已知无原因',
          items.map(v=>v?.visible===false
            ? [v.x,v.y,'?',null,null,null,null,null,null,null,null,null,null,null,null,null]
            : [v.x,v.y,v.prefab,v.id,v.world,v.temperatureK,v.canHarvest??null,v.growthPercent??null,
              v.markedForHarvest??null,v.autoHarvest??null,v.markedForUproot??null,
              compactBoolean(v.isWildPlanted),compactBoolean(v.isGrowing),
              compactBoolean(typeof v.isGrown==='boolean'?v.isGrown:v.grown),compactBoolean(v.wilting),
              compactWiltReasons(v.wiltReasons)]));
      case 'construction':
      case 'buildings':
        return table('x,y,prefab,id,priority,operational,storedKg,状态(D待拆 X禁用)',
          items.map(v=>[v.x,v.y,v.buildingId??v.prefab,v.id,v.priority,v.operational??null,
            v.storedKg??null,(v.deconstruct?'D':'')+(v.enabled===false?'X':'')]));
      case 'building_defs':
        return table('prefab,宽,高,耗电W,发电W,质量kg,材料类别',
          items.map(v=>[v.prefab,v.width,v.height,v.consumeW,v.produceW,v.massKg,v.materials]));
      case 'layers':
        if(items.length<=4)return row;
        return {...row,data:{...meta,from:[items[0].x,items[0].y],to:[items.at(-1).x,items.at(-1).y],
          compact:compactShiftData(row.group,page)}};
      case 'crew_skills':
        // 团队只列可学项和技能预算。单人查询按列列出阻塞，避免技能全集截断末尾的前置条件。
        {
          const requested = Array.isArray(queries) ? queries[index] : undefined;
          const requestedId = requested?.group === 'crew_skills' && Number.isSafeInteger(requested.id) && requested.id >= 0
            ? requested.id : undefined;
          const compact = compactShiftData(row.group,page);
          const singleCrew = requestedId !== undefined && items.length === 1 && items[0]?.id === requestedId;
          if (singleCrew) {
            const summary = compact[0];
            const blockers = compactBlockedCrewSkills(items[0]);
            return {...row,data:{total:items.length,blockedColumns:blockers.columns,items:[{...summary,blockedSkills:blockers.skills}],
              ...(blockers.omitted ? {omittedBlockedSkills:blockers.omitted} : {}),
              hint:'blockedSkills 每行按 blockedColumns 对应，均为未掌握且当前不可学项。null 表示原生未提供或无法确定，不推断为已满足。'}};
          }
          return {...row,data:{total:items.length,items:compact,
            hint:requestedId === undefined
              ? 'learnable 每项为技能ID、名称、兴趣匹配、所需士气。需查看单人未学前置阻塞时，另查 crew_skills 并传该复制人 id。'
              : '未返回与请求 id 唯一匹配的单人记录。需查看前置阻塞时按现场成员 id 单独重查。'}};
        }
      case 'crew':
        return {...row,data:{total:items.length,items:compactShiftData(row.group,page).map((v:any,i:number)=>({
          ...v,bedId:items[i].bedId,bedReachable:items[i].bedReachable,
        }))}};
      case 'duplicants':
        return {...row,data:{...meta,items:compactShiftData(row.group,page)}};
      case 'world_resources':
        return table('tag,amountKg',items.map(v=>[v.tag,v.amountKg]));
      default:return row;
    }
  });
  return {...raw,results};
}
