import { ONI_API } from '../../common/oni_helper/oni_helper_protocol.js';

const get = id => document.getElementById(id);
const endpoint = ONI_API.documents;

/** 所有文档字段按原文显示。Markdown、文件名和摘要均不解释为 HTML。 */
function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

/** 独立维护玩家的文档与索引。切换工作区保留未提交的表单。 */
export function setupDocuments(api) {
  const list = get('document-list');
  const query = get('document-query');
  const message = get('document-message');
  const editor = get('document-editor');
  const placeholder = get('document-placeholder');
  const preview = get('document-preview');
  const fields = ['title', 'keywords', 'summary', 'text'].map(name => get('doc-' + name));
  const [title, keywords, summary, text] = fields;
  let entries = [];
  let current;
  let editing;
  let revision = 0;
  let busy = false;

  function mode(target, hint = '') {
    for (const panel of [placeholder, preview, editor]) panel.hidden = target !== panel;
    placeholder.textContent = hint;
    if (target !== editor) editing = undefined;
  }

  function focusDetail() {
    const detail = get('document-detail');
    if (matchMedia('(max-width:720px)').matches || (!editor.hidden && title.getBoundingClientRect().bottom > innerHeight))
      detail.scrollIntoView({block:'start'});
    (editor.hidden ? detail : title).focus({preventScroll:true});
  }

  function renderList() {
    const terms = query.value.toLowerCase().trim().split(/\s+/);
    const filtered = entries.filter(entry => {
      const index = [entry.title, ...entry.keywords, entry.summary].join(' ').toLowerCase();
      return terms.every(term => index.includes(term));
    });
    get('document-count').textContent = (query.value.trim() ? filtered.length + ' / ' : '') + entries.length + ' 篇';
    list.replaceChildren();
    for (const entry of filtered) {
      const button = node('button', '');
      button.className = 'book';
      button.dataset.id = entry.id;
      button.setAttribute('aria-current', String(current?.id === entry.id));
      button.append(node('strong', entry.title), node('small', entry.keywords.join(' · ')), node('span', entry.summary));
      button.onclick = () => { if (canLeave()) void select(entry.id, true); };
      list.append(button);
    }
    if (!filtered.length) list.append(node('small', entries.length ? '没有匹配的文档。' : '文档库尚无记录。'));
  }

  function hasChanges() {
    return !editor.hidden && fields.some(field => field.value !== field.defaultValue);
  }

  function canLeave() {
    return !busy && (!hasChanges() || confirm('当前文档有未保存的修改，确定放弃吗？'));
  }

  window.addEventListener('beforeunload', event => {
    if (!hasChanges()) return;
    event.preventDefault();
    event.returnValue = true;
  });

  function showCurrent() {
    if (!current) {
      mode(placeholder, entries.length ? '请选择一篇文档。' : '点击「新增文档」，输入正文或导入 Markdown 文件。');
      return;
    }
    get('document-title').textContent = current.title;
    get('document-keywords').replaceChildren(...current.keywords.map(word => node('span', word)));
    get('document-summary').textContent = current.summary;
    get('document-path').textContent = current.path;
    get('document-text').textContent = current.text;
    mode(preview);
  }

  /** 快速切换记录时，丢弃较早返回的请求。 */
  async function select(id, focus = false) {
    const ticket = ++revision;
    mode(placeholder, '正在读取文档…');
    message.textContent = '';
    current = undefined;
    try {
      const entry = await api(endpoint + '?id=' + encodeURIComponent(id));
      if (ticket !== revision) return;
      current = entry;
      showCurrent();
      if (focus) focusDetail();
    } catch (error) {
      if (ticket === revision) mode(placeholder, error.message);
    }
    if (ticket === revision) renderList();
  }

  async function load(id = current?.id, notice = '') {
    const ticket = ++revision;
    message.textContent = '正在读取文档索引…';
    try {
      const data = await api(endpoint);
      if (ticket !== revision) return;
      get('guide-path').textContent = data.guide.path;
      get('guide-text').textContent = data.guide.text;
      get('index-path').textContent = data.indexPath;
      entries = data.entries;
      current = undefined;
      renderList();
      const selected = entries.find(item => item.id === id) ?? entries[0];
      message.textContent = '';
      if (selected) await select(selected.id);
      else showCurrent();
      if (notice) message.textContent = notice;
    } catch (error) {
      if (ticket === revision) message.textContent = notice + error.message;
    }
  }

  function lengthHint() {
    get('doc-length').textContent = text.value.length + ' / ' + text.maxLength;
  }

  function edit(entry) {
    if (!canLeave()) return;
    ++revision;
    editing = entry;
    message.textContent = get('doc-error').textContent = '';
    get('document-editor-title').textContent = entry ? '编辑文档' : '新增文档';
    get('doc-path').textContent = entry ? entry.path : '保存时自动生成 Markdown 文件';
    const values = [entry?.title, entry?.keywords.join('，'), entry?.summary, entry?.text];
    fields.forEach((field, i) => {
      field.value = values[i] ?? '';
      field.defaultValue = field.value;
    });
    lengthHint();
    mode(editor);
    focusDetail();
  }

  /** 原版本随提交发送。保存冲突时保留表单，让玩家可以取回未提交的文字。 */
  async function change(body) {
    if (busy) return;
    busy = true;
    const status = editor.hidden ? message : get('doc-error');
    status.textContent = '';
    for (const control of [...editor.elements, get('delete-document')]) control.disabled = true;
    try {
      const result = await api(endpoint, body);
      const removed = body.action === 'delete';
      mode(placeholder, '正在刷新文档…');
      query.value = '';
      current = undefined;
      await load(removed ? undefined : result.id, removed ? '已删除索引记录和正文文件。' : '已保存文档和索引。');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      for (const control of [...editor.elements, get('delete-document')]) control.disabled = false;
    }
  }

  editor.onsubmit = event => {
    event.preventDefault();
    const words = [...new Set(keywords.value.split(/[,，、\n]/).map(word => word.trim()).filter(Boolean))];
    const error = get('doc-error');
    if (!title.value.trim() || !summary.value.trim() || !text.value.trim() || text.value.length > text.maxLength) {
      error.textContent = '请填写标题、摘要和正文，正文最多 24,000 字。';
      return;
    }
    if (!words.length || words.length > 24 || words.some(word => word.length > 64)) {
      error.textContent = '请填写 1 至 24 个关键字，每个最多 64 字。';
      keywords.focus();
      return;
    }
    const action = editing ? {action:'update',id:editing.id,version:editing.version} : {action:'create'};
    // 只修改索引时保留原始换行格式，避免 textarea 将 CRLF 转成 LF。
    const body = editing && text.value === text.defaultValue ? editing.text : text.value;
    void change({...action,title:title.value.trim(), keywords:words, summary:summary.value.trim(), text:body});
  };
  const file = get('document-file');
  get('import-document').onclick = () => file.click();
  file.onchange = async () => {
    const source = file.files[0];
    file.value = '';
    if (!source || (text.value && !confirm('用导入文件替换编辑框中的正文吗？'))) return;
    const ticket = revision;
    try {
      if (source.size > text.maxLength * 4) throw Error('文件过大，正文最多 24,000 字。');
      const content = new TextDecoder('utf-8', {fatal:true}).decode(await source.arrayBuffer());
      if (ticket !== revision || busy || editor.hidden) return;
      if (content.length > text.maxLength) throw Error('文件过大，正文最多 24,000 字。');
      text.value = content;
      if (!title.value) title.value = source.name.replace(/\.(md|txt)$/i, '').slice(0, title.maxLength);
      get('doc-error').textContent = '';
      lengthHint();
    } catch (error) {
      if (ticket === revision) get('doc-error').textContent = error instanceof TypeError ? '请选择 UTF-8 编码的文本文件。' : error.message;
    }
  };
  get('toggle-guide').onclick = event => {
    const content = get('guide-text');
    content.hidden = !content.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!content.hidden));
    event.currentTarget.textContent = content.hidden ? '查看指引' : '收起指引';
  };
  get('reload-documents').onclick = () => { if (canLeave()) void load(); };
  get('new-document').onclick = () => edit();
  get('edit-document').onclick = () => edit(current);
  get('cancel-document').onclick = () => { if (canLeave()) showCurrent(); };
  get('delete-document').onclick = () => {
    if (current && confirm('确定删除《' + current.title + '》的索引和正文文件吗？\n' + current.path))
      void change({action:'delete',id:current.id,version:current.version});
  };
  query.oninput = renderList;
  text.oninput = lengthHint;
  return () => { if (editor.hidden && !busy) return load(); };
}
