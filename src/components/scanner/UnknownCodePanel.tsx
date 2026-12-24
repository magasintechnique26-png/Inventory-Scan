/**
 * @fileoverview Panneau de résolution immédiate d'un code inconnu scanné à la douchette :
 * rattachement à une référence existante (multi-codes-barres) ou création d'article à la volée.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Link2, PlusCircle, X } from 'lucide-react';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { RecordScanResult } from '../../hooks/useInventoryData';
import { inventoryRepo } from '../../services/inventoryRepository';
import { InventoryEntry, StockReference } from '../../types/inventory';
import { normalizeCode, parseStrictDecimal } from '../../utils/codeUtils';
import { buildSearchableFields, runHybridSearchScored } from '../../utils/hybridSearch';
import { playErrorBuzz, playSuccessBeep } from '../../utils/sound';

/**
 * Données transmises lorsqu'un code inconnu est résolu et comptabilisé.
 */
export interface UnknownResolutionFeedback {
  /** Saisie d'inventaire créée suite à la résolution. */
  entry: InventoryEntry;
  /** Stock théorique de l'article ciblé ou créé. */
  stockTheorique: number;
  /** Quantité ajoutée lors de cette opération. */
  addedQty: number;
  /** Code article résolu. */
  codeArticle: string;
  /** Indique si le code a été enregistré comme code-barres distinct. */
  matchedViaBarcode: boolean;
  /** Quantité par colis configurée le cas échéant. */
  quantiteColis: number | null;
  /** Indique si la saisie a bien été enregistrée dans SQLite via l'API. */
  syncedToApi?: boolean;
}

/**
 * Propriétés du composant {@link UnknownCodePanel}.
 */
export interface UnknownCodePanelProps {
  /** Code inconnu détecté et quantité demandée lors du scan. */
  unknownScan: { code: string; qty: number };
  /** Liste complète des références disponibles pour le rattachement. */
  references: StockReference[];
  /** Emplacement actif de la session utilisé par défaut lors d'une création. */
  activeEmplacement: string;
  /** Indique si le retour sonore est activé. */
  soundEnabled: boolean;
  /** Enregistre une saisie via l'API FastAPI (avec repli local). */
  onRecordScanEntry?: (input: {
    reference: StockReference;
    barcodeScanned: string;
    quantite: number;
    emplacementOverride?: string;
  }) => Promise<RecordScanResult>;
  /** Callback appelé après rattachement ou création réussie. */
  onResolved: (feedback: UnknownResolutionFeedback) => void;
  /** Callback appelé si l'opérateur ignore le code inconnu. */
  onDismiss: () => void;
}

/**
 * Affiche l'interface d'alerte et de résolution rapide lorsqu'un code scanné
 * ne correspond ni à un code-barres enregistré ni à un code article existant.
 *
 * @param props - Informations du scan inconnu et gestionnaires de résolution.
 * @returns Le panneau contextuel de rattachement ou de création.
 */
