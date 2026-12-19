const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const YAML = require("js-yaml");
const context = require("../../src/main/projectContext");
const projects = require("../../src/main/projectService");
const tasks = require("../../src/main/taskService");
const { generateGuides } = require("../../src/main/projectGuides");

let base, root;
const read = (name, dir = root) => fs.readFileSync(path.join(dir, name), "utf8");
const write = (name, body, dir = root) => fs.writeFileSync(path.join(dir, name), body);
const run = (options) => generateGuides(context.getCurrent(), options);

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "cotaska-guides-"));
  root = path.join(base, "管理 #1 (日本語)", "タスク");
  projects.configure(path.join(base, "profile"));
});
afterEach(() => {
  context.clear();
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

test.each([[false, false], [true, false], [false, true], [true, true]])(
  "運用ルール %s・ひな形 %s で出力を選択し、無効な参照を残さない", (rules, template) => {
    const result = projects.createProject(root, "test", { rules, template });
    expect(result.guideResults).toHaveLength(Number(rules) * 2 + Number(template));
    expect(fs.existsSync(path.join(root, "AGENTS.md"))).toBe(rules);
    expect(fs.existsSync(path.join(root, "README.md"))).toBe(rules);
    expect(fs.existsSync(path.join(root, "TASK_TEMPLATE.md"))).toBe(template);
    expect(fs.existsSync(path.join(base, "AGENTS.md"))).toBe(false);
    if (rules) {
      expect(read("AGENTS.md").includes("TASK_TEMPLATE.md")).toBe(template);
      expect(read("README.md").includes("TASK_TEMPLATE.md")).toBe(template);
      if (!template) expect(read("AGENTS.md")).toContain("progress_status: 未着");
    }
  });

test("初期設定のひな形で親1件・子3件を登録し、再読込と次の採番を確認する", async () => {
  expect(projects.createProject(root, "test").guideResults).toHaveLength(3);
  expect((await tasks.openTaskService()).taskCount).toBe(0);
  const example = read("TASK_TEMPLATE.md").split("```markdown\n")[1].split("\n```")[0];
  const titles = ["ログイン画面の実装", "設計", "実装", "テスト"];
  titles.forEach((title, i) => {
    const id = "T-000" + (i + 1);
    fs.mkdirSync(path.join(root, "tasks", id));
    write("tasks/" + id + "/" + id + ".md", example.replace("T-0001", id)
      .replace("ログイン画面を実装する", title).replace("sort_order: 1", "sort_order: " + (i + 1))
      .replace("parent: null", i ? "parent: T-0001" : "parent: null"));
  });
  await tasks.openTaskService();
  projects.openProject(root);
  await tasks.openTaskService();
  const index = YAML.load(read("tasks/_index.yaml"));
  expect(index.tasks.map(t => t.title)).toEqual(titles);
  expect(index.next_task_id).toBe(5);
  expect(tasks.getTasksByParent("T-0001")).toHaveLength(3);
  expect(tasks.getAllTasks().every(t => !t.is_invalid && t.status === "todo" && t.progress_status === "未着")).toBe(true);
  expect(tasks.addTask({ title: "次のタスク" }).id).toBe("T-0005");
});

test("既存案件でも開発ルートの案内が正しく解決され、繰り返しても重複しない", () => {
  projects.createProject(root, "test", { rules: false, template: false });
  projects.openProject(root);
  const prefix = "\uFEFF# 既存の指示\r\n";
  write("AGENTS.md", prefix, base);
  const options = { developmentRoot: base };
  expect(run(options).every(item => !item.error)).toBe(true);
  const first = read("AGENTS.md", base);
  const link = first.match(/\]\(([^)]+)\)/)[1];
  expect(path.resolve(base, decodeURIComponent(link))).toBe(path.join(root, "AGENTS.md"));
  expect(first.startsWith(prefix)).toBe(true);
  expect(first).not.toMatch(/(?<!\r)\n/);
  expect(run(options).every(item => item.action === "変更なし")).toBe(true);
  expect(read("AGENTS.md", base)).toBe(first);
  projects.createProject(path.join(base, "other"), "other", options);
  expect(read("AGENTS.md", base)).toBe(first);
});

