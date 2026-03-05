import * as vscode from "vscode";
import { spawn, execSync } from "child_process";
import * as fs from "fs";

let lastPlayedAt = 0;
const playedThisOpen = new Set<string>(); 
const hadErrorsBefore = new Set<string>();  
let activeUri: vscode.Uri | undefined;
const pendingMissionTimers = new Map<string, NodeJS.Timeout>();

export function activate(context: vscode.ExtensionContext) {
  console.log("errors-sounds activated");

  context.subscriptions.push(
    vscode.commands.registerCommand("errors-sounds.testFaaah", async () => {
      await playSoundNative(context, ["media", "faah.wav"]);
      vscode.window.showInformationMessage("Played: Faaah");
    }),
    vscode.commands.registerCommand("errors-sounds.testMission", async () => {
      await playSoundNative(context, ["media", "mission_complete.wav"]);
      vscode.window.showInformationMessage("Played: Mission Complete");
    })
  );


  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (!ed) return;
      activeUri = ed.document.uri;

      checkAndMaybePlay(context, ed.document.uri, ed.document);
   
      setTimeout(() => checkAndMaybePlay(context, ed.document.uri, ed.document), 400);
    }),

    vscode.workspace.onDidCloseTextDocument((doc) => {
      const k = doc.uri.toString();
      playedThisOpen.delete(k);
      hadErrorsBefore.delete(k);
      const t = pendingMissionTimers.get(k);
if (t) {
  clearTimeout(t);
  pendingMissionTimers.delete(k);
}
    }),

    vscode.languages.onDidChangeDiagnostics((e) => {
      if (!activeUri) return;
      for (const uri of e.uris) {
        if (uri.toString() === activeUri.toString()) {
          checkAndMaybePlay(context, uri);
        }
      }
    })
  );
}

export function deactivate() {}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration("errorSound");
  return {
    enabled: cfg.get<boolean>("enabled", true),
    cooldownMs: cfg.get<number>("cooldownMs", 5000),
    languages: cfg.get<string[]>("languages", ["php", "python", "c", "cpp"]),
  };
}

function isTargetFile(doc: vscode.TextDocument) {
  const { languages } = getConfig();

  // Laravel blade: languageId كيقدر يختلف حسب extensions
  if (doc.fileName.toLowerCase().endsWith(".blade.php")) return true;

  return languages.includes(doc.languageId);
}

function hasErrorDiagnostics(uri: vscode.Uri) {
  const diags = vscode.languages.getDiagnostics(uri);
  return diags.some((d) => d.severity === vscode.DiagnosticSeverity.Error);
}

/**
 * Behavior:
 * - If file has Error diagnostics:
 *    - hadErrorsBefore.add(key)
 *    - Play faah.wav once per open + cooldown
 * - If file has NO Error diagnostics:
 *    - If it had errors before => play mission_complete.wav once per transition + cooldown
 */
async function checkAndMaybePlay(
  context: vscode.ExtensionContext,
  uri: vscode.Uri,
  doc?: vscode.TextDocument
) {
  const { enabled, cooldownMs } = getConfig();
  if (!enabled) return;

  const activeDoc = doc ?? vscode.window.activeTextEditor?.document;
  if (!activeDoc) return;
  if (activeDoc.uri.toString() !== uri.toString()) return;

  if (!isTargetFile(activeDoc)) return;

  const key = uri.toString();
  const now = Date.now();
  const hasErr = hasErrorDiagnostics(uri);

  // إلا رجع error، حيد أي mission timer كان موجد
  const t = pendingMissionTimers.get(key);
  if (t) {
    clearTimeout(t);
    pendingMissionTimers.delete(key);
  }

  if (hasErr) {
    hadErrorsBefore.add(key);

    // Faaah: مرة وحدة لكل open + cooldown
    if (!playedThisOpen.has(key) && now - lastPlayedAt >= cooldownMs) {
      playedThisOpen.add(key);
      lastPlayedAt = now;
      await playSoundNative(context, ["media", "faah.wav"]);
    }
    return;
  }

  // Clean: Mission complete غير إلا كان فيه errors قبل
  if (!hadErrorsBefore.has(key)) return;

  const elapsed = now - lastPlayedAt;

  // إذا cooldown سالا → ضرب دابا
  if (elapsed >= cooldownMs) {
    hadErrorsBefore.delete(key);
    lastPlayedAt = now;
    await playSoundNative(context, ["media", "mission_complete.wav"]);
    return;
  }
  const waitMs = (cooldownMs - elapsed) + 50;
  const timer = setTimeout(async () => {
    if (!hadErrorsBefore.has(key)) return;
    if (hasErrorDiagnostics(uri)) return;

    hadErrorsBefore.delete(key);
    lastPlayedAt = Date.now();
    await playSoundNative(context, ["media", "mission_complete.wav"]);
  }, waitMs);

  pendingMissionTimers.set(key, timer);
}

function commandExists(cmd: string) {
  try {
    execSync(`command -v ${cmd}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function playSoundNative(context: vscode.ExtensionContext, relPath: string[]) {
  const filePath = vscode.Uri.joinPath(context.extensionUri, ...relPath).fsPath;

  if (!fs.existsSync(filePath)) {
    vscode.window.showWarningMessage(`Sound file not found: ${filePath}`);
    return;
  }

  const platform = process.platform;

  const spawnPlayer = (cmd: string, args: string[]) => {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", (err) => console.error(`[errors-sounds] ${cmd} error:`, err.message));
    child.unref();
  };

  try {
    // macOS
    if (platform === "darwin" && commandExists("afplay")) {
      spawnPlayer("afplay", [filePath]);
      return;
    }

    // Windows
    if (platform === "win32") {
      const safe = filePath.replace(/'/g, "''");
      spawnPlayer("powershell", [
        "-NoProfile",
        "-Command",
        `(New-Object Media.SoundPlayer '${safe}').PlaySync();`,
      ]);
      return;
    }

    // Linux
    if (commandExists("paplay")) {
      spawnPlayer("paplay", [filePath]);
      return;
    }
    if (commandExists("aplay")) {
      spawnPlayer("aplay", [filePath]);
      return;
    }
    if (commandExists("ffplay")) {
      spawnPlayer("ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath]);
      return;
    }

    vscode.window.showWarningMessage(
      "No audio player found. Install paplay (pulseaudio-utils) or aplay (alsa-utils)."
    );
  } catch (e) {
    console.error("[errors-sounds] playSoundNative error:", e);
  }
}