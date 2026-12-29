import config from '../../../config/agents/game_helper/lila_oni_mcp.json' with { type: 'json' };

const fields = config.fieldGuides;
type Topic = keyof typeof fields;
const topics: Record<Topic,RegExp> = {
  access:/食物|口粮|就餐|吃饭|可达|拾取|清扫|搬运|保鲜|冰箱|food_access|navigation/i,
  digging:/挖|掘|直井|落料|远行|呼吸|气压服|suitTanks/i,
  stock:/配方|库存|原料|生产|加工|冶炼|炼钢|食谱|recipe/i,
  ranch:/养殖|牧场|动物|孵化|繁殖|蛋|体温|绒[玛犸]兔|habitat/i,
  pond:/鱼|养殖池|转运|珊瑚|活饵|pond|pacu/i,
  diet:/喂|饲料|断粮|啃食|剪毛|壁虎|鳞片|代谢|diet/i,
  farm:/种植|农[场田业]|植[物株]|灌溉|施肥|萎|生长|作物|果薯|杂气|树|授粉|照料|虫果|农民的呵护|挂留|自然掉落|粘胶棕榈|farm/i,
  heat:/换热|温控|温度|冷热|热[量路图]|夹层|背景|背墙|冷却|量热|room_heat/i,
  pipes:/管|液[滴冷]|包温|流量|流向|pipe|droplet/i,
  rail:/轨道|运输线|运输带|rail/i,
  geyser:/泉|喷发|火山|调谐|休眠|geyser/i,
  particle:/核研究|辐射粒子|材料研究|应用科学研究|人力粒子|particleResearch|radbolt/i,
  machine:/设备|停机|联锁|信号|自动化|涡轮|汽轮|机[器身]|制雪|制冰|machine/i,
  history:/历史|记录|错位|复盘|history/i,
  book:/文档|攻略|手册|蓝图|配图|导入|book_|blueprint/i,
};
export function fieldNotes(topic:string) {
  if (topic==='list') return Object.fromEntries(Object.entries(fields).map(([id,v])=>[id,v.title]));
  return Object.hasOwn(fields,topic) ? fields[topic as Topic] : undefined;
}
export function engineeringHints(prompt:string) {
  const hits=(Object.keys(topics) as Topic[]).filter(key=>topics[key].test(prompt));
  const selected=hits.slice(0,4).map(key=>fields[key].body);
  if (hits.length>4) selected.push('其余相关现场主题可按需查 '+hits.slice(4).join('、')+'。');
  return [config.engineering,...selected].join('\n');
}

/** 纯资料问答只携带本地资料工具，出现现场或行动语境则保留通用路由。 */
export function referenceQuestion(prompt:string) {
  const names=/oni_reference|calc:|图鉴|资料库|技能点|前置技能|士气需求|士气期望|研究点|研究路线|前置科技|科技树|科技路线|研究耗材|解锁顺序|查数值|查表|计算器|怎么算|算一下|请算|帮我算|试算|核算|计算|估算|换算|能养|几株|多少株|多少台|每秒|每周[期天]|生长条件|(?:库存|储量|余量).{0,12}(?:能撑多久|何时耗尽|补给时机|触阈)|挂留(?:时间|多久)|成熟.{0,10}(?:自然掉落|多久掉|多久落|何时掉)|隔热厚度|比热|沸点|熔点|换热机制|保温数值|杂气|导热率|体温舒适|多少度|温度范围|起始生态|生态温区|开局温度|世界特质|星群配置|起始星体|保温|低温.{0,8}体温|背景墙.{0,8}换热|饲料消耗|开局温区|多少电|耗水量|耗氧量|kg\/s|kDTU/i;
  const other=/本档|当前|现场|存档|游戏里|游戏中|刚才|之前|读档|这里|这[个座只台棵间](?!例子|算例|条件|结果|模型|参数|公式|问题)|我的|你看|查一下我|查我|这[片些里层批]|现在|目前|屏幕|看看|基地里|检测|查看基地|地图|坐标|截图|操作|打开|关闭|开启|切换|暂停|继续运行|恢复运行|设置为|调到|设为|移除|标记|拆除|改成|帮我把|值守|接管|帮我[建改拆]|动手|施工|下单|调整|调节(?!器)|执行|建设|建造|规划|改造|知识库|记住|复盘|回退|脚本|蓝图|草稿|文档|手册|攻略|oni_(?!reference)|ONI1\[/i;
  const subject=prompt.replace(/本地图鉴/g,'图鉴').replace(/不操作游戏/g,'').replace(/(?:请|并)?(?:不要|不用|无需|禁止)(?:在游戏中)?(?:操作游戏|操作|读档|截图|联网|查现场|查看存档)/g,'');
  return names.test(prompt) && !other.test(subject);
}
