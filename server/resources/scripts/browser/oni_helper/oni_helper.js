import { findMapRanges, mapQuestion } from '../../common/oni_helper/oni_range.js';
import { setupBlueprint } from './oni_blueprint_viewer.js';
import { setupSpeech } from './oni_speech.js';
import { setupLessons, lessonStatus, warnKnowledge } from './oni_lessons.js';
import { setupDuty } from './oni_duty.js';
import { setupTeam, showTeamUsage } from './oni_team.js';
import { documentId } from './oni_chapter.js';
import { setupDocuments } from './oni_documents.js';
import { setupLibrary } from './oni_library.js';
import { ONI_API, ONI_PHASE } from '../../common/oni_helper/oni_helper_protocol.js';

const get = (id) => document.getElementById(id);
const speech=setupSpeech(api);
const team=setupTeam(api);
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const POLL_MS = { busy: 1200, idle: 6000 };
let selectedPlayer;
let savingTraining = false;
const EVENT_NAMES = { step: '决策', call: '调用', result: '返回', error: '异常' };
const state = {
  selected: '',
  displayed: '',
  history: '',
  busy: false,
  sending: false,
  game: null,
  timer: null,
  revision: 0,
  error: '',
};
const chat = { channel:'player-ai', rows:[], drafts:new Map(), read:new Map(), conversation: [], attachment: undefined, sending: false, revision: 0, last: '', notice: get('chat-note').textContent };

// 仅保留本页明确开启后的游标和模型，不持久化自动接收许可。
let rangeInbox;
// 仅在管理员主动点击时遍历本机规划版本。
get('draft-usage').onclick = async function measureDrafts() {
  const output = get('draft-size');
  this.disabled = true;
  output.textContent = '统计中…';
  try {
    const { bytes, files, maxDraftBytes } = await api(ONI_API.draftUsage);
    output.textContent = `全部存档含历史版本和索引共 ${(bytes / 1048576).toFixed(2)} MiB（${bytes.toLocaleString()} 字节，${files} 个文件），单份上限 ${maxDraftBytes.toLocaleString()} 字节`;
  } catch (error) {
    output.textContent = error.message;
  } finally {
    this.disabled = false;
  }
};
const rangeOptIn = get('range-auto');

/** 关停时丢弃等待中的提问，不重放存档历史。 */
function stopRangeInbox() {
  rangeOptIn.checked=false;
  rangeInbox=undefined;
}

/** 以开启时最新消息为起点。 */
rangeOptIn.onchange=async()=>{
  if (!rangeOptIn.checked) return stopRangeInbox();
  const session=state.game?.memorySession;
  const model=get('model').value;
  rangeOptIn.disabled=true;
  try {
    const {messages}=await api(ONI_API.messages);
    if (rangeOptIn.checked && session && session===state.game?.memorySession && model===get('model').value) {
      rangeInbox={session,model,seen:new Set(messages.map(m=>m.id))};
      void refresh();
    } else stopRangeInbox();
  } catch(error) {
    stopRangeInbox();
    chat.problem=error.message;
  } finally { updateChat(); }
};

/** 每次只递交一个固定格式的游戏提问，不转交普通文本，不重试失败请求。 */
async function receiveRange(messages) {
  if (!rangeInbox || state.busy || state.sending || chat.sending) return;
  const {session,model,seen}=rangeInbox;
  if (state.game?.memorySession!==session || get('model').value!==model) return stopRangeInbox();
  const question=messages.find(m=>m.source==='game' && !m.taskId && (m.channel??'player-ai')==='player-ai' && !seen.has(m.id) && mapQuestion(m.text));
  if (!question) return;
  seen.add(question.id);
  state.sending=true;
  update();
  try {
    const result=await api(ONI_API.run,{model,screener:get('screener').value||undefined,messageId:question.id,rangeReplySession:session});
    state.selected=result.id;
    state.busy=true;
    chat.problem='';
  } catch(error) {
    stopRangeInbox();
    chat.problem=error.message+' 已停止接收区域提问。';
  } finally { state.sending=false; update(); }
}

/** 仅训练中的玩家私聊允许直接委托操作。 */
function updateChat() {
  rangeOptIn.disabled=!!state.platform?.connected || chat.mode==='training' || !state.game?.identified || !state.game?.memorySession || get('model').disabled || !get('model').value;
  const opening=state.platform?.newGame;
  const trainingChat=state.platform?.mode==='training'&&chat.channel==='player-ai'&&!state.dispatchLocked&&!state.waitingForAnswer;
  const rerollSession=opening&&trainingChat?state.platform.session:undefined;
  if(chat.rerollSession!==rerollSession) {
    chat.rerollSession=rerollSession;
    get('allow-reroll').checked=!!rerollSession;
  }
  get('reroll-option').hidden=!opening||state.dispatchLocked||state.waitingForAnswer;
  get('allow-reroll').disabled=!opening||state.dispatchLocked||state.waitingForAnswer||state.platform.replying;
  if(get('reroll-option').hidden)get('allow-reroll').checked=false;
  get('chat-rolls').disabled=!opening||!get('allow-reroll').checked;
  get('chat-send').hidden=!!opening||directChat();
  const canAsk=['player-ai','group'].includes(chat.channel);
  const canWrite=canAsk || chat.channel==='player-dev';
  get('chat-form').hidden=!canWrite;
  get('chat-attach').hidden=get('chat-ai').hidden=!canAsk;
  get('chat-send').textContent=canAsk?(state.platform?.connected?'发送到信道':'仅发送'):'发给开发者';
  if(opening)get('chat-attach').hidden=true;
  const disabled = opening ? (!state.platform.online || state.platform.replying || chat.sending ||
    state.game?.state!=='menu'||!get('chat-text').value.trim()) : !state.game?.memorySession || !canWrite || chat.sending || state.game?.state !== 'playing' || !get('chat-text').value.trim();
  get('chat-send').disabled = disabled || !!chat.attachment;
  get('chat-ai').disabled = !canAsk || disabled || state.busy || state.sending || get('refresh').disabled || changing || !get('model').value;
  get('chat-ai').textContent=directChat()?'发送给助手':opening?(state.platform.replying?'助手回复中…':'发送给开局助手'):state.waitingForAnswer && chat.channel==='player-ai'?'回复学习问题':'发送并请助手回复';
  get('chat-ai').title = !get('model').value ? '请先选择助手模型' : state.busy ? '请等待当前任务结束' : opening?(get('allow-reroll').checked?'仅本条消息授权重抽或定制人选':'本条消息不授权改动人选，可讨论和查阅知识'):trainingChat?'本轮可按玩家请求操作游戏':'发送游戏只读问题';
  get('pending-blueprint').hidden = !chat.attachment;
  get('pending-title').textContent = chat.attachment ? '▦  ' + (chat.attachment.notes.title || '未命名蓝图') : '';
  get('chat-send').title = chat.attachment ? '游戏只接收文字，请先移除附件' : '';
}

/**
 * 复制引用只取区域码。玩家在 MOD 中主动定位，网页不会移动镜头。
 */
function appendRangeLinks(parent, message) {
  for (const {code,world,x,y,width,height} of findMapRanges(message)) {
    const button=document.createElement('button');
    button.type='button';
    button.className='sheet-card';
    const name=document.createElement('strong');
    name.textContent='世界 '+world+' · ('+x+', '+y+') — ('+(x+width-1)+', '+(y+height-1)+')';
    const note=document.createElement('small');
    note.textContent=width+' × '+height+' 格 · 复制区域码';
    button.append(name,note);
    button.onclick=async()=>{
      try {
        await navigator.clipboard.writeText(code);
        note.textContent='已复制 · 在游戏「Lila → 通讯 → 框选区域」中粘贴定位';
      } catch {
        const selected=document.createElement('input');
        selected.readOnly=true;
        selected.value=code;
        selected.setAttribute('aria-label','手工复制区域码');
        button.replaceWith(selected);
        selected.select();
      }
    };
    parent.append(button);
  }
}

const modes={standby:'待机',assist:'辅助',takeover:'接管游戏',training:'训练'};
let changing=false, lastIssue='';
const archive=new Map(), ended=new Set();
/** 双端均须能看到训练连接失败，轮询时不重复弹窗。 */
function platformError(message) {
  get('platform-reason').textContent=message;
  if(!get('platform-error').open)get('platform-error').showModal();
}
get('close-error').onclick=()=>get('platform-error').close();
/** 离线设置仍绑定最后一次同步的存档，旧页面不能更改新档。 */
function directChat(p=state.platform) {
  return p?.mode==='training' && p.developerParticipation===false && p.dispatchEnabled===false;
}
function soloTraining(p=state.platform) {
  return !!p?.newGame||(p?.mode==='training' && p.developerParticipation===false);
}

