/**
 * @fileoverview Assistant d'importation centralisé (Wizard en 3 étapes) au style ERP sobre :
 * 1. Source & Méthode (fichier .xlsx/.csv/.json ou collage presse-papiers)
 * 2. Prévisualisation & Contrôle (règles de gestion, diff, unicité, ref_id, filtres, exclusion)
 * 3. Exécution & Rapport (mise à jour sur place sans suppression destructive)
 */

import React, { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { downloadTextFile } from '../../services/exportService';
import {
  buildBarcodePreviewRows,
  buildEntryPreviewRows,
  buildJsonBackupPreviewRows,
  buildStockPreviewRows,
  executeUnifiedImport,
  PreviewBuildResult,
} from '../../services/importWizardEngine';
import { inventoryRepo } from '../../services/inventoryRepository';
import {
  BarcodeImportRow,
  EntryImportRow,
  InventoryEntry,
  ProductBarcode,
  StockImportRow,
  StockReference,
  UnifiedImportExecutionReport,
  UnifiedImportInputMode,
  UnifiedImportTarget,
} from '../../types/inventory';
import {
  parseBarcodesForWizardText,
  parseBarcodesForWizardXlsx,
  parseEntriesForWizardText,
  parseEntriesForWizardXlsx,
  parseStockForWizardText,
  parseStockForWizardXlsx,
  WizardParsedRow,
} from '../../utils/csvParser';
import { ImportStepPreview } from './ImportStepPreview';
import { ImportStepReport } from './ImportStepReport';
import { IMPORT_TARGET_OPTIONS, ImportStepSource } from './ImportStepSource';

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

export interface ImportWizardProps {
  references: StockReference[];
  barcodes: ProductBarcode[];
  entries: InventoryEntry[];
  onDataImported: () => void;
}

type WizardStep = 1 | 2 | 3;

type ParsedXlsxBundle =
  | { target: 'references'; rows: WizardParsedRow<StockImportRow>[]; hasHeader: boolean }
  | { target: 'barcodes'; rows: WizardParsedRow<BarcodeImportRow>[]; hasHeader: boolean }
  | { target: 'entries'; rows: WizardParsedRow<EntryImportRow>[]; hasHeader: boolean };

export const ImportWizard: React.FC<ImportWizardProps> = ({
  references,
  barcodes,
  entries,
  onDataImported,
}) => {
  const [step, setStep] = useState<WizardStep>(1);
  const [target, setTarget] = useState<UnifiedImportTarget>('references');
  const [inputMode, setInputMode] = useState<UnifiedImportInputMode>('file');

  const [fileName, setFileName] = useState<string | null>(null);
  const [rawText, setRawText] = useState('');
  const [xlsxBundle, setXlsxBundle] = useState<ParsedXlsxBundle | null>(null);
  const [isReadingFile, setIsReadingFile] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(new Set());
  const [excludeInvalidRows, setExcludeInvalidRows] = useState(false);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [report, setReport] = useState<UnifiedImportExecutionReport | null>(null);

  // Calcul réactif de la prévisualisation à partir de la source active
  const previewResult = useMemo<PreviewBuildResult>(() => {
    if (xlsxBundle && xlsxBundle.target === target) {
      if (xlsxBundle.target === 'references') {
        return buildStockPreviewRows(xlsxBundle.rows, references, barcodes, xlsxBundle.hasHeader);
      }
      if (xlsxBundle.target === 'barcodes') {
        return buildBarcodePreviewRows(xlsxBundle.rows, references, barcodes, xlsxBundle.hasHeader);
      }
      if (xlsxBundle.target === 'entries') {
        return buildEntryPreviewRows(xlsxBundle.rows, references, entries, xlsxBundle.hasHeader);
      }
    }

    if (!rawText.trim()) {
      return { rows: [], fatalErrors: [], hasHeader: false };
    }

    if (target === 'references') {
      const parsed = parseStockForWizardText(rawText);
      return buildStockPreviewRows(parsed.rows, references, barcodes, parsed.hasHeader);
    }
    if (target === 'barcodes') {
      const parsed = parseBarcodesForWizardText(rawText);
      return buildBarcodePreviewRows(parsed.rows, references, barcodes, parsed.hasHeader);
    }
    if (target === 'entries') {
      const parsed = parseEntriesForWizardText(rawText);
      return buildEntryPreviewRows(parsed.rows, references, entries, parsed.hasHeader);
    }
    return buildJsonBackupPreviewRows(rawText, references, barcodes, entries);
  }, [xlsxBundle, target, rawText, references, barcodes, entries]);

  const clearSource = () => {
    setFileName(null);
    setRawText('');
    setXlsxBundle(null);
    setSourceError(null);
    setExecutionError(null);
  };

  const handleSelectTarget = (nextTarget: UnifiedImportTarget) => {
    if (nextTarget === target) return;
    setTarget(nextTarget);
    clearSource();
    setStep(1);
    setReport(null);
  };

  const handleSelectInputMode = (nextMode: UnifiedImportInputMode) => {
    if (nextMode === inputMode) return;
    setInputMode(nextMode);
    setSourceError(null);
    if (nextMode === 'clipboard' && xlsxBundle) {
      setXlsxBundle(null);
      setFileName(null);
    }
  };

  const handleFileSelected = async (file: File) => {
    setSourceError(null);
    setExecutionError(null);

    if (file.size > MAX_IMPORT_FILE_BYTES) {
      clearSource();
      setSourceError(`Le fichier « ${file.name} » dépasse la limite autorisée de 10 Mo.`);
      return;
    }
    if (file.size === 0) {
      clearSource();
      setSourceError(`Le fichier « ${file.name} » est vide.`);
      return;
    }

    const lower = file.name.toLowerCase();
    const isXlsx = lower.endsWith('.xlsx');
    const isJson = lower.endsWith('.json');

    if (target === 'json_backup' && !isJson) {
      clearSource();
      setSourceError('Pour la cible Sauvegarde JSON, sélectionnez un fichier .json.');
      return;
    }
    if (target !== 'json_backup' && isJson) {
      clearSource();
      setSourceError(
        'Fichier .json détecté : sélectionnez la cible « Sauvegarde JSON » ou importez un fichier .xlsx / .csv / .tsv.'
      );
      return;
    }

    setFileName(file.name);

    if (isXlsx) {
      setIsReadingFile(true);
      setRawText('');
      try {
        if (target === 'references') {
          const parsed = await parseStockForWizardXlsx(file);
          setXlsxBundle({ target: 'references', rows: parsed.rows, hasHeader: parsed.hasHeader });
          if (parsed.rows.length === 0) {
            setSourceError(`Aucune ligne détectée dans « ${file.name} ».`);
          }
        } else if (target === 'barcodes') {
          const parsed = await parseBarcodesForWizardXlsx(file);
          setXlsxBundle({ target: 'barcodes', rows: parsed.rows, hasHeader: parsed.hasHeader });
          if (parsed.rows.length === 0) {
            setSourceError(`Aucune ligne détectée dans « ${file.name} ».`);
          }
        } else if (target === 'entries') {
          const parsed = await parseEntriesForWizardXlsx(file);
          setXlsxBundle({ target: 'entries', rows: parsed.rows, hasHeader: parsed.hasHeader });
          if (parsed.rows.length === 0) {
            setSourceError(`Aucune ligne détectée dans « ${file.name} ».`);
          }
        }
      } catch {
        setXlsxBundle(null);
        setFileName(null);
        setSourceError(
          `Impossible de lire le classeur Excel « ${file.name} ». Vérifiez qu’il s’agit d’un fichier .xlsx valide.`
        );
      } finally {
        setIsReadingFile(false);
      }
      return;
    }

    // Fichier texte CSV / TSV / TXT / JSON
    setXlsxBundle(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawText(reader.result);
      } else {
        setRawText('');
        setFileName(null);
        setSourceError(`Impossible de décoder le fichier « ${file.name} » en UTF-8.`);
      }
    };
    reader.onerror = () => {
      setRawText('');
      setFileName(null);
      setSourceError(`Erreur lors de la lecture du fichier « ${file.name} ».`);
    };
    reader.readAsText(file, 'UTF-8');
  };

  const handleInsertSample = () => {
    setSourceError(null);
    setXlsxBundle(null);
    setFileName(null);
    if (target === 'json_backup') {
      const samplePayload = inventoryRepo.exportBackupPayload();
      setRawText(JSON.stringify(samplePayload, null, 2));
      return;
    }
    const meta = IMPORT_TARGET_OPTIONS.find((o) => o.id === target);
    setRawText(meta?.sampleContent ?? '');
  };

  const handleDownloadTemplate = () => {
    const meta = IMPORT_TARGET_OPTIONS.find((o) => o.id === target);
    if (!meta) return;
    if (target === 'json_backup') {
      const payload = inventoryRepo.exportBackupPayload();
      downloadTextFile(meta.templateFilename, JSON.stringify(payload, null, 2));
      return;
    }
    downloadTextFile(meta.templateFilename, '\uFEFF' + meta.sampleContent);
  };

  const hasDataReady =
    Boolean(xlsxBundle && xlsxBundle.target === target && xlsxBundle.rows.length > 0) ||
    rawText.trim().length > 0;

  const fileRowCount =
    xlsxBundle && xlsxBundle.target === target
      ? xlsxBundle.rows.length
      : fileName && rawText.trim()
      ? previewResult.rows.length
      : null;

  const handleGoToStep2 = () => {
    if (!hasDataReady || isReadingFile) return;

    if (
      previewResult.fatalErrors.length === 0 &&
      previewResult.rows.length === 0
    ) {
      setSourceError('Aucune ligne exploitable n’a été détectée dans la source fournie.');
      return;
    }

    // Pré-sélectionner toutes les lignes valides (Créations & Mises à jour)
    const initialSelected = new Set<string>();
    for (const row of previewResult.rows) {
      if (row.status === 'create' || row.status === 'update') {
        initialSelected.add(row.rowKey);
      }
    }
    setSelectedRowKeys(initialSelected);
    setExcludeInvalidRows(false);
    setExecutionError(null);
    setStep(2);
  };

  const handleToggleRow = (rowKey: string) => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const handleToggleAllVisibleValid = (rowKeys: string[], select: boolean) => {
    setSelectedRowKeys((prev) => {
      const next = new Set(prev);
      for (const k of rowKeys) {
        if (select) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  };

  const handleExecute = () => {
    const res = executeUnifiedImport({
      target,
      previewRows: previewResult.rows,
      selectedRowKeys,
      excludeInvalidRows,
    });
    if (!res.ok) {
      setExecutionError(res.error);
      return;
    }
    setExecutionError(null);
    setReport(res.report);
    setStep(3);
    onDataImported();
  };

  const handleStartNewImport = () => {
    clearSource();
    setSelectedRowKeys(new Set());
    setExcludeInvalidRows(false);
    setReport(null);
    setStep(1);
  };

  const stepsMeta: Array<{ id: WizardStep; title: string; subtitle: string }> = [
    { id: 1, title: '1. Source & Méthode', subtitle: 'Table cible et fichier / collage' },
    { id: 2, title: '2. Prévisualisation & Contrôle', subtitle: 'Règles de gestion, diff et filtres' },
    { id: 3, title: '3. Exécution & Rapport', subtitle: 'Mise à jour sur place et bilan' },
  ];

  return (
    <section
      aria-labelledby="import-wizard-heading"
      className="bg-surface border border-border-hairline rounded-md overflow-hidden"
    >
      {/* En-tête ERP sobre */}
      <div className="px-5 py-4 border-b border-border-hairline bg-surface flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 id="import-wizard-heading" className="text-base font-semibold text-ink">
            Assistant d’importation et de contrôle d’intégrité
          </h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Importez ou collez vos données vers <span className="font-mono">stock_references</span>,{' '}
            <span className="font-mono">product_barcodes</span>,{' '}
            <span className="font-mono">inventory_entries</span> ou une sauvegarde JSON sans perte d’historique.
          </p>
        </div>

        {/* Stepper horizontal style Odoo / SAP */}
        <nav
          aria-label="Étapes de l'assistant d'importation"
          className="grid grid-cols-1 sm:grid-cols-3 border border-border-hairline rounded-md divide-y sm:divide-y-0 sm:divide-x divide-border-hairline bg-surface-subtle/60 shrink-0"
        >
          {stepsMeta.map((s) => {
            const isActive = step === s.id;
            const isCompleted = step > s.id;
            const isClickable =
              (s.id === 1 && step !== 3) ||
              (s.id === 2 && step === 1 && hasDataReady && !isReadingFile);

            return (
              <button
                key={s.id}
                type="button"
                disabled={!isClickable && !isActive}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => {
                  if (s.id === 1 && step === 2) setStep(1);
                  else if (s.id === 2 && step === 1 && hasDataReady) handleGoToStep2();
                }}
                className={`px-3.5 py-2 text-left transition-colors flex items-center gap-2.5 ${
                  isActive
                    ? 'bg-surface text-primary'
                    : isCompleted
                    ? 'bg-surface text-secondary'
                    : 'text-ink-muted'
                } ${isClickable ? 'cursor-pointer hover:bg-surface' : 'cursor-default'}`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[11px] font-mono font-bold flex items-center justify-center shrink-0 ${
                    isActive
                      ? 'bg-primary text-primary-fg'
                      : isCompleted
                      ? 'bg-secondary text-secondary-fg'
                      : 'bg-surface border border-border-hairline text-ink-muted'
                  }`}
                >
                  {isCompleted ? <Check className="w-3 h-3" /> : s.id}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold whitespace-nowrap">{s.title}</div>
                  <div className="text-[11px] text-ink-muted truncate hidden xl:block">
                    {s.subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Corps de l'étape active */}
      <div className="p-5 sm:p-6">
        {step === 1 && (
          <ImportStepSource
            target={target}
            inputMode={inputMode}
            fileName={fileName}
            fileRowCount={fileRowCount}
            rawText={rawText}
            isReadingFile={isReadingFile}
            sourceError={sourceError}
            hasDataReady={hasDataReady}
            onSelectTarget={handleSelectTarget}
            onSelectInputMode={handleSelectInputMode}
            onFileSelected={handleFileSelected}
            onClearFile={clearSource}
            onRawTextChange={(text) => {
              setRawText(text);
              setXlsxBundle(null);
              setFileName(null);
              setSourceError(null);
            }}
            onInsertSample={handleInsertSample}
            onDownloadTemplate={handleDownloadTemplate}
            onNextStep={handleGoToStep2}
          />
        )}

        {step === 2 && (
          <ImportStepPreview
            target={target}
            previewRows={previewResult.rows}
            fatalErrors={previewResult.fatalErrors}
            selectedRowKeys={selectedRowKeys}
            excludeInvalidRows={excludeInvalidRows}
            executionError={executionError}
            onToggleRow={handleToggleRow}
            onToggleAllVisibleValid={handleToggleAllVisibleValid}
            onToggleExcludeInvalidRows={(exclude) => {
              setExcludeInvalidRows(exclude);
              setExecutionError(null);
            }}
            onBackStep={() => {
              setExecutionError(null);
              setStep(1);
            }}
            onExecute={handleExecute}
          />
        )}

        {step === 3 && report && (
          <ImportStepReport
            report={report}
            onStartNewImport={handleStartNewImport}
          />
        )}
      </div>
    </section>
  );
};
