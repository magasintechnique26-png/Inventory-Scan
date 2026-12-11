/**
 * @fileoverview Pilotage d'un navigateur Chromium en mode headless via le
 * Chrome DevTools Protocol (CDP), sans dépendance npm supplémentaire.
 * Utilisé par `scripts/verify-e2e.mjs` pour valider l'interface React réelle.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  findFreePort,
  httpRequest,
  isWindows,
  killTree,
  readJsonResponse,
  waitFor,
} from './lib.mjs';

const WINDOWS_BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const POSIX_BROWSER_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

export function findBrowserExecutable() {
  const candidates = isWindows
    ? WINDOWS_BROWSER_CANDIDATES
    : POSIX_BROWSER_CANDIDATES;
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

class CdpClient {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const socket = new WebSocket(this.webSocketUrl);
      this.socket = socket;
      const timer = setTimeout(
        () => reject(new Error('Connexion CDP expirée.')),
        10_000
      );

      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Connexion CDP impossible.'));
      });
      socket.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.id && this.pending.has(message.id)) {
          const { resolve: resolvePending, reject: rejectPending } =
            this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) {
            rejectPending(
              new Error(`${message.error.message ?? 'Erreur CDP'} (code ${message.error.code})`)
            );
          } else {
            resolvePending(message.result ?? {});
          }
        }
      });
      socket.addEventListener('close', () => {
        for (const { reject: rejectPending } of this.pending.values()) {
          rejectPending(new Error('Connexion CDP fermée.'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 15_000) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Connexion CDP non ouverte.'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Commande CDP « ${method} » expirée.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      // Déjà fermé.
    }
  }
}

async function findPageTarget(debugPort, timeoutMs = 20_000) {
  return waitFor(
    async () => {
      const response = await httpRequest(
        `http://127.0.0.1:${debugPort}/json/list`,
        { timeoutMs: 1500, headers: {} }
      );
      if (!response.ok) return null;
      const { json } = await readJsonResponse(response);
      if (!Array.isArray(json)) return null;
      const pages = json.filter(
        (target) =>
          target.type === 'page' &&
          typeof target.webSocketDebuggerUrl === 'string'
      );
      return pages.at(-1) ?? null;
    },
    { timeoutMs, intervalMs: 250, label: 'un onglet Chromium debuggable' }
  );
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    const description =
      result.exceptionDetails.exception?.description ??
      result.exceptionDetails.text ??
      'Exception JavaScript inconnue.';
    throw new Error(description);
  }
  return result.result?.value;
}

/**
 * Lance Edge/Chrome headless, ouvre `startUrl` et expose des helpers de test.
 */
export async function launchBrowser({ startUrl, userDataDir, executablePath }) {
  const executable = executablePath ?? findBrowserExecutable();
  if (!executable) {
    throw new Error(
      'Aucun navigateur Edge/Chrome trouvé pour les tests UI headless.'
    );
  }

  fs.mkdirSync(userDataDir, { recursive: true });
  const debugPort = await findFreePort();
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-extensions',
    '--mute-audio',
    '--no-proxy-server',
    '--proxy-bypass-list=*',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1440,900',
    'about:blank',
  ];

  const child = spawn(executable, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-20_000);
  });

  try {
    const target = await findPageTarget(debugPort);
    const client = new CdpClient(target.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    const pageUrl = startUrl;
    await client.send('Page.navigate', { url: pageUrl });
    await waitFor(
      async () => (await evaluate(client, 'document.readyState')) === 'complete',
      { timeoutMs: 20_000, label: 'le chargement de la page' }
    );

    return {
      executable,
      debugPort,
      client,
      child,
      stderr: () => stderr,
      evaluate: (expression) => evaluate(client, expression),
      waitFor: (expression, options = {}) =>
        waitFor(
          async () => Boolean(await evaluate(client, expression)),
          { label: 'une condition UI', intervalMs: 200, ...options }
        ),
      waitForValue: async (expression, options = {}) =>
        waitFor(
          async () => {
            const value = await evaluate(client, expression);
            return value === undefined || value === null || value === false
              ? null
              : value;
          },
          { label: 'une valeur UI', intervalMs: 200, ...options }
        ),
      navigate: async (url) => {
        await client.send('Page.navigate', { url });
        await waitFor(
          async () =>
            (await evaluate(client, 'document.readyState')) === 'complete',
          { timeoutMs: 20_000, label: `le chargement de ${url}` }
        );
      },
      bodyText: () => evaluate(client, 'document.body ? document.body.innerText : ""'),
      clickNav: async (label) => {
        const expression = `(() => {
          const nav = document.querySelector('nav[aria-label="Navigation principale"]');
          if (!nav) return false;
          const button = [...nav.querySelectorAll('button')].find(
            (candidate) => candidate.textContent.trim() === ${JSON.stringify(label)}
          );
          if (!button) return false;
          button.click();
          return true;
        })()`;
        return evaluate(client, expression);
      },
      close: async () => {
        client.close();
        await killTree(child.pid);
      },
    };
  } catch (error) {
    await killTree(child.pid).catch(() => {});
    const details = stderr.trim() ? `\n${stderr.trim().slice(-2000)}` : '';
    throw new Error(`Impossible de piloter le navigateur headless : ${error.message}${details}`);
  }
}

export function defaultUserDataDir(baseDirectory, name = 'browser-profile') {
  return path.join(baseDirectory, name);
}
