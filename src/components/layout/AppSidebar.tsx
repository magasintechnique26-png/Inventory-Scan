/**
 * @fileoverview Barre latérale principale de l'application affichant les liens de navigation
 * entre les vues métier, système (Base de données, Configuration) et les compteurs de synthèse.
 */

import React from 'react';
import { Copy, LucideIcon } from 'lucide-react';
import {
  resolveAppName,
  useAppCustomization,
} from '../../services/appCustomizationService';
import { AppView, BackendConnectionMode } from '../../types/inventory';

/**
 * Description d'un élément de navigation dans la barre latérale ou la barre rapide.
 */
export interface NavItem {
  /** Identifiant de la vue cible. */
  id: AppView;
  /** Libellé affiché à l'utilisateur. */
  label: string;
  /** Icône Lucide associée. */
  icon: LucideIcon;
  /** Regroupement visuel dans la barre latérale. */
  section?: 'operations' | 'administration';
}

/**
 * Propriétés du composant {@link AppSidebar}.
 */
export interface AppSidebarProps {
  /** Vue actuellement sélectionnée. */
  activeView: AppView;
  /** Liste des entrées de navigation. */
  navItems: NavItem[];
  /** Nombre total de références articles en base. */
  referencesCount: number;
  /** Nombre total de codes-barres associés en base. */
  barcodesCount: number;
  /** Emplacement actif de la session de scan. */
  activeEmplacement: string;
  /** Mode de persistance courant (API SQLite vs repli local). */
  backendMode?: BackendConnectionMode;
  /** Chemin complet du fichier SQLite utilisé par le backend. */
  dbPath?: string | null;
  /** Copie le chemin de la base SQLite dans le presse-papiers. */
  onCopyDbPath?: () => void;
  /** Callback déclenché lors du choix d'une vue. */
  onSelectView: (view: AppView) => void;
}

/**
 * Affiche la barre latérale de navigation (en colonne sur desktop, horizontale sur mobile)
 * ainsi que le résumé des compteurs de la session en pied de barre.
 */
export const AppSidebar: React.FC<AppSidebarProps> = ({
  activeView,
  navItems,
  referencesCount,
  barcodesCount,
  activeEmplacement,
  backendMode = 'local',
  dbPath = null,
  onCopyDbPath,
  onSelectView,
}) => {
  const customization = useAppCustomization();
  const appName = resolveAppName(customization);
  const sidebarLogoSrc = customization.mainLogo ?? customization.compactLogo;
  const operationsItems = navItems.filter((item) => item.section !== 'administration');
  const adminItems = navItems.filter((item) => item.section === 'administration');

  const renderNavButton = (item: NavItem) => {
    const Icon = item.icon;
    const isActive = activeView === item.id;
    return (
      <button
        key={item.id}
        type="button"
        data-view-id={item.id}
        onClick={() => onSelectView(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`flex items-center justify-start gap-3 px-3.5 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          isActive
            ? 'bg-primary text-primary-fg'
            : 'text-ink-muted hover:bg-surface-subtle hover:text-ink'
        }`}
      >
        <span className="flex items-center gap-2.5">
          <Icon className="w-4 h-4 shrink-0" />
          <span>{item.label}</span>
        </span>
      </button>
    );
  };

  return (
    <aside
      aria-label="Barre latérale"
      className="w-full lg:w-64 lg:h-full lg:min-h-0 bg-surface border-b lg:border-b-0 lg:border-r border-border-hairline shrink-0 flex flex-col lg:overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-border-hairline min-w-0 shrink-0">
        <div className="flex flex-col items-start gap-1.5 min-w-0">
          {sidebarLogoSrc && (
            <img
              src={sidebarLogoSrc}
              alt=""
              aria-hidden="true"
              className="block h-auto max-h-10 max-w-full w-auto object-contain"
            />
          )}
          <span className="block max-w-full text-base font-bold tracking-tight text-primary truncate">
            {appName}
          </span>
        </div>
      </div>

      <nav
        aria-label="Navigation principale"
        className="p-3 flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-x-hidden lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:[scrollbar-gutter:stable]"
      >
        {operationsItems.map(renderNavButton)}

        {adminItems.length > 0 && (
          <>
            <div className="hidden lg:block my-2 border-t border-border-hairline" />
            <div className="hidden lg:block px-3.5 pt-1 pb-0.5 text-xs font-medium text-ink-muted">
              Administration
            </div>
            {adminItems.map(renderNavButton)}
          </>
        )}
      </nav>

      <div className="hidden lg:block mt-auto p-4 border-t border-border-hairline text-xs text-ink-muted space-y-1.5 shrink-0">
        <div className="flex items-center justify-between">
          <span>Références</span>
          <span className="font-mono tabular-nums font-semibold text-ink">
            {referencesCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>Codes-barres</span>
          <span className="font-mono tabular-nums font-semibold text-ink">
            {barcodesCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>Emplacement actif</span>
          <span className="font-mono font-semibold text-primary truncate max-w-[110px]">
            {activeEmplacement || 'Défaut'}
          </span>
        </div>
        <div className="flex items-center justify-between pt-1 border-t border-border-hairline/60">
          <span>Persistance</span>
          <span
            className={`font-semibold ${
              backendMode === 'api'
                ? 'text-success'
                : backendMode === 'checking'
                ? 'text-ink-muted'
                : 'text-warning'
            }`}
          >
            {backendMode === 'api'
              ? 'Connecté API'
              : backendMode === 'checking'
              ? 'Connexion…'
              : 'Mode local'}
          </span>
        </div>
        {dbPath && (
          <div className="pt-1.5 border-t border-border-hairline/60 space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span>Base SQLite</span>
              {onCopyDbPath && (
                <button
                  type="button"
                  onClick={onCopyDbPath}
                  title="Copier le chemin complet de la base SQLite"
                  aria-label="Copier le chemin de la base SQLite"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-hairline bg-surface-subtle hover:bg-surface hover:border-primary/40 text-ink text-[10px] font-medium cursor-pointer transition-colors"
                >
                  <Copy className="w-2.5 h-2.5" />
                  <span>Copier</span>
                </button>
              )}
            </div>
            <div
              title={dbPath}
              className="font-mono text-[10px] leading-snug text-ink break-all select-all bg-surface-subtle border border-border-hairline rounded px-1.5 py-1"
            >
              {dbPath}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
