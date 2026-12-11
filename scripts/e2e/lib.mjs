/**
 * @fileoverview Helpers partagés du script de vérification de bout en bout
 * (`scripts/verify-e2e.mjs`) : exécution de commandes, ports libres, requêtes
 * HTTP, inspection de l'arbre de processus Windows, hachage d'arborescence
 * et rapport de contrôles.
 */

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
export const projectRoot = path.resolve(path.dirname(__filename), '..', '..');
export const isWindows = process.platform === 'win32';

const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  red: '\u001b[31m',
  cyan: '\u001b[36m',
};

export function useColor(stream = process.stdout) {
  return Boolean(stream.isTTY) && !process.env.NO_COLOR;
}

export function paint(text, color, stream = process.stdout) {
  if (!useColor(stream)) return text;
  return `${ANSI[color] ?? ''}${text}${ANSI.reset}`;
}

export function log(message = '') {
  process.stdout.write(`${message}\n`);
}

export function logStep(index, total, title) {
  log('');
  log(paint(`━━ ${index}/${total} · ${title}`, 'bold'));
}

function normalizeDetail(detail) {
  if (detail === undefined || detail === null || detail === '') return '';
  if (typeof detail === 'string') return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

/**
 * Gestionnaire de contrôles : exécute chaque vérification, capture succès,
 * avertissement ou échec, et conserve les détails pour le rapport final.
 */
export function createCheckRunner() {
  const checks = [];

  async function run(id, label, fn, options = {}) {
    const startedAt = Date.now();
    try {
      const detail = await fn();
      const check = {
        id,
        label,
        status: 'PASS',
        detail: normalizeDetail(detail),
        durationMs: Date.now() - startedAt,
      };
      checks.push(check);
      logCheck(check);
      return check;
    } catch (error) {
      const status = options.warnOnly ? 'WARN' : 'FAIL';
      const check = {
        id,
        label,
        status,
        detail:
          error instanceof Error ? error.message : normalizeDetail(error) || 'Erreur inconnue',
        durationMs: Date.now() - startedAt,
      };
      checks.push(check);
      logCheck(check);
      return check;
    }
  }

  function logCheck(check) {
    const badge =
      check.status === 'PASS'
        ? paint('PASS', 'green')
        : check.status === 'WARN'
        ? paint('WARN', 'yellow')
        : check.status === 'SKIP'
        ? paint('SKIP', 'cyan')
        : paint('FAIL', 'red');
    const detail = check.detail ? paint(` — ${check.detail}`, 'dim') : '';
    log(
      `  [${badge}] ${check.label} ${paint(`(${check.durationMs} ms)`, 'dim')}${detail}`
    );
  }

  function skip(id, label, detail = '') {
    const check = {
      id,
      label,
      status: 'SKIP',
      detail: normalizeDetail(detail),
      durationMs: 0,
    };
    checks.push(check);
    logCheck(check);
    return check;
  }

  function summary() {
    return {
      total: checks.length,
      passed: checks.filter((c) => c.status === 'PASS').length,
      warnings: checks.filter((c) => c.status === 'WARN').length,
      failed: checks.filter((c) => c.status === 'FAIL').length,
      skipped: checks.filter((c) => c.status === 'SKIP').length,
    };
  }

  return { checks, run, skip, summary };
}

/**
 * Exécute une commande sans hériter de la console, avec capture de sortie et
 * arrêt forcé de l'arbre de processus en cas de dépassement de délai.
 */
export function runCommand(command, args = [], options = {}) {
  const {
    cwd = projectRoot,
    env = {},
    timeoutMs = 300_000,
    allowFailure = false,
    // Node 20+ refuse de lancer les scripts `.cmd`/`.bat` sans passer par un
    // shell (sinon `spawn EINVAL` sur Windows). Les appels à npm activent
    // cette option explicitement.
    shell = false,
  } = options;

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      shell,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killTimer = null;

    const timer = setTimeout(() => {
      timedOut = true;
      void killTree(child.pid);
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Processus déjà terminé.
          }
        }
      }, 2000);
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 500_000) stdout = stdout.slice(-500_000);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 500_000) stderr = stderr.slice(-500_000);
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      reject(
        new Error(
          `Impossible de lancer « ${command} » : ${error.message}`
        )
      );
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const result = {
        command,
        args,
        code,
        signal,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      };
      if (!allowFailure && (code !== 0 || timedOut)) {
        const tail = [stderr, stdout]
          .filter(Boolean)
          .join('\n')
          .trim()
          .split('\n')
          .slice(-25)
          .join('\n');
        reject(
          new Error(
            `${command} ${args.join(' ')} a échoué (code=${code}${
              timedOut ? ', délai dépassé' : ''
            }).${tail ? `\n${tail}` : ''}`
          )
        );
        return;
      }
      resolve(result);
    });
  });
}

