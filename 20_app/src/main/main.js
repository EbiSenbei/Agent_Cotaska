const projectOperations = require("./projectOperationGuard").createProjectOperationGuard();
const { app, BrowserWindow, ipcMain, Menu, dialog, globalShortcut, shell, clipboard, nativeImage, net } = require("electron");
const { readClipboardPng } = require('./clipboardImage');
const path = require("path");
const { pathToFileURL } = require("url");
const crypto = require("crypto");
const { spawn } = require("child_process");
const fs = require("fs");
const { readImagePreview } = require("./aiImagePreview");
const { listWorkdirTree } = require("./aiWorkdirTree");
const earlyStartupLogger = require("./earlyStartupLogger");
earlyStartupLogger.installProcessErrorHandlers();
earlyStartupLogger.logInfo("Main process entry", {
  execPath: process.execPath,
  argv: process.argv,
});
const AdmZip = require("adm-zip");
const taskService = require("./taskService");
const attachmentService = require("./taskFileBundle").createAttachmentService(taskService);
const documentPreviewService = require('./documentPreview').createDocumentPreviewService({ attachments: attachmentService });
const listService = require("./listService");
const watcher = require("./watcher");
const reminderService = require("./reminderService");
const aiResponseNotificationService = require("./aiResponseNotificationService");
const settingsService = require("./settingsService");
const aiService = require("./aiService");
const codexSdkService = require("./codexSdkService");
const aiProviderRegistry = require("./aiProviderRegistry");
const { withRuntimeAuth } = require("./aiReasoning");
const { cotaskaPersonalBuild, forceClaudeBedrock } = require("./claudeAuthPolicy");
const logger     = require("./logger");
const appLogger  = require("./appLogger");
earlyStartupLogger.setSecondaryLogger(appLogger);
const { createBackupService } = require("./backupService");
const packageInfo = require("../../package.json");
const projectService = require("./projectService");
const projectContext = require("./projectContext");
const { createPickupService } = require("./pickupService");
const { formatWindowTitle } = require("./windowTitle");
const { waitForRendererFirstLoad, watchRendererFirstLoad } = require("./rendererStartup");
const { autoUpdater } = require("electron-updater");

let mainWindow = null;
const detailWindows = new Map();

function notifyProjectWindows(channel, payload) {
  for (const win of [mainWindow, ...detailWindows.values()]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
  }
}

const pickupService = createPickupService({
  getProject: projectContext.getCurrent,
  findTask: taskService.getPickupTaskById,
  onChanged: (state) => notifyProjectWindows("pickup:changed", state),
});
let hasShownCloudSyncWarning = false;
let hasShownLaunchFailedGuidance = false;
let startupProgress = {
  percent: 0,
  label: "起動を開始しています...",
  detail: "Cotaska の準備を始めています。",
};
let updaterState = {
  status: "idle",
  message: "更新確認を待機しています。",
  hasUpdate: false,
  downloaded: false,
  progress: null,
  version: null,
  releaseUrl: null,
  assetName: null,
  assetUrl: null,
  assetSize: null,
  checksumAssetUrl: null,
  downloadPath: null,
  checksum: null,
};
const APP_DISPLAY_NAME = "Cotaska";
const APP_USER_MODEL_ID_BASE = cotaskaPersonalBuild ? "com.cotaska.personal" : "com.cotaska.app";
const APP_USER_MODEL_ID_REVISION = "v3";
const WINDOWS_TOAST_ACTIVATOR_CLSID = "{9B25AF9E-88B9-4F5E-9E9A-B70AA75B7E07}";

function configureWindowsToastNotifications() {
  if (process.platform !== "win32") return;
  try {
    const startMenuDir = path.join(app.getPath("startMenu"), "Programs", "Cotaska");
    const shortcutPath = path.join(startMenuDir, "Cotaska.lnk");
    const executablePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    fs.mkdirSync(startMenuDir, { recursive: true });
    const created = shell.writeShortcutLink(shortcutPath, "replace", {
      target: executablePath,
      cwd: path.dirname(executablePath),
      description: "Cotaska",
      icon: executablePath,
      iconIndex: 0,
      appUserModelId: APP_USER_MODEL_ID_BASE,
    });
    appLogger.logInfo("Windows toast notification identity configured", { shortcutPath, created });
  } catch (error) {
    appLogger.logWarning("Windows toast notification identity setup failed", {
      error: error?.message || String(error),
    });
  }
}

if (process.platform === "win32") {
  app.setAppUserModelId(APP_USER_MODEL_ID_BASE);
  app.setToastActivatorCLSID(WINDOWS_TOAST_ACTIVATOR_CLSID);
}

const CLOUD_SYNC_PATH_MARKERS = [
  { token: "\\\\box\\\\", provider: "Box" },
  { token: "\\\\onedrive\\\\", provider: "OneDrive" },
  { token: "\\\\dropbox\\\\", provider: "Dropbox" },
  { token: "\\\\google drive\\\\", provider: "Google Drive" },
  { token: "\\\\googledrive\\\\", provider: "Google Drive" },
  { token: "\\\\icloud drive\\\\", provider: "iCloud Drive" },
  { token: "\\\\icloud\\\\", provider: "iCloud" },
];

function normalizePathForCompare(targetPath) {
  return String(targetPath || "")
    .replace(/\//g, "\\\\")
    .toLowerCase();
}

function detectCloudSyncProvider(targetPath) {
  const normalized = normalizePathForCompare(targetPath);
  const marker = CLOUD_SYNC_PATH_MARKERS.find((x) => normalized.includes(x.token));
  return marker ? marker.provider : null;
}

function getRuntimeRootPath() {
  if (app.isPackaged) {
    return path.dirname(process.execPath);
  }
  return path.resolve(__dirname, "../..");
}

function getPortableRootPath() {
  const execDir = path.dirname(process.execPath);
  if (path.basename(execDir).toLowerCase() === "_app") {
    return path.dirname(execDir);
  }
  return execDir;
}

function isCotaskaPortableRuntime() {
  if (!app.isPackaged) return false;
  if (process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE) return true;
  return path.basename(path.dirname(process.execPath)).toLowerCase() === "_app";
}

function getDefaultBackupDir() {
  const projectId = projectContext.getCurrentOrNull()?.projectId || "unassigned";
  return path.join(app.getPath("userData"), "backups", projectId);
}

const backupService = createBackupService({
  appVersion: packageInfo.version,
  appDisplayName: APP_DISPLAY_NAME,
  getDefaultBackupDir,
  getMainWindow: () => mainWindow,
  settingsService,
  taskService,
  watcher,
});

function getAppInfo() {
  const settingsResult = settingsService.getSettings();
  const settings = settingsResult.settings;
  const distributionFolder = app.isPackaged
    ? path.basename(getRuntimeRootPath())
    : "Cotaska-Portable";

  return {
    productName: APP_DISPLAY_NAME,
    currentVersion: `Cotaska ${packageInfo.version}`,
    version: packageInfo.version,
    distributionFolder,
    updateGuidance: "利用者確認付きの手動ダウンロード案内",
    settingsPath: settingsResult.path,
    downloadPageUrl: settings.update.downloadPageUrl,
    backupDefaultDir: getDefaultBackupDir(),
  };
}

function publishStartupProgress(progress) {
  startupProgress = {
    ...startupProgress,
    ...progress,
    percent: Math.max(startupProgress.percent, Math.min(100, Number(progress?.percent ?? startupProgress.percent) || 0)),
  };

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("startup:progress", startupProgress);
  }
}

function normalizeVersion(value) {
  return String(value || "").trim().replace(/^v/i, "").replace(/^Cotaska\s+/i, "");
}

function compareVersions(a, b) {
  const left = normalizeVersion(a).split(/[.-]/).map((part) => Number.parseInt(part, 10));
  const right = normalizeVersion(b).split(/[.-]/).map((part) => Number.parseInt(part, 10));
  const max = Math.max(left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    const l = Number.isFinite(left[i]) ? left[i] : 0;
    const r = Number.isFinite(right[i]) ? right[i] : 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

function getAutoUpdateUnsupportedReason() {
  if (!app.isPackaged) {
    return "開発実行中のため、自動更新は利用できません。";
  }
  if (isCotaskaPortableRuntime()) {
    return null;
  }
  return "更新機能はCotaska-Portable版のみ対応しています。Cotaska-Portableから起動してください。";
}

function getUpdateSettings() {
  return settingsService.getSettings().settings.update || {};
}

function findReleaseAsset(release, assetName) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  return assets.find((asset) => String(asset.name || "").toLowerCase() === assetName.toLowerCase()) || null;
}

function resolveUpdateUrl(baseUrl, value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw.replace(/^\/+/, ""), baseUrl).toString();
}

function normalizeCloudflareFileEntry(entry, baseUrl) {
  if (!entry) return null;
  if (typeof entry === "string") {
    return {
      name: path.posix.basename(entry),
      url: resolveUpdateUrl(baseUrl, entry),
      size: null,
    };
  }
  const name = String(entry.name || entry.file || entry.path || "").trim();
  const url = resolveUpdateUrl(baseUrl, entry.url || entry.href || entry.downloadUrl || name);
  if (!url) return null;
  return {
    name: name || path.posix.basename(new URL(url).pathname),
    url,
    size: Number.isFinite(Number(entry.size)) ? Number(entry.size) : null,
  };
}

function normalizeUpdateMetadata(data, settings, sourceUrl) {
  const latestVersion = normalizeVersion(data?.tag_name || data?.version || data?.name || "");
  if (!latestVersion) {
    throw new Error("更新情報にバージョンが含まれていません。");
  }

  const isGithubRelease = Boolean(data?.tag_name || data?.html_url || Array.isArray(data?.assets));
  if (isGithubRelease) {
    const githubAsset = findReleaseAsset(data, "Cotaska-Portable.zip");
    const checksumAsset = findReleaseAsset(data, "Cotaska-Portable.zip.sha256");
    return {
      latestVersion,
      releaseUrl: data.html_url || settings.downloadPageUrl || null,
      assetName: githubAsset?.name || null,
      assetUrl: githubAsset?.browser_download_url || null,
      assetSize: githubAsset?.size || null,
      checksumAssetUrl: checksumAsset?.browser_download_url || null,
    };
  }

  const baseUrl = new URL(".", sourceUrl).toString();
  const files = data?.files || {};
  const portableEntry = files.portable || data?.portable || data?.asset || "Cotaska-Portable.zip";
  const checksumEntry = files.sha256 || files.checksum || data?.sha256 || data?.checksum || "Cotaska-Portable.zip.sha256";
  const portable = normalizeCloudflareFileEntry(portableEntry, baseUrl);
  if (!portable?.url) {
    throw new Error("更新情報に Cotaska-Portable.zip のダウンロード先が含まれていません。");
  }
  const checksum = normalizeCloudflareFileEntry(checksumEntry, baseUrl);

  return {
    latestVersion,
    releaseUrl: data.releaseUrl || data.downloadPageUrl || settings.downloadPageUrl || baseUrl,
    assetName: portable.name || "Cotaska-Portable.zip",
    assetUrl: portable.url,
    assetSize: portable.size,
    checksumAssetUrl: checksum?.url || null,
  };
}

