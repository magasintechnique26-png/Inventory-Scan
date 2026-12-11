/**
 * @fileoverview Tableau paginé du journal des saisies scannées à la douchette,
 * avec ajustement rapide de quantité (+/-), suppression unitaire et vidage sécurisé.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import { inventoryRepo, StorageWriteResult } from '../../services/inventoryRepository';
import { InventoryEntry } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal, roundQty } from '../../utils/codeUtils';
import { InlineLocationEditor } from '../common/InlineLocationEditor';
import { PaginationBar } from '../common/PaginationBar';

/**
 * Propriétés du composant {@link RecentEntriesTable}.
 */
export interface RecentEntriesTableProps {
  /** Liste complète des saisies d'inventaire (triées de la plus récente à la plus ancienne). */
  entries: InventoryEntry[];
  /** Cumul des quantités comptées indexé par `code_article`. */
  countedByCode: Map<string, number>;
  /** Stock théorique indexé par `code_article`. */
  stockTheoByCode: Map<string, number>;
  /** Indique si la barre latérale est ouverte pour afficher la colonne Cumul / Théo. */
  isSidebarOpen: boolean;
  /** Callback notifiant une modification des saisies. */
  onDataChanged: () => void;
  /** Callback appelé après vidage complet du journal pour réinitialiser la bannière de retour. */
  onCleared: () => void;
  /** Callback remontant une erreur de sauvegarde locale. */
  onStorageError?: (error: string | null) => void;
  /** Emplacement actif de la session utilisé pour réinitialiser la pagination lors d'un changement de session. */
  activeEmplacement?: string;
  /** Callback restaurant le focus sur le champ de scan principal. */
  onRequestFocusScanner: () => void;
  /** Met à jour la quantité d'une saisie via l'API FastAPI (avec repli local). */
  onUpdateScanQuantity?: (entryId: string, quantite: number) => Promise<StorageWriteResult>;
  /** Met à jour l'emplacement d'une saisie via l'API FastAPI (avec repli local). */
  onUpdateScanLocation?: (
    entryId: string,
    emplacement: string
  ) => Promise<{ ok: true; syncedToApi: boolean } | { ok: false; error: string }>;
  /** Emplacements connus proposés en autocomplétion lors de l'édition sur ligne. */
  distinctLocations?: string[];
  /** Affiche une notification globale (succès SQLite ou repli local). */
  onNotifyToast?: (notice: {
    kind: 'copy' | 'info' | 'warn';
    title: string;
    detail?: string;
  }) => void;
  /** Supprime une saisie via l'API FastAPI (avec repli local). */
  onDeleteScanEntry?: (entryId: string) => Promise<StorageWriteResult>;
  /** Vide le journal des saisies via l'API FastAPI (avec repli local). */
  onClearAllScans?: () => Promise<StorageWriteResult>;
  /** Identifiant de la saisie actuellement sélectionnée pour modification dans la zone de saisie. */
  selectedEntryId?: string | null;
  /** Callback appelé lorsqu'une ligne est sélectionnée pour être modifiée dans la zone de saisie. */
  onSelectEntry?: (entry: InventoryEntry) => void;
}

/**
 * Affiche le journal paginé des saisies récentes avec modification rapide des quantités
 * et confirmation inline avant suppression globale.
 *
 * @param props - Données de saisies, index de cumul et gestionnaires d'événements.
 * @returns La section tableau des saisies récentes.
 */
