/**
 * @fileoverview Modale de configuration et prévisualisation avant impression / téléchargement d'export PDF
 * (Fiche d'inventaire ou Liste des emplacements avec codes-barres Code 128).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, FileText, Loader2, MapPin, Printer, X } from 'lucide-react';
import {
  exportInventorySheetPdf,
  exportLocationsPdf,
  getSavedPdfSettings,
  PdfExportSettings,
  PdfFontFamily,
  PdfOrientation,
  PdfExportRow,
  savePdfSettings,
} from '../../services/pdfExportService';

export type PdfExportMode = 'inventory' | 'locations';
export type ReportQuantitySource = 'counted' | 'theoretical';

export interface PdfExportModalProps {
  isOpen: boolean;
  mode: PdfExportMode;
  itemCount: number;
  locationCount?: number;
  showQuantitySourceOption?: boolean;
  defaultQuantitySource?: ReportQuantitySource;
  rows: readonly PdfExportRow[] | ((qtySource: ReportQuantitySource) => readonly PdfExportRow[]);
  onConfirm: (
    settings: PdfExportSettings,
    quantitySource: ReportQuantitySource
  ) => void;
  onClose: () => void;
}

const FONT_CSS_MAP: Record<PdfFontFamily, string> = {
  helvetica: 'Arial, Helvetica, sans-serif',
  times: '"Times New Roman", Times, serif',
  courier: '"Courier New", Courier, monospace',
};

export const PdfExportModal: React.FC<PdfExportModalProps> = ({
  isOpen,
  mode,
  itemCount,
  locationCount: _locationCount,
  showQuantitySourceOption = false,
  defaultQuantitySource = 'counted',
  rows,
  onConfirm,
  onClose,
}) => {
  const [settings, setSettings] = useState<PdfExportSettings>(() => getSavedPdfSettings());
  const [quantitySource, setQuantitySource] =
    useState<ReportQuantitySource>(defaultQuantitySource);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [previewStats, setPreviewStats] = useState<{
    pageCount: number;
    rowCount: number;
    totalQty: number;
    moduleWarning: boolean;
    filename: string;
  }>({
    pageCount: 1,
    rowCount: itemCount,
    totalQty: 0,
    moduleWarning: false,
    filename: '',
  });

  useEffect(() => {
    if (!isOpen) return;
    setSettings(getSavedPdfSettings());
    setQuantitySource(defaultQuantitySource);
  }, [isOpen, defaultQuantitySource]);

  // Cleanup blob URL on close or unmount
  useEffect(() => {
    return () => {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [blobUrl]);

  const resolvedRows = useMemo(() => {
    if (typeof rows === 'function') {
      return rows(quantitySource);
    }
    return rows;
  }, [rows, quantitySource]);

  const clampedFontSize = Math.max(6, Math.min(12, Math.round(settings.fontSize || 8)));
  const isInventory = mode === 'inventory';

  // Live preview generation with ~300ms debounce
  useEffect(() => {
    if (!isOpen) {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        setBlobUrl(null);
      }
      return;
    }

    setIsLoading(true);
    const timer = setTimeout(() => {
      try {
        const clean: PdfExportSettings = {
          ...settings,
          fontSize: clampedFontSize,
          storeName: settings.storeName.trim(),
        };

        const res =
          mode === 'inventory'
            ? exportInventorySheetPdf(resolvedRows, clean, undefined, false)
            : exportLocationsPdf(resolvedRows, clean, undefined, false);

        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
        }
        setBlobUrl(res.blobUrl);
        setPreviewStats({
          pageCount: res.pageCount,
          rowCount: res.rowCount,
          totalQty: res.totalQty,
          moduleWarning: res.moduleWarning,
          filename: res.filename,
        });
      } catch (err) {
        console.error('Erreur génération aperçu PDF:', err);
      } finally {
        setIsLoading(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [isOpen, settings, quantitySource, resolvedRows, mode]);

  if (!isOpen) return null;

  const handleCleanSettings = (): PdfExportSettings => {
    return {
      ...settings,
      fontSize: clampedFontSize,
      storeName: settings.storeName.trim(),
    };
  };

  const handleDownload = () => {
    const clean = handleCleanSettings();
    savePdfSettings(clean);
    onConfirm(clean, quantitySource);
  };

  const handlePrint = () => {
    const clean = handleCleanSettings();
    savePdfSettings(clean);
    if (blobUrl) {
      window.open(blobUrl, '_blank');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-3 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-export-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl bg-surface border border-border-hairline rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            {isInventory ? (
              <FileText className="w-4 h-4 text-primary shrink-0" />
            ) : (
              <MapPin className="w-4 h-4 text-secondary shrink-0" />
            )}
            <h2 id="pdf-export-modal-title" className="text-sm font-semibold text-ink">
              {isInventory
                ? 'Paramètres & Prévisualisation PDF — Fiche d’inventaire'
                : 'Paramètres & Prévisualisation PDF — Liste des emplacements'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre d'export PDF"
            className="p-1 text-ink-muted hover:text-ink rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Two columns */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 overflow-hidden">
          {/* Left: Settings Configuration */}
          <div className="lg:col-span-5 p-5 space-y-4 overflow-y-auto border-r border-border-hairline">
            {/* Périmètre actif */}
            <div className="px-3.5 py-2.5 bg-surface-subtle/70 border border-border-hairline rounded-md text-xs text-ink-muted flex items-center justify-between gap-2">
              <span>Périmètre actif :</span>
              <strong className="font-mono tabular-nums text-ink">
                {isInventory
                  ? `${previewStats.rowCount.toLocaleString('fr-FR')} ligne(s)`
                  : `${previewStats.rowCount.toLocaleString('fr-FR')} emplacement(s)`}
              </strong>
            </div>

            {/* Nom du magasin / dépôt */}
            <div className="space-y-1.5">
              <label
                htmlFor="pdf-store-name"
                className="block text-xs font-semibold text-ink"
              >
                Nom du magasin / dépôt (optionnel)
              </label>
              <input
                id="pdf-store-name"
                type="text"
                value={settings.storeName}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, storeName: e.target.value }))
                }
                placeholder="Ex. Entrepôt Nord — Dépôt Central"
                className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
              />
            </div>

            {/* Orientation A4 */}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-ink">
                Orientation de la page (A4)
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    { id: 'portrait', label: 'Portrait (A4 vertical)' },
                    { id: 'landscape', label: 'Paysage (A4 horizontal)' },
                  ] as ReadonlyArray<{ id: PdfOrientation; label: string }>
                ).map((opt) => {
                  const active = settings.orientation === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setSettings((prev) => ({ ...prev, orientation: opt.id }))
                      }
                      aria-pressed={active}
                      className={`px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-primary bg-primary/10 text-primary font-semibold'
                          : 'border-border-hairline bg-surface-subtle text-ink hover:bg-surface'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Police & Taille */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="pdf-font-family"
                  className="block text-xs font-semibold text-ink"
                >
                  Famille de police
                </label>
                <select
                  id="pdf-font-family"
                  value={settings.fontFamily}
                  onChange={(e) =>
                    setSettings((prev) => ({
                      ...prev,
                      fontFamily: e.target.value as PdfFontFamily,
                    }))
                  }
                  className="w-full px-3 py-2 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
                >
                  <option value="helvetica">Helvetica</option>
                  <option value="times">Times</option>
                  <option value="courier">Courier</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="pdf-font-size"
                  className="block text-xs font-semibold text-ink"
                >
                  Taille police (6 à 12 pt)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="pdf-font-size"
                    type="number"
                    min={6}
                    max={12}
                    step={1}
                    value={settings.fontSize}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      setSettings((prev) => ({
                        ...prev,
                        fontSize: Number.isFinite(n) ? n : 8,
                      }));
                    }}
                    className="w-20 px-3 py-2 text-xs font-mono tabular-nums bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
                  />
                  <span className="text-[11px] text-ink-muted">
                    Recommandé : 7 – 9
                  </span>
                </div>
              </div>
            </div>

            {/* Options avancées */}
            {isInventory && (
              <div className="space-y-2.5 pt-1">
                <label className="flex items-start gap-2.5 text-xs text-ink cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={settings.includeQtyBarcode}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        includeQtyBarcode: e.target.checked,
                      }))
                    }
                    className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
                  />
                  <span>
                    Inclure la colonne code-barre combiné{' '}
                    <code className="font-mono text-primary">REFERENCE@QUANTITE</code>
                    <span className="block text-[11px] text-ink-muted mt-0.5">
                      Si décoché, affiche une colonne « Observation » vierge pour saisie manuscrite.
                    </span>
                  </span>
                </label>

                {showQuantitySourceOption && (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <span className="text-xs font-medium text-ink-muted">
                      Quantité exportée :
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs text-ink cursor-pointer">
                      <input
                        type="radio"
                        name="pdf-qty-source"
                        checked={quantitySource === 'counted'}
                        onChange={() => setQuantitySource('counted')}
                        className="accent-primary cursor-pointer"
                      />
                      <span>Quantité comptée</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs text-ink cursor-pointer">
                      <input
                        type="radio"
                        name="pdf-qty-source"
                        checked={quantitySource === 'theoretical'}
                        onChange={() => setQuantitySource('theoretical')}
                        className="accent-primary cursor-pointer"
                      />
                      <span>Stock théorique</span>
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* Aperçu typographique */}
            <div className="px-3.5 py-2.5 bg-canvas/60 border border-border-hairline rounded-md flex items-center justify-between gap-3">
              <span className="text-[11px] text-ink-muted">Police active :</span>
              <span
                style={{
                  fontFamily: FONT_CSS_MAP[settings.fontFamily],
                  fontSize: `${Math.max(10, clampedFontSize + 3)}px`,
                }}
                className="font-semibold text-ink truncate"
              >
                A-01-02 · ART-1001@12
              </span>
            </div>
          </div>

          {/* Right: Live PDF Preview & Actions */}
          <div className="lg:col-span-7 p-5 bg-surface-subtle/30 flex flex-col overflow-hidden space-y-3">
            {/* Preview Summary Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface border border-border-hairline rounded-md text-xs">
              <div className="flex items-center gap-3 text-ink">
                <span>
                  <strong>{previewStats.pageCount}</strong> page(s)
                </span>
                <span className="text-border-hairline">|</span>
                <span>
                  <strong>{previewStats.rowCount.toLocaleString('fr-FR')}</strong>{' '}
                  {isInventory ? 'lignes' : 'emplacements'}
                </span>
                <span className="text-border-hairline">|</span>
                <span className="font-mono">
                  Total : <strong>{previewStats.totalQty.toLocaleString('fr-FR')}</strong>
                </span>
              </div>
              {isLoading && (
                <div className="flex items-center gap-1.5 text-primary text-[11px] font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Mise à jour...</span>
                </div>
              )}
            </div>

            {previewStats.moduleWarning && (
              <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-md text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                <span>
                  Certains codes-barres longs réduisent le module sous 0,25 mm. Passez en mode Paysage ou décochez le code-barre quantité.
                </span>
              </div>
            )}

            {/* PDF object container */}
            <div className="relative flex-1 min-h-[360px] bg-canvas border border-border-hairline rounded-lg overflow-hidden flex items-center justify-center shadow-inner">
              {isLoading && !blobUrl && (
                <div className="absolute inset-0 bg-surface/80 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 text-ink-muted z-10">
                  <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  <span className="text-xs font-medium">Génération de l’aperçu PDF...</span>
                </div>
              )}
              {blobUrl ? (
                <object
                  data={blobUrl}
                  type="application/pdf"
                  className="w-full h-full rounded-lg"
                >
                  <div className="absolute inset-0 bg-surface flex flex-col items-center justify-center p-6 text-center space-y-3">
                    <p className="text-xs text-ink-muted">
                      Affichage natif restreint. Utilisez le bouton ci-dessous pour ouvrir et imprimer le document.
                    </p>
                    <button
                      type="button"
                      onClick={() => window.open(blobUrl, '_blank')}
                      className="px-4 py-2 text-xs font-semibold text-primary-fg bg-primary rounded-md cursor-pointer"
                    >
                      Ouvrir le PDF (Aperçu / Impression)
                    </button>
                  </div>
                </object>
              ) : (
                <div className="text-xs text-ink-muted">Prévisualisation en attente...</div>
              )}
            </div>

            {/* Modal Footer / Actions */}
            <div className="pt-2 flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
              >
                Fermer / Annuler
              </button>
              <button
                type="button"
                onClick={handlePrint}
                disabled={isLoading || !blobUrl || previewStats.rowCount === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimer / Ouvrir</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                disabled={isLoading || previewStats.rowCount === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger PDF</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
