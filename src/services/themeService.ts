/**
 * @fileoverview Service de gestion des thèmes visuels et de la persistance dans `localStorage`.
 * Applique le thème sélectionné via l'attribut `data-theme` sur `document.documentElement`
 * (pilotant les variables CSS dans `src/index.css`) et la classe `.dark` pour les modes sombres.
 * Gère également la typographie personnalisée (police et taille des libellés et des titres)
 * via les variables CSS `--smaet-label-*` et `--smaet-heading-*`.
 */

export type AppThemeId =
  | 'industrial-blue'
  | 'emerald-warehouse'
  | 'dashboard'
  | 'odoo-style'
  | 'slate-plum'
  | 'dark'
  | 'high-contrast';

export interface ThemeDefinition {
  id: AppThemeId;
  name: string;
  description: string;
  isDark: boolean;
  swatches: {
    canvas: string;
    surface: string;
    primary: string;
    secondary: string;
    ink: string;
  };
}

export const THEME_STORAGE_KEY = 'inv_sqlite_ready_theme_v1';
export const DEFAULT_THEME_ID: AppThemeId = 'industrial-blue';

export const APP_THEMES: ThemeDefinition[] = [
  {
    id: 'industrial-blue',
    name: 'Bleu Industriel',
    description: 'Jeu de couleurs par défaut clair, structuré pour un poste fixe d’entrepôt.',
    isDark: false,
    swatches: {
      canvas: '#F4F6F9',
      surface: '#FFFFFF',
      primary: '#1D4ED8',
      secondary: '#0F766E',
      ink: '#16202E',
    },
  },
  {
    id: 'emerald-warehouse',
    name: 'Émeraude Entrepôt',
    description: 'Teintes vert émeraude et bleu pétrole apaisantes pour des sessions prolongées.',
    isDark: false,
    swatches: {
      canvas: '#F3F7F5',
      surface: '#FFFFFF',
      primary: '#047857',
      secondary: '#0369A1',
      ink: '#13261D',
    },
  },
  {
    id: 'dashboard',
    name: 'Dashboard',
    description: 'Palette analytique sobre bleu acier et cyan sur fond neutre haute lisibilité.',
    isDark: false,
    swatches: {
      canvas: '#F5F7FA',
      surface: '#FFFFFF',
      primary: '#1E3A5F',
      secondary: '#0E7490',
      ink: '#0F172A',
    },
  },
  {
    id: 'odoo-style',
    name: 'Odoo Style',
    description: 'Harmonie ERP prune aubergine et turquoise sarcelle inspirée de l’interface Odoo.',
    isDark: false,
    swatches: {
      canvas: '#F8F7FA',
      surface: '#FFFFFF',
      primary: '#714B67',
      secondary: '#017E84',
      ink: '#212529',
    },
  },
  {
    id: 'slate-plum',
    name: 'Ardoise Prune',
    description:
      'Mode sombre ardoise et charbon, accents prune aubergine, badges bleu-gris, émeraude et corail.',
    isDark: true,
    swatches: {
      canvas: '#18191F',
      surface: '#202229',
      primary: '#4C2848',
      secondary: '#136F63',
      ink: '#E6E8EF',
    },
  },
  {
    id: 'dark',
    name: 'Sombre / Dark Mode',
    description: 'Mode sombre ardoise réduisant l’éblouissement dans les zones peu éclairées.',
    isDark: true,
    swatches: {
      canvas: '#0F172A',
      surface: '#1E293B',
      primary: '#3B82F6',
      secondary: '#14B8A6',
      ink: '#F1F5F9',
    },
  },
  {
    id: 'high-contrast',
    name: 'Contraste Élevé',
    description: 'Lisibilité maximale noir pur, bordures nettes et accents haute visibilité.',
    isDark: true,
    swatches: {
      canvas: '#000000',
      surface: '#0A0E17',
      primary: '#FACC15',
      secondary: '#38BDF8',
      ink: '#FFFFFF',
    },
  },
];

const VALID_THEME_IDS = new Set<AppThemeId>(APP_THEMES.map((t) => t.id));

/**
 * Vérifie qu'une chaîne correspond à un identifiant de thème valide.
 */
export function isValidThemeId(value: unknown): value is AppThemeId {
  return typeof value === 'string' && VALID_THEME_IDS.has(value as AppThemeId);
}

/**
 * Lit le thème sauvegardé dans `localStorage` ou retourne `industrial-blue` par défaut.
 */
export function getSavedTheme(): AppThemeId {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidThemeId(raw)) {
      return raw;
    }
  } catch {
    // Ignore en mode privé strict
  }
  return DEFAULT_THEME_ID;
}

/**
 * Applique un thème sur le document (`data-theme` + `.dark`) et le sauvegarde dans `localStorage`.
 */
