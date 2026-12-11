/**
 * @fileoverview Lancement et arrêt propre de l'application Electron réelle.
 *
 * Deux cibles sont supportées, par ordre de préférence :
 * 1. l'exécutable Electron de développement (`node_modules/electron/dist`) ;
 * 2. l'application empaquetée déjà construite (`dist-electron/win-unpacked`
 *    ou le dossier portable voisin).
 *
 * L'application est toujours lancée avec `INVENTORY_DATA_DIR` pointant vers un
 * dossier temporaire isolé : aucune donnée réelle n'est modifiée.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  isWindows,
  killTree,
  requestMainWindowClose,
  waitForExit,
} from './lib.mjs';

const PACKAGED_EXE_NAMES = isWindows
  ? ['Inventaire-Douchette.exe', 'inventory-scan.exe']
  : ['Inventaire-Douchette', 'inventory-scan'];

export function resolveElectronTarget(projectRoot) {
  const devExecutable = path.join(
    projectRoot,
    'node_modules',
    'electron',
    'dist',
    isWindows ? 'electron.exe' : 'electron'
  );
  const devPathFile = path.join(projectRoot, 'node_modules', 'electron', 'path.txt');

  if (fs.existsSync(devExecutable) && fs.existsSync(devPathFile)) {
    return {
      kind: 'dev',
      label: 'Electron de développement (electron .)',
      command: devExecutable,
      args: ['.'],
      cwd: projectRoot,
      executable: devExecutable,
    };
  }

  const packagedRoots = [
    path.join(projectRoot, 'dist-electron', 'win-unpacked'),
    path.resolve(projectRoot, '..', 'Inventaire-Douchette-Portable'),
  ];

  for (const root of packagedRoots) {
    for (const name of PACKAGED_EXE_NAMES) {
      const executable = path.join(root, name);
      if (fs.existsSync(executable)) {
        return {
          kind: 'packaged',
          label: `Application empaquetée (${path.relative(projectRoot, executable)})`,
          command: executable,
          args: [],
          cwd: root,
          executable,
        };
      }
    }
  }

  return null;
}

export function launchElectronApp(target, options) {
  const { dataDir, frontendDir } = options;
  fs.mkdirSync(dataDir, { recursive: true });

  const env = {
    ...process.env,
    INVENTORY_DATA_DIR: dataDir,
    INVENTORY_FRONTEND_DIR: frontendDir,
    ELECTRON_ENABLE_LOGGING: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(target.command, target.args, {
    cwd: target.cwd,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout = (stdout + chunk.toString()).slice(-30_000);
  });
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-30_000);
  });

  return {
    target,
    child,
    dataDir,
    frontendDir,
    stdout: () => stdout,
    stderr: () => stderr,
    startupErrorFile: path.join(dataDir, 'startup-error.log'),
    readStartupError: () => {
      const file = path.join(dataDir, 'startup-error.log');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    },
  };
}

export async function shutdownElectronApp(instance, options = {}) {
  const { graceMs = 12_000 } = options;
  const { child } = instance;

  if (child.exitCode !== null || child.signalCode !== null) {
    return { requested: false, exited: true, forced: false, exitCode: child.exitCode };
  }

  const requested = await requestMainWindowClose(child.pid);
  const exited = await waitForExit(child, graceMs);
  let forced = false;

  if (!exited) {
    forced = true;
    await killTree(child.pid);
    await waitForExit(child, 5000);
  }

  return {
    requested,
    exited: child.exitCode !== null || child.signalCode !== null || exited,
    forced,
    exitCode: child.exitCode,
  };
}
