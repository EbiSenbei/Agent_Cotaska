const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPickupService, readPickupFile } = require("../../src/main/pickupService");
const context = require("../../src/main/projectContext");
const tasks = require("../../src/main/taskService");

let directory;
let project;
let service;
let notify;

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "cotaska-pickup-"));
  fs.mkdirSync(path.join(directory, "tasks"));
  fs.writeFileSync(path.join(directory, "settings.yaml"), "{}");
  project = context.setCurrent(directory, { projectId: "test", name: "test" });
  await tasks.openTaskService();
  notify = vi.fn();
  service = createPickupService({ getProject: context.getCurrent, findTask: tasks.getPickupTaskById, onChanged: notify });
});

afterEach(() => {
  vi.restoreAllMocks();
  context.clear();
  fs.rmSync(directory, { recursive: true, force: true });
});

const request = (extra) => ({ projectSessionId: project.projectSessionId, ...extra });
const getState = () => service.getState(request());
const pick = (task, picked = true) => service.setPicked(request({ taskId: task.id, picked }));
const activeIds = state => state.activeTasks.map(task => task.id);

test("プロジェクト内の選択順だけを保存し、隠れた枠とタスクファイルを保持する", async () => {
  const a = tasks.addTask({ title: "親", list: "A", priority: "high" });
  const b = tasks.addTask({ title: "子", parent: a.id, list: "A" });
  const c = tasks.addTask({ title: "別リスト", list: "B" });
  expect(fs.existsSync(project.pickupFile)).toBe(false);
  const files = [a, b, c].map(task => tasks.getTaskFilePath(task.id));
  const original = files.map(file => fs.readFileSync(file, "utf8"));
  expect(activeIds(pick(a))).toEqual([a.id]);
  pick(b);
  pick(c);
  pick(a);
  expect(notify).toHaveBeenCalledTimes(3);
  const initial = getState();
  service.reorder(request({ revision: initial.revision, taskIds: [b.id, a.id, c.id] }));
  expect(files.map(file => fs.readFileSync(file, "utf8"))).toEqual(original);

  tasks.completeTask(b.id);
  const state = getState();
  expect(state.completedTasks.map(task => task.id)).toEqual([b.id]);
  expect(() => service.reorder(request({ revision: initial.revision, taskIds: [c.id, a.id] }))).toThrow(/変更/);
  expect(() => service.reorder(request({ revision: state.revision, taskIds: [a.id, a.id] }))).toThrow(/変更/);
  service.reorder(request({ revision: state.revision, taskIds: [c.id, a.id] }));
  tasks.reopenTask(b.id);
  await tasks.openTaskService();
  expect(activeIds(getState())).toEqual([b.id, c.id, a.id]);
  expect(activeIds(pick(c, false))).toEqual([b.id, a.id]);
  expect(tasks.getTaskById(c.id)).not.toBeNull();
  expect(activeIds(pick(c))).toEqual([b.id, a.id, c.id]);
});

test("ゴミ箱復元では枠を復活させ、アーカイブで登録を除去する", () => {
  const task = tasks.addTask({ title: "対象" });
  pick(task);
  tasks.trashTask(task.id);
  expect(activeIds(getState())).toEqual([]);
  expect(readPickupFile(project.pickupFile)).toHaveLength(1);
  tasks.restoreTask(task.id);
  expect(activeIds(getState())).toEqual([task.id]);
  tasks.trashTask(task.id);
  tasks.deleteTask(task.id);
  const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("archive cleanup failure"); });
  const failedCleanup = getState();
  expect(activeIds(failedCleanup)).toEqual([]);
  expect(failedCleanup.warning).toMatch(/archive cleanup failure/);
  expect(readPickupFile(project.pickupFile)).toHaveLength(1);
  rename.mockRestore();
  expect(activeIds(getState())).toEqual([]);
  expect(readPickupFile(project.pickupFile)).toEqual([]);
});

test("一時欠落の登録は保持し、同じIDでも作成日時の異なるタスクへは引き継がない", async () => {
  const task = tasks.addTask({ title: "対象" });
  pick(task);
  const file = tasks.getTaskFilePath(task.id);
  const content = fs.readFileSync(file, "utf8");
  fs.renameSync(file, `${file}.hold`);
  await tasks.openTaskService();
  expect(activeIds(getState())).toEqual([]);
  expect(readPickupFile(project.pickupFile)).toHaveLength(1);
  fs.writeFileSync(file, content.replace(/^created_at: .*$/m, "created_at: '2001-01-01T00:00:00.000Z'"));
  await tasks.openTaskService();
  expect(activeIds(getState())).toEqual([]);
  fs.writeFileSync(file, content);
  await tasks.openTaskService();
  expect(activeIds(getState())).toEqual([task.id]);
});

test("保存失敗、破損、同一プロジェクトのセッション切替で確定データを守る", () => {
  const a = tasks.addTask({ title: "既存" });
  const b = tasks.addTask({ title: "追加候補" });
  pick(a);
  const file = project.pickupFile;
  const oldRequest = request();
  const committed = fs.readFileSync(file, "utf8");
  const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("save failure"); });
  expect(() => pick(b)).toThrow(/save failure/);
  rename.mockRestore();
  expect(fs.readFileSync(file, "utf8")).toBe(committed);
  expect(activeIds(getState())).toEqual([a.id]);
  fs.writeFileSync(file, "schemaVersion: 2\nitems: []\n");
  expect(() => pick(b)).toThrow(/未対応/);
  expect(fs.readFileSync(file, "utf8")).toMatch(/^schemaVersion: 2/);
  fs.writeFileSync(file, committed);
  context.renewSession();
  project = context.getCurrent();
  expect(() => service.getState(oldRequest)).toThrow(/プロジェクトが変更/);
  expect(activeIds(getState())).toEqual([a.id]);
});