test("開発ルートが同じなら自己参照せず、タスク領域には書き込まない", () => {
  projects.createProject(root, "test", { developmentRoot: root });
  expect(read("AGENTS.md")).not.toContain("AGENTS.md");
  expect(run({ developmentRoot: path.join(root, "tasks") }).at(-1).error).toBeTruthy();
  expect(fs.existsSync(path.join(root, "tasks", "AGENTS.md"))).toBe(false);
});

test("独自文書は同意時のみ追記し、版更新でも前後の文章とタスクを維持する", () => {
  fs.mkdirSync(root, { recursive: true });
  write("AGENTS.md", "# 開発方針");
  const created = projects.createProject(root, "test", { developmentRoot: base });
  expect(created.guideResults.some(item => item.error)).toBe(true);
  expect(read("AGENTS.md")).toBe("# 開発方針");
  expect(fs.existsSync(path.join(base, "AGENTS.md"))).toBe(false);
  expect(read("README.md")).not.toContain("AGENTS.md");
  const index = read("tasks/_index.yaml");
  run({ append: true, template: false });
  const older = read("AGENTS.md").replace("rules v1 ", "rules v0 ") + "\n独自指示";
  write("AGENTS.md", older);
  run();
  const updated = read("AGENTS.md");
  expect(updated).toMatch(/^# 開発方針[\s\S]*rules v1 [\s\S]*TASK_TEMPLATE.md[\s\S]*独自指示$/);
  expect(read("tasks/_index.yaml")).toBe(index);
});

test.each(["編集", "新しい版", "境界欠落", "重複"])("%s は自動更新しない", scenario => {
  projects.createProject(root);
  const old = read("AGENTS.md");
  const modified = {
    編集: old.replace("対象の確認", "固有の指示"),
    新しい版: old.replace("rules v1 ", "rules v99 "),
    境界欠落: old.replace("<!-- /cotaska:guide -->", ""),
    重複: old + old,
  }[scenario];
  write("AGENTS.md", modified);
  expect(run({ append: true }).some(item => item.error)).toBe(true);
  expect(read("AGENTS.md")).toBe(modified);
});

test("保存に失敗しても元の文書とタスクを変えず再実行できる", () => {
  projects.createProject(root);
  const old = read("AGENTS.md");
  const index = read("tasks/_index.yaml");
  vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("EACCES"); });
  expect(run({ template: false }).some(item => item.error === "EACCES")).toBe(true);
  expect(read("AGENTS.md")).toBe(old);
  expect(read("tasks/_index.yaml")).toBe(index);
  expect(fs.readdirSync(root).some(n => n.endsWith(".tmp"))).toBe(false);
  expect(run({ template: false }).every(item => !item.error)).toBe(true);
});

test("UTF-8以外の文書を保護し、ひな形を置けない時は規則に例を含める", () => {
  fs.mkdirSync(root, { recursive: true });
  const bytes = Buffer.from([0xff, 0xfe, 65, 0]);
  write("TASK_TEMPLATE.md", bytes);
  const result = projects.createProject(root, "test", { append: true });
  expect(result.guideResults.filter(item => item.error)).toHaveLength(1);
  expect(fs.readFileSync(path.join(root, "TASK_TEMPLATE.md"))).toEqual(bytes);
  expect(read("AGENTS.md")).toContain("progress_status: 未着");
  expect(read("AGENTS.md")).not.toContain("TASK_TEMPLATE.md");
});

test("開発ルートを明示しても運用ルールが無効なら書き込まない", () => {
  projects.createProject(root, "test", { rules: false, developmentRoot: base });
  expect(fs.existsSync(path.join(base, "AGENTS.md"))).toBe(false);
});

test("管理領域外のファイルにリンクされた文書を変更しない", () => {
  fs.mkdirSync(root, { recursive: true });
  write("other.md", "保護対象", base);
  fs.linkSync(path.join(base, "other.md"), path.join(root, "AGENTS.md"));
  const result = projects.createProject(root, "test", { append: true });
  expect(result.guideResults.some(item => item.error)).toBe(true);
  expect(read("other.md", base)).toBe("保護対象");
});
