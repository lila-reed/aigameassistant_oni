import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const LAYERS = { foundation: '基础知识', practice: '实践经验', save: '当前存档' };
const VERDICT = { success: '成功', failure: '反例', uncertain: '证据不足' };
const ACTOR = {
  verification: '自动验收',
  admin: '手动管理',
  librarian: '入库审核',
  teaching: '玩家传授',
  feedback: '使用复核',
  import: '已有资料',
};
const TIME = { unknown: '时间不明', world: '已切换世界', rollback: '已回档', distant: '相隔较远', recent: '近期' };
const get = (id) => document.getElementById(id);
const status = (entry) => (entry.deleted ? 'deleted' : entry.archived ? 'archived' : 'active');
const date = (value) => new Date(value).toLocaleString('zh-CN');
const levels = (value) =>
  value === 'all'
    ? '全难度'
    : Object.entries(value)
        .map(([key, level]) => key + ' = ' + level)
        .join(' · ');

/** 所有游戏及模型返回的文字只写入文本节点。 */
function node(tag, text = '', style = '') {
  const item = document.createElement(tag);
  item.textContent = text;
  if (style) item.className = style;
  return item;
}

/** 建立带键盘焦点的操作按钮。 */
function button(label, handler, style = 'text') {
  const item = node('button', label, style);
  item.type = 'button';
  item.onclick = handler;
  return item;
}

/** 展示关键字段变化并允许展开原始快照。 */
function historyRow(row, restore) {
  const details = node('details');
  const after = row.after;
  const before = row.before;
  const change = !after
    ? '删除'
    : !before
      ? '登记'
      : after.archived !== before.archived
        ? after.archived
          ? '停用'
          : '启用'
        : '修订';
  const score = row.from && row.to ? ' · ' + row.from.score + '% → ' + row.to.score + '%' : '';
  details.append(
    node(
      'summary',
      date(row.at) + ' · ' + ACTOR[row.actor] + ' · ' + change + ' v' + (after ?? before).version + score,
    ),
  );
  details.append(node('p', row.reason));
  if (row.acceptanceAfter && row.verificationId)
    details.append(
      node('p', '验收可信度 ' + (row.acceptanceBefore?.score ?? 50) + '% → ' + row.acceptanceAfter.score + '%'),
    );
  if (row.verdict && !row.outcome) details.append(node('p', '验收结论 · ' + VERDICT[row.verdict]));
  if (row.verdict && row.outcome)
    details.append(node('p', '使用反馈 · ' + VERDICT[row.outcome] + '　审核 · ' + VERDICT[row.verdict]));
  if (row.report) details.append(node('p', '来源摘要 · ' + row.report));
  if (row.reviewer) details.append(node('small', row.reviewer));
  if (row.taskId) details.append(node('small', '任务 ' + row.taskId));
  if (before && after && before.text !== after.text) details.append(node('del', before.text), node('ins', after.text));
  const snapshot = node('details');
  snapshot.append(
    node('summary', '证据和完整版本'),
    node('pre', JSON.stringify({ evidence: row.evidence, before, after }, null, 2)),
  );
  details.append(snapshot);
  if (row.adminId) details.append(node('small', '管理员 #' + row.adminId));
  if (row.relation)
    details.append(
      node(
        'small',
        (row.relation.operation === 'split' ? '拆分自' : '合并自') +
          ' · ' +
          row.relation.sources.map((s) => s.id + ' v' + s.version).join('、'),
      ),
    );
  if (row.restoredFrom) details.append(node('small', '恢复自历史记录 #' + row.restoredFrom));
  if (restore && row.historyId) details.append(button('将 v' + (after ?? before).version + ' 恢复为新版本', restore));
  return details;
}

