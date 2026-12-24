/**
 * @fileoverview Fenêtre modale d'import par fichier (.xlsx, .csv, .tsv, .txt) ou collage tabulaire
 * intégrant le contrôle des doublons internes (Étape A), la comparaison diff avant écrasement (Étape B)
 * et la mise à jour sur place sans rupture de clés étrangères (Étape C).
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
  Link2,
  Upload,
  X,
} from 'lucide-react';
import { downloadTextFile } from '../../services/exportService';
import { inventoryRepo } from '../../services/inventoryRepository';
import {
  BarcodeImportSummary,
  StockImportSummary,
} from '../../types/inventory';
import {
  parseBarcodeImportText,
  parseBarcodeXlsxFile,
  ParsedBarcodeImportRow,
  ParsedStockImportRow,
  parseStockImportText,
  parseStockXlsxFile,
  StockParseError,
} from '../../utils/csvParser';
import { normalizeCode } from '../../utils/codeUtils';

/** Mode d'import pris en charge par la modale. */
export type ImportModalMode = 'stock' | 'barcodes';

/** Taille maximale autorisée pour un fichier d'import (10 Mo). */
const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Propriétés du composant {@link ImportModal}.
 */
export interface ImportModalProps {
  /** Détermine le format attendu : import de stock (`'stock'`) ou multi-codes-barres (`'barcodes'`). */
  mode: ImportModalMode;
  /** Callback de fermeture de la modale. */
  onClose: () => void;
  /** Callback notifiant l'application qu'un import a modifié la base locale. */
  onImported: () => void;
}

const SAMPLE_STOCK_CSV = `Emplacement;Code Article;Désignation;Stock Théorique;Code-Barre
A-01-05;ART-201;Vanne boisseau sphérique 1/2";14;3760999002011
A-01-06;ART-202;Manomètre glycérine 0-10 bar;6;3760999002028
B-02-01;ART-203;Joint torique Viton 24x3 (Sachet 25);40;3760999002035`;

const SAMPLE_BARCODES_CSV = `Code Article;Code-Barre;Quantité Colis
ART-101;EAN-ALT-6204;1
ART-101;CARTON-20-6204;20
ART-102;FOURN-M12-998;1
ART-102;LOT-M12-X5;5`;

interface ParsedStockBundle {
  rows: ParsedStockImportRow[];
  hasHeader: boolean;
  errors: StockParseError[];
}

interface ParsedBarcodeBundle {
  rows: ParsedBarcodeImportRow[];
  hasHeader: boolean;
}

/**
 * Modale d'import Excel/CSV avec pipeline strict en 3 étapes :
 * - Étape A : détection des doublons internes au fichier avant comparaison ;
 * - Étape B : tableau comparatif des champs modifiés (Ancienne valeur → Nouvelle valeur) avec sélection ;
 * - Étape C : mise à jour sur place conservant l'identifiant d'origine (`ref.id`).
 */
