---
tags: [todo, roadmap]
---
# 07 - TODO et roadmap

Retour : [[🏠 Index]]

## Priorité haute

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
