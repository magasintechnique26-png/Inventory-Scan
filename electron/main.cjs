'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const HOST = '127.0.0.1';
const HEALTH_POLL_INTERVAL_MS = 200;
const HEALTH_TIMEOUT_MS = 20000;
const SHUTDOWN_TIMEOUT_MS = 4000;
const RUNTIME_FILE_NAME = 'backend-runtime.json';
const CLIENTS_DIR_NAME = 'clients';
const CLIENT_HEARTBEAT_MS = 5000;
const CLIENT_STALE_MS = 15000;
const WINDOW_OPEN_DEBOUNCE_MS = 500;
const LAST_WINDOW_QUIT_DELAY_MS = 150;

let backendProcess = null;
let backendPort = null;
let ownsBackend = false;
let isQuitting = false;
let isQuitRequested = false;
let shutdownPromise = null;
let clientHeartbeatTimer = null;
let sessionCounter = 0;
let lastWindowOpenAt = 0;

/** Fenêtres ouvertes, chacune représentant une session de navigation indépendante. */
const windows = new Set();

ipcMain.handle('app:open-external', async (_event, url) => {
  if (typeof url !== 'string' || !/^mailto:/i.test(url)) {
    return false;
  }
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('app:new-window', () => openSessionWindow());

function getAppRoot() {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
}

function getPortableExeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  if (app.isPackaged) {
    return path.dirname(app.getPath('exe'));
  }
  return path.resolve(__dirname, '..');
}

function getDataDir() {
  if (process.env.INVENTORY_DATA_DIR && process.env.INVENTORY_DATA_DIR.trim()) {
    return path.resolve(process.env.INVENTORY_DATA_DIR.trim());
  }
  return path.join(getPortableExeDir(), 'data');
}

function resolveFrontendDir(appRoot, exeDir) {
  if (process.env.INVENTORY_FRONTEND_DIR && process.env.INVENTORY_FRONTEND_DIR.trim()) {
    return path.resolve(process.env.INVENTORY_FRONTEND_DIR.trim());
  }

  const candidates = [
    path.join(appRoot, 'dist'),
    path.join(exeDir, 'dist'),
    exeDir,
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }

  return path.join(appRoot, 'dist');
}

function findFreePort(host = HOST) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Impossible de déterminer un port TCP libre.')));
        return;
      }
      const { port } = address;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
          return;
        }
        resolve(port);
      });
    });
  });
}

function resolveBackendLaunch(appRoot, exeDir) {
  const isWin = process.platform === 'win32';
  const binaryNames = isWin
    ? ['inventory-backend.exe', 'backend.exe']
    : ['inventory-backend', 'backend'];

  for (const baseDir of [appRoot, exeDir]) {
    for (const binName of binaryNames) {
      const binPath = path.join(baseDir, 'backend', binName);
      if (fs.existsSync(binPath)) {
        return {
          command: binPath,
          args: [],
          cwd: path.dirname(binPath),
        };
      }
    }
  }

  const pythonRelative = isWin
    ? path.join('.venv', 'Scripts', 'python.exe')
    : path.join('.venv', 'bin', 'python');

  const pythonCandidates = [
    path.join(exeDir, pythonRelative),
    path.join(appRoot, pythonRelative),
    path.join(exeDir, 'python', isWin ? 'python.exe' : 'python'),
    path.join(appRoot, 'python', isWin ? 'python.exe' : 'python'),
  ];

  let pythonCmd = pythonCandidates.find((candidate) => fs.existsSync(candidate));
  if (!pythonCmd) {
    pythonCmd = isWin ? 'python' : 'python3';
  }

  const backendCwd = fs.existsSync(path.join(appRoot, 'backend', 'main.py'))
    ? appRoot
    : exeDir;

  return {
    command: pythonCmd,
    args: ['-m', 'backend.main'],
    cwd: backendCwd,
  };
}

