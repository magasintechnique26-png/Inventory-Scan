/**
 * @fileoverview Vue « Configuration » permettant de choisir et persister le thème visuel
 * de l'application (variables CSS dans `src/index.css` + sauvegarde `localStorage`),
 * de personnaliser localement l'identité de l'interface (nom, logos, menus et colonnes)
 * ainsi que les préférences générales de comportement du poste de scan.
 */

import React, { useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Image as ImageIcon,
  Lock,
  Palette,
  RotateCcw,
  Save,
  Settings2,
  SlidersHorizontal,
  Table2,
  Trash2,
  Type,
  Upload,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  APP_CUSTOMIZATION_STORAGE_KEY,
  APP_MENU_KEYS,
  AppColumnLabelKey,
  AppCustomizationPatch,
  AppMenuLabelKey,
  COLUMN_LABEL_GROUPS,
  DEFAULT_APP_NAME,
  DEFAULT_COLUMN_LABELS,
  DEFAULT_MENU_LABELS,
  MAX_APP_NAME_LENGTH,
  MAX_LABEL_LENGTH,
  resetAppCustomization,
  resolveAppName,
  updateAppCustomization,
  useAppCustomization,
} from '../../services/appCustomizationService';
import { inventoryRepo } from '../../services/inventoryRepository';
import {
  APP_THEMES,
  AppThemeId,
  DEFAULT_TYPOGRAPHY_SETTINGS,
  HEADING_FONT_SIZE_MAX_PX,
  HEADING_FONT_SIZE_MIN_PX,
  LABELS_FONT_SIZE_MAX_PX,
  LABELS_FONT_SIZE_MIN_PX,
  THEME_STORAGE_KEY,
  TYPOGRAPHY_FONT_OPTIONS,
  ThemeDefinition,
  TypographyFontId,
  resolveTypographyFontLabel,
} from '../../services/themeService';
import { SessionConfig } from '../../types/inventory';

const MAX_LOGO_FILE_SIZE_KB = 750;
const MAX_LOGO_FILE_SIZE_BYTES = MAX_LOGO_FILE_SIZE_KB * 1024;

type SettingsTabId = 'themes' | 'identity' | 'labels' | 'behavior' | 'advanced';

interface SettingsTabDefinition {
  id: SettingsTabId;
  label: string;
  icon: LucideIcon;
}

const SETTINGS_TABS: readonly SettingsTabDefinition[] = [
  { id: 'themes', label: 'Thèmes', icon: Palette },
  { id: 'identity', label: 'Identité visuelle', icon: ImageIcon },
  { id: 'labels', label: 'Libellés et textes', icon: Type },
  { id: 'behavior', label: 'Comportement', icon: SlidersHorizontal },
  { id: 'advanced', label: 'Avancé', icon: Settings2 },
];

export interface SettingsViewProps {
  activeTheme: AppThemeId;
  onSelectTheme: (themeId: AppThemeId) => void;
  session: SessionConfig;
  onSessionChanged: () => void;
  onOpenDocumentation?: () => void;
}

interface TypographyControlCardProps {
  idPrefix: string;
  title: string;
  description: string;
  previewText: string;
  fontFamily: TypographyFontId;
  fontSizePx: number;
  minPx: number;
  maxPx: number;
  onFontFamilyChange: (value: TypographyFontId) => void;
  onFontSizeChange: (value: number) => void;
  onReset: () => void;
}

