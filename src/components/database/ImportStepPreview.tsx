/**
 * @fileoverview Étape 2 de l'assistant d'importation : Prévisualisation & Contrôle.
 * Affiche la liste complète des lignes détectées avant toute écriture en base,
 * applique les règles de gestion (doublons, unicité, intégrité ref_id, diff),
 * propose les filtres rapides et l'exclusion des lignes invalides.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Link2,
  MinusCircle,
  Play,
  PlusCircle,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  ImportPreviewFilter,
  UnifiedImportPreviewRow,
  UnifiedImportTarget,
} from '../../types/inventory';
import { PaginationBar } from '../common/PaginationBar';

export interface ImportStepPreviewProps {
  target: UnifiedImportTarget;
  previewRows: UnifiedImportPreviewRow[];
  fatalErrors: string[];
  selectedRowKeys: Set<string>;
  excludeInvalidRows: boolean;
  executionError: string | null;
  onToggleRow: (rowKey: string) => void;
  onToggleAllVisibleValid: (rowKeys: string[], select: boolean) => void;
  onToggleExcludeInvalidRows: (exclude: boolean) => void;
  onBackStep: () => void;
  onExecute: () => void;
}

export const ImportStepPreview: React.FC<ImportStepPreviewProps> = ({
  target,
  previewRows,
  fatalErrors,
  selectedRowKeys,
  excludeInvalidRows,
  executionError,
  onToggleRow,
  onToggleAllVisibleValid,
  onToggleExcludeInvalidRows,
  onBackStep,
  onExecute,
}) => {
  const [filter, setFilter] = useState<ImportPreviewFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const counts = useMemo(() => {
    let creates = 0;
    let updates = 0;
    let unchanged = 0;
    let errors = 0;
    for (const r of previewRows) {
      if (r.status === 'create') creates++;
      else if (r.status === 'update') updates++;
      else if (r.status === 'unchanged') unchanged++;
      else errors++;
    }
    return {
      total: previewRows.length,
      valid: creates + updates,
      creates,
      updates,
      unchanged,
      errors,
    };
  }, [previewRows]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return previewRows.filter((row) => {
      if (filter === 'valid' && row.status !== 'create' && row.status !== 'update') {
        return false;
      }
      if (filter === 'updates' && row.status !== 'update') {
        return false;
      }
      if (filter === 'errors' && row.status !== 'error') {
        return false;
      }
      if (!q) return true;
      const hay = `${row.primaryCode} ${row.secondaryLabel} ${row.refIdLabel} ${row.table} ${row.errors.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [previewRows, filter, searchTerm]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filter, searchTerm, pageSize, previewRows.length]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  const visibleSelectableKeys = useMemo(
    () =>
      visibleRows
        .filter((r) => r.status === 'create' || r.status === 'update')
        .map((r) => r.rowKey),
    [visibleRows]
  );

  const allVisibleSelected =
    visibleSelectableKeys.length > 0 &&
    visibleSelectableKeys.every((k) => selectedRowKeys.has(k));

  const selectedCount = useMemo(
    () =>
      previewRows.filter(
        (r) => (r.status === 'create' || r.status === 'update') && selectedRowKeys.has(r.rowKey)
      ).length,
    [previewRows, selectedRowKeys]
  );

  const isExecuteDisabled =
    fatalErrors.length > 0 ||
    previewRows.length === 0 ||
    (counts.errors > 0 && !excludeInvalidRows) ||
    selectedCount === 0;

  if (fatalErrors.length > 0) {
    return (
      <div className="space-y-5">
        <div
          role="alert"
          className="p-5 bg-danger-bg border border-danger/40 rounded-md space-y-2.5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-danger-ink">
            <AlertTriangle className="w-5 h-5 text-danger shrink-0" />
            <span>Impossible d’analyser la source de données</span>
          </div>
          <ul className="text-xs font-mono text-danger-sub space-y-1 list-disc pl-5">
            {fatalErrors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>

        <div className="pt-4 border-t border-border-hairline flex items-center justify-between">
          <button
            type="button"
            onClick={onBackStep}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Retour à l’étape 1</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Bandeau de synthèse des règles de gestion */}
      <div className="grid grid-cols-2 sm:grid-cols-5 border border-border-hairline rounded-md divide-y sm:divide-y-0 sm:divide-x divide-border-hairline bg-canvas/50">
        <div className="px-4 py-3">
          <div className="text-xs text-ink-muted">Lignes analysées</div>
          <div className="text-lg font-bold font-mono tabular-nums text-ink mt-0.5">
            {counts.total.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-ink-muted">Créations</div>
          <div className="text-lg font-bold font-mono tabular-nums text-secondary mt-0.5">
            {counts.creates.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-ink-muted">Mises à jour</div>
          <div className="text-lg font-bold font-mono tabular-nums text-warning mt-0.5">
            {counts.updates.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-ink-muted">Inchangées</div>
          <div className="text-lg font-bold font-mono tabular-nums text-ink-muted mt-0.5">
            {counts.unchanged.toLocaleString('fr-FR')}
          </div>
        </div>
        <div className="px-4 py-3 col-span-2 sm:col-span-1">
          <div className="text-xs text-ink-muted">Erreurs / Rejets</div>
          <div
            className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
              counts.errors > 0 ? 'text-danger' : 'text-ink-muted'
            }`}
          >
            {counts.errors.toLocaleString('fr-FR')}
          </div>
        </div>
      </div>

      {/* Contrôle des lignes invalides (blocage ou exclusion explicite) */}
      {counts.errors > 0 && (
        <div
          role="alert"
          className={`p-4 rounded-md border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
            excludeInvalidRows
              ? 'bg-warning-bg border-warning/40 text-warning-ink'
              : 'bg-danger-bg border-danger/40 text-danger-ink'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs">
            <AlertTriangle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                excludeInvalidRows ? 'text-warning' : 'text-danger'
              }`}
            />
            <div className="space-y-0.5">
              <div className="font-semibold tabular-nums">
                {counts.errors} ligne{counts.errors > 1 ? 's' : ''} en erreur ou rejetée
                {counts.errors > 1 ? 's' : ''} (doublon, unicité ou intégrité ref_id)
              </div>
              <p>
                {excludeInvalidRows
                  ? 'Les lignes invalides sont marquées comme exclues et seront ignorées lors de l’exécution.'
                  : 'Corrigez la source ou activez l’exclusion des lignes invalides pour poursuivre avec les lignes valides.'}
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 px-3 py-2 rounded border border-border-hairline bg-surface text-ink text-xs font-semibold tabular-nums cursor-pointer shrink-0 select-none">
            <input
              type="checkbox"
              checked={excludeInvalidRows}
              onChange={(e) => onToggleExcludeInvalidRows(e.target.checked)}
              className="h-4 w-4 accent-primary cursor-pointer"
            />
            <span>Exclure les lignes invalides ({counts.errors})</span>
          </label>
        </div>
      )}

      {counts.errors === 0 && previewRows.length > 0 && (
        <div className="px-4 py-2.5 bg-success-bg border border-success/35 rounded-md flex flex-wrap items-center justify-between gap-2 text-xs text-success-ink">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            <span>
              Contrôles d’unicité, d’absence de doublons internes et d’intégrité des clés{' '}
              <span className="font-mono">ref_id</span> validés sur{' '}
              <strong className="font-mono tabular-nums">{counts.total}</strong> ligne
              {counts.total > 1 ? 's' : ''}.
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-ink-muted">
            <Link2 className="w-3.5 h-3.5 text-secondary shrink-0" />
            <span>Mise à jour sur place sans suppression destructive</span>
          </span>
        </div>
      )}

      {/* Barre de filtres rapides + recherche */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filtres de prévisualisation"
          className="flex flex-wrap items-center gap-1 p-1 bg-surface-subtle border border-border-hairline rounded-md w-fit"
        >
          {(
            [
              { id: 'all', label: 'Tout', count: counts.total },
              { id: 'valid', label: 'Valides', count: counts.valid },
              { id: 'updates', label: 'Mises à jour', count: counts.updates },
              { id: 'errors', label: 'Erreurs', count: counts.errors },
            ] as Array<{ id: ImportPreviewFilter; label: string; count: number }>
          ).map((tab) => {
            const isActive = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-surface text-ink border border-border-hairline shadow-xs'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`ml-1.5 font-mono tabular-nums ${
                    tab.id === 'errors' && tab.count > 0 ? 'text-danger font-semibold' : ''
                  }`}
                >
                  ({tab.count})
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-80">
          <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filtrer par code, ref_id, erreur..."
            aria-label="Rechercher dans la prévisualisation"
            className="w-full pl-8 pr-8 py-1.5 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              aria-label="Effacer le filtre"
              className="p-1 text-ink-muted hover:text-ink absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Tableau complet de prévisualisation */}
      <div className="border border-border-hairline rounded-md overflow-hidden bg-surface">
        {filteredRows.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-ink-muted">
            Aucune ligne ne correspond au filtre sélectionné.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto max-h-[430px] overflow-y-auto [scrollbar-gutter:stable]">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-surface-subtle border-b border-border-hairline text-ink-muted">
                  <tr>
                    <th scope="col" className="py-2.5 px-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={visibleSelectableKeys.length === 0}
                        onChange={(e) =>
                          onToggleAllVisibleValid(visibleSelectableKeys, e.target.checked)
                        }
                        aria-label="Sélectionner toutes les lignes valides visibles"
                        className="rounded border-border-hairline accent-primary cursor-pointer disabled:opacity-40"
                      />
                    </th>
                    <th scope="col" className="py-2.5 px-2.5 font-mono whitespace-nowrap w-14">
                      Ligne
                    </th>
                    {target === 'json_backup' && (
                      <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                        Table
                      </th>
                    )}
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      Décision
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      Clé &amp; Libellé
                    </th>
                    <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                      Clé parente (ref_id)
                    </th>
                    <th scope="col" className="py-2.5 px-3 min-w-[260px]">
                      Détails / Diff (Ancien → Nouveau) / Contrôle
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline/70">
                  {visibleRows.map((row) => {
                    const isSelectable = row.status === 'create' || row.status === 'update';
                    const isChecked = isSelectable && selectedRowKeys.has(row.rowKey);

                    return (
                      <tr
                        key={row.rowKey}
                        className={`transition-colors ${
                          row.status === 'error'
                            ? excludeInvalidRows
                              ? 'bg-danger-bg/35 opacity-70'
                              : 'bg-danger-bg/60'
                            : row.status === 'unchanged'
                            ? 'opacity-65'
                            : isChecked
                            ? 'hover:bg-surface-subtle/60'
                            : 'opacity-60'
                        }`}
                      >
                        <td className="py-2 px-3 text-center align-top">
                          {isSelectable ? (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => onToggleRow(row.rowKey)}
                              aria-label={`Inclure ${row.primaryCode}`}
                              className="mt-0.5 rounded border-border-hairline accent-primary cursor-pointer"
                            />
                          ) : (
                            <span
                              className="text-ink-muted font-mono"
                              title={
                                row.status === 'error'
                                  ? 'Ligne invalide non importable'
                                  : 'Ligne déjà identique'
                              }
                            >
                              —
                            </span>
                          )}
                        </td>

                        <td className="py-2 px-2.5 font-mono tabular-nums text-ink-muted align-top whitespace-nowrap">
                          L.{row.lineNumber}
                        </td>

                        {target === 'json_backup' && (
                          <td className="py-2 px-3 font-mono text-ink-muted align-top whitespace-nowrap">
                            {row.table}
                          </td>
                        )}

                        <td className="py-2 px-3 align-top whitespace-nowrap">
                          {row.status === 'create' && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-secondary">
                              <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>Création</span>
                            </span>
                          )}
                          {row.status === 'update' && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
                              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                              <span>Mise à jour</span>
                            </span>
                          )}
                          {row.status === 'unchanged' && (
                            <span className="inline-flex items-center gap-1.5 font-medium text-ink-muted">
                              <MinusCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>Inchangé</span>
                            </span>
                          )}
                          {row.status === 'error' && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-danger">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>{excludeInvalidRows ? 'Exclue' : 'Erreur'}</span>
                            </span>
                          )}
                        </td>

                        <td className="py-2 px-3 align-top max-w-[260px]">
                          <div className="font-mono font-semibold text-primary truncate">
                            {row.primaryCode}
                          </div>
                          <div className="text-ink-muted truncate" title={row.secondaryLabel}>
                            {row.secondaryLabel}
                          </div>
                        </td>

                        <td className="py-2 px-3 font-mono text-ink-muted align-top whitespace-nowrap">
                          {row.refIdLabel}
                        </td>

                        <td className="py-2 px-3 align-top space-y-1">
                          {row.status === 'error' ? (
                            <ul className="space-y-0.5 text-danger-ink">
                              {row.errors.map((err, idx) => (
                                <li key={idx}>{err}</li>
                              ))}
                            </ul>
                          ) : row.status === 'update' && row.diffs.length > 0 ? (
                            <div className="space-y-1">
                              {row.diffs.map((diff) => (
                                <div
                                  key={diff.field}
                                  className="flex flex-wrap items-center gap-1.5"
                                >
                                  <span className="font-medium text-ink-muted">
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
                            </div>
                          ) : (
                            <div className="font-mono text-ink">{row.valueSummary}</div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filteredRows.length > pageSize && (
              <PaginationBar
                currentPage={safePage}
                totalItems={filteredRows.length}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                onPageSizeChange={setPageSize}
                itemLabel="lignes"
              />
            )}
          </>
        )}
      </div>

      {executionError && (
        <div
          role="alert"
          className="p-3.5 bg-danger-bg border border-danger/40 rounded-md flex items-start gap-2.5 text-xs text-danger-ink"
        >
          <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" />
          <span>{executionError}</span>
        </div>
      )}

      {/* Pied d'étape 2 */}
      <div className="pt-4 border-t border-border-hairline flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <button
          type="button"
          onClick={onBackStep}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Retour : Source</span>
        </button>

        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="text-xs font-mono tabular-nums text-ink-muted">
            {selectedCount} enregistrement{selectedCount > 1 ? 's' : ''} prêt
            {selectedCount > 1 ? 's' : ''} à exécuter
          </span>

          <button
            type="button"
            onClick={onExecute}
            disabled={isExecuteDisabled}
            className="inline-flex items-center justify-center gap-2 px-5 py-2 text-sm font-semibold text-primary-fg bg-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            <span>Exécuter l’importation</span>
          </button>
        </div>
      </div>
    </div>
  );
};
