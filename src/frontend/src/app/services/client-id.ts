const CLIENT_ID_STORAGE_KEY = 'SPOOTY_CLIENT_ID';

/**
 * Identifiant unique et persistant par navigateur/appareil (stocké en localStorage).
 * Permet au backend d'isoler les playlists et événements WebSocket entre appareils.
 */
export function getClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && existing.trim()) {
      return existing.trim();
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `spooty-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return '';
  }
}