/** Interroge `/api/health` et retourne la charge utile JSON, ou `null` si indisponible. */
function checkBackendHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: HOST,
        port,
        path: '/api/health',
        timeout: 1000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 65536) {
            body = body.slice(0, 65536);
          }
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(body);
            resolve(parsed && typeof parsed === 'object' ? parsed : null);
          } catch {
            resolve(null);
          }
        });
      }
    );

    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function checkHealth(port) {
  const health = await checkBackendHealth(port);
  return Boolean(health && health.status === 'ok');
}

function getRuntimeInfoPath() {
  return path.join(getDataDir(), RUNTIME_FILE_NAME);
}

/** Lit le descripteur du backend partagé éventuellement déjà démarré pour ce dossier `data/`. */
function readRuntimeInfo() {
  try {
    const raw = fs.readFileSync(getRuntimeInfoPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const port = Number(parsed && parsed.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      return null;
    }
    const pid = Number(parsed && parsed.pid);
    const ownerPid = Number(parsed && parsed.ownerPid);
    return {
      port,
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      ownerPid: Number.isInteger(ownerPid) && ownerPid > 0 ? ownerPid : null,
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : null,
      dbPath: typeof parsed.dbPath === 'string' ? parsed.dbPath : null,
    };
  } catch {
    return null;
  }
}

/** Publie le port du backend afin que les fenêtres ou une prochaine instance le réutilisent. */
function writeRuntimeInfo(port) {
  try {
    const dataDir = getDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      getRuntimeInfoPath(),
      JSON.stringify({
        port,
        pid: process.pid,
        ownerPid: process.pid,
        startedAt: new Date().toISOString(),
        dbPath: path.join(dataDir, 'inventory.db'),
      }),
      'utf8'
    );
  } catch (err) {
    console.error('[backend:runtime] écriture impossible', err);
  }
}

function removeRuntimeInfoFile() {
  try {
    fs.unlinkSync(getRuntimeInfoPath());
  } catch {
    // Fichier déjà absent
  }
}

function clearRuntimeInfoIfOwned() {
  const info = readRuntimeInfo();
  if (!info || info.ownerPid === process.pid || info.pid === process.pid) {
    removeRuntimeInfoFile();
  }
}

/** Vérifie que le backend découvert utilise bien `data/inventory.db` du même dossier portable. */
function isBackendCompatible(health, dataDir) {
  if (!health || health.status !== 'ok' || typeof health.db_path !== 'string') {
    return false;
  }
  const expected = path.resolve(dataDir, 'inventory.db');
  const actual = path.resolve(health.db_path);
  if (process.platform === 'win32') {
    return actual.toLowerCase() === expected.toLowerCase();
  }
  return actual === expected;
}

function getClientsDir() {
  return path.join(getDataDir(), CLIENTS_DIR_NAME);
}

function getClientPresencePath() {
  return path.join(getClientsDir(), `${process.pid}.json`);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/** Dépose un battement de cœur pour signaler que cette instance utilise encore le backend. */
function writeClientPresence() {
  try {
    fs.mkdirSync(getClientsDir(), { recursive: true });
    fs.writeFileSync(
      getClientPresencePath(),
      JSON.stringify({ pid: process.pid, updatedAt: Date.now(), port: backendPort }),
      'utf8'
    );
  } catch {
    // Le verrou de présence est facultatif : ne jamais bloquer le démarrage.
  }
}

function removeClientPresence() {
  try {
    fs.unlinkSync(getClientPresencePath());
  } catch {
    // Fichier déjà absent
  }
}

function cleanupStaleClientPresence() {
  try {
    for (const name of fs.readdirSync(getClientsDir())) {
      if (!name.endsWith('.json') || name === `${process.pid}.json`) {
        continue;
      }
      const filePath = path.join(getClientsDir(), name);
      let stale = true;
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const pid = Number(parsed && parsed.pid);
        const updatedAt = Number(parsed && parsed.updatedAt);
        stale =
          !Number.isInteger(pid) ||
          pid <= 0 ||
          !Number.isFinite(updatedAt) ||
          Date.now() - updatedAt > CLIENT_STALE_MS ||
          !isProcessAlive(pid);
      } catch {
        stale = true;
      }
      if (stale) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // Ignore
        }
      }
    }
  } catch {
    // Dossier absent : aucune autre instance connue.
  }
}

