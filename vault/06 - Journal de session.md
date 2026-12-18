---
tags: [journal]
---
# 06 - Journal de session

Retour : [[🏠 Index]] · **Nouvelle session ? Ajoute ton entrée en haut** (date, ce qui a été fait, vérifs, reste à faire). Ne modifie pas les anciennes entrées.

---

## 2026-12-18 — Anti-doublons renforcé + reprise au boot + filtres front (session Freepi)

**Objectif utilisateur** : meilleure prise en charge des longues playlists (400+ titres) et limitation des doublons.

**Fait (code)** :
- **Dédup des titres** (nouveau `shared/track-key.ts`) :
  - clé forte = URI Spotify (`spotify:track:<id>`) → nouvelle colonne `TrackEntity.spotifyUri` (`synchronize: true` l'ajoute automatiquement au boot, sans migration) ;
  - clé de repli = texte normalisé (accents, casse, ponctuation et séparateurs supprimés : "AC/DC" == "acdc", "T.N.T." == "tnt", espaces insécables inclus) ;
  - comparaison par **toutes** les clés → les anciens titres en DB (sans uri) matchent quand même les nouveaux.
- **`TrackService.createMany`** : dédup dans le batch **et contre la DB** (re-POST de la même playlist, double clic, job horaire concurrent) ; désactivable via `ALLOW_DUPLICATES=true` ; INSERT / `addBulk` / émissions WS désormais **par chunks** (50 / 100 / 150) — plus aucune requête ni frame géante sur 400–2000 titres ; log du nombre de doublons sautés.
- **Anti-doublon de playlists** : `PlaylistService.create` réutilise une playlist existante avec la même `spotifyUrl` + même `clientId` → resynchronise les titres manquants au lieu de créer une copie (la source n°1 de doublons). Sans clientId (vieux clients/API), comportement historique conservé.
- **`syncPlaylistTracks(playlist)`** factorisé : utilisé par la réutilisation ET le job horaire (`checkActivePlaylists`), dédup + maj du nom + effacement de l'erreur + WS `playlistUpdate`.
- **Reprise au boot** : `TrackService.recoverInterruptedTracks()` branché sur `onApplicationBootstrap` (+2 s, timer unref) — les tracks restés en Searching/Queued/Downloading après un crash/vidage Redis sont ré-enfilés automatiquement (téléchargement direct si `youtubeUrl` connu, sinon recherche). Fini les tracks coincés pour toujours après un restart.
- **`retryFailedOfPlaylist`** : retry par lots de 10 en parallèle (400 titres en erreur ne prennent plus 400 appels séquentiels) ; `clientId` maintenant propagé au retry unitaire (ownership vérifié).
- **Front `track-list`** : barre de filtres (recherche texte insensible aux accents/casse + filtre par statut + compteur "X / Y titres") appliquée **avant** la limite de rendu des 100 lignes — on cherche/filtre dans toute la playlist de 400+ titres sans surcharger le DOM ; "voir plus" compte les titres filtrés ; filtres réinitialisés au changement de playlist.
- **Env** : `ALLOW_DUPLICATES` ajouté à `environmentEnum.ts`, `.env.default`, `.env.docker` (défaut = dédup actif).
- **Tests** : nouveau `playlist.service.spec.ts` (réutilisation, non-hijack d'un autre client, création normale, erreur Spotify, retryFailed, ownership) ; `track.service.spec.ts` enrichi (dédup DB normalisée, match legacy sans uri, résilience si la DB échoue, recovery au boot, clés de dédup) — **30/30 verts**.

**Vérifications réelles (Node 24, poste Windows)** : `nest build` backend ✅, `ng build` frontend ✅, `eslint --max-warnings 0` ✅, jest backend 30/30 ✅.

**Problèmes rencontrés pendant la session** :
- `npm run build:be` depuis la racine reste suspendu >5 min sous Node 24 (npm ré-sout l'arbre workspaces) → passer par `npx nest build` dans `src/backend` directement (le piège Node 20/sqlite3 du vault reste d'application).
- Fuite de types jasmine dans les specs jest (`expect.objectContaining`/`rejects` refusés par ts-jest) → specs écrites avec des matchers simples, comme les specs existantes.
- (Rappel connu) `nest build` efface `dist/backend/` → la DB et les downloads de test disparaissent à chaque build backend.

**Reste à faire** : voir [[07 - TODO et roadmap]] (déploiement Render + cookies, L1 pathfinder GraphQL si l'embed tronque encore, disque persistant).

## 2026-12-13 (suite) — Optimisation RAM Render Free + recherche YouTube + isolation par appareil

**Problèmes observés dans les logs Render (`2026-12-13 07:44–07:52 UTC`)** :
- Cookies chargés (`115 cookies found`), mais l'instance Render Free (512 Mo RAM) a redémarré en plein téléchargement (OOM avec Deno + 2 recherches parallèles + Node + Redis).
- Recherches `yt-search` échouées sur des titres avec espaces insécables `\u00A0` et mentions `(with ...)`, `FEAT. ...` (`family ties`, `LOVE.`).
- Confidentialité : les playlists collées sur téléphone apparaissaient en temps réel sur PC (base partagée + `io.emit` global).

**Correctifs appliqués** :
- **RAM Render Free** : `YTDLP_JS_RUNTIME=node`, `SEARCH_CONCURRENCY=1`, `NODE_OPTIONS=--max-old-space-size=256` (`Dockerfile`, `.env.docker`, `render.yaml`), `--concurrent-fragments 2` dans `youtube.service.ts`.
- **Recherche YouTube** : `buildSearchQueries()` normalise `\u00A0` et génère une requête simplifiée sans `(feat./with/...)` + repli automatique vers `yt-dlp` (`ytsearch10:`) si `yts` renvoie 0 résultat.
- **Isolation par navigateur/appareil** : `clientId` UUID généré en `localStorage` (`client-id.ts`), envoyé via `x-client-id` (HTTP), `?clientId=` (download) et Socket.IO `auth.clientId` → filtrage DB (`PlaylistEntity.clientId`), vérification d'ownership sur les routes, et rooms Socket.IO `client:<clientId>` (`shared/client-id.ts`).
- **Accélération téléchargement + ZIP playlist** : suppression de `--sleep-requests 1` dans `yt-dlp`, `--concurrent-fragments 4`, `--audio-quality 2`, `--socket-timeout 20` ; nouveau writer ZIP streaming zéro-dépendance (`shared/zip-stream.ts`, méthode STORE sans recompression) exposé sur `GET /api/track/playlist/:id/download` + bouton `fa-file-zipper` dans `PlaylistBoxComponent` (en plus du download unitaire par titre).

---

## 2026-12-13 — Y10 corrigé + annulation/progression/auth + bug retry trouvé en runtime

**Fait (code)** :
- **Y10** : suppression de l'`--user-agent` Chrome Windows forcé sur les clients non-web ; args runtime JS yt-dlp 2026.x (`--js-runtimes deno --js-runtimes node --remote-components ejs:github`, surchargeables via `YTDLP_JS_RUNTIME` / `YTDLP_REMOTE_COMPONENTS`) sur recherche **et** téléchargement ; retries contenus à 3 ; plus de `--no-warnings` ; `Dockerfile` installe deno (musl) ; warning boot explicite si `RENDER` sans cookies YouTube. `render.yaml` : `YOUTUBE_COOKIES_BASE64` + `API_TOKEN` en secrets `sync: false`.
- **Annulation playlist** façon Seal : `POST /api/track/playlist/:id/cancel` (SIGTERM yt-dlp via registre d'enfants, purge `.part`/`.ytdl`, jobs retirés, titres non terminés → `New`), bouton ban côté front.
- **Progression fine** : parsing `% of` du stdout yt-dlp → WS `trackProgress` → barre `<progress>` dans la liste des titres.
- **Doublons de noms** : suffixe `(2)`, `(3)` déterministe (par id) quand deux titres nettoient vers le même nom (`AC/DC` vs `AC-DC`).
- **`SEARCH_ENGINE=ytdlp`** : recherche via le binaire yt-dlp (`ytsearch10:`, flat) en alternative à `yt-search` ; défaut 60 s pour ce moteur (30 s observées insuffisantes à froid), message d'erreur timeout explicite au lieu de `exited with code null`.
- **`API_TOKEN` optionnel** : garde HTTP (`x-api-token` / `Bearer` / `?token=`, healthcheck exempté) + rejet socket sans token ; front : intercepteur + auth socket + champ token (localStorage).
- **Tests** : nouveaux specs `youtube.service.spec` (scoring, splitArgs, annulation), `track.service.spec` (bulk, doublons, cancel, retry), `api-token.guard.spec` — **15/15 verts** (+ build be/fe + lint verts).

**Bug trouvé par le test runtime (important)** :
- Retry **après une annulation** ne redémarrait jamais : track coincé en `Downloading`. Cause : `@Param` Express arrive en **string** (`"1"`) alors que les `Set`/`Map` d'annulation sont indexés par les ids **nombre** de la DB → `clearCancelled("1")` ne retirait jamais `1`. Corrigé par coercition `Number()` au controller (`retry`, `cancel`) et dans `TrackService`/`YoutubeService`, + filet : un handler annulé ne laisse plus un statut `Downloading` orphelin. Tests de régression ajoutés (voir [[03 - Bugs connus et état]] Y11).

**Vérifications réelles (backend prod local, Redis + yt-dlp/ffmpeg/deno portables, moteur `SEARCH_ENGINE=ytdlp`)** :
- Téléchargement complet ✅ (recherche officielle, mp3, endpoint download 200).
- Annulation pendant `Downloading` ✅ → statut `New`, `.part` purgés ; retry ensuite → `Completed` ✅.
- `API_TOKEN` ✅ : 401 sans/mauvais token, 200 avec header ou `?token=`, `GET /api` exempté ; socket sans token déconnecté, avec token : `trackProgress` 0→100 % reçu.
- Note : 1 recherche ytdlp a dépassé 30 s à froid → d'où le défaut 60 s ci-dessus.

**Reste à faire côté utilisateur** : redéployer sur Render et poser `YOUTUBE_COOKIES_BASE64` (secret du dashboard, indispensable sur IP datacenter) ; retester en prod. L1 (>100 titres) toujours bloqué côté tokens Spotify anonymes (403/429 vérifiés, repli embed ~100).

---

## 2026-12-13 — Logs Render prod + instructions pour le prochain agent

**Logs analysés (Render `https://spooty.onrender.com`, `2026-12-12 23:01–23:08 UTC`)** :
- Build Docker ✅ (`yt-dlp --version` = `2026.12.06`, `nest build` + `ng build` OK), serveur démarré sur port `10000`.
- `YoutubeService` : `No YouTube cookies provided. Proceeding with anonymous mode.`
- Spotify : `get_access_token` 403 → token embed 429 → repli embed fonctionnel (pistes trouvées).
- Recherche YouTube scorée ✅ (ex. `n439G1paqgc`, `X7wvRHknyBo`, etc.).
- **Blocage au téléchargement** : `yt-dlp strategy [null]` échoue après ~61 s (`23:06:34` → `23:07:35`) avec :
  `ERROR: [youtube] n439G1paqgc: Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= ...`

**Vault mis à jour** :
- Ajout de **Y10** dans [[03 - Bugs connus et état]] avec les causes identifiées.
- Ajout d'un **guide étape par étape pour le prochain agent** dans [[07 - TODO et roadmap]].

---

## 2026-12-11 — Analyse complète + correctifs longues playlists & démarrage (session Kilo)

**Demande utilisateur** : « analyse et améliore, ça bug », puis « inspire-toi de Seal (JunkFood02/Seal), surtout pour les longues playlists », puis « fais un vault Obsidian pour que toute IA ait le contexte ».

**Analyse** (code lu en entier : backend Nest/BullMQ/TypeORM, frontend Angular/Elf, Dockerfile, render.yaml) :
- Fork `yanders007/spooty` de Raiper34/spooty, 8 commits, dernier : stratégies yt-dlp multi-client + cookies Netscape/JSON/base64.
- Poste Windows : Node 24, **pas de yt-dlp, pas de ffmpeg, pas de redis, pas de Docker** au moment de l'analyse.
- `npm ci` sous Node 24 n'aboutit pas en temps raisonnable (`sqlite3` sans binaire précompilé → build source) ⇒ passage en Node 20 portable pour vérification locale (voir [[05 - Décisions ADR]] ADR-1).

**Bugs confirmés dans le code** (détail + statuts dans [[03 - Bugs connus et état]]) :
- L1 `spotify-url-info` tronque les playlists à ~100 titres (vérifié en lisant `node_modules/spotify-url-info/src/index.js` : un seul fetch de la page embed, `trackList` tel quel).
- L2 création playlist séquentielle titre par titre → timeout HTTP sur longues playlists.
- L4/Y1 yt-dlp via `exec()` shell string + timeouts cumulés (jusqu'à ~9 min/titre en pire cas avant fallback).
- F1 `trackUpdate` sans `id` → UI front ne se met pas à jour.
- F2 retry ignoré si job failed présent dans Redis (même `jobId`).
- D1/D3 crash au démarrage sans `.env` / dossier DB inexistant.
- Y3 aucune reprise de téléchargement.
- Y5 recherche YouTube = `videos[0]` aveugle.

**Correctifs appliqués cette session** (voir les fichiers, résumé dans [[03 - Bugs connus et état]]) :
- Backend : `shared/paths.ts` (défauts + résolution dev/prod), bootstrap robuste (mkdir, attente Redis sondée), BullMQ `maxRetriesPerRequest: null`, `spotify.service` paginé (+fallback), `youtube.service` en `execFile` (archive, reprise, métadonnées, parallélisme fragments, scoring recherche, timeouts), `track.service` bulk + `tracksNew` + update complet + retry débloqué, processors à concurrence configurable, job horaire en dédup mémoire.
- Frontend : rendu liste limité (100 + « voir plus ») + `trackBy`, écoute `tracksNew`, conservation du collapse au fetch, retrait de `@distube/ytdl-core` des deps front.
- Docker/README : `python3 make g++` au builder, vérification `yt-dlp --version`, chemin volume corrigé, Node 20 documenté, `.nvmrc` → 20.
- **Ce vault Obsidian créé** + `AGENTS.md` racine.

**Vérifications réelles effectuées ensuite** (Node 20 portable + yt-dlp/ffmpeg/redis portables dans le temp, backend prod + redis local) :
- `npm run build:be`, `npm run build:fe`, `npm test -w backend`, `npm run lint -w backend` : ✅ verts.
- `GET /api` → `ONLINE`, statique frontend servi ✅. Démarrage **sans `.env`** ✅ (défauts).
- POST d'un titre Spotify → recherche scorée a choisi la vidéo officielle, téléchargement yt-dlp ✅ **Completed**, mp3 avec tags ID3 embarqués, `.ytdlp-archive.txt` créé, endpoint de download OK (`audio/mpeg`). Deux bugs trouvés et corrigés grâce à ce test : `-f bestaudio/best` manquant, et ordre des `player_client` (défaut d'abord — voir [[03 - Bugs connus et état]] Y8/Y9).
- Retry d'un titre déjà téléchargé → Completed sans retélécharger (skip fichier existant) ✅.
- Playlist de 200 titres (« Peaceful Retreat ») : création en ~7 s au total (fetch Spotify inclus), 100 titres créés via le **repli embed** — la pagination API a échoué sur cette IP (token web 403, token embed 429 quota), voir L1 dans [[03 - Bugs connus et état]].
- ⚠️ `nest build` efface `dist/` : la DB de test (`dist/backend/config/`) et les downloads de test disparaissent à chaque build backend. Normal (dossier gitignoré), mais à savoir avant de rebuild en prod.

**Reste à faire** : voir [[07 - TODO et roadmap]].
