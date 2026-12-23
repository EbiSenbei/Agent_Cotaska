// Run after npm run build: electron tests/electron/taskListLayout.cjs [screenshot folder]
// CHG-166: 一覧のセクション別／区切りなし切り替え。専用プロファイルと一時プロジェクトだけを使う。
const { app, dialog } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const YAML = require("js-yaml");
const { setTimeout: delay } = require("node:timers/promises");

const shots = process.argv[2] && path.resolve(process.argv[2]);
const base = fs.mkdtempSync(path.join(os.tmpdir(), "cotaska-list-layout-"));
const profile = path.join(base, "profile");
const root = path.join(base, "project");
fs.mkdirSync(profile);
fs.mkdirSync(path.join(root, "tasks"), { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
const originalPath = app.getPath.bind(app);
app.getPath = (key) => (key === "startMenu" ? profile : originalPath(key));
process.env.NODE_ENV = "test";
if (shots) app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const pad = (n) => String(n).padStart(2, "0");
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const stamp = new Date().toISOString();
const write = (file, data) => fs.writeFileSync(path.join(root, file), YAML.dump(data), "utf8");
write("project.yaml", { schemaVersion: 1, projectId: "list-layout-test", name: "表示切り替えの検証", createdAt: stamp, updatedAt: stamp });
write("settings.yaml", { onboarding: { completed: true }, startup: { initialView: "すべて" } });
write("lists.yaml", { lists: [], tags: [], last_updated: stamp });
// [ID, タイトル, 進捗, 期限, 親]
const seeds = [
  ["T-0001", "画面案をまとめる", "仕掛", day(0), null],
  ["T-0002", "文言を確認してもらう", "保留", day(1), "T-0001"],
  ["T-0003", "返事を待つ", "保留", day(-1), null],
  ["T-0004", "表示崩れを直す", "未着", day(-2), null],
  ["T-0005", "議事録を共有する", "完了", day(0), null],
  ["T-0006", "写真を選ぶ", "未着", day(3), null],
  ["T-0007", "図を差し替える", "完了", day(0), "T-0001"],
];
const taskPath = (id) => path.join(root, "tasks", id, `${id}.md`);
seeds.forEach(([id, title, progress, due, parent], i) => {
  const isDone = progress === "完了";
  fs.mkdirSync(path.dirname(taskPath(id)));
  fs.writeFileSync(taskPath(id), `---\n${YAML.dump({
    id, title, status: isDone ? "done" : "todo", priority: "normal", progress_status: progress, due_date: due, deadline_date: null,
    list: null, parent, tags: [], sort_order: i + 1, delete_flag: 0, created_at: stamp, updated_at: stamp,
    completed_at: isDone ? new Date(Date.parse(stamp) - i * 60000).toISOString() : null, deleted_at: null,
  })}---\n`, "utf8");
});
const readTask = (id) => YAML.load(fs.readFileSync(taskPath(id), "utf8").split("---")[1]);

function fail(error) { console.error(error); app.exit(1); }
dialog.showMessageBox = async (...args) => fail(args.at(-1));
dialog.showErrorBox = (...args) => fail(args.join(" "));
setTimeout(() => fail("UI timeout"), 50000);

async function exercise(win) {
  win.setContentSize(1280, 720);
  const evaluate = (code) => win.webContents.executeJavaScript(code);
  async function waitFor(code) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(code)) return;
      await delay(100);
    }
    throw new Error(`${code} failed: ${await evaluate("document.body.innerText.slice(0,800)")}`);
  }
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const nav = (label) => evaluate(`[...document.querySelectorAll('.nav-item')].find((e) => e.textContent.includes(${JSON.stringify(label)})).click()`);
  const layout = (label) => click(`.list-layout button[aria-label="${label}"]`);
  const rows = () => evaluate("[...document.querySelectorAll('.task-list .task-row')].map((e) => e.dataset.taskId)");
  // 完了セクション内の順序は一覧取得側の仕様のため、ここでは含まれるタスクだけを見る
  const sectionRows = async () => { const all = await rows(); return [...all.slice(0, 5), ...all.slice(5).sort()]; };
  const headers = () => evaluate("[...document.querySelectorAll('.task-list .section-header')].map((e) => e.textContent.trim())");
  const shot = async (name) => {
    if (!shots) return;
    await delay(300);
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  const sort = (key) => evaluate(`(() => { const s = document.querySelector('.list-sort-select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(key)});
    s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  // ratio: 行のどの高さへ落とすか（0=上端、1=下端）
  const drag = (from, to, ratio) => evaluate(`(async () => {
    const row = (id) => document.querySelector('.task-row[data-task-id="' + id + '"]');
    const source = row(${JSON.stringify(from)}), target = row(${JSON.stringify(to)});
    const dataTransfer = new DataTransfer();
    const rect = target.getBoundingClientRect();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientY: rect.top + rect.height * ${ratio} }));
    const pause = () => new Promise((r) => setTimeout(r, 80));
    source.querySelector('.drag-handle').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    fire(source, 'dragstart'); await pause();
    const accepted = !fire(target, 'dragover'); await pause();
    fire(target, 'drop'); fire(source, 'dragend');
    return accepted;
  })()`);

  await waitFor("document.querySelectorAll('.task-list .task-row').length > 0 && !!document.querySelector('.list-layout')");
  await waitFor("document.querySelectorAll('.section-header--completed').length === 1");

  // 既定は従来のセクション別
  assert.equal(await evaluate("document.querySelector('.list-layout [aria-pressed=true]').textContent"), "セクション別");
  assert.deepEqual(await headers(), ["▾ 未着・仕掛 (3)", "▾ 保留 (2)", "▾ ✅ 完了 (2)"]);
  assert.deepEqual(await sectionRows(), ["T-0001", "T-0004", "T-0006", "T-0002", "T-0003", "T-0005", "T-0007"]);
  await shot("app_1_section");

  // 区切りなし: 見出しがなく、標準順で1つに並ぶ。完了は隠れる
  await layout("区切りなし");
  await waitFor("!!document.querySelector('.flat-list-heading')");
  assert.deepEqual(await headers(), []);
  assert.deepEqual(await rows(), ["T-0001", "T-0003", "T-0004", "T-0006"]);
  assert.equal(await evaluate("document.querySelector('.flat-list-heading span').textContent"), "5件");
  await click('.task-row[data-task-id="T-0001"] .expand-btn');
  assert.deepEqual(await rows(), ["T-0001", "T-0002", "T-0003", "T-0004", "T-0006"]);
  await shot("app_2_flat");

  // 完了も表示: 並び順に混ざり、親が見つからない警告は出ない
  await click(".flat-list-heading input");
  assert.deepEqual(await rows(), ["T-0001", "T-0002", "T-0007", "T-0003", "T-0004", "T-0005", "T-0006"]);
  assert.equal(await evaluate("document.querySelectorAll('.task-warning-mark').length"), 0);
  await shot("app_3_flat_completed");
  assert.equal(await drag("T-0006", "T-0005", 0.1), false, "完了タスクの前後にはドロップできない");
  await click(".flat-list-heading input");

  // 移動: 並び順だけが変わり、進捗と期限は変わらない
  const before = readTask("T-0006");
  assert.equal(await drag("T-0006", "T-0003", 0.1), true);
  await waitFor("[...document.querySelectorAll('.task-list .task-row')].map((e) => e.dataset.taskId).join() === 'T-0001,T-0002,T-0006,T-0003,T-0004'");
  const after = readTask("T-0006");
  assert.deepEqual([after.progress_status, String(after.due_date), after.parent], [before.progress_status, String(before.due_date), null]);
  assert(after.sort_order < readTask("T-0003").sort_order);
  // 中央へのドロップで子になる
  assert.equal(await drag("T-0004", "T-0003", 0.5), true);
  for (let i = 0; i < 50 && readTask("T-0004").parent !== "T-0003"; i++) await delay(100);
  assert.equal(readTask("T-0004").parent, "T-0003");
  await waitFor("[...document.querySelectorAll('.task-list .task-row')].map((e) => e.dataset.taskId).join() === 'T-0001,T-0002,T-0006,T-0003,T-0004'");

  // 日付順と、標準以外でのドラッグ無効
  await sort("date");
  assert.deepEqual((await rows()).filter((id) => ["T-0003", "T-0001", "T-0006"].includes(id)), ["T-0003", "T-0001", "T-0006"]);
  assert.equal(await evaluate("document.querySelectorAll('.task-row--draggable').length"), 0);
  await sort("order");

  // 日付ビューでも見出しをなくし、選択を引き継ぐ
  await nav("次の7日間");
  assert.deepEqual(await headers(), []);
  assert.equal(await evaluate("document.querySelector('.flat-list-heading span').textContent"), "5件");
  await nav("今日");
  assert.deepEqual(await headers(), []);
  await layout("セクション別");
  assert((await headers()).some((text) => text.includes("遅延")));
  await layout("区切りなし");

  // 完了・ゴミ箱・検索・ピックアップには切り替えを出さない
  for (const label of ["完了", "ゴミ箱"]) {
    await nav(label);
    assert.equal(await evaluate("!!document.querySelector('.list-layout, .flat-list-heading')"), false, label);
  }
  for (const label of ["検索", "ピックアップ"]) {
    await click(`.sb-icon[aria-label="${label}"]`);
    assert.equal(await evaluate("!!document.querySelector('.list-layout, .flat-list-heading')"), false, label);
  }
  await click('.sb-icon[aria-label="リスト"]');
  await nav("すべて");

  // 狭い幅ではアイコンだけになり、見出しに収まる
  await evaluate("document.querySelector('.main-pane').style.cssText = 'flex:none;width:320px'");
  const fit = await evaluate(`(() => { const h = document.querySelector('.main-header');
    return { label: getComputedStyle(document.querySelector('.list-layout button span')).display, over: h.scrollWidth - h.clientWidth, title: document.querySelector('.view-title').clientWidth }; })()`);
  assert.equal(fit.label, "none");
  assert(fit.over <= 0 && fit.title > 30, JSON.stringify(fit));
  await evaluate("document.querySelector('.main-pane').style.cssText = ''");

  // 再読み込み後も選択を保持し、セクション別へ戻せる
  win.webContents.reload();
  await delay(500);
  await waitFor("!!document.querySelector('.flat-list-heading')");
  assert.equal(await evaluate("document.querySelector('.flat-list-heading input').checked"), false);
  await layout("セクション別");
  // 親が別の進捗にいる子は、従来どおり自分の進捗のセクションに表示する
  assert.deepEqual(await sectionRows(), ["T-0001", "T-0006", "T-0004", "T-0002", "T-0003", "T-0005", "T-0007"]);
  console.log("PASS: section default, flat, completed mix, drag, date sort, date views, hidden views, narrow, persistence");
  app.exit(0);
}

app.once("browser-window-created", (_, win) => {
  if (shots) {
    // 描画結果を取得できるよう、利用者の画面の外に表示する
    win.setPosition(-5000, 0);
    win.showInactive();
  } else {
    win.on("show", () => win.hide());
    win.hide();
  }
  win.webContents.once("did-finish-load", () => exercise(win).catch(fail));
});
process.argv.push("--project", root);
require("../../src/main/main");
