---
tags: [adr, décisions]
---
# 05 - Décisions ADR

Retour : [[🏠 Index]] · Une décision = un paragraphe daté : contexte → décision → conséquences. Ne jamais réécrire l'historique, ajouter une nouvelle entrée qui remplace.

## ADR-1 (2026-12-11) — Node 20 partout

- **Contexte** : `.nvmrc` disait 18.19.1, le Dockerfile 20, le poste dev Windows avait Node 24 où `sqlite3@5.1.7` n'a aucun binaire précompilé (build C++ source, >10 min et souvent en échec faute de VS Build Tools).
- **Décision** : Node **20** est la version de référence (dev, CI, Docker). `.nvmrc` mis à jour.
- **Conséquences** : `nvm install` / portable Node 20 sur le poste Windows ; Angular 19 et Nest 10 sont compatibles.

## ADR-2 (2026-12-11) — yt-dlp en `execFile`, jamais en shell

- **Contexte** : l'ancien code construisait une chaîne `exec("yt-dlp ... -o \"...\" \"url\"")` : un titre avec guillemets/apostrophe, un chemin Windows, ou un nom de playlist hostile cassait la commande (au mieux) ou permettait une injection (au pire). C'est aussi l'inverse du modèle Seal : yt-dlp reçoit un **argv**.
- **Décision** : `execFile(YT_DLP_PATH, args[])` partout ; aucun shell ; les args utilisateur (`YT_DLP_EXTRA_ARGS`) sont découpés proprement.
- **Conséquences** : plus de quoting à maintenir ; Windows inclus (yt-dlp.exe trouvé via PATH).

## ADR-3 (2026-12-11) — Pagination Spotify via l'API web anonyme, embed en repli

- **Contexte** : `spotify-url-info` lit la page *embed* Spotify : `trackList` est plafonné (≈100 titres) → les longues playlists étaient tronquées silencieusement. Il n'existe pas de credentials Spotify dans le projet et on ne veut pas en exiger.
- **Décision** : tenter le token anonyme du web player (`open.spotify.com/get_access_token`) puis paginer `api.spotify.com/v1/playlists|albums/{id}/tracks` par 100 ; en cas d'échec (token refusé, 429, réseau), retomber sur `spotify-url-info` (comportement historique, tronqué mais fonctionnel).
- **Conséquences** : longues playlists complètes quand Spotify accepte ; dégradation gracieuse sinon. Le token est mis en cache jusqu'à son expiration retournée par l'API. À surveiller : si Spotify restreint cet endpoint, le repli prend le relais sans crash.

## ADR-4 (2026-12-11) — Création de playlist en masse, réponse immédiate

- **Contexte** : `PlaylistService.create` awaitait, titre par titre, insert + `queue.add()` + emit WS. À 500 titres : plusieurs secondes à dizaines de secondes de requête HTTP → timeout navigateur/proxy, doublons si l'utilisateur re-clique.
- **Décision** : 1 insert bulk TypeORM, 1 `addBulk` BullMQ, 1 événement WS `tracksNew`. La progression reste visible via les statuts individuels déjà émis par les processors.
- **Conséquences** : création quasi instantanée quelle que soit la taille ; le front doit écouter `tracksNew` en plus de `trackNew`.

## ADR-5 (2026-12-11) — Archive de téléchargement par playlist (modèle Seal)

- **Contexte** : aucun mécanisme de reprise ; un redémarrage (Render free redémarre souvent) ou un échec à 95 % retéléchargeait tout. Sur une playlist de 500 titres c'est rédhibitoire.
- **Décision** : `--download-archive` **par dossier de playlist** (pas global : la même vidéo peut légitimement servir 2 playlists/titres différents avec des tags différents) + `-c` + skip si le fichier final existe.
- **Conséquences** : reprise quasi gratuite ; l'archive est un fichier texte `youtube <id>` par ligne, versionnable/inspectable à la main.

## ADR-6 (2026-12-11) — Ce vault Obsidian fait foi comme contexte IA

