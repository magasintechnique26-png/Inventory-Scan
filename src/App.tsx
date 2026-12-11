/**
 * @fileoverview Composant racine de l'application Inventory-Scan (« Inventaire Douchette »).
 * Orchestre la navigation entre les vues métier et d'administration, l'état de la barre latérale,
 * le thème visuel actif, la modale d'import ouverte depuis « Base de données » et la synchronisation
 * avec le repository local.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Barcode,
  Boxes,
  Copy,
  Database,
  HardDrive,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { CopyToast, ToastNotice } from './components/common/CopyToast';
import { DashboardView } from './components/dashboard/DashboardView';
import { DatabaseView } from './components/database/DatabaseView';
import { AppSidebar, NavItem } from './components/layout/AppSidebar';
import { ImportModal, ImportModalMode } from './components/modals/ImportModal';
import { ReferencesView } from './components/references/ReferencesView';
import {
  InventoryReportView,
  ReportFilter,
} from './components/report/InventoryReportView';
import { ScannerWorkspace } from './components/scanner/ScannerWorkspace';
import { DocumentationView } from './components/settings/DocumentationView';
import { SettingsView } from './components/settings/SettingsView';
import { useInventoryData } from './hooks/useInventoryData';
import { useSidebarState } from './hooks/useSidebarState';
import {
  AppThemeId,
  applyAndSaveTheme,
  getSavedTheme,
} from './services/themeService';
import { AppView } from './types/inventory';

const DOCS_PATH = '/recommandation-modele-gemini';

function isDocumentationPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '');
  return normalized === DOCS_PATH;
}

/**
 * Point d'entrée UI principal de l'application.
 */