/** 菜单选择只在连接时提交，轮询旧档不能覆盖开局选择。 */
let openingMode='standby';
/** 开局分区与存档的运行会话分别绑定，切换时不沿用旧授权。 */
function currentSession(){
  return state.platform?.newGame?state.platform.session:state.game?.memorySession;
}
/** 对单轮重抽授权执行浏览器和服务端双重范围校验。 */
function rolls(key){
  const value=get(key).valueAsNumber;
  if(!Number.isInteger(value)||value<1||value>100)throw Error('AI 重抽或定制调用次数应为 1 至 100 的整数。');
  return value;
}
get('allow-reroll').onchange=updateChat;
get('stop-roll').onclick=()=>setupAction('stop');
const toolsField=get('assistant-tools');
const toolBoxes=Array.from(toolsField.querySelectorAll('input'));
let savingTools=false;
toolsField.onchange=async()=>{
  savingTools=true;
  toolsField.disabled=true;
  try {
    const settings=Object.fromEntries(toolBoxes.map(box=>[box.name,box.checked]));
    state.toolSettings=(await api(ONI_API.tools,settings)).toolSettings;
  } catch(error) {
    platformError('工具设置保存失败。'+error.message);
  } finally {
    savingTools=false;
    renderPlatform(state.platform);
    void refresh();
  }
};
get('search-limit').onchange=()=>saveSearch();
get('prefer-search').onchange=()=>{
  if(state.platform?.newGame)saveSearch();
  else if(state.game?.state==='playing')void configure({preferSearch:get('prefer-search').checked});
};
/** 开局和存档训练分别保存每轮搜索次数。 */
function saveSearch(){
  const field=get('search-limit');
  if(!field.value||!field.checkValidity()){
    field.value=state.platform?.searchLimit??state.searchMaxCalls;
    platformError('搜索次数应为 0 至 '+state.searchMaxCalls+' 的整数。');
    return;
  }
  if(state.platform?.newGame)void setupAction('options',{screener:get('screener').value||undefined,searchLimit:field.valueAsNumber,preferSearch:get('prefer-search').checked});
  else if(state.platform?.mode==='training' && state.game?.state==='playing')void configure({searchLimit:field.valueAsNumber});
}
/** 设置按存档保存，双人训练也要拦住已展开的旧消息。 */
function describeCluster(changes,names={},pins) {
  const name=id=>Object.hasOwn(names,id)&&names[id]?names[id]+' ('+id+')':id;
  const lines=[];
  const list=values=>values.length?values.join('、'):'清空';
  if(changes.rings!==undefined)lines.push('星图大小　'+changes.rings+' 环（缩小时，超出范围的星球和资源点会移至边界内）');
  for(const [id,level] of Object.entries(changes.mixing??{})){
    const label={Disabled:'关闭',TryMixing:'允许混搭',GuranteeMixing:'保证混搭'}[level]??level;
    lines.push('混搭　'+name(id)+'　'+label);
  }
  if(changes.mixing)lines.push('同时启用混搭所需的 DLC 内容。本次只设置档位，保留当前星球配对。');
  if(changes.rerollFragments)lines.push('按当前种子重抽碎片。可能替换已选星球，改变地形、泉位和资源。');
  if(pins?.length||changes.removePois?.length)lines.push('将使用 CGM 手动布局，保留未删除的点。重置星图会丢失固定位置。');
  else if(changes.addPois?.length)lines.push('由 CGM 自动排布。当前只核对了参数，放不下时将回退。');
  for(const poi of changes.removePois??[])lines.push('删除　'+name(poi.id)+'　坐标 ('+poi.r+', '+poi.q+')');
  if(changes.removePois?.some(p=>p.id==='TemporalTear')&&!changes.addPois?.some(p=>p.id==='TemporalTear'))
    lines.push('删除时空裂口后，必须重新添加才能生成地图。');
  for(const [index,poi] of (changes.addPois??[]).entries()){
    const pin=pins?.find(p=>!p.planet&&p.id===poi.id&&(p.index===undefined||p.index===index));
    const location=pin?'，预排第 '+pin.ring+' 环，距'+(poi.near==='warp'?'传送星':'主星')+' '+pin.distance+' 格，坐标 ('+pin.r+', '+pin.q+')':'';
    lines.push((poi.id==='TemporalTear'||poi.id.startsWith('ArtifactSpacePOI_')?'新增星图目标　':'新增采集点　')+name(poi.id)+'　第 '+poi.minRing+' 至 '+poi.maxRing+' 环'+location);
  }
  if(changes.starterPlanet)lines.push('起始星球　'+name(changes.starterPlanet));
  if(changes.warpPlanet)lines.push('传送目标　'+name(changes.warpPlanet));
  if(changes.outerPlanets)lines.push('外围星球全部改为　'+list(changes.outerPlanets.map(name)));
  for(const planet of changes.planets??[]){
    lines.push('【'+name(planet.id)+'】');
    if(planet.sunlight)lines.push('  光照　'+name(planet.sunlight));
    if(planet.radiation)lines.push('  辐射　'+name(planet.radiation));
    if(planet.size)lines.push('  大小　'+planet.size);
    if(planet.ratio)lines.push('  宽高比　'+planet.ratio);
    if(planet.minRing!=null){
      const pin=pins?.find(p=>p.planet&&p.id===planet.id);
      lines.push('  距离　第 '+planet.minRing+' 至 '+planet.maxRing+' 环'+(pin?'，预排第 '+pin.ring+' 环':''));
    }
    if(planet.traits)lines.push('  特质全部改为　'+list(planet.traits));
    if(planet.geysers)lines.push('  指定泉种全部改为　'+list(planet.geysers));
  }
  return lines.join('\n');
}

