/**
 * @fileoverview Barre supérieure de la vue Saisie Douchette dédiée à la gestion de
 * l'emplacement actif de session (modification, annulation, raccourcis rapides).
 */

import React, { useEffect, useRef, useState } from 'react';
import { MapPin, Pencil, RotateCcw } from 'lucide-react';
import { inventoryRepo } from '../../services/inventoryRepository';
import { normalizeCode } from '../../utils/codeUtils';
import { playErrorBuzz, playLocationTone } from '../../utils/sound';

/**
 * Propriétés du composant {@link SessionLocationBar}.
 */
export interface SessionLocationBarProps {
  /** Emplacement actuellement forcé pour la session (chaîne vide = mode par défaut). */
  activeEmplacement: string;
  /** Indique si le retour sonore Web Audio est activé. */
  soundEnabled: boolean;
  /** Liste des emplacements distincts connus pour les raccourcis et l'autocomplétion. */
  distinctLocations: string[];
  /** Callback appelé lorsque l'utilisateur ouvre ou ferme l'édition d'emplacement. */
  onEditingChange: (isEditing: boolean) => void;
  /** Callback notifiant un changement de configuration persisté en base. */
  onDataChanged: () => void;
  /** Callback remontant une erreur d'écriture locale. */
  onStorageError?: (error: string | null) => void;
  /** Callback restaurant le focus clavier sur le champ principal de la douchette. */
  onRequestFocusScanner: () => void;
}

/**
 * Affiche l'emplacement actif de la session de scan, les boutons d'action
 * (« Modifier Emplacement », « Annuler Emplacement ») et les raccourcis rapides.
 *
 * @param props - État de session et callbacks de mise à jour.
 * @returns La section d'en-tête dédiée à l'emplacement actif.
 */
export const SessionLocationBar: React.FC<SessionLocationBarProps> = ({
  activeEmplacement,
  soundEnabled,
  distinctLocations,
  onEditingChange,
  onDataChanged,
  onStorageError,
  onRequestFocusScanner,
}) => {
  const locationInputRef = useRef<HTMLInputElement>(null);
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [locationDraft, setLocationDraft] = useState(activeEmplacement);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);

  useEffect(() => {
    setLocationDraft(activeEmplacement);
  }, [activeEmplacement]);

  const setEditing = (editing: boolean) => {
    setIsEditingLocation(editing);
    onEditingChange(editing);
  };

  const handleOpenEditLocation = () => {
    setLocationDraft(activeEmplacement);
    setEditing(true);
    setLocationNotice(null);
    window.requestAnimationFrame(() => {
      locationInputRef.current?.focus({ preventScroll: true });
      locationInputRef.current?.select();
    });
  };

  const handleApplyLocation = (e?: React.FormEvent, explicitValue?: string) => {
    if (e) e.preventDefault();
    const nextVal = normalizeCode(explicitValue ?? locationDraft);
    const res = inventoryRepo.setActiveEmplacement(nextVal);
    if (!res.ok) {
      playErrorBuzz(soundEnabled);
      setLocationNotice(null);
      onStorageError?.(res.error);
      return;
    }
    onStorageError?.(null);
    playLocationTone(soundEnabled);
    setEditing(false);
    setLocationNotice(
      nextVal
        ? `Emplacement actif défini sur ${nextVal}`
        : 'Emplacement réinitialisé (utilisation par défaut des articles)'
    );
    onDataChanged();
    onRequestFocusScanner();
  };

  const handleCancelLocation = () => {
    const res = inventoryRepo.setActiveEmplacement('');
    if (!res.ok) {
      playErrorBuzz(soundEnabled);
      setLocationNotice(null);
      onStorageError?.(res.error);
      return;
    }
    onStorageError?.(null);
    setLocationDraft('');
    setEditing(false);
    playLocationTone(soundEnabled);
    setLocationNotice('Emplacement annulé : retour au mode par défaut.');
    onDataChanged();
    onRequestFocusScanner();
  };

  return (
    <section className="bg-surface border border-border-hairline rounded-lg p-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-ink-muted">
              Emplacement de la session de scan
            </div>
            {!isEditingLocation ? (
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                {activeEmplacement ? (
                  <span className="font-mono text-lg font-bold text-ink tracking-tight">
                    {activeEmplacement}
                  </span>
                ) : (
                  <span className="text-base font-semibold text-ink-muted">
                    Aucun emplacement forcé
                  </span>
                )}
                <span className="text-xs text-ink-muted">
                  {activeEmplacement
                    ? 'Appliqué automatiquement à chaque scan'
                    : 'Utilise l’emplacement par défaut de chaque référence'}
                </span>
              </div>
            ) : (
              <form
                onSubmit={handleApplyLocation}
                className="mt-1.5 flex flex-wrap items-center gap-2"
              >
                <input
                  ref={locationInputRef}
                  type="text"
                  value={locationDraft}
                  onChange={(e) => setLocationDraft(e.target.value)}
                  placeholder="Saisir ou scanner emplacement (ex: A-01-02)"
                  list="warehouse-locations-list"
                  className="w-full sm:w-80 lg:w-96 px-3 py-1.5 text-sm font-mono uppercase bg-surface border border-primary rounded-md text-ink focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                <datalist id="warehouse-locations-list">
                  {distinctLocations.map((loc) => (
                    <option key={loc} value={loc} />
                  ))}
                </datalist>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Appliquer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setLocationDraft(activeEmplacement);
                    onRequestFocusScanner();
                  }}
                  className="px-3 py-1.5 text-sm font-medium text-ink-muted hover:text-ink bg-surface-subtle hover:bg-canvas rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Fermer
                </button>
              </form>
            )}
          </div>
        </div>

        {/* Boutons dédiés Modifier Emplacement & Annuler Emplacement */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleOpenEditLocation}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-primary-fg bg-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <Pencil className="w-4 h-4" />
            <span>Modifier Emplacement</span>
          </button>

          <button
            type="button"
            onClick={handleCancelLocation}
            disabled={!activeEmplacement && !isEditingLocation}
            title="Réinitialiser et effacer l'emplacement actif en un clic"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium border border-border-hairline rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed text-ink bg-surface hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <RotateCcw className="w-4 h-4 text-ink-muted" />
            <span>Annuler Emplacement</span>
          </button>
        </div>
      </div>

      {/* Raccourcis emplacements connus */}
      {distinctLocations.length > 0 && !isEditingLocation && (
        <div className="mt-3.5 pt-3 border-t border-border-hairline/70 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-ink-muted">
          <span>Accès rapide :</span>
          {distinctLocations.slice(0, 8).map((loc) => {
            const isActive = activeEmplacement === loc;
            return (
              <button
                key={loc}
                type="button"
                onClick={() => handleApplyLocation(undefined, loc)}
                className={`font-mono px-2 py-0.5 rounded border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-primary text-primary-fg border-primary'
                    : 'bg-surface-subtle text-ink border-border-hairline hover:border-primary'
                }`}
              >
                {loc}
              </button>
            );
          })}
          {locationNotice && (
            <span className="ml-auto text-xs font-medium text-secondary">
              {locationNotice}
            </span>
          )}
        </div>
      )}
    </section>
  );
};
