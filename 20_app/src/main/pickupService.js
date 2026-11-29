const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const yaml = require("js-yaml");
const matter = require("gray-matter");

const fileName = "pickup.yaml";
const taskIdPattern = /^T-\d+$/;

function normalizeCreatedAt(value) {
  if (value == null || value === "") return null;
  if (!(value instanceof Date) && typeof value !== "string") throw new Error("タスクの登録日時が不正です。");
  return new Date(value).toISOString();
}

function readPickupFile(file) {
  let source;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error("通常ファイルではありません。");
    source = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`ピックアップを読み込めません: ${error.message}`);
  }
  try {
    const data = yaml.load(source);
    if (data?.schemaVersion !== 1 || !Array.isArray(data.items)) throw new Error("未対応の保存形式です。");
    const ids = new Set();
    return data.items.map((item) => {
      if (typeof item?.taskId !== "string" || !taskIdPattern.test(item.taskId) || ids.has(item.taskId) ||
          (item.createdAt !== null && !(item.createdAt instanceof Date) && typeof item.createdAt !== "string")) {
        throw new Error("タスクIDまたは登録日時が不正です。");
      }
      ids.add(item.taskId);
      return { taskId: item.taskId, createdAt: normalizeCreatedAt(item.createdAt) };
    });
  } catch (error) {
    throw new Error(`ピックアップを読み込めません: ${error.message}`);
  }
}

function writePickupFile(file, items) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, yaml.dump({ schemaVersion: 1, items }), { encoding: "utf8", flag: "wx", flush: true });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw new Error(`ピックアップを保存できません: ${error.message}`);
  }
}

function sameTask(task, item) {
  if (!task || task.is_invalid || task.id !== item.taskId) return false;
  try { return normalizeCreatedAt(task.created_at) === item.createdAt; }
  catch { return false; }
}

function hasArchivedTask(project, item) {
  const file = path.join(project.archiveDir, item.taskId, `${item.taskId}.md`);
  try { return fs.lstatSync(file).isFile() && sameTask(matter(fs.readFileSync(file, "utf8")).data, item); }
  catch { return false; }
}

function createPickupService({ getProject, findTask, onChanged }) {
  let projectSessionId;
  let revision = 0;
  let items = [];

  function open(request) {
    const project = getProject();
    if (request?.projectSessionId !== project.projectSessionId || !project.projectSessionId) {
      throw new Error("プロジェクトが変更されました。再操作してください。");
    }
    if (projectSessionId !== project.projectSessionId) {
      projectSessionId = project.projectSessionId;
      revision = 0;
      items = [];
    }
    const stored = readPickupFile(project.pickupFile) ?? [];
    if (JSON.stringify(stored) !== JSON.stringify(items)) {
      items = stored;
      revision += 1;
    }
    return project;
  }

  function save(project, next) {
    if (JSON.stringify(next) === JSON.stringify(items)) return;
    writePickupFile(project.pickupFile, next);
    items = next;
    revision += 1;
    onChanged({ projectSessionId, revision });
  }

  function withoutArchived(project) {
    return items.filter(item => sameTask(findTask(item.taskId), item) || !hasArchivedTask(project, item));
  }

  function snapshot(warning) {
    const activeTasks = [];
    const completedTasks = [];
    for (const item of items) {
      const task = findTask(item.taskId);
      if (!sameTask(task, item) || Number(task.delete_flag) === 1) continue;
      (task.status === "done" ? completedTasks : activeTasks).push(task);
    }
    return { projectSessionId, revision, activeTasks, completedTasks, warning };
  }

  return {
    getState(request) {
      const project = open(request);
      let warning;
      try { save(project, withoutArchived(project)); }
      catch (error) { warning = error.message; }
      return snapshot(warning);
    },
    setPicked(request) {
      const project = open(request);
      const { taskId, picked } = request;
      if (typeof taskId !== "string" || !taskIdPattern.test(taskId) || typeof picked !== "boolean") {
        throw new Error("ピックアップの要求が不正です。");
      }
      const task = findTask(taskId);
      if (!task || task.is_invalid || Number(task.delete_flag) === 1) throw new Error("対象のタスクは利用できません。");
      const current = withoutArchived(project);
      const existing = current.find(item => sameTask(task, item));
      if (picked && !existing) {
        if (task.status === "done") throw new Error("完了済みのタスクは追加できません。");
        save(project, [...current.filter(item => item.taskId !== taskId), { taskId, createdAt: normalizeCreatedAt(task.created_at) }]);
      } else {
        save(project, picked ? current : current.filter(item => item !== existing));
      }
      return snapshot();
    },
    reorder(request) {
      const project = open(request);
      const { taskIds } = request;
      const activeIds = new Set(snapshot().activeTasks.map(task => task.id));
      if (request.revision !== revision || !Array.isArray(taskIds) || taskIds.length !== activeIds.size ||
          new Set(taskIds).size !== taskIds.length || !taskIds.every(id => activeIds.has(id))) {
        throw new Error("作業順または対象タスクが変更されました。最新の一覧で再操作してください。");
      }
      const byId = new Map(items.map(item => [item.taskId, item]));
      let index = 0;
      save(project, withoutArchived(project).map(item => activeIds.has(item.taskId) ? byId.get(taskIds[index++]) : item));
      return snapshot();
    },
  };
}

module.exports = { createPickupService, fileName, readPickupFile, writePickupFile };