/** 独立加载知识，任务轮询不会覆盖正在编辑的表单。 */
export function setupLibrary(api, showBlueprint) {
  const list = get('book-list'),
    detail = get('book-detail'),
    message = get('book-message');
  let data = { entries: [] },
    selected = '',
    revision = 0,
    busy = false;
  const tell = (text) => {
    message.textContent = text;
  };

  /** 过滤只作用于已授权范围。 */
  function render() {
    const term = get('book-query').value.trim().toLowerCase();
    const layer = get('book-layer').value;
    const state = get('book-status').value;
    const rows = data.entries.filter(
      (entry) =>
        (!state ||
          status(entry) === state ||
          (state === 'pending' && entry.pending) ||
          (state === 'hits' && entry.hits > 0) ||
          (!entry.archived &&
            ((state === 'review' && entry.review?.state !== 'current') ||
              (state === 'disputed' && entry.review?.state === 'disputed')))) &&
        (!layer || entry.layer === layer) &&
        [entry.id, entry.title, entry.text, ...entry.tags, ...entry.environment, JSON.stringify(entry.engineering ?? {})].join(' ').toLowerCase().includes(term),
    );
    if (['review', 'disputed'].includes(state)) rows.sort((a, b) => b.review.priority - a.review.priority);
    if (state === 'hits') rows.sort((a, b) => b.hits - a.hits);
    get('book-count').textContent = rows.length + ' / ' + data.entries.length;
    list.replaceChildren();
    if (!rows.length) {
      selected = '';
      list.append(node('small', '没有匹配的条目'));
      detail.replaceChildren(node('p', '可调整搜索条件，或新增一条知识。'));
      return;
    }
    for (const entry of rows) {
      const item = button('', () => show(entry), 'book');
      item.dataset.id = entry.id;
      const suffix = entry.deleted
        ? '已删除'
        : entry.archived
          ? '已停用'
          : entry.confidence
            ? '可信度 ' + entry.confidence.score + '%'
            : 'v' + entry.version;
      item.append(
        node('strong', entry.title),
        node('small', LAYERS[entry.layer] + ' · ' + (entry.pending ? '待验收 · ' : '') + suffix),
      );
      if (!entry.archived && entry.review?.state !== 'current')
        item.append(node('small', entry.review?.reasons[0] ?? '待复核', 'warning'));
      list.append(item);
    }
    void show(rows.find((row) => row.id === selected) ?? rows[0]);
  }

  /** 候选单列，不进入检索结果。表单复用现有分类和参数编辑器。 */
  function renderPending() {
    const pending=data.pending??[];
    const queue=get('manual-list');
    queue.replaceChildren();
    get('manual-reviews').hidden=!pending.length;
    get('manual-count').textContent=pending.length+' 条待审';
    get('pending-reviews').hidden=!pending.length;
    get('pending-reviews').textContent=pending.length?'待审核 '+pending.length:'';
    for(const item of pending) {
      const row=node('div','','row');
      row.append(node('strong',item.content.title),node('small',LAYERS[item.content.layer]+' · '+date(item.createdAt)),
        button('查看并审核',()=>edit(item.content,undefined,undefined,item)));
      queue.append(row);
    }
  }

  const rejected = get('rejected-reviews');
  const rejectedList = get('rejected-list');
  const more = get('rejected-more');
  let pageRequest = 0;

  /** 只在管理员展开时查询，所有原稿、代码、审核意见均按纯文本显示。 */
  async function showRejections(cursor) {
    const request = ++pageRequest;
    more.hidden = true;
    if (!cursor) rejectedList.replaceChildren();
    const status = node('p', '正在读取驳回记录…');
    rejectedList.append(status);
    try {
      const page = await api(ONI_API.library + '?rejected=1' + (cursor ? '&before=' + cursor : ''));
      if (request !== pageRequest) return;
      status.remove();
      for (const item of page.rejected) {
        const record = node('details');
        const { report } = item;
        record.append(
          node('summary', date(item.createdAt) + ' · ' + (report.title || report.summary.slice(0, 48))),
          node('p', '驳回理由 · ' + item.reason, 'warning'),
          node('p', report.summary),
          node('small', '总结模型 · ' + report.summaryModel + '　审核模型 · ' + (item.reviewer || '未记录')),
          node('small', '任务 ' + item.taskId),
        );
        const source = node('details');
        source.append(node('summary', '提交原文和证据'), node('pre', JSON.stringify(report, null, 2)));
        record.append(source);
        rejectedList.append(record);
      }
      if (!rejectedList.childElementCount) rejectedList.append(node('p', '暂无驳回记录。'));
      more.hidden = !page.next;
      more.onclick = () => showRejections(page.next);
    } catch (error) {
      if (request !== pageRequest) return;
      status.textContent = error.message;
      more.hidden = false;
      more.onclick = () => showRejections(cursor);
    }
  }
  rejected.ontoggle = () => {
    if (rejected.open) void showRejections();
  };

  /** 使用当前服务器的读档边界，旧请求不得回填到新界面。 */
  async function load(id) {
    const token = ++revision;
    tell('正在读取知识库…');
    try {
      const response = await api(ONI_API.library);
      if (token !== revision) return;
      data = response;
      renderPending();
      if (rejected.open) void showRejections();
      if (id) selected = id;
      get('book-context').textContent = data.saveId
        ? '当前存档 ' +
          data.saveId +
          (data.timeline ? ' · 第 ' + data.timeline.cycle + ' 周期 · 世界 ' + data.timeline.world : ' · 时间未知')
        : '未确认存档编号，仅显示共享资料。';
      const versions = [data.build, data.dlc, data.modVersion && 'MOD ' + data.modVersion].filter(Boolean);
      if (versions.length) get('book-context').textContent += ' · ' + versions.join(' · ');
      tell('');
      render();
      return true;
    } catch (error) {
      if (token === revision) tell(error.message);
    }
  }

  /** 先核对版本和分区；失败时保留输入，不自动重放。 */
  async function change(action, entry, reason, content, extra = {}) {
    if (busy) return;
    busy = true;
    try {
      const result = await api(ONI_API.library, {
        action,
        ...extra,
        id: entry?.id,
        version: entry?.version,
        saveId: action==='review' && content?.layer!=='save'?undefined:data.saveId,
        session: action==='review' && content?.layer!=='save'?undefined:data.session,
        reason,
        content,
      });
      if (['create', 'merge', 'split', 'restore'].includes(action))
        for (const id of ['book-query', 'book-layer', 'book-status']) get(id).value = '';
      await load(result.id);
    } catch (error) {
      tell(error.message);
    } finally {
      busy = false;
    }
  }

  /** 逐层呈现可变工况，明确区分数值、布尔和未测的文字。 */
  function describe(value) {
    if (typeof value!=='object') return node('span',value===true?'是':value===false?'否':String(value));
    if (Array.isArray(value)) {
      const list=node('ul');
      for(const item of value) {
        const line=node('li');
        line.append(describe(item));
        list.append(line);
      }
      return list;
    }
    const fields=node('dl','','engineering-fields');
    for(const [key,item] of Object.entries(value)) {
      const line=node('dd');
      line.append(describe(item));
      fields.append(node('dt',key),line);
    }
    return fields;
  }

  /** 引用只按编号查同一知识库，不执行脚本。 */
  function engineeringSection(info) {
    const section=node('section','','engineering');
    section.append(node('h3','工程信息'),describe(info.dimensions));
    for (const {kind,id,role} of info.references??[]) {
      const row=node('div','','engineering-link');
      const card=data.entries.find(item=>item.id===id && !item.deleted);
      const label={blueprint:'蓝图',script:'脚本',knowledge:'知识'}[kind];
      const link=button(label+' · '+(card?.title??id),async()=>{
        if (kind==='blueprint') {
          try { await showBlueprint(await api(ONI_API.attachment+'?library='+encodeURIComponent(id))); }
          catch(error){tell(error.message);}
        } else if(card) await show(card);
      });
      if(kind!=='blueprint' && (!card || card.archived || (kind==='script' && !card.script))) link.disabled=true;
      row.append(link,node('span',role+(link.disabled?'（已失效）':card?.archived?'（已停用）':'')));
      section.append(row);
    }
    return section;
  }

  /** 查看知识正文、适用前提和历史。 */
  async function show(entry) {
    const token = ++revision;
    selected = entry.id;
    for (const item of list.children) item.setAttribute('aria-current', String(item.dataset.id === selected));
    detail.replaceChildren();
    const header = node('div', '', 'row');
    header.append(node('small', LAYERS[entry.layer] + ' · v' + entry.version + ' · ' + date(entry.updated)));
    if (!entry.deleted) header.append(button('编辑', () => edit(entry)));
    detail.append(header, node('h2', entry.title), node('p', entry.text, 'book-body'));
    detail.append(node('small','总结模型 · '+entry.summaryModel+(entry.theory?' · 纯理论教学':'')));
    if(entry.engineering) detail.append(engineeringSection(entry.engineering));
    if (entry.review?.reasons.length)
      detail.append(
        node('p', '复核优先级 ' + entry.review.priority + ' · ' + entry.review.reasons.join('，'), 'warning'),
      );
    if (entry.metrics?.lastVersion)
      detail.append(
        node('small', '最近实测版本 · ' + Object.values(entry.metrics.lastVersion).filter(Boolean).join(' · ')),
      );
    if (entry.confidence) {
      const { score, success, failure, uncertain } = entry.confidence;
      const meter = node('section', '', 'confidence');
      meter.append(
        node('strong', '可信度 ' + score + '%'),
        node('span', '成功 ' + success + ' · 反例 ' + failure + ' · 待确认 ' + uncertain),
        node('small', '按（成功次数 + 1）÷（成功次数 + 反例次数 + 2）计算。无样本时为 50%。'),
      );
      detail.append(meter);
    }
    if (entry.acceptance) {
      const { score, success, failure } = entry.acceptance;
      detail.append(
        node('p', '验收可信度 ' + score + '% · 通过 ' + success + ' · 未通过 ' + failure + '（仅评价验收目标）'),
      );
    }
    if (entry.metrics) {
      const m = entry.metrics;
      const stats = node('details');
      const estimated = m.saves.count - m.saves.digests.length;
      stats.append(
        node(
          'summary',
          '验证范围 · ' +
            m.saves.count +
            ' 个存档' +
            (estimated ? '（含历史补值 ' + estimated + '）' : '') +
            ' · 最近版本 ' +
            (m.builds.values.at(-1) ?? '暂无'),
        ),
        node('p', '最近有效时间 · ' + (m.recentValidAt ? date(m.recentValidAt) : '暂无')),
        node('p', '环境 · ' + (m.environments.values.join('、') || '暂无')),
        node(
          'p',
          '难度 · ' +
            (Object.entries(m.difficulty.byDimension)
              .map(([key, metric]) => key + ' = ' + metric.values.join('/'))
              .join(' · ') || '暂无'),
        ),
      );
      if (!entry.confidence && entry.stats)
        stats.append(node('p', '历史成功 ' + entry.stats.success + ' · 反例 ' + entry.stats.failure));
      if (estimated) stats.append(node('small', '含迁移时补入的 1 次成功、1 个存档和默认难度。'));
      detail.append(stats);
    }
    detail.append(
      node('p', entry.tags.map((tag) => '#' + tag).join('　'), 'keywords'),
      node('p', levels(entry.difficulty) + ' · ' + (entry.environment.join('、') || '无额外环境限制')),
    );
    if (entry.time) {
      const { recorded, state, recheck, deltaCycles } = entry.time;
      detail.append(
        node(
          'p',
          TIME[state] +
            (recorded
              ? ' · 记录于第 ' +
                recorded.cycle +
                ' 周期 · ' +
                recorded.timeSeconds.toFixed(1) +
                ' 秒 · 世界 ' +
                recorded.world
              : '') +
            (deltaCycles != null ? ' · 相差 ' + deltaCycles + ' 周期' : '') +
            (recheck ? ' · 使用前须复核现场' : ''),
          recheck ? 'warning' : '',
        ),
      );
    }
    const origin = entry.theory ? '玩家传授' : entry.source.startsWith('oni_knowledge.json#')
      ? '人工攻略'
      : entry.source === 'admin'
        ? '管理员维护'
        : '审核入库';
    detail.append(node('small', origin + ' · 来源 ' + entry.source), node('small', '编号 ' + entry.id));
    if (!entry.deleted) {
      const controls = node('div', '', 'row book-actions');
      for (const [action, title] of [
        [entry.archived ? 'enable' : 'archive', entry.archived ? '重新启用' : '停用'],
        ['remove', '删除'],
      ]) {
        if (action === 'remove' && entry.source.startsWith('oni_knowledge.json#')) continue;
        controls.append(
          button(
            title,
            () => {
              const reason = window.prompt(title + '「' + entry.title + '」？请填写原因，变更记录会保留。');
              if (reason?.trim()) void change(action, entry, reason);
            },
            action === 'remove' ? 'warning' : 'text',
          ),
        );
      }
      if (!entry.archived && !entry.script) {
        controls.append(button('拆分', () => edit(entry, 'split')));
        if (mergeCandidates(entry).length) controls.append(button('合并', () => edit(entry, 'merge')));
      }
      detail.append(controls);
    }
    const history = node('section', '', 'book-history');
    detail.append(history);
    history.append(node('small', '正在读取历史…'));
    try {
      const response = await api(ONI_API.library + '?id=' + encodeURIComponent(entry.id));
      if (token !== revision) return;
      history.replaceChildren();
      if (response.hits?.length) {
        const trace = node('details');
        trace.append(node('summary', '本档近期命中 ' + entry.hits + ' 次 · 展示最近 20 条，不计为成功'));
        for (const hit of response.hits)
          trace.append(
            node(
              'p',
              date(hit.at) +
                ' · v' +
                hit.version +
                ' · ' +
                { context: '随任务提供', search: '检索', script: '脚本调用' }[hit.source] +
                ' · ' +
                hit.reasons.join('、'),
            ),
            node('small', '任务 ' + hit.taskId),
          );
        history.append(trace);
      }
      if (entry.layer === 'practice' && !entry.script && data.saveId) {
        history.append(node('h3', '当前存档验收'));
        const checks = response.checks ?? [];
        for (const check of checks) {
          const section = node('details');
          section.open = check.pending;
          const label = {
            waiting: '等待中',
            review: '需复核',
            held: '已搁置',
            success: '通过',
            failure: '未通过',
            cancelled: '已取消',
          }[check.state];
          const due = check.plan.afterCycles
            ? '第 ' + (check.origin.cycle + check.plan.afterCycles) + ' 周期'
            : '等待条件出现';
          section.append(
            node('summary', label + ' · ' + check.plan.goal),
            node('small', '第 ' + check.origin.cycle + ' 周期登记 · 世界 ' + check.origin.world + ' · ' + due),
            node('small', '任务 ' + check.taskId + ' · 知识 v' + check.version),
          );
          if (check.plan.probe) section.append(node('pre', JSON.stringify(check.plan.probe, null, 2)));
          for (const event of check.events) section.append(node('p', '第 ' + event.cycle + ' 周期 · ' + event.reason));
          if (check.pending) {
            const actions = node('div', '', 'row');
            for (const [key, name] of [
              ['pass', '验收通过'],
              ['fail', '验收未通过'],
              ['cancelVerification', '取消计划'],
            ]) {
              if (key !== 'cancelVerification' && check.state !== 'review') continue;
              actions.append(
                button(name, () => {
                  const reason = window.prompt('请填写' + name + '的依据');
                  if (reason?.trim()) void change(key, entry, reason, undefined, { verificationId: check.id });
                }),
              );
            }
            section.append(actions);
          }
          history.append(section);
        }
        if (entry.applicable && data.timeline && !checks.some((c) => c.pending)) {
          history.append(button('添加验收计划', () => schedule(entry, history)));
        }
      }
      if (response.script) {
        const code = node('details');
        code.append(
          node('summary', '计算脚本和核验用例'),
          node('pre', response.script.source + '\n' + JSON.stringify(response.script.examples, null, 2)),
        );
        history.append(code);
      }
      history.append(
        node('h3', '版本与审核记录'),
        ...response.history.map((row) =>
          historyRow(
            row,
            !entry.deleted && row.after?.version === entry.version
              ? undefined
              : () => {
                  const reason = window
                    .prompt('恢复为新版本，保留反例与累计统计。已停用的条目需另行启用。请填写恢复理由。')
                    ?.trim();
                  if (reason) void change('restore', entry, reason, undefined, { historyId: row.historyId });
                },
          ),
        ),
      );
    } catch (error) {
      history.textContent = error.message;
    }
  }

  /** 将业务选择映射为受限字段，服务端再次校验。 */
  function schedule(entry, history) {
    const form = node('form');
    const fields = [
      ['', '到期后复核'],
      ['cell.element', '格内元素'],
      ['cell.massKg', '格内质量（kg）'],
      ['machine.operational', '设备可运行'],
      ['machine.working', '设备实际运转'],
      ['machine.details.powered', '设备供电'],
      ['machine.details.wattsUsed', '设备功耗（W）'],
    ];
    function input(label, type = 'text', options = []) {
      const item = node(options.length ? 'select' : 'input');
      if (options.length) for (const [value, name] of options) item.add(new Option(name, value));
      else item.type = type;
      item.required = true;
      const field = node('label', label);
      field.append(item);
      form.append(field);
      return item;
    }
    const goal = input('验收目标');
    goal.maxLength = 240;
    const cycles = input('经过几个周期（0 表示持续等待条件出现）', 'number');
    cycles.value = '1';
    cycles.max = 1000;
    const field = input('检查项目', '', fields);
    const x = input('X', 'number'),
      y = input('Y', 'number');
    x.min = y.min = 0;
    const op = input('比较', '', [
      ['eq', '等于'],
      ['gte', '至少'],
      ['lte', '至多'],
    ]);
    const value = input('目标值');
    const bool = input('目标状态', '', [
      ['true', '是'],
      ['false', '否'],
    ]);
    field.onchange = () => {
      const selected = field.value;
      const numeric = /massKg|wattsUsed/.test(selected);
      const boolean = !!selected && !numeric && !selected.endsWith('element');
      cycles.min = selected ? 0 : 1;
      for (const item of [x, y, op, value, bool]) {
        item.disabled =
          !selected || (item === op && !numeric) || (item === value && boolean) || (item === bool && !boolean);
        item.parentNode.hidden = item.disabled;
      }
      value.type = numeric ? 'number' : 'text';
      value.step = 'any';
      value.placeholder = numeric ? '' : '游戏元素 ID，例如 Water';
    };
    field.onchange();
    const submit = node('button', '登记验收', 'primary');
    submit.type = 'submit';
    form.append(
      submit,
      button('取消', () => show(entry)),
    );
    form.onsubmit = (event) => {
      event.preventDefault();
      const plan = { goal: goal.value, afterCycles: Number(cycles.value) };
      if (field.value) {
        const [kind, ...parts] = field.value.split('.');
        plan.probe = {
          kind,
          field: parts.join('.'),
          x: Number(x.value),
          y: Number(y.value),
          op: op.disabled ? 'eq' : op.value,
          value: !bool.disabled
            ? bool.value === 'true'
            : value.type === 'number'
              ? Number(value.value)
              : value.value.trim(),
        };
      }
      void change('schedule', entry, goal.value, undefined, { plan });
    };
    history.replaceChildren(node('h3', '添加验收计划'), form);
    goal.focus();
  }
  /** 新增或修订时，只提交允许由管理员填写的内容。 */
  function mergeCandidates(entry) {
    const levels = (e) => JSON.stringify(Object.entries(e.difficulty).sort());
    return data.entries.filter(
      (e) =>
        e.id !== entry.id &&
        !e.archived &&
        !e.script &&
        e.layer === entry.layer &&
        levels(e) === levels(entry) &&
        JSON.stringify([...e.environment].sort()) === JSON.stringify([...entry.environment].sort()),
    );
  }

  /** 人工合并和拆分只在原范围内进行，正文由管理员确认。存档纠正表单不允许切换为共享条目。 */
  function edit(entry, operation, correction, review) {
    revision++;
    tell('');
    const form = node('form');
    form.append(
      node(
        'h2',
        review ? '人工审核' : operation === 'merge'
          ? '合并两条知识'
          : operation === 'split'
            ? '拆分知识'
            : correction
              ? '保存存档纠正'
              : entry
                ? '编辑知识'
                : '新增知识',
      ),
    );
    if(review) {
      const context=node('div','','confidence');
      if(review.target)context.append(node('p','批准后将修订原条目（版本 '+review.target.version+'），保留编号和分类。'));
      if(review.content.theory)context.append(node('small','来源 · 纯理论教学'));
      context.append(node('strong','图书馆管理员意见'),node('p',review.reason),
        node('strong','助手提交的知识摘要'),node('p',review.report));
      form.append(context);
    }
    if (operation)
      form.append(
        node('p', '保存后将停用原件，保留反例和历史。新条目请填写不同的标题，独立验收，不继承原评分。', 'warning'),
      );
    function field(label, name, value = '', tag = 'input', max = 240) {
      const input = node(tag);
      input.id = 'knowledge-' + name;
      const title = node('label', label);
      title.htmlFor = input.id;
      input.required = name !== 'environment';
      if (tag !== 'select') input.maxLength = max;
      input.value = value;
      form.append(title, input);
      return input;
    }
    const layer = field('记忆范围', 'layer', '', 'select');
    for (const [key, title] of Object.entries(LAYERS)) {
      const option = new Option(title, key);
      option.disabled = key === 'save' && (!data.saveId || !data.timeline);
      layer.add(option);
    }
    layer.value = correction?.layer ?? entry?.layer ?? 'practice';
    layer.disabled = (!!entry && !review) || !!correction || !!review?.target;
    let other, part;
    if (operation === 'merge') {
      const candidates = mergeCandidates(entry);
      other = field('合并对象', 'other', '', 'select');
      const preview = node('p');
      for (const e of candidates) other.add(new Option(e.title + ' · v' + e.version, e.id));
      other.onchange = () => {
        const selected=candidates.find(c=>c.id===other.value);
        preview.textContent = (selected?.text??'')+(selected?.engineering?'\n请核对并合并工程参数\n'+JSON.stringify(selected.engineering,null,2):'');
      };
      other.onchange();
      form.append(preview);
    }
    const summaryModel=field('总结模型 · 请求模型 ID','summary-model',entry?.summaryModel,'input',256);
    summaryModel.placeholder='例如 gpt-6.1-terra';
    summaryModel.pattern='[A-Za-z0-9][A-Za-z0-9._:/@+\\-]*'.replace('/', '\\/');
    summaryModel.readOnly=!!review;
    const title = field('标题', 'title', entry?.title, 'input', 48);
    const text = field('正文', 'text', entry?.text, 'textarea', entry?.theory ? 900 : 520);
    text.rows = 6;
    const tags = field('标签 · 用逗号分隔', 'tags', entry?.tags.join('，'), 'input', 760);
    const env = field('环境前提 · 每行一条，最多四条', 'environment', entry?.environment.join('\n'), 'textarea');
    /** 留空不附加结构，人工审核和新建共用同一格式。 */
    function engineeringField(name, label, value) {
      const input=field(label,name,value?JSON.stringify(value,null,2):'','textarea',16000);
      input.required=false;
      input.rows=value?10:4;
      input.placeholder='{"dimensions":{"适用问题":"输送瓶颈","材料":["钢"],"额定流量":{"值":500,"单位":"g/s"}}}';
      form.append(node('small','自定义 dimensions，可嵌套数值、条件、列表等。references 数组每项填 kind（blueprint、script 或 knowledge）、id 和 role（用途）。合计最多 2400 字符。留空清除。'));
      return input;
    }
    const engineering=engineeringField('engineering','工程信息 · 可选 JSON',entry?.engineering);
    const difficulty = field(
      '难度 · all 或难度 JSON',
      'difficulty',
      entry && entry.difficulty !== 'all' ? JSON.stringify(entry.difficulty) : 'all',
      'input',
      1000,
    );
    if (data.levels && Object.keys(data.levels).length)
      form.append(
        button('使用当前存档难度', () => {
          difficulty.value = JSON.stringify(data.levels);
        }),
      );
    const scopeHint=node('small','','warning');
    if(review)layer.after(scopeHint);
    layer.onchange = () => {
      difficulty.disabled = layer.value === 'save';
      if(review) scopeHint.textContent=difficulty.disabled ?
        '仅保存到页面当前存档。':'此分类将写入共享知识库，请先移除玩家隐私与存档细节。';
    };
    layer.onchange();
    if (operation) {
      env.disabled = true;
      difficulty.disabled = true;
      form.querySelectorAll('button').forEach((el) => (el.disabled = true));
      title.value = '';
    }
    if (operation === 'split') {
      part = {
        title: field('第二条标题', 'part-title', '', 'input', 48),
        text: field('第二条正文', 'part-text', '', 'textarea', 520),
        engineering: engineeringField('part-engineering','第二条工程信息 · 可选 JSON'),
        tags: field('第二条标签', 'part-tags', entry.tags.join('，'), 'input', 760),
      };
    }
    const reason = field('记录来源或修改原因', 'reason');
    if (correction) reason.value = '玩家纠正 · 任务 ' + correction.task;
    const actions = node('div', '', 'row book-actions');
    const submit = node('button',review?'批准入库':'保存条目','primary');
    if(review) {
      reason.value='玩家人工审核';
      actions.append(button('拒绝收录',async()=>{
        if(!reason.reportValidity())return;
        await change('review',review,reason.value,undefined,{decision:'reject'});
      },'text warning'));
    }
    submit.type = 'submit';
    actions.append(
      button('取消', () => render()),
      submit,
    );
    form.append(actions);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const split = (input, pattern) =>
        input.value
          .split(pattern)
          .map((s) => s.trim())
          .filter(Boolean);
      let limit = 'all';
      try {
        if (!difficulty.disabled && difficulty.value.trim() !== 'all') limit = JSON.parse(difficulty.value);
      } catch {
        tell('难度请填写 all 或合法 JSON。');
        return;
      }
      let info, partInfo;
      try {
        const parse=input=>{
          if(!input?.value.trim()) return;
          const value=JSON.parse(input.value);
          if(!value?.dimensions || Array.isArray(value.dimensions) || typeof value.dimensions!=='object' ||
            JSON.stringify(value).length>2400) throw Error();
          return value;
        };
        info=parse(engineering);
        partInfo=parse(part?.engineering);
      } catch {
        tell('请填写含 dimensions 对象的有效工程 JSON，去除排版空白后最多 2400 字符。');
        return;
      }
      submit.disabled = true;
      const content = {
        summaryModel:summaryModel.value.trim(),
        ...(entry?.theory && {theory:true}),
        engineering:info,
        layer: layer.value,
        title: title.value,
        text: text.value,
        tags: split(tags, /[,，]/),
        environment: split(env, /\n/),
        difficulty: operation ? entry.difficulty : limit,
      };
      if(review) {
        await change('review',review,reason.value,content,{decision:'approve'});
        submit.disabled=false;
        return;
      }
      const second = other && data.entries.find((c) => c.id === other.value);
      await change(operation ?? (entry ? 'update' : 'create'), entry, reason.value, content, {
        second: second && { id: second.id, version: second.version },
        part: part && { ...content, engineering:partInfo, title: part.title.value, text: part.text.value, tags: split(part.tags, /[,，]/) },
      });
      submit.disabled = false;
    };
    detail.replaceChildren(form);
    title.focus();
  }
  for (const id of ['book-layer', 'book-status', 'book-query']) get(id).oninput = render;
  get('reload-library').onclick = () => load(selected);
  get('new-entry').onclick = () => edit();
  let correction;
  get('correct-save').onclick = () => {
      const task = new URL(get('download-log').href).searchParams.get('task');
      correction = { layer: 'save', task, session };
      get('show-library').click();
    };
  /** 从助手纠错入口打开时，沿用发起请求的存档与会话。 */
  async function open() {
    const next = correction;
    correction = undefined;
    if (!await load(selected) || !next || get('library').hidden) return;
    if (next.layer === 'save' && (!data.saveId || data.session !== next.session || !data.timeline)) {
      tell('读档已变化，请重新选择当前存档。');
      return;
    }
    edit(undefined, undefined, next);
  }
  // 同一存档发生回档也会更新 session。不要沿用上一会话的编辑表单。
  let session;
  function sync(current) {
    if (session === current) return;
    session = current;
    if (get('library').hidden || data.session === undefined || data.session === current) return;
    ++revision;
    data = { entries: [] };
    selected = '';
    list.replaceChildren();
    detail.replaceChildren();
    get('manual-reviews').hidden=true;
    get('manual-list').replaceChildren();
    get('book-context').textContent = '';
    void load();
  }
  return {open, sync};
}
