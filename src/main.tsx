/**
 * @fileoverview Point d'entrée principal montant l'arbre React dans le nœud DOM `#root`.
 */

import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initializeTheme } from './services/themeService';

initializeTheme();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Élément racine '#root' introuvable dans index.html.");
}

createRoot(rootElement).render(<App />);