export const UnknownCodePanel: React.FC<UnknownCodePanelProps> = ({
  unknownScan,
  references,
  activeEmplacement,
  soundEnabled,
  onRecordScanEntry,
  onResolved,
  onDismiss,
}) => {
  const [unknownMode, setUnknownMode] = useState<'attach' | 'create'>(
    references.length > 0 ? 'attach' : 'create'
  );
  const [attachSearch, setAttachSearch] = useState('');
  const debouncedAttachSearch = useDebouncedValue(attachSearch, 150);
  const [selectedAttachRefId, setSelectedAttachRefId] = useState(references[0]?.id ?? '');

  // Découplage strict entre la quantité à comptabiliser pour ce scan et le conditionnement du code-barres
  const [scanQty, setScanQty] = useState(String(unknownScan.qty));
  const [colisQty, setColisQty] = useState('1');

  const [newRefCode, setNewRefCode] = useState(unknownScan.code);
  const [newRefDesignation, setNewRefDesignation] = useState('');
  const [newRefLocation, setNewRefLocation] = useState(activeEmplacement);
  const [newRefStockTheo, setNewRefStockTheo] = useState('0');
  const [unknownError, setUnknownError] = useState<string | null>(null);

  const indexedAttachRefs = useMemo(
    () =>
      references.map((r) => ({
        reference: r,
        searchFields: buildSearchableFields({
          code_article: r.code_article,
          designation: r.designation,
          emplacement: r.emplacement_defaut,
        }),
      })),
    [references]
  );

  const filteredAttachRefs = useMemo(() => {
    if (!debouncedAttachSearch.trim()) {
      return references.slice(0, 30).map((reference) => ({
        reference,
        isTopMatch: false,
      }));
    }
    return runHybridSearchScored(indexedAttachRefs, debouncedAttachSearch)
      .slice(0, 30)
      .map((entry) => ({
        reference: entry.item.reference,
        isTopMatch: entry.isTopMatch,
      }));
  }, [references, indexedAttachRefs, debouncedAttachSearch]);

  useEffect(() => {
    if (filteredAttachRefs.length === 0) {
      setSelectedAttachRefId('');
      return;
    }
    if (debouncedAttachSearch.trim()) {
      setSelectedAttachRefId(filteredAttachRefs[0].reference.id);
      return;
    }
    setSelectedAttachRefId((prev) =>
      filteredAttachRefs.some((r) => r.reference.id === prev)
        ? prev
        : filteredAttachRefs[0].reference.id
    );
  }, [filteredAttachRefs, debouncedAttachSearch]);

  const normalizedNewRefCode = normalizeCode(newRefCode) || unknownScan.code;
  const willCreateDistinctBarcode = unknownScan.code !== normalizedNewRefCode;

  const handleAttachUnknown = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetRef = filteredAttachRefs.find(
      (r) => r.reference.id === selectedAttachRefId
    )?.reference;
    if (!targetRef) {
      playErrorBuzz(soundEnabled);
      setUnknownError('Aucun article correspondant au filtre actif n’est sélectionné.');
      return;
    }

    const parsedScanQty = parseStrictDecimal(scanQty);
    if (parsedScanQty === null || parsedScanQty <= 0) {
      playErrorBuzz(soundEnabled);
      setUnknownError('La quantité à comptabiliser doit être strictement supérieure à 0.');
      return;
    }

    const parsedColisQty = parseStrictDecimal(colisQty);
    if (parsedColisQty === null || parsedColisQty <= 0) {
      playErrorBuzz(soundEnabled);
      setUnknownError('La quantité par colis du code-barre doit être strictement supérieure à 0.');
      return;
    }

    const addResult = inventoryRepo.addBarcode({
      ref_id: targetRef.id,
      barcode: unknownScan.code,
      quantite_colis: parsedColisQty,
    });

    if (!addResult.ok) {
      playErrorBuzz(soundEnabled);
      setUnknownError(
        'reason' in addResult ? addResult.reason : 'Impossible d’ajouter le code-barre.'
      );
      return;
    }

    const entryResult = onRecordScanEntry
      ? await onRecordScanEntry({
          reference: targetRef,
          barcodeScanned: unknownScan.code,
          quantite: parsedScanQty,
        })
      : inventoryRepo.recordEntry({
          reference: targetRef,
          barcodeScanned: unknownScan.code,
          quantite: parsedScanQty,
        });

    if (!entryResult.ok) {
      playErrorBuzz(soundEnabled);
      setUnknownError(entryResult.error);
      return;
    }

    const entry = entryResult.entry;
    playSuccessBeep(soundEnabled);
    onResolved({
      entry,
      stockTheorique: targetRef.stock_theorique,
      addedQty: entry.quantite,
      codeArticle: targetRef.code_article,
      matchedViaBarcode: true,
      quantiteColis: addResult.barcode.quantite_colis,
      syncedToApi: Boolean('syncedToApi' in entryResult && entryResult.syncedToApi),
    });
  };

  const handleCreateUnknownRef = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = normalizeCode(newRefCode) || unknownScan.code;
    const cleanDesig = newRefDesignation.trim();
    if (!cleanDesig) {
      playErrorBuzz(soundEnabled);
      setUnknownError('La désignation de l’article est requise.');
      return;
    }

    const existingRef = references.find((r) => r.code_article === cleanCode);
    if (existingRef) {
      playErrorBuzz(soundEnabled);
      setUnknownError(
        `La référence ${cleanCode} existe déjà (« ${existingRef.designation} »). Utilisez « Rattacher à une référence » pour lui associer ce code-barre sans écraser la fiche existante.`
      );
      return;
    }

    const stockNum =
      newRefStockTheo.trim() === '' ? 0 : parseStrictDecimal(newRefStockTheo);
    if (stockNum === null) {
      playErrorBuzz(soundEnabled);
      setUnknownError('Le stock théorique doit être un nombre décimal valide.');
      return;
    }
    if (stockNum < 0) {
      playErrorBuzz(soundEnabled);
      setUnknownError('Le stock théorique ne peut pas être négatif.');
      return;
    }

    const parsedScanQty = parseStrictDecimal(scanQty);
    if (parsedScanQty === null || parsedScanQty <= 0) {
      playErrorBuzz(soundEnabled);
      setUnknownError('La quantité à comptabiliser doit être strictement supérieure à 0.');
      return;
    }

    let parsedColisQty = 1;
    if (unknownScan.code !== cleanCode) {
      const checkedColis = parseStrictDecimal(colisQty);
      if (checkedColis === null || checkedColis <= 0) {
        playErrorBuzz(soundEnabled);
        setUnknownError('La quantité par colis du code-barre doit être strictement supérieure à 0.');
        return;
      }
      parsedColisQty = checkedColis;
    }

    const upsertResult = inventoryRepo.upsertReference({
      code_article: cleanCode,
      designation: cleanDesig,
      emplacement_defaut: newRefLocation,
      stock_theorique: stockNum,
      preventOverwrite: true,
    });

    if (!upsertResult.ok) {
      playErrorBuzz(soundEnabled);
      setUnknownError(upsertResult.error);
      return;
    }

    const reference = upsertResult.reference;
    let createdBarcodeColis: number | null = null;

    if (unknownScan.code !== reference.code_article) {
      const barcodeResult = inventoryRepo.addBarcode({
        ref_id: reference.id,
        barcode: unknownScan.code,
        quantite_colis: parsedColisQty,
      });
      if (!barcodeResult.ok) {
        if (upsertResult.created) {
          inventoryRepo.deleteReference(reference.id);
        }
        playErrorBuzz(soundEnabled);
        setUnknownError(
          'reason' in barcodeResult
            ? barcodeResult.reason
            : 'Impossible de rattacher le code-barre à la référence créée.'
        );
        return;
      }
      createdBarcodeColis = barcodeResult.barcode.quantite_colis;
    }

    const entryResult = onRecordScanEntry
      ? await onRecordScanEntry({
          reference,
          barcodeScanned: unknownScan.code,
          quantite: parsedScanQty,
        })
      : inventoryRepo.recordEntry({
          reference,
          barcodeScanned: unknownScan.code,
          quantite: parsedScanQty,
        });

    if (!entryResult.ok) {
      playErrorBuzz(soundEnabled);
      setUnknownError(entryResult.error);
      return;
    }

    const entry = entryResult.entry;
    playSuccessBeep(soundEnabled);
    onResolved({
      entry,
      stockTheorique: reference.stock_theorique,
      addedQty: entry.quantite,
      codeArticle: reference.code_article,
      matchedViaBarcode: unknownScan.code !== reference.code_article,
      quantiteColis: createdBarcodeColis,
      syncedToApi: Boolean('syncedToApi' in entryResult && entryResult.syncedToApi),
    });
  };

  return (
    <div className="mt-5 p-4 bg-danger-bg border border-danger/30 rounded-md">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-semibold text-danger-ink">
              Code inconnu : <span className="font-mono">{unknownScan.code}</span>
            </h2>
            <p className="text-xs text-danger-sub mt-0.5">
              Rattachez ce code-barre à une référence existante ou créez l’article à la volée (quantité à comptabiliser :{' '}
              <span className="font-mono tabular-nums">{scanQty.trim() || unknownScan.qty}</span>).
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Ignorer le code inconnu"
          className="p-1 text-danger-sub hover:text-ink cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Sélecteur d'action */}
      <div className="mt-3.5 flex items-center gap-1 p-1 bg-surface border border-border-hairline rounded-md w-fit">
        <button
          type="button"
          onClick={() => {
            setUnknownMode('attach');
            setUnknownError(null);
          }}
          disabled={references.length === 0}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
            unknownMode === 'attach'
              ? 'bg-primary text-primary-fg'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          <Link2 className="w-3.5 h-3.5" />
          <span>Rattacher à une référence</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setUnknownMode('create');
            setUnknownError(null);
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
            unknownMode === 'create'
              ? 'bg-primary text-primary-fg'
              : 'text-ink-muted hover:text-ink'
          }`}
        >
          <PlusCircle className="w-3.5 h-3.5" />
          <span>Créer la référence</span>
        </button>
      </div>

      {unknownError && (
        <div role="alert" className="mt-3 text-xs font-medium text-danger">
          {unknownError}
        </div>
      )}

      {unknownMode === 'attach' ? (
        <form
          onSubmit={handleAttachUnknown}
          className="mt-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
        >
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-ink mb-1">
              Filtrer les articles
            </label>
            <input
              type="text"
              value={attachSearch}
              onChange={(e) => setAttachSearch(e.target.value)}
              placeholder="Rechercher code ou désignation..."
              className="w-full px-3 py-2 text-sm bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-ink mb-1">
              Référence cible
            </label>
            <select
              value={selectedAttachRefId}
              onChange={(e) => setSelectedAttachRefId(e.target.value)}
              disabled={filteredAttachRefs.length === 0}
              className="w-full px-3 py-2 text-sm bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary disabled:bg-surface-subtle disabled:text-ink-muted"
            >
              {filteredAttachRefs.length === 0 ? (
                <option value="">Aucun article correspondant</option>
              ) : (
                filteredAttachRefs.map(({ reference: ref, isTopMatch }) => (
                  <option key={ref.id} value={ref.id}>
                    {isTopMatch ? '★ ' : ''}
                    {ref.code_article} — {ref.designation}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Qté à comptabiliser
            </label>
            <input
              type="number"
              min="0.0001"
              step="any"
              value={scanQty}
              onChange={(e) => setScanQty(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Qté / colis (code-barre)
            </label>
            <input
              type="number"
              min="0.0001"
              step="any"
              value={colisQty}
              onChange={(e) => setColisQty(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={filteredAttachRefs.length === 0 || !selectedAttachRefId}
              className="w-full px-4 py-2 text-sm font-medium text-secondary-fg bg-secondary hover:bg-secondary-hover disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              Rattacher
            </button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={handleCreateUnknownRef}
          className="mt-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
        >
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Code Article
            </label>
            <input
              type="text"
              value={newRefCode}
              onChange={(e) => setNewRefCode(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono uppercase bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-ink mb-1">
              Désignation
            </label>
            <input
              type="text"
              value={newRefDesignation}
              onChange={(e) => setNewRefDesignation(e.target.value)}
              placeholder="Libellé de l'article..."
              className="w-full px-3 py-2 text-sm bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Emplacement
            </label>
            <input
              type="text"
              value={newRefLocation}
              onChange={(e) => setNewRefLocation(e.target.value)}
              placeholder="Ex: A-01"
              className="w-full px-3 py-2 text-sm font-mono uppercase bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Stock théorique
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={newRefStockTheo}
              onChange={(e) => setNewRefStockTheo(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-ink mb-1">
              Qté à comptabiliser
            </label>
            <input
              type="number"
              min="0.0001"
              step="any"
              value={scanQty}
              onChange={(e) => setScanQty(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
            />
          </div>
          {willCreateDistinctBarcode && (
            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-ink mb-1">
                Qté / colis (code-barre <span className="font-mono">{unknownScan.code}</span>)
              </label>
              <input
                type="number"
                min="0.0001"
                step="any"
                value={colisQty}
                onChange={(e) => setColisQty(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-surface border border-border-hairline rounded-md text-ink focus:outline-none focus:border-primary"
              />
            </div>
          )}
          <div className="md:col-span-3 md:col-start-10">
            <button
              type="submit"
              className="w-full px-4 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              Créer &amp; Scanner
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