function getPortableUpdateWorkDir(version) {
  const safeVersion = normalizeVersion(version || "unknown").replace(/[^0-9A-Za-z._-]/g, "_") || "unknown";
  return path.join(app.getPath("temp"), "Cotaska-updates", safeVersion);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function parseSha256Text(text) {
  const match = String(text || "").match(/[a-fA-F0-9]{64}/);
  return match ? match[0].toLowerCase() : null;
}

function getNetworkErrorCode(error) {
  return String(error?.cause?.code || error?.code || "").toUpperCase();
}

function isLikelyFetchNetworkError(error) {
  const code = getNetworkErrorCode(error);
  const message = String(error?.message || "").toLowerCase();
  if (message.includes("fetch failed")) return true;
  return ["ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "CERT_"]
    .some((token) => code.includes(token));
}

function buildUpdateCheckErrorMessage(error, url) {
  const code = getNetworkErrorCode(error);
  const causeMessage = String(error?.cause?.message || "").trim();
  const fallback = String(error?.message || "更新確認に失敗しました。");

  if (code === "ECONNRESET") {
    return [
      "更新確認先への TLS 接続が途中で切断されました (ECONNRESET)。",
      "社内ネットワークのプロキシ/SSL 検査の影響の可能性があります。",
      "ネットワーク管理者へ URL の許可状況をご確認ください。",
      `URL: ${url}`,
    ].join(" ");
  }
  if (code === "ENOTFOUND") {
    return [
      "更新確認先の名前解決に失敗しました (ENOTFOUND)。",
      "DNS 制限またはネットワーク未接続の可能性があります。",
      `URL: ${url}`,
    ].join(" ");
  }
  if (code === "ETIMEDOUT") {
    return [
      "更新確認先への接続がタイムアウトしました (ETIMEDOUT)。",
      "社内ネットワーク制限または一時的な通信不安定の可能性があります。",
      `URL: ${url}`,
    ].join(" ");
  }
  if (causeMessage) {
    return `${fallback} (${causeMessage}) URL: ${url}`;
  }
  return `${fallback} URL: ${url}`;
}

function fetchTextWithElectronNet(url, acceptHeader) {
  return new Promise((resolve, reject) => {
    const request = net.request({
      method: "GET",
      url,
      redirect: "follow",
    });
    request.setHeader("Accept", acceptHeader);
    request.setHeader("User-Agent", "Cotaska");

    request.on("response", (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        resolve({
          statusCode: Number(response.statusCode || 0),
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
      response.on("error", reject);
    });

    request.on("error", reject);
    request.end();
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest("hex");
}

async function fetchJson(url) {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json, application/vnd.github+json",
        "User-Agent": "Cotaska",
      },
    });
    if (!response.ok) {
      throw new Error(`更新情報の取得に失敗しました。HTTP ${response.status}`);
    }
    return response.json();
  } catch (error) {
    if (!isLikelyFetchNetworkError(error)) {
      throw error;
    }
    logger.warn("fetchJson failed on fetch; fallback to electron.net", {
      url,
      code: getNetworkErrorCode(error) || null,
      error: error?.message || String(error),
      cause: error?.cause?.message || null,
    });

    const fallback = await fetchTextWithElectronNet(url, "application/json, application/vnd.github+json");
    if (fallback.statusCode < 200 || fallback.statusCode >= 300) {
      throw new Error(`更新情報の取得に失敗しました。HTTP ${fallback.statusCode}`);
    }
    return JSON.parse(fallback.body);
  }
}

async function fetchText(url) {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/octet-stream, text/plain, */*",
        "User-Agent": "Cotaska",
      },
    });
    if (!response.ok) {
      throw new Error(`チェックサムの取得に失敗しました。HTTP ${response.status}`);
    }
    return response.text();
  } catch (error) {
    if (!isLikelyFetchNetworkError(error)) {
      throw error;
    }
    logger.warn("fetchText failed on fetch; fallback to electron.net", {
      url,
      code: getNetworkErrorCode(error) || null,
      error: error?.message || String(error),
    });
    const fallback = await fetchTextWithElectronNet(url, "application/octet-stream, text/plain, */*");
    if (fallback.statusCode < 200 || fallback.statusCode >= 300) {
      throw new Error(`チェックサムの取得に失敗しました。HTTP ${fallback.statusCode}`);
    }
    return fallback.body;
  }
}

function downloadFileWithElectronNet(url, destinationPath, expectedSize, onProgress) {
  return new Promise((resolve, reject) => {
    const request = net.request({ method: "GET", url, redirect: "follow" });
    request.setHeader("Accept", "application/octet-stream");
    request.setHeader("User-Agent", "Cotaska");
    request.on("response", (response) => {
      const statusCode = Number(response.statusCode || 0);
      if (statusCode < 200 || statusCode >= 300) {
        reject(new Error(`更新ファイルのダウンロードに失敗しました。HTTP ${statusCode}`));
        return;
      }
      const total = Number(response.headers["content-length"] || expectedSize || 0);
      const chunks = [];
      let transferred = 0;
      response.on("data", (chunk) => {
        const buf = Buffer.from(chunk);
        chunks.push(buf);
        transferred += buf.length;
        if (onProgress) onProgress({ transferred, total });
      });
      response.on("end", () => {
        try {
          fs.writeFileSync(destinationPath, Buffer.concat(chunks));
          resolve({ transferred, total });
        } catch (e) {
          reject(e);
        }
      });
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

async function downloadFile(url, destinationPath, expectedSize = null) {
  const onProgress = ({ transferred, total }) => {
    publishUpdaterState({
      status: "downloading",
      message: `更新ファイルをダウンロードしています... ${total ? Math.round((transferred / total) * 100) : ""}%`,
      progress: {
        percent: total ? (transferred / total) * 100 : 0,
        transferred,
        total,
      },
    });
  };

  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/octet-stream",
        "User-Agent": "Cotaska",
      },
    });
    if (!response.ok) {
      throw new Error(`更新ファイルのダウンロードに失敗しました。HTTP ${response.status}`);
    }

    const total = Number(response.headers.get("content-length") || expectedSize || 0);
    const chunks = [];
    let transferred = 0;
    const reader = response.body?.getReader?.();
    if (!reader) {
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(destinationPath, buffer);
      return { transferred: buffer.length, total: buffer.length };
    }

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      chunks.push(chunk);
      transferred += chunk.length;
      onProgress({ transferred, total });
    }
    fs.writeFileSync(destinationPath, Buffer.concat(chunks));
    return { transferred, total };
  } catch (error) {
    if (!isLikelyFetchNetworkError(error)) {
      throw error;
    }
    logger.warn("downloadFile failed on fetch; fallback to electron.net", {
      url,
      code: getNetworkErrorCode(error) || null,
      error: error?.message || String(error),
    });
    return downloadFileWithElectronNet(url, destinationPath, expectedSize, onProgress);
  }
}

function verifyPortableZip(zipPath) {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries().map((entry) => entry.entryName.replace(/\\/g, "/"));
  const required = [
    "Cotaska-Portable/Cotaska.exe",
    "Cotaska-Portable/_app/CotaskaCore.exe",
    "Cotaska-Portable/_app/resources/app.asar",
  ];
  const missing = required.filter((entry) => !entries.includes(entry));
  if (missing.length > 0) {
    throw new Error(`更新zipの構成が不正です。不足: ${missing.join(", ")}`);
  }
}

function escapePowerShellSingleQuoted(value) {
  return String(value || "").replace(/'/g, "''");
}

function quotePowerShellSingleQuoted(value) {
  return `'${escapePowerShellSingleQuoted(value)}'`;
}

function getWindowsPowerShellPath() {
  return path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

function getPortableUpdaterExePath(portableRoot) {
  return path.join(portableRoot, "tools", "CotaskaUpdater.exe");
}

function encodePowerShellCommand(command) {
  return Buffer.from(command, "utf16le").toString("base64");
}

function createPortableUpdaterScript({ zipPath, portableRoot, version }) {
  const workDir = getPortableUpdateWorkDir(version);
  ensureDir(workDir);
  const scriptPath = path.join(workDir, "apply-portable-update.ps1");
  const q = quotePowerShellSingleQuoted;
  const script = `
$ErrorActionPreference = "Stop"
$ZipPath = ${q(zipPath)}
$PortableRoot = ${q(portableRoot)}
$Version = ${q(version || "")}
$Timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$LogDir = Join-Path $PortableRoot "logs"
$BackupDir = Join-Path $PortableRoot "backup"
$ExtractRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("Cotaska-update-extract-" + $Timestamp)
$LogPath = Join-Path $LogDir ("portable-update-" + $Timestamp + ".log")
$ScriptDir = Split-Path -Parent $PSCommandPath
$WorkLogPath = Join-Path $ScriptDir ("portable-update-" + $Timestamp + ".log")

function Write-UpdateLog {
    param([string]$Message)
    $line = "[" + (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + "] " + $Message
    try {
        New-Item -ItemType Directory -Force -Path $ScriptDir | Out-Null
        Add-Content -LiteralPath $WorkLogPath -Value $line -Encoding UTF8
    } catch {}
    try {
        New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
        Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
    } catch {}
}

function Copy-IfExists {
    param([string]$Source, [string]$Destination)
    if (Test-Path -LiteralPath $Source) {
        Copy-Item -LiteralPath $Source -Destination $Destination -Recurse -Force
    }
}

function Get-CotaskaUpdateProcesses {
    $portableRootPrefix = $PortableRoot
    $separator = [string][System.IO.Path]::DirectorySeparatorChar
    if (-not $portableRootPrefix.EndsWith($separator)) {
        $portableRootPrefix = $portableRootPrefix + $separator
    }
    Get-CimInstance Win32_Process -Filter "Name = 'Cotaska.exe' OR Name = 'CotaskaCore.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith($portableRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)
        } |
        Select-Object ProcessId, Name, ExecutablePath
}

function Restore-FromBackup {
    param([string]$BackupPath)
    if (-not (Test-Path -LiteralPath $BackupPath)) { return }
    Write-UpdateLog ("Restoring from backup: " + $BackupPath)
    Copy-IfExists (Join-Path $BackupPath "Cotaska.exe") (Join-Path $PortableRoot "Cotaska.exe")
    Copy-IfExists (Join-Path $BackupPath "_app") (Join-Path $PortableRoot "_app")
    Copy-IfExists (Join-Path $BackupPath "tools") (Join-Path $PortableRoot "tools")
    Get-ChildItem -LiteralPath $BackupPath -Filter "Cotaska_AI*.md" -File -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $PortableRoot $_.Name) -Force
    }
    Copy-IfExists (Join-Path $BackupPath "README.md") (Join-Path $PortableRoot "README.md")
}

try {
    Write-UpdateLog ("Portable update started. Version=" + $Version)
    Write-UpdateLog ("Portable root: " + $PortableRoot)
    Write-UpdateLog ("Zip path: " + $ZipPath)
    if (-not (Test-Path -LiteralPath $PortableRoot)) {
        throw ("Portable root was not found: " + $PortableRoot)
    }
    if (-not (Test-Path -LiteralPath $ZipPath)) {
        throw ("Update zip was not found: " + $ZipPath)
    }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

    for ($i = 0; $i -lt 120; $i++) {
        $running = @(Get-CotaskaUpdateProcesses)
        if (-not $running) { break }
        if ($i -eq 0 -or $i % 10 -eq 0) {
            Write-UpdateLog ("Waiting for Cotaska processes: " + (($running | ForEach-Object { $_.Name + "#" + $_.ProcessId }) -join ", "))
        }
        Start-Sleep -Seconds 1
    }
    $running = @(Get-CotaskaUpdateProcesses)
    if ($running) {
        throw ("Cotaska process is still running: " + (($running | ForEach-Object { $_.Name + "#" + $_.ProcessId }) -join ", "))
    }

    if (Test-Path -LiteralPath $ExtractRoot) {
        Remove-Item -LiteralPath $ExtractRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $ExtractRoot | Out-Null
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtractRoot -Force

    $SourceRoot = Join-Path $ExtractRoot "Cotaska-Portable"
    if (-not (Test-Path -LiteralPath $SourceRoot)) {
        throw "Cotaska-Portable root was not found in update zip."
    }
    foreach ($required in @("Cotaska.exe", "_app", "_app\\resources\\app.asar")) {
        if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $required))) {
            throw ("Required update item was not found: " + $required)
        }
    }

    $BackupPath = Join-Path $BackupDir ("portable-update-before-" + $Timestamp)
    New-Item -ItemType Directory -Force -Path $BackupPath | Out-Null
    Write-UpdateLog ("Creating backup: " + $BackupPath)
    Copy-IfExists (Join-Path $PortableRoot "Cotaska.exe") (Join-Path $BackupPath "Cotaska.exe")
    Copy-IfExists (Join-Path $PortableRoot "_app") (Join-Path $BackupPath "_app")
    Copy-IfExists (Join-Path $PortableRoot "tools") (Join-Path $BackupPath "tools")
    Get-ChildItem -LiteralPath $PortableRoot -Filter "Cotaska_AI*.md" -File -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $BackupPath $_.Name) -Force
    }
    Copy-IfExists (Join-Path $PortableRoot "README.md") (Join-Path $BackupPath "README.md")
    $BackupZipPath = $BackupPath + ".zip"
    Write-UpdateLog ("Creating recovery ZIP: " + $BackupZipPath)
    Compress-Archive -LiteralPath (Join-Path $BackupPath "*") -DestinationPath $BackupZipPath -Force

    Write-UpdateLog "Replacing application files"
    Copy-Item -LiteralPath (Join-Path $SourceRoot "Cotaska.exe") -Destination (Join-Path $PortableRoot "Cotaska.exe") -Force
    if (Test-Path -LiteralPath (Join-Path $PortableRoot "_app")) {
        Remove-Item -LiteralPath (Join-Path $PortableRoot "_app") -Recurse -Force
    }
    Copy-Item -LiteralPath (Join-Path $SourceRoot "_app") -Destination (Join-Path $PortableRoot "_app") -Recurse -Force
    if (Test-Path -LiteralPath (Join-Path $SourceRoot "tools")) {
        if (Test-Path -LiteralPath (Join-Path $PortableRoot "tools")) {
            Remove-Item -LiteralPath (Join-Path $PortableRoot "tools") -Recurse -Force
        }
        Copy-Item -LiteralPath (Join-Path $SourceRoot "tools") -Destination (Join-Path $PortableRoot "tools") -Recurse -Force
    }
    Get-ChildItem -LiteralPath $SourceRoot -Filter "Cotaska_AI*.md" -File -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $PortableRoot $_.Name) -Force
    }
    Copy-IfExists (Join-Path $SourceRoot "README.md") (Join-Path $PortableRoot "README.md")

    Write-UpdateLog "Portable update completed"
    Start-Process -FilePath (Join-Path $PortableRoot "Cotaska.exe") -WorkingDirectory $PortableRoot
    Write-UpdateLog "Cotaska restart requested"
}
catch {
    Write-UpdateLog ("Portable update failed: " + $_.Exception.Message)
    if ($BackupPath) {
        try { Restore-FromBackup -BackupPath $BackupPath } catch { Write-UpdateLog ("Restore failed: " + $_.Exception.Message) }
    }
    throw
}
finally {
    if (Test-Path -LiteralPath $ExtractRoot) {
        Remove-Item -LiteralPath $ExtractRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
`;
  // Windows PowerShell 5.1 treats UTF-8 without BOM as ANSI, which breaks Japanese paths.
  fs.writeFileSync(scriptPath, `\uFEFF${script.trimStart()}`, "utf8");
  return scriptPath;
}

async function checkPortableUpdate() {
  const settings = getUpdateSettings();
  const latestVersionUrl = String(settings.latestVersionUrl || "").trim();
  if (!latestVersionUrl) {
    return publishUpdaterState({
      status: "error",
      message: "更新確認URLが未設定です。",
      hasUpdate: false,
      downloaded: false,
      progress: null,
    });
  }

  try {
    publishUpdaterState({
      status: "checking",
      message: "Portable版更新を確認しています...",
      progress: null,
      downloaded: false,
    });
    const metadata = normalizeUpdateMetadata(await fetchJson(latestVersionUrl), settings, latestVersionUrl);
    const latestVersion = metadata.latestVersion;
    const hasUpdate = compareVersions(latestVersion, packageInfo.version) > 0;
    if (hasUpdate && !metadata.assetUrl) {
      return publishUpdaterState({
        status: "unsupported",
        message: `新しいインストール版 ${latestVersion} があります。GitHub Releasesからインストールしてください。`,
        hasUpdate: false,
        downloaded: false,
        progress: null,
        version: latestVersion,
        releaseUrl: metadata.releaseUrl,
      });
    }
    return publishUpdaterState({
      status: hasUpdate ? "available" : "not-available",
      message: hasUpdate
        ? `新しいPortable版 ${latestVersion} があります。`
        : "現在のバージョンは最新です。",
      hasUpdate,
      downloaded: false,
      progress: null,
      version: latestVersion,
      releaseUrl: metadata.releaseUrl,
      assetName: metadata.assetName,
      assetUrl: metadata.assetUrl,
      assetSize: metadata.assetSize,
      checksumAssetUrl: metadata.checksumAssetUrl,
      downloadPath: null,
      checksum: null,
    });
  } catch (err) {
    logger.warn("portable updates:check failed", { error: err.message });
    return publishUpdaterState({
      status: "error",
      message: err.message || "Portable版の更新確認に失敗しました。",
      hasUpdate: false,
      downloaded: false,
      progress: null,
    });
  }
}

async function downloadPortableUpdate() {
  if (!updaterState.hasUpdate || !updaterState.assetUrl) {
    return publishUpdaterState({
      status: "not-available",
      message: "ダウンロードできるPortable版更新はありません。",
      progress: null,
    });
  }

  try {
    const workDir = getPortableUpdateWorkDir(updaterState.version);
    ensureDir(workDir);
    const zipPath = path.join(workDir, "Cotaska-Portable.zip");
    if (fs.existsSync(zipPath)) {
      fs.unlinkSync(zipPath);
    }
    publishUpdaterState({
      status: "downloading",
      message: "Portable版更新ファイルをダウンロードしています...",
      downloaded: false,
      progress: null,
    });
    await downloadFile(updaterState.assetUrl, zipPath, updaterState.assetSize);

    let expectedSha = null;
    if (updaterState.checksumAssetUrl) {
      expectedSha = parseSha256Text(await fetchText(updaterState.checksumAssetUrl));
      if (!expectedSha) {
        throw new Error("Cotaska-Portable.zip.sha256 からSHA-256値を読み取れませんでした。");
      }
      const actualSha = sha256File(zipPath);
      if (actualSha !== expectedSha) {
        throw new Error("更新zipのSHA-256検証に失敗しました。");
      }
    } else if (updaterState.assetSize) {
      const size = fs.statSync(zipPath).size;
      if (size !== updaterState.assetSize) {
        throw new Error(`更新zipのサイズ検証に失敗しました。expected=${updaterState.assetSize}, actual=${size}`);
      }
    }

    verifyPortableZip(zipPath);
    return publishUpdaterState({
      status: "downloaded",
      message: "Portable版更新ファイルの準備ができました。再起動して更新できます。",
      downloaded: true,
      progress: null,
      downloadPath: zipPath,
      checksum: expectedSha,
    });
  } catch (err) {
    logger.warn("portable updates:download failed", { error: err.message });
    return publishUpdaterState({
      status: "error",
      message: err.message || "Portable版更新ファイルのダウンロードに失敗しました。",
      progress: null,
      downloaded: false,
    });
  }
}

function installPortableUpdate() {
  if (!updaterState.downloaded || !updaterState.downloadPath) {
    return publishUpdaterState({
      status: "available",
      message: "更新を適用する前にPortable版更新ファイルをダウンロードしてください。",
      hasUpdate: true,
    });
  }

  const portableRoot = getPortableRootPath();
  const scriptPath = createPortableUpdaterScript({
    zipPath: updaterState.downloadPath,
    portableRoot,
    version: updaterState.version,
  });
  const workLogDir = path.dirname(scriptPath);
  appLogger.logInfo("Portable updater script created", {
    scriptPath,
    workLogDir,
    portableRoot,
    version: updaterState.version,
    zipPath: updaterState.downloadPath,
  });
  publishUpdaterState({
    status: "installing",
    message: "Cotaskaを終了してPortable版更新を適用します。",
  });
  const updaterExePath = getPortableUpdaterExePath(portableRoot);
  if (fs.existsSync(updaterExePath)) {
    const updaterRunPath = path.join(workLogDir, "CotaskaUpdater.exe");
    fs.copyFileSync(updaterExePath, updaterRunPath);
    const child = spawn(updaterRunPath, [
      "--zip",
      updaterState.downloadPath,
      "--portable-root",
      portableRoot,
      "--version",
      updaterState.version || "",
    ], {
      cwd: portableRoot,
      detached: true,
      stdio: "ignore",
      // CotaskaUpdater.exe owns a visible Windows Forms status dialog.
      windowsHide: false,
    });
    appLogger.logInfo("Portable updater process started", {
      pid: child.pid,
      updaterExePath,
      updaterRunPath,
      portableRoot,
      zipPath: updaterState.downloadPath,
      version: updaterState.version,
    });
    child.on("error", (err) => {
      appLogger.logError("Portable updater process failed to start", err);
    });
    child.on("exit", (code, signal) => {
      appLogger.logInfo("Portable updater process exited before app quit", {
        code,
        signal,
        updaterRunPath,
      });
    });
    child.unref();
    setTimeout(() => app.quit(), 500);
    return updaterState;
  }

  appLogger.logWarning("Portable updater was not found. Falling back to PowerShell updater.", {
    updaterExePath,
  });
  const powershellPath = getWindowsPowerShellPath();
  const q = quotePowerShellSingleQuoted;
  const launcherCommand = [
    "$ErrorActionPreference = 'Stop'",
    [
      "Start-Process",
      `-FilePath ${q(powershellPath)}`,
      `-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${q(scriptPath)})`,
      `-WorkingDirectory ${q(portableRoot)}`,
      "-WindowStyle Hidden",
    ].join(" "),
  ].join("\n");
  const child = spawn(powershellPath, [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encodePowerShellCommand(launcherCommand),
  ], {
    cwd: portableRoot,
    detached: false,
    stdio: "ignore",
    windowsHide: true,
  });
  appLogger.logInfo("Portable updater launcher process started", {
    pid: child.pid,
    powershellPath,
    scriptPath,
    portableRoot,
  });
  child.on("error", (err) => {
    appLogger.logError("Portable updater launcher process failed to start", err);
  });
  child.on("exit", (code, signal) => {
    appLogger.logInfo("Portable updater launcher process exited before app quit", {
      code,
      signal,
      scriptPath,
    });
  });
  child.unref();
  setTimeout(() => app.quit(), 1000);
  return updaterState;
}

function publishUpdaterState(patch) {
  updaterState = {
    ...updaterState,
    ...patch,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("updates:status", updaterState);
  }
  return updaterState;
}

function setupAutoUpdater() {
  if (!app.isPackaged || cotaskaPersonalBuild || isCotaskaPortableRuntime()) return;
  // electron-builderがresources/app-update.ymlへ埋め込むGitHub providerを使用する。
  // 最新版確認APIのURLをgeneric feedへ変換するとGitHub APIをlatest.ymlとして扱ってしまうため、上書きしない。
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => publishUpdaterState({ status: "checking", message: "更新を確認しています。" }));
  autoUpdater.on("update-available", (info) => publishUpdaterState({ status: "available", message: "新しいバージョンがあります。", hasUpdate: true, version: info.version }));
  autoUpdater.on("update-not-available", () => publishUpdaterState({ status: "current", message: "現在のバージョンは最新です。", hasUpdate: false }));
  autoUpdater.on("download-progress", (progress) => publishUpdaterState({ status: "downloading", message: "更新をダウンロードしています。", progress: progress.percent }));
  autoUpdater.on("update-downloaded", (info) => publishUpdaterState({ status: "downloaded", message: "更新を適用できます。", downloaded: true, version: info.version }));
  autoUpdater.on("error", (err) => publishUpdaterState({ status: "error", message: err.message || "更新処理に失敗しました。", progress: null }));
}

async function checkAutoUpdate() {
  if (cotaskaPersonalBuild) return publishUpdaterState({ status: "unsupported", message: "個人用ビルドの更新には再ビルドが必要です。", hasUpdate: false });
  if (isCotaskaPortableRuntime()) return checkPortableUpdate();
  if (!app.isPackaged) return publishUpdaterState({ status: "unsupported", message: "開発実行中のため更新できません。", hasUpdate: false });
  try { await autoUpdater.checkForUpdates(); return updaterState; } catch (err) { return publishUpdaterState({ status: "error", message: err.message, hasUpdate: false }); }
}

async function downloadAutoUpdate() {
  if (cotaskaPersonalBuild) return checkAutoUpdate();
  if (isCotaskaPortableRuntime()) return downloadPortableUpdate();
  try { await autoUpdater.downloadUpdate(); return updaterState; } catch (err) { return publishUpdaterState({ status: "error", message: err.message, downloaded: false }); }
}

function installAutoUpdate() {
  if (cotaskaPersonalBuild) return checkAutoUpdate();
  if (isCotaskaPortableRuntime()) return installPortableUpdate();
  if (!updaterState.downloaded) return publishUpdaterState({ status: "available", message: "先に更新をダウンロードしてください。" });
  publishUpdaterState({ status: "installing", message: "Cotaskaを終了して更新します。" });
  autoUpdater.quitAndInstall(false, true);
  return updaterState;
}

async function checkForUpdates() {
  const pkg = require("../../package.json");
  const settings = settingsService.getSettings().settings;
  const latestVersionUrl = String(settings.update?.latestVersionUrl || "").trim();
  if (!latestVersionUrl) {
    return { ok: true, currentVersion: pkg.version, latestVersion: null, hasUpdate: false, message: "最新版確認URLが未設定です。" };
  }

  try {
    const metadata = normalizeUpdateMetadata(await fetchJson(latestVersionUrl), settings.update, latestVersionUrl);
    const latestVersion = metadata.latestVersion;
    const hasUpdate = compareVersions(latestVersion, pkg.version) > 0;
    return {
      ok: true,
      currentVersion: pkg.version,
      latestVersion,
      hasUpdate,
      downloadPageUrl: metadata.releaseUrl || settings.update.downloadPageUrl,
      message: hasUpdate ? "新しいバージョンがあります。" : "現在のバージョンは最新です。",
    };
  } catch (err) {
    logger.warn("app:checkForUpdates failed", {
      url: latestVersionUrl,
      error: err?.message || String(err),
      code: getNetworkErrorCode(err) || null,
      cause: err?.cause?.message || null,
    });
    return {
      ok: false,
      currentVersion: pkg.version,
      error: buildUpdateCheckErrorMessage(err, latestVersionUrl),
    };
  }
}

async function openDownloadPage(targetUrl = null) {
  const settings = settingsService.getSettings().settings;
  const url = String(targetUrl || settings.update?.downloadPageUrl || "").trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: "ダウンロードページURLが未設定です。" };
  }
  try {
    await shell.openExternal(url);
    return { ok: true, url };
  } catch (err) {
    return { ok: false, error: err.message || "ダウンロードページを開けませんでした。" };
  }
}

