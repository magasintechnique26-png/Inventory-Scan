import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(projectRoot, 'dist-electron', 'win-unpacked');
const targetDir = path.resolve(projectRoot, '..', 'Inventaire-Douchette-Portable');

if (!fs.existsSync(sourceDir)) {
  console.error(`Source build introuvable : ${sourceDir}`);
  process.exit(1);
}

fs.mkdirSync(targetDir, { recursive: true });

function cpSyncWithRetry(src, dest, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.cpSync(src, dest, { recursive: true, force: true });
      return;
    } catch (err) {
      const transient = err && ['EPIPE', 'EBUSY', 'EPERM', 'EACCES'].includes(err.code);
      if (!transient || attempt === maxAttempts) {
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300 * attempt);
    }
  }
}

// Copie incrémentale : met à jour uniquement les fichiers générés par Electron/Vite
// sans jamais vider le dossier cible ni toucher à data/inventory.db ou aux fichiers externes.
for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
  if (entry.name === 'data') {
    continue;
  }
  const srcPath = path.join(sourceDir, entry.name);
  const destPath = path.join(targetDir, entry.name);
  cpSyncWithRetry(srcPath, destPath);
}

fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
console.log(`Sortie portable synchronisée dans ${targetDir} (data/inventory.db et fichiers externes préservés).`);