- **Contexte** : le projet était repris par différents outils/IA sans mémoire : mêmes bugs redécouverts, contexte perdu entre sessions.
- **Décision** : ce dossier `vault/` (Markdown + wikilinks, ouvrable tel quel dans Obsidian) est la mémoire partagée. `AGENTS.md` à la racine pointe dessus. Chaque session IA met à jour [[06 - Journal de session]].
- **Conséquences** : coût ~2 min/session pour ne plus repartir de zéro. Le vault vit dans le repo (git) comme le code.

## ADR-7 (2026-12-11) — Concurrences par défaut prudentes, réglables par env

- **Contexte** : concurrency 1 + pauses fixes (800 ms recherche, 1,5 s download) rendaient les grosses playlists quasi impossibles, mais monter la concurrence sur Render free (512 Mo) risque l'OOM-kill (yt-dlp+ffmpeg par job).
- **Décision** : `SEARCH_CONCURRENCY=2`, `DOWNLOAD_CONCURRENCY=1` par défaut, pauses devenues optionnelles (`*_DELAY_MS`, défauts légers), le tout documenté. `yt-dlp --sleep-requests 1` espace les requêtes YouTube côté client.
- **Conséquences** : sûr par défaut sur Render, débridable en local/VPS via env.

## ADR-8 (2026-12-18) — Dédup par URI Spotify, texte normalisé en repli, désactivable

- **Contexte** : les doublons venaient de 3 sources : même titre en double dans un batch Spotify, re-création de la même playlist (double POST/re-clic/job horaire concurrent), variantes d'écriture (accents, casse, "AC/DC" vs "ACDC"). L'ancienne clé `artist|name|spotifyUrl` en minuscules brutes laissait passer presque tout ça.
- **Décision** : clé de dédup = URI Spotify (`spotify:track:<id>`, colonne `spotifyUri` ajoutée, `synchronize: true` fait la migration) ; repli = texte normalisé sans accents/case/ponctuation/séparateurs. Comparaison par **toutes** les clés d'un titre pour rester compatible avec les anciennes lignes en DB. La dédup s'applique dans le batch ET contre la DB ; `ALLOW_DUPLICATES=true` rétablit l'ancien comportement (ex. pour télécharger 2 versions d'un même titre).
- **Conséquences** : une playlist de 400 titres re-postée ne crée plus rien ; le job horaire ne peut plus créer de doublon même s'il tourne en parallèle d'un POST. Un même titre présent 2 fois intentionnellement dans une playlist Spotify n'est créé qu'une fois (choix assumé : l'utilisateur veut limiter les doublons).

## ADR-9 (2026-12-18) — Réutiliser une playlist existante au lieu de la dupliquer

- **Contexte** : POST de la même URL Spotify par le même client créait une 2e playlist complète (nouveau fetch + recherche + téléchargement de tout) : le premier producteur de doublons massifs.
- **Décision** : `PlaylistService.create` détecte une playlist existante avec la même `spotifyUrl` **et le même `clientId`** (jamais sans ça, on ne vole pas la playlist d'un autre client) et appelle `syncPlaylistTracks` : nom mis à jour, erreur effacée, titres manquants créés (dédup ADR-8), WS `playlistUpdate`.
- **Conséquences** : re-cliquer sur une playlist rafraîchit au lieu de dupliquer. Les usages sans clientId (API, vieux front) gardent l'ancien comportement pour ne rien casser.

## ADR-10 (2026-12-18) — Reprise automatique au boot des tracks interrompus

- **Contexte** : Render redémarre souvent (OOM, redéploiement) ; si Redis est vidé en même temps, les jobs disparaissent et les tracks restent en Searching/Queued/Downloading pour toujours — sur une playlist de 400 titres, l'utilisateur devait retyper chaque titre à la main.
- **Décision** : au boot (`onApplicationBootstrap`, +2 s pour laisser BullMQ se connecter), `recoverInterruptedTracks()` ré-enfile tout track non terminé : téléchargement direct si `youtubeUrl` est déjà connu, sinon recherche. Le skip-if-exists + archive (ADR-5) garantissent qu'on ne retélécharge pas ce qui est déjà là.
- **Conséquences** : un restart ne coûte plus rien ; idempotent (les jobs retirés/ajoutés proprement). Seul coût : 1 requête SQLite au boot.
