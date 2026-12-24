// Claude Code連携で、Cotaskaのスレッドと Claude セッションの会話をつなぐ処理。
// SDK の query() は resume を渡さない限り毎回新しい会話になる。
const { buildRecoveryTranscript } = require("./codexThreadRecovery");

const RECOVERY_NOTICE = "以前のClaude Codeセッションを再開できなかったため、直近の会話を引き継いだ新しいセッションで応答を保存しました。";

function isMissingClaudeSessionError(error) {
  return /no conversation found with session id/i.test(String(error?.message || error || ""));
}

function isMissingClaudeSessionResult(message) {
  return message?.type === "result" && Boolean(message.is_error)
    && (message.errors || []).some(isMissingClaudeSessionError);
}

// セッションに最後に届いた実行より後の会話（別の連携先でのやり取りなど）を返す。
function selectMessagesOutsideSession(messages = [], runs = [], sessionId) {
  if (!sessionId) return messages;
  const sessionRunIds = new Set(runs
    .filter((run) => run.claude_session_id === sessionId)
    .map((run) => run.run_id));
  let lastSharedIndex = -1;
  messages.forEach((message, index) => {
    if (sessionRunIds.has(message.codex_run_id)) lastSharedIndex = index;
  });
  return messages.slice(lastSharedIndex + 1);
}

function buildClaudePrompt(messages, currentPrompt, excludeMessageId) {
  const transcript = buildRecoveryTranscript(messages, { excludeMessageId });
  if (!transcript) return currentPrompt;
  return [
    "## これまでの会話",
    "Cotaskaの同じスレッドに保存されている直近の会話です。過去の会話として扱い、現在の依頼に回答してください。",
    transcript,
    "## 現在の依頼",
    currentPrompt,
  ].join("\n\n");
}

// 保存済みセッションを再開し、セッションが失われていたときだけ新しいセッションで1回やり直す。
// startQuery(sessionId) は sessionId が null のとき新しいセッションを開始する。
async function* streamClaudeSession({ sessionId, startQuery, onSessionMissing }) {
  if (sessionId) {
    let missing = false;
    try {
      for await (const message of startQuery(sessionId)) {
        if (isMissingClaudeSessionResult(message)) {
          missing = true;
          break;
        }
        yield message;
      }
    } catch (error) {
      if (!missing && !isMissingClaudeSessionError(error)) throw error;
      missing = true;
    }
    if (!missing) return;
    onSessionMissing();
  }
  yield* startQuery(null);
}

module.exports = {
  RECOVERY_NOTICE,
  isMissingClaudeSessionError,
  selectMessagesOutsideSession,
  buildClaudePrompt,
  streamClaudeSession,
};
