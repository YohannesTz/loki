'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

const DEFAULTS = Object.freeze({
  // Master switch. Off unless a config turns it on: `Loki: Enable for This Workspace`
  // writes <workspace>/.loki/config.json with "enabled": true.
  enabled: false,
  // Lock as soon as the window opens.
  lockOnStartup: true,
  // Lock when the window is no longer on screen: minimized, or swiped to another Space.
  lockWhenHidden: true,
  // How long (ms) the window must stay off screen before locking.
  hiddenLockDelayMs: 0,
  // Also lock when the window is still on screen but has not had focus for a while
  // (you are using another app next to it).
  lockOnFocusLoss: true,
  // How long (ms) the window may sit unfocused but visible before locking.
  focusLossDelayMs: 120000,
  // Show "Use Password…" in the Touch ID prompt. If Touch ID is unavailable
  // (lid closed, no sensor) the Mac password is always used instead.
  allowPasswordFallback: false,
  // Text in the macOS prompt: "loki-auth is trying to <authReason>".
  authReason: 'unlock your code in VS Code',
  // Hide every file in the Explorer / Quick Open while locked (workspace files.exclude).
  hideFileTree: true,
  // Close the side bar, bottom panel (terminal) and secondary side bar while locked.
  closeSidebar: true,
  closePanel: true,
  closeAuxiliaryBar: true,
  // Save dirty files before locking so every editor can be closed.
  // When false, unsaved editors stay open behind the lock screen (their tab titles stay visible).
  saveDirtyOnLock: false,
  // Reopen the editors that were open before locking.
  restoreEditors: true,
  // Reopen the Explorer after unlocking (if closeSidebar is on).
  reopenSidebar: true,
  // Blur radius (px) of the lock screen backdrop.
  blurStrength: 14,
});

const CONFIG_DIR = '.loki';
const CONFIG_FILE = 'config.json';

function globalConfigPath() {
  return path.join(os.homedir(), CONFIG_DIR, CONFIG_FILE);
}

function workspaceConfigPath() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? path.join(folder.uri.fsPath, CONFIG_DIR, CONFIG_FILE) : undefined;
}

/** @param {boolean} enabled  global file: false (shared defaults), workspace file: true */
function defaultFileContent(enabled) {
  return JSON.stringify({ ...DEFAULTS, enabled }, null, 2) + '\n';
}

/** Strip // and /* *\/ comments and trailing commas so hand-edited files still parse. */
function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') { out += n ?? ''; i++; } else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true; out += c;
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readFile(file, log) {
  if (!file || !fs.existsSync(file)) return {};
  try {
    const value = parseJsonc(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (err) {
    log(`Could not parse ${file}: ${err.message}. Using defaults for it.`);
    return {};
  }
}

/** Ensure ~/.loki/config.json exists so there is always a file to edit. */
function ensureGlobalConfig(log) {
  const file = globalConfigPath();
  if (fs.existsSync(file)) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, defaultFileContent(false));
    log(`Created ${file}`);
  } catch (err) {
    log(`Could not create ${file}: ${err.message}`);
  }
}

/** Defaults < ~/.loki/config.json < <workspace>/.loki/config.json */
function loadConfig(log) {
  const merged = { ...DEFAULTS, ...readFile(globalConfigPath(), log), ...readFile(workspaceConfigPath(), log) };
  for (const key of Object.keys(DEFAULTS)) {
    if (typeof merged[key] !== typeof DEFAULTS[key]) merged[key] = DEFAULTS[key];
  }
  merged.focusLossDelayMs = Math.max(0, merged.focusLossDelayMs);
  merged.hiddenLockDelayMs = Math.max(0, merged.hiddenLockDelayMs);
  merged.blurStrength = Math.min(40, Math.max(2, merged.blurStrength));
  return merged;
}

module.exports = {
  DEFAULTS,
  CONFIG_DIR,
  CONFIG_FILE,
  globalConfigPath,
  workspaceConfigPath,
  defaultFileContent,
  ensureGlobalConfig,
  loadConfig,
};