const TypographyControlCard: React.FC<TypographyControlCardProps> = ({
  idPrefix,
  title,
  description,
  previewText,
  fontFamily,
  fontSizePx,
  minPx,
  maxPx,
  onFontFamilyChange,
  onFontSizeChange,
  onReset,
}) => (
  <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-4 border-b border-border-hairline">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <Type className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-ink">{title}</h2>
          <p className="text-sm text-ink-muted">{description}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onReset}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <RotateCcw className="w-3.5 h-3.5 text-primary" />
        <span>Réinitialiser</span>
      </button>
    </div>

    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <label htmlFor={`${idPrefix}-font`} className="block space-y-1.5">
        <span className="block text-xs font-medium text-ink-muted">Police</span>
        <select
          id={`${idPrefix}-font`}
          value={fontFamily}
          onChange={(e) =>
            onFontFamilyChange(e.target.value as TypographyFontId)
          }
          className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary"
        >
          {TYPOGRAPHY_FONT_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-size`}
          className="block text-xs font-medium text-ink-muted"
        >
          Taille ({minPx} px à {maxPx} px)
        </label>
        <div className="flex items-center gap-3">
          <input
            id={`${idPrefix}-size-range`}
            type="range"
            min={minPx}
            max={maxPx}
            step={1}
            value={fontSizePx}
            aria-label={`Curseur de taille — ${title}`}
            onChange={(e) => onFontSizeChange(Number(e.target.value))}
            className="flex-1 accent-primary cursor-pointer"
          />
          <div className="flex items-center gap-1 shrink-0">
            <input
              id={`${idPrefix}-size`}
              type="number"
              min={minPx}
              max={maxPx}
              step={1}
              value={fontSizePx}
              aria-label={`Taille en pixels — ${title}`}
              onChange={(e) => {
                if (e.target.value === '') {
                  return;
                }
                const value = Number(e.target.value);
                if (Number.isFinite(value)) {
                  onFontSizeChange(value);
                }
              }}
              className="w-20 px-2 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink focus:bg-surface focus:outline-none focus:border-primary tabular-nums"
            />
            <span className="text-xs text-ink-muted">px</span>
          </div>
        </div>
      </div>
    </div>

    <div className="rounded-md border border-dashed border-border-hairline bg-surface-subtle/30 px-3 py-2">
      <p
        style={{
          fontFamily: `var(--smaet-${idPrefix === 'labels-typography' ? 'label' : 'heading'}-font)`,
          fontSize: `var(--smaet-${idPrefix === 'labels-typography' ? 'label' : 'heading'}-size)`,
        }}
        className="font-semibold text-ink"
      >
        {previewText}
      </p>
    </div>
  </section>
);

export const SettingsView: React.FC<SettingsViewProps> = ({
  activeTheme,
  onSelectTheme,
  session,
  onSessionChanged,
  onOpenDocumentation,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('themes');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const customization = useAppCustomization();
  const resolvedAppName = resolveAppName(customization);
  const [customizationNotice, setCustomizationNotice] = useState<string | null>(null);
  const [customizationError, setCustomizationError] = useState<string | null>(null);

  const baselineRef = useRef({
    theme: activeTheme,
    customization,
    soundEnabled: session.soundEnabled,
    lockFocus: session.lockFocus,
  });

  const activeThemeDefinition =
    APP_THEMES.find((theme) => theme.id === activeTheme) ?? APP_THEMES[0];

  const applyCustomizationPatch = (
    patch: AppCustomizationPatch,
    successNotice?: string
  ): boolean => {
    const res = updateAppCustomization(patch);
    if (!res.ok) {
      setCustomizationError(
        res.error ?? 'Impossible d’enregistrer la personnalisation localement.'
      );
      setCustomizationNotice(null);
      return false;
    }
    setCustomizationError(null);
    setCustomizationNotice(successNotice ?? null);
    return true;
  };

  const handleAppNameChange = (value: string) => {
    applyCustomizationPatch({ appName: value });
  };

  const handleMenuLabelChange = (key: AppMenuLabelKey, value: string) => {
    const menuLabels: Partial<Record<AppMenuLabelKey, string>> = {};
    menuLabels[key] = value;
    applyCustomizationPatch({ menuLabels });
  };

  const handleColumnLabelChange = (key: AppColumnLabelKey, value: string) => {
    const columnLabels: Partial<Record<AppColumnLabelKey, string>> = {};
    columnLabels[key] = value;
    applyCustomizationPatch({ columnLabels });
  };

  const handleResetLabelsTypography = () => {
    applyCustomizationPatch(
      {
        labelsFontFamily: DEFAULT_TYPOGRAPHY_SETTINGS.labelsFontFamily,
        labelsFontSizePx: DEFAULT_TYPOGRAPHY_SETTINGS.labelsFontSizePx,
      },
      'Typographie des libellés réinitialisée (Système, 12 px).'
    );
  };

  const handleResetHeadingTypography = () => {
    applyCustomizationPatch(
      {
        headingFontFamily: DEFAULT_TYPOGRAPHY_SETTINGS.headingFontFamily,
        headingFontSizePx: DEFAULT_TYPOGRAPHY_SETTINGS.headingFontSizePx,
      },
      'Typographie des titres réinitialisée (Système, 16 px).'
    );
  };

  const handleLogoFileSelected = (
    target: 'mainLogo' | 'compactLogo',
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    if (!file.type.startsWith('image/')) {
      setCustomizationError(
        'Le fichier sélectionné doit être une image locale (PNG, JPG, WebP, GIF ou SVG).'
      );
      setCustomizationNotice(null);
      return;
    }
    if (file.size > MAX_LOGO_FILE_SIZE_BYTES) {
      setCustomizationError(
        `L’image dépasse la taille maximale autorisée (${MAX_LOGO_FILE_SIZE_KB} Ko).`
      );
      setCustomizationNotice(null);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string' || !result.startsWith('data:image/')) {
        setCustomizationError('Impossible de lire cette image locale.');
        setCustomizationNotice(null);
        return;
      }
      const patch: AppCustomizationPatch =
        target === 'mainLogo' ? { mainLogo: result } : { compactLogo: result };
      applyCustomizationPatch(
        patch,
        target === 'mainLogo'
          ? 'Logo principal enregistré localement.'
          : 'Icône compacte enregistrée localement.'
      );
    };
    reader.onerror = () => {
      setCustomizationError('La lecture du fichier image a échoué.');
      setCustomizationNotice(null);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveLogo = (target: 'mainLogo' | 'compactLogo') => {
    const patch: AppCustomizationPatch =
      target === 'mainLogo' ? { mainLogo: null } : { compactLogo: null };
    applyCustomizationPatch(
      patch,
      target === 'mainLogo'
        ? 'Logo principal supprimé.'
        : 'Icône compacte supprimée.'
    );
  };

  const handleResetCustomization = () => {
    const res = resetAppCustomization();
    if (!res.ok) {
      setCustomizationError(
        res.error ?? 'Impossible de réinitialiser la personnalisation.'
      );
      setCustomizationNotice(null);
      return;
    }
    setCustomizationError(null);
    setCustomizationNotice('Personnalisation réinitialisée aux valeurs par défaut.');
  };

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

  const handleSave = () => {
    baselineRef.current = {
      theme: activeTheme,
      customization,
      soundEnabled: session.soundEnabled,
      lockFocus: session.lockFocus,
    };
    setError(null);
    setCustomizationError(null);
    setCustomizationNotice('Paramètres enregistrés localement.');
  };

  const handleCancel = () => {
    const baseline = baselineRef.current;
    onSelectTheme(baseline.theme);
    const customizationResult = updateAppCustomization({
      appName: baseline.customization.appName,
      mainLogo: baseline.customization.mainLogo,
      compactLogo: baseline.customization.compactLogo,
      menuLabels: baseline.customization.menuLabels,
      columnLabels: baseline.customization.columnLabels,
      labelsFontFamily: baseline.customization.labelsFontFamily,
      labelsFontSizePx: baseline.customization.labelsFontSizePx,
      headingFontFamily: baseline.customization.headingFontFamily,
      headingFontSizePx: baseline.customization.headingFontSizePx,
    });
    const sessionResult = inventoryRepo.updateSessionConfig({
      soundEnabled: baseline.soundEnabled,
      lockFocus: baseline.lockFocus,
    });

    if (!customizationResult.ok) {
      setCustomizationError(
        customizationResult.error ??
          'Impossible de restaurer la personnalisation locale.'
      );
    } else {
      setCustomizationError(null);
    }

    if (!sessionResult.ok) {
      setError(sessionResult.error);
    } else {
      setError(null);
    }

    if (customizationResult.ok && sessionResult.ok) {
      setNotice(null);
      setCustomizationNotice('Modifications annulées — paramètres précédents restaurés.');
    } else {
      setCustomizationNotice(null);
    }
    onSessionChanged();
  };

  return (
    <div className="flex flex-col min-h-full max-w-5xl">
      <div className="flex-1 space-y-5 pb-6">
        <div>
          <h1 className="text-lg font-semibold text-ink">Configuration</h1>
          <p className="text-sm text-ink-muted">
            Organisez les réglages de l’application par catégorie. Les modifications sont
            appliquées et sauvegardées localement dans ce navigateur.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('labels')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <Type className="w-3.5 h-3.5 text-primary" />
              <span>
                Libellés : {resolveTypographyFontLabel(customization.labelsFontFamily)} ·{' '}
                {customization.labelsFontSizePx} px
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('identity')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <Type className="w-3.5 h-3.5 text-primary" />
              <span>
                Titres / en-têtes :{' '}
                {resolveTypographyFontLabel(customization.headingFontFamily)} ·{' '}
                {customization.headingFontSizePx} px
              </span>
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Catégories de configuration"
          className="flex items-center gap-1 overflow-x-auto border-b border-border-hairline"
        >
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`settings-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={`settings-panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 -mb-px transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                  isActive
                    ? 'border-primary text-primary'
                    : 'border-transparent text-ink-muted hover:text-ink hover:border-border-hairline'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {customizationError && (
          <div
            role="alert"
            className="p-3 bg-danger-bg border border-danger/40 rounded-md text-xs font-medium text-danger-ink"
          >
            {customizationError}
          </div>
        )}

        {activeTab === 'themes' && (
          <div
            role="tabpanel"
            id="settings-panel-themes"
            aria-labelledby="settings-tab-themes"
            className="space-y-5"
          >
            {/* Apparence & Thèmes */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-border-hairline">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Palette className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-ink">
                      Apparence &amp; Thèmes de l’interface
                    </h2>
                    <p className="text-sm text-ink-muted">
                      Sélectionnez le jeu de couleurs adapté à l’éclairage de votre poste
                      d’inventaire. Votre choix est appliqué immédiatement et sauvegardé
                      dans ce navigateur.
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
                            {resolvedAppName}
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
                        <span className="text-sm font-semibold text-ink">
                          {theme.name}
                        </span>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary whitespace-nowrap shrink-0">
                            <Check className="w-3.5 h-3.5" />
                            <span>Thème actif</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-muted mt-1 leading-[1.45]">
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
          </div>
        )}

        {activeTab === 'identity' && (
          <div
            role="tabpanel"
            id="settings-panel-identity"
            aria-labelledby="settings-tab-identity"
            className="space-y-5"
          >
            {/* Nom & titre de l'application */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Type className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink">
                    Nom et titre de l’application
                  </h2>
                  <p className="text-sm text-ink-muted">
                    Le nom et les logos sont appliqués immédiatement à la barre latérale, à
                    l’en-tête et au titre de la fenêtre.
                  </p>
                </div>
              </div>

              <div className="max-w-xl">
                <label
                  htmlFor="custom-app-name"
                  className="block text-xs font-medium text-ink-muted mb-1"
                >
                  Nom de l’application
                </label>
                <input
                  id="custom-app-name"
                  type="text"
                  value={customization.appName}
                  maxLength={MAX_APP_NAME_LENGTH}
                  placeholder={DEFAULT_APP_NAME}
                  onChange={(e) => handleAppNameChange(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                />
                <p className="text-xs text-ink-muted mt-1">
                  Un nom vide affiche « {DEFAULT_APP_NAME} ».
                </p>
              </div>
            </section>

            {/* Typographie des titres et en-têtes */}
            <TypographyControlCard
              idPrefix="heading-typography"
              title="Police et taille des titres / en-têtes"
              description="Ces réglages s’appliquent immédiatement aux titres de vues et à la hiérarchie des en-têtes via les variables CSS dédiées."
              previewText="Aperçu des titres et en-têtes"
              fontFamily={customization.headingFontFamily}
              fontSizePx={customization.headingFontSizePx}
              minPx={HEADING_FONT_SIZE_MIN_PX}
              maxPx={HEADING_FONT_SIZE_MAX_PX}
              onFontFamilyChange={(value) =>
                applyCustomizationPatch(
                  { headingFontFamily: value },
                  'Police des titres / en-têtes enregistrée localement.'
                )
              }
              onFontSizeChange={(value) =>
                applyCustomizationPatch({ headingFontSizePx: value })
              }
              onReset={handleResetHeadingTypography}
            />

            {/* Logos & images */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <ImageIcon className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink">
                    Logos et images de marque
                  </h2>
                  <p className="text-sm text-ink-muted">
                    Personnalisez les logos locaux affichés dans la barre latérale et
                    l’en-tête. Les identifiants techniques des vues et des données restent
                    inchangés.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(
                  [
                    {
                      target: 'mainLogo' as const,
                      title: 'Logo principal / marque',
                      description:
                        'Affiché dans l’en-tête de la barre latérale au-dessus du nom de l’application.',
                      previewAlt: 'Aperçu du logo principal',
                      emptyText:
                        'Aucun logo — le nom de l’application est affiché à la place.',
                      inputLabel: 'Choisir le logo principal',
                      src: customization.mainLogo,
                    },
                    {
                      target: 'compactLogo' as const,
                      title: 'Icône compacte',
                      description:
                        'Affichée dans l’en-tête lorsque la barre latérale est repliée.',
                      previewAlt: 'Aperçu de l’icône compacte',
                      emptyText:
                        'Aucune icône compacte — le logo principal ou le nom est utilisé.',
                      inputLabel: 'Choisir l’icône compacte',
                      src: customization.compactLogo,
                    },
                  ]
                ).map((logoCard) => (
                  <div
                    key={logoCard.target}
                    className="rounded-lg border border-border-hairline bg-surface-subtle/30 p-4 space-y-3"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-ink">{logoCard.title}</h3>
                      <p className="text-xs text-ink-muted mt-0.5">
                        {logoCard.description}
                      </p>
                    </div>

                    <div className="h-24 rounded-md border border-dashed border-border-hairline bg-surface flex items-center justify-center overflow-hidden p-3">
                      {logoCard.src ? (
                        <img
                          src={logoCard.src}
                          alt={logoCard.previewAlt}
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <span className="inline-flex items-center gap-2 text-xs text-ink-muted text-center px-2">
                          <ImageIcon
                            className="w-4 h-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{logoCard.emptyText}</span>
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors cursor-pointer focus-within:ring-2 focus-within:ring-primary/30">
                        <Upload className="w-3.5 h-3.5 text-primary" />
                        <span>
                          {logoCard.src ? 'Remplacer l’image' : 'Choisir une image'}
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          aria-label={logoCard.inputLabel}
                          onChange={(e) =>
                            handleLogoFileSelected(logoCard.target, e)
                          }
                        />
                      </label>
                      {logoCard.src && (
                        <button
                          type="button"
                          onClick={() => handleRemoveLogo(logoCard.target)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-danger bg-surface border border-border-hairline hover:bg-danger-bg rounded-md transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Supprimer</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <p className="text-xs text-ink-muted">
                Formats acceptés : PNG, JPG, WebP, GIF ou SVG — {MAX_LOGO_FILE_SIZE_KB} Ko
                maximum par image. Les fichiers sont convertis en data URL et stockés
                uniquement dans ce navigateur, sans aucun envoi réseau.
              </p>
            </section>
          </div>
        )}

        {activeTab === 'labels' && (
          <div
            role="tabpanel"
            id="settings-panel-labels"
            aria-labelledby="settings-tab-labels"
            className="space-y-5"
          >
            {/* Typographie des libellés */}
            <TypographyControlCard
              idPrefix="labels-typography"
              title="Police et taille des libellés"
              description="Ces réglages s’appliquent immédiatement aux libellés, aux champs et aux tableaux via les variables CSS dédiées."
              previewText="Aperçu des libellés et du texte"
              fontFamily={customization.labelsFontFamily}
              fontSizePx={customization.labelsFontSizePx}
              minPx={LABELS_FONT_SIZE_MIN_PX}
              maxPx={LABELS_FONT_SIZE_MAX_PX}
              onFontFamilyChange={(value) =>
                applyCustomizationPatch(
                  { labelsFontFamily: value },
                  'Police des libellés enregistrée localement.'
                )
              }
              onFontSizeChange={(value) =>
                applyCustomizationPatch({ labelsFontSizePx: value })
              }
              onReset={handleResetLabelsTypography}
            />

            {/* Noms des menus */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Type className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink">Noms des menus</h2>
                  <p className="text-sm text-ink-muted">
                    Ces libellés sont utilisés dans la barre latérale, la navigation rapide
                    et les titres de vues. Un libellé vide utilise le nom par défaut.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {APP_MENU_KEYS.map((menuKey) => (
                  <label key={menuKey} className="block space-y-1">
                    <span className="block text-xs font-medium text-ink-muted">
                      {DEFAULT_MENU_LABELS[menuKey]}
                    </span>
                    <input
                      type="text"
                      value={customization.menuLabels[menuKey]}
                      maxLength={MAX_LABEL_LENGTH}
                      placeholder={DEFAULT_MENU_LABELS[menuKey]}
                      aria-label={`Nom du menu ${DEFAULT_MENU_LABELS[menuKey]}`}
                      onChange={(e) =>
                        handleMenuLabelChange(menuKey, e.target.value)
                      }
                      className="w-full px-3 py-1.5 text-sm bg-surface-subtle border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                    />
                  </label>
                ))}
              </div>
            </section>

            {/* Noms des colonnes */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Table2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-ink">
                    Noms des colonnes des vues
                  </h2>
                  <p className="text-sm text-ink-muted">
                    Modifiez uniquement les en-têtes affichés : les clés de tri, de filtre
                    et les champs techniques (code_article, ref_id, etc.) ne changent pas.
                  </p>
                </div>
              </div>
              <div className="space-y-3">
                {COLUMN_LABEL_GROUPS.map((group) => (
                  <div
                    key={group.id}
                    className="rounded-lg border border-border-hairline bg-surface-subtle/20 p-4 space-y-3"
                  >
                    <h3 className="text-sm font-semibold text-ink">{group.title}</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                      {group.items.map((item) => (
                        <label key={item.key} className="block space-y-1">
                          <span className="block text-xs font-medium text-ink-muted truncate">
                            {DEFAULT_COLUMN_LABELS[item.key]}
                          </span>
                          <input
                            type="text"
                            value={customization.columnLabels[item.key]}
                            maxLength={MAX_LABEL_LENGTH}
                            placeholder={DEFAULT_COLUMN_LABELS[item.key]}
                            aria-label={`Nom de la colonne ${DEFAULT_COLUMN_LABELS[item.key]} — ${group.title}`}
                            onChange={(e) =>
                              handleColumnLabelChange(item.key, e.target.value)
                            }
                            className="w-full px-3 py-1.5 text-sm bg-surface border border-border-hairline rounded-md text-ink placeholder:text-ink-muted focus:bg-surface focus:outline-none focus:border-primary"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {activeTab === 'behavior' && (
          <div
            role="tabpanel"
            id="settings-panel-behavior"
            aria-labelledby="settings-tab-behavior"
            className="space-y-5"
          >
            {/* Préférences du poste de scan */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-3 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <SlidersHorizontal className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-ink">
                    Comportement par défaut du poste douchette
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Ces réglages sont partagés avec la barre d’outils de la vue Saisie
                    Douchette.
                  </p>
                </div>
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
                      <div className="text-sm font-medium text-ink">
                        Retours sonores de scan
                      </div>
                      <div className="text-xs text-ink-muted">
                        Émet un bip bref à chaque validation et une tonalité grave si un
                        code est inconnu.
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
                      <div className="text-sm font-medium text-ink">
                        Verrouillage du focus douchette
                      </div>
                      <div className="text-xs text-ink-muted">
                        Replace automatiquement le curseur dans le champ de scan pour
                        enchaîner les lectures sans souris.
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
          </div>
        )}

        {activeTab === 'advanced' && (
          <div
            role="tabpanel"
            id="settings-panel-advanced"
            aria-labelledby="settings-tab-advanced"
            className="space-y-5"
          >
            {/* Réinitialisation */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <RotateCcw className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-ink">
                      Réinitialisation de la personnalisation
                    </h2>
                    <p className="text-xs text-ink-muted mt-0.5">
                      Restaure le nom de l’application, les logos, les noms des menus et
                      des colonnes ainsi que les polices et tailles des libellés et titres
                      aux valeurs par défaut.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleResetCustomization}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-primary" />
                  <span>Réinitialiser par défaut</span>
                </button>
              </div>
            </section>

            {/* Paramètres techniques */}
            <section className="bg-surface border border-border-hairline rounded-lg p-6 space-y-4">
              <div className="flex items-start gap-3 pb-4 border-b border-border-hairline">
                <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Settings2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-ink">
                    Paramètres techniques
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Informations de persistance locale utilisées par l’application.
                  </p>
                </div>
              </div>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="rounded-lg border border-border-hairline bg-surface-subtle/20 p-4">
                  <dt className="text-ink-muted">Thème actif</dt>
                  <dd className="mt-1 font-medium text-ink">
                    {activeThemeDefinition.name}{' '}
                    <span className="font-mono text-ink-muted">({activeTheme})</span>
                  </dd>
                </div>
                <div className="rounded-lg border border-border-hairline bg-surface-subtle/20 p-4">
                  <dt className="text-ink-muted">Mode de persistance</dt>
                  <dd className="mt-1 font-medium text-ink">
                    Stockage local du navigateur (
                    <span className="font-mono">localStorage</span>)
                  </dd>
                </div>
                <div className="rounded-lg border border-border-hairline bg-surface-subtle/20 p-4">
                  <dt className="text-ink-muted">Clé de persistance du thème</dt>
                  <dd className="mt-1 font-mono text-ink break-all">
                    {THEME_STORAGE_KEY}
                  </dd>
                </div>
                <div className="rounded-lg border border-border-hairline bg-surface-subtle/20 p-4">
                  <dt className="text-ink-muted">
                    Clé de persistance de la personnalisation
                  </dt>
                  <dd className="mt-1 font-mono text-ink break-all">
                    {APP_CUSTOMIZATION_STORAGE_KEY}
                  </dd>
                </div>
              </dl>
            </section>

            {onOpenDocumentation && (
              <section className="bg-surface border border-border-hairline rounded-lg p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Journal des sessions &amp; Architecture
                  </h2>
                  <p className="text-xs text-ink-muted mt-0.5">
                    Consultez la documentation technique et l’historique structuré des
                    évolutions (
                    <span className="font-mono">/recommandation-modele-gemini</span>).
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
        )}

        {customizationNotice && (
          <div className="text-xs font-medium text-secondary pt-1" role="status">
            {customizationNotice}
          </div>
        )}
      </div>

      {/* Barre d'action fixe en bas */}
      <div className="sticky bottom-0 z-20 -mx-4 sm:-mx-5 lg:-mx-6 mt-auto border-t border-border-hairline bg-surface/95 backdrop-blur-sm px-4 sm:px-5 lg:px-6 py-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <Clock className="w-3.5 h-3.5 text-primary shrink-0" />
            <span>Dernière modification : paramètres locaux</span>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-ink bg-surface border border-border-hairline hover:bg-surface-subtle rounded-md transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <X className="w-3.5 h-3.5" />
              <span>Annuler</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-primary-fg bg-primary border border-primary hover:bg-primary-hover rounded-md transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Enregistrer</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