async function maybeShowCloudSyncWarning() {
  if (hasShownCloudSyncWarning || !app.isPackaged) {
    return;
  }

  const runtimeRoot = getRuntimeRootPath();
  const provider = detectCloudSyncProvider(runtimeRoot);
  if (!provider) {
    return;
  }

  hasShownCloudSyncWarning = true;
  appLogger.logWarning("Cloud sync path detected", {
    provider,
    runtimeRoot,
    exePath: process.execPath,
  });

  await dialog.showMessageBox({
    type: "warning",
    buttons: ["OK"],
    defaultId: 0,
    noLink: true,
    title: "Cotaska 利用上の注意",
    message: `${provider} 配下で実行されています。`,
    detail:
      "クラウド同期フォルダ上では Cotaska が起動失敗する場合があります。\n\n" +
      "推奨:\n" +
      "- Cotaska-Portable をローカル固定パスへ移動して起動してください\n" +
      "- どうしてもクラウド配下で使う場合は、対象フォルダをオフライン固定にしてください",
  });
}

function showLaunchFailedGuidance(details) {
  if (hasShownLaunchFailedGuidance) {
    return;
  }

  hasShownLaunchFailedGuidance = true;

  const runtimeRoot = getRuntimeRootPath();
  const provider = detectCloudSyncProvider(runtimeRoot) || "クラウド同期";
  const reason = details?.reason || "unknown";
  const exitCode = typeof details?.exitCode === "number" ? details.exitCode : "unknown";

  appLogger.logWarning("Launch-failed guidance shown", {
    runtimeRoot,
    provider,
    reason,
    exitCode,
  });

  dialog.showMessageBox({
    type: "error",
    buttons: ["OK"],
    defaultId: 0,
    noLink: true,
    title: "Cotaska 起動エラー",
    message: "画面の起動に失敗しました。",
    detail:
      `検出: reason=${reason}, exitCode=${exitCode}\n` +
      `実行フォルダ: ${runtimeRoot}\n\n` +
      `${provider} 配下での実行が原因の可能性があります。\n\n` +
      "対応方法:\n" +
      "1. Cotaska-Portable をローカル固定パスへコピーして起動\n" +
      "2. もしくはクラウド同期フォルダでオフライン固定を設定\n" +
      "3. logs/app-YYYY-MM-DD.log と launcher.log を確認",
  });
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  bringWindowToFront(mainWindow);
}

function openTaskDetailWindow(taskId) {
  const id = String(taskId || "").trim();
  if (!id || !taskService.getTaskById(id)) return { ok: false, error: "タスクが見つかりません。" };
  const existing = detailWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    bringWindowToFront(existing);
    return { ok: true, reused: true };
  }
  const win = new BrowserWindow({
    title: "Cotaska — タスク詳細",
    width: 620, height: 760, minWidth: 460, minHeight: 520,
    backgroundColor: "#f6f8fb",
    webPreferences: { preload: path.join(__dirname, "preload.js"), nodeIntegration: false, contextIsolation: true },
  });
  detailWindows.set(id, win);
  win.on("closed", () => detailWindows.delete(id));
  if (process.env.NODE_ENV === "development") {
    const port = process.env.VITE_PORT || "5173";
    win.loadURL(`http://localhost:${port}?detailTaskId=${encodeURIComponent(id)}`);
  } else {
    win.loadFile(path.join(__dirname, "../../dist/renderer/index.html"), { query: { detailTaskId: id } });
  }
  return { ok: true, reused: false };
}

ipcMain.handle("detailWindow:open", async (_event, taskId) => {
  await servicesReady;
  return openTaskDetailWindow(taskId);
});

ipcMain.handle("detailWindow:openAiChat", async (_event, taskId) => {
  await servicesReady;
  const task = taskService.getTaskById(taskId);
  if (!task) return { ok: false, error: "タスクが見つかりません。" };
  focusMainWindow();
  mainWindow?.webContents.once("did-finish-load", () => mainWindow?.webContents.send("detailWindow:openAiChat", { taskId }));
  mainWindow?.webContents.send("detailWindow:openAiChat", { taskId });
  return { ok: true };
});

// CHG-126: 製品版はインストール先に依存しない固定識別子を使う。
// 開発版のみパス別にし、インストール版と同時起動できるようにする。
const appDir = path.resolve(__dirname, "../..");
const instanceHash = crypto.createHash("md5").update(appDir).digest("hex").slice(0, 8);
const smokeInstanceId = String(process.env.COTASKA_SMOKE_INSTANCE_ID || "").replace(/[^a-zA-Z0-9_-]/g, "");
const appInstanceName = app.isPackaged
  ? `${APP_DISPLAY_NAME}${smokeInstanceId ? `-Smoke-${smokeInstanceId}` : ""}`
  : `${APP_DISPLAY_NAME}-Dev-${instanceHash}`;
