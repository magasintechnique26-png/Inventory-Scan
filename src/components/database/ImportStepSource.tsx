/**
 * @fileoverview Étape 1 de l'assistant d'importation : choix de la table cible
 * (`stock_references`, `product_barcodes`, `inventory_entries` ou sauvegarde JSON)
 * et du mode d'alimentation (fichier .xlsx/.csv/.json ou collage presse-papiers).
 */

import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Barcode,
  Boxes,
  ClipboardPaste,
  Database,
  Download,
  FileSpreadsheet,
  History,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  UnifiedImportInputMode,
  UnifiedImportTarget,
} from '../../types/inventory';

export interface TargetOptionMeta {
  id: UnifiedImportTarget;
  title: string;
  tableName: string;
  description: string;
  acceptedExtensions: string;
  columnsHint: string;
  sampleContent: string;
  templateFilename: string;
}

export const IMPORT_TARGET_OPTIONS: TargetOptionMeta[] = [
  {
    id: 'references',
    title: 'Références',
    tableName: 'stock_references',
    description: 'Catalogue articles, emplacements par défaut et stocks théoriques.',
    acceptedExtensions: '.xlsx,.csv,.tsv,.txt',
    columnsHint: 'Emplacement ; Code Article ; Désignation ; Stock Théorique ; [Code-Barre]',
    templateFilename: 'modele_stock_references.csv',
    sampleContent: `Emplacement;Code Article;Désignation;Stock Théorique;Code-Barre
A-01-02;ART-101;Roulement à billes SKF 6204-2RS;30;3760123450011
A-01-05;ART-201;Vanne boisseau sphérique 1/2";14;3760999002011
B-02-01;ART-202;Manomètre glycérine 0-10 bar;6;3760999002028`,
  },
  {
    id: 'barcodes',
    title: 'Codes-barres',
    tableName: 'product_barcodes',
    description: 'Associations multi-codes-barres (1:N) et quantités par colis.',
    acceptedExtensions: '.xlsx,.csv,.tsv,.txt',
    columnsHint: 'Code Article ; Code-Barre ; Quantité Colis ; [Emplacement] ; [Ref ID]',
    templateFilename: 'modele_product_barcodes.csv',
    sampleContent: `Code Article;Code-Barre;Quantité Colis;Emplacement
ART-101;BOX-6204-10;12;A-01-02
ART-101;EAN-ALT-6204;1;A-01-02
ART-102;FOURN-M12-998;5;A-02-04`,
  },
  {
    id: 'entries',
    title: 'Saisies / Mouvements',
    tableName: 'inventory_entries',
    description: 'Import additif de comptages liés aux articles existants (historique préservé).',
    acceptedExtensions: '.xlsx,.csv,.tsv,.txt',
    columnsHint: 'Horodatage ; Emplacement ; Code Article ; Désignation ; Code Scanné ; Quantité ; [Ref ID]',
    templateFilename: 'modele_inventory_entries.csv',
    sampleContent: `Horodatage;Emplacement;Code Article;Désignation;Code Scanné;Quantité
2026-12-08T09:15:00.000Z;A-01-02;ART-101;Roulement à billes SKF 6204-2RS;3760123450011;10
2026-12-08T09:18:00.000Z;A-02-04;ART-102;Capteur inductif M12 PNP 24VDC;3760123450028;5`,
  },
  {
    id: 'json_backup',
    title: 'Sauvegarde JSON',
    tableName: 'Multi-tables (.json)',
    description: 'Fusion non destructive d’une sauvegarde complète avec contrôle des clés ref_id.',
    acceptedExtensions: '.json,application/json',
    columnsHint: 'Objet JSON schemaVersion: 1 contenant tables.stock_references, product_barcodes, inventory_entries',
    templateFilename: 'modele_sauvegarde.json',
    sampleContent: '',
  },
];

export interface ImportStepSourceProps {
  target: UnifiedImportTarget;
  inputMode: UnifiedImportInputMode;
  fileName: string | null;
  fileRowCount: number | null;
  rawText: string;
  isReadingFile: boolean;
  sourceError: string | null;
  hasDataReady: boolean;
  onSelectTarget: (target: UnifiedImportTarget) => void;
  onSelectInputMode: (mode: UnifiedImportInputMode) => void;
  onFileSelected: (file: File) => void;
  onClearFile: () => void;
  onRawTextChange: (text: string) => void;
  onInsertSample: () => void;
  onDownloadTemplate: () => void;
  onNextStep: () => void;
}

