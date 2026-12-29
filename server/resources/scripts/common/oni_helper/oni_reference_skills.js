import { objectKeys,validNumber } from './oni_reference_flow.js';

// U60-766861 的技能点由经验自然增长，也可能由特质授予。两者分别计算。
const fail=message=>{throw new Error(message);};
const experienceAt=n=>150000*Math.pow(n/15,1.44);
const earnedAt=xp=>{
  let n=Math.floor(Math.pow(xp/150000,1/1.44)*15);
  // 反函数在整数边界可能向下舍入，以正向阈值比较修正双精度误差。
  if (experienceAt(n+1)<=xp) n++;
  if (n>0 && experienceAt(n)>xp) n--;
  return n;
};

// Database.SkillGroups.allowAsAptitude 排除游泳和仿生技能，原生仿生人不生成兴趣。
export const canBeInterest=s=>s.model==='Minion' && !['SwimmingSkills','BionicSkills'].includes(s.group);

export function skillPlan(ref,input) {
  objectKeys(input,['targets','mastered','interests','availablePoints','experience','morale','expectation','xpPerSecond'],'技能规划');
  const {targets,mastered=[],interests=[],availablePoints=0,experience=0,morale,expectation,xpPerSecond}=input;
  const skills=ref.raw.skill;
  const array=(value,label)=>{
    if (!Array.isArray(value) || value.some(x=>typeof x!=='string' || !x.length)) fail(label+'须为非空编号数组。');
    return value;
  };
  const resolve=id=>{
    const key=id.startsWith('skill:')?id.slice(6):id;
    if (!skills.has(key)) fail('未找到技能 '+id.slice(0,48)+'。');
    return key;
  };
  const goals=[...new Set(array(targets,'目标').map(resolve))];
  if (!goals.length || goals.length>16) fail('请选择 1 至 16 个不同技能。');
  const known=[...new Set(array(mastered,'已学技能').map(resolve))];
  const model=skills.get(goals[0]).model;
  if ([...goals,...known].some(id=>skills.get(id).model!==model)) fail('普通复制人与仿生复制人的技能不能混用。');
  const groups=new Set([...skills.values()].filter(s=>s.model===model).map(s=>s.group));
  const likes=[...new Set(array(interests,'兴趣').map(id=>{
    if (model==='BionicMinion') fail('仿生复制人没有兴趣加成，请清空兴趣组。');
    if (id==='SwimmingSkills') fail('游泳技能组不生成兴趣，无法减免士气缺口。');
    if (!groups.has(id)) fail('未找到当前复制人类型的技能组 '+id.slice(0,48)+'。');
    return id;
  }))];
  validNumber(availablePoints,0,1e6,'可用技能点',true);
  validNumber(experience,0,1e12,'累计经验');
  if ((morale===undefined)!==(expectation===undefined)) fail('当前士气与当前期望须同时填写。');
  if (morale!==undefined) {
    validNumber(morale,0,1000,'当前士气');
    validNumber(expectation,0,1000,'当前期望');
  }
  if (xpPerSecond!==undefined) validNumber(xpPerSecond,0,1e12,'实测每秒经验');
  const done=new Set(known), visiting=new Set(), order=[];
  const visit=id=>{
    if (done.has(id)) return;
    if (visiting.has(id)) fail('技能前置存在循环。');
    const row=skills.get(id);
    if (!row || row.model!==model || !Array.isArray(row.requires) ||
        !Number.isInteger(row.tier) || row.tier<0 || row.tier>3) fail('技能资料不完整或类型不符。');
    visiting.add(id);
    for (const pre of row.requires) visit(pre);
    visiting.delete(id);
    done.add(id);
    order.push(row);
  };
  goals.forEach(visit);
  const warnings=[];
  let cumulativeCost=0, cumulativeBonus=0;
  const steps=order.map((row,i)=>{
    const cost=row.tier+1, interestBonus=likes.includes(row.group)?1:0;
    cumulativeCost+=cost;
    cumulativeBonus+=interestBonus;
    // 兴趣增加士气，不改变技能栏的期望值。把所需的起始士气与学后读数分列。
    const projectedExpectation=expectation===undefined?null:expectation+cumulativeCost;
    const projectedMorale=morale===undefined?null:morale+cumulativeBonus;
    const requiredExpectation=projectedExpectation===null?null:projectedExpectation-cumulativeBonus;
    return {id:row.id,name:row.name,tier:row.tier,cost,group:row.group,interestBonus,
      projectedExpectation,projectedMorale,requiredExpectation,missingMorale:requiredExpectation===null?null:Math.max(0,requiredExpectation-morale),
      pointsRemaining:Math.max(0,availablePoints-i-1),missingPoints:Math.max(0,i+1-availablePoints),dlc:row.dlc??[]};
  });
  const totalPoints=steps.length, missingPoints=Math.max(0,totalPoints-availablePoints);
  const earnedPoints=earnedAt(experience);
  const nextPointExperience=experienceAt(earnedPoints+1);
  const requiredExperience=missingPoints?experienceAt(earnedPoints+missingPoints):experience;
  const additionalExperience=Math.max(0,requiredExperience-experience);
  const waitEstimate=missingPoints===0?0:xpPerSecond>0?additionalExperience/xpPerSecond:null;
  const waitSeconds=Number.isFinite(waitEstimate)?waitEstimate:null;
  if (experience===0 && known.length) warnings.push('累计经验按 0 起算。已有技能时请填入实测经验和可用点数，赠送技能不反推经验。');
  if (morale===undefined) warnings.push('未填写士气和期望，无法判断士气门槛。');
  if (missingPoints && xpPerSecond===undefined) warnings.push('未提供实测经验增速，无法估算等待时间。');
  if (missingPoints && xpPerSecond===0) warnings.push('实测经验增速为零，当前停滞，无法估算等待时间。');
  if (waitEstimate===Infinity) warnings.push('经验增速过小，等待时间超出可表示范围。');
  if (steps.some(s=>s.dlc.length)) warnings.push('部分技能需要对应 DLC，请核实当前世界已启用的内容。');
  if (steps.some(s=>s.missingMorale>0)) warnings.push('当前士气不足以覆盖全部步骤，请核实实际士气和期望。');
  warnings.push('经验阈值使用 JavaScript 数值估算，游戏浮点计算在临界点可能有差异。请在游戏中核对技能点、士气及前置。');
  return {targets:goals,mastered:known,interests:likes,model,steps,totalPoints,availablePoints,missingPoints,
    experience,earnedPoints,nextPointExperience,requiredExperience,additionalExperience,waitSeconds,
    morale:morale??null,expectation:expectation??null,
    finalExpectation:expectation===undefined?null:expectation+cumulativeCost,
    finalMorale:morale===undefined?null:morale+cumulativeBonus,
    requiredStartingMorale:expectation===undefined?null:expectation+cumulativeCost-cumulativeBonus,
    totalCost:cumulativeCost,totalInterestBonus:cumulativeBonus,warnings};
}
