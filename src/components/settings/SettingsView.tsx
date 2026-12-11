/**
 * @fileoverview Vue « Configuration » permettant de choisir et persister le thème visuel
 * de l'application (variables CSS dans `src/index.css` + sauvegarde `localStorage`)
 * ainsi que les préférences générales de comportement du poste de scan.
 */

import React, { useState } from 'react';
import { BookOpen, Check, Lock, Palette, Volume2, VolumeX } from 'lucide-react';
import { inventoryRepo } from '../../services/inventoryRepository';
import {
  APP_THEMES,
  AppThemeId,
  ThemeDefinition,
} from '../../services/themeService';
import { SessionConfig } from '../../types/inventory';

export interface SettingsViewProps {
  activeTheme: AppThemeId;
  onSelectTheme: (themeId: AppThemeId) => void;
  session: SessionConfig;
  onSessionChanged: () => void;
  onOpenDocumentation?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  activeTheme,
  onSelectTheme,
  session,
  onSessionChanged,
  onOpenDocumentation,
}) => {
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleThemePick = (theme: ThemeDefinition) => {
    onSelectTheme(theme.id);
    setError(null);
    setNotice(`Thème « ${theme.name} » appliqué et sauvegardé localement.`);
  };

  const handleToggleSound = () => {
    const res = inventoryRepo.updateSessionConfig({ soundEnabled: !session.soundEnabled });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    onSessionChanged();
  };

  const handleToggleLockFocus = () => {
    const res = inventoryRepo.updateSessionConfig({ lockFocus: !session.lockFocus });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    onSessionChanged();
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Apparence & Thèmes */}
      <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-border-hairline">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Palette className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-ink">
                Apparence &amp; Thèmes de l’interface
              </h1>
              <p className="text-sm text-ink-muted">
                Sélectionnez le jeu de couleurs adapté à l’éclairage de votre poste d’inventaire.
                Votre choix est appliqué immédiatement et sauvegardé dans ce navigateur.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {APP_THEMES.map((theme) => {
            const isActive = activeTheme === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => handleThemePick(theme)}
                aria-pressed={isActive}
                className={`text-left rounded-lg border p-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  isActive
                    ? 'border-primary bg-primary/5'
                    : 'border-border-hairline bg-surface hover:bg-surface-subtle'
                }`}
              >
                {/* Aperçu chromatique miniature */}
                <div
                  className="rounded-md border p-3 mb-3.5 space-y-2"
                  style={{
                    backgroundColor: theme.swatches.canvas,
                    borderColor: isActive ? theme.swatches.primary : '#94A3B840',
                  }}
                >
                  <div
                    className="rounded px-2.5 py-1.5 flex items-center justify-between gap-2 border"
                    style={{
                      backgroundColor: theme.swatches.surface,
                      borderColor: '#94A3B835',
                    }}
                  >
                    <span
                      className="text-xs font-semibold truncate"
                      style={{ color: theme.swatches.ink }}
                    >
                      Inventaire Douchette
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="w-4 h-4 rounded-sm inline-block"
                        style={{ backgroundColor: theme.swatches.primary }}
                        aria-hidden="true"
                      />
                      <span
                        className="w-4 h-4 rounded-sm inline-block"
                        style={{ backgroundColor: theme.swatches.secondary }}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div
                      className="h-2 rounded flex-1 opacity-75"
                      style={{ backgroundColor: theme.swatches.primary }}
                    />
                    <div
                      className="h-2 rounded w-1/3 opacity-75"
                      style={{ backgroundColor: theme.swatches.secondary }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{theme.name}</span>
                  {isActive && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary whitespace-nowrap shrink-0">
                      <Check className="w-3.5 h-3.5" />
                      <span>Thème actif</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-ink-muted mt-1 leading-relaxed">
                  {theme.description}
                </p>
              </button>
            );
          })}
        </div>

        {notice && (
          <div className="text-xs font-medium text-secondary pt-1" role="status">
            {notice}
          </div>
        )}
      </section>

      {/* Préférences du poste de scan */}
      <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
        <div className="pb-3 border-b border-border-hairline">
          <h2 className="text-base font-semibold text-ink">
            Comportement par défaut du poste douchette
          </h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Ces réglages sont partagés avec la barre d’outils de la vue Saisie Douchette.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 bg-danger-bg border border-danger/40 rounded-md text-xs font-medium text-danger-ink"
          >
            {error}
          </div>
        )}

        <div className="divide-y divide-border-hairline">
          <div className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              {session.soundEnabled ? (
                <Volume2 className="w-4 h-4 text-secondary mt-0.5 shrink-0" />
              ) : (
                <VolumeX className="w-4 h-4 text-ink-muted mt-0.5 shrink-0" />
              )}
              <div>
                <div className="text-sm font-medium text-ink">Retours sonores de scan</div>
                <div className="text-xs text-ink-muted">
                  Émet un bip bref à chaque validation et une tonalité grave si un code est inconnu.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleSound}
              aria-pressed={session.soundEnabled}
              className={`px-4 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                session.soundEnabled
                  ? 'bg-secondary text-secondary-fg border-secondary hover:bg-secondary-hover'
                  : 'bg-surface-subtle text-ink border-border-hairline hover:bg-surface'
              }`}
            >
              {session.soundEnabled ? 'Activé' : 'Désactivé'}
            </button>
          </div>

          <div className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-primary mt-0.5 shrink-0" />
              <div>
                <div className="text-sm font-medium text-ink">Verrouillage du focus douchette</div>
                <div className="text-xs text-ink-muted">
                  Replace automatiquement le curseur dans le champ de scan pour enchaîner les lectures sans souris.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleLockFocus}
              aria-pressed={session.lockFocus}
              className={`px-4 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                session.lockFocus
                  ? 'bg-primary text-primary-fg border-primary hover:bg-primary-hover'
                  : 'bg-surface-subtle text-ink border-border-hairline hover:bg-surface'
              }`}
            >
              {session.lockFocus ? 'Verrouillé' : 'Libre'}
            </button>
          </div>
        </div>
      </section>

      {onOpenDocumentation && (
        <section className="bg-surface border border-border-hairline rounded-lg p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              Journal des sessions &amp; Architecture
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              Consultez la documentation technique et l’historique structuré des évolutions (<span className="font-mono">/recommandation-modele-gemini</span>).
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenDocumentation}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5 text-primary" />
            <span>Ouvrir la documentation</span>
          </button>
        </section>
      )}
    </div>
  );
};