const TARGET_ICONS: Record<UnifiedImportTarget, React.ComponentType<{ className?: string }>> = {
  references: Boxes,
  barcodes: Barcode,
  entries: History,
  json_backup: Database,
};

export const ImportStepSource: React.FC<ImportStepSourceProps> = ({
  target,
  inputMode,
  fileName,
  fileRowCount,
  rawText,
  isReadingFile,
  sourceError,
  hasDataReady,
  onSelectTarget,
  onSelectInputMode,
  onFileSelected,
  onClearFile,
  onRawTextChange,
  onInsertSample,
  onDownloadTemplate,
  onNextStep,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [clipboardStatus, setClipboardStatus] = useState<string | null>(null);

  const activeOption =
    IMPORT_TARGET_OPTIONS.find((o) => o.id === target) ?? IMPORT_TARGET_OPTIONS[0];

  const handlePasteFromClipboard = async () => {
    setClipboardStatus(null);
    if (!navigator.clipboard?.readText) {
      setClipboardStatus(
        'Lecture directe du presse-papiers non disponible : utilisez Ctrl+V dans la zone ci-dessous.'
      );
      return;
    }
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        setClipboardStatus('Le presse-papiers est vide.');
        return;
      }
      onRawTextChange(clipText);
    } catch {
      setClipboardStatus(
        'Accès presse-papiers refusé par le navigateur : collez directement avec Ctrl+V.'
      );
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      onFileSelected(dropped);
    }
  };

  return (
    <div
      className="space-y-6"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && hasDataReady && !isReadingFile) {
          e.preventDefault();
          onNextStep();
        }
      }}
    >
      {/* 1A. Choix de la cible */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">
            1. Table ou jeu de données cible
          </h3>
          <span className="text-xs text-ink-muted">
            Sélectionnez la structure relationnelle à alimenter
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="Type de données cible"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
        >
          {IMPORT_TARGET_OPTIONS.map((option) => {
            const Icon = TARGET_ICONS[option.id];
            const isSelected = target === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => onSelectTarget(option.id)}
                className={`text-left p-3.5 rounded-md border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  isSelected
                    ? 'border-primary bg-primary/5'
                    : 'border-border-hairline bg-surface hover:bg-surface-subtle/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isSelected ? 'text-primary' : 'text-ink-muted'
                      }`}
                    />
                    <span>{option.title}</span>
                  </span>
                  <span
                    className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                      isSelected ? 'border-primary' : 'border-border-hairline'
                    }`}
                  >
                    {isSelected && <span className="w-2 h-2 rounded-full bg-primary" />}
                  </span>
                </div>
                <div className="mt-1 text-xs font-mono text-primary truncate">
                  {option.tableName}
                </div>
                <p className="mt-1.5 text-xs text-ink-muted leading-snug">
                  {option.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 1B. Choix du mode d'entrée + zone dédiée */}
      <div className="space-y-3 pt-4 border-t border-border-hairline">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              2. Source des données
            </h3>
            <p className="text-xs font-mono text-ink-muted mt-0.5">
              Format attendu : {activeOption.columnsHint}
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Mode d'entrée"
            className="flex items-center gap-1 p-1 bg-surface-subtle border border-border-hairline rounded-md w-fit shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'file'}
              onClick={() => onSelectInputMode('file')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                inputMode === 'file'
                  ? 'bg-surface text-ink border border-border-hairline shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importer un fichier</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'clipboard'}
              onClick={() => onSelectInputMode('clipboard')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                inputMode === 'clipboard'
                  ? 'bg-surface text-ink border border-border-hairline shadow-xs'
                  : 'text-ink-muted hover:text-ink'
              }`}
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>Collage presse-papiers</span>
            </button>
          </div>
        </div>

        {inputMode === 'file' ? (
          <div className="space-y-3">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`border border-dashed rounded-md p-6 transition-colors text-center ${
                isDragging
                  ? 'border-primary bg-primary/5'
                  : 'border-border-hairline bg-canvas/50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={activeOption.acceptedExtensions}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) onFileSelected(file);
                }}
                className="sr-only"
              />

              {fileName ? (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 text-left">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-md bg-secondary/10 text-secondary flex items-center justify-center shrink-0">
                      <FileSpreadsheet className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-mono font-semibold text-ink truncate">
                        {fileName}
                      </div>
                      <div className="text-xs text-ink-muted font-mono tabular-nums mt-0.5">
                        {isReadingFile
                          ? 'Lecture du fichier en cours...'
                          : fileRowCount !== null
                          ? `${fileRowCount} enregistrement(s) détecté(s)`
                          : 'Prêt pour analyse'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md cursor-pointer whitespace-nowrap"
                    >
                      Changer de fichier
                    </button>
                    <button
                      type="button"
                      onClick={onClearFile}
                      aria-label="Retirer le fichier"
                      className="p-1.5 text-ink-muted hover:text-danger bg-surface border border-border-hairline rounded-md cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="mx-auto w-10 h-10 rounded-md bg-surface-subtle border border-border-hairline flex items-center justify-center text-ink-muted">
                    <Upload className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-ink">
                      Glissez-déposez votre fichier ici ou parcourez votre poste
                    </p>
                    <p className="text-xs text-ink-muted mt-1 font-mono">
                      Extensions acceptées :{' '}
                      {target === 'json_backup' ? '.json' : '.xlsx, .csv, .tsv, .txt'} (max 10 Mo)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Sélectionner un fichier</span>
                    </button>
                    <button
                      type="button"
                      onClick={onDownloadTemplate}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-secondary" />
                      <span>
                        {target === 'json_backup'
                          ? 'Télécharger exemple JSON'
                          : 'Télécharger modèle CSV'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handlePasteFromClipboard}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md cursor-pointer whitespace-nowrap"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 text-primary" />
                  <span>Coller depuis le presse-papiers</span>
                </button>
                <button
                  type="button"
                  onClick={onInsertSample}
                  className="px-3 py-1.5 text-xs font-medium text-primary hover:underline cursor-pointer whitespace-nowrap"
                >
                  Insérer un exemple
                </button>
                {rawText.trim() && (
                  <button
                    type="button"
                    onClick={() => onRawTextChange('')}
                    className="px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-danger cursor-pointer whitespace-nowrap"
                  >
                    Effacer
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={onDownloadTemplate}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary hover:underline cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger modèle</span>
              </button>
            </div>

            {clipboardStatus && (
              <p className="text-xs text-warning-ink bg-warning-bg border border-warning/35 rounded px-3 py-2">
                {clipboardStatus}
              </p>
            )}

            <textarea
              rows={7}
              value={rawText}
              onChange={(e) => onRawTextChange(e.target.value)}
              aria-label="Zone de collage des données"
              placeholder={
                target === 'json_backup'
                  ? '{\n  "schemaVersion": 1,\n  "app": "inventaire-douchette",\n  "tables": { ... }\n}'
                  : `Collez vos cellules depuis Excel, LibreOffice, Odoo ou SAP (séparateur tabulation, ; ou ,)...\n\n${activeOption.sampleContent}`
              }
              className="w-full p-3 text-xs font-mono bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
            />
          </div>
        )}

        {sourceError && (
          <div
            role="alert"
            className="p-3.5 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-2.5 text-xs text-danger-ink"
          >
            <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
            <span>{sourceError}</span>
          </div>
        )}
      </div>

      {/* Pied d'étape 1 */}
      <div className="pt-4 border-t border-border-hairline flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <span className="text-xs text-ink-muted">
          Aucune écriture en base n’est effectuée à cette étape. Raccourci :{' '}
          <kbd className="px-1.5 py-0.5 text-[11px] font-mono bg-surface-subtle border border-border-hairline rounded">
            Ctrl+Entrée
          </kbd>
        </span>

        <button
          type="button"
          onClick={onNextStep}
          disabled={!hasDataReady || isReadingFile}
          className="inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>Suivant : Prévisualiser &amp; Contrôler</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
