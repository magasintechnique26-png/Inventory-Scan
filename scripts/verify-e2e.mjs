#!/usr/bin/env node
/**
 * @fileoverview Vérification automatisée de bout en bout d'Inventory-Scan.
 *
 * Le script enchaîne :
 *  - la vérification TypeScript stricte et le build Vite ;
 *  - la suite pytest du backend FastAPI/SQLite ;
 *  - des contrôles statiques de l'architecture frontend (navigation, imports
 *    centralisés dans « Base de données », exports en icônes avec info-bulles,
 *    repli local) et des tests unitaires des utilitaires TypeScript ;
 *  - des tests live de l'API FastAPI sur une base SQLite temporaire isolée
 *    (/api/health, /api/summary, /api/scans POST/PATCH/DELETE, trame CODE@QTE,
 *    majuscules, arrondi à 4 décimales, clés étrangères, cascade, persistance) ;
 *  - des tests UI réels dans Edge/Chrome headless via CDP (navigation entre les
 *    6 vues, imports dans Base de données, exports en icônes, repli local) ;
 *  - le lancement de l'application Electron empaquetée, le contrôle du backend
 *    interne et son arrêt propre ;
 *  - la vérification que `src/` et les données réelles `data/` n'ont pas été
 *    modifiés.
 *
 * Usage :
 *   node scripts/verify-e2e.mjs [options]
 *
 * Options :
 *   --skip-build     Réutilise le build `dist/` existant (pas de tsc/build).
 *   --skip-browser   Ignore les tests navigateur headless.
 *   --skip-electron  Ignore le lancement de l'application Electron.
 *   --keep-temp      Conserve le dossier temporaire (données SQLite isolées).
 *   --report <path>  Chemin du rapport JSON (défaut : build/e2e-report.json).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  apiRequest,
  createCheckRunner,
  createTempDir,
  diffHashes,
  fileExists,
  findBackendForProcessTree,
  findFreePort,
  hashDirectory,
  httpRequest,
  isProcessAlive,
  isWindows,
  killTree,
  log,
  logStep,
  paint,
  projectRoot,
  readJsonResponse,
  readSource,
  removeTempDir,
  runCommand,
  tail,
  waitFor,
  waitForExit,
} from './e2e/lib.mjs';
import { findBrowserExecutable, launchBrowser } from './e2e/browser.mjs';
import {
  launchElectronApp,
  resolveElectronTarget,
  shutdownElectronApp,
} from './e2e/electron.mjs';

// --------------------------------------------------------------------------- //
// Options & constantes
// --------------------------------------------------------------------------- //

const rawArgs = process.argv.slice(2);
const hasFlag = (flag) => rawArgs.includes(flag);
const getOption = (name, fallback) => {
  const index = rawArgs.indexOf(name);
  if (index === -1) return fallback;
  return rawArgs[index + 1] ?? fallback;
};

const options = {
  skipBuild: hasFlag('--skip-build'),
  skipBrowser: hasFlag('--skip-browser'),
  skipElectron: hasFlag('--skip-electron'),
  keepTemp: hasFlag('--keep-temp'),
  reportPath: path.resolve(projectRoot, getOption('--report', 'build/e2e-report.json')),
};

// `npm` est un script `.cmd` sur Windows : Node 20+ refuse de le lancer
// directement (spawn EINVAL) et déconseille `shell: true` (avertissement
// DEP0190). On passe donc explicitement par `cmd.exe /d /s /c`.
function npmScriptInvocation(script) {
  if (isWindows) {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `npm run ${script}`],
    };
  }
  return { command: 'npm', args: ['run', script] };
}
const pythonCommand = path.join(
  projectRoot,
  '.venv',
  isWindows ? 'Scripts' : 'bin',
  isWindows ? 'python.exe' : 'python'
);
const pytestCommand = path.join(
  projectRoot,
  '.venv',
  isWindows ? 'Scripts' : 'bin',
  isWindows ? 'pytest.exe' : 'pytest'
);
const viteBin = path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const distDir = path.join(projectRoot, 'dist');
const realDataDir = path.join(projectRoot, 'data');
const srcDir = path.join(projectRoot, 'src');

const startedAt = Date.now();
const runner = createCheckRunner();
const commandWarnings = [];
const tempRoot = createTempDir('inventory-e2e-');
const apiDataDir = path.join(tempRoot, 'api-data');
const electronDataDir = path.join(tempRoot, 'electron-data');
const apiDbPath = path.join(apiDataDir, 'inventory.db');

let backend = null;
let preview = null;
let browser = null;
let browserLaunched = false;
let electronInstance = null;
let electronBackend = null;
let apiBaseUrl = '';
let firstEntryId = null;

let srcBefore = null;
let srcAfter = null;
let dataBefore = null;
let dataAfter = null;
let fatalError = null;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertStatus(response, expected, label) {
  assert(
    response.status === expected,
    `${label} : statut HTTP ${response.status} au lieu de ${expected}${
      response.text ? ` — ${response.text.slice(0, 300)}` : ''
    }`
  );
}

function approx(actual, expected, epsilon = 1e-9) {
  return typeof actual === 'number' && Math.abs(actual - expected) <= epsilon;
}

function assertApprox(actual, expected, label, epsilon = 1e-9) {
  assert(
    approx(actual, expected, epsilon),
    `${label} : valeur ${actual} au lieu de ${expected}`
  );
}

function collectWarnings(source, text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return;
  const lines = cleaned
    .split(/\r?\n/)
    .filter((line) => /warning|warn|deprecat|avertissement/i.test(line));
  if (lines.length > 0) {
    commandWarnings.push({
      source,
      lines: lines.slice(0, 12),
    });
  }
}

async function readJsonOrThrow(response, label) {
  assert(response.json !== null, `${label} : réponse JSON invalide — ${response.text}`);
  return response.json;
}

// --------------------------------------------------------------------------- //
// Processus backend FastAPI / Vite preview
// --------------------------------------------------------------------------- //

async function startBackendInstance(portToUse) {
  const port = portToUse ?? (await findFreePort());
  const child = spawn(
    pythonCommand,
    [
      '-m',
      'uvicorn',
      'backend.main:app',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--log-level',
      'warning',
    ],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        INVENTORY_HOST: '127.0.0.1',
        INVENTORY_PORT: String(port),
        INVENTORY_DATA_DIR: apiDataDir,
        INVENTORY_FRONTEND_DIR: distDir,
        PYTHONUNBUFFERED: '1',
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout = (stdout + chunk.toString()).slice(-40_000);
  });
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-40_000);
  });

  const instance = {
    child,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    stdout: () => stdout,
    stderr: () => stderr,
  };

  try {
    await waitFor(
      async () => {
        if (child.exitCode !== null) {
          throw new Error(
            `Le backend s'est arrêté (code=${child.exitCode}).\n${tail(stderr, 20)}`
          );
        }
        try {
          const response = await httpRequest(
            `${instance.baseUrl}/api/health`,
            { timeoutMs: 1200 }
          );
          return response.ok;
        } catch {
          return false;
        }
      },
      {
        timeoutMs: 30_000,
        intervalMs: 250,
        label: 'le démarrage du backend FastAPI',
      }
    );
  } catch (error) {
    await killTree(child.pid);
    throw new Error(`${error.message}\n${tail([stderr, stdout].join('\n'), 20)}`);
  }

  return instance;
}

async function stopBackendInstance(instance) {
  if (!instance) return;
  if (instance.child.exitCode === null) {
    await killTree(instance.child.pid);
  }
  await waitForExit(instance.child, 8000);
}

async function startPreviewServer(portToUse) {
  const attempts = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const port = portToUse ?? (await findFreePort());
    const child = spawn(
      process.execPath,
      [
        viteBin,
        'preview',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--strictPort',
        '--clearScreen',
        'false',
      ],
      {
        cwd: projectRoot,
        env: { ...process.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + chunk.toString()).slice(-20_000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-20_000);
    });

    const instance = {
      child,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      stdout: () => stdout,
      stderr: () => stderr,
    };

    try {
      await waitFor(
        async () => {
          if (child.exitCode !== null) {
            throw new Error(
              `Vite preview s’est arrêté (code=${child.exitCode}).\n${tail(
                [stderr, stdout].join('\n'),
                20
              )}`
            );
          }
          try {
            // Vite preview ne renvoie l’index SPA que pour `Accept: text/html`
            // (une requête JSON reçoit un 404).
            const response = await httpRequest(`${instance.baseUrl}/`, {
              timeoutMs: 1500,
              headers: { Accept: 'text/html' },
            });
            return response.ok;
          } catch {
            return false;
          }
        },
        {
          timeoutMs: 30_000,
          intervalMs: 300,
          label: `la disponibilité de ${instance.baseUrl}/`,
        }
      );
      const response = await httpRequest(`${instance.baseUrl}/`, {
        timeoutMs: 5000,
        headers: { Accept: 'text/html' },
      });
      const body = await response.text();
      assert(
        body.includes('id="root"'),
        'Le serveur Vite preview ne sert pas le build frontend (index.html sans #root).'
      );
      return instance;
    } catch (error) {
      await killTree(child.pid);
      await waitForExit(child, 5000);
      lastError = error;
      if (attempt < attempts) {
        log(
          paint(
            `  ↻ Vite preview injoignable (tentative ${attempt}/${attempts}), nouvel essai…`,
            'yellow'
          )
        );
      }
    }
  }

  throw new Error(
    `Vite preview n’a pas démarré après ${attempts} tentatives : ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

// --------------------------------------------------------------------------- //
// Base SQLite temporaire : jeu d'essai, clés étrangères, cascade
// --------------------------------------------------------------------------- //

function withDatabase(callback) {
  const db = new DatabaseSync(apiDbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    return callback(db);
  } finally {
    db.close();
  }
}

function seedApiDatabase() {
  const now = new Date().toISOString();
  withDatabase((db) => {
    const insertRef = db.prepare(`
      INSERT INTO stock_references
        (id, code_article, designation, emplacement_defaut, stock_theorique, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertRef.run('ref_e2e_api', 'ART-API', 'Article API', 'LOC-API', 10, now);
    insertRef.run('ref_e2e_direct', 'ART-DIRECT', 'Article direct', 'LOC-DIRECT', 0, now);

    const insertBarcode = db.prepare(`
      INSERT INTO product_barcodes
        (id, ref_id, code_article, barcode, quantite_colis, emplacement, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertBarcode.run(
      'bc_e2e_api',
      'ref_e2e_api',
      'ART-API',
      '3760000000020',
      6,
      null,
      now
    );
    insertBarcode.run(
      'bc_e2e_direct',
      'ref_e2e_direct',
      'ART-DIRECT',
      '3760000000021',
      2,
      null,
      now
    );
  });
}

function assertForeignKeysEnforced() {
  const now = new Date().toISOString();
  let error = null;
  try {
    withDatabase((db) => {
      db.prepare(`
        INSERT INTO product_barcodes
          (id, ref_id, code_article, barcode, quantite_colis, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('bc_e2e_orphan', 'ref_inexistant', 'GHOST', '000GHOST', 1, now);
    });
  } catch (caught) {
    error = caught;
  }
  assert(
    error instanceof Error,
    'La clé étrangère product_barcodes.ref_id → stock_references.id n’a pas rejeté une référence inexistante.'
  );
  assert(
    /FOREIGN KEY|constraint/i.test(error.message),
    `Erreur inattendue pour la clé étrangère : ${error.message}`
  );
}

function countCascadeRows(refId) {
  return withDatabase((db) => ({
    barcodes: db
      .prepare('SELECT COUNT(*) AS n FROM product_barcodes WHERE ref_id = ?')
      .get(refId).n,
    entries: db
      .prepare('SELECT COUNT(*) AS n FROM inventory_entries WHERE ref_id = ?')
      .get(refId).n,
  }));
}

// --------------------------------------------------------------------------- //
// Helpers de parcours UI
// --------------------------------------------------------------------------- //

async function navigateTo(label, expectedText) {
  const clicked = await browser.clickNav(label);
  assert(clicked, `Bouton de navigation « ${label} » introuvable.`);
  await browser.waitFor(
    `document.querySelector('main')?.innerText.includes(${JSON.stringify(expectedText)})`,
    {
      timeoutMs: 12_000,
      label: `la vue « ${label} » (texte attendu : ${expectedText})`,
    }
  );
}

async function collectExportButtons() {
  return browser.evaluate(`(() => {
    return [...document.querySelectorAll('main button[aria-label^="Exporter"]')].map((button) => ({
      label: button.getAttribute('aria-label') || '',
      title: button.getAttribute('title') || '',
      hasSvg: Boolean(button.querySelector('svg')),
      text: button.textContent.trim(),
      disabled: Boolean(button.disabled),
    }));
  })()`);
}

function assertIconExports(buttons, viewLabel) {
  assert(
    Array.isArray(buttons) && buttons.length >= 4,
    `${viewLabel} : ${buttons?.length ?? 0} bouton(s) d'export trouvé(s), 4 attendus au minimum.`
  );
  for (const button of buttons) {
    assert(button.title.trim(), `${viewLabel} : info-bulle (title) manquante pour « ${button.label} ».`);
    assert(
      button.label.trim(),
      `${viewLabel} : aria-label manquant sur un bouton d'export.`
    );
    assert(
      button.hasSvg,
      `${viewLabel} : le bouton « ${button.label} » n’est pas un bouton-icône (aucun <svg>).`
    );
    assert(
      button.text.trim() === '',
      `${viewLabel} : le bouton « ${button.label} » contient du texte visible (« ${button.text} ») au lieu d’être une icône seule.`
    );
  }
  return `${buttons.length} boutons-icônes avec title + aria-label`;
}

// --------------------------------------------------------------------------- //
// Programme principal
// --------------------------------------------------------------------------- //

async function main() {
  log(paint('══════════════════════════════════════════════════════════════', 'cyan'));
  log(paint('  Inventory-Scan · Vérification automatisée de bout en bout', 'bold'));
  log(paint('══════════════════════════════════════════════════════════════', 'cyan'));
  log(`  Projet     : ${projectRoot}`);
  log(`  Node       : ${process.version} (${process.platform}/${process.arch})`);
  log(`  Python     : ${path.relative(projectRoot, pythonCommand)}`);
  log(`  Temporaire : ${tempRoot}`);
  log(
    `  Options    : ${[
      options.skipBuild ? 'skip-build' : null,
      options.skipBrowser ? 'skip-browser' : null,
      options.skipElectron ? 'skip-electron' : null,
      options.keepTemp ? 'keep-temp' : null,
    ]
      .filter(Boolean)
      .join(', ') || 'aucune'}`
  );

  // 1. Empreintes initiales -------------------------------------------------
  logStep(1, 9, 'Empreintes de l’état initial');
  srcBefore = hashDirectory(srcDir);
  dataBefore = hashDirectory(realDataDir);
  log(
    `  src/  : ${srcBefore.fileCount} fichier(s) · SHA-256 ${srcBefore.hash.slice(0, 16)}…`
  );
  log(
    `  data/ : ${
      dataBefore.hash === 'absent'
        ? 'absent (aucune donnée réelle à préserver)'
        : `${dataBefore.fileCount} fichier(s) · SHA-256 ${dataBefore.hash.slice(0, 16)}…`
    }`
  );

  // 2. TypeScript & build ---------------------------------------------------
  logStep(2, 9, 'Frontend : TypeScript strict et build Vite');
  if (options.skipBuild) {
    runner.skip('check.tsc', 'Compilation TypeScript stricte (tsc --noEmit)', 'ignoré via --skip-build');
    runner.skip('check.build', 'Build Vite de production', 'ignoré via --skip-build');
  } else {
    await runner.run('check.tsc', 'Compilation TypeScript stricte (tsc --noEmit)', async () => {
      const invocation = npmScriptInvocation('lint');
      const result = await runCommand(invocation.command, invocation.args, {
        timeoutMs: 300_000,
      });
      collectWarnings('tsc', result.stderr);
      return `code ${result.code} · ${result.durationMs} ms`;
    });

    await runner.run('check.build', 'Build Vite de production', async () => {
      const invocation = npmScriptInvocation('build');
      const result = await runCommand(invocation.command, invocation.args, {
        timeoutMs: 300_000,
      });
      collectWarnings('vite build', `${result.stdout}\n${result.stderr}`);
      const warningLines = result.stdout
        .split(/\r?\n/)
        .filter((line) => /warning|\(!\)/i.test(line));
      return `${result.durationMs} ms${
        warningLines.length > 0 ? ` · ${warningLines.length} avertissement(s)` : ''
      }`;
    });
  }

  await runner.run('check.dist', 'Build frontend disponible (dist/index.html)', async () => {
    assert(fileExists('dist/index.html'), 'dist/index.html est absent.');
    const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    assert(html.includes('id="root"'), 'dist/index.html ne contient pas le point de montage #root.');
    const assets = fs.existsSync(path.join(distDir, 'assets'))
      ? fs.readdirSync(path.join(distDir, 'assets'))
      : [];
    assert(assets.length > 0, 'Aucun asset compilé dans dist/assets.');
    return `${assets.length} asset(s) · ${Math.round(
      fs.statSync(path.join(distDir, 'index.html')).size / 1024
    )} Ko`;
  });

  // 3. Tests backend pytest -------------------------------------------------
  logStep(3, 9, 'Backend : suite pytest FastAPI / SQLite');
  await runner.run('backend.pytest', 'Suite pytest backend (28 tests attendus)', async () => {
    assert(fs.existsSync(pytestCommand), `pytest introuvable : ${pytestCommand}`);
    const result = await runCommand(pytestCommand, ['-q'], {
      cwd: projectRoot,
      timeoutMs: 300_000,
    });
    collectWarnings('pytest', `${result.stdout}\n${result.stderr}`);
    const summaryLine =
      result.stdout
        .split(/\r?\n/)
        .reverse()
        .find((line) => /\d+ passed/.test(line)) ?? 'suite exécutée';
    return summaryLine.trim();
  });

  // 4. Contrôles statiques du frontend -------------------------------------
  logStep(4, 9, 'Frontend : architecture, imports, exports, repli local');

  await runner.run('frontend.structure', 'Navigation entre les 6 vues métier', async () => {
    const app = readSource('src/App.tsx');
    const labels = [
      'Tableau de bord',
      'Saisie Douchette',
      'Articles & Codes-Barres',
      'Écarts & Export',
      'Base de données',
      'Configuration',
    ];
    const views = ['dashboard', 'scanner', 'references', 'report', 'database', 'settings'];
    for (const label of labels) {
      assert(app.includes(`label: '${label}'`), `Entrée de navigation absente : « ${label} ».`);
    }
    for (const view of views) {
      assert(app.includes(`id: '${view}'`), `Identifiant de vue absent : « ${view} ».`);
    }
    for (const component of [
      'DashboardView',
      'ScannerWorkspace',
      'ReferencesView',
      'InventoryReportView',
      'DatabaseView',
      'SettingsView',
    ]) {
      assert(app.includes(component), `Composant non importé/utilisé : ${component}.`);
    }
    return `${labels.length} vues · ${labels.join(' · ')}`;
  });

  await runner.run('frontend.imports', 'Imports centralisés dans « Base de données »', async () => {
    const app = readSource('src/App.tsx');
    const databaseView = readSource('src/components/database/DatabaseView.tsx');
    const referencesView = readSource('src/components/references/ReferencesView.tsx');

    assert(
      databaseView.includes('Imports rapides Stock'),
      'Le bloc « Imports rapides Stock » est absent de DatabaseView.'
    );
    assert(databaseView.includes('ImportWizard'), 'ImportWizard n’est pas rendu par DatabaseView.');
    assert(
      databaseView.includes('Importer Stock') &&
        databaseView.includes('Importer Codes-Barres'),
      'Les boutons d’import Stock / Codes-Barres sont absents de DatabaseView.'
    );
    assert(
      !referencesView.includes('ImportModal') && !referencesView.includes('ImportWizard'),
      'ReferencesView référence encore une modale ou l’assistant d’import.'
    );
    assert(
      !referencesView.includes('Importer '),
      'ReferencesView contient encore un bouton « Importer ».'
    );
    assert(
      (app.match(/onOpenImportStock=/g) ?? []).length === 1,
      'Le callback d’import Stock doit être branché uniquement depuis Base de données.'
    );
    assert(
      app.includes("onNavigateToDatabase={() => setActiveView('database')}"),
      'Le lien du scanner vers Base de données est absent.'
    );
    return 'imports Stock/Code-Barres/JSON dans DatabaseView · aucun import dans ReferencesView';
  });

  await runner.run('frontend.exports', 'Exports en icônes avec info-bulles', async () => {
    const referencesView = readSource('src/components/references/ReferencesView.tsx');
    const reportView = readSource('src/components/report/InventoryReportView.tsx');

    assert(
      referencesView.includes('aria-label="Exports de la vue Articles & Codes-Barres"'),
      'Groupe d’exports absent dans ReferencesView.'
    );
    assert(
      reportView.includes('aria-label="Exports de la vue Écarts"'),
      'Groupe d’exports absent dans InventoryReportView.'
    );

    const countTitles = (source) => (source.match(/title=\{`Exporter/g) ?? []).length;
    const countAria = (source) => (source.match(/aria-label=\{`Exporter/g) ?? []).length;

    assert(countTitles(referencesView) >= 4, `ReferencesView : ${countTitles(referencesView)} info-bulles d’export, 4 attendues.`);
    assert(countAria(referencesView) >= 4, `ReferencesView : ${countAria(referencesView)} aria-label d’export, 4 attendus.`);
    assert(countTitles(reportView) >= 4, `InventoryReportView : ${countTitles(reportView)} info-bulles d’export, 4 attendues.`);
    assert(countAria(reportView) >= 4, `InventoryReportView : ${countAria(reportView)} aria-label d’export, 4 attendus.`);
    assert(
      referencesView.includes('flex-wrap') && reportView.includes('flex-wrap'),
      'Les groupes d’exports doivent revenir à la ligne (flex-wrap).'
    );
    return `References ${countTitles(referencesView)}/4 · Écarts ${countTitles(reportView)}/4`;
  });

  await runner.run('frontend.fallback', 'Repli local automatique si API coupée', async () => {
    const apiClient = readSource('src/services/apiClient.ts');
    const hook = readSource('src/hooks/useInventoryData.ts');

    for (const token of [
      'ApiUnreachableError',
      'isFileProtocolWithoutBase',
      'checkHealth',
      'getSummary',
      'listAllScans',
      'createScan',
      'updateScan',
      'deleteScan',
    ]) {
      assert(apiClient.includes(token), `apiClient.ts ne contient pas « ${token} ».`);
    }
    for (const token of [
      'markLocalFallback',
      'syncWithBackend',
      'recordScanEntry',
      'updateScanQuantity',
      'deleteScanEntry',
      'clearAllScans',
    ]) {
      assert(hook.includes(token), `useInventoryData.ts ne contient pas « ${token} ».`);
    }
    assert(hook.includes("mode: 'local'"), 'Le mode local du hook est absent.');
    assert(
      apiClient.includes("window.location.protocol === 'file:'"),
      'La détection du mode fichier local (file://) est absente.'
    );
    return 'API → repli localStorage (file://, timeout, réseau, 5xx)';
  });

  await runner.run('frontend.utils', 'Utilitaires TS : CODE@QTE, majuscules, arrondi 4 décimales', async () => {
    const codeUtils = await import(
      `${pathToFileURL(path.join(projectRoot, 'src/utils/codeUtils.ts')).href}?e2e=${Date.now()}`
    );
    const hybridSearch = await import(
      `${pathToFileURL(path.join(projectRoot, 'src/utils/hybridSearch.ts')).href}?e2e=${Date.now()}`
    );

    assert(codeUtils.normalizeCode('  ab-12  ') === 'AB-12', 'normalizeCode ne passe pas en majuscules.');
    assert(codeUtils.roundQty(0.1 + 0.2) === 0.3, 'roundQty(0.1 + 0.2) ≠ 0.3.');
    assert(codeUtils.roundQty(2.34567) === 2.3457, 'roundQty(2.34567) ≠ 2.3457.');

    const trame = codeUtils.parseScanTrame(' 3760123450011@2,5 ');
    assert(trame.code === '3760123450011', 'parseScanTrame ne normalise pas le code.');
    assert(trame.explicitQty === 2.5, 'parseScanTrame ne lit pas la quantité à virgule.');
    assert(trame.invalidQtyError === null, 'parseScanTrame signale une erreur sur une trame valide.');

    for (const invalid of ['ART@0', 'ART@abc', 'ART@', '@3']) {
      assert(
        codeUtils.parseScanTrame(invalid).invalidQtyError,
        `parseScanTrame devrait rejeter la trame « ${invalid} ».`
      );
    }

    assert(
      hybridSearch.normalizeSearchText('Désignation Écarts') === 'designation ecarts',
      'normalizeSearchText ne supprime pas les accents.'
    );
    const fields = hybridSearch.buildSearchableFields({
      barcode: '3760123450011',
      code_article: 'ART-1',
      designation: 'Vis M6 inox',
      emplacement: 'LOC-1',
    });
    const catalog = [
      {
        id: 'ART-1',
        searchFields: hybridSearch.buildSearchableFields({
          barcode: '3760123450011',
          code_article: 'ART-1',
          designation: 'Vis M6 inox',
          emplacement: 'LOC-1',
        }),
      },
      {
        id: 'ART-2',
        searchFields: hybridSearch.buildSearchableFields({
          barcode: '3760123450028',
          code_article: 'ART-2',
          designation: 'Vis M8 acier',
          emplacement: 'LOC-2',
        }),
      },
      {
        id: 'ECR-9',
        searchFields: hybridSearch.buildSearchableFields({
          barcode: '9990001112223',
          code_article: 'ECR-9',
          designation: 'Écrou freiné',
          emplacement: 'ZONE-B',
        }),
      },
    ];
    const results = hybridSearch.runHybridSearch(catalog, 'vis m6');
    assert(results.length === 1, 'runHybridSearch ne retrouve pas l’article par désignation.');
    assert(results[0].id === 'ART-1', 'runHybridSearch classe mal la désignation exacte.');

    const exactBarcode = hybridSearch.runHybridSearchScored(catalog, '3760123450011');
    assert(
      exactBarcode.length === 1 && exactBarcode[0].item.id === 'ART-1',
      'runHybridSearchScored ne priorise pas le code-barres exact.'
    );
    assert(
      exactBarcode[0].isTopMatch && exactBarcode[0].score >= 9000,
      'runHybridSearchScored ne marque pas le code-barres exact comme pertinent.'
    );

    const typo = hybridSearch.runHybridSearchScored(catalog, 'vis m8 aciar');
    assert(
      typo.length === 1 && typo[0].item.id === 'ART-2',
      'runHybridSearchScored ne tolère pas la faute de frappe « aciar ».'
    );

    const accents = hybridSearch.runHybridSearchScored(catalog, 'ecrou');
    assert(
      accents.length === 1 && accents[0].item.id === 'ECR-9',
      'runHybridSearchScored ne recherche pas sans accents.'
    );

    assert(
      hybridSearch.runHybridSearchScored(catalog, 'v').length === 0,
      'runHybridSearchScored retourne des résultats sur une lettre isolée.'
    );
    assert(
      hybridSearch.runHybridSearchScored(catalog, 'xyz').length === 0,
      'runHybridSearchScored retourne des correspondances hors sujet.'
    );

    const manyPrefix = Array.from({ length: 10 }, (_, i) => ({
      id: `ART-${i + 1}`,
      searchFields: hybridSearch.buildSearchableFields({
        code_article: `ART-${i + 1}`,
        designation: `Article ${i + 1}`,
        emplacement: 'LOC-1',
      }),
    }));
    const prefixResults = hybridSearch.runHybridSearchScored(manyPrefix, 'art');
    assert(prefixResults.length === 10, 'runHybridSearchScored ne retrouve pas un préfixe de code.');
    assert(
      prefixResults.filter((entry) => entry.isTopMatch).length <= 3,
      'runHybridSearchScored marque trop de correspondances de préfixe comme pertinentes.'
    );
    return `${codeUtils.roundQty(2.34567)} · trame 2,5 · recherche hybride (exact, floue, préfixe) OK`;
  });

  // 5. API live sur SQLite temporaire --------------------------------------
  logStep(5, 9, 'API live : FastAPI + SQLite isolé (trame, arrondi, FK, persistance)');

  await runner.run('api.start', 'Démarrage backend FastAPI isolé', async () => {
    assert(fs.existsSync(pythonCommand), `Python du venv introuvable : ${pythonCommand}`);
    fs.mkdirSync(apiDataDir, { recursive: true });
    backend = await startBackendInstance();
    apiBaseUrl = backend.baseUrl;
    return `${apiBaseUrl} · data=${apiDataDir}`;
  });

  if (backend) {
    await runner.run('api.health', 'GET /api/health (SQLite + frontend)', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/health');
      assertStatus(response, 200, '/api/health');
      const body = await readJsonOrThrow(response, '/api/health');
      assert(body.status === 'ok', `/api/health status=${body.status}`);
      assert(
        path.resolve(body.db_path) === path.resolve(apiDbPath),
        `La base utilisée n’est pas isolée : ${body.db_path}`
      );
      assert(body.frontend_available === true, 'frontend_available=false.');
      assert(typeof body.timestamp === 'string' && body.timestamp, 'timestamp absent.');
      return `db isolé · frontend=oui · ${body.timestamp}`;
    });

    await runner.run('api.summary.empty', 'GET /api/summary (base vide)', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/summary');
      assertStatus(response, 200, '/api/summary');
      const body = await readJsonOrThrow(response, '/api/summary');
      for (const key of [
        'stock_references_count',
        'product_barcodes_count',
        'inventory_entries_count',
        'total_stock_theorique',
        'total_quantite_comptee',
        'references_counted_count',
        'distinct_locations_count',
      ]) {
        assert(body[key] === 0, `${key}=${body[key]} au lieu de 0.`);
      }
      assert(body.last_scan_at === null, 'last_scan_at devrait être null.');
      return 'compteurs à zéro';
    });

    await runner.run('api.db.fk', 'SQLite : clés étrangères actives', async () => {
      seedApiDatabase();
      assertForeignKeysEnforced();
      return '2 références + 2 codes-barres · FK orpheline rejetée';
    });

    await runner.run('api.scan.post.trame', 'POST /api/scans · trame CODE@QTE, majuscules, arrondi', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: ' 3760000000020@2.34567 ' },
      });
      assertStatus(response, 201, 'POST trame');
      const body = await readJsonOrThrow(response, 'POST trame');
      firstEntryId = body.id;
      assert(body.id.startsWith('ent_'), `id inattendu : ${body.id}`);
      assert(body.code_article === 'ART-API', `code_article=${body.code_article}`);
      assert(body.barcode_scanned === '3760000000020', `barcode=${body.barcode_scanned}`);
      assert(body.emplacement === 'LOC-API', `emplacement=${body.emplacement}`);
      assertApprox(body.quantite, 2.3457, 'arrondi 4 décimales');
      return `${body.quantite} · ${body.code_article} · ${body.emplacement}`;
    });

    await runner.run('api.scan.post.pack', 'POST /api/scans · quantité colis par défaut', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: '3760000000020' },
      });
      assertStatus(response, 201, 'POST colis');
      const body = await readJsonOrThrow(response, 'POST colis');
      assertApprox(body.quantite, 6, 'quantité colis');
      return `quantité colis = ${body.quantite}`;
    });

    await runner.run('api.scan.post.comma', 'POST /api/scans · décimale à virgule', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: '3760000000020@2,5' },
      });
      assertStatus(response, 201, 'POST virgule');
      const body = await readJsonOrThrow(response, 'POST virgule');
      assertApprox(body.quantite, 2.5, 'quantité 2,5');
      return '2,5 accepté';
    });

    await runner.run('api.scan.post.article', 'POST /api/scans · code article direct en minuscules', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: ' art-direct ' },
      });
      assertStatus(response, 201, 'POST article');
      const body = await readJsonOrThrow(response, 'POST article');
      assert(body.code_article === 'ART-DIRECT', `code_article=${body.code_article}`);
      assert(body.barcode_scanned === 'ART-DIRECT', `barcode=${body.barcode_scanned}`);
      assert(body.emplacement === 'LOC-DIRECT', `emplacement=${body.emplacement}`);
      assertApprox(body.quantite, 1, 'quantité par défaut');
      return 'ART-DIRECT · 1 · LOC-DIRECT';
    });

    await runner.run('api.scan.post.override', 'POST /api/scans · quantité explicite prioritaire', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: '3760000000020@3', quantite: 9 },
      });
      assertStatus(response, 201, 'POST override');
      const body = await readJsonOrThrow(response, 'POST override');
      assertApprox(body.quantite, 9, 'quantité explicite');
      return '9 > 3 de la trame';
    });

    await runner.run('api.scan.patch', 'PATCH /api/scans/{id} · quantité + emplacement', async () => {
      assert(firstEntryId, 'ID de la première saisie indisponible.');
      const response = await apiRequest(
        apiBaseUrl,
        `/api/scans/${encodeURIComponent(firstEntryId)}`,
        {
          method: 'PATCH',
          body: { quantite: 8.12346, emplacement: ' loc-patch ' },
        }
      );
      assertStatus(response, 200, 'PATCH');
      const body = await readJsonOrThrow(response, 'PATCH');
      assertApprox(body.quantite, 8.1235, 'arrondi PATCH');
      assert(body.emplacement === 'LOC-PATCH', `emplacement=${body.emplacement}`);

      const partial = await apiRequest(
        apiBaseUrl,
        `/api/scans/${encodeURIComponent(firstEntryId)}`,
        { method: 'PATCH', body: { emplacement: 'loc-only' } }
      );
      assertStatus(partial, 200, 'PATCH partiel');
      const partialBody = await readJsonOrThrow(partial, 'PATCH partiel');
      assertApprox(partialBody.quantite, 8.1235, 'quantité conservée');
      assert(partialBody.emplacement === 'LOC-ONLY', `emplacement=${partialBody.emplacement}`);
      return '8.1235 · LOC-PATCH puis LOC-ONLY';
    });

    await runner.run('api.scan.validation', 'POST/PATCH · validations 404/422', async () => {
      const unknown = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: 'CODE-INCONNU@2' },
      });
      assertStatus(unknown, 404, 'code inconnu');

      for (const code of ['3760000000020@abc', '3760000000020@0', '3760000000020@', '@3', '3760000000020@0.00004']) {
        const response = await apiRequest(apiBaseUrl, '/api/scans', {
          method: 'POST',
          body: { code },
        });
        assertStatus(response, 422, `trame invalide ${code}`);
      }

      const noTarget = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: {},
      });
      assertStatus(noTarget, 422, 'POST sans cible');

      assert(firstEntryId, 'ID de la première saisie indisponible.');
      const zero = await apiRequest(apiBaseUrl, `/api/scans/${encodeURIComponent(firstEntryId)}`, {
        method: 'PATCH',
        body: { quantite: 0 },
      });
      assertStatus(zero, 422, 'PATCH quantité 0');

      const emptyLocation = await apiRequest(
        apiBaseUrl,
        `/api/scans/${encodeURIComponent(firstEntryId)}`,
        { method: 'PATCH', body: { emplacement: '' } }
      );
      assertStatus(emptyLocation, 422, 'PATCH emplacement vide');

      const missing = await apiRequest(apiBaseUrl, '/api/scans/ent_inexistant', {
        method: 'PATCH',
        body: { quantite: 2 },
      });
      assertStatus(missing, 404, 'PATCH introuvable');

      const deleteMissing = await apiRequest(apiBaseUrl, '/api/scans/ent_inexistant', {
        method: 'DELETE',
      });
      assertStatus(deleteMissing, 404, 'DELETE introuvable');
      return '404 inconnu · 422 trame/quantité/emplacement · 404 PATCH/DELETE';
    });

    await runner.run('api.scan.list', 'GET /api/scans · filtres et pagination', async () => {
      const all = await apiRequest(apiBaseUrl, '/api/scans?limit=100');
      assertStatus(all, 200, 'GET scans');
      const allRows = await readJsonOrThrow(all, 'GET scans');
      assert(allRows.length === 5, `${allRows.length} saisies au lieu de 5.`);

      const byArticle = await apiRequest(
        apiBaseUrl,
        '/api/scans?code_article=art-api'
      );
      const articleRows = await readJsonOrThrow(byArticle, 'filtre article');
      assert(articleRows.length === 4, `filtre article : ${articleRows.length} au lieu de 4.`);

      const byLocation = await apiRequest(
        apiBaseUrl,
        '/api/scans?emplacement=loc-only'
      );
      const locationRows = await readJsonOrThrow(byLocation, 'filtre emplacement');
      assert(locationRows.length === 1, `filtre emplacement : ${locationRows.length} au lieu de 1.`);
      assert(locationRows[0].emplacement === 'LOC-ONLY', 'Emplacement non normalisé.');

      const invalidLimit = await apiRequest(apiBaseUrl, '/api/scans?limit=0');
      assertStatus(invalidLimit, 422, 'limit=0');

      const page = await apiRequest(apiBaseUrl, '/api/scans?limit=2&offset=1');
      const pageRows = await readJsonOrThrow(page, 'pagination');
      assert(pageRows.length === 2, `pagination : ${pageRows.length} lignes au lieu de 2.`);
      return `${allRows.length} saisies · filtres insensibles à la casse`;
    });

    await runner.run('api.scan.delete', 'DELETE /api/scans/{id}', async () => {
      assert(firstEntryId, 'ID de la première saisie indisponible.');
      const deleted = await apiRequest(
        apiBaseUrl,
        `/api/scans/${encodeURIComponent(firstEntryId)}`,
        { method: 'DELETE' }
      );
      assertStatus(deleted, 200, 'DELETE');
      const body = await readJsonOrThrow(deleted, 'DELETE');
      assert(body.ok === true && body.deleted_id === firstEntryId, 'Réponse DELETE invalide.');

      const list = await apiRequest(apiBaseUrl, '/api/scans?limit=100');
      const rows = await readJsonOrThrow(list, 'liste après DELETE');
      assert(!rows.some((row) => row.id === firstEntryId), 'La saisie supprimée est encore listée.');

      const again = await apiRequest(
        apiBaseUrl,
        `/api/scans/${encodeURIComponent(firstEntryId)}`,
        { method: 'DELETE' }
      );
      assertStatus(again, 404, 'second DELETE');
      return 'suppression idempotente (404 au second appel)';
    });

    await runner.run('api.summary.aggregates', 'GET /api/summary · agrégats cohérents', async () => {
      const response = await apiRequest(apiBaseUrl, '/api/summary');
      assertStatus(response, 200, '/api/summary agrégé');
      const body = await readJsonOrThrow(response, '/api/summary agrégé');
      const list = await apiRequest(apiBaseUrl, '/api/scans?limit=1000');
      const rows = await readJsonOrThrow(list, 'liste agrégats');

      assert(body.stock_references_count === 2, `stock_references_count=${body.stock_references_count}`);
      assert(body.product_barcodes_count === 2, `product_barcodes_count=${body.product_barcodes_count}`);
      assert(body.inventory_entries_count === rows.length, 'inventory_entries_count incohérent.');
      assertApprox(body.total_stock_theorique, 10, 'total_stock_theorique');
      const expectedQty = rows.reduce((sum, row) => sum + row.quantite, 0);
      assertApprox(body.total_quantite_comptee, expectedQty, 'total_quantite_comptee');
      assert(body.references_counted_count === 2, `references_counted_count=${body.references_counted_count}`);
      assert(body.distinct_locations_count === 2, `distinct_locations_count=${body.distinct_locations_count}`);
      assert(typeof body.last_scan_at === 'string' && body.last_scan_at, 'last_scan_at absent.');
      return `${rows.length} saisies · ${body.total_quantite_comptee} unités · ${body.distinct_locations_count} emplacements`;
    });

    await runner.run('api.persistence', 'Persistance SQLite après redémarrage du backend', async () => {
      const before = await apiRequest(apiBaseUrl, '/api/scans?limit=1000');
      const beforeRows = await readJsonOrThrow(before, 'saisies avant redémarrage');
      const beforeIds = beforeRows.map((row) => row.id).sort();

      await stopBackendInstance(backend);
      backend = null;
      backend = await startBackendInstance();
      apiBaseUrl = backend.baseUrl;

      const health = await apiRequest(apiBaseUrl, '/api/health');
      const healthBody = await readJsonOrThrow(health, '/api/health après redémarrage');
      assert(
        path.resolve(healthBody.db_path) === path.resolve(apiDbPath),
        'Le redémarrage n’utilise pas le même fichier SQLite.'
      );

      const after = await apiRequest(apiBaseUrl, '/api/scans?limit=1000');
      const afterRows = await readJsonOrThrow(after, 'saisies après redémarrage');
      const afterIds = afterRows.map((row) => row.id).sort();
      assert(
        JSON.stringify(beforeIds) === JSON.stringify(afterIds),
        `Persistance incohérente : ${beforeIds.length} avant, ${afterIds.length} après.`
      );
      return `${afterIds.length} saisies rechargées depuis ${path.basename(apiDbPath)}`;
    });

    await runner.run('api.cascade', 'Suppression en cascade (clés étrangères)', async () => {
      const now = new Date().toISOString();
      withDatabase((db) => {
        db.prepare(`
          INSERT INTO stock_references
            (id, code_article, designation, emplacement_defaut, stock_theorique, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run('ref_e2e_cascade', 'ART-CASCADE', 'Article cascade', 'LOC-CASCADE', 3, now);
        db.prepare(`
          INSERT INTO product_barcodes
            (id, ref_id, code_article, barcode, quantite_colis, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run('bc_e2e_cascade', 'ref_e2e_cascade', 'ART-CASCADE', '000CASCADE', 2, now);
      });

      const scan = await apiRequest(apiBaseUrl, '/api/scans', {
        method: 'POST',
        body: { code: '000CASCADE@2' },
      });
      assertStatus(scan, 201, 'POST cascade');
      const scanBody = await readJsonOrThrow(scan, 'POST cascade');
      assert(scanBody.ref_id === 'ref_e2e_cascade', `ref_id=${scanBody.ref_id}`);

      withDatabase((db) => {
        db.prepare('DELETE FROM stock_references WHERE id = ?').run('ref_e2e_cascade');
      });

      const counts = countCascadeRows('ref_e2e_cascade');
      assert(counts.barcodes === 0, `${counts.barcodes} code(s)-barres orphelin(s).`);
      assert(counts.entries === 0, `${counts.entries} saisie(s) orpheline(s).`);

      const list = await apiRequest(apiBaseUrl, '/api/scans?limit=1000');
      const rows = await readJsonOrThrow(list, 'liste après cascade');
      assert(
        !rows.some((row) => row.id === scanBody.id),
        'La saisie liée à la référence supprimée est encore présente.'
      );
      return 'code-barres + saisie supprimés en cascade';
    });
  } else {
    runner.skip('api.live', 'API live FastAPI / SQLite', 'backend non démarré');
  }

  // 6. Tests UI réels (Edge/Chrome headless + CDP) -------------------------
  logStep(6, 9, 'Interface React : navigateur headless, navigation, imports, exports, repli');

  const browserExecutable = findBrowserExecutable();
  if (options.skipBrowser) {
    runner.skip('ui.browser', 'Tests UI navigateur headless', 'ignoré via --skip-browser');
  } else if (!backend) {
    runner.skip('ui.browser', 'Tests UI navigateur headless', 'backend indisponible');
  } else if (!browserExecutable) {
    runner.skip('ui.browser', 'Tests UI navigateur headless', 'Edge/Chrome introuvable');
  } else {
    await runner.run('ui.preview', 'Serveur Vite preview (repli local)', async () => {
      preview = await startPreviewServer();
      return `${preview.baseUrl} (dist/)`;
    });

    if (preview) {
      await runner.run('ui.browser.start', 'Ouverture Edge/Chrome headless', async () => {
        browser = await launchBrowser({
          startUrl: `${apiBaseUrl}/`,
          userDataDir: path.join(tempRoot, 'browser-profile'),
          executablePath: browserExecutable,
        });
        browserLaunched = true;
        return `${path.basename(browser.executable)} · CDP ${browser.debugPort}`;
      });
    } else {
      runner.skip('ui.browser.start', 'Ouverture Edge/Chrome headless', 'preview indisponible');
    }

    if (browserLaunched) {
      await runner.run('ui.boot', 'Chargement de l’application et barre de navigation', async () => {
        await browser.waitFor(
          'Boolean(document.querySelector(\'nav[aria-label="Navigation principale"]\'))',
          { timeoutMs: 25_000, label: 'le montage de l’application React' }
        );
        const info = await browser.evaluate(`(() => {
          const nav = document.querySelector('nav[aria-label="Navigation principale"]');
          return {
            title: document.title,
            labels: nav ? [...nav.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
          };
        })()`);
        assert(/Inventory-Scan|Inventaire/i.test(info.title), `Titre inattendu : ${info.title}`);
        assert(info.labels.length === 6, `${info.labels.length} entrées de navigation au lieu de 6.`);
        return `${info.title} · ${info.labels.join(' · ')}`;
      });

      await runner.run('ui.api.connected', 'Connexion API détectée par l’interface', async () => {
        await browser.waitFor(
          `[...document.querySelectorAll('button')].some(
            (button) => (button.getAttribute('aria-label') || '').includes('Connecté API FastAPI')
          )`,
          { timeoutMs: 20_000, label: 'le statut « Connecté API FastAPI »' }
        );
        const label = await browser.evaluate(`(() => {
          const button = [...document.querySelectorAll('button')].find(
            (candidate) => (candidate.getAttribute('aria-label') || '').startsWith('Statut')
          );
          return button ? button.getAttribute('aria-label') : '';
        })()`);
        return label;
      });

      await runner.run('ui.nav.dashboard', 'Navigation · Tableau de bord', async () => {
        await navigateTo('Tableau de bord', 'Tableau de bord');
        return 'Tableau de bord affiché';
      });

      await runner.run('ui.nav.scanner', 'Navigation · Saisie Douchette', async () => {
        await navigateTo('Saisie Douchette', 'Saisie rapide par douchette');
        const placeholder = await browser.evaluate(`(() => {
          const input = document.querySelector('input[placeholder="Scanner un code-barre ou saisir Code Article..."]');
          return Boolean(input);
        })()`);
        assert(placeholder, 'Le champ de scan douchette est absent.');
        return 'Champ de scan + focus OK';
      });

      await runner.run('ui.nav.references', 'Navigation · Articles & Codes-Barres', async () => {
        await navigateTo('Articles & Codes-Barres', 'Liste complète des codes-barres');
        return 'Référentiel affiché';
      });

      await runner.run('ui.nav.report', 'Navigation · Écarts & Export', async () => {
        await navigateTo('Écarts & Export', 'Rapprochement Stock Théorique vs Compté');
        return 'Rapprochement affiché';
      });

      await runner.run('ui.nav.database', 'Navigation · Base de données', async () => {
        await navigateTo('Base de données', 'Console Base de données');
        return 'Console Base de données affichée';
      });

      await runner.run('ui.nav.settings', 'Navigation · Configuration', async () => {
        await navigateTo('Configuration', 'Apparence & Thèmes');
        return 'Configuration affichée';
      });

      await runner.run('ui.imports.database', 'Imports présents dans Base de données', async () => {
        await navigateTo('Base de données', 'Console Base de données');
        const info = await browser.evaluate(`(() => {
          const text = document.body.innerText;
          const buttons = [...document.querySelectorAll('main button')].map((b) => b.textContent.trim());
          return {
            quick: text.includes('Imports rapides Stock'),
            stock: buttons.includes('Importer Stock'),
            barcodes: buttons.includes('Importer Codes-Barres'),
            wizard: text.includes('Assistant d’importation'),
          };
        })()`);
        assert(info.quick, 'Bloc « Imports rapides Stock » absent.');
        assert(info.stock, 'Bouton « Importer Stock » absent.');
        assert(info.barcodes, 'Bouton « Importer Codes-Barres » absent.');
        assert(info.wizard, 'Assistant d’importation absent.');
        return 'imports rapides + assistant 3 étapes';
      });

      await runner.run('ui.imports.references.absent', 'Aucun import dans Articles & Codes-Barres', async () => {
        await navigateTo('Articles & Codes-Barres', 'Liste complète des codes-barres');
        const offending = await browser.evaluate(`(() => {
          return [...document.querySelectorAll('main button, main a')]
            .map((element) => element.textContent.trim())
            .filter((text) => /\\bimporter\\b/i.test(text) || /\\bimport\\b/i.test(text));
        })()`);
        assert(
          offending.length === 0,
          `Bouton(s)/lien(s) d’import encore présents dans ReferencesView : ${offending.join(', ')}`
        );
        const hint = await browser.evaluate(
          `document.body.innerText.includes('Base de données')`
        );
        assert(hint, 'Le renvoi vers Base de données est absent.');
        return '0 bouton d’import · renvoi vers Base de données';
      });

      await runner.run('ui.exports.references', 'Exports en icônes + info-bulles (Articles)', async () => {
        await navigateTo('Articles & Codes-Barres', 'Liste complète des codes-barres');
        return assertIconExports(await collectExportButtons(), 'Articles & Codes-Barres');
      });

      await runner.run('ui.exports.report', 'Exports en icônes + info-bulles (Écarts)', async () => {
        await navigateTo('Écarts & Export', 'Rapprochement Stock Théorique vs Compté');
        return assertIconExports(await collectExportButtons(), 'Écarts & Export');
      });

      await runner.run('ui.fallback.local', 'Repli local si API coupée (Vite preview)', async () => {
        await browser.navigate(`${preview.baseUrl}/`);
        await browser.waitFor(
          'Boolean(document.querySelector(\'nav[aria-label="Navigation principale"]\'))',
          { timeoutMs: 20_000, label: 'le rechargement de l’application sans backend' }
        );
        await browser.waitFor(
          `[...document.querySelectorAll('button')].some(
            (button) => (button.getAttribute('aria-label') || '').includes('Mode local')
          )`,
          { timeoutMs: 20_000, label: 'le statut « Mode local »' }
        );
        const info = await browser.evaluate(`(() => {
          const button = [...document.querySelectorAll('button')].find(
            (candidate) => (candidate.getAttribute('aria-label') || '').startsWith('Statut')
          );
          return {
            label: button ? button.getAttribute('aria-label') : '',
            visible: document.body.innerText.includes('Mode local'),
          };
        })()`);
        assert(info.visible, 'Le libellé « Mode local » n’est pas visible.');
        return `repli actif · ${info.label}`;
      });
    }
  }

  // 7. Lancement de l'application Electron ---------------------------------
  logStep(7, 9, 'Application Electron : lancement, backend interne, arrêt propre');

  if (options.skipElectron) {
    runner.skip('app.launch', 'Lancement application Electron', 'ignoré via --skip-electron');
  } else {
    const target = resolveElectronTarget(projectRoot);
    if (!target) {
      runner.skip(
        'app.launch',
        'Lancement application Electron',
        'aucun binaire Electron ni application empaquetée trouvé'
      );
    } else {
      const launchCheck = await runner.run(
        'app.launch',
        `Lancement ${target.label}`,
        async () => {
          electronInstance = launchElectronApp(target, {
            dataDir: electronDataDir,
            frontendDir: distDir,
          });

          const startupError = electronInstance.readStartupError();
          assert(
            !startupError,
            `startup-error.log présent : ${tail(startupError, 20)}`
          );

          electronBackend = await findBackendForProcessTree(
            electronInstance.child.pid,
            { timeoutMs: 30_000, intervalMs: 800 }
          );

          assert(
            electronInstance.child.exitCode === null,
            `Le processus Electron s’est arrêté (code=${electronInstance.child.exitCode}).`
          );
          assert(
            !electronInstance.readStartupError(),
            `startup-error.log présent : ${tail(electronInstance.readStartupError(), 20)}`
          );
          return `PID ${electronInstance.child.pid} · backend port ${electronBackend.port}`;
        }
      );

      if (launchCheck.status === 'PASS') {
        await runner.run('app.backend.health', 'Backend interne de l’application', async () => {
          const health = electronBackend.health;
          assert(health.status === 'ok', `/api/health status=${health.status}`);
          assert(
            path.resolve(health.data_dir) === path.resolve(electronDataDir),
            `Le backend n’utilise pas le dossier temporaire : ${health.data_dir}`
          );
          assert(health.frontend_available === true, 'frontend_available=false.');
          return `db=${path.basename(health.db_path)} · frontend=oui`;
        });

        await runner.run('app.shutdown', 'Arrêt propre et absence de processus orphelin', async () => {
          const result = await shutdownElectronApp(electronInstance, { graceMs: 12_000 });
          assert(
            result.requested,
            'La demande de fermeture WM_CLOSE n’a pas pu être envoyée.'
          );
          assert(
            result.exited,
            `L’application ne s’est pas arrêtée dans le délai imparti${
              result.forced ? ' (arrêt forcé)' : ''
            }.`
          );
          assert(
            !result.forced,
            'L’application a dû être tuée de force : l’arrêt n’est pas propre.'
          );
          await waitFor(
            async () => {
              try {
                const response = await httpRequest(
                  `http://127.0.0.1:${electronBackend.port}/api/health`,
                  { timeoutMs: 1200 }
                );
                return !response.ok;
              } catch {
                return true;
              }
            },
            {
              timeoutMs: 12_000,
              intervalMs: 300,
              label: 'l’arrêt du backend interne',
            }
          );
          assert(
            !isProcessAlive(electronInstance.child.pid),
            'Le processus principal Electron est encore vivant.'
          );
          await waitFor(
            () => electronBackend.pids.every((pid) => !isProcessAlive(pid)),
            {
              timeoutMs: 8000,
              intervalMs: 250,
              label: 'la fin de tous les processus Electron',
            }
          );
          const lingering = electronBackend.pids.filter((pid) => isProcessAlive(pid));
          assert(
            lingering.length === 0,
            `Processus enfants encore vivants : ${lingering.join(', ')}`
          );
          return `WM_CLOSE · backend arrêté · ${electronBackend.pids.length} processus terminés`;
        });
      }
    }
  }

  // 8. Intégrité ------------------------------------------------------------
  logStep(8, 9, 'Intégrité : src/ et données réelles data/');

  srcAfter = hashDirectory(srcDir);
  dataAfter = hashDirectory(realDataDir);

  await runner.run('integrity.src', 'src/ inchangé pendant la vérification', async () => {
    const diff = diffHashes(srcBefore, srcAfter);
    assert(
      diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0,
      `Altérations détectées : ${JSON.stringify(diff)}`
    );
    return `${srcAfter.fileCount} fichiers · SHA-256 ${srcAfter.hash.slice(0, 16)}…`;
  });

  await runner.run('integrity.data', 'Données réelles data/ non modifiées', async () => {
    assert(
      dataBefore.hash === dataAfter.hash,
      `Le dossier data/ a été modifié (${dataBefore.hash} → ${dataAfter.hash}).`
    );
    return dataAfter.hash === 'absent'
      ? 'data/ absent avant et après (base temporaire uniquement)'
      : `${dataAfter.fileCount} fichier(s) · SHA-256 ${dataAfter.hash.slice(0, 16)}…`;
  });
}

// --------------------------------------------------------------------------- //
// Exécution, rapport et nettoyage
// --------------------------------------------------------------------------- //

try {
  await main();
} catch (error) {
  fatalError = error;
  log('');
  log(paint(`ERREUR FATALE : ${error instanceof Error ? error.message : String(error)}`, 'red'));
  if (error instanceof Error && error.stack) {
    log(paint(error.stack, 'dim'));
  }
} finally {
  // Arrêt de tous les processus, quel que soit le résultat.
  try {
    if (browserLaunched) await browser?.close();
  } catch {
    // Nettoyage best-effort.
  }
  try {
    if (preview) await killTree(preview.child.pid);
  } catch {
    // Nettoyage best-effort.
  }
  try {
    if (electronInstance) await shutdownElectronApp(electronInstance, { graceMs: 4000 });
  } catch {
    // Nettoyage best-effort.
  }
  try {
    await stopBackendInstance(backend);
  } catch {
    // Nettoyage best-effort.
  }

  const durationMs = Date.now() - startedAt;
  const summary = runner.summary();

  log('');
  log(paint('══════════════════════════════════════════════════════════════', 'cyan'));
  log(paint('  RÉSULTAT GLOBAL', 'bold'));
  log(paint('══════════════════════════════════════════════════════════════', 'cyan'));
  log(`  PASS    : ${summary.passed}`);
  log(`  WARN    : ${summary.warnings}`);
  log(`  FAIL    : ${summary.failed}`);
  log(`  SKIP    : ${summary.skipped}`);
  log(`  Durée   : ${(durationMs / 1000).toFixed(1)} s`);

  if (fatalError) {
    log(paint('  Erreur fatale : voir ci-dessus.', 'red'));
  }

  if (commandWarnings.length > 0) {
    log('');
    log(paint('  Avertissements des outils :', 'yellow'));
    for (const warning of commandWarnings) {
      log(paint(`   · ${warning.source}`, 'yellow'));
      for (const line of warning.lines) log(paint(`     ${line}`, 'dim'));
    }
  }

  const failedChecks = runner.checks.filter((check) => check.status === 'FAIL');
  if (failedChecks.length > 0) {
    log('');
    log(paint('  Contrôles en échec :', 'red'));
    for (const check of failedChecks) {
      log(paint(`   · ${check.label} — ${check.detail}`, 'red'));
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    durationMs,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      projectRoot,
      python: path.relative(projectRoot, pythonCommand),
      browser: findBrowserExecutable(),
      electron: resolveElectronTarget(projectRoot)?.label ?? null,
    },
    options,
    summary,
    fatalError: fatalError
      ? fatalError instanceof Error
        ? fatalError.message
        : String(fatalError)
      : null,
    warnings: commandWarnings,
    checks: runner.checks,
    integrity: {
      src: {
        before: srcBefore?.hash,
        after: srcAfter?.hash,
        fileCount: srcAfter?.fileCount ?? 0,
      },
      data: {
        before: dataBefore?.hash,
        after: dataAfter?.hash,
        fileCount: dataAfter?.fileCount ?? 0,
      },
    },
    tempDirectory: options.keepTemp ? tempRoot : null,
  };

  try {
    fs.mkdirSync(path.dirname(options.reportPath), { recursive: true });
    fs.writeFileSync(options.reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    log('');
    log(`  Rapport JSON : ${options.reportPath}`);
  } catch (error) {
    log(paint(`  Impossible d’écrire le rapport JSON : ${error.message}`, 'red'));
  }

  if (options.keepTemp) {
    log(`  Dossier temporaire conservé : ${tempRoot}`);
  } else {
    removeTempDir(tempRoot);
  }

  log('');
  if (summary.failed === 0 && !fatalError) {
    log(paint('  ✔ Vérification terminée avec succès.', 'green'));
  } else {
    log(paint('  ✘ Vérification terminée avec des échecs.', 'red'));
    process.exitCode = 1;
  }
}
