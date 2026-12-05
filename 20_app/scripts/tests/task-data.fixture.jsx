import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import DetailPane from '../../src/renderer/components/DetailPane';
import MainPane from '../../src/renderer/components/MainPane';
import App from '../../src/renderer/App';
import DetailWindowApp from '../../src/renderer/DetailWindowApp';
import AiChatMessage from '../../src/renderer/components/AiChatMessage';
import '../../src/renderer/App.css';
import '../../src/renderer/styles/app-components.css';

const pause = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const check = (condition, message) => { if (!condition) throw new Error(message); };
const writes = [];
let data = { id: 'T-0001', title: 'before', content: 'original', status: 'todo', progressStatus: '未着', priority: 'normal', tags: [], parent: null };
let setDisplayed;
window.cotaskaAPI = {
  settings: { get: async () => ({ settings: { detailTextSize: 14 } }), update: async () => ({ ok: true }) },
  tasks: { update: async (patch) => { writes.push(patch); data = { ...data, ...patch }; return { success: true }; } },
  attachments: { list: async () => ({ ok: true, result: { files: [], removed: [] } }), onChanged: () => () => {} },
};
function Detail() {
  const [task, setTask] = useState(data); setDisplayed = setTask;
  return <DetailPane key={task.id} projectId="project-a" task={task} tasks={[task]} onSaved={() => setTask({ ...data })} />;
}
function input(element, value) {
  Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}
