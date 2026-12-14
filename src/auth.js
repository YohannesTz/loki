'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * Locates (or builds) the native Touch ID helper and runs it.
 * Result shape: { ok: boolean, code: number, message: string, biometry?: string }
 */
class Authenticator {
  /** @param {import('vscode').ExtensionContext} context */
  constructor(context, log) {
    this.context = context;
    this.log = log;
    this.binary = undefined;
  }

  async ensureBinary() {
    if (this.binary && fs.existsSync(this.binary)) return this.binary;

    const bundled = path.join(this.context.extensionPath, 'bin', 'loki-auth');
    if (fs.existsSync(bundled)) return (this.binary = bundled);

    // Not shipped (e.g. running from source): compile into global storage.
    const source = path.join(this.context.extensionPath, 'native', 'loki-auth.swift');
    const outDir = this.context.globalStorageUri.fsPath;
    const built = path.join(outDir, 'loki-auth');
    if (fs.existsSync(built) && fs.statSync(built).mtimeMs >= fs.statSync(source).mtimeMs) {
      return (this.binary = built);
    }
    fs.mkdirSync(outDir, { recursive: true });
    this.log('Compiling Touch ID helper with swiftc…');
    await run('swiftc', ['-O', source, '-o', built], 120000);
    this.log(`Built ${built}`);
    return (this.binary = built);
  }

  /** Is authentication possible on this machine at all? */
  async check() {
    if (process.platform !== 'darwin') {
      return { ok: false, code: -1, message: 'Loki needs macOS (Touch ID / LocalAuthentication).' };
    }
    try {
      const bin = await this.ensureBinary();
      return parse(await run(bin, ['--check'], 10000, true));
    } catch (err) {
      return { ok: false, code: -1, message: `Touch ID helper unavailable: ${err.message}` };
    }
  }

  /**
   * Is a window of this VS Code app on the current screen / Space?
   * @returns {Promise<boolean | undefined>} undefined when it cannot be determined
   */
  async isVisible() {
    try {
      const bin = await this.ensureBinary();
      const result = parse(await run(bin, ['--visible', String(process.pid)], 5000, true));
      return result.ok ? result.visible === true : undefined;
    } catch {
      return undefined;
    }
  }

  /** Show the macOS Touch ID prompt. */
  async authenticate({ reason, allowPasswordFallback }) {
    const bin = await this.ensureBinary();
    const args = ['--reason', reason];
    if (allowPasswordFallback) args.push('--fallback');
    return parse(await run(bin, args, 0, true));
  }
}

function parse(stdout) {
  const line = String(stdout).trim().split('\n').pop() || '';
  try {
    return JSON.parse(line);
  } catch {
    return { ok: false, code: -1, message: line || 'no response from Touch ID helper' };
  }
}

/** execFile as a promise. With tolerateExit, a non-zero exit still resolves with stdout. */
function run(cmd, args, timeout, tolerateExit = false) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err && !(tolerateExit && typeof err.code === 'number' && stdout)) {
        reject(new Error((stderr || err.message).toString().trim()));
      } else {
        resolve(stdout);
      }
    });
  });
}

module.exports = { Authenticator };
