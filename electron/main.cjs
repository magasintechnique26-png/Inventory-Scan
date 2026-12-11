'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const HOST = '127.0.0.1';
const HEALTH_POLL_INTERVAL_MS = 200;
const HEALTH_TIMEOUT_MS = 20000;
const SHUTDOWN_TIMEOUT_MS = 4000;

let mainWindow = null;
let backendProcess = null;
let backendPort = null;
let isQuitting = false;
let shutdownPromise = null;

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

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: HOST,
        port,
        path: '/api/health',
        timeout: 1000,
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
  });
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

function createMainWindow(port) {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'Inventory-Scan — Inventaire Douchette',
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
    if (isQuitting) {
      return;
    }
    if (backendProcess && backendProcess.exitCode === null) {
      event.preventDefault();
      isQuitting = true;
      try {
        if (!win.isDestroyed()) {
          win.webContents.send('app:saving-before-quit');
        }
      } catch {
        // Ignore IPC notification errors
      }
      setTimeout(() => {
        stopBackend().finally(() => {
          if (!win.isDestroyed()) {
            win.destroy();
          }
          app.quit();
        });
      }, 120);
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const targetUrl = process.env.ELECTRON_START_URL || `http://${HOST}:${port}/`;
  win.loadURL(targetUrl);

  mainWindow = win;
  return win;
}

const gotSingleInstanceLock = process.env.INVENTORY_DATA_DIR
  ? true
  : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  console.error('[electron] Another instance holds the single-instance lock; quitting.');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const port = await startBackend();
      createMainWindow(port);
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
      await stopBackend();
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (isQuitting) {
      return;
    }
    if (backendProcess && backendProcess.exitCode === null) {
      event.preventDefault();
      isQuitting = true;
      stopBackend().finally(() => {
        app.quit();
      });
    } else {
      isQuitting = true;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      isQuitting = true;
      stopBackend().finally(() => {
        app.quit();
      });
    });
  }
}
