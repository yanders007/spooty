---
tags: [todo, roadmap]
---
# 07 - TODO et roadmap

Retour : [[🏠 Index]]

## Priorité haute — Bug Y10 : corrigé dans le code le 2026-12-13 ✅ (reste le déploiement)

> [!important] Contexte du blocage en prod Render (`2026-12-12`)
> Le build Docker (`yt-dlp 2026.12.06`), Spotify (repli embed) et la recherche YouTube scorée fonctionnent.
> En revanche, le téléchargement échoue sur Render avec :
> `WARN [YoutubeService] yt-dlp strategy [null] failed: ERROR: [youtube] ...: Failed to extract any player response` (après ~61 s) en mode anonyme (`No YouTube cookies provided`).

Plan d'action Y10 — **fait dans le code le 2026-12-13** (vérifié en réel en local : téléchargement complet) :

1. [x] **Ne plus forcer `--user-agent` desktop sur les clients non-web** : l'UA n'est plus passé à yt-dlp (chaque `player_client` garde son UA natif ; l'UA Chrome Windows reste uniquement pour le repli ytdl-core).
2. [x] **Runtime JS yt-dlp 2026.x** : `--js-runtimes deno --js-runtimes node --remote-components ejs:github` par défaut (configurable via `YTDLP_JS_RUNTIME` / `YTDLP_REMOTE_COMPONENTS`), deno installé dans le `Dockerfile`.
3. [x] **Logs exploitables + échec rapide** : `--no-warnings` retiré, `--retries`/`--fragment-retries` à 3.
4. [ ] **À faire par l'utilisateur** : redéployer sur Render et poser le secret `YOUTUBE_COOKIES_BASE64` (déjà déclaré dans `render.yaml` en `sync: false`) — sans cookies, l'IP datacenter Render peut encore déclencher le bot-wall. Vérifier au boot le log `YouTube cookies written to ...`.

## Priorité haute (suite)

- [ ] **Heureux propriétaire d'une IP où les tokens anonymes Spotify sont refusés (403/429)** : implémenter le GraphQL *pathfinder* de Spotify (celui que yt-dlp utilise pour Spotify) pour garantir les playlists >100. Le hash de requête persistée change régulièrement → prévoir un repli embed propre (déjà en place). Voir L1 dans [[03 - Bugs connus et état]].
- [ ] **Tester de bout en bout** sur le serveur de prod (Render/VPS) :
  - [ ] vérifier le bot-wall YouTube sur IP datacenter et si les cookies sont nécessaires
- [ ] **Disque persistant sur Render** (ou VPS) : le plan free perd db + downloads + archive à chaque redéploiement. Sans disque, les longues playlists ne survivront pas aux restarts.
- [x] **F3 du vault bugs** : `forkJoin` + garde `of([])` quand la liste est vide (`playlist.service.ts` front).

## Priorité moyenne

- [x] **Annulation de tâches** (comme Seal) : `POST /api/track/playlist/:id/cancel` — tue yt-dlp, retire les jobs BullMQ, purge les `.part`, remet les titres à `New` ; bouton ban dans l'UI.
- [x] **Progression fine** yt-dlp : parsing `% of` en direct → WS `trackProgress` → barre de progression par titre dans l'UI.
- [x] **Doublons de fichiers** : suffixe `(2)`, `(3)` déterministe (par id) quand deux titres nettoient vers le même nom (`AC/DC` → `AC-DC`).
- [x] **Scaling recherches** : moteur `SEARCH_ENGINE=ytdlp` (`ytsearch10:` flat via le binaire yt-dlp) derrière le flag, `yts` toujours par défaut.
- [x] **Auth** : `API_TOKEN` optionnel (garde HTTP + socket, intercepteur front + champ token) — inactif si non défini.
- [x] **Tests** : spec `ONLINE` aligné ; specs backend ajoutées (`youtube.service` scoring/annulation, `track.service` bulk/doublons/cancel/retry, `api-token.guard`) — 15/15 verts. Reste éventuellement un vrai e2e HTTP.

## Idées / plus tard

- [ ] **aria2c** comme accélérateur externe (parité Seal) si les gros téléchargements restent lents malgré `--concurrent-fragments`.
- [ ] **Pochettes** : télécharger la cover Spotify (déjà dispo dans les métadonnées embed) + `--embed-thumbnail` depuis Spotify plutôt que YouTube.
- [ ] **Watchlist YouTube** style Seal : historique des téléchargements consultable/rejouable (la DB track fait déjà office d'historique).
- [ ] **Notifications** fin de playlist (webhook Discord/Telegram) pour les très longues files.
- [ ] Mettre à jour les dépendances majeures (Nest 10→11, Angular 19→20) dans une session dédiée, avec les tests.

## Dette connue (acceptée)

- SQLite `synchronize: true` : pratique en self-hosted mono-instance, à ne pas exposer en multi-instance.
- `spotify-url-info` en repli : tronqué à ~100 titres si l'API web anonyme refuse le token (ADR-3).
- Karma frontend non exécuté en CI : les specs front peuvent dériver sans bruit.
