import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const LIMIT=1000;
const PHASE={waiting:'等待讲解',running:'执行中',review:'待玩家验收',approved:'已完成',aborted:'已中止'};
const STUDY={queued:'等待开始学习',running:'正在整理文档',draft:'文档待确认',waiting:'等待玩家回复',paused:'学习已暂停',done:'整理已结束'};
const get=id=>document.getElementById(id);

/** 分开显示会话执行结果与训练任务状态。 */
export function lessonStatus(lessons,task) {
  const lesson=lessons?.find(item=>item.id===task.lessonId);
  return lesson && (lesson.runId===task.id ? PHASE[lesson.phase] : '历史轮次');
}

/** 全平台计数不随搜索、存档和条目筛选改变。 */
export function warnKnowledge(count) {
  const el=get('knowledge-warning');
  if(count===null){el.hidden=false;el.textContent='暂时无法统计公共短文，请检查文档索引。';return;}
  el.hidden=!(count>=LIMIT);
  el.textContent=el.hidden?'':'文档库已有 '+count+' 篇公共短文，建议检查重复或过时条目。';
}

/** 保留本任务的评价草稿，切换任务或读档后清空授权。 */
export function setupLessons(state,api,refresh,selectChannel) {
  const choice=get('lesson-id'),text=get('lesson-text'),action=get('lesson-action');
  const control=get('lesson-control'),scripts=get('lesson-scripts'),note=get('lesson-note');
  const buttons=[...document.querySelectorAll('#lesson-actions button')];
  let sending=false,key='',identity='',previewKey='',practiceRound;
  const revision=get('lesson-revision');
  const publish=get('publish-document'),revise=get('revise-document');
  const current=()=>state.lessons?.find(item=>item.id===choice.value);
  function reset() {
    text.value=action.value='';
    control.checked=scripts.checked=false;
    practiceRound=undefined;
    note.textContent='';
  }
  /** 轮询只重绘有变化的选项，防止打断输入。 */
  function render() {
    const lessons=state.lessons??[],p=state.platform;
    const locked=!!state.dispatchLocked;
    get('dispatch-lock').hidden=!locked;
    get('dispatch-lock').textContent=lessons.some(item=>['waiting','review','running'].includes(item.phase))
      ?'请在「训练与评价」继续、通过或中止当前任务。讲解可用殖民地通讯区。':'有其他未结束的训练任务，请由派发者在原存档处理。';
    get('assessment').hidden=!lessons.length;
    const snapshot=JSON.stringify(lessons.map(item=>[item.id,item.phase,item.reflection?.phase]));
    if(snapshot!==key) {
      const previous=choice.value;
      choice.replaceChildren(...lessons.map(item=>new Option((item.reflection?STUDY[item.reflection.phase]:PHASE[item.phase])+' · '+item.prompt.slice(0,45)+' · '+item.id.slice(0,8),item.id)));
      if(lessons.some(item=>item.id===previous) && !state.focusLesson)choice.value=previous;
      state.focusLesson=false;
      key=snapshot;
    }
    const item=current();
    if(identity!==choice.value){identity=choice.value;reset();}
    if(!item)return;
    const solo=p?.mode==='training' && p.developerParticipation===false;
    action.hidden=solo||item.developer==='';
    if(action.hidden)action.value='';
    const log=get('lesson-download');
    log.hidden=!item.journalAvailable;
    log.href=ONI_API.root+ONI_API.journal+'?lesson='+encodeURIComponent(item.id);
    const ref=item.reflection;
    get('learning').hidden=!ref;
    const draft=ref?.phase==='draft' && ref.draft;
    get('lesson-document').hidden=!draft;
    if(!draft)previewKey='';
    else {
      const next=item.id+':'+ref.runId;
      if(previewKey!==next) {
        previewKey=next;
        revision.value='';
        get('lesson-doc-kind').textContent=draft.id?'更新已有文档 · '+draft.id:'新增文档';
        get('lesson-doc-title').textContent=draft.title;
        get('lesson-doc-keywords').textContent='关键字　'+draft.keywords.join(' · ');
        get('lesson-doc-summary').textContent=draft.summary;
        get('lesson-doc-text').textContent=draft.text;
        get('lesson-doc-text').scrollTop=0;
      }
      const ready=p?.online && p.session && p.mode==='training' && !state.busy;
      publish.disabled=sending||!ready||!!revision.value.trim();
      revise.disabled=sending||!ready||!revision.value.trim();
      revision.disabled=sending;
      get('lesson-doc-hint').textContent=!ready?'请回到原档训练模式，等待本轮结束。':
        revision.value.trim()?'意见将随草稿退回，修订后仍需确认。':'确认后将直接写入共享文档库。请核对全文和适用范围。';
    }
    if(ref) {
      get('learning-phase').textContent=STUDY[ref.phase];
      get('learning-summary').textContent=ref.note || (ref.phase==='waiting'?ref.turns.at(-1):ref.phase==='queued'?
        '训练所需参与者在线时自动开始。':'助手正在整理疑问和学习笔记。');
      get('learning-resume').hidden=ref.phase!=='paused';
      get('learning-stop').hidden=['running','done'].includes(ref.phase);
      get('learning-resume').disabled=get('learning-stop').disabled=sending;
    }
    const waiting=item.phase==='waiting',review=item.phase==='review',canRetry=waiting||review;
    const available=p?.online && p.mode==='training' && p.ai && (solo || p.developer) &&
      (p.newGame||p.session===state.game?.memorySession) && p.model===get('model').value;
    get('lesson-status').textContent=(item.type==='theory'?'理论问答':'工程实践')+' · '+PHASE[item.phase];
    get('lesson-result').textContent=[item.prompt,item.result&&'第 '+item.rounds+' 轮\n'+item.result,
      item.feedback&&'最近评价\n'+item.feedback].filter(Boolean).join('\n\n');
    get('lesson-hint').textContent=canRetry && !available?'开始或续做需要原档训练模式、助手及所选参与者在线。':
      waiting?(p?.newGame?'通过助手私聊讲解，准备好后点击「开始答题」或「开始实践」。':'通过通讯区讲解知识或发送蓝图，准备好后点击「开始答题」或「开始实践」。'):
      review?(p?.newGame?'开局续做可直接定制或重抽人选。':'只有验收通过或中止才能结束任务。实践续做默认允许操作，可取消勾选。'):'评价随时可发，不改变任务状态。';
    get('lesson-permissions').hidden=!canRetry||item.type==='theory';
    const round=canRetry&&item.type==='practice' ? item.id+':'+item.rounds : undefined;
    if(practiceRound!==round) {
      practiceRound=round;
      control.checked=!!round;
    }
    scripts.parentElement.hidden=!!p?.newGame;
    control.parentElement.hidden=!!p?.newGame;
    get('retry-count').hidden=!p?.newGame;
    scripts.disabled=!!p?.newGame||!state.game?.sandbox;
    if(scripts.disabled)scripts.checked=false;
    choice.disabled=text.disabled=action.disabled=sending;
    for(const button of buttons) {
      const op=button.dataset.op;
      if(op==='retry')button.textContent=waiting?(item.type==='theory'?'开始答题':'开始实践'):'退回续做';
      button.hidden=op==='approve'?!review:op==='retry'?!canRetry:op==='abort'?!canRetry&&item.phase!=='running':false;
      button.disabled=sending || (op==='retry'&&(!available||state.busy)) ||
        (!text.value.trim() && (action.value==='followup'||(op==='comment'&&!action.value)));
    }
  }
  get('learning-chat').onclick=()=>{
    selectChannel('player-ai');
    get('chat-text').focus();
  };
  /** 只控制学习会话，不能改变已完成的训练结果。 */
  async function manageStudy(op) {
    const item=current();
    if(!item||sending)return;
    sending=true;
    render();
    try {
      const editing=op==='publishDocument'||op==='reviseDocument';
      await api(ONI_API.assessment,{id:item.id,revision:item.revision,op,
        ...(editing?{session:state.platform.session}:{}),...(op==='reviseDocument'?{text:revision.value.trim()}:{})});
      note.textContent=op==='publishDocument'?'已写入文档库。':op==='reviseDocument'?'已退回修订。':'';
    }
    catch(error){note.textContent=error.message;}
    finally {sending=false;await refresh();render();}
  }
  revision.oninput=render;
  revise.onclick=()=>manageStudy('reviseDocument');
  publish.onclick=()=>{
    const draft=current()?.reflection?.draft;
    if(draft && confirm('已核对全文，确认'+(draft.id?'覆盖原文档':'新增文档')+'《'+draft.title+'》并直接入库？'))
      void manageStudy('publishDocument');
  };
  get('learning-resume').onclick=()=>manageStudy('resumeStudy');
  get('learning-stop').onclick=()=>manageStudy('stopStudy');
  choice.onchange=text.oninput=action.onchange=render;
  for(const button of buttons)button.onclick=async()=>{
    const item=current(),op=button.dataset.op;
    if(!item||sending||button.disabled||button.hidden)return;
    sending=true;
    render();
    try {
      const result=await api(ONI_API.assessment,{id:item.id,revision:item.revision,op,text:text.value,
        developerAction:action.value||undefined,...(op==='retry'?{session:state.platform.newGame?state.platform.session:state.game.memorySession,
        timeoutSeconds:state.platform.newGame&&item.type==='practice'?get('filter-seconds').valueAsNumber:undefined,
        maxCalls:state.platform.newGame&&item.type==='practice'?get('retry-rolls').valueAsNumber:undefined,
        control:state.platform.newGame?undefined:control.checked,scripts:scripts.checked,model:get('model').value,librarian:get('librarian').value||undefined}:{})});
      if(op==='retry')state.selected=result.id;
      reset();
      note.textContent=op==='abort'?'任务已中止。已发出的游戏订单保留。':'已提交到任务派发信道。';
      selectChannel('dispatch');
    } catch(error){note.textContent=error.message;}
    finally {sending=false;await refresh();render();}
  };
  return render;
}
