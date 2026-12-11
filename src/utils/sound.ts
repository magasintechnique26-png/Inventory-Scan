/**
 * @fileoverview Synthèse de retours sonores non bloquants via l'API Web Audio
 * pour confirmer instantanément les scans de la douchette.
 */

let sharedCtx: AudioContext | null = null;
let gestureUnlockBound = false;

/**
 * Récupère ou initialise un contexte audio partagé (`AudioContext`),
 * en le réactivant s'il est suspendu par la politique navigateur.
 *
 * @returns L'instance `AudioContext` prête à l'emploi, ou `null` si indisponible.
 */
function getAudioContext(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    if (!sharedCtx) {
      sharedCtx = new Ctx();
    }
    if (sharedCtx.state === 'suspended') {
      sharedCtx.resume().catch(() => {
        // Ignore les blocages d'autoplay avant la première interaction utilisateur
      });
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

/**
 * Débloque le contexte audio dès la première interaction utilisateur (clic ou touche),
 * conformément aux politiques d'autoplay des navigateurs et d'Electron.
 *
 * Sans ce déverrouillage, les bips peuvent rester muets jusqu'à ce qu'un son soit
 * déclenché hors geste utilisateur (ex. retour de focus automatique).
 */
function bindGestureUnlock(): void {
  if (gestureUnlockBound || typeof window === 'undefined') return;
  gestureUnlockBound = true;
  const unlock = () => {
    getAudioContext();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
  window.addEventListener('keydown', unlock, { once: true });
}

/**
 * Joue un double bip aigu de confirmation lors d'un scan reconnu et enregistré.
 *
 * @param enabled - Active ou ignore la lecture sonore selon la configuration de session.
 */
export function playSuccessBeep(enabled: boolean): void {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, now); // Do6 net
    osc.frequency.setValueAtTime(1318.5, now + 0.055); // Mi6 confirmation
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  } catch {
    // Indisponibilité audio non bloquante pour le traitement du scan
  }
}

/**
 * Joue un double signal grave d'alerte lorsqu'un code scanné est inconnu.
 *
 * @param enabled - Active ou ignore la lecture sonore selon la configuration de session.
 */
export function playErrorBuzz(enabled: boolean): void {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    [0, 0.13].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now + offset);
      gain.gain.setValueAtTime(0.11, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.1);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.1);
    });
  } catch {
    // Indisponibilité audio non bloquante pour le traitement du scan
  }
}

/**
 * Joue une tonalité brève lors de la modification ou réinitialisation de l'emplacement actif.
 *
 * @param enabled - Active ou ignore la lecture sonore selon la configuration de session.
 */
export function playLocationTone(enabled: boolean): void {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(784, now);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  } catch {
    // Indisponibilité audio non bloquante pour le changement d'emplacement
  }
}

// Prépare le déverrouillage audio avant même la première lecture de son.
bindGestureUnlock();