app.setName(appInstanceName);
if (app.isPackaged && cotaskaPersonalBuild) {
  const userData = path.join(app.getPath("appData"), appInstanceName);
  fs.mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
}
earlyStartupLogger.configureLogDir(path.join(app.getPath("userData"), "logs"));
earlyStartupLogger.logInfo("Application identity configured", {
  appName: app.getName(),
  instanceHash,
  isPackaged: app.isPackaged,
  userData: app.getPath("userData"),
});
app.disableHardwareAcceleration();

function getAppUserModelId() {
  const isDevRuntime = !app.isPackaged || process.env.NODE_ENV === "development";
  const runtimeSuffix = isDevRuntime ? "dev" : "release";
  return `${APP_USER_MODEL_ID_BASE}.${runtimeSuffix}.${APP_USER_MODEL_ID_REVISION}.${instanceHash}`;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
earlyStartupLogger.logInfo("Single instance lock result", {
  acquired: gotSingleInstanceLock,
  appName: app.getName(),
});
if (!gotSingleInstanceLock) {
  appLogger.logWarning("Single instance lock not acquired. Existing instance may already be running.", {
    appName: app.getName(),
    exePath: process.execPath,
  });
  logger.info("Single instance lock not acquired, quitting duplicate process");
  app.quit();
}

app.on("second-instance", async (_event, commandLine) => {
  logger.info("second-instance detected, focusing existing window");
  const projectPath = projectService.getStartupProject(commandLine || []);
  if (projectPath && projectPath !== projectContext.getCurrentOrNull()?.rootDir) {
    try { await activateProject(projectPath); } catch (err) { dialog.showErrorBox("プロジェクトを開けません", err.message); }
  }
  focusMainWindow();
});

app.on("child-process-gone", (_event, details) => {
  appLogger.logError(
    `Electron child process gone: type=${details?.type || "unknown"}, reason=${details?.reason || "unknown"}, exitCode=${details?.exitCode ?? "unknown"}`
  );
});

// サービス初期化 Promise（IPC ハンドラ内で await してサービスの準備完了を待つ）
let servicesReady = null;

// 開発時に起動する Vite 子プロセス
let viteProcess = null;

// Vite dev サーバーを子プロセスとして起動し、ready になるまで待つ
function startVite() {
  return new Promise((resolve) => {
    const appRoot = path.join(__dirname, "../..");
    const viteCliPath = path.join(appRoot, "node_modules", "vite", "bin", "vite.js");
    const nodeExe = process.execPath;

    viteProcess = spawn(nodeExe, [viteCliPath], {
      cwd: appRoot,
      env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });

    viteProcess.stdout.on("data", (data) => {
      const out = data.toString();
      process.stdout.write(`[vite] ${out}`);
      // "ready" または "Local:" が出たら起動完了
      if (out.includes("Local:") || out.includes("ready in")) {
        resolve();
      }
    });

    viteProcess.stderr.on("data", (data) => {
      process.stderr.write(`[vite] ${data}`);
    });

    viteProcess.on("error", (err) => {
      console.error("[vite] 起動失敗:", err.message);
      resolve(); // エラーでも先に進む
    });
  });
}

// ── IPC ハンドラ登録 ──────────────────────────────────────────
ipcMain.handle("ping", () => "pong");

async function flushProjectDrafts() {
  await require("./taskDraftFlush").flushWindowDrafts(ipcMain, [mainWindow, ...detailWindows.values()]);
}

async function activateProject(rootDir, create = false, name = "", guideOptions) {
  const release = projectOperations.beginTransition();
  try {
    await flushProjectDrafts();
    detailWindows.forEach((win) => { if (!win.isDestroyed()) win.close(); });
    await watcher.stopWatcher();
    reminderService.stop();
    aiService.closeAiService();
    const { guideResults, ...project } = create
      ? projectService.createProject(rootDir, name, guideOptions)
      : projectService.openProject(rootDir);
    servicesReady = initializeServicesAfterWindowReady();
    await servicesReady;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("project:changed", project);
    return { ok: true, project, guideResults };
  } finally { release(); }
}

ipcMain.handle("projects:getCurrent", () => projectService.getCurrent());
for (const method of ["getState", "setPicked", "reorder"]) {
  ipcMain.handle(`pickup:${method}`, async (_event, request) => {
    try {
      await servicesReady;
      if (projectOperations.isTransitioning()) throw new Error("プロジェクトの切替または復元が進行中です。");
      return { ok: true, ...pickupService[method](request) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
}
ipcMain.handle("projects:listRecent", () => projectService.listRecent());
ipcMain.handle("projects:chooseAndOpen", async () => {
  const result = await dialog.showOpenDialog({ title: "Cotaskaプロジェクトを開く", properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  try { return await activateProject(result.filePaths[0]); } catch (err) { return { ok: false, error: err.message }; }
});
async function chooseGuideOptions(input = {}) {
  const options = { rules: input.rules !== false, template: input.template !== false, append: input.append === true };
  if (options.rules && input.link === true) {
    const choice = await dialog.showOpenDialog(mainWindow, {
      title: "開発ルートを選択（AGENTS.md に案内を追加）", properties: ["openDirectory"],
    });
    if (choice.canceled || !choice.filePaths[0]) return null;
    options.developmentRoot = choice.filePaths[0];
  }
  return options;
}

ipcMain.handle("projects:generateGuides", async (event, input = {}) => {
  try {
    const project = projectContext.getCurrent();
    if (event.sender !== mainWindow?.webContents || project.projectSessionId !== input.projectSessionId ||
        projectOperations.isTransitioning()) throw new Error("プロジェクトを確認してください。");
    const options = await chooseGuideOptions(input);
    if (!options) return { ok: false, canceled: true };
    if (projectContext.getCurrentOrNull() !== project || projectOperations.isTransitioning()) {
      throw new Error("プロジェクトが切り替わりました。");
    }
    return { ok: true, guideResults: require("./projectGuides").generateGuides(project, options) };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle("projects:chooseAndCreate", async (event, input = {}) => {
  if (event.sender !== mainWindow?.webContents) return { ok: false, error: "メイン画面で操作してください。" };
  const result = await dialog.showOpenDialog(mainWindow, { title: "Cotaskaプロジェクトを作成", properties: ["openDirectory", "createDirectory"] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  try {
    const options = await chooseGuideOptions(input);
    if (!options) return { ok: false, canceled: true };
    const created = await activateProject(result.filePaths[0], true, input.name, options);
    const failures = created.guideResults.filter(item => item.error);
    if (failures.length) {
      await dialog.showMessageBox(mainWindow, {
        type: "warning", message: "プロジェクトを作成しました。一部の文書は変更していません。",
        detail: failures.map(item => item.file + "\n" + item.error).join("\n\n") +
          "\n\n左下のプロジェクトメニュー「AIエージェント連携」から再実行できます。",
      });
    }
    return created;
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle("projects:openRecent", async (_event, projectId) => {
  const entry = projectService.listRecent().find((x) => x.projectId === projectId);
  if (!entry) return { ok: false, error: "プロジェクト履歴が見つかりません。" };
  try { return await activateProject(entry.path); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle("projects:removeRecent", (_event, projectId) => projectService.removeRecent(projectId));
ipcMain.handle("projects:migrateLegacy", async () => {
  const guideOptions = {
    type: "info",
    title: "旧Cotaska Portableから移行",
    message: "移行元と移行先を2回指定してください。",
    detail: [
      "1回目：旧Cotaska Portableフォルダ（dataフォルダを含む場所）",
      "2回目：新しいCotaskaプロジェクトの保存先",
    ].join("\n"),
    buttons: ["移行を開始", "キャンセル"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const guide = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, guideOptions)
    : await dialog.showMessageBox(guideOptions);
  if (guide.response !== 0) return { ok: false, canceled: true };

  const source = await dialog.showOpenDialog({ title: "旧Cotaska Portableフォルダを選択", properties: ["openDirectory"] });
  if (source.canceled || !source.filePaths[0]) return { ok: false, canceled: true };
  const target = await dialog.showOpenDialog({ title: "新しいCotaskaプロジェクトの保存先を選択", properties: ["openDirectory", "createDirectory"] });
  if (target.canceled || !target.filePaths[0]) return { ok: false, canceled: true };
  try {
    const release = projectOperations.beginTransition();
    try {
      await flushProjectDrafts();
      detailWindows.forEach((win) => { if (!win.isDestroyed()) win.close(); });
      await watcher.stopWatcher(); reminderService.stop(); aiService.closeAiService();
      const project = projectService.migrateLegacy(source.filePaths[0], target.filePaths[0]);
      servicesReady = initializeServicesAfterWindowReady(); await servicesReady;
      return { ok: true, project };
    } finally { release(); }
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle("projects:returnToSelector", async () => {
  let release;
  try {
    release = projectOperations.beginTransition();
    await flushProjectDrafts();
    detailWindows.forEach((win) => { if (!win.isDestroyed()) win.close(); });
    await watcher.stopWatcher();
    reminderService.stop();
    aiService.closeAiService();
    projectContext.clear();
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
  finally { release?.(); }
});
ipcMain.handle("projects:createShortcut", async () => {
  const project = projectContext.getCurrent();
  const safeName = project.name.replace(/[<>:"/\\|?*]/g, "_");
  const saveOptions = {
    title: "ショートカットの保存先を選択",
    defaultPath: path.join(app.getPath("desktop"), `Cotaska - ${safeName}.lnk`),
    buttonLabel: "ショートカットを作る",
    filters: [{ name: "Windows ショートカット", extensions: ["lnk"] }],
  };
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showSaveDialog(mainWindow, saveOptions)
    : await dialog.showSaveDialog(saveOptions);
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };

  const shortcutPath = result.filePath.toLowerCase().endsWith(".lnk")
    ? result.filePath
    : `${result.filePath}.lnk`;
  const operation = fs.existsSync(shortcutPath) ? "replace" : "create";
  const created = shell.writeShortcutLink(shortcutPath, operation, { target: process.execPath, cwd: path.dirname(process.execPath), args: `--project "${project.rootDir}"`, description: `${project.name}をCotaskaで開く`, icon: process.execPath, iconIndex: 0, appUserModelId: APP_USER_MODEL_ID_BASE });
  return { ok: created, path: shortcutPath, error: created ? null : "ショートカットを作成できませんでした。" };
});

ipcMain.handle("app:getInfo", () => getAppInfo());

ipcMain.handle("app:checkForUpdates", async () => checkForUpdates());

ipcMain.handle("app:openDownloadPage", async (_e, url) => openDownloadPage(url));

ipcMain.handle("startup:getProgress", async () => startupProgress);

ipcMain.handle("updates:getStatus", async () => updaterState);

ipcMain.handle("updates:check", async () => checkAutoUpdate());

ipcMain.handle("updates:download", async () => downloadAutoUpdate());

ipcMain.handle("updates:install", async () => installAutoUpdate());

ipcMain.handle("settings:get", async () => withRuntimeAuth(settingsService.getSettings(), forceClaudeBedrock));

ipcMain.handle("settings:update", async (_e, patch) => {
  try {
    const result = withRuntimeAuth(settingsService.updateSettings(patch), forceClaudeBedrock);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(formatWindowTitle(result.settings.displayName));
    }
    return result;
  } catch (err) {
    logger.error("settings:update failed", err);
    return { ok: false, error: err.message || "設定保存に失敗しました。" };
  }
});

ipcMain.handle("settings:chooseExternalEditor", async () => {
  const result = await dialog.showOpenDialog({
    title: "外部エディタを選択",
    properties: ["openFile"],
    filters: process.platform === "win32"
      ? [{ name: "実行ファイル", extensions: ["exe", "cmd", "bat"] }, { name: "すべてのファイル", extensions: ["*"] }]
      : [{ name: "すべてのファイル", extensions: ["*"] }],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: result.filePaths[0] };
});

ipcMain.handle("settings:chooseAiWorkdir", async () => {
  const result = await dialog.showOpenDialog({
    title: "作業フォルダを選択",
    defaultPath: settingsService.getSettings().settings.aiChat?.workdir || undefined,
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: result.filePaths[0] };
});

ipcMain.handle("backup:chooseDirectory", async () => {
  const result = await dialog.showOpenDialog({
    title: "バックアップ保存先を選択",
    defaultPath: getDefaultBackupDir(),
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: result.filePaths[0] };
});

ipcMain.handle("backup:chooseRestoreDirectory", async () => {
  const result = await dialog.showOpenDialog({
    title: "復元元バックアップzipを選択",
    defaultPath: getDefaultBackupDir(),
    properties: ["openFile"],
    filters: [
      { name: "Cotaskaバックアップ", extensions: ["zip"] },
      { name: "すべてのファイル", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: result.filePaths[0] };
});

ipcMain.handle("backup:create", async (_e, targetDir) => {
  try {
    if (projectOperations.isTransitioning()) throw new Error("プロジェクトの切替または復元が進行中です。");
    return backupService.createBackup(targetDir);
  } catch (err) {
    logger.error("backup:create failed", err);
    return { ok: false, error: err.message || "バックアップ作成に失敗しました。" };
  }
});

ipcMain.handle("backup:restore", async (_e, sourceDir) => {
  let release;
  const previousSession = projectContext.getCurrentOrNull()?.projectSessionId;
  try {
    release = projectOperations.beginTransition();
    await flushProjectDrafts();
    return await backupService.restoreBackup(sourceDir);
  } catch (err) {
    logger.error("backup:restore failed", err);
    return { ok: false, error: err.message || "バックアップ復元に失敗しました。" };
  } finally {
    release?.();
    const current = projectService.getCurrent();
    if (current && current.projectSessionId !== previousSession) notifyProjectWindows("project:changed", current);
  }
});

const clipboardImageStore = require('./aiClipboardImages').createImageStore(aiService, taskService,
  (threadId) => ['codex', 'claude'].some((provider) => aiProviderRegistry.resolveProvider(provider).listActiveRuns().some((run) => run.thread_id === threadId)));
ipcMain.handle('aiChat:pasteImages', async (_event, threadId, images) => {
  await servicesReady;
  try {
    const maxFiles = Number(settingsService.getSettings().settings.aiChat?.maxReferenceFiles || 10);
    if (!Array.isArray(images) || images.length > maxFiles) throw new Error('画像の件数上限を超えています。');
    for (const image of images || []) {
      if (typeof image?.base64 !== 'string' || image.base64.length > 14 * 1024 * 1024) throw new Error('画像データが不正です。');
      if (nativeImage.createFromBuffer(Buffer.from(image.base64, 'base64')).isEmpty()) throw new Error('画像を読み込めませんでした。');
    }
    const result = clipboardImageStore.save(threadId, images, maxFiles);
    const taskId = aiService.getThread(threadId)?.primary_task_id;
    if (taskId) notifyAttachmentsChanged(taskId);
    return result;
  } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('aiChat:getImageUsage', async () => {
  await servicesReady;
  try { return { ok: true, ...clipboardImageStore.usage() }; }
  catch (error) { return { ok: false, error: error.message }; }
});

ipcMain.handle("aiChat:getDbInfo", async () => {
  await servicesReady;
  try {
    return aiService.getDbInfo();
  } catch (err) {
    logger.error("aiChat:getDbInfo failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:startCodexLogin", async () => {
  await servicesReady;
  return codexSdkService.startLogin();
});
ipcMain.handle("aiChat:getCodexLoginStatus", () => codexSdkService.getLoginStatus());
ipcMain.handle("aiChat:cancelCodexLogin", () => codexSdkService.cancelLogin());
app.on("before-quit", () => codexSdkService.cancelLogin());

ipcMain.handle("aiChat:checkAuthStatus", async (_e, provider) => {
  await servicesReady;
  try {
    return await aiProviderRegistry.resolveProvider(provider).checkAuthStatus();
  } catch (err) {
    logger.error("aiChat:checkAuthStatus failed", err);
    return {
      ok: false,
      status: "error",
      label: "確認失敗",
      message: "AI認証状態を確認できませんでした。",
      checkedAt: new Date().toISOString(),
      needsLogin: false,
    };
  }
});

ipcMain.handle("aiChat:listThreads", async (_e, options) => {
  await servicesReady;
  try {
    return aiService.listThreads(options || {});
  } catch (err) {
    logger.error("aiChat:listThreads failed", err);
    return [];
  }
});

ipcMain.handle("aiChat:createThread", async (_e, input) => {
  await servicesReady;
  try {
    return { ok: true, thread: aiService.createThread(input || {}) };
  } catch (err) {
    logger.error("aiChat:createThread failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

const { assertThreadArchivable } = require("./aiThreadActions");
const pendingAiSends = new Map();

ipcMain.handle("aiChat:updateThread", async (_e, threadId, updates) => {
  await servicesReady;
  try {
    if (updates?.thread_status === "archived") assertThreadArchivable(threadId, aiProviderRegistry, pendingAiSends);
    return { ok: true, thread: aiService.updateThread(threadId, updates || {}) };
  } catch (err) {
    logger.error("aiChat:updateThread failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:archiveThread", async (_e, threadId) => {
  await servicesReady;
  try {
    assertThreadArchivable(threadId, aiProviderRegistry, pendingAiSends);
    return { ok: true, thread: aiService.archiveThread(threadId) };
  } catch (err) {
    logger.error("aiChat:archiveThread failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:listMessages", async (_e, threadId) => {
  await servicesReady;
  try {
    return aiService.listMessages(threadId);
  } catch (err) {
    logger.error("aiChat:listMessages failed", err);
    throw new Error("AIメッセージ履歴を読み込めませんでした。");
  }
});

ipcMain.handle("aiChat:addMessage", async (_e, input) => {
  await servicesReady;
  try {
    return { ok: true, message: aiService.addMessage(input || {}) };
  } catch (err) {
    logger.error("aiChat:addMessage failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:listReferences", async (_e, threadId) => {
  await servicesReady;
  try {
    return aiService.listReferences(threadId);
  } catch (err) {
    logger.error("aiChat:listReferences failed", err);
    throw new Error("AI参照ファイルを読み込めませんでした。");
  }
});

function getAiWorkdir() {
  const aiSettings = settingsService.getSettings().settings.aiChat || {};
  if (!String(aiSettings.workdir || "").trim()) {
    throw new Error("設定の作業フォルダが未設定です。設定画面で作業フォルダを選択してください。");
  }
  return path.resolve(aiSettings.workdir);
}

function resolveWorkdirPath(relativePath) {
  const workdir = getAiWorkdir();
  const targetPath = path.resolve(workdir, String(relativePath || ""));
  const relative = path.relative(workdir, targetPath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("作業フォルダ外のパスは操作できません。");
  }
  return { workdir, targetPath, relative };
}

function normalizeReferenceFileEntries(filePaths) {
  const workdir = getAiWorkdir();
  const inputPaths = Array.isArray(filePaths) ? filePaths : [];
  const files = inputPaths
    .map((filePath) => {
      if (!filePath) return null;
      const absolutePath = path.resolve(String(filePath));
      if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) return null;
      const relativePath = path.relative(workdir, absolutePath);
      const isInsideWorkdir = relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath);
      return {
        file_path: isInsideWorkdir ? relativePath : absolutePath,
        label: path.basename(absolutePath),
        absolute_path: absolutePath,
        is_external: !isInsideWorkdir,
      };
    })
    .filter(Boolean);

  return {
    ok: files.length > 0,
    files,
    skippedCount: inputPaths.length - files.length,
  };
}

const AI_TEXT_PREVIEW_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".json",
  ".yaml",
  ".yml",
  ".css",
  ".html",
  ".htm",
  ".py",
  ".ps1",
  ".sql",
  ".xml",
  ".csv",
  ".log",
]);

function resolveAiPreviewFilePath(filePath) {
  if (!filePath) throw new Error("ファイルパスが指定されていません。");
  if (require("./aiClipboardImages").parseLocator(filePath)) return require("./aiClipboardImages").resolveImage(filePath);
  if (path.isAbsolute(String(filePath))) return path.resolve(String(filePath));
  const { targetPath } = resolveWorkdirPath(filePath);
  return targetPath;
}

function resolveAiChatLinkTarget(target, baseFilePath) {
  const rawTarget = String(target || "").trim();
  if (!rawTarget) throw new Error("リンク先が未指定です。");

  if (/^https?:\/\//i.test(rawTarget)) {
    return { ok: true, target_type: "url", url: rawTarget };
  }

  let candidatePath = rawTarget;
  if (/^file:\/\//i.test(rawTarget)) {
    try {
      const fileUrl = new URL(rawTarget);
      candidatePath = decodeURIComponent(fileUrl.pathname);
      if (/^\/[a-zA-Z]:/.test(candidatePath)) candidatePath = candidatePath.slice(1);
      if (fileUrl.hostname && fileUrl.hostname.toLowerCase() !== "localhost") {
        candidatePath = `\\\\${fileUrl.hostname}${candidatePath}`;
      }
    } catch {
      throw new Error("file URL の解析に失敗しました。");
    }
  } else if (/%[0-9a-fA-F]{2}/.test(candidatePath)) {
    try {
      candidatePath = decodeURIComponent(candidatePath);
    } catch {
      throw new Error("リンク先のURLデコードに失敗しました。");
    }
  }

  if (!path.isAbsolute(candidatePath)) {
    const basePath = String(baseFilePath || "").trim();
    const baseDir = basePath && fs.existsSync(basePath) && fs.statSync(basePath).isFile()
      ? path.dirname(basePath)
      : getAiWorkdir();
    candidatePath = path.resolve(baseDir, candidatePath);
  }

  const resolvedPath = path.normalize(stripFileLineSuffixIfExists(candidatePath));
  if (!fs.existsSync(resolvedPath)) throw new Error("対象のファイルまたはフォルダが見つかりません。");
  const stat = fs.statSync(resolvedPath);
  if (stat.isDirectory()) {
    return {
      ok: true,
      target_type: "folder",
      folder_path: resolvedPath,
      label: path.basename(resolvedPath),
    };
  }
  if (!stat.isFile()) throw new Error("対応していないリンク先です。");

  return {
    ok: true,
    target_type: "file",
    file_path: resolvedPath,
    label: path.basename(resolvedPath),
  };
}

ipcMain.handle("aiChat:listWorkdirTree", async () => {
  await servicesReady;
  try {
    const settingsResult = settingsService.getSettings();
    if (!settingsResult.configured?.aiChatWorkdir) {
      return {
        ok: false,
        error: "設定の作業フォルダが未設定です。設定画面で作業フォルダを選択してください。",
        rows: [],
        root: "",
        truncated: false,
        workdirConfigured: false,
      };
    }
    const workdir = getAiWorkdir();
    return { ok: true, workdirConfigured: true, ...await listWorkdirTree(workdir) };
  } catch (err) {
    logger.error("aiChat:listWorkdirTree failed", err);
    return { ok: false, error: err.message || String(err), rows: [] };
  }
});

ipcMain.handle("aiChat:previewFile", async (_e, filePath) => {
  await servicesReady;
  try {
    const targetPath = resolveAiPreviewFilePath(filePath);
    if (!fs.existsSync(targetPath)) throw new Error("対象のファイルが見つかりません。");
    const stat = fs.statSync(targetPath);
    if (!stat.isFile()) throw new Error("フォルダはプレビューできません。");
    const extension = path.extname(targetPath).toLowerCase();
    const result = {
      ok: true,
      path: targetPath,
      label: path.basename(targetPath),
      extension,
      size: stat.size,
      preview_type: "unsupported",
      content: "",
      url: "",
    };
    const imagePreview = readImagePreview(targetPath);
    if (imagePreview) return { ...result, ...imagePreview };
    if (extension === ".pdf") {
      result.preview_type = "pdf";
      result.url = pathToFileURL(targetPath).toString();
      return result;
    }
    if (AI_TEXT_PREVIEW_EXTENSIONS.has(extension) || stat.size <= 1024 * 256) {
      result.preview_type = "text";
      result.content = fs.readFileSync(targetPath, "utf8");
      return result;
    }
    return result;
  } catch (err) {
    logger.error("aiChat:previewFile failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:resolveLinkTarget", async (_e, target, baseFilePath) => {
  await servicesReady;
  try {
    return resolveAiChatLinkTarget(target, baseFilePath);
  } catch (err) {
    logger.warn("aiChat:resolveLinkTarget failed", {
      target: String(target || ""),
      detail: err.message || String(err),
    });
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:copyWorkdirPath", async (_e, filePath) => {
  await servicesReady;
  try {
    const { targetPath } = resolveWorkdirPath(filePath);
    clipboard.writeText(targetPath);
    return { ok: true, path: targetPath };
  } catch (err) {
    logger.error("aiChat:copyWorkdirPath failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:revealWorkdirPath", async (_e, filePath) => {
  await servicesReady;
  try {
    const { targetPath } = resolveWorkdirPath(filePath);
    if (!fs.existsSync(targetPath)) throw new Error("対象のファイルまたはフォルダが見つかりません。");
    shell.showItemInFolder(targetPath);
    return { ok: true, path: targetPath };
  } catch (err) {
    logger.error("aiChat:revealWorkdirPath failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:deleteWorkdirPath", async (_e, filePath) => {
  await servicesReady;
  try {
    const { targetPath } = resolveWorkdirPath(filePath);
    if (!fs.existsSync(targetPath)) throw new Error("対象のファイルまたはフォルダが見つかりません。");
    const stat = fs.statSync(targetPath);
    const result = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: ["削除", "キャンセル"],
      defaultId: 1,
      cancelId: 1,
      title: "削除の確認",
      message: `${stat.isDirectory() ? "フォルダ" : "ファイル"}を削除しますか？`,
      detail: targetPath,
    });
    if (result.response !== 0) return { ok: false, canceled: true };
    fs.rmSync(targetPath, { recursive: stat.isDirectory(), force: false });
    return { ok: true, path: targetPath };
  } catch (err) {
    logger.error("aiChat:deleteWorkdirPath failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:chooseReferenceFiles", async (event) => {
  await servicesReady;
  try {
    const workdir = getAiWorkdir();
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      title: "参照ファイルを選択",
      defaultPath: workdir,
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "参照ファイル", extensions: ["md", "txt", "js", "jsx", "ts", "tsx", "json", "yaml", "yml", "css", "html", "py", "ps1", "sql"] },
        { name: "すべてのファイル", extensions: ["*"] },
      ],
    };
    const result = ownerWindow && !ownerWindow.isDestroyed()
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || !result.filePaths?.length) {
      return { ok: false, canceled: true };
    }

    const normalized = normalizeReferenceFileEntries(result.filePaths);
    if (!normalized.ok) {
      return { ok: false, error: "存在しないファイル、またはフォルダは参照ファイルに追加できません。" };
    }
    return normalized;
  } catch (err) {
    logger.error("aiChat:chooseReferenceFiles failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:normalizeReferenceFiles", async (_e, filePaths) => {
  await servicesReady;
  try {
    const normalized = normalizeReferenceFileEntries(filePaths);
    if (!normalized.ok) {
      return { ok: false, error: "存在しないファイル、またはフォルダは参照ファイルに追加できません。" };
    }
    return normalized;
  } catch (err) {
    logger.error("aiChat:normalizeReferenceFiles failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:addReference", async (_e, input) => {
  await servicesReady;
  try {
    return { ok: true, reference: aiService.addReference(input || {}) };
  } catch (err) {
    logger.error("aiChat:addReference failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:createTaskChatThread", async (_e, taskId) => {
  await servicesReady;
  try {
    const task = taskService.getTaskById(taskId);
    if (!task) throw new Error(`タスクが見つかりません: ${taskId}`);
    const taskFilePath = taskService.getTaskFilePath(taskId);
    if (!fs.existsSync(taskFilePath)) throw new Error(`タスクファイルが見つかりません: ${taskId}`);
    const workdir = getAiWorkdir();
    const relativePath = path.relative(workdir, taskFilePath);
    const isInsideWorkdir = relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath);
    const filePath = isInsideWorkdir ? relativePath : taskFilePath;
    let thread = aiService.findActiveThreadByPrimaryTaskId(task.id);
    const created = !thread;
    if (!thread) {
      thread = aiService.createThread({
        title: `${task.id} ${task.title || "タスク相談"}`,
        primary_task_id: task.id,
      });
    }
    let reference = aiService.listReferences(thread.thread_id)
      .find((item) => item.ref_type === "file" && item.ref_id === task.id);
    if (!reference) {
      reference = aiService.addReference({
        thread_id: thread.thread_id,
        ref_type: "file",
        ref_id: task.id,
        file_path: filePath,
        label: `${task.id}.md`,
      });
    }
    return { ok: true, thread: aiService.getThread(thread.thread_id), reference, created };
  } catch (err) {
    logger.error("aiChat:createTaskChatThread failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:removeReference", async (_e, referenceId) => {
  await servicesReady;
  try {
    const result = clipboardImageStore.remove(referenceId);
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('attachments:changed', { taskId: result.taskId });
    return result;
  } catch (err) {
    logger.error("aiChat:removeReference failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:listProposals", async (_e, threadId) => {
  await servicesReady;
  try {
    return aiService.listProposals(threadId);
  } catch (err) {
    logger.error("aiChat:listProposals failed", err);
    return [];
  }
});

ipcMain.handle("aiChat:createProposal", async (_e, input) => {
  await servicesReady;
  try {
    return { ok: true, proposal: aiService.createProposal(input || {}) };
  } catch (err) {
    logger.error("aiChat:createProposal failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:updateProposal", async (_e, proposalId, updates) => {
  await servicesReady;
  try {
    return { ok: true, proposal: aiService.updateProposal(proposalId, updates || {}) };
  } catch (err) {
    logger.error("aiChat:updateProposal failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

function ensurePathInside(baseDir, targetPath) {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, targetPath || "");
  const relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("作業フォルダ外のファイルは更新できません。");
  }
  return target;
}

function applyAiProposal(proposalId) {
  const proposal = aiService.getProposal(proposalId);
  if (!proposal) throw new Error(`AI proposal not found: ${proposalId}`);
  if (!["pending", "approved"].includes(proposal.proposal_status)) {
    throw new Error(`この提案は反映できない状態です: ${proposal.proposal_status}`);
  }

  const payload = proposal.payload || {};
  let result;
  if (proposal.action_type === "update_task") {
    const taskId = proposal.target_id || payload.id;
    if (!taskId) throw new Error("更新対象タスクIDがありません。");
    const updates = { ...payload, id: taskId };
    result = taskService.updateTask(taskId, updates);
  } else if (proposal.action_type === "create_task") {
    result = taskService.addTask(payload);
  } else if (proposal.action_type === "update_file") {
    const filePath = ensurePathInside(getAiWorkdir(), payload.file_path || payload.path || proposal.target_id);
    if (typeof payload.content !== "string") {
      throw new Error("update_file には content が必要です。");
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, payload.content, "utf8");
    result = { success: true, filePath };
  } else {
    throw new Error(`未対応の提案種別です: ${proposal.action_type}`);
  }

  const applied = aiService.updateProposal(proposalId, { proposal_status: "applied" });
  return { ok: true, proposal: applied, result };
}

ipcMain.handle("aiChat:applyProposal", async (_e, proposalId) => {
  await servicesReady;
  try {
    return applyAiProposal(proposalId);
  } catch (err) {
    logger.error("aiChat:applyProposal failed", err);
    try {
      aiService.updateProposal(proposalId, {
        proposal_status: "failed",
        error_message: err.message || String(err),
      });
    } catch (_updateErr) {
      // keep the original error as the user-facing failure
    }
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:listRuns", async (_e, threadId) => {
  await servicesReady;
  try {
    return aiService.listRuns(threadId);
  } catch (err) {
    logger.error("aiChat:listRuns failed", err);
    return [];
  }
});

ipcMain.handle("aiChat:listActiveRuns", async () => {
  await servicesReady;
  try {
    return ["codex", "claude"].flatMap((provider) => aiProviderRegistry.resolveProvider(provider).listActiveRuns());
  } catch (err) {
    logger.error("aiChat:listActiveRuns failed", err);
    return [];
  }
});

ipcMain.handle("aiChat:listRunEvents", async (_e, input) => {
  await servicesReady;
  try {
    return ["codex", "claude"].flatMap((provider) => aiProviderRegistry.resolveProvider(provider).listRunEvents(input || {}));
  } catch (err) {
    logger.error("aiChat:listRunEvents failed", err);
    return [];
  }
});

ipcMain.handle("aiChat:purgeOldData", async (_e, days) => {
  await servicesReady;
  try {
    const result = aiService.purgeOldData(days);
    try {
      const usage = clipboardImageStore.cleanup(result.removedImageLocators, true);
      for (const locator of result.removedImageLocators) {
        const taskId = require('./aiClipboardImages').parseLocator(locator)?.taskId;
        if (taskId) notifyAttachmentsChanged(taskId);
      }
      return { ...result, ...usage };
    }
    catch (error) { return { ...result, imageCleanupError: error.message }; }
  } catch (err) {
    logger.error("aiChat:purgeOldData failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:setActiveThread", (_e, threadId) => {
  aiResponseNotificationService.setActiveThread(threadId);
  try {
    return { ok: true, thread: aiService.markThreadRead(threadId) };
  } catch (err) {
    logger.error("aiChat:setActiveThread failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle("aiChat:sendMessage", async (_e, input) => {
  const threadId = input?.thread_id;
  let claimedThread = false;
  let releaseProject;
  try {
    releaseProject = projectOperations.beginRun();
    await servicesReady;
    if (threadId && aiService.getThread(threadId)?.thread_status === "archived") {
      throw new Error("アーカイブ済みのスレッドです。復元してから送信してください。");
    }
    if (threadId) {
      pendingAiSends.set(threadId, (pendingAiSends.get(threadId) || 0) + 1);
      claimedThread = true;
    }
    const result = await aiProviderRegistry.resolveProvider(input?.executionSettings?.provider).sendMessage({
      ...(input || {}),
      onEvent: (payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("aiChat:runEvent", payload);
        }
      },
    });
    if (result?.ok !== false && !result?.canceled && result?.thread && result?.assistantMessage) {
      if (!aiResponseNotificationService.isActiveThread(result.thread.thread_id)) {
        const unreadThread = aiService.markThreadUnread(result.thread.thread_id);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("aiChat:threadUpdated", {
            thread_id: unreadThread.thread_id,
            reason: "assistant-response",
          });
        }
      }
      aiResponseNotificationService.notifyAiResponse({
        requestId: input?.request_id || input?.requestId,
        thread: result.thread,
        assistantMessage: result.assistantMessage,
        onClick: (threadId) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send("aiChat:openThread", { thread_id: threadId });
        },
      });
    }
    return result;
  } catch (err) {
    logger.error("aiChat:sendMessage failed", err);
    return { ok: false, error: err.message || String(err) };
  } finally {
    releaseProject?.();
    if (claimedThread) {
      const count = pendingAiSends.get(threadId) - 1;
      if (count > 0) pendingAiSends.set(threadId, count);
      else pendingAiSends.delete(threadId);
    }
  }
});

ipcMain.handle("aiChat:cancelRun", async (_e, requestId) => {
  await servicesReady;
  try {
    const provider = ["codex", "claude"].map((name) => aiProviderRegistry.resolveProvider(name))
      .find((service) => service.listActiveRuns().some((run) => run.request_id === requestId));
    return provider ? provider.cancelRun(requestId) : { ok: false, error: "中断対象のAI処理が見つかりませんでした。" };
  } catch (err) {
    logger.error("aiChat:cancelRun failed", err);
    return { ok: false, error: err.message || String(err) };
  }
});

function notifyAttachmentsChanged(taskId) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('attachments:changed', { taskId });
  }
}

for (const action of ['list', 'add', 'addDroppedFiles', 'open', 'reveal', 'delete', 'pasteImage', 'readImage', 'preview']) {
  ipcMain.handle(`attachments:${action}`, async (event, taskId, value) => {
    await servicesReady;
    try {
      let result;
      if (action === 'delete' || action === 'reveal') {
        await require('./attachmentFileActions').performAttachmentFileAction({ taskService, attachmentService, shell }, action, taskId, value);
      } else if (action === 'preview') {
        const root = projectContext.getCurrent().rootDir;
        result = await documentPreviewService.preview(taskId, value);
        if (projectContext.getCurrent().rootDir !== root) throw new Error('プロジェクトが変更されました。再度開いてください。');
      } else if (action === 'pasteImage') {
        const root = projectContext.getCurrent().rootDir;
        const png = await readClipboardPng(clipboard, nativeImage);
        if (projectContext.getCurrent().rootDir !== root) throw new Error('プロジェクトが変更されました。再度貼り付けてください。');
        result = attachmentService.saveImage(taskId, png);
      } else if (action === 'addDroppedFiles') {
        if (!Array.isArray(value) || !value.length || value.some((filePath) => typeof filePath !== 'string' || !path.isAbsolute(filePath))) {
          throw new Error('ローカルのファイルをドロップしてください。');
        }
        result = attachmentService.add(taskId, value);
      } else if (action === 'add') {
        const projectRoot = projectContext.getCurrent().rootDir;
        const owner = BrowserWindow.fromWebContents(event.sender);
        const options = { title: 'タスクに添付するファイルを選択', properties: ['openFile', 'multiSelections'] };
        const selected = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
        if (selected.canceled) return { ok: true, canceled: true };
        if (projectContext.getCurrent().rootDir !== projectRoot) throw new Error('プロジェクトが変更されました。再度選択してください');
        result = attachmentService.add(taskId, selected.filePaths);
      } else if (action === 'open') {
        const error = await shell.openPath(attachmentService.file(taskId, value));
        if (error) throw new Error(error);
      } else result = attachmentService[action](taskId, value);
      if (['add', 'addDroppedFiles', 'delete', 'pasteImage'].includes(action)) notifyAttachmentsChanged(taskId);
      return { ok: true, result };
    } catch (error) {
      if (['add', 'addDroppedFiles', 'delete', 'pasteImage'].includes(action)) notifyAttachmentsChanged(taskId);
      return { ok: false, error: error.message };
    }
  });
}

ipcMain.handle("tasks:getAll", async () => {
  await servicesReady;
  logger.debug("IPC: tasks:getAll called");
  try {
    const rows = taskService.getAllTasks();
    logger.info("tasks:getAll success", { count: rows.length });
    return rows;
  } catch (err) {
    logger.error("tasks:getAll failed", err);
    return [];
  }
});

ipcMain.handle("tasks:add", async (_e, task) => {
  await servicesReady;
  logger.info("IPC: tasks:add", { title: task.title, list: task.list, parent: task.parent, due_date: task.due_date });
  try {
    const result = taskService.addTask(task);
    logger.debug("Task add success", { id: result.id });
    return result;
  } catch (err) {
    logger.error("tasks:add failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:update", async (_e, updates) => {
  await servicesReady;
  logger.debug("IPC: tasks:update", { id: updates.id });
  try {
    const { _projectId, ...patch } = updates;
    if (_projectId && _projectId !== projectContext.getCurrent().projectId) throw new Error("プロジェクトが変更されたため保存を中止しました。");
    const result = taskService.updateTask(patch.id, patch);
    logger.debug("Task update success", { id: updates.id });
    return result;
  } catch (err) {
    logger.error("tasks:update failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:reorder", async (_e, payload) => {
  await servicesReady;
  logger.debug("IPC: tasks:reorder", {
    orderedCount: Array.isArray(payload?.ordered_ids) ? payload.ordered_ids.length : 0,
    updatedFieldCount: payload?.field_updates ? Object.keys(payload.field_updates).length : 0,
  });
  try {
    const result = taskService.reorderTasks(payload);
    logger.info("tasks:reorder success", { updatedCount: result.updated_count });
    return result;
  } catch (err) {
    logger.error("tasks:reorder failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:updateContent", async (_e, id, content) => {
  await servicesReady;
  logger.debug("IPC: tasks:updateContent", { id });
  try {
    const result = taskService.updateTaskContent(id, content);
    logger.debug("Task content update success", { id });
    return result;
  } catch (err) {
    logger.error("tasks:updateContent failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:completeTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:completeTask", { id });
  try {
    const result = taskService.completeTask(id);
    logger.info("task completed", { id });
    return result;
  } catch (err) {
    logger.error("tasks:completeTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:reopenTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:reopenTask", { id });
  try {
    const result = taskService.reopenTask(id);
    logger.info("task reopened", { id });
    return result;
  } catch (err) {
    logger.error("tasks:reopenTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:trashTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:trashTask", { id });
  try {
    const result = taskService.trashTask(id);
    logger.info("task trashed", { id });
    return result;
  } catch (err) {
    logger.error("tasks:trashTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:restoreTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:restoreTask", { id });
  try {
    const result = taskService.restoreTask(id);
    logger.info("task restored", { id });
    return result;
  } catch (err) {
    logger.error("tasks:restoreTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:restoreTasks", async (_e, ids) => {
  await servicesReady;
  logger.debug("IPC: tasks:restoreTasks", { count: Array.isArray(ids) ? ids.length : 0 });
  try {
    const result = taskService.restoreTasks(ids);
    logger.info("tasks restored", { count: result.count });
    return result;
  } catch (err) {
    logger.error("tasks:restoreTasks failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:deleteTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:deleteTask", { id });
  try {
    const result = taskService.deleteTask(id);
    reconcilePickupAfterArchive();
    logger.info("task deleted", { id });
    return result;
  } catch (err) {
    logger.error("tasks:deleteTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:deleteTasks", async (_e, ids) => {
  await servicesReady;
  logger.debug("IPC: tasks:deleteTasks", { count: Array.isArray(ids) ? ids.length : 0 });
  try {
    const result = taskService.deleteTasks(ids);
    reconcilePickupAfterArchive();
    logger.info("tasks deleted", { count: result.count });
    return result;
  } catch (err) {
    logger.error("tasks:deleteTasks failed", err);
    reconcilePickupAfterArchive();
    return { ok: false, error: err.message };
  }
});

function reconcilePickupAfterArchive() {
  try {
    const { projectSessionId } = projectContext.getCurrent();
    const { warning } = pickupService.getState({ projectSessionId });
    if (warning) notifyProjectWindows("pickup:changed", { projectSessionId, warning });
  } catch (error) {
    logger.warn("pickup archive cleanup failed", error);
  }
}

ipcMain.handle("tasks:duplicateTask", async (_e, id) => {
  await servicesReady;
  logger.debug("IPC: tasks:duplicateTask", { id });
  try {
    const result = taskService.duplicateTask(id);
    logger.info("task duplicated", { id, newId: result.id });
    return result;
  } catch (err) {
    logger.error("tasks:duplicateTask failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tasks:getTrashed", async () => {
  await servicesReady;
  logger.debug("IPC: tasks:getTrashed called");
  try {
    const rows = taskService.getTrashedTasks();
    logger.info("getTrashed success", { count: rows.length });
    return rows;
  } catch (err) {
    logger.error("tasks:getTrashed failed", err);
    return [];
  }
});

ipcMain.handle("tasks:getCompleted", async () => {
  await servicesReady;
  logger.debug("IPC: tasks:getCompleted called");
  try {
    const rows = taskService.getCompletedTasks();
    logger.info("getCompleted success", { count: rows.length });
    return rows;
  } catch (err) {
    logger.error("tasks:getCompleted failed", err);
    return [];
  }
});

ipcMain.handle("tasks:getCompletedPage", async (_e, options) => {
  await servicesReady;
  logger.debug("IPC: tasks:getCompletedPage called", options);
  try {
    const result = taskService.getCompletedTaskPage(options || {});
    logger.info("getCompletedPage success", {
      count: result.tasks.length,
      hasMore: result.hasMore,
    });
    return result;
  } catch (err) {
    logger.error("tasks:getCompletedPage failed", err);
    return { tasks: [], loadedCount: 0, hasMore: false, nextLimit: 0 };
  }
});

ipcMain.handle("tasks:search", async (_e, keyword) => {
  await servicesReady;
  logger.debug("IPC: tasks:search called");
  try {
    const rows = taskService.searchTasks(keyword);
    logger.info("tasks:search success", { count: rows.length });
    return rows;
  } catch (err) {
    logger.error("tasks:search failed", err);
    return [];
  }
});

ipcMain.handle("lists:getAll", async () => {
  await servicesReady;
  logger.debug("IPC: lists:getAll called");
  try {
    const rows = listService.getAllLists();
    logger.info("lists:getAll success", { count: rows.length });
    return rows;
  } catch (err) {
    logger.error("lists:getAll failed", err);
    return [];
  }
});

ipcMain.handle("lists:add", async (_e, list) => {
  await servicesReady;
  logger.info("IPC: lists:add", { name: list.name });
  try {
    const result = listService.addList(list);
    logger.debug("list added", { name: result.name });
    return result;
  } catch (err) {
    logger.error("lists:add failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("lists:update", async (_e, listName, updates) => {
  await servicesReady;
  logger.debug("IPC: lists:update", { name: listName });
  try {
    const result = listService.updateList(listName, updates);
    logger.info("list updated", { name: listName });
    return result;
  } catch (err) {
    logger.error("lists:update failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("lists:delete", async (_e, listName) => {
  await servicesReady;
  logger.debug("IPC: lists:delete", { name: listName });
  try {
    const result = listService.deleteList(listName);
    logger.info("list deleted", { name: listName });
    return result;
  } catch (err) {
    logger.error("lists:delete failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tags:getAll", async () => {
  await servicesReady;
  logger.debug("IPC: tags:getAll called");
  try {
    const tags = listService.getAllTags();
    logger.info("tags:getAll success", { count: tags.length });
    return tags;
  } catch (err) {
    logger.error("tags:getAll failed", err);
    return [];
  }
});

ipcMain.handle("tags:add", async (_e, tagName) => {
  await servicesReady;
  logger.debug("IPC: tags:add", { name: tagName });
  try {
    const result = listService.addTag(tagName);
    logger.info("tag added", { name: result.name });
    return result;
  } catch (err) {
    logger.error("tags:add failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("tags:delete", async (_e, tagName) => {
  await servicesReady;
  logger.debug("IPC: tags:delete", { name: tagName });
  try {
    const result = listService.removeTag(tagName);
    logger.info("tag deleted", { name: tagName });
    return result;
  } catch (err) {
    logger.error("tags:delete failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("taskTags:set", async (_e, taskId, tags) => {
  await servicesReady;
  logger.debug("IPC: taskTags:set", { taskId, tagCount: Array.isArray(tags) ? tags.length : 0 });
  try {
    const result = taskService.updateTaskTags(taskId, tags);
    logger.info("task tags updated", { taskId, tagCount: result.tags.length });
    return result;
  } catch (err) {
    logger.error("taskTags:set failed", err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("shell:openPath", async (_e, targetPath) => {
  await servicesReady;
  const rawPath = String(targetPath || "").trim();
  if (!rawPath) {
    return { ok: false, error: "ファイルパスが未指定です。" };
  }

  const normalizedPath = path.normalize(rawPath);
  if (!fs.existsSync(normalizedPath)) {
    logger.warn("shell:openPath target not found", { path: normalizedPath });
    return { ok: false, error: "対象ファイルが見つかりません。" };
  }

  try {
    const openResult = await shell.openPath(normalizedPath);
    if (openResult) {
      logger.error("shell:openPath failed", { path: normalizedPath, detail: openResult });
      return { ok: false, error: `既定アプリで開けませんでした: ${openResult}` };
    }

    logger.info("shell:openPath success", { path: normalizedPath });
    return { ok: true };
  } catch (err) {
    logger.error("shell:openPath exception", err);
    return { ok: false, error: err.message || "既定アプリ起動に失敗しました。" };
  }
});

ipcMain.handle("shell:revealPath", async (_e, targetPath) => {
  await servicesReady;
  const rawPath = String(targetPath || "").trim();
  if (!rawPath) {
    return { ok: false, error: "ファイルパスが未指定です。" };
  }

  const normalizedPath = path.normalize(rawPath);
  if (!fs.existsSync(normalizedPath)) {
    logger.warn("shell:revealPath target not found", { path: normalizedPath });
    return { ok: false, error: "対象のファイルまたはフォルダが見つかりません。" };
  }

  try {
    shell.showItemInFolder(normalizedPath);
    logger.info("shell:revealPath success", { path: normalizedPath });
    return { ok: true };
  } catch (err) {
    logger.error("shell:revealPath exception", err);
    return { ok: false, error: err.message || "エクスプローラーを開けませんでした。" };
  }
});

function stripFileLineSuffixIfExists(filePath) {
  const rawPath = String(filePath || "").trim();
  if (!rawPath || fs.existsSync(rawPath)) return rawPath;

  const match = rawPath.match(/^(.*):(\d+)(?::\d+)?$/);
  if (!match) return rawPath;

  const withoutLine = match[1];
  return withoutLine && fs.existsSync(withoutLine) ? withoutLine : rawPath;
}

async function openShellTarget(target, baseDir) {
  const rawTarget = String(target || "").trim();
  const rawBaseDir = String(baseDir || "").trim();
  if (!rawTarget) {
    return { ok: false, error: "リンク先が未指定です。" };
  }

  // URL は既定ブラウザで開く
  if (/^https?:\/\//i.test(rawTarget)) {
    try {
      const result = await shell.openExternal(rawTarget);
      if (!result) {
        logger.info("shell:openTarget url success", { target: rawTarget });
        return { ok: true, targetType: "url", opened: rawTarget };
      }
      logger.error("shell:openTarget url failed", { target: rawTarget, detail: result });
      return { ok: false, error: `既定ブラウザで開けませんでした: ${result}` };
    } catch (err) {
      logger.error("shell:openTarget url exception", err);
      return { ok: false, error: err.message || "既定ブラウザ起動に失敗しました。" };
    }
  }

  // file:// はローカルパスへ変換
  let candidatePath = rawTarget;
  if (/^file:\/\//i.test(rawTarget)) {
    try {
      candidatePath = decodeURIComponent(new URL(rawTarget).pathname);
      if (/^\/[a-zA-Z]:/.test(candidatePath)) {
        candidatePath = candidatePath.slice(1);
      }
      candidatePath = stripFileLineSuffixIfExists(candidatePath);
    } catch {
      return { ok: false, error: "file URL の解析に失敗しました。" };
    }
  } else if (/%[0-9a-fA-F]{2}/.test(candidatePath)) {
    // MarkdownIt がローカルパスを % エンコードするため復元する
    try {
      candidatePath = decodeURIComponent(candidatePath);
    } catch {
      // decode 失敗時は元文字列のまま評価する
    }
  }

  if (!path.isAbsolute(candidatePath)) {
    const base = rawBaseDir && fs.existsSync(rawBaseDir) ? rawBaseDir : process.cwd();
    candidatePath = path.resolve(base, candidatePath);
  }

  const normalizedPath = path.normalize(stripFileLineSuffixIfExists(candidatePath));
  if (!fs.existsSync(normalizedPath)) {
    logger.warn("shell:openTarget target not found", { path: normalizedPath, baseDir: rawBaseDir || null });
    return { ok: false, error: "対象のファイルまたはフォルダが見つかりません。" };
  }

  try {
    const stat = fs.statSync(normalizedPath);
    const targetType = stat.isDirectory() ? "folder" : "file";
    const openResult = await shell.openPath(normalizedPath);
    if (openResult) {
      logger.error("shell:openTarget path failed", { path: normalizedPath, detail: openResult });
      return { ok: false, error: `既定アプリで開けませんでした: ${openResult}` };
    }

    logger.info("shell:openTarget path success", { path: normalizedPath, targetType });
    return { ok: true, targetType, opened: normalizedPath };
  } catch (err) {
    logger.error("shell:openTarget path exception", err);
    return { ok: false, error: err.message || "リンク先の起動に失敗しました。" };
  }
}

ipcMain.handle("shell:openTaskFile", async (_e, taskId) => {
  await servicesReady;

  try {
    const filePath = taskService.getTaskFilePath(taskId);
    if (!fs.existsSync(filePath)) {
      logger.warn("shell:openTaskFile target not found", { taskId, path: filePath });
      return { ok: false, error: "対象ファイルが見つかりません。" };
    }

    const settings = settingsService.getSettings().settings;
    const editorPath = String(settings.externalEditorPath || "").trim();
    if (editorPath) {
      if (!fs.existsSync(editorPath)) {
        logger.warn("shell:openTaskFile external editor not found", { taskId, editorPath });
        return { ok: false, error: "外部エディタが見つかりません。設定画面でパスを確認してください。" };
      }

      const child = spawn(editorPath, [filePath], {
        detached: true,
        stdio: "ignore",
        shell: false,
      });
      child.unref();
      logger.info("shell:openTaskFile external editor success", { taskId, editorPath });
      return { ok: true };
    }

    const openResult = await shell.openPath(filePath);
    if (openResult) {
      logger.error("shell:openTaskFile failed", { taskId, path: filePath, detail: openResult });
      return { ok: false, error: `既定アプリで開けませんでした: ${openResult}` };
    }

    logger.info("shell:openTaskFile success", { taskId });
    return { ok: true };
  } catch (err) {
    logger.error("shell:openTaskFile failed", err);
    return { ok: false, error: err.message || "タスクファイルを開けませんでした。" };
  }
});

ipcMain.handle("shell:copyTaskFilePath", async (_e, taskId) => {
  await servicesReady;

  try {
    const filePath = taskService.getTaskFilePath(taskId);
    if (!fs.existsSync(filePath)) {
      logger.warn("shell:copyTaskFilePath target not found", { taskId, path: filePath });
      return { ok: false, error: "対象ファイルが見つかりません。" };
    }

    clipboard.writeText(filePath);
    logger.info("shell:copyTaskFilePath success", { taskId, path: filePath });
    return { ok: true, path: filePath };
  } catch (err) {
    logger.error("shell:copyTaskFilePath failed", err);
    return { ok: false, error: err.message || "タスクファイルのパスをコピーできませんでした。" };
  }
});

ipcMain.handle("shell:openTarget", async (_e, target, baseDir) => {
  await servicesReady;
  return openShellTarget(target, baseDir);
});

ipcMain.handle("shell:openTaskTarget", async (_e, taskId, target) => {
  await servicesReady;

  try {
    const baseDir = taskService.getTaskBaseDir(taskId);
    return openShellTarget(target, baseDir);
  } catch (err) {
    logger.error("shell:openTaskTarget failed", err);
    return { ok: false, error: err.message || "リンク先の起動に失敗しました。" };
  }
});
// ──────────────────────────────────────────────────────────────
// Windows フォアグラウンドロック回避：setAlwaysOnTop を一時的に使って
// 別プロセスから起動された場合でも確実にウィンドウを前面に持ってくる
function bringWindowToFront(win) {
  if (!win || win.isDestroyed()) return;

  win.setAlwaysOnTop(true);
  win.show();
  win.focus();

  appLogger.logWarning("Window brought to front", {
    isVisible: win.isVisible(),
    bounds: win.getBounds(),
  });

  setTimeout(() => {
    if (win && !win.isDestroyed()) {
      win.setAlwaysOnTop(false);
      appLogger.logWarning("Window after settle", {
        isVisible: win.isVisible(),
        isFocused: win.isFocused(),
        bounds: win.getBounds(),
      });
    }
  }, 500);
}

// ──────────────────────────────────────────────────────────────
// データディレクトリ初期化関数（T-048-02）
// ──────────────────────────────────────────────────────────────

async function ensureDataDirectories() {
  const currentProject = projectContext.getCurrent();
  const dataDir = currentProject.rootDir;
  const tasksDir = currentProject.tasksDir;
  const archiveDir = currentProject.archiveDir;
  const logsDir = path.join(app.getPath("userData"), "logs");

  // ディレクトリ存在確認・作成
  [dataDir, tasksDir, archiveDir, logsDir].forEach(dir => {
    if (!require('fs').existsSync(dir)) {
      logger.debug(`Creating directory: ${dir}`);
      require('fs').mkdirSync(dir, { recursive: true });
    }
  });

  // デフォルト lists.yaml 作成（存在しない場合）
  const listsPath = path.join(dataDir, 'lists.yaml');
  if (!require('fs').existsSync(listsPath)) {
    const defaultLists = { lists: [], tags: [] };
    const yaml = require('js-yaml');
    const listsContent = yaml.dump(defaultLists, { indent: 2 });
    logger.debug(`Creating default lists.yaml at ${listsPath}`);
    require('fs').writeFileSync(listsPath, listsContent, 'utf8');
    appLogger.logInfo('Default lists.yaml created');
  }

  // デフォルト _index.yaml 作成（存在しない場合）
  const indexPath = path.join(tasksDir, '_index.yaml');
  if (!require('fs').existsSync(indexPath)) {
    const defaultIndex = { tasks: [], next_task_id: 1 };
    const yaml = require('js-yaml');
    const indexContent = yaml.dump(defaultIndex, { indent: 2 });
    logger.debug(`Creating default _index.yaml at ${indexPath}`);
    require('fs').writeFileSync(indexPath, indexContent, 'utf8');
    appLogger.logInfo('Default _index.yaml created');
  }

  logger.info('Data directories ensured', {
    dataDir,
    tasksDir,
    archiveDir,
    logsDir,
  });
}

// ──────────────────────────────────────────────────────────────

function createWindow() {
  publishStartupProgress({
    percent: 35,
    label: "ウィンドウを準備しています...",
    detail: "表示領域と renderer を初期化しています。",
  });

  appLogger.logWarning("createWindow invoked", {
    nodeEnv: process.env.NODE_ENV,
    execPath: process.execPath,
  });

  Menu.setApplicationMenu(null);

  const windowIconPath = app.isPackaged
    ? path.join(process.resourcesPath, "icon.ico")
    : path.join(__dirname, "../../setup/launcher/icon.ico");

  const win = new BrowserWindow({
    title: formatWindowTitle(settingsService.getSettings().settings.displayName),
    show: true,
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#f6f8fb",
    icon: windowIconPath,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  let didShowWindow = false;
  let rendererLoadFailed = false;
  win.setTitle(formatWindowTitle(settingsService.getSettings().settings.displayName));
  win.webContents.on("did-start-loading", () => { rendererLoadFailed = false; });

  for (const eventName of ["did-start-loading", "did-stop-loading"]) {
    win.webContents.on(eventName, () => appLogger.logInfo(`Renderer ${eventName}`, {
      url: win.webContents.getURL(),
    }));
  }
  for (const eventName of ["unresponsive", "responsive"]) {
    win.on(eventName, () => appLogger.logWarning(`Window ${eventName}`));
  }

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame !== false) rendererLoadFailed = true;
    appLogger.logError(
      `Renderer load failed: code=${errorCode}, desc=${errorDescription}, url=${validatedURL || "(empty)"}`
    );
  });

  const isAppUrl = (targetUrl) => {
    const rawUrl = String(targetUrl || "");
    if (!rawUrl || rawUrl === "about:blank") return true;
    if (process.env.NODE_ENV === "development") {
      const port = process.env.VITE_PORT || "5173";
      return rawUrl.startsWith(`http://localhost:${port}/`) || rawUrl === `http://localhost:${port}`;
    }
    return /^file:\/\/\/.*\/dist\/renderer\/index\.html(?:[?#].*)?$/i.test(rawUrl.replace(/\\/g, "/"));
  };

  const openExternalNavigation = async (targetUrl) => {
    const result = await openShellTarget(targetUrl);
    if (result?.ok === false) {
      appLogger.logWarning("External navigation blocked but could not be opened", {
        targetUrl,
        error: result.error,
      });
    }
  };

  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (isAppUrl(targetUrl)) return;
    event.preventDefault();
    appLogger.logWarning("Blocked renderer navigation outside app", { targetUrl });
    openExternalNavigation(targetUrl).catch((err) => {
      appLogger.logError("Blocked navigation open failed", err);
    });
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow" };
    appLogger.logWarning("Blocked renderer window open outside app", { targetUrl: url });
    openExternalNavigation(url).catch((err) => {
      appLogger.logError("Blocked window open failed", err);
    });
    return { action: "deny" };
  });

  win.webContents.on("did-finish-load", () => {
    if (rendererLoadFailed) {
      appLogger.logWarning("Renderer error page finished loading");
      return;
    }
    // renderer の固定 <title> が BrowserWindow の初期タイトルを上書きするため、
    // renderer の固定 title による上書き後、保存済みプロジェクト名を再設定する。
    win.setTitle(formatWindowTitle(settingsService.getSettings().settings.displayName));
    publishStartupProgress({
      percent: 38,
      label: "画面を準備しました...",
      detail: "タスクデータの準備へ進んでいます。",
    });
    appLogger.logWarning("Renderer did-finish-load", {
      url: win.webContents.getURL(),
    });
    const startupMarkerPath = String(process.env.COTASKA_STARTUP_MARKER || "").trim();
    if (startupMarkerPath) {
      try {
        fs.mkdirSync(path.dirname(startupMarkerPath), { recursive: true });
        fs.writeFileSync(startupMarkerPath, JSON.stringify({
          pid: process.pid,
          timestamp: new Date().toISOString(),
          url: win.webContents.getURL(),
        }), "utf8");
        appLogger.logInfo("Startup smoke-test marker written", { startupMarkerPath });
      } catch (error) {
        appLogger.logError("Startup smoke-test marker could not be written", error);
      }
    }
    if (process.env.COTASKA_SMOKE_TEST === "1") {
      setTimeout(() => app.quit(), 500);
    }
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    appLogger.logError(`Renderer process gone: reason=${details.reason}, exitCode=${details.exitCode}`);
    if (details?.reason === "launch-failed") {
      showLaunchFailedGuidance(details);
    }
  });

  win.webContents.on("zoom-changed", (event, zoomDirection) => {
    event.preventDefault();
    win.webContents.setZoomFactor(1);
    win.webContents.send("detail-content-font:adjust", zoomDirection === "in" ? 1 : -1);
  });

  // 開発時は Vite dev server、ビルド後は dist/renderer/index.html を読み込む
  if (process.env.NODE_ENV === "development") {
    const port = process.env.VITE_PORT || "5173";
    win.loadURL(`http://localhost:${port}`);
    if (process.env.COTASKA_NO_DEVTOOLS !== "1") {
      win.webContents.openDevTools();
    }
  } else {
    const rendererPath = path.join(__dirname, "../../dist/renderer/index.html");
    if (!require("fs").existsSync(rendererPath)) {
      const msg = `Renderer entry not found: ${rendererPath}`;
      appLogger.logError(msg);
      dialog.showErrorBox("Cotaska 起動エラー", msg);
    }
    const loadRenderer = () => win.loadFile(rendererPath);
    watchRendererFirstLoad(win, loadRenderer, { logger: appLogger });
    loadRenderer().catch((error) => appLogger.logError("Initial renderer load failed", error));
  }

  win.once("ready-to-show", () => {
    // show: true で先に表示済みのため、ready-to-show ではフォーカスのみ行う
    // setAlwaysOnTop で Windows フォアグラウンドロックを回避
    didShowWindow = true;
    publishStartupProgress({
      percent: 40,
      label: "画面を表示しています...",
      detail: "初回データ取得へ進んでいます。",
    });
    appLogger.logWarning("Window ready-to-show", {
      url: win.webContents.getURL(),
    });
    bringWindowToFront(win);
  });

  // Developer Tools を開くショートカット（Ctrl+Shift+I / F12）を登録
  win.webContents.on("before-input-event", (event, input) => {
    const key = String(input.key || "").toLowerCase();
    const code = String(input.code || "");
    const isCtrlShiftI = input.control && input.shift && key === "i";
    const isF12 = key === "f12";
    const isDetailFontIncrease =
      input.control && !input.alt && !input.meta &&
      (input.key === "+" ||
        input.key === "=" ||
        key === "+" ||
        key === "=" ||
        key === "add" ||
        key === "plus" ||
        key === "numadd" ||
        key === "num+" ||
        code === "Equal" ||
        code === "Semicolon" ||
        code === "NumpadAdd");
    const isDetailFontDecrease =
      input.control && !input.alt && !input.meta &&
      (input.key === "-" ||
        input.key === "_" ||
        key === "-" ||
        key === "_" ||
        key === "subtract" ||
        key === "minus" ||
        key === "numsubtract" ||
        key === "num-" ||
        code === "Minus" ||
        code === "NumpadSubtract");

    if (isCtrlShiftI || isF12) {
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools();
      } else {
        win.webContents.openDevTools();
      }
      event.preventDefault();
      return;
    }

    if (isDetailFontIncrease || isDetailFontDecrease) {
      win.webContents.send("detail-content-font:adjust", isDetailFontIncrease ? 1 : -1);
      event.preventDefault();
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

async function initializeServicesAfterWindowReady() {
  await new Promise((resolve) => setImmediate(resolve));
  logger.info("Initializing task/list services...");
  const svcStartTime = Date.now();
  const measure = async (stage, initialize) => {
    const start = performance.now();
    let success = false;
    try {
      const result = await initialize();
      success = result?.success !== false && !result?.cancelled;
      return result;
    } finally {
      appLogger.logInfo("Startup stage finished", { stage, success, durationMs: Math.round(performance.now() - start) });
    }
  };

  publishStartupProgress({
    percent: 45,
    label: "タスクデータを準備しています...",
    detail: "タスクファイルを読み込んでいます。",
  });
  await measure("tasks", () => taskService.openTaskService());
  publishStartupProgress({
    percent: 62,
    label: "リストを準備しています...",
    detail: "リストとタグの設定を読み込んでいます。",
  });
  await measure("lists", () => listService.openListService());
  await measure("ai", () => aiService.openAiService());
  try { await measure("images", () => clipboardImageStore.cleanup()); } catch (error) { logger.warn("画像整理を完了できませんでした", error); }

  reminderService.start(
    () => taskService.getAllTasks(),
    () => settingsService.getSettings().settings,
  );
  publishStartupProgress({
    percent: 74,
    label: "通知機能を準備しています...",
    detail: "リマインダーとファイル監視を起動しています。",
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    const result = await measure("watcher", () => watcher.startWatcher(mainWindow, (payload) => {
      detailWindows.forEach((win) => { if (!win.isDestroyed()) win.webContents.send("tasks:changed", payload); });
    }));
    if (result.cancelled) return;
    if (!result.success) throw new Error(result.error || "ファイル監視の初期化に失敗しました。");
  }
  logger.info("Services initialized");
  appLogger.logServiceInitialization({
    taskCount: Object.keys(taskService.getCache()).length,
    listCount: listService.getAllLists().length,
    duration: Date.now() - svcStartTime,
  });
  publishStartupProgress({
    percent: 80,
    label: "アプリの準備が整いました...",
    detail: "初回画面表示を待機しています。",
  });
}

app.whenReady().then(async () => {
  earlyStartupLogger.logInfo("Electron app ready", {
    appName: app.getName(),
    userData: app.getPath("userData"),
  });
  if (!gotSingleInstanceLock) {
    return;
  }

  settingsService.configureDataDir(app.getPath("userData"));
  projectService.configure(app.getPath("userData"));
  appLogger.configureLogDir(path.join(app.getPath("userData"), "logs"));
  earlyStartupLogger.configureLogDir(path.join(app.getPath("userData"), "logs"));
  const startupProject = projectService.getStartupProject(process.argv);
  if (startupProject) {
    try {
      projectService.openProject(startupProject);
    } catch (err) {
      appLogger.logWarning("Startup project could not be opened", { error: err.message, startupProject });
    }
  }
  configureWindowsToastNotifications();
  publishStartupProgress({
    percent: 8,
    label: "アプリを初期化しています...",
    detail: "Cotaska の実行環境を確認しています。",
  });
  // Windows通知の送信元はスタートメニューのショートカットと同じ固定IDにする。
  const appUserModelId = APP_USER_MODEL_ID_BASE;
  app.setAppUserModelId(appUserModelId);
  logger.info("AppUserModelID configured", { appUserModelId, appName: app.getName(), instanceHash });
  appLogger.logInfo("AppUserModelID configured", { appUserModelId, appName: app.getName(), instanceHash });

  const pkg = require("../../package.json");
  appLogger.logStartup({
    version: pkg.version,
    electronVersion: process.versions.electron,
  });
  setupAutoUpdater();
  publishStartupProgress({
    percent: 16,
    label: "設定を確認しています...",
    detail: "アプリ設定と更新設定を読み込んでいます。",
  });

  logger.info("App startup initiated", {
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
    platform: process.platform,
  });

  // データディレクトリの初期化（T-048-02）
  logger.info("Ensuring data directories...");
  if (projectContext.hasCurrent()) await ensureDataDirectories();
  appLogger.logInfo("Data directories ensured");
  publishStartupProgress({
    percent: 24,
    label: "データフォルダを確認しています...",
    detail: "タスクとリストの保存場所を準備しています。",
  });

  // 恒久対策: クラウド同期配下実行の検知と事前警告
  await maybeShowCloudSyncWarning();

  // 開発時は Vite を子プロセスで起動してから BrowserWindow を開く
  if (process.env.NODE_ENV === "development") {
    logger.info("Starting Vite dev server...");
    publishStartupProgress({
      percent: 28,
      label: "開発サーバーを起動しています...",
      detail: "Vite dev server の準備を待っています。",
    });
    appLogger.logViteServerStart(5173);
    await startVite();
    logger.info("Vite dev server started");
    publishStartupProgress({
      percent: 32,
      label: "開発サーバーの準備ができました...",
      detail: "ウィンドウを開いています。",
    });
  }

  // 同期I/Oで初回ナビゲーションを止めないよう、先にrendererを読み込む。
  mainWindow = createWindow();
  logger.info("Main window created");
  const startupWindow = mainWindow;
  servicesReady = (projectContext.hasCurrent()
    ? waitForRendererFirstLoad(startupWindow, { logger: appLogger }).then((reason) => {
      if (reason === "closed" || reason === "no-window" || startupWindow.isDestroyed()) return;
      return initializeServicesAfterWindowReady();
    })
    : Promise.resolve()).catch((err) => {
    logger.error("Services initialization failed", err);
    appLogger.logError("Services initialization failed", err);
    throw err;
  });

  // 起動後の簡易自己診断: ウィンドウ状態と読み込みURLを遅延評価して記録する
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      appLogger.logWarning("Startup self-check: mainWindow is not available");
      return;
    }
    appLogger.logWarning("Startup self-check", {
      isVisible: mainWindow.isVisible(),
      isFocused: mainWindow.isFocused(),
      isMinimized: mainWindow.isMinimized(),
      bounds: mainWindow.getBounds(),
      url: mainWindow.webContents.getURL(),
    });
  }, 8000);
}).catch((error) => {
  earlyStartupLogger.logError("Application startup failed", error);
  try {
    dialog.showErrorBox("コタスカ起動エラー", `Cotaskaの起動に失敗しました。\n\n${error?.message || String(error)}`);
  } catch (_dialogError) {
    // 診断ログに本来のエラーは記録済み。
  }
  app.exit(1);
});

app.on("window-all-closed", () => {
  logger.info("App closing...");
  appLogger.logShutdown();
  
  // ウォッチャーを停止
  watcher.stopWatcher().catch(err => {
    logger.error("Failed to stop watcher:", err);
  });

  reminderService.stop();
  
  // Vite 子プロセスを終了してから app を終了する
  if (viteProcess) {
    viteProcess.kill();
    viteProcess = null;
  }
  logger.destroy();
  appLogger.destroy();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createWindow();
  } else {
    focusMainWindow();
  }
});