function checkHeaderLayout(header) {
  const title = header.querySelector('.header-title');
  const shortTitle = title.getBoundingClientRect();
  const actions = header.querySelector('.detail-actions').getBoundingClientRect();
  const completion = header.querySelector('.d-check').getBoundingClientRect();
  check(shortTitle.top > actions.bottom && shortTitle.top > completion.bottom, 'title overlaps header controls');
  check(shortTitle.left === completion.left && Math.abs(shortTitle.right - actions.right) < 1, 'title does not span the header width');
  return title;
}
const root = createRoot(document.getElementById('root'));
(async () => {
  root.render(<Detail />); await pause(100);
  const header = document.querySelector('.detail-header');
  header.style.width = '320px';
  const title = checkHeaderLayout(header);
  const shortHeight = title.clientHeight;
  const longTitleStart = '長いタスクタイトルの折り返しを確認する';
  const longTitleEnd = '詳細ペインの幅全体を使って表示する';
  input(title, longTitleStart + '\n' + longTitleEnd);
  await pause(50);
  check(title.clientHeight > shortHeight && title.scrollHeight === title.clientHeight, 'long title did not wrap visibly');
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  check(!title.dispatchEvent(enter), 'Enter can insert a title line break');
  const imeEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  check(title.dispatchEvent(imeEnter), 'Enter is blocked during IME composition');
  const priority = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'high'));
  check(priority, 'priority select missing'); priority.value = 'high'; priority.dispatchEvent(new Event('change', { bubbles: true }));
  await pause(650);
  check(data.title === longTitleStart + longTitleEnd && data.priority === 'high', 'title autosave, line break removal, or priority update failed');
  check(writes.every(patch => !Object.hasOwn(patch, 'content')), 'metadata saved unrelated content');
  data = { ...data, content: 'externally edited' }; setDisplayed({ ...data }); await pause();
  check(document.querySelector('.detail-content').value === 'externally edited', 'clean draft did not accept external edit');
  input(document.querySelector('.detail-content'), 'local unsaved'); await pause();
  setDisplayed({ ...data, priority: 'medium' }); await pause();
  check(document.querySelector('.detail-content').value === 'local unsaved', 'external snapshot erased dirty draft');
  setDisplayed({ ...data, id: 'T-0002', title: 'next' }); await pause(100);
  check(writes.some(patch => patch.id === 'T-0001' && patch.content === 'local unsaved'), 'unmount lost pending edit');

  const parentTask = { ...data, id: 'T-0003', parent: null };
  const subtaskAdds = [];
  let finishSubtaskAdd;
  const onAddSubtask = (parent, title) => {
    subtaskAdds.push({ parent: parent.id, title });
    return new Promise(resolve => { finishSubtaskAdd = resolve; });
  };
  root.render(<MainPane viewTitle="検証" tasks={[parentTask]} lists={[]} onAddSubtask={onAddSubtask} />);
  await pause(100);
  document.querySelector('.task-row').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  await pause();
  [...document.querySelectorAll('.ctx-item')].find(item => item.textContent.includes('サブタスクの追加')).click();
  await pause();
  const subtaskInput = document.querySelector('.inline-add-input');
  check(subtaskInput && document.activeElement === subtaskInput, 'subtask input is not focused');
  const subtaskEnter = (properties = {}) => subtaskInput.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', bubbles: true, cancelable: true, ...properties,
  }));
  subtaskInput.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  input(subtaskInput, '変換');
  check(subtaskEnter({ isComposing: true }), 'subtask input cancelled the IME key');
  check(subtaskEnter(), 'subtask input cancelled the key during composition');
  subtaskInput.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  check(subtaskEnter({ keyCode: 229 }), 'subtask input cancelled the IME confirmation key');
  subtaskEnter({ repeat: true });
  check(subtaskAdds.length === 0 && document.activeElement === subtaskInput, 'IME confirmation submitted or closed the subtask input');
  input(subtaskInput, '変換後も続けて入力');
  subtaskEnter();
  subtaskEnter();
  check(subtaskAdds.length === 1 && subtaskAdds[0].parent === parentTask.id
    && subtaskAdds[0].title === '変換後も続けて入力', 'subtask did not save the full title exactly once');
  finishSubtaskAdd();
  await pause();
  check(!document.querySelector('.inline-add-input'), 'subtask input did not close after saving');

  const renderTimings = [];
  const style = document.createElement('style');
  style.textContent = '.main-pane { height: 600px; width: 900px; }';
  document.head.append(style);
  for (const count of [1000, 5000]) {
    // Counting title reads shows that offscreen rows were not converted to JSX.
    let titleReads = 0;
    const tasks = Array.from({ length: count }, (_, i) => ({ ...data, id: `T-${i + 1}`, parent: null, get title() { titleReads++; return `task ${i}`; } }));
    const start = performance.now();
    root.render(<MainPane key={count} viewTitle="検証" tasks={tasks} lists={[]} onTaskClick={() => {}} />);
    await pause(100);
    const mountedRows = document.querySelectorAll('.task-row').length;
    check(mountedRows < 100, 'virtual list mounted all rows');
    check(titleReads < 300, 'virtual list generated offscreen JSX');
    const list = document.querySelector('.task-list');
    list.scrollTop = 12000; list.dispatchEvent(new Event('scroll', { bubbles: true })); await pause(60);
    check(document.querySelectorAll('.task-row').length > 0, 'scroll produced empty list');
    renderTimings.push({ count, mountedRows, titleReads, elapsedWithWaitMs: Math.round(performance.now() - start) });
  }
  const historyChecks = [];
  for (const count of [500, 2000]) {
    let bodyReads = 0;
    const messages = Array.from({ length: count }, (_, id) => ({ id, author: 'AI', role: 'assistant', get body() { bodyReads++; return 'Synthetic history **unchanged**'; } }));
    const copy = () => {};
    const history = tick => <section key={count} data-tick={tick}>{messages.map(message => <AiChatMessage key={message.id} message={message} onCopy={copy} />)}</section>;
    root.render(history(0)); await pause(150);
    const initialReads = bodyReads;
    root.render(history(1)); await pause(100);
    check(initialReads === count && bodyReads === initialReads, 'unchanged history rerendered on parent update');
    historyChecks.push({ count, initialReads, extraBodyReadsAfterParentUpdate: bodyReads - initialReads });
  }
  let onChanged;
  let onProjectChanged;
  const raw = title => ({ id: 'T-0900', title, content: '', status: 'todo', progress_status: '未着', delete_flag: 0, parent: null, tags: [] });
  window.cotaskaAPI.settings.get = async () => ({ settings: { onboarding: { completed: true }, startup: { initialView: 'すべて' } } });
  window.cotaskaAPI.projects = { getCurrent: async () => ({ projectId: 'a', name: 'A' }), onChanged: callback => { onProjectChanged = callback; return () => {}; }, listRecent: async () => [] };
  window.cotaskaAPI.lists = { getAll: async () => [] };
  window.cotaskaAPI.tags = { getAll: async () => [] };
  window.cotaskaAPI.tasks.getAll = async () => [raw('initial row')];
  window.cotaskaAPI.tasks.getCompletedPage = async () => ({ tasks: [], hasMore: false });
  window.cotaskaAPI.onTasksChanged = callback => { onChanged = callback; return () => {}; };
  root.render(<App />); await pause(180);
  check(document.body.textContent.includes('initial row'), 'App bootstrap failed');
  const reads = [];
  window.cotaskaAPI.tasks.getAll = () => new Promise(resolve => reads.push(resolve));
  onChanged({}); onChanged({}); await pause();
  // A newer request may make the first stale before it reaches getAll. Trigger
  // each only after the prior read is waiting to force two in-flight snapshots.
  if (reads.length < 2) { onChanged({}); await pause(); }
  check(reads.length === 2, 'failed to stage reverse IPC reads');
  reads[1]([raw('newest row')]); await pause();
  reads[0]([raw('outdated row')]); await pause();
  check(document.body.textContent.includes('newest row') && !document.body.textContent.includes('outdated row'), 'App accepted stale response');
  window.cotaskaAPI.tasks.getAll = async () => [raw('project B row')];
  await onProjectChanged({ projectId: 'b', name: 'B' }); await pause(80);
  check(document.body.textContent.includes('project B row') && !document.body.textContent.includes('newest row'), 'project view did not reset');
  document.querySelector('.task-row').click();
  await pause();
  check(checkHeaderLayout(document.querySelector('.detail-header')).value === 'project B row', 'main window title');
  root.render(<DetailWindowApp taskId="T-0900" />);
  await pause(100);
  const windowHeader = document.querySelector('.detail-window-app .detail-header');
  const windowTitle = checkHeaderLayout(windowHeader);
  check(windowTitle.value === 'project B row', 'separate window title');
  const completionButton = windowHeader.querySelector('.d-check');
  window.cotaskaAPI.tasks.completeTask = async id => {
    window.cotaskaAPI.tasks.getAll = async () => [{ ...raw('project B row'), id, status: 'done' }];
  };
  completionButton.click();
  await pause();
  check(completionButton.checked && windowTitle.classList.contains('completed'), 'completion does not reach the title');
  const moreButton = windowHeader.querySelector('[aria-label="その他の操作"]');
  moreButton.click();
  await pause();
  const popover = windowHeader.querySelector('.detail-actions-popover');
  const firstMenuButton = popover.querySelector('button');
  const menuBounds = firstMenuButton.getBoundingClientRect();
  check(firstMenuButton.contains(document.elementFromPoint(menuBounds.x + menuBounds.width / 2, menuBounds.y + menuBounds.height / 2)), 'title obscures the action menu');
  root.unmount();
  window.parallelResult = { ok: true, checks: ['two-row detail header', 'title wrapping and single-line autosave', 'patch save', 'external update', 'dirty draft', 'unmount flush', 'subtask IME and single submission', 'virtual JSX', 'scroll', 'memo history', 'App bootstrap', 'reverse IPC', 'project view reset', 'main and separate detail views', 'completion and action menu'], writes: writes.length, renderTimings, historyChecks };
})().catch(error => { window.parallelResult = { ok: false, error: error.stack }; });