function renderPlatform(p) {
  const game=state.game;
  const matching=p?.online && p.session===game?.memorySession;
  const opening=!!p?.newGame;
  const menu=game?.state==='menu';
  const active=p?.connected && (opening||!menu);
  get('new-game-panel').hidden=!menu&&!opening;
  get('new-game-connect').textContent=opening?'结束新建会话':'连接新建游戏助手';
  get('new-game-connect').disabled=changing||(!opening&&(!game?.bootId||!get('model').value||state.busy));
  get('new-game-note').textContent=opening?'在私聊中讨论开局。可自行设置世界，或选用下方预设。新档建立后自动延续对话。':
    menu&&!game.bootId?'开局连接需要 MOD 0.27.0 或以上。':'在主菜单或游戏设置期间连接，先讨论世界设置和初始人选。';
  get('new-game-actions').hidden=!opening||!['menu','blocked'].includes(p.phase)||!!p.draft?.ready;
  get('new-start').disabled=changing||!!p?.replying||!p?.online;
  const mods=opening&&p.draft?.compatibility;
  const star=mods?.cgm?.state==='ready'&&!p.draft.ready&&p.phase!=='draft';
  get('opening-mods').hidden=!mods;
  if(mods)get('opening-mods').textContent=[['dss','DSS'],['cgm','CGM'],['delivery','人工运送']].map(([key,label])=>{
    const entry=mods[key];
    return label+' '+({ready:'已启用',disabled:'已关闭',missing:'未安装',unavailable:'未加载'}[entry?.state]??'未知');
  }).join(' · ');
  get('cgm-start').hidden=!star;
  get('cgm-open').hidden=!star||p.phase==='loading';
  const offer=opening&&p.proposal;
  get('cgm-plan').hidden=!offer;
  if(offer){
    get('cgm-reason').textContent=offer.reason;
    const details=describeCluster(offer.changes,offer.names,offer.pins);
    if(get('cgm-changes').textContent!==details)get('cgm-changes').textContent=details;
  }
  for(const id of ['cgm-start','cgm-open','cgm-apply','cgm-drop'])get(id).disabled=changing||!!p?.replying||!p?.online;
  get('cgm-result').hidden=!opening||!p.configurationResult;
  get('cgm-result').textContent=p?.configurationResult??'';
  get('new-crew').hidden=!opening||!p.draft?.ready;
  get('new-names').textContent=p?.draft?.screen?.candidates?.map(c=>c.name).join(' · ')??'';
  const auto=p?.draft?.auto;
  get('timeout-row').hidden=!opening;
  get('filter-seconds').disabled=!opening||!!p?.replying;
  get('auto-roll').hidden=!opening||!auto?.timeoutSeconds||(!auto.running&&p.phase!=='draft');
  get('stop-roll').hidden=!auto?.running;
  get('stop-roll').disabled=changing;
  const reason={running:'筛选中',criteria_met:'已达标',stopped:'已停止',manual_override:'手动操作已接管',timeout:'超时',roll_timeout:'等待候选超时',screen_left:'已离开选人界面'};
  get('roll-status').textContent=auto?'重抽 '+auto.rolls+' 轮 · 限时 '+auto.timeoutSeconds+' 秒 · '+(reason[auto.reason]??auto.reason):'';
  get('new-accept').hidden=!!p?.draft?.manual;
  if(p?.draft?.manual)get('new-game-note').textContent='可请助手分析候选人，最终确认请在游戏内完成。';
  get('new-accept').disabled=changing||!!p?.replying||!p?.online;
  get('connect-channel').hidden=opening||menu;
  if(opening)get('librarian').value=p.librarian??'';
  get('librarian').disabled=opening||!get('model').options[0]?.value;
  for (const key of ['model','screener']) {
    const field=get(key);
    const fixed=active&&!(opening&&key==='screener'&&!p.replying&&!state.busy);
    if (active&&!changing) field.value=p[key]??'';
    field.disabled=!!fixed||changing||get('refresh').disabled||!get('model').options[0]?.value;
    field.title=fixed?'请断开助手后切换模型':'';
  }
  showCodexSettings();
  toolsField.disabled=savingTools||!state.toolSettings;
  if(!toolsField.disabled)for(const box of toolBoxes)box.checked=state.toolSettings[box.name];
  team.documents(state.toolSettings?.documents);
  const searchOff=state.toolSettings?.search===false;
  const prefer=get('prefer-search');
  prefer.parentElement.hidden=searchOff;
  prefer.disabled=changing||state.busy||!!p?.replying||(!opening&&!menu&&!matching);
  if(!changing&&(opening||!menu))prefer.checked=!!p?.preferSearch;
  const limit=get('search-limit');
  const cap=state.searchMaxCalls??2;
  const trainingSave=!opening&&!menu&&p?.mode==='training';
  get('search-limit-field').hidden=searchOff||(!menu&&!opening&&!trainingSave);
  get('search-cap').textContent='0 关闭 · 系统上限 '+cap+'，可在系统设置调整';
  limit.disabled=changing||state.busy||!!p?.replying||(!opening&&!menu&&(!trainingSave||!matching));
  if(!changing&&document.activeElement!==limit&&(trainingSave||opening||!limit.max||String(cap)!==limit.max))
    limit.value=Math.min(cap,opening||trainingSave?p.searchLimit??cap:cap);
  limit.max=cap;
  get('connect-channel').disabled=changing || !p || (!active&&(!matching||!get('model').value));
  get('connect-channel').textContent=active?'断开助手':'连接助手';
  const participation=get('developer-participation');
  if(!changing)participation.checked=p?.developerParticipation!==false;
  participation.parentElement.hidden=participation.parentElement.nextElementSibling.hidden=opening||menu;
  participation.disabled=opening||changing||!p||state.busy||state.dispatchLocked||state.waitingForAnswer;
  const solo=soloTraining(p);
  const direct=directChat(p);
  const dispatch=get('dispatch-enabled');
  get('dispatch-setting').hidden=p?.mode!=='training'||!solo;
  if(!changing)dispatch.checked=p?.dispatchEnabled!==false;
  dispatch.disabled=changing||state.busy||state.sending||chat.sending||state.dispatchLocked||state.waitingForAnswer||!!p?.replying;
  get('dispatch-options').hidden=direct;
  get('channels').hidden=direct;
  get('inbox-title').textContent=direct?'与助手对话':'殖民地通讯';
  if(direct&&chat.channel!=='player-ai')selectChannel('player-ai');
  for(const tab of tabs)tab.hidden=solo&&!['player-ai','dispatch'].includes(tab.dataset.channel);
  if(solo&&!['player-ai','dispatch'].includes(chat.channel))selectChannel('player-ai');
  const select=get('platform-mode');
  const locked=state.busy||state.waitingForAnswer||!!p?.replying;
  select.title=locked&&p?.mode!=='takeover'?'会话结束后可切换模式':'';
  select.disabled=menu||opening ? changing||locked||(opening&&state.dispatchLocked)||chat.sending||!game?.bootId||!!(opening&&!p.online) : changing||!p||(state.dispatchLocked&&p.mode==='training')||(locked&&p.mode!=='takeover')||!!(game?.memorySession&&!matching);
  if(!changing && (menu||p))select.value=menu&&!opening?openingMode:p.mode;
  if(select.selectedOptions[0]?.disabled)select.value='standby';
  if(p?.connected&&rangeInbox)stopRangeInbox();
  const status=get('presence');
  status.textContent=opening?(p.online?'开局助手已连接':'开局连接中断'):p?[(matching?'已同步':'等待同步')+' · '+p.saveId.slice(0,8),
    '助手'+(p.ai?'在线':'离线'),solo?'双人训练':'开发者'+(p.developer?'在线':'离线')].join('　'):'等待平台与 MOD 同步';
  status.classList.toggle('warn',!!p?.issue);
  const model=[...get('model').options].find(option=>option.value===p?.model)?.textContent;
  get('listener-note').textContent=direct?'直接对话已开启。助手只按本轮请求操作，历史对话不授予操作权限。':opening?(p.issue||'开局支持私聊和双人派发。聊天、任务与评价随新档保留。'):p?.issue || (active?'收件模型 · '+(model??'请核对模型配置')+'。切换模型需重新连接。':
    '连接后，训练私聊可按玩家要求操作游戏，群聊只读。关闭网页后继续收件。');
  const issue=!menu&&p?.mode==='training'&&p.online?p.issue:'';
  if(issue&&issue!==lastIssue)platformError(issue);
  lastIssue=issue;
}
/** 开局的创建与启程由管理员点击确认，不能通过模型生成按钮请求。 */
async function setupAction(op,fields={}) {
  if(changing)return;
  changing=true;
  update();
  try {
    await api(ONI_API.setup,{op,...(op==='connect'?{}:{session:state.platform?.session}),...fields});
    if(op==='connect'&&!fields.screener)platformError('已连接开局助手。未配置搜索结果筛选模型，可在空闲时直接选择。');
  } catch(error){platformError(error.message);}
  finally {changing=false;await refresh();}
}
get('new-game-connect').onclick=()=>{
  if(state.platform?.newGame){
    if((state.busy||state.dispatchLocked||state.waitingForAnswer)&&!confirm('结束本次开局会话并中止未完成的任务或问答？'))return;
    return setupAction('disconnect');
  }
  return setupAction('connect',{mode:openingMode,preferSearch:get('prefer-search').checked,searchLimit:get('search-limit').valueAsNumber,model:get('model').value,
    librarian:get('librarian').value||get('model').value,screener:get('screener').value||undefined});
};
get('new-start').onclick=()=>{
  if(confirm('使用所选难度和默认类地设置进入选人界面？'))void setupAction('start',{difficulty:get('new-difficulty').value});
};
get('cgm-start').onclick=()=>{
  if(confirm('按所选难度进入世界选择页，等待星图配置？'))void setupAction('cgm_start',{difficulty:get('new-difficulty').value});
};
get('cgm-open').onclick=()=>setupAction('cgm_open');
for(const op of ['apply','drop'])get('cgm-'+op).onclick=()=>{
  const proposal=state.platform?.proposal;
  if(!proposal)return;
  if(op==='apply'&&!confirm('将所列配置应用到当前 CGM 编辑器？此操作不会生成地图。'))return;
  void setupAction('cgm_'+op,{id:proposal.id});
};
get('new-accept').onclick=()=>{
  const revision=state.platform?.draft?.revision;
  if(revision&&confirm('确认由 '+get('new-names').textContent+' 启程？'))void setupAction('accept',{revision});
};
/** 单次提交模式或模型绑定。 */
async function configure(change) {
  const p=state.platform;
  if(!p||changing)return;
  changing=true;
  update();
  try {
    state.platform=await api(ONI_API.platform,{saveId:p.saveId,...change});
    if(change.model && state.platform.connected && !state.platform.screener)
      platformError('已连接助手，但未配置搜索结果筛选模型。助手将直接阅读搜索结果。如需启用筛选，请先断开连接。');
  } catch(error) { platformError(error.message); }
  finally {changing=false;await refresh();}
}
get('dispatch-enabled').onchange=e=>configure({dispatchEnabled:e.target.checked});
get('developer-participation').onchange=e=>configure({developerParticipation:e.target.checked});
get('platform-mode').onchange=e=>{
  if(!['standby','assist','training'].includes(e.target.value)){ update(); return; }
  if(state.game?.state==='menu'&&!state.platform?.newGame){
    openingMode=e.target.value;
    update();
  } else void configure({mode:e.target.value});
};
get('connect-channel').onclick=()=>configure(state.platform.connected?{disconnect:true}:{
  session:state.game.memorySession,model:get('model').value,screener:get('screener').value||undefined,librarian:get('librarian').value||get('model').value,
});
/** 向前读取单个信道，常规刷新不丢掉已展开的历史。 */
function merged(messages) {
  const rows=new Map([...archive,...messages.map(m=>[m.id,m])]);
  return [...rows.values()].sort((a,b)=>new Date(a.utc)-new Date(b.utc));
}
get('older-messages').onclick=async()=>{
  const {channel,rows}=chat, saveId=state.platform?.saveId;
  const first=rows.find(m=>(m.channel??'player-ai')===channel);
  if(!first||!saveId)return;
  try {
    const page=await api(ONI_API.messages+'?'+new URLSearchParams({before:first.id,saveId}));
    if(state.platform?.saveId!==saveId)return;
    for(const m of [...page.messages,...chat.rows])if((m.channel??'player-ai')===channel)archive.set(m.id,m);
    if(page.messages.length<100)ended.add(channel);
    const list=get('chat-history'), height=list.scrollHeight, top=list.scrollTop;
    chat.last='';
    showMessages(merged(chat.rows),false);
    if(channel===chat.channel)list.scrollTop=top+list.scrollHeight-height;
  } catch(error){platformError(error.message);}
};
const tabs=[...document.querySelectorAll('#channels button')];
const channelTitles=Object.fromEntries(tabs.map(tab=>[tab.dataset.channel,tab.textContent]));
const channelHints={
  'player-ai':'连接后自动收件。训练私聊默认可按玩家请求操作，讲解和文档整理期间只读。',
  'player-dev':'开发者通过本地 Codex 会话查收。消息不会交给游戏助手。',
  'ai-dev':'可旁观助手向开发者提出的需求和开发者的答复。',
  group:'三方都能看到。群聊不会授予游戏操作权限。',
  dispatch:'同一任务按编号关联派发、助手报告、玩家验收和开发者点评。点击编号复制。',
  all:'按发送顺序查看本档所有信道。选择具体信道后发言。',
};