/** Indique si une autre instance Electron utilise encore le backend partagé. */
function hasOtherLiveClients() {
  cleanupStaleClientPresence();
  try {
    return fs
      .readdirSync(getClientsDir())
      .some((name) => name.endsWith('.json') && name !== `${process.pid}.json`);
  } catch {
    return false;
  }
}

function startClientHeartbeat() {
  writeClientPresence();
  if (clientHeartbeatTimer) {
    clearInterval(clientHeartbeatTimer);
  }
  clientHeartbeatTimer = setInterval(() => {
    writeClientPresence();
    cleanupStaleClientPresence();
  }, CLIENT_HEARTBEAT_MS);
  if (typeof clientHeartbeatTimer.unref === 'function') {
    clientHeartbeatTimer.unref();
  }
}

function stopClientHeartbeat() {
  if (clientHeartbeatTimer) {
    clearInterval(clientHeartbeatTimer);
    clientHeartbeatTimer = null;
  }
}

async function waitForBackendReady(port, child) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  let earlyExitError = null;

  const onExit = (code, signal) => {
    earlyExitError = new Error(
      `Le serveur backend s'est arrêté prématurément (code=${code ?? 'null'}, signal=${signal ?? 'null'}).`
    );
  };
  child.once('exit', onExit);

  try {
    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw earlyExitError;
      }
      if (await checkHealth(port)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS));
    }
    throw new Error(`Le serveur backend n'a pas répondu sur http://${HOST}:${port}/api/health dans le délai imparti.`);
  } finally {
    child.removeListener('exit', onExit);
  }
}

async function startBackend() {
  const appRoot = getAppRoot();
  const exeDir = getPortableExeDir();
  const dataDir = getDataDir();
  const frontendDir = resolveFrontendDir(appRoot, exeDir);

  fs.mkdirSync(dataDir, { recursive: true });

  const port = await findFreePort(HOST);
  const { command, args, cwd } = resolveBackendLaunch(appRoot, exeDir);

  const env = {
    ...process.env,
    INVENTORY_HOST: HOST,
    INVENTORY_PORT: String(port),
    INVENTORY_DATA_DIR: dataDir,
    INVENTORY_FRONTEND_DIR: frontendDir,
    PYTHONUNBUFFERED: '1',
  };

  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutTail = '';
  let stderrTail = '';
  child.stdout?.on('data', (chunk) => {
    stdoutTail = (stdoutTail + chunk.toString()).slice(-4000);
  });
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-4000);
  });

  child.on('error', (err) => {
    console.error('[backend:error]', err);
  });

  child.on('exit', (code, signal) => {
    if (backendProcess === child) {
      backendProcess = null;
      backendPort = null;
      if (ownsBackend) {
        ownsBackend = false;
        clearRuntimeInfoIfOwned();
      }
    }
    if (!isQuitting && code !== 0) {
      console.error(`[backend:exit] code=${code} signal=${signal}\n${stderrTail}`);
    }
  });

  backendProcess = child;
  backendPort = port;

  try {
    await waitForBackendReady(port, child);
  } catch (err) {
    await stopBackend();
    const combined = [stderrTail.trim(), stdoutTail.trim()].filter(Boolean).join('\n');
    const details = combined ? `\n\nDétails :\n${combined}` : '';
    throw new Error(`${err.message}${details}`);
  }

  return port;
}

/**
 * Réutilise un backend déjà vivant sur `data/inventory.db` (instance précédente ou autre
 * lancement) ; sinon en démarre un seul et publie son port pour les fenêtres suivantes.
 */
