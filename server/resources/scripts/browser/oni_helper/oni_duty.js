import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const get = (id) => document.getElementById(id);
const goalLabels = { ready: '待推进', waiting: '等待核实', stopped: '已停止', done: '已完成' };
const modes = { standby: '待机', assist: '辅助', takeover: '接管游戏', training:'训练' };
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** 值守与目标均使用服务端记录，网页没有替玩家批准、启用接管的能力。 */
export function setupDuty(api, refresh) {
  let session,
    duty,
    editing,
    busy = false,
    rendered = '';
  const toggle = get('toggle-duty');
  const editor = get('goal-editor');
  const priority = get('goal-priority');
  for (let i = 9; i >= 1; i--) priority.add(new Option(i === 9 ? '9 · 高' : i === 1 ? '1 · 低' : String(i), String(i)));
  priority.value = '5';

  function reset() {
    editing = undefined;
    get('goal-text').value = '';
    get('goal-save').textContent = '添加目标';
    get('goal-cancel').hidden = true;
    priority.value = '5';
  }
  function update() {
    toggle.textContent = duty?.enabled ? '停止值守' : '启动值守';
    toggle.disabled = busy || !duty || duty.inUse || (!duty.enabled && (!get('model').value || !session));
    toggle.dataset.active = !!duty?.enabled;
    const locked = busy || !session || !duty || duty.inUse || (duty.enabled && !duty.sameSave);
    for (const control of get('goals').querySelectorAll('input,button,textarea,select')) control.disabled = locked;
  }
  async function change(data) {
    if (busy) return;
    busy = true;
    update();
    const error = get('duty-error');
    error.hidden = true;
    try {
      await api(ONI_API.duty, data.op === 'stop' ? data : { session, ...data });
      if (data.op === 'saveGoal' || editing === data.id) reset();
    } catch (e) {
      error.hidden = false;
      error.textContent = e.message;
    } finally {
      await refresh();
      busy = false;
      update();
    }
  }
  toggle.onclick = () =>
    change(
      duty.enabled
        ? { op: 'stop' }
        : {
            op: 'start',
            model: get('model').value,
            librarian: get('librarian').value || get('model').value,
          },
    );
  get('model').addEventListener('change', update);
  editor.onsubmit = (e) => {
    e.preventDefault();
    void change({ op: 'saveGoal', id: editing, text: get('goal-text').value, priority: Number(priority.value) });
  };
  get('goal-cancel').onclick = reset;

  function renderGoal(goal) {
    const node = document.createElement('article');
    const heading = document.createElement('strong');
    heading.textContent =
      'P' + goal.priority + ' · 星球 ' + (goal.world ?? '待确认') + ' · ' + goalLabels[goal.state] + '　' + goal.text;
    const note = document.createElement('small');
    note.textContent = goal.note;
    const buttons = document.createElement('div');
    function add(text, action) {
      const button = document.createElement('button');
      button.textContent = text;
      button.className = 'text';
      button.onclick = action;
      buttons.append(button);
    }
    add('编辑', () => {
      editing = goal.id;
      get('goal-text').value = goal.text;
      priority.value = String(goal.priority);
      get('goal-save').textContent = '更新目标';
      get('goal-cancel').hidden = false;
      get('goal-text').focus();
    });
    if (goal.state !== 'ready') add('重新评估', () => change({ op: 'retryGoal', id: goal.id }));
    if (['ready', 'waiting'].includes(goal.state)) add('停止', () => change({ op: 'stopGoal', id: goal.id }));
    if (goal.state !== 'done') add('标为完成', () => change({ op: 'finishGoal', id: goal.id }));
    if (['done', 'stopped'].includes(goal.state)) add('移除', () => change({ op: 'deleteGoal', id: goal.id }));
    node.append(heading, note, buttons);
    return node;
  }
  return function sync(data, game) {
    const next = game.identified ? game.memorySession : undefined;
    if (session && session !== next) reset();
    session = next;
    duty = data;
    const mode = data?.mode ? modes[data.mode] : '';
    const status = data?.status ?? '服务尚不支持值守';
    get('duty-status').textContent = mode && !status.startsWith(mode) ? mode + ' · ' + status : status;
    get('duty-status').dataset.online = !!data?.connected;
    const hint = get('duty-hint');
    const model = Array.from(get('model').options).find((o) => o.value === data?.model)?.text;
    get('duty-commands').hidden = !data?.enabled;
    hint.textContent = data?.enabled
      ? (model ? model + '。' : '') +
        (data.approval === 'waiting'
          ? '请在游戏通讯窗口确认本次代办。'
          : data?.emergencyPaused
            ? '游戏已紧急暂停，请先确认现场。'
            : '在游戏 Lila 的事件设置中切换模式。')
      : session
        ? '采用启动时选定的模型，关闭网页后继续运行。模式请在游戏 Lila 的事件设置中调整。'
        : '进入已保存且具有存档编号的游戏后即可启动。';
    const signature = JSON.stringify([data?.goals, data?.active, data?.log]);
    if (signature !== rendered) {
      rendered = signature;
      get('goal-count').textContent = String(data?.goals?.length ?? 0);
      get('goal-list').replaceChildren(...(data?.goals ?? []).map(renderGoal));
      get('duty-events').replaceChildren(
        ...(data?.active ?? []).map((event) => {
          const el = document.createElement('span');
          el.dataset.level = event.priority;
          el.textContent = event.summary;
          return el;
        }),
      );
      get('duty-log').replaceChildren(
        ...(data?.log ?? []).map((item) => {
          const el = document.createElement('li');
          el.textContent = clock.format(item.at) + '　' + item.text;
          return el;
        }),
      );
      if (!data?.log?.length) get('duty-log').textContent = '暂无调度记录。';
    }
    update();
  };
}