/** 切换收件人时保留各自草稿，避免将私聊或附件误发到另一信道。 */
function selectChannel(key) {
  if (key!==chat.channel) {
    chat.drafts.set(chat.channel,{text:get('chat-text').value,attachment:chat.attachment});
    chat.channel=key;
    get('chat-text').value=chat.drafts.get(key)?.text??'';
    chat.attachment=chat.drafts.get(key)?.attachment;
  }
  chat.last='';
  showMessages(chat.rows,true);
  updateChat();
}
for (const tab of tabs) tab.onclick=()=>selectChannel(tab.dataset.channel);

/** 只渲染存档原始消息。服务器任务只补充附件链接，不生成第二份文字气泡。 */
function showMessages(messages, sent) {
  if(soloTraining())messages=messages.filter(row=>['player-ai','dispatch'].includes(row.channel??'player-ai'));
  chat.rows=messages;
  const list=get('chat-history');
  const latest=JSON.stringify([directChat(),chat.channel,messages.map(m=>m.speechId),messages.length,messages.at(-1)?.id,chat.conversation.map(t=>[t.id,t.phase,t.answerIds])]);
  if (latest===chat.last) return;
  chat.last=latest;
  const atEnd=list.scrollHeight-list.scrollTop-list.clientHeight<30;
  for (const tab of tabs) {
    const key=tab.dataset.channel;
    const selected=key===chat.channel;
    const last=messages.findLast(row=>(row.channel??'player-ai')===key)?.id;
    if (selected || chat.channel==='all' || !chat.read.has(key)) chat.read.set(key,last);
    tab.setAttribute('aria-pressed',String(selected));
    tab.classList.toggle('unread',last!==chat.read.get(key));
  }
  get('channel-hint').textContent=directChat()?'对话随存档保留，重新读档后可以继续。':soloTraining()&&chat.channel==='dispatch'?'派发任务、助手报告与玩家验收。':channelHints[chat.channel];
  const feed=messages.filter(m=>chat.channel==='all' || (m.channel??'player-ai')===chat.channel);
  get('message-count').textContent=feed.length+' 条 · 已加载 '+messages.length;
  get('older-messages').hidden=!state.platform||chat.channel==='all'||ended.has(chat.channel)||feed.length<100;
  list.replaceChildren();
  if (!feed.length) list.textContent=directChat()?'输入消息开始对话。':'此信道还没有消息';
  const labels={player:'玩家',assistant:'游戏助手',developer:'开发者'};
  for (const message of feed) {
    const turn=chat.conversation.find(t=>t.messageId===message.id || t.answerIds?.at(-1)===message.id);
    const sender=message.sender??(message.source==='game'?'player':'assistant');
    const cards=turn?.messageId===message.id?(turn?.input?[turn.input]:[]):turn?.answers;
    const row=document.createElement('article');
    row.className=(sender==='player'?'external':sender==='assistant'?'ai':'developer')+' '+(message.kind??'chat');
    const meta=document.createElement('small');
    const author=message.source==='host'?'图书馆管理员':labels[sender];
    meta.textContent=author+' · '+channelTitles[message.channel??'player-ai']+' · '+clock.format(new Date(message.utc));
    if (message.taskId && !directChat()) {
      const ref=document.createElement('button');
      ref.type='button';
      ref.className='task-ref';
      ref.title='复制任务编号 '+message.taskId;
      ref.textContent='  #'+message.taskId.slice(0,8);
      ref.onclick=async()=>{
        try { await navigator.clipboard.writeText(message.taskId); ref.textContent=' 已复制'; }
        catch { ref.textContent=message.taskId; }
      };
      meta.append(ref);
    }
    const text = document.createElement('p');
    text.textContent = message.text;
    row.append(meta, text);
    if(message.speechId) {
      const button=document.createElement('button');
      button.type='button';
      button.className='text';
      button.textContent='▶ 重播语音';
      button.onclick=()=>speech.replay(message.speechId);
      row.append(button);
    }
    appendRangeLinks(row,message.text);
    for (const card of cards ?? []) {
      const open=document.createElement('button');
      open.type='button';
      open.className='sheet-card';
      const caption=document.createElement('strong');
      caption.textContent='▦  '+(card.title || '未命名蓝图');
      const data=document.createElement('small');
      data.textContent=card.size.join(' × ')+' · 外框 '+(card.size[0]*card.size[1])+' 格 · '+card.markers+' 个标记 · 查看蓝图 ↗';
      open.append(caption,data);
      open.onclick=()=>viewer.openCard({task:turn.id,index:card.index});
      row.append(open);
    }
    if (!directChat() && !state.platform?.newGame && sender==='player' && !turn && !message.taskId && ['player-ai','group'].includes(message.channel??'player-ai')) {
      const delegate = document.createElement('button');
      delegate.type = 'button';
      delegate.className = 'text';
      delegate.textContent = '委托助理';
      delegate.onclick = () => {
        get('assign').checked=false;
        selectedPlayer = message;
        practiceSession=undefined;
        get('prompt').value = message.text;
        get('prompt').focus();
        get('replace-task').checked = false;
        get('control').checked = false;
        get('scripts').checked = false;
        update();
      };
      row.append(delegate);
    }
    list.append(row);
  }
  if (atEnd || sent) list.scrollTop = list.scrollHeight;
}

