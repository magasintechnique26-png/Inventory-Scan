/**
 * @fileoverview Modale de configuration du tri avancé multi-colonnes (jusqu'à 3 niveaux)
 * inspirée du style ERP sobre Odoo / SAP et utilisant les variables de thème actives.
 */

import React, { useEffect, useState } from 'react';
import { ArrowDownWideNarrow, RotateCcw, X } from 'lucide-react';
import { SortCriterion, SortDirection } from '../../utils/tableUtils';

export interface AdvancedSortColumnOption<K extends string = string> {
  key: K;
  label: string;
}

export interface AdvancedSortModalProps<K extends string = string> {
  isOpen: boolean;
  columns: ReadonlyArray<AdvancedSortColumnOption<K>>;
  currentCriteria: ReadonlyArray<SortCriterion<K>>;
  onApply: (criteria: SortCriterion<K>[]) => void;
  onClose: () => void;
}

interface DraftLevel {
  column: string;
  direction: SortDirection;
}

const MAX_LEVELS = 3;

export function AdvancedSortModal<K extends string>({
  isOpen,
  columns,
  currentCriteria,
  onApply,
  onClose,
}: AdvancedSortModalProps<K>) {
  const [levels, setLevels] = useState<DraftLevel[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const next: DraftLevel[] = [];
    for (let i = 0; i < MAX_LEVELS; i++) {
      const c = currentCriteria[i];
      next.push({
        column: c ? c.column : '',
        direction: c ? c.direction : 'asc',
      });
    }
    setLevels(next);
  }, [isOpen, currentCriteria]);

  if (!isOpen) return null;

  const updateLevel = (idx: number, patch: Partial<DraftLevel>) => {
    setLevels((prev) => prev.map((lvl, i) => (i === idx ? { ...lvl, ...patch } : lvl)));
  };

  const handleReset = () => {
    onApply([]);
    onClose();
  };

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    const seen = new Set<string>();
    const valid: SortCriterion<K>[] = [];
    for (const lvl of levels) {
      if (lvl.column && !seen.has(lvl.column)) {
        seen.add(lvl.column);
        valid.push({
          column: lvl.column as K,
          direction: lvl.direction,
        });
      }
    }
    onApply(valid);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="advanced-sort-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-surface border border-border-hairline rounded-lg shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-hairline bg-surface-subtle/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ArrowDownWideNarrow className="w-4 h-4 text-primary shrink-0" />
            <h2 id="advanced-sort-title" className="text-sm font-semibold text-ink">
              Tri avancé multi-colonnes
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer la fenêtre de tri avancé"
            className="p-1 text-ink-muted hover:text-ink rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleApply} className="p-5 space-y-4">
          <p className="text-xs text-ink-muted leading-[1.45]">
            Définissez jusqu’à 3 niveaux de tri hiérarchiques. Les niveaux vides sont ignorés.
          </p>

          <div className="space-y-3">
            {levels.map((lvl, idx) => (
              <div
                key={idx}
                className="grid grid-cols-[74px_1fr_132px] items-center gap-2.5"
              >
                <span className="text-xs font-medium text-ink-muted whitespace-nowrap tabular-nums">
                  Niveau {idx + 1}
                </span>

                <select
                  aria-label={`Colonne niveau ${idx + 1}`}
                  value={lvl.column}
                  onChange={(e) => updateLevel(idx, { column: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
                >
                  <option value="">— Ignorer —</option>
                  {columns.map((col) => (
                    <option key={col.key} value={col.key}>
                      {col.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label={`Ordre niveau ${idx + 1}`}
                  value={lvl.direction}
                  disabled={!lvl.column}
                  onChange={(e) =>
                    updateLevel(idx, { direction: e.target.value as SortDirection })
                  }
                  className="w-full px-2.5 py-1.5 text-xs bg-surface-subtle border border-border-hairline rounded-md text-ink disabled:opacity-45 focus:bg-surface focus:outline-none focus:border-primary cursor-pointer"
                >
                  <option value="asc">Croissant</option>
                  <option value="desc">Décroissant</option>
                </select>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-border-hairline flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Réinitialiser</span>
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
                Appliquer
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
