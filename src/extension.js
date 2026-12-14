'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const config = require('./config');
const { Authenticator } = require('./auth');
const { LockView } = require('./lockView');

const STATE_LOCKED = 'loki.locked';
const STATE_STASH = 'loki.stashedEditors';
const STATE_EXCLUDE = 'loki.excludeBackup';
const LA_USER_CANCEL = -2;
const LA_SYSTEM_CANCEL = -4;
const LA_APP_CANCEL = -9;
const AWAY_POLL_MS = 1000;

class Loki {
  /** @param {vscode.ExtensionContext} context */
  constructor(context) {
    this.context = context;
    this.output = vscode.window.createOutputChannel('Loki');
    this.log = (msg) => this.output.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`);
    this.auth = new Authenticator(context, this.log);
    this.view = new LockView(() => this.unlock(), () => this.onLockViewClosed());
    this.cfg = config.loadConfig(this.log);
    this.locked = false;
    this.authenticating = false;
    this.awayTimer = undefined;
    this.awayToken = undefined;
    this.sweepScheduled = false;
    this.sweepChain = Promise.resolve();
    this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    this.watchers = [];
  }

  get state() {
    return this.context.workspaceState;
  }

  async start() {
    const { subscriptions } = this.context;
    subscriptions.push(
      this.output,
      this.statusItem,
      vscode.commands.registerCommand('loki.lock', () => this.lock('command')),
      vscode.commands.registerCommand('loki.unlock', () => this.unlock()),
      vscode.commands.registerCommand('loki.initConfig', () => this.initWorkspaceConfig()),
      vscode.commands.registerCommand('loki.openConfig', () => this.openConfig()),
      vscode.window.onDidChangeWindowState((s) => this.onWindowState(s)),
      vscode.window.tabGroups.onDidChangeTabs(() => this.scheduleSweep()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.scheduleSweep()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.watchConfigFiles())
    );

    config.ensureGlobalConfig(this.log);
    this.reloadConfig();
    this.watchConfigFiles();
    this.updateStatusBar();

    const wasLocked = this.state.get(STATE_LOCKED, false);
    if (wasLocked || (this.cfg.enabled && this.cfg.lockOnStartup)) {
      // Lock first so nothing is visible while the helper is checked.
      await this.lock(wasLocked ? 'restore' : 'startup', { skipAuthCheck: true });
    } else {
      // Clean up anything left behind by a crash while locked.
      await this.restoreFileTree();
    }

    const check = await this.auth.check();
    if (!check.ok) {
      this.authUnavailable = check.message;
      this.log(`Authentication unavailable: ${check.message}`);
      if (this.locked) await this.release('Touch ID unavailable');
      vscode.window.showErrorMessage(`Loki can't lock this window: ${check.message}`, 'Show Log').then((pick) => {
        if (pick) this.output.show();
      });
    } else {
      this.authUnavailable = undefined;
      this.log(`Ready (${check.message}, ${check.biometry}).`);
    }
  }

  // ---------------------------------------------------------------- config

  reloadConfig() {
    this.cfg = config.loadConfig(this.log);
    this.updateStatusBar();
  }

  watchConfigFiles() {
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    const dirs = [path.dirname(config.globalConfigPath())];
    const ws = config.workspaceConfigPath();
    if (ws) dirs.push(path.dirname(ws));
    for (const dir of dirs) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), config.CONFIG_FILE));
      const reload = () => {
        this.log(`Config changed: ${path.join(dir, config.CONFIG_FILE)}`);
        this.reloadConfig();
      };
      w.onDidChange(reload);
      w.onDidCreate(reload);
      w.onDidDelete(reload);
      this.watchers.push(w);
    }
    this.reloadConfig();
  }

  async initWorkspaceConfig() {
    if (this.locked) return vscode.window.showWarningMessage('Unlock Loki first.');
    const file = config.workspaceConfigPath();
    if (!file) return vscode.window.showWarningMessage('Open a folder first: .loki/config.json lives in the workspace root.');
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, config.defaultFileContent(true));
      this.log(`Created ${file}`);
    } else if (!config.loadConfig(this.log).enabled) {
      vscode.window.showInformationMessage('Loki is still disabled here: set "enabled": true in this file.');
    }
    this.reloadConfig();
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  async openConfig() {
    if (this.locked) return vscode.window.showWarningMessage('Unlock Loki first.');
    const ws = config.workspaceConfigPath();
    const file = ws && fs.existsSync(ws) ? ws : config.globalConfigPath();
    config.ensureGlobalConfig(this.log);
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  // ---------------------------------------------------------------- focus

  onWindowState(state) {
    if (state.focused) return this.stopAwayWatch();
    this.startAwayWatch();
  }

  /**
   * While the window is unfocused, poll every second:
   *  - off screen (minimized / another Space) for hiddenLockDelayMs  -> lock
   *  - unfocused but still on screen for focusLossDelayMs           -> lock
   */
  startAwayWatch() {
    this.stopAwayWatch();
    // The Touch ID prompt itself takes focus away from VS Code: ignore that.
    if (this.locked || this.authenticating || !this.cfg.enabled) return;
    if (!this.cfg.lockWhenHidden && !this.cfg.lockOnFocusLoss) return;

    const token = (this.awayToken = {});
    const awaySince = Date.now();
    let hiddenSince;

    const tick = async () => {
      if (this.awayToken !== token) return;
      if (vscode.window.state.focused || this.locked || this.authenticating || !this.cfg.enabled) {
        return this.stopAwayWatch();
      }
      const now = Date.now();
      if (this.cfg.lockOnFocusLoss && now - awaySince >= this.cfg.focusLossDelayMs) {
        return this.lock(`unfocused for ${Math.round((now - awaySince) / 1000)}s`);
      }
      if (this.cfg.lockWhenHidden) {
        const visible = await this.auth.isVisible();
        if (this.awayToken !== token || vscode.window.state.focused) return;
        if (visible === false) {
          hiddenSince ??= now;
          if (Date.now() - hiddenSince >= this.cfg.hiddenLockDelayMs) return this.lock('window hidden');
        } else {
          hiddenSince = undefined;
        }
      }
      this.awayTimer = setTimeout(tick, AWAY_POLL_MS);
    };
    tick();
  }

  stopAwayWatch() {
    clearTimeout(this.awayTimer);
    this.awayTimer = undefined;
    this.awayToken = undefined;
  }

  // ---------------------------------------------------------------- lock

  async lock(why, { skipAuthCheck = false } = {}) {
    if (this.locked) {
      this.view.show(this.cfg.blurStrength);
      return;
    }
    this.reloadConfig();
    if (!this.cfg.enabled && why !== 'restore') {
      if (why === 'command') {
        vscode.window
          .showInformationMessage('Loki is not enabled for this workspace.', 'Enable for This Workspace')
          .then((pick) => pick && this.initWorkspaceConfig());
      }
      return;
    }
    if (!skipAuthCheck && this.authUnavailable) {
      vscode.window.showErrorMessage(`Loki can't lock: ${this.authUnavailable}`);
      return;
    }

    this.log(`Locking (${why}).`);
    this.stopAwayWatch();
    this.locked = true;
    await this.state.update(STATE_LOCKED, true);
    this.updateStatusBar();

    // Cover the editor area first so nothing flashes while tabs close.
    this.view.show(this.cfg.blurStrength);

    if (this.cfg.saveDirtyOnLock) await vscode.workspace.saveAll(false);
    await this.sweep();

    const tasks = [];
    if (this.cfg.closeSidebar) tasks.push(run('workbench.action.closeSidebar'));
    if (this.cfg.closePanel) tasks.push(run('workbench.action.closePanel'));
    if (this.cfg.closeAuxiliaryBar) tasks.push(run('workbench.action.closeAuxiliaryBar'));
    if (this.cfg.hideFileTree) tasks.push(this.hideFileTree());
    await Promise.all(tasks);

    this.view.show(this.cfg.blurStrength);
    this.view.setStatus('idle', '');
  }

  scheduleSweep() {
    if (!this.locked || this.sweepScheduled) return;
    this.sweepScheduled = true;
    setTimeout(() => {
      this.sweepScheduled = false;
      if (this.locked) this.sweep();
    }, 0);
  }

  /**
   * While locked: stash and close every editor except the lock screen.
   * Unsaved editors cannot be closed without a prompt, so they are kept in a
   * single group behind the lock screen instead.
   */
  sweep() {
    // Serialize: tab events fire while a sweep is closing tabs.
    this.sweepChain = this.sweepChain.then(() => this.sweepNow()).catch((err) => this.log(`Sweep failed: ${err.message}`));
    return this.sweepChain;
  }

  async sweepNow() {
    if (!this.locked) return;
    if (vscode.window.tabGroups.all.length > 1) await run('workbench.action.joinAllGroups');

    const stash = this.state.get(STATE_STASH, []);
    const keys = new Set(stash.map((d) => d.key));
    const toClose = [];

    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (LockView.isLockTab(tab) || tab.isDirty) continue;
        const desc = describeTab(tab, group.viewColumn);
        if (desc && !keys.has(desc.key)) {
          stash.push(desc);
          keys.add(desc.key);
        }
        toClose.push(tab);
      }
    }

    if (this.cfg.restoreEditors) await this.state.update(STATE_STASH, stash);
    if (toClose.length) {
      try {
        await vscode.window.tabGroups.close(toClose, true);
      } catch (err) {
        this.log(`Could not close some tabs: ${err.message}`);
      }
    }

    const active = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!this.view.isOpen || (active && !LockView.isLockTab(active))) this.view.show(this.cfg.blurStrength);
  }

  onLockViewClosed() {
    if (!this.locked) return;
    this.log('Lock screen was closed while locked; reopening.');
    setTimeout(() => this.locked && this.view.show(this.cfg.blurStrength), 0);
  }

  // ---------------------------------------------------------------- unlock

  async unlock() {
    if (!this.locked || this.authenticating) return;
    this.authenticating = true;
    this.view.setStatus('waiting', 'Waiting for Touch ID…');
    let result;
    try {
      result = await this.auth.authenticate({
        reason: this.cfg.authReason,
        allowPasswordFallback: this.cfg.allowPasswordFallback,
      });
    } catch (err) {
      result = { ok: false, code: -1, message: err.message };
    } finally {
      this.authenticating = false;
    }

    if (!result.ok) {
      const cancelled = [LA_USER_CANCEL, LA_SYSTEM_CANCEL, LA_APP_CANCEL].includes(result.code);
      this.log(`Unlock failed (${result.code}): ${result.message}`);
      this.view.setStatus(cancelled ? 'idle' : 'error', cancelled ? 'Cancelled.' : result.message);
      return;
    }

    this.log('Authenticated.');
    await this.release('authenticated');

    // If focus never came back after the prompt, start watching again.
    setTimeout(() => {
      if (!this.locked && !vscode.window.state.focused) this.startAwayWatch();
    }, 2000);
  }

  /** Remove the lock and restore the workspace. Only call after authentication (or when auth is impossible). */
  async release(why) {
    this.log(`Unlocking (${why}).`);
    this.locked = false;
    await this.state.update(STATE_LOCKED, false);
    this.view.close();
    this.updateStatusBar();

    await this.restoreFileTree();
    if (this.cfg.closeSidebar && this.cfg.reopenSidebar) await run('workbench.view.explorer');
    await this.restoreEditors();
  }

  async restoreEditors() {
    const stash = this.state.get(STATE_STASH, []);
    await this.state.update(STATE_STASH, []);
    if (!this.cfg.restoreEditors) return;
    let last;
    for (const d of stash) {
      if (this.locked) return; // locked again mid-restore
      try {
        const opts = { viewColumn: d.viewColumn, preview: false, preserveFocus: true };
        if (d.kind === 'diff') {
          await vscode.commands.executeCommand('vscode.diff', vscode.Uri.parse(d.original), vscode.Uri.parse(d.modified), d.label, opts);
        } else {
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(d.uri), opts);
        }
        if (d.active) last = d;
      } catch (err) {
        this.log(`Could not reopen ${d.key}: ${err.message}`);
      }
    }
    if (last && !this.locked && last.kind !== 'diff') {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(last.uri), { viewColumn: last.viewColumn, preview: false });
    }
  }

  // ---------------------------------------------------------------- file tree

  async hideFileTree() {
    if (!vscode.workspace.workspaceFolders?.length) return;
    if (this.state.get(STATE_EXCLUDE)) return; // already hidden
    const files = vscode.workspace.getConfiguration('files');
    const current = files.inspect('exclude')?.workspaceValue;
    await this.state.update(STATE_EXCLUDE, { value: current ?? null });
    try {
      await files.update('exclude', { ...(current || {}), '**': true }, vscode.ConfigurationTarget.Workspace);
    } catch (err) {
      this.log(`Could not hide file tree: ${err.message}`);
      await this.state.update(STATE_EXCLUDE, undefined);
    }
  }

  async restoreFileTree() {
    const backup = this.state.get(STATE_EXCLUDE);
    if (!backup) return;
    try {
      await vscode.workspace
        .getConfiguration('files')
        .update('exclude', backup.value ?? undefined, vscode.ConfigurationTarget.Workspace);
      await this.state.update(STATE_EXCLUDE, undefined);
    } catch (err) {
      this.log(`Could not restore files.exclude: ${err.message}`);
    }
  }

  // ---------------------------------------------------------------- status bar

  updateStatusBar() {
    const item = this.statusItem;
    if (this.locked) {
      item.text = '$(lock) Unlock';
      item.tooltip = 'Loki: workspace locked. Click to unlock with Touch ID.';
      item.command = 'loki.unlock';
      item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      item.text = this.cfg.enabled ? '$(unlock) Loki' : '$(circle-slash) Loki';
      item.tooltip = this.cfg.enabled ? 'Loki: unlocked. Click to lock now.' : 'Loki is off here. Run "Loki: Enable for This Workspace".';
      item.command = 'loki.lock';
      item.backgroundColor = undefined;
    }
    item.show();
  }

  async dispose() {
    this.stopAwayWatch();
    this.watchers.forEach((w) => w.dispose());
    // Never leave the file tree hidden if the extension is disabled/uninstalled.
    // STATE_LOCKED stays set, so the next window start locks again.
    await this.restoreFileTree();
  }
}

/** Serializable description of a tab so it can be reopened after unlocking. */
function describeTab(tab, viewColumn) {
  const input = tab.input;
  const base = { viewColumn, active: tab.isActive };
  if (input instanceof vscode.TabInputTextDiff) {
    const original = input.original.toString();
    const modified = input.modified.toString();
    return { ...base, kind: 'diff', original, modified, label: tab.label, key: `diff:${original}|${modified}` };
  }
  if (input && input.uri instanceof vscode.Uri) {
    const uri = input.uri.toString();
    return { ...base, kind: 'open', uri, key: `open:${uri}` };
  }
  return undefined; // webviews, settings UI, etc. are closed but not restored
}

function run(command) {
  return Promise.resolve(vscode.commands.executeCommand(command)).catch(() => undefined);
}

/** @type {Loki | undefined} */
let loki;

async function activate(context) {
  loki = new Loki(context);
  await loki.start();
}

function deactivate() {
  return loki?.dispose();
}

module.exports = { activate, deactivate };