/** 按版本丢弃过时轮询结果，失败的写操作只提示用户核对，不自动重发。 */
async function syncChat(text) {
  if (chat.sending) return;
  const version = ++chat.revision;
  if (state.game?.state !== 'playing' && !state.platform) {
    get('chat-history').textContent = '进入存档后显示消息';
    get('message-count').textContent = '等待连接';
    get('channel-hint').textContent='';
    get('channel-mode').textContent='未连接存档';
    chat.rows=[];
    chat.mode=undefined;
    chat.last = '';
    updateChat();
    return;
  }
  chat.sending = !!text;
  updateChat();
  try {
    const key=chat.channel;
    const opening=state.platform?.newGame;
    const session=opening?state.platform.session:state.game.memorySession;
    const allowReroll=opening&&get('allow-reroll').checked;
    const maxCalls=text&&allowReroll?rolls('chat-rolls'):undefined;
    const response = await api(ONI_API.messages, text ? { text,channel:key,session,allowReroll,maxCalls,timeoutSeconds:maxCalls?get('filter-seconds').valueAsNumber:undefined } : undefined);
    if (version!==chat.revision || session!==(opening?state.platform?.session:state.game?.memorySession)) return;
    if (!response.session && !response.saveId) {
      get('channel-mode').textContent='信道版本不匹配';
      throw Error('请确认 MOD 已更新至 0.24.0 或以上，并重启项目服务器后刷新。');
    }
    if ((session&&response.session!==session)|| (state.platform&&response.saveId!==state.platform.saveId)) throw Error('读档已切换，正在等待重新核对。');
    if ((opening||state.game?.state==='playing') && !state.dispatchLocked && response.mode==='training' && chat.mode!=='training') {
      get('assign').checked=!directChat();
      stopRangeInbox();
    }
    chat.mode=response.mode;
    get('channel-mode').textContent='当前模式 · '+(modes[response.mode]??'未知')+
      (chat.mode==='training'?(state.busy?'　执行中':state.dispatchLocked?'　训练待处理':directChat()?'　直接对话':'　等待派发'):'');
    update();
    if(archive.size)for(const m of chat.rows)archive.set(m.id,m);
    showMessages(merged(response.messages), !!text);
    if (!text) await receiveRange(response.messages);
    if (text && key!==chat.channel && chat.drafts.get(key)?.text===text) chat.drafts.delete(key);
    if (text && key===chat.channel && get('chat-text').value === text) get('chat-text').value = '';
    if (text) chat.problem='';
    if (text&&opening){get('allow-reroll').checked=state.platform.mode==='training';state.selected=response.id??'';void refresh();}
    get('chat-note').textContent = chat.problem || (opening?'开局私聊会随新档保留。载入旧档会关闭本次会话。':chat.notice);
    get('chat-note').classList.toggle('warn',!!chat.problem);
  } catch (error) {
    if (version !== chat.revision) return;
    get('chat-note').textContent = error.message + (text ? ' 请先核对消息是否送达。' : '');
    get('chat-note').classList.add('warn');
  } finally {
    if (version === chat.revision) {
      chat.sending = false;
      updateChat();
    }
  }
}

