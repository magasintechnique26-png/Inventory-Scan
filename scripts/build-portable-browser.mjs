import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(projectRoot, 'dist-backend', 'inventory-backend');
const distDir = path.join(projectRoot, 'dist');
const launcherPath = path.join(projectRoot, 'Lancer_Inventaire_Navigateur.bat');
const targetDir = path.resolve(projectRoot, '..', 'Inventaire-Douchette-Navigateur');

for (const required of [sourceDir, path.join(distDir, 'index.html'), launcherPath]) {
  if (!fs.existsSync(required)) {
    console.error(`Élément requis introuvable : ${required}`);
    process.exit(1);
  }
}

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

// Copie incrémentale : met à jour l'exécutable, son bundle PyInstaller et le build
// frontend sans jamais vider le dossier cible ni toucher à data/inventory.db.
fs.mkdirSync(targetDir, { recursive: true });

for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
  const srcPath = path.join(sourceDir, entry.name);
  const destPath = path.join(targetDir, entry.name);
  cpSyncWithRetry(srcPath, destPath);
}

cpSyncWithRetry(distDir, path.join(targetDir, 'dist'));
fs.copyFileSync(launcherPath, path.join(targetDir, 'Lancer_Inventaire_Navigateur.bat'));
fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });

console.log(`Version navigateur synchronisée dans ${targetDir} (data/inventory.db préservé).`);
