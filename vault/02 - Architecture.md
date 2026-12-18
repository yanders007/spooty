---
tags: [architecture]
---
# 02 - Architecture

Retour : [[🏠 Index]] · Voir aussi [[04 - Pipeline téléchargement — inspiré Seal]]

## Arborescence utile

```
src/backend/src/
  main.ts                  bootstrap : dossiers, redis embarqué optionnel, préfixe /api, CORS
  app.module.ts            Config, TypeORM(SQLite), ServeStatic(frontend), BullMQ, Schedule
  app.controller.ts        GET /api -> "ONLINE" (healthcheck Docker/Render)
  environmentEnum.ts       noms des variables d'environnement
  shared/
    paths.ts               racine backend dev/prod + résolution chemins (DB/FE/downloads)
    utils.service.ts       chemin dossier playlist + nettoyage noms de fichiers
    spotify.service.ts     métadonnées Spotify (pagination >100 + fallback embed)
    youtube.service.ts     recherche YT scorée + téléchargement yt-dlp (execFile) / fallback ytdl-core
    track-key.ts           clés de dédup (URI Spotify + texte normalisé) — anti-doublons
    zip-stream.ts          writer ZIP streaming (téléchargement playlist en 1 fichier)
  playlist/  entity, service (création bulk, job horaire), controller, module
  track/     entity (statuts), service (recherche/download/retry), 2 processors BullMQ, controller
src/frontend/src/app/
  services/playlist.service.ts   store Elf playlists + WS playlist + compteurs/statuts dérivés
  services/track.service.ts      store Elf tracks + WS track (new/update/delete/batch)
  components/playlist-box/       carte playlist (collapse, retry failed, toggle abonnement)
  components/track-list/         liste des titres (rendu limité + bouton "voir plus")
dist/                      sortie build : backend/ + frontend/browser/
vault/                     CE VAULT Obsidian (contexte IA/humain) — ne pas supprimer
```

## Flux principal (création d'une playlist)

```
POST /api/playlist {spotifyUrl}
  → PlaylistService.create()
      → si playlist existante (même spotifyUrl + même clientId) :
          syncPlaylistTracks() → maj nom/erreur + createMany (dédup) + WS playlistUpdate — PAS de duplication
      → sinon :
          SpotifyService.getPlaylistDetail()   (titre + TOUS les titres, pagination si >100)
          INSERT playlist (TypeORM)
          TrackService.createMany()            (dédup batch+DB, INSERT/addBulk/WS par chunks)
          WS: playlistNew + tracksNew (par chunks de 150)
  → réponse HTTP immédiate (ne pas attendre les téléchargements !)

File track-search-processor (BullMQ, défaut conc. 2)
  → TrackService.findOnYoutube(track)
      → YoutubeService.findOnYoutubeOne(artist, name, durationMs)  (yt-search + scoring, timeout)
      → status Queued + add file "download" (jobId dédupliqué, ancien job retiré)

Reprise au boot (TrackService.onApplicationBootstrap, +2 s) :
  → recoverInterruptedTracks() : tracks Searching/Queued/Downloading ré-enfilés
    (download direct si youtubeUrl connu, sinon recherche) — rien ne reste coincé.

File track-download-processor (BullMQ, défaut conc. 1)
  → TrackService.downloadFromYoutube(track)
      → si fichier déjà présent (>0 octet) : Completed direct (idempotent/reprise)
      → YoutubeService.downloadAndFormat()
          → yt-dlp execFile (plusieurs stratégies player_client, archive, reprise, métadonnées)
          → fallback ytdl-core + ffmpeg
      → WS trackUpdate (track COMPLET, avec id + playlistId)

Job horaire (@Interval 1h) : pour chaque playlist "active" (abonnée), re-récupère les titres
Spotify, compare avec la DB (Set en mémoire, pas N requêtes), crée les nouveaux en bulk.
```

## WebSocket (Socket.IO, namespace racine)

| Événement | Payload | Émetteur |
|---|---|---|
| `playlistNew` / `playlistUpdate` / `playlistDelete` | playlist complète / `{id}` | PlaylistService |
| `trackNew` | `{track, playlistId}` | TrackService.create (unitaire) |
| `tracksNew` | `{tracks[], playlistId}` | TrackService.createMany (batch) |
| `trackUpdate` | track **complet** (id + playlistId inclus) | TrackService.update |
| `trackDelete` | `{id}` | TrackService.remove |

⚠️ Règle apprise à la dure : `trackUpdate` doit toujours contenir l'`id` et le `playlistId`, sinon le store Elf du front upsert un fantôme sans id et l'UI ne se met plus à jour.

## Modèle de données

- `PlaylistEntity` : id, name (nullable), spotifyUrl, error, active (abonnement), createdAt, tracks[]
- `TrackEntity` : id, artist, name, spotifyUrl, spotifyUri (URI Spotify, clé de dédup), youtubeUrl, status (enum numérique 0..5 : New, Searching, Queued, Downloading, Completed, Error), error, createdAt, playlist (ManyToOne, CASCADE)
- Fichiers : `<DOWNLOADS_PATH>/<playlist nettoyée>/<artiste> - <titre>.<FORMAT>`

## Files Redis

- `track-search-processor`, `track-download-processor` — options par défaut : `attempts: 3`, backoff exponentiel 3s, `removeOnComplete: true`. ⚠️ Les processors catchent leurs erreurs en interne (statut Error en DB) donc BullMQ ne retry presque jamais ; le vrai retry = bouton UI `GET /api/track/retry/:id`.
- `jobId` : `id-<trackId>` (recherche) / `dl-<trackId>` (download). Avant tout ré-ajout, l'ancien job est supprimé (`getJob()?.remove()`) sinon BullMQ ignore silencieusement le nouvel ajout quand un job failed traîne en base.