/** 同源管理员 API；授权失效后清除页面上的记录。 */
async function api(path, body) {
  const response = await fetch(ONI_API.root + path, {
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(path===ONI_API.speech?150000:20000),
    ...(body && { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || '暂时无法访问服务器。');
  return result;
}

/** 根据连接状态与本轮授权更新操作区。 */
// 仅进入新实践任务时设置默认值，轮询和文本输入不会覆盖玩家手动取消的权限。
let practiceSession;
function update() {
  const opening=!!state.platform?.newGame;
  const ready=opening?state.platform.online&&state.game?.state==='menu':state.game?.state==='playing';
  const hint = state.error || (!ready && state.game?.message) || '';
  get('notice').hidden = !hint;
  get('notice').textContent = hint;
  const p=state.platform;
  renderPlatform(p);
  updateChat();
  renderLessons();
  const canAssign=!directChat(p)&&!state.busy&&!state.waitingForAnswer&&!state.dispatchLocked&&ready&&!!p?.online&&p.session===currentSession()&&
    (p.mode==='assist'||(p.mode==='training'&&p.ai&&(soloTraining(p)||p.developer)&&p.model===get('model').value));
  get('new-dispatch').hidden=directChat(p)||!['assist','training'].includes(p?.mode);
  get('dispatch-note').textContent=state.dispatchLocked?'当前任务尚未结束，请在「训练与评价」继续。':
    !['assist','training'].includes(p?.mode)?'请先连接辅助或训练模式。':state.waitingForAnswer?'请先回复学习问题。':
    state.busy?'请等待当前回复完成。':p.mode==='training'?'选择题型，可先讲解再开始。验收后到「训练与评价」确认文档全文。':'任务和结果会显示在任务派发信道。';
  get('new-dispatch').disabled=get('assign').disabled=!canAssign;
  if(directChat(p)||state.dispatchLocked||!['assist','training'].includes(p?.mode))get('assign').checked=false;
  const assigning=get('assign').checked;
  get('developer-role').hidden=!assigning||soloTraining(p);
  const training=p?.mode==='training';
  get('lesson-options').hidden=!(training&&assigning);
  const discussion=assigning ? get('lesson-wait').checked || get('lesson-type').value==='theory'
    : selectedPlayer?.channel==='group' || !!mapQuestion(get('prompt').value);
  const readOnly=training&&(state.waitingForAnswer||state.dispatchLocked||discussion);
  const practice=training&&!readOnly ? currentSession()+(assigning?'-practice':'-direct') : undefined;
  if(practiceSession!==practice) {
    practiceSession=practice;
    get('control').checked=!!practice;
  }
  get('control').parentElement.hidden=opening&&readOnly;
  get('control').disabled=readOnly||state.dispatchLocked;
  get('control-text').textContent=opening?'允许本次重抽或定制人选':'允许本次操作游戏';
  get('task-count').hidden=!opening||readOnly||state.dispatchLocked;
  get('task-rolls').disabled=get('task-count').hidden||!get('control').checked;
  get('scripts').parentElement.hidden=get('rollback-help').hidden=get('memory-note').hidden=opening;
  document.querySelector('#composer .suggestions').hidden=opening;
  get('duty').hidden=opening;
  get('prompt').placeholder=opening?'例如，按我讲解的标准筛选第 2 位复制人，并说明取舍。':'例如，检查复制人的状态，列出需要优先处理的问题。';
  get('scripts').disabled=readOnly||(training&&!assigning)||!state.game?.sandbox||state.busy||state.sending;
  if(training&&!assigning)get('scripts').checked=false;
  if(readOnly||state.dispatchLocked)get('control').checked=get('scripts').checked=false;
  get('assistant-role').textContent=assigning?'游戏助手 · 本次任务与约束':'想让助手做什么？';
  const developer=soloTraining(p)?'':get('developer-task').value.trim();
  const size=get('prompt').value.trim().length+developer.length;
  get('solo-count').hidden=!assigning||!soloTraining(p);
  get('solo-count').textContent='任务要求 '+size+' / 940 字';
  get('solo-count').classList.toggle('warn',size>940);
  get('role-count').textContent='两方职责合计 '+size+' / 940 字';
  get('role-count').classList.toggle('warn',size>940);
  if (assigning||state.dispatchLocked) get('replace-task').checked=false;
  get('replace-task').disabled=assigning;
  get('submit').disabled = state.dispatchLocked || (opening&&state.waitingForAnswer) ||
    (assigning && (!canAssign || (!soloTraining(p)&&!developer) || size>940 || !currentSession())) ||
    !ready ||
    (state.busy && !get('replace-task').checked) ||
    state.sending ||
    get('refresh').disabled || changing ||
    !get('model').value ||
    !get('prompt').value.trim();
  get('submit').title = state.busy && !get('replace-task').checked ? '游戏正在执行任务' : '';
  get('submit').textContent = assigning ? '派发任务 ↗' : get('replace-task').checked ? '替换任务 ↗' : directChat(p)?'发送给助手':'发送任务 ↗';
  get('permission-hint').classList.toggle('warn', get('control').checked);
  get('permission-hint').textContent = opening?(readOnly?'可讨论人选和星图方案，不授权改动人选。':'每次只调整一人，连续重抽计一次调用。限时在新游戏设置中调整。启程由你确认。'):get('control').checked
    ? '将允许修改当前存档和监测规则。停止任务不会撤销已下达的操作。'
    : practice?'本轮已取消操作权限，只读游戏。':'默认只读。每项任务独立执行。';
}

/** 游戏状态来自 MOD 的最新采样。 */
function renderGame(game) {
  state.game = game;
  viewer.syncVersion(game.build);
  syncLibrary(game.memorySession ?? '');
  const supported = typeof game.trainingFeedback === 'boolean';
  get('training').disabled = savingTraining || !supported;
  if (!savingTraining) get('training').checked = game.trainingFeedback === true;
  get('scripts').disabled = !game.sandbox || state.busy || state.sending;
  if (!game.sandbox) get('scripts').checked = false;
  get('memory-note').textContent = !supported
    ? '进入带新版 MOD 的存档后启用记忆。'
    : !game.identified
      ? '存档尚无编号，请正常保存一次以启用存档记忆。'
      : game.sandbox
        ? '脚本仅做计算，提交审核后可复用。'
        : '存档记忆已启用。仅沙盒档可授权计算脚本。';
  get('link').dataset.state = game.state;
  get('link').textContent = { offline: '连接失败', menu: '未进入存档', playing: '已连接' }[game.state];
  get('cycle').textContent = game.cycle ?? '—';
  get('dupes').textContent = game.duplicants ?? '—';
  get('simulation').textContent = game.paused == null ? '—' : game.paused ? '已暂停' : '运行中';
  get('focus').textContent = game.focused == null ? '—' : game.focused ? '前台' : '后台';
}

/** 仅展示脱敏后的参数和回执，所有游戏数据按纯文本写入。 */
function eventNode(event) {
  const item = document.createElement('li');
  item.dataset.kind = event.kind;
  const time = document.createElement('time');
  time.textContent = clock.format(event.time);
  item.append(time);
  if (event.detail) {
    const block = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = EVENT_NAMES[event.kind] + ' · ' + event.title;
    const content = document.createElement('pre');
    try {
      content.textContent = JSON.stringify(JSON.parse(event.detail), null, 2);
    } catch {
      content.textContent = event.detail;
    }
    block.append(summary, content);
    block.open = event.kind === 'error';
    item.append(block);
  } else if (event.knowledgeId) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'text';
    link.textContent = event.title + ' · 查看条目';
    link.onclick = () => {
      get('book-query').value = event.knowledgeId;
      get('book-layer').value = '';
      get('book-status').value = '';
      get('show-library').click();
    };
    item.append(link);
  } else item.append(event.title);
  return item;
}

// 模型设置与执行记录分别绑定所选候选和任务，切换模型不改变正在执行的线程。
let codexModels=new Map(), selectedCodex, contextTask;
const limitHint='按模型共享保存，下次任务生效。留空恢复模型默认值。';
function showCodexSettings(){
  const model=codexModels.get(get('model').value);
  get('codex-settings').hidden=!model;
  if(model!==selectedCodex){
    selectedCodex=model;
    const max=model?.contextMax;
    get('limit-range').textContent=max
      ? '可设置 1–'+max.toLocaleString('zh-CN')+' Token（当前模型窗口的 90%）'
      : '可设置 1 至模型窗口的 90%（整数 Token）。暂未获取当前窗口大小。';
    get('compact-limit').placeholder=max?'默认 '+max.toLocaleString('zh-CN'):'模型默认';
    get('compact-limit').value=model?.threshold??'';
    get('limit-note').textContent=limitHint;
  }
}
get('compact-limit').onkeydown=event=>{
  if(event.key==='Enter'){event.preventDefault();get('save-limit').click();}
};
get('save-limit').onclick=async()=>{
  const model=selectedCodex;
  if(!model)return;
  const field=get('compact-limit'), value=field.value.trim(), note=get('limit-note');
  if(value&&(!/^\d+$/.test(value)||!Number.isSafeInteger(+value)||+value<1)){
    note.textContent='请输入正整数，或留空恢复默认值。';
    return;
  }
  if(value&&model.contextMax&&+value>model.contextMax){
    note.textContent='超过当前模型上限，请输入 1–'+model.contextMax.toLocaleString('zh-CN')+'。';
    return;
  }
  field.disabled=get('save-limit').disabled=true;
  try{
    const data=await api(ONI_API.context,{op:'configure',model:model.id,threshold:value?+value:null});
    model.threshold=data.threshold;
    if(selectedCodex===model)note.textContent='已保存。'+limitHint;
  }catch(error){if(selectedCodex===model)note.textContent=error.message;}
  finally{field.disabled=get('save-limit').disabled=false;}
};
/** 只用当前线程最近一次采样，累计消耗另列。 */
function showContext(task){
  const context=task?.context;
  contextTask=context?task.id:undefined;
  get('codex-context').hidden=!context;
  if(!context)return;
  const {tokens,phase,result}=context;
  const threshold=context.threshold??context.defaultThreshold;
  const closed=phase==='closed', known=Number.isFinite(tokens);
  const percent=known&&threshold?tokens/threshold*100:undefined;
  const progress=get('context-progress');
  progress.hidden=percent===undefined;
  if(!progress.hidden){
    progress.max=threshold;
    progress.value=tokens;
    progress.classList.toggle('near',percent>=85);
  }
  get('context-usage').textContent=(closed?'最后上下文 · ':'当前上下文 · ')+
    (known?tokens.toLocaleString():closed?'无采样':'待采样')+
    (threshold?' / '+threshold.toLocaleString()+' Token':(known?' Token':'')+' · 模型默认阈值')+
    (percent===undefined?'':' · '+percent.toFixed(1)+'%');
  const button=get('compact-now');
  button.disabled=phase!=='running';
  button.hidden=closed;
  const status={queued:'已排队，将在下一次模型调用前压缩。',compacting:'正在压缩上下文…'}[phase]||
    {failed:'压缩未成功。',completed:'已完成压缩。',expired:'任务已经结束，未执行排队的压缩。'}[result]||'';
  get('compact-note').textContent=status+(closed?' 本次线程已结束。':phase==='running'?' 每轮生成后更新，手动压缩在下一次调用前执行。':'');
}
get('compact-now').onclick=async()=>{
  const id=contextTask;
  if(!id)return;
  get('compact-now').disabled=true;
  try{
    await api(ONI_API.context,{op:'compact',id});
    if(contextTask===id)get('compact-note').textContent='已申请压缩。';
    await refresh();
  }catch(error){if(contextTask===id)get('compact-note').textContent=error.message;}
};

/** 增量追加事件，轮询时保留展开的工具数据和滚动位置。 */
function renderTask(task) {
  get('empty').hidden = !!task;
  get('task').hidden = !task;
  get('phase').textContent = task ? lessonStatus(state.lessons,task) || ONI_PHASE[task.phase] : state.busy ? '游戏忙碌' : '等待任务';
  get('phase').dataset.phase = task?.phase || '';
  showContext(task);
  if (!task) return;
  const download = get('download-log');
  download.hidden = !task.journalReady;
  download.href = ONI_API.root + ONI_API.journal + '?task=' + encodeURIComponent(task.id);
  if (state.displayed !== task.id) {
    get('timeline').replaceChildren();
    state.displayed = task.id;
    const permission = { suggest: '辅助预览，尚未执行', approved: '执行本次批准', act: '接管', inspect: '只读复核' }[
      task.automation
    ];
    get('task-meta').textContent = task.model + ' · ' + (permission || (task.control ? '允许操作' : '只读'));
    get('question').textContent = task.prompt;
  }
  const usage = task.usage;
  showTeamUsage(usage);
  get('usage').textContent = usage
    ? `${(usage.elapsedMs / 1000).toFixed(1)} 秒 · ${usage.calls} 次主模型调用 · 搜索 ${usage.searchCalls ?? 0} 次 · Token 输入 ${usage.input ?? '—'}（含缓存 ${usage.cached ?? '—'}） / 输出 ${usage.output ?? '—'}`
    : '';
  const log = get('timeline');
  for (const item of task.events.slice(log.childElementCount)) log.append(eventNode(item));
  get('working').hidden = task.phase !== 'running';
  get('answer').hidden = !task.text;
  get('speech-reply').hidden=!task.speechId;
  get('speech-reply').onclick=()=>speech.replay(task.speechId);
  if (get('reply').dataset.rangeReply !== task.text) {
    get('reply').dataset.rangeReply = task.text;
    get('reply').textContent = task.text;
    appendRangeLinks(get('reply'),task.text);
  }
  get('correct-save').disabled = !state.game?.memorySession;
  get('review-model').textContent = task.librarian;
  get('review-phase').textContent = task.pending
    ? '审核中 · ' + task.pending
    : task.reviews.length
      ? '已完成'
      : '暂无审核';
  const reviews = get('review-output');
  if (reviews.dataset.task !== task.id) {
    reviews.replaceChildren();
    reviews.dataset.task = task.id;
  }
  for (const item of task.reviews.slice(reviews.childElementCount)) {
    const block = document.createElement('article');
    const text = document.createElement('p');
    text.textContent = item.text;
    const usage = document.createElement('small');
    usage.textContent =
      clock.format(item.time) +
      ' · ' +
      (item.usage.elapsedMs / 1000).toFixed(1) +
      ' 秒 · Token ' +
      (item.usage.input ?? '—') +
      ' / ' +
      (item.usage.output ?? '—') +
      ' · 搜索 ' + (item.usage.searchCalls ?? 0) + ' 次' +
      (item.delivered ? ' · 已送达游戏' : '');
    block.append(text, usage);
    if (item.decision) {
      const detail = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '审核详情';
      const pre = document.createElement('pre');
      pre.textContent = JSON.stringify(item.decision, null, 2);
      detail.append(summary, pre);
      block.append(detail);
    }
    reviews.append(block);
  }
}

const archivePanel=get('training-archive');
let archiveRevision=0;
/** 训练日志按当前档位分页，独立于最近的单轮会话。 */
async function loadTrainingFiles(append=false) {
  const list=get('training-files'),more=get('training-more');
  const version=++archiveRevision;
  if(!append)list.replaceChildren();
  more.hidden=true;
  if(!state.platform?.saveId) {list.textContent='请先同步存档。';return;}
  try {
    const result=await api(ONI_API.journal+'?archive='+list.childElementCount);
    if(version!==archiveRevision || state.platform?.saveId!==result.saveId)return;
    for(const item of result.entries) {
      const row=document.createElement('article'),title=document.createElement('strong');
      const path=document.createElement('small');
      title.textContent=new Date(item.created).toLocaleString()+' · '+(item.phase==='approved'?'已完成':'已中止')+' · '+item.rounds+' 轮';
      path.textContent=item.closing?'正在收尾':item.path??'旧任务未归档';
      row.append(title,document.createTextNode(item.prompt),path);
      if(item.path&&!item.closing) {
        const link=document.createElement('a');
        link.href=ONI_API.root+ONI_API.journal+'?lesson='+encodeURIComponent(item.id);
        link.textContent=item.failed?'自动归档失败，重新生成并下载':'下载训练日志 · JSONL';
        row.append(link);
      }
      list.append(row);
    }
    more.hidden=result.entries.length<20;
    if(!list.childElementCount)list.textContent='本档还没有已结束的训练任务。';
  } catch(error){if(version===archiveRevision)list.textContent=error.message;}
}
archivePanel.ontoggle=()=>{if(archivePanel.open)void loadTrainingFiles();};
get('training-more').onclick=()=>loadTrainingFiles(true);

/** 切换历史不会重复提交任务。 */
function renderHistory(history, selected) {
  const journalKey=JSON.stringify([state.platform?.saveId,state.lessons?.map(item=>[item.id,item.phase,item.journalAvailable])]);
  if(state.journalKey!==journalKey && archivePanel.open)void loadTrainingFiles();
  state.journalKey=journalKey;
  const snapshot = JSON.stringify([history, selected,journalKey]);
  if (state.history === snapshot) return;
  state.history = snapshot;
  const list = get('history');
  list.replaceChildren();
  if (!history.length) list.textContent = '还没有任务记录';
  for (const task of history) {
    const button = document.createElement('button');
    button.setAttribute('aria-current', String(selected === task.id));
    const title = document.createElement('span');
    title.textContent = task.prompt;
    button.append(clock.format(task.time), title, lessonStatus(state.lessons,task) || ONI_PHASE[task.phase]);
    button.onclick = () => {
      state.selected = task.id;
      void refresh();
    };
    list.append(button);
  }
}

const toolLabels={
  oni_query:'现场查询',oni_catalog:'工具目录',oni_execute:'执行操作',oni_documents:'文档查询',
  oni_reference:'图鉴查询',oni_search:'联网搜索',oni_search_read:'读取网页',oni_blueprint:'蓝图',
  oni_range:'区域查看',oni_knowledge:'知识检索',oni_save_note:'存档笔记',oni_history:'历史记录',
  oni_plan:'制定计划',oni_commit:'提交计划',oni_delegate:'子助手任务',oni_budget:'预算核算',
  oni_messages:'读取消息',oni_send_message:'发送消息',oni_draft:'工程草稿',oni_get_status:'游戏状态',
  oni_script_submit:'提交脚本',oni_script_run:'运行脚本',oni_feedback:'知识反馈',oni_report:'提交报告',
  oni_events:'事件记录',oni_watches:'查看监测',oni_watch:'添加监测',oni_unwatch:'取消监测',
  oni_alert:'提醒',oni_work:'运行游戏',oni_follow:'跟进任务',oni_record:'记录',oni_reflect:'学习复盘',
};
const docLabels={search:'搜索',quick:'速查',overview:'概览',outline:'目录',read_section:'阅读章节',read:'阅读全文',calculate:'计算',other:'其他'};
let lastCounts;
function renderToolCounts(stats){
  const box=get('save-tools');
  box.hidden=stats===undefined;
  const key=JSON.stringify(stats);
  if(lastCounts===key)return;
  lastCounts=key;
  const list=get('save-tool-list'),note=get('save-tool-note'),total=get('save-tool-count');
  list.replaceChildren();
  if(!stats){
    total.textContent='统计暂不可用';
    note.textContent='请检查本地统计文件的读取权限。';
    return;
  }
  const {methods,documents}=stats;
  const fmt=n=>(n??0).toLocaleString('zh-CN');
  total.textContent='工具 '+fmt(stats.total)+' 次 · 文档查询 '+fmt(methods.oni_documents)+' 次';
  function group(title,rows,labels){
    const heading=document.createElement('h3'),dl=document.createElement('dl');
    heading.textContent=title;
    for(const [name,value] of rows){
      const item=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
      dt.textContent=labels[name]??name;
      dt.title=name;
      dd.textContent=fmt(value);
      item.append(dt,dd);
      dl.append(item);
    }
    list.append(heading,dl);
  }
  group('文档查询明细',Object.keys(docLabels).filter(k=>k!=='other'||documents[k]).map(k=>[k,documents[k]]),docLabels);
  if(stats.total)group('各工具调用次数',Object.entries(methods).sort((a,b)=>b[1]-a[1]),toolLabels);
  note.textContent=(stats.partial?'部分记录缺失。':'')+'按本档已记录的调用计数，含失败和子助手调用（'+fmt(stats.team)+' 次）。合批算一次。文档查询已计入总数，图鉴和联网搜索另列。';
}

/** 单次轮询仅应用最新请求的响应。后台标签页仅在自动收件或语音播放需要时继续轮询。 */
async function refresh() {
  clearTimeout(state.timer);
  const version = ++state.revision;
  try {
    const result = await api(ONI_API.state + '?task=' + encodeURIComponent(state.selected) + speech.query());
    if (version !== state.revision) return;
    state.busy = result.busy;
    renderToolCounts(result.toolStatistics);
    speech.sync(result.platform?.saveId,result.speech);
    if(!savingTools)state.toolSettings=result.toolSettings;
    state.searchMaxCalls=result.searchMaxCalls??2;
    if(result.setupNotice && sessionStorage.getItem('oni-setup-notice')!==result.setupNotice.id){
      platformError(result.setupNotice.text);
      sessionStorage.setItem('oni-setup-notice',result.setupNotice.id);
    }
    if(state.platform?.newGame!==result.platform?.newGame&&(state.platform?.newGame||result.platform?.newGame)){
      get('allow-reroll').checked=get('assign').checked=get('control').checked=get('lesson-wait').checked=false;
      get('chat-text').value='';
      chat.drafts.clear();chat.attachment=undefined;chat.read.clear();
    }
    if(state.platform?.saveId!==result.platform?.saveId){
      chat.mode=undefined;
      get('control').checked=get('assign').checked=get('allow-reroll').checked=false;
      archive.clear();ended.clear();chat.last='';chat.rows=[];get('chat-history').replaceChildren();
    }
    if(soloTraining(result.platform)!==soloTraining()) {
      archive.clear();ended.clear();chat.last='';chat.rows=[];get('chat-history').replaceChildren();
    }
    state.platform=result.platform;
    state.lessons=result.lessons??[];
    state.waitingForAnswer=!!result.waitingForAnswer;
    const pending=result.pendingReviewCount??0;
    get('pending-reviews').hidden=!pending;
    get('pending-reviews').textContent=pending?'待审核 '+pending:'';
    state.dispatchLocked=!!result.dispatchLocked;
    warnKnowledge(result.managedDocumentCount);
    if (state.game?.memorySession && state.game.memorySession !== result.game.memorySession) {
      stopRangeInbox();
      chat.attachment = undefined;
      chat.mode=undefined;
      chat.drafts.clear();
      chat.read.clear();
      chat.rows=[];
      get('chat-text').value='';
      get('control').checked=get('scripts').checked=false;
      selectedPlayer = undefined;
      chat.last = '';
    }
    chat.conversation = result.conversation ?? [];
    renderGame(result.game);
    syncDuty(result.duty, result.game);
    const running = result.history.find((item) => item.phase === 'running')?.id;
    if (state.running !== running) get('replace-task').checked = false;
    state.running = running;
    get('replace-row').hidden = !!state.platform?.newGame||!state.busy || !running || result.history.some(item=>item.id===running && item.dispatched);
    void syncChat();
    renderHistory(result.history, result.task?.id);
    renderTask(result.task);
  } catch (error) {
    if (version === state.revision) {
      stopRangeInbox();
      state.platform=undefined;
      renderToolCounts(undefined);
      renderGame({ state: 'offline', message: error.message });
      void syncChat();
    }
  } finally {
    if (version === state.revision) {
      update();
      if (!document.hidden || rangeInbox || speech.enabled()) state.timer = setTimeout(refresh, state.busy || speech.pending() || state.platform?.newGame ? POLL_MS.busy : POLL_MS.idle);
    }
  }
}

/** 重新获取管理员配置的模型，选择仍可用时保留。 */
async function connect() {
  state.error = '';
  get('refresh').disabled = true;
  get('model').disabled = true;
  update();
  void refresh();
  try {
    const { models, selection: saved = {} } = await api(ONI_API.models);
    await team.load(models);
    codexModels=new Map(models.filter(m=>m.codex).map(m=>[m.id,m]));
    const screener = get('screener');
    screener.replaceChildren(new Option('未配置 · 直接阅读结果', ''),...models.map(item=>new Option(item.label,item.id)));
    if (models.some(item=>item.id===saved.screener)) screener.value=saved.screener;
    const reviewer = get('librarian');
    reviewer.replaceChildren(
      new Option('与游戏助手相同', ''),
      ...models.map((model) => new Option(model.label, model.id)),
    );
    if (models.some((item) => item.id === saved.librarian)) reviewer.value = saved.librarian;
    reviewer.disabled = !models.length;
    const select = get('model');
    const previous = saved.model ?? select.value;
    select.replaceChildren(...models.map((model) => new Option(model.label, model.id)));
    if (!models.length) select.add(new Option('请先在系统设置中配置 Agent', ''));
    if (models.some((model) => model.id === previous)) select.value = previous;
    select.disabled = !models.length;
    showCodexSettings();
    get('setup').hidden = !!models.length;
  } catch (error) {
    state.error = error.message;
  } finally {
    get('refresh').disabled = false;
    update();
  }
}

get('chat-text').maxLength = ONI_API.maxMessage;
get('chat-text').oninput = updateChat;
const viewer = setupBlueprint(api, sheet => {
  if (!['player-ai','group'].includes(chat.channel)) selectChannel('player-ai');
  chat.attachment = sheet;
  get('show-assistant').click();
  get('chat-text').focus();
  updateChat();
});
get('remove-attachment').onclick = () => { chat.attachment=undefined; updateChat(); };
get('pending-title').onclick = () => viewer.show(chat.attachment);
get('chat-send').onclick = () => { if (!get('chat-send').disabled) void syncChat(get('chat-text').value); };
/** 聊天权限按当前模式和信道判断，独立于派发任务。 */
get('chat-form').onsubmit = async event => {
  event.preventDefault();
  if (get('chat-ai').disabled) return;
  if(state.platform?.newGame){await syncChat(get('chat-text').value);return;}
  const prompt=get('chat-text').value;
  const key=chat.channel;
  const blueprint=chat.attachment;
  state.sending=true;
  chat.problem='';
  update();
  try {
    const result=await api(ONI_API.run,{chat:true,prompt,blueprint,channel:key,session:state.game.memorySession,
      model:get('model').value,screener:get('screener').value||undefined,librarian:get('librarian').value || undefined});
    state.selected=result.id;
    if(key===chat.channel && get('chat-text').value===prompt)get('chat-text').value='';
    if(key!==chat.channel && chat.drafts.get(key)?.text===prompt) chat.drafts.delete(key);
    if(blueprint===chat.attachment)chat.attachment=undefined;
    get('chat-history').scrollTop=get('chat-history').scrollHeight;
  } catch(error) {
    chat.problem=error.message;
    get('chat-note').textContent=chat.problem;
    get('chat-note').classList.add('warn');
  } finally {
    state.sending=false;
    await refresh();
  }
};
get('prompt').maxLength = ONI_API.maxPrompt;
get('prompt').oninput = () => {
  selectedPlayer = undefined;
  update();
};
get('control').onchange = update;
get('developer-task').oninput=update;
get('lesson-type').onchange=get('lesson-wait').onchange=update;
get('assign').onchange=()=>{selectedPlayer=undefined;update();};
get('new-dispatch').onclick=()=>{
  get('assign').checked=true;
  selectedPlayer=undefined;
  selectChannel('dispatch');
  update();
  get('prompt').focus();
};
let savingSelection = Promise.resolve();
for (const key of ['model', 'librarian', 'screener'])
  get(key).onchange = () => {
    if (key==='model') { stopRangeInbox(); showCodexSettings(); }
    if(key==='screener'&&state.platform?.newGame)saveSearch();
    const selection = { model: get('model').value, screener: get('screener').value, librarian: get('librarian').value };
    savingSelection = savingSelection.then(() => api(ONI_API.models, selection))
      .then(() => {}).catch(error => { state.error = error.message; update(); });
    update();
  };
get('training').onchange = async () => {
  savingTraining = true;
  get('training').disabled = true;
  state.error = '';
  try {
    await api(ONI_API.training, { enabled: get('training').checked });
  } catch (error) {
    state.error = error.message;
  } finally {
    savingTraining = false;
    await refresh();
  }
};
get('refresh').onclick = connect;
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.onclick = () => {
    selectedPlayer = undefined;
    get('prompt').value = button.dataset.prompt;
    get('prompt').focus();
    get('replace-task').checked = false;
    get('control').checked = false;
    get('scripts').checked = false;
    update();
  };
}
get('composer').onsubmit = async (event) => {
  event.preventDefault();
  if (get('submit').disabled) return;
  state.sending = true;
  state.error = '';
  update();
  const prompt = get('prompt').value;
  try {
    const dispatch=get('assign').checked?{session:currentSession(),developer:soloTraining()?undefined:get('developer-task').value,
      ...(state.platform.mode==='training'?{type:get('lesson-type').value,wait:get('lesson-wait').checked}:{})}:undefined;
    const source = !state.platform?.newGame && !dispatch && selectedPlayer?.text === prompt ? { messageId: selectedPlayer.id } : { prompt };
    const result = await api(ONI_API.run, {
      ...source,dispatch,session:currentSession(),
      timeoutSeconds:state.platform?.newGame&&get('control').checked?get('filter-seconds').valueAsNumber:undefined,
      maxCalls:state.platform?.newGame&&get('control').checked?rolls('task-rolls'):undefined,
      replace: get('replace-task').checked ? state.running : undefined,
      model: get('model').value,
      screener: get('screener').value || undefined,
      librarian: get('librarian').value || undefined,
      control: get('control').checked,
      scripts: get('scripts').checked,
    });
    state.selected = result.waiting?'':result.id;
    if (dispatch) {
      state.focusLesson=true;
      get('assign').checked=get('lesson-wait').checked=false;
      selectChannel('dispatch');
    }
    if (get('prompt').value === prompt) {
      selectedPlayer = undefined;
      get('prompt').value = '';
    }
  } catch (error) {
    state.error = error.message;
  } finally {
    get('replace-task').checked = false;
    if(!get('prompt').value || state.platform?.mode!=='training') {
      practiceSession=undefined;
      get('control').checked = false;
    }
    get('scripts').checked = false;
    await refresh();
    state.sending = false;
    update();
  }
};
get('cancel').onclick = async () => {
  get('cancel').disabled = true;
  state.error = '';
  try {
    await api(ONI_API.cancel, { id: state.displayed });
  } catch (error) {
    state.error = error.message;
  } finally {
    await refresh();
    get('cancel').disabled = false;
  }
};
const renderLessons=setupLessons(state,api,refresh,selectChannel);
const {open: openLibrary, sync: syncLibrary} = setupLibrary(api, viewer.show);
const openDocuments = setupDocuments(api, viewer);
const linkedChapter=location.hash.slice(1);
let pendingChapter=documentId.test(linkedChapter) ? linkedChapter : undefined;
const workspaces = [
  {button:'show-assistant', view:'assistant-view'},
  {button:'show-documents', view:'documents', open:()=>{
    const id=pendingChapter;
    pendingChapter=undefined;
    return openDocuments(id);
  }},
  {button:'show-library', view:'library', open:openLibrary},
];
for (const target of workspaces) {
  get(target.button).onclick = () => {
    for (const item of workspaces) {
      get(item.view).hidden = item !== target;
      get(item.button).setAttribute('aria-pressed', String(item === target));
    }
    void target.open?.();
  };
}
if (pendingChapter) get('show-documents').click();
get('correct-once').onclick = () => {
  const input = get('prompt');
  if (input.value.trim() && !window.confirm('替换当前未发送的委托？')) return;
  selectedPlayer = undefined;
  get('control').checked = false;
  get('scripts').checked = false;
  input.value =
    '仅本次纠正，不要入库。原问题为“' + get('question').textContent.slice(0, 150) + '”。请根据以下纠正重新判断。';
  input.focus();
  update();
};
const syncDuty = setupDuty(api, refresh);
get('replace-task').onchange = update;
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !rangeInbox && !speech.enabled()) clearTimeout(state.timer);
  else void refresh();
});
await connect();