export default function App() {
  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [isDocsRoute, setIsDocsRoute] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isDocumentationPath(window.location.pathname) : false
  );
  const [reportFilterSync, setReportFilterSync] = useState<{
    filter: ReportFilter;
    key: number;
  }>({ filter: 'all', key: 0 });
  const [importModalMode, setImportModalMode] = useState<ImportModalMode | null>(null);
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => getSavedTheme());
  const [toastNotice, setToastNotice] = useState<ToastNotice | null>(null);
  const [isSavingBeforeQuit, setIsSavingBeforeQuit] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const { isSidebarOpen, toggleSidebar } = useSidebarState();
  const {
    references,
    barcodes,
    entries,
    session,
    distinctLocations,
    consolidated,
    importRevision,
    backendStatus,
    refreshData,
    refreshSession,
    notifyImported,
    syncWithBackend,
    recordScanEntry,
    updateScanQuantity,
    updateScanLocation,
    deleteScanEntry,
    clearAllScans,
  } = useInventoryData();

  useEffect(() => {
    const handlePopState = () => {
      setIsDocsRoute(isDocumentationPath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronApp?.onSavingBeforeQuit?.(() => {
      setIsSavingBeforeQuit(true);
    });
    return () => {
      unsubscribe?.();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback(
    (notice: Omit<ToastNotice, 'id'>) => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToastNotice({ id, ...notice });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToastNotice((prev) => (prev?.id === id ? null : prev));
        toastTimerRef.current = null;
      }, notice.kind === 'warn' ? 5500 : 3500);
    },
    []
  );

  const handleCopyDbPath = useCallback(async () => {
    const targetPath = backendStatus.dbPath;
    if (!targetPath) return;
    try {
      await navigator.clipboard.writeText(targetPath);
      showToast({
        kind: 'copy',
        title: 'Chemin SQLite copié',
        detail: targetPath,
      });
    } catch {
      showToast({
        kind: 'warn',
        title: 'Copie impossible',
        detail: targetPath,
      });
    }
  }, [backendStatus.dbPath, showToast]);

  const handleOpenDocumentation = () => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', DOCS_PATH);
    }
    setIsDocsRoute(true);
  };

  const handleBackFromDocumentation = () => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
    }
    setIsDocsRoute(false);
  };

  if (isDocsRoute) {
    return <DocumentationView onBackToApp={handleBackFromDocumentation} />;
  }

  const handleSelectTheme = (themeId: AppThemeId) => {
    const applied = applyAndSaveTheme(themeId);
    setActiveTheme(applied);
  };

  const handleViewAllVariances = () => {
    setReportFilterSync((prev) => ({ filter: 'variance', key: prev.key + 1 }));
    setActiveView('report');
  };

  const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Tableau de bord', icon: LayoutDashboard, section: 'operations' },
    { id: 'scanner', label: 'Saisie Douchette', icon: Barcode, section: 'operations' },
    { id: 'references', label: 'Articles & Codes-Barres', icon: Boxes, section: 'operations' },
    { id: 'report', label: 'Écarts & Export', icon: BarChart3, section: 'operations' },
    { id: 'database', label: 'Base de données', icon: Database, section: 'administration' },
    { id: 'settings', label: 'Configuration', icon: Settings, section: 'administration' },
  ];

  const viewTitle =
    activeView === 'dashboard'
      ? 'Tableau de bord'
      : activeView === 'scanner'
      ? 'Saisie Douchette'
      : activeView === 'references'
      ? 'Articles & Multi-Codes-Barres'
      : activeView === 'report'
      ? 'Écarts & Export'
      : activeView === 'database'
      ? 'Base de données'
      : 'Configuration';

  const sidebarTooltip = isSidebarOpen
    ? 'Masquer la barre latérale (Ctrl+B)'
    : 'Afficher la barre latérale (Ctrl+B)';

  return (
    <div className="min-h-screen w-full bg-canvas text-ink flex flex-col lg:flex-row overflow-x-hidden">
      {isSidebarOpen && (
        <AppSidebar
          activeView={activeView}
          navItems={navItems}
          referencesCount={references.length}
          barcodesCount={barcodes.length}
          activeEmplacement={session.activeEmplacement}
          backendMode={backendStatus.mode}
          dbPath={backendStatus.dbPath}
          onCopyDbPath={() => void handleCopyDbPath()}
          onSelectView={setActiveView}
        />
      )}

      {/* Zone de travail principale pleine largeur */}
      <div className="flex-1 flex flex-col min-w-0 w-full">
        <header className="bg-surface border-b border-border-hairline px-4 sm:px-6 py-3 flex items-center justify-between gap-4 sm:gap-8">
          <div className="flex items-center gap-3 text-sm min-w-0">
            <button
              type="button"
              onClick={toggleSidebar}
              title={sidebarTooltip}
              aria-label={sidebarTooltip}
              aria-expanded={isSidebarOpen}
              className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md border border-border-hairline bg-surface text-ink hover:bg-surface-subtle hover:border-primary/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              {isSidebarOpen ? (
                <PanelLeftClose className="w-4 h-4 text-primary shrink-0" />
              ) : (
                <PanelLeftOpen className="w-4 h-4 text-primary shrink-0" />
              )}
              <span className="hidden sm:inline text-xs font-medium">
                {isSidebarOpen ? 'Masquer la barre' : 'Afficher la barre'}
              </span>
            </button>

            <div className="flex items-center gap-2 min-w-0">
              {!isSidebarOpen && (
                <>
                  <span className="font-bold text-primary whitespace-nowrap shrink-0 hidden xl:inline">
                    Inventaire Douchette
                  </span>
                  <span className="text-border-hairline hidden xl:inline" aria-hidden="true">
                    /
                  </span>
                </>
              )}
              <span className="text-ink-muted whitespace-nowrap hidden sm:inline">Inventaire</span>
              <span className="text-border-hairline hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-ink truncate">{viewTitle}</span>
            </div>
          </div>

          {!isSidebarOpen && (
            <nav
              aria-label="Navigation rapide"
              className="hidden lg:flex items-center gap-1 bg-surface-subtle border border-border-hairline p-1 rounded-md shrink-0 overflow-x-auto"
            >
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveView(item.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isActive
                        ? 'bg-primary text-primary-fg'
                        : 'text-ink-muted hover:text-ink hover:bg-surface'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          )}

          <div className="flex items-center gap-2.5 shrink-0 min-w-0">
            {backendStatus.dbPath && (
              <div
                aria-label="Chemin actif de la base SQLite"
                className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border-hairline bg-surface-subtle text-[11px] text-ink-muted max-w-[360px]"
              >
                <span className="font-mono truncate select-all text-ink" title={backendStatus.dbPath}>
                  {backendStatus.dbPath}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyDbPath()}
                  title="Copier le chemin complet de inventory.db"
                  aria-label="Copier le chemin de la base SQLite"
                  className="p-0.5 rounded hover:bg-surface text-ink-muted hover:text-primary shrink-0 cursor-pointer transition-colors"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => void syncWithBackend()}
              disabled={backendStatus.mode === 'checking'}
              title={
                backendStatus.mode === 'api'
                  ? `Connecté à l'API FastAPI (SQLite)${
                      backendStatus.summary
                        ? ` — ${backendStatus.summary.inventory_entries_count} saisie(s), ${backendStatus.summary.total_quantite_comptee} unité(s)`
                        : ''
                    }. Cliquer pour actualiser.`
                  : backendStatus.mode === 'checking'
                  ? 'Vérification de la connexion à l’API FastAPI…'
                  : `Mode local (stockage navigateur)${
                      backendStatus.error ? ` — ${backendStatus.error}` : ''
                    }. Cliquer pour réessayer la connexion API.`
              }
              aria-label={
                backendStatus.mode === 'api'
                  ? 'Statut : Connecté API FastAPI'
                  : backendStatus.mode === 'checking'
                  ? 'Statut : Connexion API en cours'
                  : 'Statut : Mode local'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-70 ${
                backendStatus.mode === 'api'
                  ? 'bg-success-bg text-success-ink border-success/30 hover:border-success/60'
                  : backendStatus.mode === 'checking'
                  ? 'bg-surface-subtle text-ink-muted border-border-hairline'
                  : 'bg-warning-bg text-warning-ink border-warning/30 hover:border-warning/60'
              }`}
            >
              {backendStatus.mode === 'api' ? (
                <Database className="w-3.5 h-3.5 text-success shrink-0" />
              ) : backendStatus.mode === 'checking' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <HardDrive className="w-3.5 h-3.5 text-warning shrink-0" />
              )}
              <span className="hidden md:inline">
                {backendStatus.mode === 'api'
                  ? 'Connecté API'
                  : backendStatus.mode === 'checking'
                  ? 'Connexion…'
                  : 'Mode local'}
              </span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full p-4 sm:p-5 lg:p-6">
          {activeView === 'dashboard' && (
            <DashboardView
              references={references}
              barcodes={barcodes}
              entries={entries}
              consolidated={consolidated}
              session={session}
              backendStatus={backendStatus}
              onLaunchScan={() => setActiveView('scanner')}
              onViewAllVariances={handleViewAllVariances}
            />
          )}

          {activeView === 'scanner' && (
            <ScannerWorkspace
              references={references}
              barcodes={barcodes}
              entries={entries}
              session={session}
              distinctLocations={distinctLocations}
              isSidebarOpen={isSidebarOpen}
              onDataChanged={refreshData}
              onSessionChanged={refreshSession}
              onNavigateToDatabase={() => setActiveView('database')}
              onRecordScanEntry={recordScanEntry}
              onUpdateScanQuantity={updateScanQuantity}
              onUpdateScanLocation={updateScanLocation}
              onDeleteScanEntry={deleteScanEntry}
              onClearAllScans={clearAllScans}
              onNotifyToast={showToast}
            />
          )}

          {activeView === 'references' && (
            <ReferencesView
              references={references}
              barcodes={barcodes}
              distinctLocations={distinctLocations}
              importRevision={importRevision}
              isSidebarOpen={isSidebarOpen}
              onDataChanged={refreshData}
            />
          )}

          {activeView === 'report' && (
            <InventoryReportView
              consolidated={consolidated}
              entries={entries}
              isSidebarOpen={isSidebarOpen}
              initialFilter={reportFilterSync.filter}
              filterSyncKey={reportFilterSync.key}
              onDataChanged={refreshData}
            />
          )}

          {activeView === 'database' && (
            <DatabaseView
              references={references}
              barcodes={barcodes}
              entries={entries}
              distinctLocationsCount={distinctLocations.length}
              backendStatus={backendStatus}
              onCopyDbPath={() => void handleCopyDbPath()}
              onDataChanged={notifyImported}
              onClearAllScans={clearAllScans}
              onOpenImportStock={() => setImportModalMode('stock')}
              onOpenImportBarcodes={() => setImportModalMode('barcodes')}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              activeTheme={activeTheme}
              onSelectTheme={handleSelectTheme}
              session={session}
              onSessionChanged={refreshSession}
              onOpenDocumentation={handleOpenDocumentation}
            />
          )}
        </main>
      </div>

      {importModalMode && (
        <ImportModal
          mode={importModalMode}
          onClose={() => setImportModalMode(null)}
          onImported={notifyImported}
        />
      )}

      {isSavingBeforeQuit && (
        <div
          role="status"
          aria-live="assertive"
          className="fixed inset-0 z-50 bg-canvas/80 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-surface border border-border-hairline rounded-lg shadow-xl px-6 py-4 flex items-center gap-3 max-w-md">
            <RefreshCw className="w-5 h-5 text-primary animate-spin shrink-0" />
            <div>
              <div className="text-sm font-semibold text-ink">
                Sauvegarde SQLite et fermeture en cours…
              </div>
              <p className="text-xs text-ink-muted mt-0.5">
                Validation finale des écritures dans{' '}
                <span className="font-mono">{backendStatus.dbPath || 'data/inventory.db'}</span>.
              </p>
            </div>
          </div>
        </div>
      )}

      <CopyToast notice={toastNotice} onDismiss={() => setToastNotice(null)} />
    </div>
  );
}
