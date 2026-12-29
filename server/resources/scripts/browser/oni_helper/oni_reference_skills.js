import { canBeInterest } from '../../common/oni_helper/oni_reference_skills.js';
import { el,button,field,numeric,select,anchor,icon,urlFor,sectionTitle } from './oni_reference_ui.js';

const groups={
  Art:'艺术',Research:'研究',Basekeeping:'整理',BionicSkills:'仿生技能',Building:'建造',Cooking:'烹饪',
  Technicals:'操作',Farming:'耕种',Hauling:'搬运',MedicalAid:'医疗',Mining:'挖掘',Ranching:'养殖',
  Rocketry:'火箭驾驶',Suits:'穿戴',SwimmingSkills:'游泳',
};
const raw=id=>id.replace(/^skill:/,'');
export const skillGoal=id=>({targets:[raw(id)],mastered:[],interests:[],availablePoints:0,experience:0});

export function skillEditor(ref,spec,input,change,rebuild,replace) {
  const data=ref.raw.skill,model=data.get(raw(input.targets[0])).model;
  const rows=[...data.values()].filter(s=>s.model===model)
    .sort((a,b)=>a.group.localeCompare(b.group)||a.tier-b.tier||a.id.localeCompare(b.id));
  const names=new Map(rows.map(s=>[s.id,s.name]));
  const options=rows.map(s=>[s.id,groups[s.group]+' · '+s.name]);
  const interests=[...new Set(rows.filter(canBeInterest).map(s=>s.group))].map(k=>[k,(groups[k]??k)+' · '+k]);
  const box=el('div','zone-editor research-editor');
  const crew=select('复制人类型',[['Minion','普通复制人'],['BionicMinion','仿生复制人']],model,value=>{
    if (value!==model) replace(skillGoal(value==='Minion'?'AtomicResearch':'BionicsC3'));
  });
  box.append(field('复制人类型',crew),el('small','muted','切换类型将从对应的初始技能示例重新计算。'));
  function picker(key,title,list,limit) {
    const selected=[...new Set((input[key]??[]).map(raw))];
    const tag=el('div','example-strip');
    for (const id of selected) {
      const name=key==='interests'?groups[id]??id:names.get(id);
      const remove=button('icon-only','移除'+title+' '+name,()=>{
        input[key]=selected.filter(item=>item!==id);
        rebuild();
      },icon('cross',13));
      remove.disabled=key==='targets'&&selected.length===1;
      tag.append(el('span','stored',key==='interests'?name:anchor(urlFor('skill:'+id),'',name),remove));
    }
    const left=list.filter(([id])=>!selected.includes(id));
    const add=select('添加'+title,[['','添加'+title+'…'],...left],'',id=>{
      if (id) {input[key]=[...selected,id];rebuild();}
    });
    add.disabled=!left.length||selected.length>=limit;
    box.append(sectionTitle(title,el('span','muted',selected.length+' / '+limit)),tag,add);
  }
  picker('targets','目标技能',options,16);
  picker('mastered','已掌握技能',options,options.length);
  if (interests.length) picker('interests','兴趣组',interests,interests.length);
  else box.append(el('small','muted','仿生复制人不生成兴趣。职业能力还要核对增幅块和可用槽位。'));
  const numbers=el('div','input-grid');
  for (const f of spec.fields.filter(f=>f.type==='number')) {
    const c=numeric(f.label,input[f.key],v=>{
      if (v==null) delete input[f.key]; else input[f.key]=v;
      change();
    },f);
    c.name=f.key;
    c.dataset.field=f.key;
    numbers.append(field(f.label,c));
  }
  box.append(sectionTitle('学习前读数'),numbers,
    el('small','muted','士气和期望可同时留空。可用点和累计经验留空时按 0 计。经验增速可取两个同班次时刻的经验差除以相隔游戏秒数。'));
  return box;
}
