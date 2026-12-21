/**
 * @fileoverview Service de gestion des thèmes visuels et de la persistance dans `localStorage`.
 * Applique le thème sélectionné via l'attribut `data-theme` sur `document.documentElement`
 * (pilotant les variables CSS dans `src/index.css`) et la classe `.dark` pour les modes sombres.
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