async function ensureBackend() {
  const dataDir = getDataDir();
  const runtime = readRuntimeInfo();

  if (runtime) {
    const health = await checkBackendHealth(runtime.port);
    if (isBackendCompatible(health, dataDir)) {
      backendPort = runtime.port;
      ownsBackend = runtime.ownerPid === process.pid;
      console.log(`[backend] instance partagée réutilisée sur ${HOST}:${runtime.port}`);
      return backendPort;
    }
    removeRuntimeInfoFile();
  }

  const port = await startBackend();
  backendPort = port;
  ownsBackend = true;
  writeRuntimeInfo(port);
  return port;
}

function requestGracefulBackendShutdown(port) {
  return new Promise((resolve) => {
    if (!port) {
      resolve(false);
      return;
    }
    const req = http.request(
      {
        hostname: HOST,
        port,
        path: '/api/shutdown',
        method: 'POST',
        timeout: 1500,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

function forceKillProcessTree(pid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {
        resolve();
      });
      return;
    }

    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited
    }
    resolve();
  });
}

function stopBackend() {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  const child = backendProcess;
  const activePort = backendPort;
  if (!child || child.killed || child.exitCode !== null) {
    backendProcess = null;
    backendPort = null;
    return Promise.resolve();
  }

  shutdownPromise = new Promise((resolve) => {
    const pid = child.pid;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (backendProcess === child) {
        backendProcess = null;
        backendPort = null;
      }
      shutdownPromise = null;
      resolve();
    };

    const timer = setTimeout(async () => {
      if (pid) {
        await forceKillProcessTree(pid);
      }
      finish();
    }, SHUTDOWN_TIMEOUT_MS);

    child.once('exit', () => {
      clearTimeout(timer);
      finish();
    });

    requestGracefulBackendShutdown(activePort).then((gracefulOk) => {
      if (settled) return;
      if (!gracefulOk) {
        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          finish();
        }
      }
    });
  });

  return shutdownPromise;
}

/**
 * Arrête le backend uniquement si aucune autre fenêtre/instance ne l'utilise.
 * Le dernier client déclenche `POST /api/shutdown`, qui exécute le checkpoint WAL.
 */
async function shutdownBackendForQuit() {
  const runtime = readRuntimeInfo();
  const port = backendPort || (runtime ? runtime.port : null);
  if (!port) {
    return;
  }

  if (hasOtherLiveClients()) {
    console.log('[backend] autre fenêtre ou instance active : arrêt du backend différé.');
    return;
  }

  if (backendProcess && backendProcess.exitCode === null) {
    await stopBackend();
    removeRuntimeInfoFile();
    return;
  }

  await requestGracefulBackendShutdown(port);
  removeRuntimeInfoFile();
}

function buildWindowUrl(port, sessionId) {
  const base = process.env.ELECTRON_START_URL || `http://${HOST}:${port}/`;
  try {
    const url = new URL(base);
    url.searchParams.set('session', sessionId);
    return url.toString();
  } catch {
    return base;
  }
}

function notifySavingBeforeQuit() {
  for (const win of windows) {
    if (!win.isDestroyed()) {
      try {
        win.webContents.send('app:saving-before-quit');
      } catch {
        // Ignore IPC notification errors
      }
    }
  }
}

function getLastWindow() {
  const list = Array.from(windows);
  return list.length > 0 ? list[list.length - 1] : null;
}

function focusLastWindow() {
  const win = BrowserWindow.getFocusedWindow() || getLastWindow();
  if (!win || win.isDestroyed()) {
    return;
  }
  if (win.isMinimized()) {
    win.restore();
  }
  win.focus();
}

