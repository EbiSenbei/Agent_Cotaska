import React, { useEffect, useRef, useState } from "react";
import "../styles/project-guides.css";

export default function ProjectGuidesDialog({ project, onOpened, onClose }) {
  const dialog = useRef(null);
  const [options, setOptions] = useState({ rules: true, template: true, link: false, append: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState(null);
  const enabled = options.rules || options.template;

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function option(key, title, hint, disabled = false) {
    return <label>
      <input type="checkbox" checked={options[key]} disabled={disabled}
        onChange={event => {
          const next = { ...options, [key]: event.target.checked };
          if (!next.rules) next.link = false;
          if (!next.rules && !next.template) next.append = false;
          setOptions(next);
          setResults(null);
          setError("");
        }} />
      <span>{title}<small>{hint}</small></span>
    </label>;
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResults(null);
    try {
      const api = window.cotaskaAPI.projects;
      const result = project
        ? await api.generateGuides({ ...options, projectSessionId: project.projectSessionId })
        : await api.chooseAndCreate({ ...options, name: "cotaska" });
      if (result.canceled) return;
      if (!result.ok) setError(result.error || "処理できませんでした。");
      else if (project) setResults(result.guideResults);
      else onOpened(result.project);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="project-guides" aria-labelledby="guide-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <h2 id="guide-title">{project ? "AIエージェント連携" : "新しいプロジェクトを作成"}</h2>
      <p>{project ? project.path : "保存先は次の画面で選択します。AI連携が不要な場合はチェックを外してください。"}</p>
      <fieldset disabled={busy}>
        <legend>{project ? "文書の生成・更新" : "AIエージェント連携"}</legend>
        {option("rules", "運用ルールを生成する", "README.md と AGENTS.md にタスクの管理方法を記載します。")}
        {option("template", "タスクひな形を生成する", "TASK_TEMPLATE.md に登録用の記入例を用意します。")}
        {option("link", "開発ルートの AGENTS.md に案内を追加する",
          "開発フォルダを別途選択します。既存の指示を残して追記し、ファイルがなければ作成します。", !options.rules)}
        {option("append", "保存先の同名文書にも追記を許可する",
          "生成範囲がない自作文書が対象です。通常は変更しません。", !enabled)}
      </fieldset>
      {project && <p>更新対象はCotaskaの生成範囲だけです。手修正がある範囲は保護します。</p>}
      {error && <p role="alert">{error}</p>}
      {results && <ul aria-live="polite">{results.map(item =>
        <li key={item.file} className={item.error ? "warning" : ""}>
          <strong>{item.error || item.action}</strong> {item.file}
        </li>)}</ul>}
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>{results ? "閉じる" : "キャンセル"}</button>
        <button type="submit" disabled={busy || (!!project && !enabled)}>
          {busy ? "処理中…" : project ? "生成・更新する" : "保存先を選択"}
        </button>
      </footer>
    </form>
  </dialog>;
}
