// Run after npm run build: electron tests/electron/projectGuides.cjs
// Use a separate profile and real preload/IPC. Only native dialogs are automated.
const { app, dialog } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const YAML = require("js-yaml");
const { setTimeout: delay } = require("node:timers/promises");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "cotaska-guide-ui-"));
const profile = path.join(base, "profile");
const dev = path.join(base, "開発 ルート");
const root = path.join(dev, "00_mgt", "Cotaska");
fs.mkdirSync(profile);
fs.mkdirSync(root, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
const originalPath = app.getPath.bind(app);
app.getPath = key => key === "startMenu" ? profile : originalPath(key);
process.env.NODE_ENV = "test";
assert(!process.argv.includes("--project"));

const choices = [root, null, root, dev];
dialog.showOpenDialog = async (owner) => {
  assert(owner?.webContents);
  const folder = choices.shift();
  return { canceled: !folder, filePaths: folder ? [folder] : [] };
};
function fail(error) { console.error(error); app.exit(1); }
dialog.showMessageBox = async (...args) => fail(args.at(-1));
dialog.showErrorBox = fail;
setTimeout(() => fail("UI timeout"), 45000);

async function exercise(win) {
  const evaluate = code => win.webContents.executeJavaScript(code);
  async function waitFor(code) {
    for (let i = 0; i < 120; i++) {
      if (await evaluate(code)) return;
      await delay(100);
    }
    throw new Error(code + " failed: " + await evaluate("document.body.innerText.slice(0,500)"));
  }
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  await waitFor("!!document.querySelector('.project-selector-actions')");
  await click(".project-selector-actions button:last-child");
  await waitFor("!!document.querySelector('dialog[open]')");
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('dialog input'), x=>x.checked)"), [true,true,false,false]);
  await click("dialog label:nth-of-type(3) input");
  await click("dialog button[type=submit]");
  await waitFor("!!document.querySelector('dialog button[type=submit]:enabled')");
  assert.equal(choices.length, 2);
  assert.deepEqual(fs.readdirSync(root), []);
  await click("dialog button[type=submit]");
  await waitFor("!!document.querySelector('.project-switcher-button')");
  assert.equal(choices.length, 0);
  for (const name of ["README.md", "AGENTS.md", "TASK_TEMPLATE.md"]) {
    assert(fs.existsSync(path.join(root, name)));
  }
  assert(fs.readFileSync(path.join(dev, "AGENTS.md"), "utf8").includes("00_mgt/Cotaska/AGENTS.md"));
  const file = path.join(root, "AGENTS.md");
  fs.appendFileSync(file, "\n独自の指示");
  await click(".project-switcher-button");
  await click(".project-switcher-menu button:first-child");
  await waitFor("!!document.querySelector('dialog[open]')");
  await click("dialog label:nth-of-type(2) input");
  await click("dialog button[type=submit]");
  await waitFor("document.querySelectorAll('dialog li').length === 2");
  assert.equal(await evaluate("document.querySelectorAll('dialog .warning').length"), 0);
  const next = fs.readFileSync(file, "utf8");
  assert(next.endsWith("独自の指示") && !next.includes("TASK_TEMPLATE.md"));
  await click("dialog button[type=button]");
  await waitFor("!document.querySelector('dialog')");
  const stale = await evaluate("window.cotaskaAPI.projects.generateGuides({ projectSessionId: 'stale' })");
  assert.equal(stale.ok, false);
  const sample = next.split("```markdown\n")[1].split("\n```")[0];
  for (const [i, title] of ["ログイン画面の実装", "設計", "実装", "テスト"].entries()) {
    const id = "T-000" + (i + 1);
    const dir = path.join(root, "tasks", id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, id + ".md"), sample.replace("T-0001", id)
      .replace("ログイン画面を実装する", title).replace("sort_order: 1", "sort_order: " + (i + 1))
      .replace("parent: null", i ? "parent: T-0001" : "parent: null"));
  }
  await waitFor("window.cotaskaAPI.tasks.getAll().then(items => items.length === 4)");
  const items = await evaluate("window.cotaskaAPI.tasks.getAll()");
  assert.equal(items.filter(t => t.parent === "T-0001").length, 3);
  assert(items.every(t => t.status === "todo" && t.progress_status === "未着"));
  const readIndex = () => YAML.load(fs.readFileSync(path.join(root, "tasks/_index.yaml"), "utf8"));
  for (let i = 0; i < 50 && readIndex().next_task_id !== 5; i++) await delay(100);
  assert.equal(readIndex().next_task_id, 5);
  console.log("PASS: cancel, create, relative link, existing project update, custom instructions, live task import");
  app.exit(0);
}

app.once("browser-window-created", (_, win) => {
  win.on("show", () => win.hide());
  win.hide();
  win.webContents.once("did-finish-load", () => exercise(win).catch(fail));
});
require("../../src/main/main");
