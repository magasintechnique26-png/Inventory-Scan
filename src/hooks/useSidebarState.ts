/**
 * @fileoverview Hook React gérant l'ouverture/fermeture de la barre latérale,
 * sa persistance dans `localStorage` et les raccourcis clavier associés (`Ctrl+B` / `Alt+S`).
 */

import { useCallback, useEffect, useState } from 'react';

const SIDEBAR_STORAGE_KEY = 'inv_ui_sidebar_open_v1';

/**
 * Gère l'état d'affichage de la barre latérale et écoute les raccourcis clavier globaux.
 *
 * @returns L'état courant `isSidebarOpen` et la fonction `toggleSidebar` pour l'inverser.
 */
export function useSidebarState(): {
  isSidebarOpen: boolean;
  toggleSidebar: () => void;
} {
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });

  const toggleSidebar = useCallback(() => {
    setIsSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore les erreurs d'accès au stockage navigateur
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCtrlB = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b';
      const isAltS = e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 's';
      if (isCtrlB || isAltS) {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSidebar]);

  return { isSidebarOpen, toggleSidebar };
}
