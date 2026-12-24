import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const mainUrl = (file) => new URL(`../../src/main/${file}`, import.meta.url);
const require = createRequire(mainUrl('aiService.js'));

function loadMain(file, overrides, transform = (source) => source) {
  const module = { exports: {} };
  const custom = (id) => (Object.hasOwn(overrides, id) ? overrides[id] : require(id));
  custom.resolve = require.resolve;
  vm.runInNewContext(transform(fs.readFileSync(mainUrl(file), 'utf8')), {
    module, require: custom, Buffer, console, process, AbortController,
  });
  return module.exports;
}

const init = (id) => ({ type: 'system', subtype: 'init', session_id: id, model: 'opus' });
const reply = (id, text) => [
  init(id),
  { type: 'assistant', session_id: id, message: { content: [{ type: 'text', text }] } },
  { type: 'result', subtype: 'success', is_error: false, session_id: id, result: text },
];
const missingText = (id) => `No conversation found with session ID: ${id}`;

describe('Claude Codeの会話引き継ぎ', () => {
  let root;
  let aiService;
  let claude;
  let calls;
  let respond;
  const settings = { aiChat: { workdir: 'C:/work', claude: { permissionMode: 'acceptEdits' } } };

  const loadAiService = () => loadMain('aiService.js', {
    './settingsService': { migrateLegacyResourceData() {}, getSettings: () => ({ settings }) },
    './projectContext': { getCurrent: () => ({ aiDatabaseFile: path.join(root, 'ai.sqlite') }) },
  });

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cotaska-claude-session-'));
    aiService = loadAiService();
    await aiService.openAiService();
    calls = [];
    respond = () => [];
    const sdk = {
      query: ({ prompt, options }) => {
        calls.push({ prompt, resume: options.resume, options });
        const messages = respond(options, calls.length);
        return (async function* stream() {
          for (const message of messages) {
            if (message instanceof Error) throw message;
            yield message;
          }
        }());
      },
    };
    claude = loadMain('claudeCodeService.js', {
      electron: { app: { isPackaged: false } },
      './claudeAuthPolicy': { forceClaudeBedrock: false },
      './settingsService': { getSettings: () => ({ settings }) },
      './appLogger': { logError() {}, logWarning() {}, logInfo() {} },
      './aiChatReferences': { buildReferenceContext: () => ({ promptPrefix: '', images: [], usedCount: 0 }) },
      './aiService': aiService,
      'claude-sdk-stub': sdk,
    }, (source) => source.replace('await import("@anthropic-ai/claude-agent-sdk")', 'require("claude-sdk-stub")'));
  });

  afterEach(() => {
    aiService.closeAiService();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('2回目以降は保存したセッションを再開し、本文に履歴を重ねない', async () => {
    respond = (_options, count) => reply('s-1', `回答${count}`);
    const first = await claude.sendMessage({ content: '提案して' });
    expect(calls[0]).toMatchObject({ prompt: '提案して', resume: undefined });
    expect(first.thread.claude_session_id).toBe('s-1');

    // アプリを開き直しても続けられる。
    aiService.closeAiService();
    await aiService.openAiService();
    const second = await claude.sendMessage({ thread_id: first.thread.thread_id, content: '上記の通りで' });
    expect(calls[1]).toMatchObject({ prompt: '上記の通りで', resume: 's-1' });
    expect(second.threadRecovery).toBeNull();
  });

  test('別のスレッドにはセッションを引き継がない', async () => {
    respond = (_options, count) => reply(`s-${count}`, '回答');
    await claude.sendMessage({ content: 'A' });
    await claude.sendMessage({ content: 'B' });
    expect(calls[1]).toMatchObject({ prompt: 'B', resume: undefined });
  });

  test('IDのない既存スレッドでは直近の会話を付け、次回から再開する', async () => {
    const thread = aiService.createThread({ title: '既存' });
    aiService.addMessage({ thread_id: thread.thread_id, role: 'user', content: '足りないタスクは？' });
    aiService.addMessage({ thread_id: thread.thread_id, role: 'assistant', content: '受付画面から作る案です' });
    respond = () => reply('s-1', '追加しました');
    const result = await claude.sendMessage({ thread_id: thread.thread_id, content: '上記の通りで' });
    expect(calls[0].resume).toBeUndefined();
    expect(calls[0].prompt).toContain('受付画面から作る案です');
    expect(calls[0].prompt.match(/上記の通りで/g)).toHaveLength(1);
    expect(result.userMessage.content).toBe('上記の通りで');
    expect(result.thread.claude_session_id).toBe('s-1');
  });

  test.each([
    ['結果メッセージ', (id) => [{ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: id, errors: [missingText(id)] }]],
    ['例外', (id) => [new Error(`Claude Code returned an error result: ${missingText(id)}`)]],
  ])('セッションが失われていたら%sから検知し、会話を付けて1回だけやり直す', async (_label, missing) => {
    respond = () => reply('old', '最初の回答');
    const { thread } = await claude.sendMessage({ content: '最初の質問' });
    respond = (options) => (options.resume ? missing(options.resume) : reply('new', '続きの回答'));
    const result = await claude.sendMessage({ thread_id: thread.thread_id, content: '続き' });
    expect(calls.map((call) => call.resume)).toEqual([undefined, 'old', undefined]);
    expect(calls[2].prompt).toContain('最初の回答');
    expect(result).toMatchObject({ ok: true, threadRecovery: { recovered: true, previous_claude_session_id: 'old' } });
    expect(result.thread.claude_session_id).toBe('new');
    expect(aiService.listMessages(thread.thread_id).map((message) => message.content))
      .toEqual(['最初の質問', '最初の回答', '続き', '続きの回答']);
  });

  test('セッション喪失以外のエラーではやり直さず、IDも保持する', async () => {
    respond = () => reply('s-1', '回答');
    const { thread } = await claude.sendMessage({ content: '質問' });
    respond = () => [init('s-1'), new Error('rate limit')];
    const result = await claude.sendMessage({ thread_id: thread.thread_id, content: '続き' });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(2);
    expect(result.thread.claude_session_id).toBe('s-1');
  });

  test('途中で中断しても、次の送信で同じセッションを続ける', async () => {
    respond = () => [init('s-1')];
    const { thread, canceled } = await claude.sendMessage({ content: '質問' });
    expect(canceled).toBe(true);
    respond = () => reply('s-1', '回答');
    await claude.sendMessage({ thread_id: thread.thread_id, content: '続き' });
    expect(calls[1].resume).toBe('s-1');
  });

  test('別の連携先でのやり取りは、再開時に差分だけ渡す', async () => {
    respond = () => reply('s-1', 'Claudeの回答');
    const { thread } = await claude.sendMessage({ content: '質問' });
    const run = aiService.createRun({ thread_id: thread.thread_id, codex_thread_id: 'codex-1' });
    aiService.addMessage({ thread_id: thread.thread_id, role: 'user', content: 'Codexへの質問', codex_run_id: run.run_id });
    aiService.addMessage({ thread_id: thread.thread_id, role: 'assistant', content: 'Codexの回答', codex_run_id: run.run_id });
    await claude.sendMessage({ thread_id: thread.thread_id, content: '続き' });
    expect(calls[1].resume).toBe('s-1');
    expect(calls[1].prompt).toContain('Codexの回答');
    expect(calls[1].prompt).not.toContain('Claudeの回答');
  });

  test('列のない既存DBを開いても会話を保持して列を追加する', async () => {
    const thread = aiService.createThread({ title: '旧DB', codex_thread_id: 'codex-1' });
    aiService.createRun({ thread_id: thread.thread_id });
    aiService.closeAiService();
    const file = path.join(root, 'ai.sqlite');
    const SQL = await require('sql.js')();
    const old = new SQL.Database(fs.readFileSync(file));
    old.run('ALTER TABLE ai_threads DROP COLUMN claude_session_id');
    old.run('ALTER TABLE ai_runs DROP COLUMN claude_session_id');
    fs.writeFileSync(file, Buffer.from(old.export()));
    old.close();
    await aiService.openAiService();
    expect(aiService.getThread(thread.thread_id)).toMatchObject({ title: '旧DB', codex_thread_id: 'codex-1', claude_session_id: null });
    expect(aiService.listRuns(thread.thread_id)[0].claude_session_id).toBeNull();
  });
});