export function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Port libre introuvable.')));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export function httpRequest(url, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    timeoutMs = 5000,
  } = options;

  return fetch(url, {
    method,
    body,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function readJsonResponse(response) {
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

export async function apiRequest(baseUrl, apiPath, options = {}) {
  const response = await httpRequest(`${baseUrl}${apiPath}`, {
    ...options,
    body:
      options.body === undefined || typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body),
  });
  const parsed = await readJsonResponse(response);
  return { ...parsed, headers: response.headers };
}

export async function waitFor(predicate, options = {}) {
  const {
    timeoutMs = 15_000,
    intervalMs = 200,
    label = 'condition',
  } = options;
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `Délai dépassé en attendant ${label}${
      lastError instanceof Error ? ` (${lastError.message})` : ''
    }.`
  );
}

export async function waitForHttpOk(url, options = {}) {
  const { timeoutMs = 20_000, intervalMs = 250 } = options;
  return waitFor(
    async () => {
      const response = await httpRequest(url, { timeoutMs: 1500 });
      return response.ok;
    },
    { timeoutMs, intervalMs, label: `la disponibilité de ${url}` }
  );
}

export async function waitForExit(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const onExit = () => finish(true);
    child.once('exit', onExit);
  });
}

export function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Arrête un arbre de processus (Windows : taskkill /T /F, sinon SIGKILL).
 */
export async function killTree(pid) {
  if (!pid) return;
  if (isWindows) {
    await runCommand(
      'taskkill.exe',
      ['/PID', String(pid), '/T', '/F'],
      { timeoutMs: 15_000, allowFailure: true }
    );
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Processus déjà terminé.
  }
}

/**
 * Capture l'instantané des processus Windows (PID, parent, nom, ligne de commande).
 */
export async function getProcessSnapshot() {
  if (!isWindows) return [];
  const script =
    "$ErrorActionPreference='SilentlyContinue'; " +
    'Get-CimInstance Win32_Process | ' +
    'Select-Object ProcessId,ParentProcessId,Name,CommandLine | ' +
    'ConvertTo-Json -Compress';
  const result = await runCommand(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { timeoutMs: 25_000, allowFailure: true }
  );
  const raw = result.stdout.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/**
 * Liste les ports en écoute associés aux PID fournis.
 */
export async function getListeningPortsForPids(pids) {
  if (!isWindows || pids.length === 0) return [];
  const result = await runCommand(
    'netstat.exe',
    ['-ano', '-p', 'tcp'],
    { timeoutMs: 20_000, allowFailure: true }
  );
  const wanted = new Set(pids.map((pid) => Number(pid)));
  const ports = new Set();
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = line.match(
      /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i
    );
    if (!match) continue;
    const port = Number(match[1]);
    const pid = Number(match[2]);
    if (wanted.has(pid) && Number.isInteger(port)) ports.add(port);
  }
  return [...ports];
}

export function collectTreePids(rootPid, snapshot) {
  const pids = new Set([Number(rootPid)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of snapshot) {
      const pid = Number(row.ProcessId);
      const parent = Number(row.ParentProcessId);
      if (pids.has(parent) && !pids.has(pid)) {
        pids.add(pid);
        changed = true;
      }
    }
  }
  return [...pids];
}

/**
 * Découvre le port du backend FastAPI lancé par un arbre Electron, puis
 * vérifie que `/api/health` répond avec le statut `ok`.
 */