export const ImportModal: React.FC<ImportModalProps> = ({
  mode,
  onClose,
  onImported,
}) => {
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [isReadingFile, setIsReadingFile] = useState(false);

  const [xlsxStockResult, setXlsxStockResult] = useState<ParsedStockBundle | null>(null);
  const [xlsxBarcodeResult, setXlsxBarcodeResult] = useState<ParsedBarcodeBundle | null>(null);

  const [selectedOverwriteCodes, setSelectedOverwriteCodes] = useState<Set<string>>(new Set());

  const [stockSummary, setStockSummary] = useState<StockImportSummary | null>(null);
  const [stockConflicts, setStockConflicts] = useState<string[]>([]);
  const [barcodeSummary, setBarcodeSummary] = useState<BarcodeImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const parsedStock = useMemo<ParsedStockBundle | null>(() => {
    if (mode !== 'stock') return null;
    if (xlsxStockResult) return xlsxStockResult;
    if (!rawText.trim()) return null;
    return parseStockImportText(rawText);
  }, [mode, rawText, xlsxStockResult]);

  const parsedBarcodes = useMemo<ParsedBarcodeBundle | null>(() => {
    if (mode !== 'barcodes') return null;
    if (xlsxBarcodeResult) return xlsxBarcodeResult;
    if (!rawText.trim()) return null;
    return parseBarcodeImportText(rawText);
  }, [mode, rawText, xlsxBarcodeResult]);

  const stockPreview = useMemo(() => {
    if (mode !== 'stock' || !parsedStock || parsedStock.rows.length === 0) return null;
    return inventoryRepo.previewStockImport(parsedStock.rows);
  }, [mode, parsedStock]);

  const barcodePreview = useMemo(() => {
    if (mode !== 'barcodes' || !parsedBarcodes || parsedBarcodes.rows.length === 0) return null;
    return inventoryRepo.previewBarcodeImport(parsedBarcodes.rows);
  }, [mode, parsedBarcodes]);

  // Sélectionner par défaut toutes les lignes modifiées détectées à chaque changement de source
  const modifiedCodesSignature = useMemo(() => {
    if (!stockPreview) return '';
    return stockPreview.modifiedRows
      .map((m) => m.existingRef.code_article)
      .join('|');
  }, [stockPreview]);

  useEffect(() => {
    if (!stockPreview) {
      setSelectedOverwriteCodes(new Set());
      return;
    }
    setSelectedOverwriteCodes(
      new Set(stockPreview.modifiedRows.map((m) => m.existingRef.code_article))
    );
  }, [modifiedCodesSignature, stockPreview]);

  const resetResults = () => {
    setStockSummary(null);
    setStockConflicts([]);
    setBarcodeSummary(null);
    setImportError(null);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    resetResults();

    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setFileName(null);
      setRawText('');
      setXlsxStockResult(null);
      setXlsxBarcodeResult(null);
      setImportError(
        `Le fichier « ${file.name} » dépasse la taille maximale autorisée (10 Mo).`
      );
      return;
    }

    if (file.size === 0) {
      setFileName(null);
      setRawText('');
      setXlsxStockResult(null);
      setXlsxBarcodeResult(null);
      setImportError(`Le fichier « ${file.name} » est vide.`);
      return;
    }

    setFileName(file.name);
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');

    if (isXlsx) {
      setIsReadingFile(true);
      setRawText('');
      try {
        if (mode === 'stock') {
          const parsed = await parseStockXlsxFile(file);
          setXlsxStockResult(parsed);
          setXlsxBarcodeResult(null);
          if (parsed.rows.length === 0 && parsed.errors.length === 0) {
            setImportError(`Aucune ligne exploitable trouvée dans le classeur « ${file.name} ».`);
          }
        } else {
          const parsed = await parseBarcodeXlsxFile(file);
          setXlsxBarcodeResult(parsed);
          setXlsxStockResult(null);
          if (parsed.rows.length === 0) {
            setImportError(`Aucune association code-barre trouvée dans « ${file.name} ».`);
          }
        }
      } catch {
        setXlsxStockResult(null);
        setXlsxBarcodeResult(null);
        setFileName(null);
        setImportError(
          `Impossible de lire le fichier Excel « ${file.name} ». Vérifiez qu'il s'agit bien d'un classeur .xlsx valide.`
        );
      } finally {
        setIsReadingFile(false);
      }
      return;
    }

    // Fichier texte CSV / TSV / TXT
    setXlsxStockResult(null);
    setXlsxBarcodeResult(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawText(reader.result);
      } else {
        setRawText('');
        setFileName(null);
        setImportError(`Impossible de décoder le fichier « ${file.name} » en texte UTF-8.`);
      }
    };
    reader.onerror = () => {
      setRawText('');
      setFileName(null);
      setImportError(`Erreur lors de la lecture du fichier « ${file.name} ».`);
    };
    reader.readAsText(file, 'UTF-8');
  };

  const stockParseErrors = mode === 'stock' ? parsedStock?.errors ?? [] : [];
  const hasStockValidationErrors = stockParseErrors.length > 0;

  const internalDuplicates =
    mode === 'stock'
      ? stockPreview?.internalDuplicates ?? []
      : barcodePreview?.internalDuplicates ?? [];
  const hasInternalDuplicates = internalDuplicates.length > 0;

  const toggleOverwriteCode = (code: string) => {
    const normalized = normalizeCode(code);
    setSelectedOverwriteCodes((prev) => {
      const next = new Set(prev);
      if (next.has(normalized)) {
        next.delete(normalized);
      } else {
        next.add(normalized);
      }
      return next;
    });
  };

  const toggleAllOverwriteCodes = () => {
    if (!stockPreview) return;
    const allCodes = stockPreview.modifiedRows.map((m) => m.existingRef.code_article);
    const allSelected =
      allCodes.length > 0 && allCodes.every((c) => selectedOverwriteCodes.has(c));
    if (allSelected) {
      setSelectedOverwriteCodes(new Set());
    } else {
      setSelectedOverwriteCodes(new Set(allCodes));
    }
  };

  const handleExecuteImport = () => {
    if (hasInternalDuplicates) {
      setImportError(
        'Étape A bloquante : supprimez les doublons internes détectés dans le fichier avant de poursuivre.'
      );
      return;
    }

    if (mode === 'stock' && parsedStock && parsedStock.rows.length > 0) {
      if (parsedStock.errors.length > 0) {
        setImportError(
          'Import bloqué : corrigez les valeurs négatives de stock théorique signalées ci-dessous.'
        );
        return;
      }
      const result = inventoryRepo.applyStockImport(
        parsedStock.rows,
        selectedOverwriteCodes
      );
      if (!result.ok) {
        setImportError(result.error);
        setStockSummary(null);
        return;
      }
      setImportError(null);
      setStockSummary(result.summary);
      setStockConflicts(result.conflicts);
      onImported();
    } else if (mode === 'barcodes' && parsedBarcodes && parsedBarcodes.rows.length > 0) {
      const result = inventoryRepo.importBarcodeRows(parsedBarcodes.rows);
      if (!result.ok) {
        setImportError(result.error);
        setBarcodeSummary(null);
        return;
      }
      setImportError(null);
      setBarcodeSummary(result.summary);
      onImported();
    }
  };

  const handleDownloadTemplate = () => {
    if (mode === 'stock') {
      downloadTextFile('modele_import_stock.csv', '\uFEFF' + SAMPLE_STOCK_CSV);
    } else {
      downloadTextFile('modele_import_codes_barres.csv', '\uFEFF' + SAMPLE_BARCODES_CSV);
    }
  };

  const rowCount =
    mode === 'stock'
      ? parsedStock?.rows.length ?? 0
      : parsedBarcodes?.rows.length ?? 0;

  const hasDiffSelection =
    mode === 'stock' &&
    stockPreview !== null &&
    stockPreview.modifiedRows.length > 0;

  const nothingToApplyInStock =
    mode === 'stock' &&
    stockPreview !== null &&
    stockPreview.newRows.length === 0 &&
    selectedOverwriteCodes.size === 0;

  const nothingToApplyInBarcodes =
    mode === 'barcodes' &&
    barcodePreview !== null &&
    barcodePreview.toAdd.length === 0;

  const isSubmitDisabled =
    isReadingFile ||
    rowCount === 0 ||
    hasStockValidationErrors ||
    hasInternalDuplicates ||
    (mode === 'stock' ? nothingToApplyInStock : nothingToApplyInBarcodes);

  const submitLabel = (() => {
    if (mode === 'stock') {
      if (hasDiffSelection && selectedOverwriteCodes.size > 0) {
        return "Valider l'écrasement";
      }
      if (stockPreview && stockPreview.newRows.length > 0) {
        return `Importer ${stockPreview.newRows.length} nouveau(x) article(s)`;
      }
      if (hasDiffSelection) {
        return "Valider l'écrasement";
      }
      return `Importer ${rowCount} article${rowCount > 1 ? 's' : ''}`;
    }
    const addCount = barcodePreview?.toAdd.length ?? rowCount;
    return `Importer ${addCount} code${addCount > 1 ? 's' : ''}-barres`;
  })();

  const allModifiedSelected =
    stockPreview !== null &&
    stockPreview.modifiedRows.length > 0 &&
    stockPreview.modifiedRows.every((m) =>
      selectedOverwriteCodes.has(m.existingRef.code_article)
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="bg-surface border border-border-hairline rounded-lg w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        {/* En-tête */}
        <div className="px-6 py-4 border-b border-border-hairline flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-md bg-secondary/10 text-secondary flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 id="import-modal-title" className="text-base font-semibold text-ink">
                {mode === 'stock'
                  ? 'Importer Stock Inventaire (Excel / CSV)'
                  : 'Importer Codes-Barres (Multi-Codes)'}
              </h2>
              <p className="text-xs text-ink-muted">
                {mode === 'stock'
                  ? 'Colonnes : Emplacement ; Code Article ; Désignation ; Stock Théorique (et Code-Barre optionnel)'
                  : 'Plusieurs lignes peuvent partager le même Code Article avec des Codes-Barres distincts'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre d'import"
            className="p-1.5 text-ink-muted hover:text-ink rounded-md hover:bg-surface-subtle cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Contenu */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Sélection fichier + modèle */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-secondary-fg bg-secondary hover:bg-secondary-hover rounded-md transition-colors cursor-pointer whitespace-nowrap">
              <Upload className="w-4 h-4" />
              <span>
                {isReadingFile
                  ? 'Lecture Excel en cours...'
                  : 'Choisir un fichier (.xlsx, .csv, .tsv, .txt)'}
              </span>
              <input
                type="file"
                accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,text/plain"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>

            <div className="flex items-center gap-4 text-xs">
              {fileName && (
                <span className="font-mono text-ink">
                  Fichier : {fileName}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setXlsxStockResult(null);
                  setXlsxBarcodeResult(null);
                  setFileName(null);
                  setRawText(mode === 'stock' ? SAMPLE_STOCK_CSV : SAMPLE_BARCODES_CSV);
                  resetResults();
                }}
                className="text-primary font-medium hover:underline cursor-pointer whitespace-nowrap"
              >
                Insérer un exemple
              </button>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="text-secondary font-medium hover:underline cursor-pointer whitespace-nowrap"
              >
                Télécharger modèle CSV
              </button>
            </div>
          </div>

          {/* Zone de collage tabulaire */}
          {!xlsxStockResult && !xlsxBarcodeResult ? (
            <div>
              <label className="block text-xs font-medium text-ink-muted mb-1.5">
                Ou collez directement vos lignes depuis Excel / LibreOffice / Odoo (séparateur{' '}
                <span className="font-mono">;</span>, <span className="font-mono">,</span> ou tabulation) :
              </label>
              <textarea
                rows={5}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setFileName(null);
                  resetResults();
                }}
                placeholder={
                  mode === 'stock'
                    ? 'Emplacement;Code Article;Désignation;Stock Théorique\nA-01-02;ART-101;Roulement SKF 6204;24'
                    : 'Code Article;Code-Barre;Quantité Colis\nART-101;3760123450011;1\nART-101;BOX-6204-10;10'
                }
                className="w-full p-3 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
              />
            </div>
          ) : (
            <div className="px-4 py-3 bg-surface-subtle border border-border-hairline rounded-md flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-ink">
                <FileSpreadsheet className="w-4 h-4 text-secondary shrink-0" />
                <span className="tabular-nums">
                  Classeur Excel chargé : <span className="font-mono font-semibold">{fileName}</span>{' '}
                  ({rowCount} ligne{rowCount > 1 ? 's' : ''} analysée{rowCount > 1 ? 's' : ''})
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setXlsxStockResult(null);
                  setXlsxBarcodeResult(null);
                  setFileName(null);
                  resetResults();
                }}
                className="text-ink-muted hover:text-ink font-medium cursor-pointer whitespace-nowrap"
              >
                Effacer le fichier
              </button>
            </div>
          )}

          {/* Erreurs de validation CSV/Excel (stock théorique négatif) */}
          {hasStockValidationErrors && !stockSummary && (
            <div
              role="alert"
              className="p-4 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
              <div className="text-sm text-danger-ink space-y-1">
                <div className="font-semibold tabular-nums">
                  Stock théorique négatif interdit ({stockParseErrors.length} ligne
                  {stockParseErrors.length > 1 ? 's' : ''})
                </div>
                <ul className="text-xs text-danger-sub space-y-0.5 font-mono">
                  {stockParseErrors.slice(0, 5).map((err) => (
                    <li key={`${err.lineNumber}-${err.code_article}`}>{err.message}</li>
                  ))}
                  {stockParseErrors.length > 5 && (
                    <li>
                      … et {stockParseErrors.length - 5} autre(s) ligne(s) en erreur.
                    </li>
                  )}
                </ul>
              </div>
            </div>
          )}

          {/* ÉTAPE A : Contrôle des doublons internes au fichier */}
          {rowCount > 0 && !stockSummary && !barcodeSummary && (
            hasInternalDuplicates ? (
              <div
                role="alert"
                className="p-4 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-3"
              >
                <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
                <div className="text-sm text-danger-ink space-y-1.5 flex-1">
                  <div className="font-semibold tabular-nums">
                    Étape A : Doublons internes détectés dans le fichier ({internalDuplicates.length})
                  </div>
                  <p className="text-xs text-danger-sub">
                    Un même code article ou code-barre apparaît plusieurs fois dans le fichier importé. Corrigez ces lignes avant toute comparaison ou mise à jour :
                  </p>
                  <ul className="text-xs font-mono text-danger-sub space-y-1">
                    {internalDuplicates.slice(0, 12).map((dup) => (
                      <li key={`${dup.field}-${dup.value}`}>
                        {dup.field === 'code_article' ? 'Code Article' : 'Code-Barre'} « {dup.value} » → Lignes{' '}
                        {dup.lineNumbers.join(', ')}
                      </li>
                    ))}
                    {internalDuplicates.length > 12 && (
                      <li>… et {internalDuplicates.length - 12} autre(s) doublon(s).</li>
                    )}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="px-4 py-2.5 bg-success-bg border border-success/30 rounded-md flex items-center gap-2.5 text-xs text-success-ink">
                <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
                <span>
                  <strong className="font-semibold">Étape A :</strong> Aucun doublon interne (code article ou code-barre) détecté sur <span className="font-mono tabular-nums">{rowCount}</span> ligne{rowCount > 1 ? 's' : ''}.
                </span>
              </div>
            )
          )}

          {/* ÉTAPE B (Stock) : Comparaison & Diff avant écrasement */}
          {mode === 'stock' &&
            stockPreview &&
            !hasInternalDuplicates &&
            !hasStockValidationErrors &&
            !stockSummary && (
              <div className="space-y-4">
                {/* Compteurs comparatifs */}
                <div className="border border-border-hairline rounded-md bg-surface-subtle/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="font-semibold text-ink">
                    Étape B : Comparaison avec la base existante
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                    <span className="text-secondary font-semibold">
                      {stockPreview.newRows.length} nouveau(x)
                    </span>
                    <span className="text-warning font-semibold">
                      {stockPreview.modifiedRows.length} modifié(s)
                    </span>
                    <span className="text-ink-muted">
                      {stockPreview.unchangedCount} inchangé(s)
                    </span>
                  </div>
                </div>

                {/* Tableau Diff des lignes modifiées avec cases à cocher */}
                {stockPreview.modifiedRows.length > 0 && (
                  <div className="border border-border-hairline rounded-md overflow-hidden">
                    <div className="px-4 py-2.5 bg-surface-subtle border-b border-border-hairline flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-ink tabular-nums">
                        Modifications détectées à valider ({selectedOverwriteCodes.size}/
                        {stockPreview.modifiedRows.length} sélectionnée
                        {selectedOverwriteCodes.size > 1 ? 's' : ''})
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-ink-muted">
                        <Link2 className="w-3.5 h-3.5 text-secondary shrink-0" />
                        <span>Mise à jour sur place : identifiants internes conservés (liens intacts)</span>
                      </span>
                    </div>

                    <div className="overflow-x-auto max-h-64 overflow-y-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="sticky top-0 bg-surface-subtle border-b border-border-hairline text-ink-muted">
                          <tr>
                            <th scope="col" className="py-2 px-3 w-10 text-center">
                              <input
                                type="checkbox"
                                checked={allModifiedSelected}
                                onChange={toggleAllOverwriteCodes}
                                aria-label="Sélectionner toutes les modifications"
                                className="rounded border-border-hairline accent-primary cursor-pointer"
                              />
                            </th>
                            <th scope="col" className="py-2 px-2.5 font-mono w-14">Ligne</th>
                            <th scope="col" className="py-2 px-3 whitespace-nowrap">Code Article</th>
                            <th scope="col" className="py-2 px-3 min-w-[260px]">
                              Ancienne valeur → Nouvelle valeur
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-hairline/70">
                          {stockPreview.modifiedRows.map((item) => {
                            const code = item.existingRef.code_article;
                            const isChecked = selectedOverwriteCodes.has(code);
                            return (
                              <tr
                                key={`${item.existingRef.id}-${item.lineNumber}`}
                                className={isChecked ? 'bg-primary/5' : 'opacity-70'}
                              >
                                <td className="py-2 px-3 text-center align-top">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleOverwriteCode(code)}
                                    aria-label={`Mettre à jour ${code}`}
                                    className="rounded border-border-hairline accent-primary cursor-pointer mt-0.5"
                                  />
                                </td>
                                <td className="py-2 px-2.5 font-mono text-ink-muted tabular-nums align-top">
                                  L.{item.lineNumber}
                                </td>
                                <td className="py-2 px-3 align-top whitespace-nowrap">
                                  <div className="font-mono font-semibold text-primary">
                                    {code}
                                  </div>
                                  <div className="text-[11px] font-mono text-ink-muted">
                                    ID conservé : {item.existingRef.id}
                                  </div>
                                </td>
                                <td className="py-2 px-3 align-top space-y-1">
                                  {item.diffs.map((diff) => (
                                    <div
                                      key={diff.field}
                                      className="flex flex-wrap items-center gap-1.5"
                                    >
                                      <span className="font-medium text-ink-muted min-w-[105px]">
                                        {diff.label} :
                                      </span>
                                      <span className="font-mono text-danger line-through">
                                        {diff.oldValue}
                                      </span>
                                      <ArrowRight className="w-3 h-3 text-ink-muted shrink-0" />
                                      <span className="font-mono font-semibold text-success">
                                        {diff.newValue}
                                      </span>
                                    </div>
                                  ))}
                                  {item.barcodeConflict && (
                                    <div className="text-danger font-medium">
                                      Conflit code-barre :{' '}
                                      <span className="font-mono">{item.barcodeConflict}</span> (non
                                      réattribué)
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Aperçu des nouveaux articles éventuels */}
                {stockPreview.newRows.length > 0 && (
                  <div className="border border-border-hairline rounded-md overflow-hidden">
                    <div className="px-4 py-2 bg-surface-subtle border-b border-border-hairline flex items-center justify-between text-xs">
                      <span className="font-semibold text-ink">
                        Aperçu des nouveaux articles à créer
                      </span>
                      <span className="font-mono tabular-nums text-ink-muted">
                        {stockPreview.newRows.length} création{stockPreview.newRows.length > 1 ? 's' : ''}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-border-hairline text-ink-muted">
                            <th scope="col" className="py-2 px-2.5 text-center font-mono w-12">L.</th>
                            <th scope="col" className="py-2 px-3">Emplacement</th>
                            <th scope="col" className="py-2 px-3">Code Article</th>
                            <th scope="col" className="py-2 px-3">Désignation</th>
                            <th scope="col" className="py-2 px-3 text-right">Stock Théo.</th>
                            <th scope="col" className="py-2 px-3">Code-Barre</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-hairline/60">
                          {stockPreview.newRows.slice(0, 6).map(({ lineNumber, row }) => (
                            <tr key={`${lineNumber}-${row.code_article}`}>
                              <td className="py-1.5 px-2.5 text-center font-mono text-ink-muted tabular-nums">
                                {lineNumber}
                              </td>
                              <td className="py-1.5 px-3 font-mono text-ink">
                                {row.emplacement || '—'}
                              </td>
                              <td className="py-1.5 px-3 font-mono font-semibold text-primary">
                                {normalizeCode(row.code_article)}
                              </td>
                              <td className="py-1.5 px-3 text-ink truncate max-w-[200px]">
                                {row.designation || '—'}
                              </td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums text-ink">
                                {row.stock_theorique}
                              </td>
                              <td className="py-1.5 px-3 font-mono text-ink-muted">
                                {row.barcode || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {stockPreview.newRows.length === 0 &&
                  stockPreview.modifiedRows.length === 0 &&
                  stockPreview.unchangedCount > 0 && (
                    <div className="px-4 py-3 bg-surface-subtle border border-border-hairline rounded-md text-xs text-ink-muted">
                      Toutes les lignes du fichier correspondent déjà exactement aux articles enregistrés en base. Aucune mise à jour nécessaire.
                    </div>
                  )}
              </div>
            )}

          {/* ÉTAPE B (Codes-barres) : Aperçu et détection base */}
          {mode === 'barcodes' &&
            barcodePreview &&
            !hasInternalDuplicates &&
            !barcodeSummary && (
              <div className="space-y-3">
                <div className="border border-border-hairline rounded-md bg-surface-subtle/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="font-semibold text-ink">
                    Étape B : Comparaison avec les références et codes-barres existants
                  </div>
                  <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                    <span className="text-secondary font-semibold">
                      {barcodePreview.toAdd.length} à ajouter
                    </span>
                    <span className="text-ink-muted">
                      {barcodePreview.duplicatesInDb} déjà en base
                    </span>
                    {barcodePreview.unknownReferences.length > 0 && (
                      <span className="text-warning font-semibold">
                        {barcodePreview.unknownReferences.length} réf. introuvable(s)
                      </span>
                    )}
                    {barcodePreview.conflictsInDb.length > 0 && (
                      <span className="text-danger font-semibold">
                        {barcodePreview.conflictsInDb.length} conflit(s)
                      </span>
                    )}
                  </div>
                </div>

                {barcodePreview.toAdd.length > 0 && (
                  <div className="border border-border-hairline rounded-md overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-border-hairline text-ink-muted bg-surface-subtle">
                            <th scope="col" className="py-2 px-2.5 text-center font-mono w-12">L.</th>
                            <th scope="col" className="py-2 px-3">Code Article</th>
                            <th scope="col" className="py-2 px-3">Code-Barre</th>
                            <th scope="col" className="py-2 px-3 text-right">Qté Colis</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-hairline/60">
                          {barcodePreview.toAdd.slice(0, 6).map(({ lineNumber, row }) => (
                            <tr key={`${lineNumber}-${row.barcode}`}>
                              <td className="py-1.5 px-2.5 text-center font-mono text-ink-muted tabular-nums">
                                {lineNumber}
                              </td>
                              <td className="py-1.5 px-3 font-mono font-semibold text-primary">
                                {normalizeCode(row.code_article)}
                              </td>
                              <td className="py-1.5 px-3 font-mono text-ink">
                                {normalizeCode(row.barcode)}
                              </td>
                              <td className="py-1.5 px-3 text-right font-mono tabular-nums text-ink">
                                {row.quantite_colis}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

          {/* Erreur d'écriture / blocage */}
          {importError && (
            <div
              role="alert"
              className="p-4 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
              <div className="text-sm text-danger-ink space-y-1">
                <div className="font-semibold">Échec de l’import</div>
                <div className="text-xs text-danger-sub">{importError}</div>
              </div>
            </div>
          )}

          {/* Résumé d'exécution (Étape C) */}
          {stockSummary && (
            <div className="p-4 bg-success-bg border border-success/30 rounded-md flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
              <div className="text-sm text-success-ink space-y-1.5">
                <div className="font-semibold">Import du stock terminé (intégrité relationnelle préservée)</div>
                <div className="text-xs font-mono tabular-nums">
                  {stockSummary.createdRefs} créée(s) · {stockSummary.updatedRefs} mise(s) à jour sur place · {stockSummary.addedBarcodes} code(s)-barre(s) associé(s)
                  {stockSummary.ignoredRows > 0 ? ` · ${stockSummary.ignoredRows} ignorée(s)` : ''}
                </div>
                <div className="text-xs">
                  Étape C : Tous les identifiants existants de <span className="font-mono">stock_references</span> ont été conservés — 100 % des liens avec <span className="font-mono">product_barcodes</span> et <span className="font-mono">inventory_entries</span> sont intacts.
                </div>
                {stockConflicts.length > 0 && (
                  <div className="text-xs text-warning-ink tabular-nums">
                    Codes-barres en conflit ignorés ({stockConflicts.length}) :{' '}
                    <span className="font-mono">{stockConflicts.slice(0, 5).join(', ')}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {barcodeSummary && (
            <div className="p-4 bg-success-bg border border-success/30 rounded-md flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
              <div className="text-sm text-success-ink space-y-1">
                <div className="font-semibold">Import des codes-barres terminé</div>
                <div className="text-xs font-mono tabular-nums">
                  {barcodeSummary.added} ajouté(s) · {barcodeSummary.duplicatesIgnored} doublon(s) exact(s) ignoré(s)
                </div>
                {barcodeSummary.unknownReferences.length > 0 && (
                  <div className="text-xs text-warning-ink tabular-nums">
                    Références introuvables ({barcodeSummary.unknownReferences.length}) :{' '}
                    <span className="font-mono">
                      {barcodeSummary.unknownReferences.slice(0, 8).join(', ')}
                    </span>
                  </div>
                )}
                {barcodeSummary.conflicts.length > 0 && (
                  <div className="text-xs text-danger tabular-nums">
                    Conflits (code-barre déjà utilisé ailleurs) :{' '}
                    <span className="font-mono">{barcodeSummary.conflicts.slice(0, 5).join(', ')}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Pied de page */}
        <div className="px-6 py-3.5 border-t border-border-hairline bg-surface-subtle flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            {stockSummary || barcodeSummary ? 'Fermer' : 'Annuler'}
          </button>
          {!stockSummary && !barcodeSummary && (
            <button
              type="button"
              onClick={handleExecuteImport}
              disabled={isSubmitDisabled}
              className="px-5 py-2 text-sm font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              {submitLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
