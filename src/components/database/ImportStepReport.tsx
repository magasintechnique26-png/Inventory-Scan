/**
 * @fileoverview Étape 3 de l'assistant d'importation : Exécution & Rapport.
 * Présente le bilan structuré des enregistrements créés, mis à jour sur place et ignorés,
 * le détail par table et les actions post-importation.
 */

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Info,
  MinusCircle,
  PlusCircle,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { downloadTextFile } from '../../services/exportService';
import {
  ImportTableName,
  UnifiedImportExecutionReport,
} from '../../types/inventory';

export interface ImportStepReportProps {
  report: UnifiedImportExecutionReport;
  onStartNewImport: () => void;
}

const TABLE_LABELS: Record<ImportTableName, string> = {
  stock_references: 'Références (stock_references)',
  product_barcodes: 'Codes-barres (product_barcodes)',
  inventory_entries: 'Saisies / Mouvements (inventory_entries)',
};

export const ImportStepReport: React.FC<ImportStepReportProps> = ({
  report,
  onStartNewImport,
}) => {
  const [actionFilter, setActionFilter] = useState<'all' | 'created' | 'updated' | 'ignored'>('all');

  const filteredDetails = useMemo(() => {
    if (actionFilter === 'all') return report.details;
    return report.details.filter((d) => d.action === actionFilter);
  }, [report.details, actionFilter]);

  const handleExportReportCsv = () => {
    const header = 'Ligne;Table;Code;Action;Motif';
    const lines = report.details.map((d) => {
      const safeReason = (d.reason ?? '').replace(/"/g, '""');
      const actionLabel =
        d.action === 'created'
          ? 'Créé'
          : d.action === 'updated'
          ? 'Mis à jour sur place'
          : 'Ignoré';
      return `${d.lineNumber};${d.table};"${d.primaryCode.replace(/"/g, '""')}";${actionLabel};"${safeReason}"`;
    });
    const csv = '\uFEFF' + [header, ...lines].join('\r\n');
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`rapport_import_${report.target}_${stamp}.csv`, csv);
  };

  return (
    <div className="space-y-5">
      {/* Bannière de confirmation */}
      <div className="p-4 bg-success-bg border border-success/35 rounded-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-success-ink">
              Importation exécutée avec succès
            </h3>
            <p className="text-xs text-success-ink/90 mt-0.5">
              Mise à jour sur place terminée sans suppression destructive le{' '}
              <span className="font-mono">
                {new Date(report.executedAt).toLocaleString('fr-FR')}
              </span>
              .
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleExportReportCsv}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-primary" />
          <span>Exporter le rapport (.csv)</span>
        </button>
      </div>

      {/* Synthèse chiffrée */}
      <div className="grid grid-cols-2 sm:grid-cols-4 border border-border-hairline rounded-md divide-y sm:divide-y-0 sm:divide-x divide-border-hairline bg-canvas/50">
        <div className="p-4">
          <div className="text-xs text-ink-muted">Créés</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-secondary">
            {report.created.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-ink-muted">Mis à jour sur place</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-primary">
            {report.updated.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-ink-muted">Ignorés / Exclus</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-ink-muted">
            {report.ignored.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-ink-muted">Lignes analysées</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-ink">
            {report.totalProcessed.toLocaleString('fr-FR')}
          </div>
        </div>
      </div>

      {/* Répartition par table */}
      <div className="border border-border-hairline rounded-md overflow-hidden bg-surface">
        <div className="px-4 py-2.5 bg-surface-subtle border-b border-border-hairline text-xs font-semibold text-ink">
          Impact par table relationnelle
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-border-hairline text-ink-muted">
                <th scope="col" className="py-2 px-4">
                  Table
                </th>
                <th scope="col" className="py-2 px-4 text-right whitespace-nowrap">
                  Créés
                </th>
                <th scope="col" className="py-2 px-4 text-right whitespace-nowrap">
                  Mis à jour
                </th>
                <th scope="col" className="py-2 px-4 text-right whitespace-nowrap">
                  Ignorés
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline/70">
              {(['stock_references', 'product_barcodes', 'inventory_entries'] as ImportTableName[]).map(
                (tbl) => {
                  const counts = report.byTable[tbl];
                  return (
                    <tr key={tbl}>
                      <td className="py-2 px-4 font-mono text-ink">{TABLE_LABELS[tbl]}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-secondary">
                        {counts.created}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums font-semibold text-primary">
                        {counts.updated}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-ink-muted">
                        {counts.ignored}
                      </td>
                    </tr>
                  );
                }
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Notes d'intégrité */}
      {report.notes.length > 0 && (
        <div className="p-3.5 bg-surface-subtle border border-border-hairline rounded-md space-y-1.5 text-xs text-ink-muted">
          <div className="flex items-center gap-2 font-semibold text-ink">
            <Info className="w-4 h-4 text-primary shrink-0" />
            <span>Garanties d’intégrité appliquées</span>
          </div>
          <ul className="space-y-1 pl-6 list-disc">
            {report.notes.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Journal détaillé des lignes */}
      {report.details.length > 0 && (
        <div className="border border-border-hairline rounded-md overflow-hidden bg-surface">
          <div className="px-4 py-2.5 bg-surface-subtle border-b border-border-hairline flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink tabular-nums">
              Journal d’exécution ({filteredDetails.length} entrée
              {filteredDetails.length > 1 ? 's' : ''})
            </span>

            <div className="flex items-center gap-1 p-0.5 bg-surface border border-border-hairline rounded">
              {(
                [
                  { id: 'all', label: 'Tout' },
                  { id: 'created', label: 'Créés' },
                  { id: 'updated', label: 'Mis à jour' },
                  { id: 'ignored', label: 'Ignorés' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActionFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer whitespace-nowrap ${
                    actionFilter === tab.id
                      ? 'bg-primary text-primary-fg font-medium'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto max-h-64 overflow-y-auto [scrollbar-gutter:stable]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 bg-surface-subtle border-b border-border-hairline text-ink-muted">
                <tr>
                  <th scope="col" className="py-2 px-3 font-mono w-14">
                    Ligne
                  </th>
                  <th scope="col" className="py-2 px-3 whitespace-nowrap">
                    Table
                  </th>
                  <th scope="col" className="py-2 px-3 whitespace-nowrap">
                    Clé
                  </th>
                  <th scope="col" className="py-2 px-3 whitespace-nowrap">
                    Résultat
                  </th>
                  <th scope="col" className="py-2 px-3">
                    Motif / Remarque
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline/70">
                {filteredDetails.slice(0, 200).map((d, i) => (
                  <tr key={`${d.table}-${d.lineNumber}-${i}`}>
                    <td className="py-1.5 px-3 font-mono tabular-nums text-ink-muted">
                      L.{d.lineNumber}
                    </td>
                    <td className="py-1.5 px-3 font-mono text-ink-muted whitespace-nowrap">
                      {d.table}
                    </td>
                    <td className="py-1.5 px-3 font-mono font-semibold text-ink whitespace-nowrap">
                      {d.primaryCode}
                    </td>
                    <td className="py-1.5 px-3 whitespace-nowrap">
                      {d.action === 'created' && (
                        <span className="inline-flex items-center gap-1 text-secondary font-semibold">
                          <PlusCircle className="w-3.5 h-3.5" />
                          <span>Créé</span>
                        </span>
                      )}
                      {d.action === 'updated' && (
                        <span className="inline-flex items-center gap-1 text-primary font-semibold">
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Mis à jour</span>
                        </span>
                      )}
                      {d.action === 'ignored' && (
                        <span className="inline-flex items-center gap-1 text-ink-muted">
                          <MinusCircle className="w-3.5 h-3.5" />
                          <span>Ignoré</span>
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 px-3 text-ink-muted">{d.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pied d'étape 3 */}
      <div className="pt-4 border-t border-border-hairline flex items-center justify-end">
        <button
          type="button"
          onClick={onStartNewImport}
          className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" />
          <span>Nouvelle importation</span>
        </button>
      </div>
    </div>
  );
};
