/**
 * @fileoverview Modale de configuration du filtre avancé multicritère :
 * règles dynamiques par colonne (texte, numérique, booléen/statut), combinateur
 * logique global ET/OU, réordonnancement et aperçu en direct du nombre de lignes.
 * Style aligné sur {@link AdvancedSortModal} et les variables de thème actives.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Filter,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  createFilterRuleId,
  FILTER_OPERATORS_BY_KIND,
  FilterColumnKind,
  FilterLogic,
  FilterOperator,
  FilterRule,
  getDefaultFilterOperator,
  isFilterRuleActive,
} from '../../utils/tableUtils';

export interface AdvancedFilterColumnOption<K extends string = string> {
  key: K;
  label: string;
  kind: FilterColumnKind;
}

export interface AdvancedFilterModalProps<K extends string = string> {
  isOpen: boolean;
  columns: ReadonlyArray<AdvancedFilterColumnOption<K>>;
  rules: ReadonlyArray<FilterRule<K>>;
  logic: FilterLogic;
  onApply: (rules: FilterRule<K>[], logic: FilterLogic) => void;
  onClose: () => void;
  /** Calcule en direct le nombre de lignes correspondant au brouillon courant. */
  previewCount?: (rules: FilterRule<K>[], logic: FilterLogic) => number;
  /** Nombre total de lignes de la base filtrée, affiché à titre de contexte. */
  totalCount?: number;
}

function getOperatorLabel(operator: FilterOperator, kind: FilterColumnKind): string {
  switch (operator) {
    case 'contains':
      return 'contient';
    case 'not_contains':
      return 'ne contient pas';
    case 'equals':
      return kind === 'number' ? '=' : 'égal à';
    case 'not_equals':
      return kind === 'number' ? '≠' : 'différent de';
    case 'starts_with':
      return 'commence par';
    case 'ends_with':
      return 'se termine par';
    case 'is_empty':
      return 'est vide';
    case 'is_not_empty':
      return "n'est pas vide";
    case 'gt':
      return '>';
    case 'gte':
      return '≥';
    case 'lt':
      return '<';
    case 'lte':
      return '≤';
    case 'between':
      return 'entre';
  }
}

function getValuePlaceholder(kind: FilterColumnKind): string {
  switch (kind) {
    case 'number':
      return 'Valeur numérique...';
    case 'boolean':
      return 'ex. oui / non, Conforme...';
    case 'text':
    default:
      return 'Valeur...';
  }
}

function createEmptyRule<K extends string>(
  columns: ReadonlyArray<AdvancedFilterColumnOption<K>>
): FilterRule<K> {
  const first = columns[0];
  const kind = first?.kind ?? 'text';
  return {
    id: createFilterRuleId(),
    column: first?.key ?? ('' as K),
    operator: getDefaultFilterOperator(kind),
    value: '',
    valueTo: undefined,
    kind,
  };
}

const fieldClass =
  'w-full px-2.5 py-1.5 text-xs bg-surface border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:outline-none focus:border-primary disabled:opacity-45 disabled:cursor-not-allowed';

