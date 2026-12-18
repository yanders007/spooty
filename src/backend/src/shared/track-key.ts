/**
 * Déduplication des titres (longues playlists).
 *
 * Problème : un même titre peut arriver plusieurs fois
 *  - dans un même batch Spotify (le même morceau ajouté 2 fois dans la playlist),
 *  - lors d'une re-création de la même playlist (double POST, job horaire concurrent),
 *  - avec des variantes d'écriture ("Beyoncé" vs "Beyonce", espaces insécables...).
 *
 * Stratégie : une clé forte quand on connaît l'URI Spotify (`spotify:track:<id>`,
 * immuable), sinon une clé textuelle normalisée (accents/casse/ponctuation/espaces).
 * Les titres déjà en DB n'ont pas forcément d'URI (créés avant la colonne
 * `spotifyUri`) : on compare donc TOUTES les clés d'un titre contre TOUTES les
 * clés de l'existant — un match sur l'une suffit à déclarer le doublon.
 */

export interface TrackKeyInput {
  artist?: string;
  name?: string;
  spotifyUri?: string;
}

/**
 * Normalise un texte pour comparaison : accents, casse, ponctuation,
 * espaces et séparateurs supprimés ("AC/DC" == "acdc", "T.N.T." == "tnt").
 * Usage : uniquement pour la clé de dédup, jamais pour l'affichage.
 */
export function normalizeTrackText(text: string | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Toutes les clés de dédup d'un titre (uri d'abord, texte ensuite). */
export function trackDedupKeys(
  track: TrackKeyInput | undefined | null,
): string[] {
  if (!track) return [];
  const keys: string[] = [];
  const uri = (track.spotifyUri ?? '').trim().toLowerCase();
  if (uri) keys.push(`uri:${uri}`);
  const artist = normalizeTrackText(track.artist);
  const name = normalizeTrackText(track.name);
  if (artist || name) keys.push(`t:${artist}|${name}`);
  return keys;
}

/** True si les deux titres désignent le même morceau (au moins une clé commune). */
export function isSameTrack(
  a: TrackKeyInput | undefined | null,
  b: TrackKeyInput | undefined | null,
): boolean {
  const keysA = trackDedupKeys(a);
  if (!keysA.length) return false;
  return trackDedupKeys(b).some((key) => keysA.includes(key));
}
