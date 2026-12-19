const YAML = require("js-yaml");

function taskExample() {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const fields = {
    id: "T-0001", title: "ログイン画面を実装する", status: "todo", priority: "medium",
    progress_status: "未着", due_date: null, deadline_date: null, list: null, parent: null,
    tags: [], sort_order: 1, delete_flag: 0, created_at: timestamp, updated_at: timestamp,
    completed_at: null, deleted_at: null,
  };
  return [
    "```markdown", "---", YAML.dump(fields).trimEnd(), "---", "",
    "## 目的", "登録済みの利用者がログインできるようにする。", "",
    "## 完了条件", "正しい入力でログインでき、誤入力時に案内が表示される。", "```",
  ].join("\n");
}

function template() {
  return `# Cotaska タスクひな形

コード枠の中だけを1件分のファイルとして使います。この文書自体はタスクではありません。
保存先はこの文書のあるフォルダを基準に \`tasks/T-XXXX/T-XXXX.md\` とします。
例のID・表示順・日時・タイトル・本文を実際の値に置き換え、子タスクには親のIDを指定します。

${taskExample()}`;
}

function rules(hasTemplate) {
  return `# Cotaska タスク管理

タスクの追加・変更・完了・削除の依頼には、このファイルのあるフォルダを基準に次の手順を使う。

## 対象の確認

1. project.yaml で対象を確認し、tasks/_index.yaml で類似タスクと next_task_id を確認する。
2. 正本は各タスクのMarkdown。既存タスクの変更前に対象の正本を開き、元の配置と本文を維持する。
3. lists.yaml のリストとタグを使う。指定がなければ list は null、tags は空配列とする。

## 追加

- 利用できる場合はCotaskaの登録機能を使う。ファイルで登録する場合は次の手順を守る。
- tasks/ と archive/ の使用済みIDを確認し、next_task_id と既存最大番号＋1の大きい方から採番する。番号は最低4桁でゼロ埋めする。
- 1件ずつ未使用の \`tasks/T-XXXX/T-XXXX.md\` を新規作成する。フォルダ名・ファイル名の幹・idを一致させ、競合したら再採番する。既存ファイルは上書きしない。
- 親を先に作成し、子の parent に実在する親IDを入れる。最上位は null。循環禁止、親を含め最大5階層。
- YAMLの全項目を含め、sort_order は既存最大値の次、created_at と updated_at は現在のUTC日時を引用符付きで記録する。日付は YYYY-MM-DD または null。本文に目的・完了条件・関連資料を記す。

${hasTemplate ? "新規登録は [タスクひな形](./TASK_TEMPLATE.md) を参照する。" : "以下は記入例。ID、日時、順序、タイトルと本文を実際の値に置き換える。\n\n" + taskExample()}

## 更新と反映

- id と created_at は維持し、変更時に updated_at を更新する。未完了は status が todo、progress_status は未着・仕掛・保留のいずれか。確認待ちは保留とする。
- 完了指示を受けたら status を done、progress_status を完了、completed_at を現在のUTC日時にする。due_date が空なら現地の完了日を使う。再開時は todo・仕掛に戻し completed_at を null にする。
- 削除やアーカイブはCotaskaの機能を使い、正本や添付を直接消さない。
- tasks/_index.yaml は生成物。手編集しない。アプリの自動反映または再起動後にID・タイトル・状態と親子関係を確認する。確認できなければ未確認事項と登録IDを報告する。`;
}

function overview(hasRules, hasTemplate) {
  return [
    "# Cotaska プロジェクト", "",
    "Cotaskaでこのフォルダを開くと、タスクの登録・整理・進捗確認ができます。", "",
    "- project.yaml はプロジェクト情報、settings.yaml は設定、lists.yaml はリストとタグです。",
    "- tasks/ にタスクのMarkdown、archive/ にアーカイブを保存します。tasks/_index.yaml は自動生成されます。",
    "- ai.sqlite と ai-chat/ はAI連携用です。データベースやインデックスは直接編集しないでください。",
    "", "## AIへの依頼", "",
    ...(hasRules ? ["[運用ルール](./AGENTS.md) を参照してタスクを追加するよう依頼してください。"] : []),
    ...(hasTemplate ? ["[タスクひな形](./TASK_TEMPLATE.md) に1件分の記入例があります。"] : []),
    "左下のプロジェクトメニュー「AIエージェント連携」から文書を更新できます。独自の指示は生成範囲の外に追記してください。",
  ].join("\n");
}

function referral(relativePath) {
  return `## Cotaska タスク管理

タスクの追加・変更・完了・削除を依頼されたら、最初に [Cotaskaの運用ルール](${relativePath}) を読み、そのフォルダのタスクを操作する。独自のタスク一覧を作らない。`;
}

module.exports = { template, rules, overview, referral };
