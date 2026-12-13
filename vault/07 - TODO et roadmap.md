---
tags: [todo, roadmap]
---
# 07 - TODO et roadmap

Retour : [[🏠 Index]]

## Priorité haute — Instructions pour le prochain agent (Bug Y10)

> [!important] Contexte du blocage en prod Render (`2026-12-12`)
> Le build Docker (`yt-dlp 2026.12.06`), Spotify (repli embed) et la recherche YouTube scorée fonctionnent.
> En revanche, le téléchargement échoue sur Render avec :
> `WARN [YoutubeService] yt-dlp strategy [null] failed: ERROR: [youtube] ...: Failed to extract any player response` (après ~61 s) en mode anonyme (`No YouTube cookies provided`).

Plan d'action recommandé pour résoudre **Y10** (dans l'ordre) :

1. **Ne plus forcer `--user-agent` desktop sur les clients non-web (`src/backend/src/shared/youtube.service.ts`)** :
   - Actuellement, `--user-agent USER_AGENT` (Chrome Windows) est passé à **toutes** les stratégies, y compris `youtube:player_client=mweb,ios`, `android`, `tv_embedded`.
   - YouTube rejette ou ne renvoie pas de `player_response` cohérent quand un client mobile/TV s'identifie avec un User-Agent Chrome Windows.
   - **Action** : n'appliquer `--user-agent` que pour le client par défaut / web (ou laisser `yt-dlp` gérer l'UA natif de chaque `player_client`).
2. **Activer le runtime JS pour `yt-dlp` 2026.x (`Dockerfile` + `youtube.service.ts`)** :
   - Depuis fin 2025, `yt-dlp` utilise EJS pour extraire/résoudre le player YouTube. Sur `node:20-alpine`, `node` est déjà installé (`/usr/local/bin/node`), mais le binaire standalone `yt-dlp` peut nécessiter `--js-runtimes node` (ou `deno` + `yt-dlp-ejs`).
   - **Action** : tester localement dans le conteneur Docker (`docker build` + `docker run --rm ... yt-dlp -v --js-runtimes node --simulate "https://youtube.com/watch?v=n439G1paqgc"`). Si `yt-dlp` réclame le composant EJS ou `deno`, ajouter `--remote-components ejs:github` (ou installer `deno` dans le `Dockerfile`) et passer `--js-runtimes node` / `deno` dans `youtube.service.ts`.
3. **Rendre les logs `yt-dlp` exploitables et réduire la latence d'échec (`youtube.service.ts`)** :
   - Retirer `--no-warnings` (ou n'afficher les warnings qu'en cas d'échec) pour voir si `yt-dlp` signale un JS runtime manquant, un PO-token manquant ou un bot-check.
   - Réduire `--retries` (ex. `3` au lieu de `10`) pour éviter qu'une stratégie bloquée prenne ~61 s avant de passer à la suivante.
4. **Configurer les cookies YouTube sur Render (si l'IP datacenter reste bloquée)** :
   - Même avec le bon runtime JS, les IP cloud (Render/AWS/GCP) déclenchent souvent le bot-wall YouTube sans session.
   - `YoutubeService` supporte déjà `YOUTUBE_COOKIES` / `YOUTUBE_COOKIES_BASE64` (Netscape ou JSON). Vérifier dans les logs au boot que `YouTube cookies written to ...` apparaît bien à la place de `No YouTube cookies provided`.

## Priorité haute (suite)

- [ ] **Heureux propriétaire d'une IP où les tokens anonymes Spotify sont refusés (403/429)** : implémenter le GraphQL *pathfinder* de Spotify (celui que yt-dlp utilise pour Spotify) pour garantir les playlists >100. Le hash de requête persistée change régulièrement → prévoir un repli embed propre (déjà en place). Voir L1 dans [[03 - Bugs connus et état]].
- [ ] **Tester de bout en bout** sur le serveur de prod (Render/VPS) :
  - [ ] vérifier le bot-wall YouTube sur IP datacenter et si les cookies sont nécessaires
- [ ] **Disque persistant sur Render** (ou VPS) : le plan free perd db + downloads + archive à chaque redéploiement. Sans disque, les longues playlists ne survivront pas aux restarts.
- [ ] **F3 du vault bugs** : vérifier `deleteAllByStatus` front quand la liste est vide (`combineLatest([])` never emit) — corriger avec `forkJoin([])`→`of([])` ou garde explicite.

## Priorité moyenne

- [ ] **Annulation de tâches** (comme Seal : cancel une playlist en cours) : endpoint `DELETE` qui retire les jobs BullMQ de la playlist + purge des `.part` ; bouton UI.
- [ ] **Progression fine** yt-dlp : parser `--print progress`/`-o` en direct (stdout ligne par ligne) → % par titre dans l'UI via WS (`trackProgress`). Aujourd'hui : statut seul (Searching→Downloading→Completed).
- [ ] **Vérification des doublons de fichiers** : deux titres distincts qui nettoient vers le même nom de fichier (`AC/DC` → `AC-DC`) s'écrasent ; ajouter un suffixe `(2)` si collision détectée à l'écriture.
- [ ] **Scaling recherches** : `yt-search` scrape — envisager `yt-dlp --flat-playlist "ytsearch1:..."` en moteur de recherche (même binaire que le download, plus fiable dans le temps) derrière le flag `SEARCH_ENGINE=ytdlp|yts`.
- [ ] **Auth** : l'app est ouverte à qui connaît l'URL (Downloads publics, aucun login). Au minimum un token partagé (`API_TOKEN`) en option, à décider avant exposition publique.
- [ ] **Tests e2e** : le spec backend actuel attend encore « Hello World! » alors que `/api` répond « ONLINE » — aligner, ajouter un test création playlist mockée (SpotifyService mocké).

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