export async function findBackendForProcessTree(rootPid, options = {}) {
  const { timeoutMs = 25_000, intervalMs = 800 } = options;
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = [];

  while (Date.now() < deadline) {
    const snapshot = await getProcessSnapshot();
    lastSnapshot = snapshot;
    const pids = collectTreePids(rootPid, snapshot);
    if (pids.length > 1) {
      const ports = await getListeningPortsForPids(pids);
      for (const port of ports) {
        try {
          const response = await httpRequest(
            `http://127.0.0.1:${port}/api/health`,
            { timeoutMs: 1200 }
          );
          if (response.ok) {
            const payload = await readJsonResponse(response);
            if (payload.json?.status === 'ok') {
              return { port, pids, health: payload.json };
            }
          }
        } catch {
          // Port non-HTTP ou backend encore en cours d'initialisation.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  const treeNames = lastSnapshot
    .filter((row) =>
      collectTreePids(rootPid, lastSnapshot).includes(Number(row.ProcessId))
    )
    .map((row) => `${row.Name}(${row.ProcessId})`)
    .join(', ');
  throw new Error(
    `Aucun backend /api/health trouvé pour l'arbre du PID ${rootPid}. Processus: ${
      treeNames || 'aucun'
    }.`
  );
}

/**
 * Demande une fermeture propre de la fenêtre principale.
 *
 * `Process.CloseMainWindow()` de .NET échoue quand la fenêtre Electron est
 * masquée (`MainWindowHandle = 0`), ce qui arrive lors d'un lancement
 * automatisé. On énumère donc les fenêtres de premier niveau du processus et
 * on poste directement `WM_CLOSE`, ce qui déclenche le même chemin de
 * fermeture propre (`window-all-closed` → `app.quit()` → arrêt du backend).
 */
export async function requestMainWindowClose(pid) {
  if (!isWindows) {
    try {
      process.kill(pid, 'SIGTERM');
      return true;
    } catch {
      return false;
    }
  }

  const script = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class InventoryWindowCloser {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  public static string Close(uint targetPid) {
    var titled = new System.Collections.Generic.List<IntPtr>();
    var all = new System.Collections.Generic.List<IntPtr>();
    var titles = new System.Collections.Generic.List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == targetPid) {
        all.Add(h);
        int len = GetWindowTextLength(h);
        if (len > 0) {
          var txt = new StringBuilder(len + 1); GetWindowText(h, txt, txt.Capacity);
          var title = txt.ToString();
          titles.Add(title);
          if (!title.Contains("MSCTFIME") && !title.Contains("Default IME") && !title.EndsWith("IME")) {
            titled.Add(h);
          }
        }
      }
      return true;
    }, IntPtr.Zero);
    var targets = titled.Count > 0 ? titled : all;
    int posted = 0;
    foreach (var h in targets) {
      if (PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero)) posted++;
    }
    return "POSTED=" + posted + " TITLES=" + string.Join("|", titles.ToArray());
  }
}
"@
[InventoryWindowCloser]::Close(${Number(pid)})
`;

  const result = await runCommand(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { timeoutMs: 20_000, allowFailure: true }
  );

  const match = result.stdout.match(/POSTED=(\d+)/);
  if (match && Number(match[1]) > 0) return true;

  // Repli : fenêtre principale « classique » alors visible.
  const fallback = await runCommand(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { $p.CloseMainWindow() | Out-Null; 'requested' } else { 'missing' }`,
    ],
    { timeoutMs: 15_000, allowFailure: true }
  );
  return fallback.stdout.includes('requested');
}

/**
 * Calcule une empreinte SHA-256 déterministe d'une arborescence (chemin relatif + contenu).
 */
export function hashDirectory(directory) {
  const absolute = path.resolve(directory);
  if (!fs.existsSync(absolute)) {
    return { root: absolute, hash: 'absent', fileCount: 0, files: {} };
  }

  const entries = fs.readdirSync(absolute, {
    recursive: true,
    withFileTypes: true,
  });
  const files = {};
  const relativePaths = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const parent = entry.parentPath ?? entry.path;
    const fullPath = path.join(parent, entry.name);
    const relative = path
      .relative(absolute, fullPath)
      .split(path.sep)
      .join('/');
    const content = fs.readFileSync(fullPath);
    files[relative] = crypto.createHash('sha256').update(content).digest('hex');
    relativePaths.push(relative);
  }

  relativePaths.sort();
  const aggregate = crypto.createHash('sha256');
  for (const relative of relativePaths) {
    aggregate.update(relative);
    aggregate.update('\0');
    aggregate.update(files[relative]);
    aggregate.update('\n');
  }

  return {
    root: absolute,
    hash: aggregate.digest('hex'),
    fileCount: relativePaths.length,
    files,
  };
}

export function diffHashes(before, after) {
  const added = [];
  const removed = [];
  const modified = [];
  for (const [file, hash] of Object.entries(after.files ?? {})) {
    if (!(file in (before.files ?? {}))) added.push(file);
    else if (before.files[file] !== hash) modified.push(file);
  }
  for (const file of Object.keys(before.files ?? {})) {
    if (!(file in (after.files ?? {}))) removed.push(file);
  }
  return { added, removed, modified };
}

export function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(directory) {
  if (!directory) return;
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // Nettoyage best-effort : le chemin est affiché à l'utilisateur.
  }
}

export function tail(text, lines = 12) {
  return String(text ?? '')
    .trim()
    .split(/\r?\n/)
    .slice(-lines)
    .join('\n');
}

export function readSource(relativePath) {
  return fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

export function fileExists(relativePath) {
  return fs.existsSync(path.join(projectRoot, relativePath));
}

export { ANSI };