export const RecentEntriesTable: React.FC<RecentEntriesTableProps> = ({
  entries,
  countedByCode,
  stockTheoByCode,
  isSidebarOpen,
  onDataChanged,
  onCleared,
  onStorageError,
  activeEmplacement = '',
  onRequestFocusScanner,
  onUpdateScanQuantity,
  onUpdateScanLocation,
  distinctLocations = [],
  onNotifyToast,
  onDeleteScanEntry,
  onClearAllScans,
  selectedEntryId = null,
  onSelectEntry,
}) => {
  const [confirmClearEntries, setConfirmClearEntries] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [updatingEntryIds, setUpdatingEntryIds] = useState<Record<string, boolean>>({});
  const [editingQtyId, setEditingQtyId] = useState<string | null>(null);
  const [editingQtyValue, setEditingQtyValue] = useState('');
  const [editingLocationEntryId, setEditingLocationEntryId] = useState<string | null>(null);
  const [editingLocationValue, setEditingLocationValue] = useState('');
  const [updatingLocationEntryId, setUpdatingLocationEntryId] = useState<string | null>(null);
  const inlineLocationInputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);

  const setEntryUpdating = (entryId: string, updating: boolean) => {
    setUpdatingEntryIds((prev) => {
      if (updating) {
        return { ...prev, [entryId]: true };
      }
      const next = { ...prev };
      delete next[entryId];
      return next;
    });
  };

  const applyQuantityUpdate = async (entryId: string, nextQty: number): Promise<boolean> => {
    setEntryUpdating(entryId, true);
    try {
      const res = onUpdateScanQuantity
        ? await onUpdateScanQuantity(entryId, nextQty)
        : inventoryRepo.updateEntryQuantity(entryId, nextQty);
      if (!res.ok) {
        onStorageError?.(res.error);
        return false;
      }
      onStorageError?.(null);
      onDataChanged();
      onRequestFocusScanner();
      return true;
    } finally {
      setEntryUpdating(entryId, false);
    }
  };

  const commitInlineQtyEdit = async (entry: InventoryEntry) => {
    if (editingQtyId !== entry.id) return;
    const parsed = parseStrictDecimal(editingQtyValue);
    if (parsed === null || parsed <= 0) {
      onStorageError?.(
        parsed !== null && parsed <= 0
          ? 'La quantité doit être strictement supérieure à 0.'
          : `Quantité invalide (« ${editingQtyValue.trim()} »).`
      );
      setEditingQtyId(null);
      return;
    }
    const nextQty = roundQty(parsed);
    setEditingQtyId(null);
    if (nextQty === entry.quantite) {
      onStorageError?.(null);
      return;
    }
    await applyQuantityUpdate(entry.id, nextQty);
  };

  const startInlineLocationEdit = (entry: InventoryEntry) => {
    if (updatingLocationEntryId === entry.id) return;
    setEditingQtyId(null);
    setEditingQtyValue('');
    setEditingLocationEntryId(entry.id);
    setEditingLocationValue(entry.emplacement);
    window.requestAnimationFrame(() => {
      inlineLocationInputRef.current?.focus();
      inlineLocationInputRef.current?.select();
    });
  };

  const cancelInlineLocationEdit = () => {
    setEditingLocationEntryId(null);
    setEditingLocationValue('');
    onRequestFocusScanner();
  };

  /**
   * Persiste l'emplacement modifié directement sur la ligne, avec repli local
   * et statut explicite (SQLite vs mode local).
   */
  const commitInlineLocationEdit = async (entry: InventoryEntry) => {
    if (editingLocationEntryId !== entry.id || updatingLocationEntryId === entry.id) return;
    const nextLocation = normalizeCode(editingLocationValue) || 'NON DÉFINI';
    if (nextLocation === entry.emplacement) {
      setEditingLocationEntryId(null);
      setEditingLocationValue('');
      onStorageError?.(null);
      onRequestFocusScanner();
      return;
    }

    setUpdatingLocationEntryId(entry.id);
    try {
      const res = onUpdateScanLocation
        ? await onUpdateScanLocation(entry.id, nextLocation)
        : inventoryRepo.updateEntryLocation(entry.id, nextLocation);
      if (!res.ok) {
        onStorageError?.(res.error);
        onNotifyToast?.({
          kind: 'warn',
          title: 'Échec de mise à jour de l’emplacement',
          detail: `${entry.code_article} — ${res.error}`,
        });
        return;
      }
      const syncedToApi = 'syncedToApi' in res && res.syncedToApi;
      onStorageError?.(null);
      setEditingLocationEntryId(null);
      setEditingLocationValue('');
      onDataChanged();
      onNotifyToast?.(
        syncedToApi
          ? {
              kind: 'info',
              title: 'Emplacement mis à jour dans SQLite',
              detail: `${entry.code_article} : ${entry.emplacement} → ${nextLocation}`,
            }
          : {
              kind: 'warn',
              title: 'Emplacement mis à jour en local uniquement (hors SQLite)',
              detail: `${entry.code_article} : ${entry.emplacement} → ${nextLocation} — API SQLite indisponible`,
            }
      );
      onRequestFocusScanner();
    } finally {
      setUpdatingLocationEntryId(null);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [pageSize, activeEmplacement]);

  useEffect(() => {
    if (entries.length === 0) {
      setCurrentPage(1);
    }
  }, [entries.length]);

  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  const visibleEntries = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return entries.slice(start, start + pageSize);
  }, [entries, safePage, pageSize]);

  const totalUnitsScanned = useMemo(
    () => roundQty(entries.reduce((sum, e) => sum + e.quantite, 0)),
    [entries]
  );

  return (
    <section className="bg-surface border border-border-hairline rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-border-hairline flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-sm font-semibold text-ink">
            Saisies enregistrées
          </h2>
          <span className="text-xs text-ink-muted font-mono tabular-nums">
            {entries.length} ligne{entries.length > 1 ? 's' : ''} · {totalUnitsScanned} unité
            {totalUnitsScanned > 1 ? 's' : ''}
          </span>
        </div>

        {entries.length > 0 && (
          <div className="flex items-center gap-2">
            {!confirmClearEntries ? (
              <button
                type="button"
                onClick={() => setConfirmClearEntries(true)}
                className="text-xs font-medium text-ink-muted hover:text-danger transition-colors cursor-pointer whitespace-nowrap"
              >
                Vider les saisies
              </button>
            ) : (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-danger font-medium">Effacer toutes les saisies ?</span>
                <button
                  type="button"
                  onClick={async () => {
                    const res = onClearAllScans
                      ? await onClearAllScans()
                      : inventoryRepo.clearEntries();
                    setConfirmClearEntries(false);
                    if (!res.ok) {
                      onStorageError?.(res.error);
                      onRequestFocusScanner();
                      return;
                    }
                    onStorageError?.(null);
                    onCleared();
                    onDataChanged();
                    onRequestFocusScanner();
                  }}
                  className="px-2.5 py-1 bg-danger text-danger-fg rounded font-medium cursor-pointer"
                >
                  Confirmer
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearEntries(false)}
                  className="px-2.5 py-1 bg-surface-subtle text-ink rounded font-medium cursor-pointer"
                >
                  Non
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <p className="text-sm font-medium text-ink">
            Aucun scan enregistré pour le moment
          </p>
          <p className="text-xs text-ink-muted mt-1">
            Placez le curseur dans le champ de scan ci-dessus et scannez votre premier article à la douchette.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto w-full">
          <datalist id="recent-entries-locations">
            {distinctLocations.map((loc) => (
              <option key={loc} value={loc} />
            ))}
          </datalist>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline bg-surface-subtle/70 text-xs font-medium text-ink-muted">
                <th scope="col" className="py-2.5 px-3 text-center whitespace-nowrap w-12 font-mono text-xs font-semibold text-ink-muted">
                  N°
                </th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">Heure</th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">Emplacement</th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">Code Article</th>
                <th scope="col" className="py-2.5 px-4 min-w-[200px]">Désignation</th>
                <th scope="col" className="py-2.5 px-4 whitespace-nowrap">Code Scanné</th>
                <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">Quantité</th>
                {!isSidebarOpen && (
                  <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap hidden md:table-cell">
                    Cumul / Théo.
                  </th>
                )}
                <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline/70 text-sm">
              {visibleEntries.map((entry, index) => {
                const lineNumber = (safePage - 1) * pageSize + index + 1;
                const totalArticle = countedByCode.get(entry.code_article) ?? entry.quantite;
                const theoArticle = stockTheoByCode.get(entry.code_article);
                const isUpdating = Boolean(updatingEntryIds[entry.id]);
                const isEditingInline = editingQtyId === entry.id;
                const isSelected = selectedEntryId === entry.id;
                return (
                  <tr
                    key={entry.id}
                    onClick={() => onSelectEntry?.(entry)}
                    className={`transition-colors ${
                      onSelectEntry ? 'cursor-pointer' : ''
                    } ${
                      isSelected
                        ? 'bg-primary/10 hover:bg-primary/15'
                        : 'hover:bg-surface-subtle/60'
                    }`}
                  >
                    <td className="py-2.5 px-3 text-center font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap w-12">
                      {lineNumber}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-ink-muted tabular-nums whitespace-nowrap">
                      {new Date(entry.timestamp).toLocaleTimeString('fr-FR', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                    <td
                      className="py-2.5 px-4 whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <InlineLocationEditor
                        isEditing={editingLocationEntryId === entry.id}
                        currentLocation={entry.emplacement}
                        draftValue={editingLocationValue}
                        itemLabel={entry.code_article}
                        datalistId="recent-entries-locations"
                        inputRef={inlineLocationInputRef}
                        onStartEdit={() => startInlineLocationEdit(entry)}
                        onDraftChange={setEditingLocationValue}
                        onSave={() => void commitInlineLocationEdit(entry)}
                        onCancel={cancelInlineLocationEdit}
                      />
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs font-semibold text-primary whitespace-nowrap">
                      {entry.code_article}
                    </td>
                    <td
                      className="py-2.5 px-4 text-ink max-w-[260px] sm:max-w-none truncate"
                      title={entry.designation}
                    >
                      {entry.designation}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-ink-muted whitespace-nowrap">
                      {entry.barcode_scanned}
                    </td>
                    <td
                      className="py-2.5 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            if (entry.quantite > 1 && !isUpdating) {
                              await applyQuantityUpdate(entry.id, roundQty(entry.quantite - 1));
                            }
                          }}
                          disabled={entry.quantite <= 1 || isUpdating}
                          aria-label="Diminuer la quantité"
                          className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        {isEditingInline ? (
                          <input
                            type="text"
                            inputMode="decimal"
                            autoFocus
                            value={editingQtyValue}
                            onChange={(e) => setEditingQtyValue(e.target.value)}
                            onFocus={(e) => e.currentTarget.select()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                skipBlurCommitRef.current = true;
                                void commitInlineQtyEdit(entry).finally(() => {
                                  skipBlurCommitRef.current = false;
                                });
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                skipBlurCommitRef.current = true;
                                setEditingQtyId(null);
                                onRequestFocusScanner();
                              }
                            }}
                            onBlur={() => {
                              if (skipBlurCommitRef.current) {
                                skipBlurCommitRef.current = false;
                                return;
                              }
                              void commitInlineQtyEdit(entry);
                            }}
                            disabled={isUpdating}
                            aria-label={`Modifier la quantité pour ${entry.code_article}`}
                            className="w-20 px-1.5 py-0.5 text-center font-mono text-sm font-semibold tabular-nums bg-surface border border-primary rounded text-ink focus:outline-none focus:ring-2 focus:ring-primary/25"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (isUpdating) return;
                              skipBlurCommitRef.current = false;
                              setEditingLocationEntryId(null);
                              setEditingLocationValue('');
                              setEditingQtyId(entry.id);
                              setEditingQtyValue(String(entry.quantite));
                            }}
                            disabled={isUpdating}
                            title="Cliquer pour saisir la quantité au clavier"
                            aria-label={`Éditer la quantité de ${entry.code_article} (${entry.quantite})`}
                            className="font-mono font-semibold tabular-nums min-w-[2.25rem] px-1.5 py-0.5 rounded text-center text-ink hover:bg-surface-subtle border border-transparent hover:border-border-hairline transition-colors cursor-text disabled:opacity-50"
                          >
                            {entry.quantite}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            if (!isUpdating) {
                              await applyQuantityUpdate(entry.id, roundQty(entry.quantite + 1));
                            }
                          }}
                          disabled={isUpdating}
                          aria-label="Augmenter la quantité"
                          className="p-1 rounded border border-border-hairline text-ink-muted hover:text-ink hover:bg-surface disabled:opacity-35 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                    {!isSidebarOpen && (
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap hidden md:table-cell text-ink-muted">
                        <span className="font-semibold text-ink">{totalArticle}</span>
                        <span> / {theoArticle !== undefined ? theoArticle : '—'}</span>
                      </td>
                    )}
                    <td
                      className="py-2.5 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        {onSelectEntry && (
                          <button
                            type="button"
                            onClick={() => onSelectEntry(entry)}
                            aria-label={`Modifier ${entry.code_article} dans la zone de saisie`}
                            title="Charger dans la zone de saisie"
                            className={`p-1.5 rounded transition-colors cursor-pointer ${
                              isSelected
                                ? 'text-primary bg-primary/15'
                                : 'text-ink-muted hover:text-primary hover:bg-primary/10'
                            }`}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            const res = onDeleteScanEntry
                              ? await onDeleteScanEntry(entry.id)
                              : inventoryRepo.deleteEntry(entry.id);
                            if (!res.ok) {
                              onStorageError?.(res.error);
                              onRequestFocusScanner();
                              return;
                            }
                            onStorageError?.(null);
                            onDataChanged();
                            onRequestFocusScanner();
                          }}
                          aria-label="Supprimer cette saisie"
                          className="p-1.5 rounded text-ink-muted hover:text-danger hover:bg-danger-bg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {entries.length > 0 && (
        <PaginationBar
          currentPage={safePage}
          totalItems={entries.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          itemLabel="saisies"
        />
      )}
    </section>
  );
};