function createMainWindow(port, sessionId, sessionNumber) {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: `Inventory-Scan — Session ${sessionNumber}`,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('close', (event) => {
    if (isQuitting || isQuitRequested) {
      return;
    }
    const isLastWindow = windows.size <= 1;
    if (!isLastWindow) {
      return;
    }
    if (!backendProcess && !backendPort) {
      return;
    }
    // Dernière fenêtre : laisser afficher l'indicateur de sauvegarde avant l'arrêt WAL.
    isQuitRequested = true;
    event.preventDefault();
    try {
      win.webContents.send('app:saving-before-quit');
    } catch {
      // Ignore IPC notification errors
    }
    setTimeout(() => {
      app.quit();
    }, LAST_WINDOW_QUIT_DELAY_MS);
  });

  win.on('closed', () => {
    windows.delete(win);
  });

  windows.add(win);
  win.loadURL(buildWindowUrl(port, sessionId));
  return win;
}

/** Ouvre une fenêtre supplémentaire partageant le même backend et la même base SQLite. */
function openSessionWindow() {
  if (!backendPort) {
    return false;
  }
  const now = Date.now();
  if (now - lastWindowOpenAt < WINDOW_OPEN_DEBOUNCE_MS) {
    return true;
  }
  lastWindowOpenAt = now;
  sessionCounter += 1;
  createMainWindow(backendPort, `session-${sessionCounter}`, sessionCounter);
  return true;
}

function buildApplicationMenu() {
  const template = [
    {
      label: 'Fichier',
      submenu: [
        {
          label: 'Nouvelle fenêtre',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            openSessionWindow();
          },
        },
        {
          label: 'Fermer la fenêtre',
          role: 'close',
        },
        { type: 'separator' },
        {
          label: 'Quitter',
          role: 'quit',
        },
      ],
    },
    { label: 'Édition', role: 'editMenu' },
    { label: 'Affichage', role: 'viewMenu' },
    { label: 'Fenêtre', role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotSingleInstanceLock = process.env.INVENTORY_DATA_DIR
  ? true
  : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  console.error('[electron] Another instance holds the single-instance lock; quitting.');
  app.quit();
} else {
  app.on('second-instance', () => {
    // Un second lancement de l'exécutable ouvre une session supplémentaire dans ce processus.
    if (!openSessionWindow()) {
      focusLastWindow();
    }
  });

  app.whenReady().then(async () => {
    buildApplicationMenu();
    startClientHeartbeat();

    try {
      const port = await ensureBackend();
      sessionCounter += 1;
      createMainWindow(port, `session-${sessionCounter}`, sessionCounter);
    } catch (err) {
      const message = err instanceof Error ? (err.stack || err.message) : String(err);
      try {
        const dataDir = getDataDir();
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, 'startup-error.log'), `${new Date().toISOString()}\n${message}\n`, 'utf8');
      } catch {
        // Ignore log write failure
      }
      dialog.showErrorBox(
        'Erreur de démarrage — Inventory-Scan',
        `Impossible de démarrer le serveur local FastAPI/SQLite.\n\n${err instanceof Error ? err.message : String(err)}`
      );
      isQuitting = true;
      stopClientHeartbeat();
      await stopBackend();
      removeClientPresence();
      removeRuntimeInfoFile();
      app.quit();
    }
  });

  app.on('activate', () => {
    if (windows.size === 0 && backendPort) {
      openSessionWindow();
    }
  });

  app.on('before-quit', (event) => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;

    if (!backendPort && !backendProcess && !readRuntimeInfo()) {
      stopClientHeartbeat();
      removeClientPresence();
      return;
    }

    event.preventDefault();
    notifySavingBeforeQuit();

    setTimeout(() => {
      shutdownBackendForQuit()
        .catch((err) => {
          console.error('[backend:shutdown]', err);
        })
        .finally(() => {
          stopClientHeartbeat();
          removeClientPresence();
          app.quit();
        });
    }, LAST_WINDOW_QUIT_DELAY_MS);
  });

  app.on('will-quit', () => {
    stopClientHeartbeat();
    removeClientPresence();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      isQuitting = true;
      stopClientHeartbeat();
      shutdownBackendForQuit()
        .catch((err) => {
          console.error('[backend:shutdown]', err);
        })
        .finally(() => {
          removeClientPresence();
          app.quit();
        });
    });
  }
}