export function applyAndSaveTheme(themeId: AppThemeId): AppThemeId {
  const resolved: AppThemeId = isValidThemeId(themeId) ? themeId : DEFAULT_THEME_ID;
  const def = APP_THEMES.find((t) => t.id === resolved) ?? APP_THEMES[0];

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.classList.toggle('dark', def.isDark);
  }

  try {
    localStorage.setItem(THEME_STORAGE_KEY, resolved);
  } catch {
    // Ignore si quota ou stockage désactivé
  }

  return resolved;
}

/**
 * Initialise le thème dès le chargement de l'application sans clignotement.
 */
export function initializeTheme(): AppThemeId {
  const saved = getSavedTheme();
  return applyAndSaveTheme(saved);
}

/* ==========================================================================
   Typographie personnalisable (libellés et titres / en-têtes)
   ========================================================================== */

export type TypographyFontId = 'system' | 'inter' | 'segoe-ui' | 'jetbrains-mono';

export interface TypographyFontOption {
  id: TypographyFontId;
  label: string;
  cssFamily: string;
}

export const TYPOGRAPHY_FONT_OPTIONS: readonly TypographyFontOption[] = [
  {
    id: 'system',
    label: 'Système',
    cssFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  },
  {
    id: 'inter',
    label: 'Inter',
    cssFamily: '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif',
  },
  {
    id: 'segoe-ui',
    label: 'Segoe UI',
    cssFamily: '"Segoe UI", system-ui, -apple-system, sans-serif',
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    cssFamily: '"JetBrains Mono", "Cascadia Mono", ui-monospace, monospace',
  },
];

export const LABELS_FONT_SIZE_MIN_PX = 10;
export const LABELS_FONT_SIZE_MAX_PX = 16;
export const HEADING_FONT_SIZE_MIN_PX = 14;
export const HEADING_FONT_SIZE_MAX_PX = 24;

export interface TypographySettings {
  labelsFontFamily: TypographyFontId;
  labelsFontSizePx: number;
  headingFontFamily: TypographyFontId;
  headingFontSizePx: number;
}

export const DEFAULT_TYPOGRAPHY_SETTINGS: TypographySettings = {
  labelsFontFamily: 'system',
  labelsFontSizePx: 12,
  headingFontFamily: 'system',
  headingFontSizePx: 16,
};

const VALID_FONT_IDS = new Set<TypographyFontId>(
  TYPOGRAPHY_FONT_OPTIONS.map((option) => option.id)
);

export function isValidTypographyFontId(value: unknown): value is TypographyFontId {
  return typeof value === 'string' && VALID_FONT_IDS.has(value as TypographyFontId);
}

export function normalizeTypographyFontFamily(
  value: unknown,
  fallback: TypographyFontId
): TypographyFontId {
  return isValidTypographyFontId(value) ? value : fallback;
}

export function normalizeTypographyFontSize(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Normalise un objet partiel de paramètres typographiques avec repli sur les valeurs par défaut.
 */
export function normalizeTypographySettings(value: unknown): TypographySettings {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    labelsFontFamily: normalizeTypographyFontFamily(
      record.labelsFontFamily,
      DEFAULT_TYPOGRAPHY_SETTINGS.labelsFontFamily
    ),
    labelsFontSizePx: normalizeTypographyFontSize(
      record.labelsFontSizePx,
      DEFAULT_TYPOGRAPHY_SETTINGS.labelsFontSizePx,
      LABELS_FONT_SIZE_MIN_PX,
      LABELS_FONT_SIZE_MAX_PX
    ),
    headingFontFamily: normalizeTypographyFontFamily(
      record.headingFontFamily,
      DEFAULT_TYPOGRAPHY_SETTINGS.headingFontFamily
    ),
    headingFontSizePx: normalizeTypographyFontSize(
      record.headingFontSizePx,
      DEFAULT_TYPOGRAPHY_SETTINGS.headingFontSizePx,
      HEADING_FONT_SIZE_MIN_PX,
      HEADING_FONT_SIZE_MAX_PX
    ),
  };
}

export function resolveTypographyFontCss(fontId: TypographyFontId): string {
  return (
    TYPOGRAPHY_FONT_OPTIONS.find((option) => option.id === fontId)?.cssFamily ??
    TYPOGRAPHY_FONT_OPTIONS[0].cssFamily
  );
}

export function resolveTypographyFontLabel(fontId: TypographyFontId): string {
  return (
    TYPOGRAPHY_FONT_OPTIONS.find((option) => option.id === fontId)?.label ??
    TYPOGRAPHY_FONT_OPTIONS[0].label
  );
}

/**
 * Applique les variables CSS de typographie sur `document.documentElement`.
 */
export function applyTypographyVariables(settings: unknown): TypographySettings {
  const normalized = normalizeTypographySettings(settings);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty(
      '--smaet-label-font',
      resolveTypographyFontCss(normalized.labelsFontFamily)
    );
    root.style.setProperty('--smaet-label-size', `${normalized.labelsFontSizePx}px`);
    root.style.setProperty(
      '--smaet-heading-font',
      resolveTypographyFontCss(normalized.headingFontFamily)
    );
    root.style.setProperty('--smaet-heading-size', `${normalized.headingFontSizePx}px`);
  }
  return normalized;
}
