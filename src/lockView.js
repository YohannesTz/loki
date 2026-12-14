'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

const VIEW_TYPE = 'loki.lockScreen';

/**
 * The lock screen: a webview tab that fills the editor area with a blurred
 * backdrop of decoy code (never your real code) and an Unlock button.
 */
class LockView {
  /**
   * @param {() => void} onUnlockRequest
   * @param {() => void} onDisposedWhileLocked
   */
  constructor(onUnlockRequest, onDisposedWhileLocked) {
    this.onUnlockRequest = onUnlockRequest;
    this.onDisposedWhileLocked = onDisposedWhileLocked;
    /** @type {vscode.WebviewPanel | undefined} */
    this.panel = undefined;
    this.closingOnPurpose = false;
  }

  get isOpen() {
    return !!this.panel;
  }

  /** @param {vscode.Tab | undefined} tab */
  static isLockTab(tab) {
    return !!tab && tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(VIEW_TYPE);
  }

  show(blurStrength) {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      'Locked',
      { viewColumn: vscode.ViewColumn.One, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: false, localResourceRoots: [] }
    );
    panel.iconPath = new vscode.ThemeIcon('lock');
    panel.webview.html = render(panel.webview, blurStrength);
    panel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === 'unlock') this.onUnlockRequest();
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
      if (!this.closingOnPurpose) this.onDisposedWhileLocked();
      this.closingOnPurpose = false;
    });
    this.panel = panel;
  }

  /** @param {'idle'|'waiting'|'error'} state */
  setStatus(state, text = '') {
    this.panel?.webview.postMessage({ type: 'status', state, text });
  }

  close() {
    if (!this.panel) return;
    this.closingOnPurpose = true;
    this.panel.dispose();
    this.panel = undefined;
  }
}

/** Random decoy "code" so the blurred backdrop looks like an editor without leaking anything. */
function decoyLines(count) {
  const words = ['const', 'return', 'await', 'function', 'import', 'export', 'if', 'else', 'for', 'class', 'new', 'async', 'let', 'type', 'interface'];
  const tokenClasses = ['k', 'f', 's', 'v', 'c', 'n'];
  const lines = [];
  let indent = 0;
  for (let i = 0; i < count; i++) {
    if (Math.random() < 0.12) { lines.push(''); continue; }
    indent = Math.max(0, Math.min(4, indent + (Math.random() < 0.3 ? 1 : 0) - (Math.random() < 0.3 ? 1 : 0)));
    const parts = [];
    const n = 2 + Math.floor(Math.random() * 6);
    for (let j = 0; j < n; j++) {
      const cls = tokenClasses[Math.floor(Math.random() * tokenClasses.length)];
      const text = cls === 'k' ? words[Math.floor(Math.random() * words.length)] : 'x'.repeat(3 + Math.floor(Math.random() * 12));
      parts.push(`<span class="${cls}">${text}</span>`);
    }
    lines.push('&nbsp;'.repeat(indent * 4) + parts.join(' '));
  }
  return lines.map((l, i) => `<div><span class="ln">${i + 1}</span>${l}</div>`).join('');
}

function render(webview, blurStrength) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Locked</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; }
  html, body { height: 100%; margin: 0; overflow: hidden; }
  body {
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family);
    user-select: none;
  }
  .backdrop {
    position: fixed; inset: -40px;
    padding: 56px 64px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 13px);
    line-height: 1.6;
    white-space: nowrap;
    filter: blur(${blurStrength}px) saturate(1.2);
    opacity: 0.85;
    pointer-events: none;
  }
  .ln { display: inline-block; width: 3.5em; color: var(--vscode-editorLineNumber-foreground); }
  .k { color: var(--vscode-symbolIcon-keywordForeground, #c586c0); }
  .f { color: var(--vscode-symbolIcon-functionForeground, #dcdcaa); }
  .s { color: var(--vscode-debugTokenExpression-string, #ce9178); }
  .v { color: var(--vscode-symbolIcon-variableForeground, #9cdcfe); }
  .c { color: var(--vscode-descriptionForeground, #6a9955); }
  .n { color: var(--vscode-debugTokenExpression-number, #b5cea8); }
  .veil {
    position: fixed; inset: 0;
    background: color-mix(in srgb, var(--vscode-editor-background) 35%, transparent);
    display: grid; place-items: center;
  }
  .card {
    display: flex; flex-direction: column; align-items: center; gap: 18px;
    padding: 36px 44px;
    border-radius: 18px;
    background: color-mix(in srgb, var(--vscode-editorWidget-background) 70%, transparent);
    border: 1px solid var(--vscode-widget-border, rgba(128,128,128,.25));
    box-shadow: 0 20px 60px rgba(0,0,0,.35);
    backdrop-filter: blur(6px);
    min-width: 260px;
  }
  .lock { width: 56px; height: 56px; color: var(--vscode-button-background); }
  h1 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: .02em; }
  p { margin: 0; font-size: 12px; opacity: .75; text-align: center; max-width: 280px; }
  button {
    display: inline-flex; align-items: center; gap: 10px;
    padding: 10px 22px;
    border: none; border-radius: 999px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    font: inherit; font-size: 14px; font-weight: 600;
    cursor: pointer;
  }
  button:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  button:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 3px; }
  button:disabled { opacity: .6; cursor: progress; }
  button svg { width: 18px; height: 18px; }
  #status { min-height: 16px; font-size: 12px; }
  #status.error { color: var(--vscode-errorForeground); opacity: 1; }
  @keyframes pulse { 50% { opacity: .35; } }
  #status.waiting { animation: pulse 1.4s ease-in-out infinite; }
</style>
</head>
<body>
  <div class="backdrop" aria-hidden="true">${decoyLines(90)}</div>
  <div class="veil">
    <div class="card" role="dialog" aria-labelledby="title">
      <svg class="lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/>
        <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>
        <circle cx="12" cy="15.5" r="1.4" fill="currentColor"/>
      </svg>
      <h1 id="title">Loki is guarding this workspace</h1>
      <p>Code and folders are hidden. Unlock with Touch ID to continue.</p>
      <button id="unlock" type="button" autofocus>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="4" y="10.5" width="16" height="10.5" rx="2.5"/>
          <path d="M8 10.5V7.5a4 4 0 0 1 7.75-1.4"/>
        </svg>
        Unlock
      </button>
      <p id="status" role="status" aria-live="polite"></p>
    </div>
  </div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const button = document.getElementById('unlock');
  const status = document.getElementById('status');
  button.addEventListener('click', () => vscode.postMessage({ type: 'unlock' }));
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg?.type !== 'status') return;
    status.className = msg.state;
    status.textContent = msg.text || '';
    button.disabled = msg.state === 'waiting';
  });
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && document.activeElement !== button && !button.disabled) {
      vscode.postMessage({ type: 'unlock' });
    }
  });
</script>
</body>
</html>`;
}

module.exports = { LockView, VIEW_TYPE, render };