export function AdvancedFilterModal<K extends string>({
  isOpen,
  columns,
  rules,
  logic,
  onApply,
  onClose,
  previewCount,
  totalCount,
}: AdvancedFilterModalProps<K>) {
  const [draftRules, setDraftRules] = useState<FilterRule<K>[]>([]);
  const [draftLogic, setDraftLogic] = useState<FilterLogic>('AND');

  useEffect(() => {
    if (!isOpen) return;
    const clones = rules.map((rule) => ({ ...rule }));
    setDraftRules(clones.length > 0 ? clones : [createEmptyRule(columns)]);
    setDraftLogic(logic);
  }, [isOpen, rules, logic, columns]);

  const previewTotal = useMemo(() => {
    if (!previewCount) return null;
    return previewCount(draftRules, draftLogic);
  }, [previewCount, draftRules, draftLogic]);

  if (!isOpen) return null;

  const updateRule = (id: string, patch: Partial<FilterRule<K>>) => {
    setDraftRules((prev) =>
      prev.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule))
    );
  };

  const handleColumnChange = (id: string, columnKey: string) => {
    const column = columns.find((option) => option.key === columnKey);
    const kind = column?.kind ?? 'text';
    updateRule(id, {
      column: columnKey as K,
      kind,
      operator: getDefaultFilterOperator(kind),
      value: '',
      valueTo: undefined,
    });
  };

  const handleOperatorChange = (id: string, operator: FilterOperator) => {
    setDraftRules((prev) =>
      prev.map((rule) => {
        if (rule.id !== id) return rule;
        const hidesValue = operator === 'is_empty' || operator === 'is_not_empty';
        return {
          ...rule,
          operator,
          value: hidesValue ? '' : rule.value,
          valueTo: operator === 'between' ? (rule.valueTo ?? '') : undefined,
        };
      })
    );
  };

  const handleMoveRule = (index: number, direction: -1 | 1) => {
    setDraftRules((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const moved = next[index];
      next[index] = next[target];
      next[target] = moved;
      return next;
    });
  };

  const handleAddRule = () => {
    setDraftRules((prev) => [...prev, createEmptyRule(columns)]);
  };

  const handleClearAll = () => {
    setDraftRules([]);
    setDraftLogic('AND');
  };

  const handleApply = (event: React.FormEvent) => {
    event.preventDefault();
    const validRules = draftRules
      .filter((rule) => isFilterRuleActive(rule))
      .map((rule) => ({
        ...rule,
        value:
          rule.operator === 'is_empty' || rule.operator === 'is_not_empty'
            ? ''
            : rule.value.trim(),
        valueTo:
          rule.operator === 'between' ? (rule.valueTo ?? '').trim() : undefined,
      }));
    onApply(validRules, draftLogic);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="advanced-filter-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-surface border border-border-hairline rounded-lg shadow-xl overflow-hidden flex flex-col max-h-[calc(100vh-2rem)]">
        <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-primary shrink-0" />
            <h2 id="advanced-filter-title" className="text-sm font-semibold text-ink">
              Filtre avancé multicritère
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre de filtre avancé"
            className="p-1 text-ink-muted hover:text-ink rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleApply} className="flex flex-col min-h-0 flex-1">
          <div className="p-5 space-y-4 overflow-y-auto">
            <p className="text-xs text-ink-muted leading-[1.45]">
              Combinez plusieurs conditions sur les colonnes du tableau actif. Les règles
              incomplètes sont ignorées à l’application.
            </p>

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-md border border-border-hairline bg-surface-subtle/50 px-3 py-2">
              <span className="text-xs font-medium text-ink">
                Liaison entre les conditions
              </span>
              <div
                role="group"
                aria-label="Combinateur logique des règles de filtrage"
                className="inline-flex rounded-md border border-border-hairline overflow-hidden bg-surface"
              >
                <button
                  type="button"
                  onClick={() => setDraftLogic('AND')}
                  aria-pressed={draftLogic === 'AND'}
                  className={`px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    draftLogic === 'AND'
                      ? 'bg-primary text-primary-fg'
                      : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                  }`}
                >
                  Toutes les règles (ET)
                </button>
                <button
                  type="button"
                  onClick={() => setDraftLogic('OR')}
                  aria-pressed={draftLogic === 'OR'}
                  className={`px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap border-l border-border-hairline ${
                    draftLogic === 'OR'
                      ? 'bg-primary text-primary-fg'
                      : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-subtle'
                  }`}
                >
                  Au moins une règle (OU)
                </button>
              </div>
            </div>

            {draftRules.length === 0 ? (
              <div className="rounded-md border border-dashed border-border-hairline bg-surface-subtle/30 px-4 py-5 text-center">
                <p className="text-xs font-medium text-ink">
                  Aucune condition de filtrage
                </p>
                <p className="text-[11px] text-ink-muted mt-0.5">
                  Cliquez sur « Ajouter une condition » pour définir une règle.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {draftRules.map((rule, index) => {
                  const hidesValue =
                    rule.operator === 'is_empty' || rule.operator === 'is_not_empty';
                  const isBetween = rule.operator === 'between';
                  const hasColumn = rule.column !== '';
                  const allowedOperators = FILTER_OPERATORS_BY_KIND[rule.kind];
                  const columnLabel = `Règle ${index + 1}`;
                  return (
                    <div
                      key={rule.id}
                      className="rounded-md border border-border-hairline bg-surface-subtle/40 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                          {columnLabel}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleMoveRule(index, -1)}
                            disabled={index === 0}
                            title="Monter la règle"
                            aria-label={`Monter la règle ${index + 1}`}
                            className="p-1 text-ink-muted hover:text-ink hover:bg-surface rounded disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMoveRule(index, 1)}
                            disabled={index === draftRules.length - 1}
                            title="Descendre la règle"
                            aria-label={`Descendre la règle ${index + 1}`}
                            className="p-1 text-ink-muted hover:text-ink hover:bg-surface rounded disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftRules((prev) =>
                                prev.filter((item) => item.id !== rule.id)
                              )
                            }
                            title="Supprimer la règle"
                            aria-label={`Supprimer la règle ${index + 1}`}
                            className="p-1 text-ink-muted hover:text-danger hover:bg-danger-bg rounded transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.25fr)] gap-2 items-end">
                        <label className="block space-y-1">
                          <span className="block text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                            Colonne
                          </span>
                          <select
                            aria-label={`Colonne règle ${index + 1}`}
                            value={rule.column}
                            onChange={(event) =>
                              handleColumnChange(rule.id, event.target.value)
                            }
                            className={`${fieldClass} cursor-pointer`}
                          >
                            <option value="">— Choisir —</option>
                            {columns.map((column) => (
                              <option key={column.key} value={column.key}>
                                {column.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="block text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                            Opérateur
                          </span>
                          <select
                            aria-label={`Opérateur règle ${index + 1}`}
                            value={rule.operator}
                            disabled={!hasColumn}
                            onChange={(event) =>
                              handleOperatorChange(
                                rule.id,
                                event.target.value as FilterOperator
                              )
                            }
                            className={`${fieldClass} cursor-pointer`}
                          >
                            {allowedOperators.map((operator) => (
                              <option key={operator} value={operator}>
                                {getOperatorLabel(operator, rule.kind)}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div className="space-y-1">
                          <span className="block text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                            Valeur
                          </span>
                          {hidesValue ? (
                            <div className="px-2.5 py-1.5 text-xs italic text-ink-muted bg-surface border border-dashed border-border-hairline rounded-md">
                              Aucune valeur requise
                            </div>
                          ) : isBetween ? (
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="text"
                                inputMode="decimal"
                                value={rule.value}
                                disabled={!hasColumn}
                                onChange={(event) =>
                                  updateRule(rule.id, { value: event.target.value })
                                }
                                placeholder="Min"
                                aria-label={`Valeur minimale règle ${index + 1}`}
                                className={`${fieldClass} font-mono`}
                              />
                              <input
                                type="text"
                                inputMode="decimal"
                                value={rule.valueTo ?? ''}
                                disabled={!hasColumn}
                                onChange={(event) =>
                                  updateRule(rule.id, { valueTo: event.target.value })
                                }
                                placeholder="Max"
                                aria-label={`Valeur maximale règle ${index + 1}`}
                                className={`${fieldClass} font-mono`}
                              />
                            </div>
                          ) : (
                            <input
                              type="text"
                              inputMode={rule.kind === 'number' ? 'decimal' : 'text'}
                              value={rule.value}
                              disabled={!hasColumn}
                              onChange={(event) =>
                                updateRule(rule.id, { value: event.target.value })
                              }
                              placeholder={getValuePlaceholder(rule.kind)}
                              aria-label={`Valeur règle ${index + 1}`}
                              className={`${fieldClass} ${
                                rule.kind === 'number' ? 'font-mono' : ''
                              }`}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={handleAddRule}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-primary bg-primary/10 border border-primary/25 hover:bg-primary/15 rounded-md transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ajouter une condition</span>
            </button>
          </div>

          <div className="px-5 pb-5 pt-3 border-t border-border-hairline space-y-3 shrink-0">
            {previewCount && previewTotal !== null && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-border-hairline bg-surface-subtle/50 px-3 py-1.5 text-xs">
                <span className="text-ink-muted">Aperçu en direct</span>
                <span className="text-ink text-right tabular-nums">
                  <strong className="font-mono tabular-nums text-primary">
                    {previewTotal.toLocaleString('fr-FR')}
                  </strong>{' '}
                  ligne{previewTotal > 1 ? 's' : ''} correspondante
                  {previewTotal > 1 ? 's' : ''}
                  {typeof totalCount === 'number'
                    ? ` · sur ${totalCount.toLocaleString('fr-FR')}`
                    : ''}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleClearAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Tout effacer</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-semibold text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors cursor-pointer"
                >
                  Appliquer les filtres
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
