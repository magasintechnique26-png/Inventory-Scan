/**
 * @fileoverview Vue « Base de données » refondue dans un style ERP sobre et structuré (Odoo / SAP).
 * Centralise toutes les importations (stock, multi-codes-barres, saisies, sauvegarde JSON) autour de
 * l'Assistant d'importation en 3 étapes (`ImportWizard`) et des imports rapides historiques,
 * puis organise les exports (.xlsx / JSON) ainsi que la purge sécurisée.
 */

import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  HardDrive,
  HardDriveDownload,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiClient, ApiHttpError, ApiUnreachableError } from '../../services/apiClient';
import {
  downloadBarcodesXlsx,
  downloadEntriesXlsx,
  downloadFullDatabaseXlsx,
  downloadJsonBackup,
  downloadReferencesXlsx,
} from '../../services/exportService';
import {
  clearPendingFullRestore,
  inventoryRepo,
  markPendingFullRestore,
  StorageWriteResult,
} from '../../services/inventoryRepository';
import {
  BackendStatus,
  BarcodeExportRow,
  DatabaseBackupPayload,
  InventoryEntry,
  ProductBarcode,
  StockReference,
} from '../../types/inventory';
import { ImportWizard } from './ImportWizard';

export interface DatabaseViewProps {
  references: StockReference[];
  barcodes: ProductBarcode[];
  entries: InventoryEntry[];
  distinctLocationsCount: number;
  backendStatus?: BackendStatus;
  onCopyDbPath?: () => void;
  onDataChanged: () => void;
  onClearAllScans?: () => Promise<StorageWriteResult>;
  /** Ouvre l'assistant d'import historique du stock (Excel / CSV). */
  onOpenImportStock: () => void;
  /** Ouvre l'assistant d'import historique des associations multi-codes-barres. */
  onOpenImportBarcodes: () => void;
}

type DatabaseWorkspaceTab = 'import' | 'exports' | 'maintenance';
type PurgeTarget = 'entries' | 'references' | null;

const RESET_CONFIRMATION_WORD = 'REINITIALISER';

function formatTimestampForFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(
    date.getHours()
  )}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export const DatabaseView: React.FC<DatabaseViewProps> = ({
  references,
  barcodes,
  entries,
  distinctLocationsCount,
  backendStatus,
  onCopyDbPath,
  onDataChanged,
  onClearAllScans,
  onOpenImportStock,
  onOpenImportBarcodes,
}) => {
  const [activeTab, setActiveTab] = useState<DatabaseWorkspaceTab>('import');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  // État purge sécurisée (double confirmation)
  const [purgeTarget, setPurgeTarget] = useState<PurgeTarget>(null);
  const [purgeAcknowledged, setPurgeAcknowledged] = useState(false);

  // État réinitialisation complète (mot de confirmation + synchronisation local/SQLite)
  const [resetConfirmWord, setResetConfirmWord] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [resetSucceeded, setResetSucceeded] = useState(false);
  const canConfirmReset = resetConfirmWord === RESET_CONFIRMATION_WORD;

  // État export JSON (API SQLite prioritaire, repli local) et restauration complète
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const [backupFileName, setBackupFileName] = useState<string | null>(null);
  const [backupPayload, setBackupPayload] = useState<DatabaseBackupPayload | null>(null);
  const [backupWarnings, setBackupWarnings] = useState<string[]>([]);
  const [backupErrors, setBackupErrors] = useState<string[]>([]);
  const [backupMode, setBackupMode] = useState<'merge' | 'replace'>('replace');
  const [backupAcknowledged, setBackupAcknowledged] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);

  const handleExportFullXlsx = async () => {
    setIsExporting(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadFullDatabaseXlsx(`inventaire_base_complete_${stamp}.xlsx`, {
        references,
        barcodes,
        entries,
      });
      setNotice({
        type: 'ok',
        text: `Export Excel multi-onglets généré : ${references.length} référence(s), ${barcodes.length} code(s)-barres, ${entries.length} saisie(s).`,
      });
    } catch {
      setNotice({
        type: 'err',
        text: 'Impossible de générer le classeur Excel complet (.xlsx).',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportReferencesXlsx = async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadReferencesXlsx(`stock_references_${stamp}.xlsx`, references);
      setNotice({
        type: 'ok',
        text: `Fichier Excel généré : ${references.length} référence(s) (stock_references).`,
      });
    } catch {
      setNotice({ type: 'err', text: 'Échec de l’export Excel des références.' });
    }
  };

  const handleExportBarcodesXlsx = async () => {
    try {
      const refById = new Map(references.map((r) => [r.id, r]));
      const rows: BarcodeExportRow[] = barcodes.map((b) => {
        const parent = refById.get(b.ref_id);
        return {
          barcode: b.barcode,
          code_article: parent?.code_article ?? b.code_article,
          designation: parent?.designation ?? '—',
          emplacement: parent?.emplacement_defaut || b.emplacement || '',
          quantite_colis: b.quantite_colis,
        };
      });
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadBarcodesXlsx(`product_barcodes_${stamp}.xlsx`, rows);
      setNotice({
        type: 'ok',
        text: `Fichier Excel généré : ${barcodes.length} code(s)-barres (product_barcodes).`,
      });
    } catch {
      setNotice({ type: 'err', text: 'Échec de l’export Excel des codes-barres.' });
    }
  };

  const handleExportEntriesXlsx = async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadEntriesXlsx(`inventory_entries_${stamp}.xlsx`, entries);
      setNotice({
        type: 'ok',
        text: `Fichier Excel généré : ${entries.length} saisie(s) / mouvement(s) (inventory_entries).`,
      });
    } catch {
      setNotice({ type: 'err', text: 'Échec de l’export Excel des saisies.' });
    }
  };

  const handleDownloadBackupJson = async () => {
    if (isExportingBackup) return;
    setIsExportingBackup(true);
    try {
      const localPayload = inventoryRepo.exportBackupPayload();
      let payload = localPayload;
      let sourceLabel = 'stockage local';

      try {
        const remote = await apiClient.exportDatabase();
        // Part du cache local (toujours cohérent et à jour hors ligne), puis complète
        // avec les lignes SQLite absentes. Les identifiants distants sont réalignés sur
        // les identifiants locaux par clé naturelle pour préserver les clés étrangères.
        const mergedReferences: StockReference[] = [...localPayload.tables.stock_references];
        const mergedBarcodes: ProductBarcode[] = [...localPayload.tables.product_barcodes];
        const mergedEntries: InventoryEntry[] = [...localPayload.tables.inventory_entries];

        const mergedRefIdByCode = new Map<string, string>();
        const mergedRefIdById = new Set<string>();
        const mergedRefCodeById = new Map<string, string>();
        for (const ref of mergedReferences) {
          mergedRefIdByCode.set(ref.code_article, ref.id);
          mergedRefCodeById.set(ref.id, ref.code_article);
          mergedRefIdById.add(ref.id);
        }

        const remoteRefIdToMergedId = new Map<string, string>();
        for (const remoteRef of remote.tables.stock_references) {
          const code = remoteRef.code_article.trim().toUpperCase();
          const existingId = mergedRefIdByCode.get(code);
          if (existingId) {
            remoteRefIdToMergedId.set(remoteRef.id, existingId);
            continue;
          }
          let finalId = remoteRef.id;
          if (mergedRefIdById.has(finalId)) {
            let suffix = 1;
            while (mergedRefIdById.has(`${remoteRef.id}_remote_${suffix}`)) suffix += 1;
            finalId = `${remoteRef.id}_remote_${suffix}`;
          }
          mergedReferences.push({ ...remoteRef, id: finalId, code_article: code });
          mergedRefIdById.add(finalId);
          mergedRefIdByCode.set(code, finalId);
          mergedRefCodeById.set(finalId, code);
          remoteRefIdToMergedId.set(remoteRef.id, finalId);
        }

        const mergedBarcodeValues = new Set(mergedBarcodes.map((b) => b.barcode));
        for (const remoteBc of remote.tables.product_barcodes) {
          if (mergedBarcodeValues.has(remoteBc.barcode)) continue;
          const mappedRefId =
            remoteRefIdToMergedId.get(remoteBc.ref_id) ??
            mergedRefIdByCode.get(remoteBc.code_article);
          if (!mappedRefId) continue;
          mergedBarcodes.push({
            ...remoteBc,
            ref_id: mappedRefId,
            code_article: mergedRefCodeById.get(mappedRefId) ?? remoteBc.code_article,
          });
          mergedBarcodeValues.add(remoteBc.barcode);
        }

        const mergedEntryIds = new Set(mergedEntries.map((e) => e.id));
        for (const remoteEntry of remote.tables.inventory_entries) {
          if (mergedEntryIds.has(remoteEntry.id)) continue;
          const mappedRefId = remoteRefIdToMergedId.get(remoteEntry.ref_id);
          const fallbackRefId = mergedRefIdByCode.get(remoteEntry.code_article);
          const finalRefId = mappedRefId ?? fallbackRefId;
          if (!finalRefId) continue;
          mergedEntries.push({
            ...remoteEntry,
            ref_id: finalRefId,
            code_article: mergedRefCodeById.get(finalRefId) ?? remoteEntry.code_article,
          });
          mergedEntryIds.add(remoteEntry.id);
        }

        payload = {
          ...remote,
          counts: {
            stock_references: mergedReferences.length,
            product_barcodes: mergedBarcodes.length,
            inventory_entries: mergedEntries.length,
          },
          tables: {
            stock_references: mergedReferences,
            product_barcodes: mergedBarcodes,
            inventory_entries: mergedEntries,
            session_config:
              localPayload.tables.session_config ?? inventoryRepo.getSessionConfig(),
          },
        };
        sourceLabel = 'stockage local + base SQLite (API)';
      } catch {
        // API indisponible : la sauvegarde complète du stockage local est exportée en repli.
      }

      const stamp = formatTimestampForFilename();
      downloadJsonBackup(`inventaire_douchette_backup_${stamp}.json`, payload);
      setNotice({
        type: 'ok',
        text: `Sauvegarde JSON horodatée téléchargée (${payload.counts.stock_references} réf., ${payload.counts.product_barcodes} codes-barres, ${payload.counts.inventory_entries} saisies · source : ${sourceLabel}).`,
      });
    } catch {
      setNotice({
        type: 'err',
        text: 'Impossible de générer la sauvegarde JSON complète de la base.',
      });
    } finally {
      setIsExportingBackup(false);
    }
  };

  const resetBackupRestoreState = () => {
    setBackupFileName(null);
    setBackupPayload(null);
    setBackupWarnings([]);
    setBackupErrors([]);
    setBackupAcknowledged(false);
    if (backupFileInputRef.current) {
      backupFileInputRef.current.value = '';
    }
  };

  const handleBackupFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setBackupPayload(null);
    setBackupWarnings([]);
    setBackupErrors([]);
    setBackupAcknowledged(false);

    if (!file) {
      setBackupFileName(null);
      return;
    }
    setBackupFileName(file.name);

    if (file.size === 0) {
      setBackupErrors(['Le fichier JSON sélectionné est vide.']);
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setBackupErrors(['Le fichier JSON dépasse la limite autorisée de 10 Mo.']);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setBackupErrors(['Impossible de décoder le fichier JSON en UTF-8.']);
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(reader.result);
      } catch {
        setBackupErrors(['Le fichier JSON n’est pas syntaxiquement valide.']);
        return;
      }
      const validation = inventoryRepo.validateBackupPayload(parsed);
      if (!validation.ok) {
        setBackupErrors(validation.errors);
        return;
      }
      setBackupPayload(validation.payload);
      setBackupWarnings(validation.warnings);
    };
    reader.onerror = () => {
      setBackupErrors(['Erreur lors de la lecture du fichier JSON.']);
    };
    reader.readAsText(file, 'UTF-8');
  };

  const handleExecuteBackupRestore = async () => {
    if (!backupPayload || isRestoringBackup) return;
    if (backupMode === 'replace' && !backupAcknowledged) return;

    setIsRestoringBackup(true);
    setNotice(null);

    let apiOutcome: 'ok' | 'unreachable' | 'http-error' = 'ok';
    let apiErrorDetail = '';
    try {
      await apiClient.importDatabase(backupPayload, backupMode);
      clearPendingFullRestore();
    } catch (error) {
      if (error instanceof ApiUnreachableError) {
        apiOutcome = 'unreachable';
        apiErrorDetail = error.message;
      } else if (error instanceof ApiHttpError) {
        apiOutcome = 'http-error';
        apiErrorDetail = error.message;
      } else {
        apiOutcome = 'unreachable';
        apiErrorDetail =
          error instanceof Error && error.message ? error.message : 'API FastAPI injoignable.';
      }
    }

    if (apiOutcome === 'http-error') {
      setIsRestoringBackup(false);
      setNotice({
        type: 'err',
        text: `Restauration refusée par l’API SQLite : ${apiErrorDetail}`,
      });
      return;
    }

    if (backupMode === 'replace') {
      const localRes = inventoryRepo.restoreFromBackup(backupPayload);
      if (!localRes.ok) {
        setIsRestoringBackup(false);
        setNotice({
          type: 'err',
          text: `Écriture locale impossible : ${localRes.errors.join(' ')}`,
        });
        onDataChanged();
        return;
      }
    } else {
      const localRes = inventoryRepo.applyNonDestructiveBackupMerge({
        references: backupPayload.tables.stock_references,
        barcodes: backupPayload.tables.product_barcodes,
        entries: backupPayload.tables.inventory_entries,
      });
      if (!localRes.ok) {
        setIsRestoringBackup(false);
        setNotice({
          type: 'err',
          text: `Écriture locale impossible : ${localRes.error}`,
        });
        onDataChanged();
        return;
      }
    }

    const modeLabel =
      backupMode === 'replace'
        ? 'Restauration complète (remplacement des 3 tables)'
        : 'Fusion non destructive';
    const countsSummary = `${backupPayload.counts.stock_references} référence(s), ${backupPayload.counts.product_barcodes} code(s)-barres, ${backupPayload.counts.inventory_entries} saisie(s)`;
    const warningNote =
      backupWarnings.length > 0
        ? ` ${backupWarnings.length} avertissement(s) de validation.`
        : '';

    setIsRestoringBackup(false);
    resetBackupRestoreState();
    onDataChanged();

    if (apiOutcome === 'unreachable') {
      if (backupMode === 'replace') {
        markPendingFullRestore();
      }
      setNotice({
        type: 'err',
        text: `${modeLabel} appliquée au stockage local (repli), API SQLite indisponible : ${apiErrorDetail}${
          backupMode === 'replace'
            ? ' Le remplacement SQLite sera rejoué automatiquement au retour de l’API.'
            : ' La synchronisation sera rejouée au retour de l’API.'
        }${warningNote}`,
      });
      return;
    }

    setNotice({
      type: 'ok',
      text: `${modeLabel} effectuée sur le stockage local et SQLite : ${countsSummary}.${warningNote}`,
    });
  };

  const openPurgeFlow = (target: Exclude<PurgeTarget, null>) => {
    setPurgeTarget(target);
    setPurgeAcknowledged(false);
    setNotice(null);
  };

  const handleExecutePurge = async () => {
    if (!purgeTarget || !purgeAcknowledged) return;

    if (purgeTarget === 'entries') {
      const res = onClearAllScans
        ? await onClearAllScans()
        : inventoryRepo.clearEntries();
      setPurgeTarget(null);
      setPurgeAcknowledged(false);
      if (!res.ok) {
        setNotice({ type: 'err', text: res.error });
        return;
      }
      setNotice({
        type: 'ok',
        text: 'Saisies / mouvements (inventory_entries) vidés. Les références articles et codes-barres ont été conservés.',
      });
      onDataChanged();
      return;
    }

    const res = inventoryRepo.clearStockReferences();
    setPurgeTarget(null);
    setPurgeAcknowledged(false);
    if (!res.ok) {
      setNotice({ type: 'err', text: res.error });
      return;
    }
    setNotice({
      type: 'ok',
      text: 'Stock et références effacés (ainsi que les codes-barres et mouvements associés).',
    });
    onDataChanged();
  };

  const handleExecuteFullReset = async () => {
    if (!canConfirmReset || isResetting) return;

    setIsResetting(true);
    setNotice(null);
    setResetSucceeded(false);

    const localRes = inventoryRepo.resetAllTablesPreservingSession();
    if (!localRes.ok) {
      setIsResetting(false);
      setNotice({ type: 'err', text: localRes.error });
      return;
    }

    let apiOutcome: 'ok' | 'unreachable' | 'http-error' = 'ok';
    let apiErrorDetail = '';

    try {
      await apiClient.resetDatabase();
    } catch (error) {
      if (error instanceof ApiUnreachableError) {
        apiOutcome = 'unreachable';
        apiErrorDetail = error.message;
      } else if (error instanceof ApiHttpError) {
        apiOutcome = 'http-error';
        apiErrorDetail = error.message;
      } else {
        apiOutcome = 'unreachable';
        apiErrorDetail =
          error instanceof Error && error.message
            ? error.message
            : 'API FastAPI injoignable.';
      }
    }

    setResetConfirmWord('');
    setIsResetting(false);
    setResetSucceeded(true);
    setPurgeTarget(null);
    setPurgeAcknowledged(false);
    onDataChanged();

    if (apiOutcome === 'ok') {
      setNotice({
        type: 'ok',
        text: 'Base réinitialisée intégralement : inventory_entries, product_barcodes et stock_references vidées (local + SQLite). La configuration de session (SessionConfig) et le thème sont conservés.',
      });
      return;
    }

    if (apiOutcome === 'unreachable') {
      setNotice({
        type: 'err',
        text: `Base locale réinitialisée (repli local), mais API SQLite indisponible : ${apiErrorDetail} Les tables SQLite n’ont pas pu être vidées.`,
      });
      return;
    }

    setNotice({
      type: 'err',
      text: `Base locale réinitialisée, mais échec de la réinitialisation SQLite : ${apiErrorDetail}`,
    });
  };

  return (
    <div className="space-y-5 max-w-6xl">
      {/* En-tête ERP structuré + Actions rapides d'export */}
      <section className="bg-surface border border-border-hairline rounded-md overflow-hidden">
        <div className="px-5 py-4 border-b border-border-hairline flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-ink">
              Console Base de données
            </h1>
            <p className="text-xs text-ink-muted mt-0.5">
              Administration des tables relationnelles{' '}
              <span className="font-mono">stock_references</span> ·{' '}
              <span className="font-mono">product_barcodes</span> ·{' '}
              <span className="font-mono">inventory_entries</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleDownloadBackupJson()}
              disabled={isExportingBackup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-primary" />
              <span>Sauvegarde JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportFullXlsx}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-secondary-fg bg-secondary hover:bg-secondary-hover disabled:opacity-45 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? 'Génération...' : 'Exporter tout (.xlsx)'}</span>
            </button>
          </div>
        </div>

        {/* Bandeau volumétrique 1px sans cartes imbriquées */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border-hairline bg-canvas/35">
          <div className="px-5 py-3.5">
            <div className="text-xs text-ink-muted">
              Références (<span className="font-mono">stock_references</span>)
            </div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-ink">
              {references.length.toLocaleString('fr-FR')}
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-xs text-ink-muted">
              Codes-barres (<span className="font-mono">product_barcodes</span>)
            </div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-primary">
              {barcodes.length.toLocaleString('fr-FR')}
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-xs text-ink-muted">
              Saisies (<span className="font-mono">inventory_entries</span>)
            </div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-secondary">
              {entries.length.toLocaleString('fr-FR')}
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-xs text-ink-muted">Emplacements distincts</div>
            <div className="mt-1 text-xl font-bold font-mono tabular-nums text-ink">
              {distinctLocationsCount.toLocaleString('fr-FR')}
            </div>
          </div>
        </div>

        {/* Chemin réel de la base SQLite et mode de persistance */}
        <div
          aria-label="Emplacement de la base SQLite"
          className="px-5 py-3 border-t border-border-hairline bg-surface flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            {backendStatus?.mode === 'api' ? (
              <Database className="w-4 h-4 text-success shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <HardDrive className="w-4 h-4 text-warning shrink-0 mt-0.5 sm:mt-0" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink">
                {backendStatus?.mode === 'api'
                  ? 'Base SQLite active (API FastAPI)'
                  : backendStatus?.mode === 'checking'
                  ? 'Connexion à la base SQLite en cours…'
                  : 'Mode local navigateur (hors base SQLite)'}
              </div>
              <div className="mt-0.5 font-mono text-xs text-ink-muted break-all select-all">
                {backendStatus?.dbPath || 'Chemin SQLite indisponible (API non connectée)'}
              </div>
            </div>
          </div>
          {backendStatus?.dbPath && onCopyDbPath && (
            <button
              type="button"
              onClick={onCopyDbPath}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface-subtle border border-border-hairline hover:bg-surface hover:border-primary/40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-primary" />
              <span>Copier le chemin</span>
            </button>
          )}
        </div>

        {/* Barre d'onglets ERP */}
        <div
          role="tablist"
          aria-label="Sections base de données"
          className="px-5 pt-2 border-t border-border-hairline bg-surface-subtle/50 flex items-center gap-1 overflow-x-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'import'}
            onClick={() => setActiveTab('import')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'import'
                ? 'border-primary text-primary bg-surface rounded-t-md'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Assistant d’importation (3 étapes)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'exports'}
            onClick={() => setActiveTab('exports')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'exports'
                ? 'border-primary text-primary bg-surface rounded-t-md'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Exports &amp; Sauvegardes</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'maintenance'}
            onClick={() => setActiveTab('maintenance')}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'maintenance'
                ? 'border-danger text-danger bg-surface rounded-t-md'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Maintenance &amp; Purge</span>
          </button>
        </div>
      </section>

      {notice && (
        <div
          role={notice.type === 'err' ? 'alert' : 'status'}
          className={`p-3.5 rounded-md border flex items-start justify-between gap-3 ${
            notice.type === 'err'
              ? 'bg-danger-bg border-danger/40 text-danger-ink'
              : 'bg-success-bg border-success/35 text-success-ink'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {notice.type === 'err' ? (
              <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" />
            )}
            <span className="text-xs font-medium">{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Fermer la notification"
            className="text-ink-muted hover:text-ink cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Onglet 1 : Imports centralisés (accès rapides + assistant unifié en 3 étapes) */}
      {activeTab === 'import' && (
        <div className="space-y-5">
          <section
            aria-labelledby="database-quick-import-heading"
            className="bg-surface border border-border-hairline rounded-md overflow-hidden"
          >
            <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h2 id="database-quick-import-heading" className="text-sm font-semibold text-ink">
                  Imports rapides Stock &amp; Codes-Barres
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  Les imports sont centralisés ici : contrôles de doublons, diff avant écrasement et
                  mise à jour sur place des identifiants existants (persistance SQLite/API, repli local).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={onOpenImportStock}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-secondary-fg bg-secondary hover:bg-secondary-hover rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Importer Stock</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenImportBarcodes}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-secondary bg-surface border border-secondary hover:bg-secondary/10 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
                  <span>Importer Codes-Barres</span>
                </button>
              </div>
            </div>
          </section>

          <ImportWizard
            references={references}
            barcodes={barcodes}
            entries={entries}
            onDataImported={onDataChanged}
          />
        </div>
      )}

      {/* Onglet 2 : Exports Excel & Sauvegardes JSON */}
      {activeTab === 'exports' && (
        <section className="bg-surface border border-border-hairline rounded-md divide-y divide-border-hairline">
          <div className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Classeur Excel complet (.xlsx multi-onglets)
              </h2>
              <p className="text-xs text-ink-muted mt-0.5">
                Exporte simultanément les 3 tables relationnelles avec colonnes d’identifiants internes prêtes pour la réimportation.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportFullXlsx}
              disabled={isExporting}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-secondary-fg bg-secondary hover:bg-secondary-hover disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{isExporting ? 'Génération...' : 'Exporter base complète (.xlsx)'}</span>
            </button>
          </div>

          <div className="p-5 space-y-3">
            <h3 className="text-xs font-semibold text-ink">
              Exports unitaires par table (.xlsx)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-4 border border-border-hairline rounded-md bg-canvas/40 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-xs font-mono font-semibold text-primary">
                    stock_references
                  </div>
                  <div className="text-xs text-ink-muted mt-1">
                    {references.length.toLocaleString('fr-FR')} fiche(s) article(s)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleExportReferencesXlsx}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-primary" />
                  <span>Exporter Références</span>
                </button>
              </div>

              <div className="p-4 border border-border-hairline rounded-md bg-canvas/40 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-xs font-mono font-semibold text-secondary">
                    product_barcodes
                  </div>
                  <div className="text-xs text-ink-muted mt-1">
                    {barcodes.length.toLocaleString('fr-FR')} code(s)-barres lié(s)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleExportBarcodesXlsx}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-secondary" />
                  <span>Exporter Codes-barres</span>
                </button>
              </div>

              <div className="p-4 border border-border-hairline rounded-md bg-canvas/40 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-xs font-mono font-semibold text-ink">
                    inventory_entries
                  </div>
                  <div className="text-xs text-ink-muted mt-1">
                    {entries.length.toLocaleString('fr-FR')} saisie(s) / mouvement(s)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleExportEntriesXlsx}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-primary" />
                  <span>Exporter Saisies</span>
                </button>
              </div>
            </div>
          </div>

          <div className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                Archive JSON complète horodatée
              </h3>
              <p className="text-xs text-ink-muted mt-0.5">
                Contient l’intégralité des 3 tables et la configuration de session. Réimportable via l’Assistant d’importation (cible « Sauvegarde JSON »).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleDownloadBackupJson()}
              disabled={isExportingBackup}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <HardDriveDownload className="w-4 h-4" />
              <span>
                {isExportingBackup
                  ? 'Génération de la sauvegarde...'
                  : 'Télécharger sauvegarde JSON'}
              </span>
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  Restaurer une archive JSON complète
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  Valide la structure et l’intégrité relationnelle (clés étrangères, doublons,
                  historiques) avant toute écriture, puis synchronise le stockage local et la base
                  SQLite (repli local si l’API est indisponible).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <input
                  ref={backupFileInputRef}
                  id="backup-json-file-input"
                  type="file"
                  accept=".json,application/json"
                  onChange={handleBackupFileChange}
                  disabled={isRestoringBackup}
                  className="sr-only"
                />
                <label
                  htmlFor="backup-json-file-input"
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap ${
                    isRestoringBackup ? 'opacity-45 pointer-events-none' : 'cursor-pointer'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  <span>
                    {backupFileName ? 'Changer de fichier JSON' : 'Choisir un fichier JSON'}
                  </span>
                </label>
                {backupFileName && !isRestoringBackup && (
                  <button
                    type="button"
                    onClick={resetBackupRestoreState}
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-ink-muted hover:text-ink hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Retirer</span>
                  </button>
                )}
              </div>
            </div>

            {backupFileName && (
              <div className="text-xs text-ink-muted font-mono truncate">
                Fichier sélectionné :{' '}
                <span className="text-ink font-semibold">{backupFileName}</span>
              </div>
            )}

            {backupErrors.length > 0 && (
              <div
                role="alert"
                className="p-3.5 bg-danger-bg border border-danger/45 rounded-md space-y-1.5"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-danger-ink">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Validation refusée : aucune donnée n’a été importée.</span>
                </div>
                <ul className="list-disc pl-5 text-xs text-danger-ink space-y-0.5">
                  {backupErrors.slice(0, 12).map((error, index) => (
                    <li key={`${index}-${error}`}>{error}</li>
                  ))}
                </ul>
                {backupErrors.length > 12 && (
                  <div className="text-xs text-danger-ink font-medium">
                    … et {backupErrors.length - 12} autre(s) erreur(s).
                  </div>
                )}
              </div>
            )}

            {backupWarnings.length > 0 && (
              <div className="p-3.5 bg-warning-bg border border-warning/40 rounded-md space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-warning-ink">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {backupWarnings.length} avertissement(s) de validation (rattachements
                    automatiques par code article).
                  </span>
                </div>
                <ul className="list-disc pl-5 text-xs text-warning-ink space-y-0.5">
                  {backupWarnings.slice(0, 8).map((warning, index) => (
                    <li key={`${index}-${warning}`}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            {backupPayload && (
              <>
                <div className="p-4 border border-border-hairline rounded-md bg-canvas/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="text-xs text-ink-muted">
                    Archive valide du{' '}
                    <span className="font-mono text-ink">{backupPayload.exportedAt}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink">
                    <span>
                      <strong className="font-mono tabular-nums">
                        {backupPayload.counts.stock_references}
                      </strong>{' '}
                      référence(s)
                    </span>
                    <span>
                      <strong className="font-mono tabular-nums">
                        {backupPayload.counts.product_barcodes}
                      </strong>{' '}
                      code(s)-barres
                    </span>
                    <span>
                      <strong className="font-mono tabular-nums">
                        {backupPayload.counts.inventory_entries}
                      </strong>{' '}
                      saisie(s)
                    </span>
                  </div>
                </div>

                <fieldset className="space-y-2.5" disabled={isRestoringBackup}>
                  <legend className="text-xs font-semibold text-ink">
                    Mode de restauration
                  </legend>
                  <label className="flex items-start gap-2.5 p-3 border border-border-hairline rounded-md bg-surface cursor-pointer select-none">
                    <input
                      type="radio"
                      name="backup-restore-mode"
                      checked={backupMode === 'replace'}
                      onChange={() => {
                        setBackupMode('replace');
                        setBackupAcknowledged(false);
                      }}
                      className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
                    />
                    <span className="text-xs text-ink">
                      <strong className="font-semibold">
                        Remplacement complet des 3 tables
                      </strong>
                      <span className="block text-ink-muted mt-0.5">
                        Remplace atomiquement les références, codes-barres et saisies (y compris
                        l’historique complet) dans le stockage local et SQLite, puis restaure la
                        configuration de session.
                      </span>
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 p-3 border border-border-hairline rounded-md bg-surface cursor-pointer select-none">
                    <input
                      type="radio"
                      name="backup-restore-mode"
                      checked={backupMode === 'merge'}
                      onChange={() => {
                        setBackupMode('merge');
                        setBackupAcknowledged(false);
                      }}
                      className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
                    />
                    <span className="text-xs text-ink">
                      <strong className="font-semibold">Fusion non destructive</strong>
                      <span className="block text-ink-muted mt-0.5">
                        Conserve les données existantes, met à jour sur place les références,
                        codes-barres et saisies correspondants et ajoute les lignes manquantes
                        sans suppression ni conflit de clé.
                      </span>
                    </span>
                  </label>
                </fieldset>

                {backupMode === 'replace' && (
                  <label className="flex items-start gap-2.5 p-3.5 bg-danger-bg border border-danger/40 rounded-md text-xs text-danger-ink cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={backupAcknowledged}
                      onChange={(event) => setBackupAcknowledged(event.target.checked)}
                      disabled={isRestoringBackup}
                      className="mt-0.5 h-4 w-4 accent-danger cursor-pointer"
                    />
                    <span>
                      Je confirme remplacer intégralement les trois tables dans le stockage local
                      et SQLite par le contenu de cette sauvegarde (les données actuelles seront
                      perdues si elles ne figurent pas dans l’archive).
                    </span>
                  </label>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={resetBackupRestoreState}
                    disabled={isRestoringBackup}
                    className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExecuteBackupRestore()}
                    disabled={
                      isRestoringBackup ||
                      (backupMode === 'replace' && !backupAcknowledged)
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {isRestoringBackup
                        ? 'Restauration en cours...'
                        : backupMode === 'replace'
                        ? 'Restaurer et remplacer la base'
                        : 'Fusionner la sauvegarde'}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {/* Onglet 3 : Maintenance & Purge sécurisée */}
      {activeTab === 'maintenance' && (
        <section className="bg-surface border border-border-hairline rounded-md p-5 sm:p-6 space-y-5">
          <div className="pb-4 border-b border-border-hairline">
            <h2 className="text-sm font-semibold text-ink">
              Purge sécurisée des tables locales
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Chaque suppression requiert une double confirmation explicite afin de prévenir toute perte accidentelle de données.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="border border-border-hairline rounded-md p-4 flex flex-col justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-ink">
                  Effacer uniquement les saisies / mouvements
                </div>
                <p className="text-xs text-ink-muted mt-1">
                  Vide uniquement la table <span className="font-mono">inventory_entries</span> (
                  <strong className="font-mono tabular-nums text-ink">{entries.length}</strong> ligne
                  {entries.length > 1 ? 's' : ''}). Les références articles et codes-barres sont intégralement conservés.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => openPurgeFlow('entries')}
                  disabled={entries.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-danger bg-surface border border-danger/50 hover:bg-danger-bg disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Effacer les saisies / mouvements</span>
                </button>
              </div>
            </div>

            <div className="border border-border-hairline rounded-md p-4 flex flex-col justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-ink">
                  Effacer le stock / références
                </div>
                <p className="text-xs text-ink-muted mt-1">
                  Supprime le catalogue <span className="font-mono">stock_references</span> (
                  <strong className="font-mono tabular-nums text-ink">{references.length}</strong>) ainsi que les{' '}
                  <strong className="font-mono tabular-nums text-ink">{barcodes.length}</strong> code(s)-barres et{' '}
                  <strong className="font-mono tabular-nums text-ink">{entries.length}</strong> mouvement(s) liés.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => openPurgeFlow('references')}
                  disabled={references.length === 0 && barcodes.length === 0 && entries.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-danger-fg bg-danger hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Effacer le stock / références</span>
                </button>
              </div>
            </div>
          </div>

          <div
            role="region"
            aria-labelledby="full-reset-title"
            className="border-2 border-danger/60 bg-danger-bg/50 rounded-md p-5 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-md bg-danger/10 border border-danger/30 shrink-0">
                <AlertTriangle className="w-5 h-5 text-danger" />
              </div>
              <div className="space-y-1.5 min-w-0">
                <h3 id="full-reset-title" className="text-sm font-semibold text-danger-ink">
                  Réinitialiser toute la base
                </h3>
                <p className="text-xs text-danger-sub leading-relaxed">
                  Action critique irréversible : vide intégralement les tables{' '}
                  <span className="font-mono">inventory_entries</span> (
                  <strong className="font-mono tabular-nums text-ink">{entries.length}</strong>),{' '}
                  <span className="font-mono">product_barcodes</span> (
                  <strong className="font-mono tabular-nums text-ink">{barcodes.length}</strong>) et{' '}
                  <span className="font-mono">stock_references</span> (
                  <strong className="font-mono tabular-nums text-ink">{references.length}</strong>),
                  à la fois dans le stockage local et dans la base SQLite si l’API FastAPI est joignable,
                  afin de préparer un nouvel import à blanc. La configuration de session (
                  <span className="font-mono">SessionConfig</span>) et le thème sont conservés.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="flex-1 min-w-0">
                <label
                  htmlFor="full-reset-confirm-word"
                  className="block text-xs font-semibold text-danger-ink"
                >
                  Saisissez exactement{' '}
                  <span className="font-mono">{RESET_CONFIRMATION_WORD}</span> pour déverrouiller la
                  suppression
                </label>
                <input
                  id="full-reset-confirm-word"
                  type="text"
                  value={resetConfirmWord}
                  onChange={(e) => setResetConfirmWord(e.target.value)}
                  disabled={isResetting}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={RESET_CONFIRMATION_WORD}
                  className="mt-1.5 w-full px-3 py-2 text-xs font-mono text-ink bg-surface border border-danger/45 rounded-md focus:outline-none focus:ring-2 focus:ring-danger/30 disabled:opacity-50"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleDownloadBackupJson()}
                  disabled={isResetting || isExportingBackup}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <HardDriveDownload className="w-3.5 h-3.5 text-primary" />
                  <span>Sauvegarde JSON avant purge</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecuteFullReset()}
                  disabled={!canConfirmReset || isResetting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-danger-fg bg-danger hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isResetting ? 'Réinitialisation...' : 'Réinitialiser toute la base'}</span>
                </button>
              </div>
            </div>

            {resetSucceeded && (
              <div className="p-3.5 bg-surface border border-success/35 rounded-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" />
                  <span className="text-xs font-medium text-success-ink">
                    Base prête pour un nouvel import à blanc (compteurs remis à 0).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResetSucceeded(false);
                    setActiveTab('import');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Ouvrir l’Assistant d’importation (3 étapes)</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {purgeTarget && (
            <div
              role="alertdialog"
              aria-labelledby="purge-confirm-title"
              className="p-5 bg-danger-bg border border-danger/45 rounded-md space-y-4"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 id="purge-confirm-title" className="text-sm font-semibold text-danger-ink">
                    {purgeTarget === 'entries'
                      ? 'Double confirmation : vider les saisies / mouvements'
                      : 'Avertissement critique : suppression en cascade'}
                  </h3>
                  {purgeTarget === 'entries' ? (
                    <p className="text-xs text-danger-sub leading-relaxed">
                      Cette action va supprimer définitivement{' '}
                      <strong className="font-mono tabular-nums">{entries.length}</strong> saisie(s) dans{' '}
                      <span className="font-mono">inventory_entries</span>. Les{' '}
                      <strong className="font-mono tabular-nums">{references.length}</strong> référence(s) et{' '}
                      <strong className="font-mono tabular-nums">{barcodes.length}</strong> code(s)-barres resteront intacts.
                    </p>
                  ) : (
                    <p className="text-xs text-danger-sub leading-relaxed">
                      La suppression de la table <span className="font-mono">stock_references</span> (
                      <strong className="font-mono tabular-nums">{references.length}</strong> article(s)) entraîne
                      obligatoirement la purge en cascade de{' '}
                      <strong className="font-mono tabular-nums">{barcodes.length}</strong> code(s)-barres (
                      <span className="font-mono">product_barcodes</span>) et de{' '}
                      <strong className="font-mono tabular-nums">{entries.length}</strong> saisie(s)/mouvement(s) (
                      <span className="font-mono">inventory_entries</span>) rattachés.
                    </p>
                  )}
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-xs font-medium text-danger-ink cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={purgeAcknowledged}
                  onChange={(e) => setPurgeAcknowledged(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-danger cursor-pointer"
                />
                <span>
                  {purgeTarget === 'entries'
                    ? 'Je confirme vouloir effacer uniquement les saisies / mouvements (action irréversible).'
                    : 'J’ai pris connaissance de la suppression en cascade des codes-barres et mouvements liés et je confirme cette purge définitive.'}
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setPurgeTarget(null);
                    setPurgeAcknowledged(false);
                  }}
                  className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md cursor-pointer whitespace-nowrap"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={handleExecutePurge}
                  disabled={!purgeAcknowledged}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-danger-fg bg-danger hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {purgeTarget === 'entries'
                      ? 'Confirmer la purge des saisies'
                      : 'Confirmer la purge du stock et des liens'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
