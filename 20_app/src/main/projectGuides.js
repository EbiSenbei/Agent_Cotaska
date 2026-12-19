const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { isUtf8 } = require("node:buffer");
const text = require("./projectGuideText");

const VERSION = 1;
const START = "<!-- cotaska:guide ";
const END = "<!-- /cotaska:guide -->";
const checksum = (s) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");

function mergeGuide(previous, kind, body, append) {
  const eol = previous.includes("\r\n") ? "\r\n" : "\n";
  const block = [
    `${START}${kind} v${VERSION} ${checksum(body)} -->`, body, END,
  ].join("\n").replaceAll("\n", eol);
  if (!previous.includes(START) && !previous.includes(END)) {
    if (!append) throw new Error("既存の文書を保護しました。「保存先の同名文書にも追記を許可する」で追記できます。");
    return previous + (previous ? eol + eol : "") + block + eol;
  }

  // A second block or a damaged boundary makes the replacement range ambiguous.
  const start = previous.indexOf(START);
  const end = previous.indexOf(END);
  const match = previous.slice(start, end).match(/^<!-- cotaska:guide (\S+) v(\d+) ([a-f0-9]{64}) -->\r?\n([\s\S]*?)\r?\n$/);
  if (!match || start < 0 || end <= start || previous.lastIndexOf(START) !== start ||
      previous.lastIndexOf(END) !== end || match[1] !== kind) {
    throw new Error("別の案内または不明な生成範囲があるため変更しませんでした。");
  }
  if (Number(match[2]) > VERSION) throw new Error("新しい版のため変更しませんでした。");
  if (checksum(match[4]) !== match[3]) throw new Error("生成範囲内の編集を保護しました。独自の記述を範囲外へ移してください。");
  return previous.slice(0, start) + block + previous.slice(end + END.length);
}

function readDocument(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("通常ファイル以外は変更できません。");
  const bytes = fs.readFileSync(file);
  if (!isUtf8(bytes) || bytes.includes(0)) throw new Error("UTF-8の文書だけを更新できます。");
  return bytes.toString("utf8");
}

function saveDocument(file, kind, body, append) {
  const previous = readDocument(file);
  const next = mergeGuide(previous ?? "", kind, body, previous === null || append);
  if (previous === next) return "変更なし";
  if (previous === null) {
    fs.writeFileSync(file, next, { flag: "wx" });
    return "作成";
  }
  const temp = path.join(path.dirname(file), `.cotaska-${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, "wx", fs.statSync(file).mode);
  try {
    try { fs.writeFileSync(fd, next); } finally { fs.closeSync(fd); }
    if (readDocument(file) !== previous) throw new Error("他の編集を検出しました。再実行してください。");
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return "更新";
}

function generateGuides(project, options = {}) {
  const { rootDir, projectId } = project;
  const results = [];
  const save = (folder, name, kind, body, append = options.append === true) => {
    const file = path.join(folder, name);
    try {
      results.push({ file, action: saveDocument(file, kind, body, append) });
      return true;
    } catch (err) {
      results.push({ file, error: err.message });
      return false;
    }
  };

  const template = options.template !== false &&
    save(rootDir, "TASK_TEMPLATE.md", "template", text.template());
  if (options.rules !== false) {
    const rules = save(rootDir, "AGENTS.md", "rules", text.rules(template));
    save(rootDir, "README.md", "overview", text.overview(rules, template));
    if (options.developmentRoot && rules) {
      try {
        const root = fs.realpathSync(rootDir);
        const dev = fs.realpathSync(options.developmentRoot);
        const relative = path.relative(dev, root);
        if (relative) {
          const first = path.relative(root, dev).split(path.sep)[0].toLowerCase();
          if (path.isAbsolute(relative)) throw new Error("同じドライブの開発ルートを選択してください。");
          if (["tasks", "archive", "ai-chat"].includes(first)) throw new Error("管理データ内には案内を置けません。");
          const link = relative.split(path.sep).map(s => encodeURIComponent(s)
            .replaceAll("(", "%28").replaceAll(")", "%29")).join("/") + "/AGENTS.md";
          save(dev, "AGENTS.md", "link-" + checksum(projectId), text.referral(link), true);
        }
      } catch (err) {
        results.push({ file: options.developmentRoot, error: err.message });
      }
    }
  }
  return results;
}

module.exports = { generateGuides };
