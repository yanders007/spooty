---
tags: [bugs, état]
---
# 03 - Bugs connus et état

Retour : [[🏠 Index]] · Mettre à jour les statuts à chaque session. Statuts : 🐛 ouvert · 🔧 correction en cours · ✅ corrigé · À VÉRIFIER = pas encore reproduit/testé.

## Longues playlists (le bug principal signalé)

| # | Bug | Statut | Détail / correction |
|---|---|---|---|
| L1 | Playlists >100 titres tronquées | 🔧 partiel | `spotify-url-info` ne lit que la page embed Spotify (`trackList` plafonné à 100 — vérifié : playlist de 200 titres → 100 récupérés). Correction codée : pagination via API Spotify (token web anonyme, puis token extrait de la page embed comme yt-dlp) + fallback embed. **Limite vérifiée le 2026-12-12** : depuis l'IP de test, `get_access_token` répond 403 et l'API avec token embed répond 429 `QUOTA_EXCEEDED` → le repli embed prend le relais (100 titres). Prochaine étape si besoin : GraphQL pathfinder (voir [[07 - TODO et roadmap]]). |
| L2 | Le `POST /api/playlist` attend la création de **chaque** track (insert + queue + emit séquentiels) → timeout HTTP (30 s sur Render) dès quelques centaines de titres, l'utilisateur croit que ça a planté | ✅ | Création en masse : 1 insert bulk + `queue.addBulk()` + 1 emit WS batch ; réponse immédiate |
| L3 | Recherche YouTube séquentielle concurrency=1 + 800 ms de pause fixe/track → 500 titres = 10+ min rien qu'en pauses | ✅ | Concurrence configurable (`SEARCH_CONCURRENCY`, défaut 2), pause configurable (`SEARCH_DELAY_MS`) |
| L4 | Téléchargement : 3 stratégies yt-dlp × 180 s de timeout × retries BullMQ → pire cas ~30 min/par titre bloqué, la file entière attend | ✅ | Timeout par stratégie configurable, `execFile` avec kill propre, échec rapide documenté dans le statut Error |
| L5 | Front : toutes les playlists + tous les titres chargés au démarrage (`GET /playlist` avec relation tracks **plus** un `GET /track/playlist/:id` par playlist) et liste complète rendue dans le DOM → freeze sur grosses bibliothèques | ✅ | `GET /playlist` sans tracks ; liste limitée à 100 lignes + bouton « voir plus » ; `trackBy` sur le `*ngFor` |
| L6 | Job horaire : 1 requête DB de dédup **par titre** de chaque playlist abonnée | ✅ | Set construit en 1 requête, comparaison en mémoire, création bulk des nouveaux (2026-12-18 : remplacé par `syncPlaylistTracks` partagé avec la réutilisation de playlist, dédup par URI/texte normalisé) |
| L7 | Re-création d'une playlist déjà présente (double POST, re-clic) → **playlist + tous ses titres dupliqués** | ✅ (2026-12-18) | `PlaylistService.create` réutilise la playlist existante (même URL + même clientId) et resynchronise les titres manquants au lieu de dupliquer ; dédup DB dans `createMany` en plus (clé = URI Spotify, sinon texte normalisé sans accents/casse/séparateurs) ; désactivable via `ALLOW_DUPLICATES=true` |
| L8 | Après crash/vidage Redis, les tracks restent coincés en Searching/Queued/Downloading pour toujours (plus de job en file) | ✅ (2026-12-18) | `TrackService.recoverInterruptedTracks()` au boot (+2 s) : ré-enfile automatiquement (téléchargement direct si `youtubeUrl` connu, sinon recherche) ; les fichiers déjà présents sont sautés (skip-if-exists) |
| L9 | Dédup insensible aux variantes d'écriture ("Beyoncé" vs "beyonce", "AC/DC" vs "ACDC", espaces insécables) | ✅ (2026-12-18) | Clé de dédup normalisée (`shared/track-key.ts`) : URI Spotify en priorité, sinon texte sans accents/casse/ponctuation/séparateurs ; comparaison toutes-clés pour les anciennes lignes sans uri |

## Démarrage / environnement

| # | Bug | Statut |
|---|---|---|
| D1 | Sans `.env`, crash « DOWNLOADS_PATH environment variable is missing » alors que le README vend des valeurs par défaut ; et `resolve(dir, undefined)` plante si une variable manque | ✅ valeurs par défaut dans le code (`shared/paths.ts`), mkdir auto db+downloads |
| D2 | Chemins DB/downloads résolus différemment en dev (`src/backend/src/...`) et prod (`dist/backend/...`) selon le fichier | ✅ helper unique `resolveBackendPath()` (racine backend détectée dev/prod) |
| D3 | Dossier DB `config/` jamais créé → SQLite ne peut pas ouvrir le fichier au premier run local | ✅ mkdir récursif au bootstrap |
| D4 | `mkdirSync` playlist sans `recursive` → crash si `downloads/` n'existe pas encore | ✅ `recursive: true` partout |
| D5 | Node 24 local vs sqlite3 5.1.7 (pas de binaire précompilé, build source >10 min/échec) ; `.nvmrc` dit 18, Docker dit 20 | ✅ `.nvmrc` → 20, README/[[01 - Contexte projet]] documentent Node 20 |
| D6 | Connexion BullMQ sans `maxRetriesPerRequest: null` → commandes bloquées si Redis redémarre (requis par BullMQ v5) | ✅ ajouté |
| D7 | Redis embarqué : attente fixe 1,5 s au boot, pas de vérification qu'il répond | ✅ attente par sondes TCP jusqu'à réponse ou timeout |

## Téléchargement YouTube

| # | Bug | Statut |
|---|---|---|
| Y1 | yt-dlp invoqué via `exec()` avec une **chaîne shell** : guillemets/apostrophes dans les titres ou chemins Windows cassent la commande, injection possible via un nom de playlist | ✅ `execFile` avec tableau d'arguments (aucun shell), comme Seal |
| Y2 | Échec silencieux si l'extension réelle ≠ extension attendue (`fs.existsSync(folderName)` en dur) ; `folderNoExt` via regex casse si un dossier contient un point | ✅ chemin réel récupéré via `--print after_move:filepath`, repli scan du dossier |
| Y3 | Aucune reprise : un échec à 95 % (ou un redémarrage serveur) retélécharge tout ; des centaines de titres = cauchemar | ✅ `--download-archive` (historique type Seal) + `-c --continue` + skip si fichier présent |
| Y4 | Pas de métadonnées dans le chemin yt-dlp (tags ID3 absents, contrairement au fallback ytdl-core) | ✅ `--embed-metadata --embed-thumbnail` |
| Y5 | `videos[0]` de yt-search pris aveuglément → karaokés, covers, boucles 10 h, lives | ✅ scoring : titre/artiste, pénalités (karaoke/cover/instrumental/live/loop), bonus officiels (VEVO/Topic), durée comparée à la durée Spotify |
| Y6 | `yt-search` sans timeout : un appel qui pend bloque le worker (concurrency 1) et donc toute la playlist | ✅ timeout `SEARCH_TIMEOUT_MS` (défaut 30 s) → statut Error, la file continue |
| Y7 | Fallback ytdl-core : `.format(undefined)` si FORMAT absent ; streams non nettoyés en cas d'erreur | ✅ format par défaut mp3, nettoyage du fichier partiel |
| Y8 | Stratégies yt-dlp : les combos `mweb,ios` / `android,web` échouent (« Requested format is not available ») et `web` seul fait planter yt-dlp (`new_player_ytcfg`) | ✅ vérifié en réel 2026-12-12 | Ordre corrigé : **client par défaut d'abord** (formats complets vérifiés), puis `mweb,ios`, `android`, `tv_embedded` ; cookies toujours injectés quand présents. À noter : sans cookies, mweb/ios/android ne renvoient que des storyboards (PO-token requis) — le défaut reste la voie fiable sur IP résidentielle |
| Y9 | Sans `-f` explicite, yt-dlp en mode `-x` échoue sur les clients à streams séparés (« Requested format is not available ») | ✅ | `-f bestaudio/best` ajouté à la commande — trouvé grâce au test réel (premier téléchargement, voir journal) |
| Y10 | Prod Render (`2026-12-12`) : `yt-dlp strategy [null]` échoue en ~61 s avec `ERROR: [youtube] ...: Failed to extract any player response` (sans cookies sur IP datacenter) | ✅ corrigé dans le code (2026-12-13) | Observé en prod (`yt-dlp 2026.12.06`, `No YouTube cookies provided`) : `--user-agent` Chrome Windows forcé sur tous les clients, pas de runtime JS pour le solver EJS de yt-dlp 2026.x, `--no-warnings` + retries 10. Correctifs : UA natif par `player_client`, `--js-runtimes deno,node` + `--remote-components ejs:github` (deno installé dans l'image Docker), retries 3, warnings conservés. **Vérifié en réel en local** (téléchargement complet, moteur `ytdlp`). ⚠️ Reste à charge de l'utilisateur : redéployer Render + poser `YOUTUBE_COOKIES_BASE64` (IP datacenter = bot-wall sans cookies, voir [[07 - TODO et roadmap]]). |
| Y11 | Retry **après annulation** sans effet : le track restait coincé en `Downloading` pour toujours (trouvé en test runtime 2026-12-13) | ✅ | Les `@Param` Express sont des **strings** au runtime malgré le type TS `number` ; `clearCancelled("1")` ne retirait pas `1` (nombre, clé des `Set`/`Map` d'annulation) → le téléchargement suivant levait immédiatement `DownloadCancelledError`. Corrigé : coercition `Number()` dans le controller (`retry`, `cancel`) et les services, + reset défensif du statut si un handler annulé laisse `Downloading`. Tests de régression dans `track.service.spec` / `youtube.service.spec`. |

## Frontend / WebSocket

| # | Bug | Statut |
|---|---|---|
| F1 | `trackUpdate` émettait un objet **partiel sans `id`** → le store Elf upsert un fantôme, les statuts (Searching/Downloading/Completed) ne s'affichaient pas | ✅ émission du track complet + `playlistId` |
| F2 | Retry track sans effet quand un ancien job failed existait en Redis : BullMQ ignore le nouvel ajout avec le même `jobId` | ✅ `getJob()?.remove()` avant ré-ajout |
| F3 | `GET /api/track/retry/:id` et suppressions de playlists complétées/en erreur fragiles (`combineLatest` sur liste vide = jamais émis) | ✅ | `forkJoin` + garde `of([])` quand la liste est vide (`playlist.service.ts` front) |
| F4 | `collapsed` des playlists réinitialisé à chaque `fetch()` | ✅ seuls les nouveaux ids reçoivent l'UI par défaut |
| F5 | `@distube/ytdl-core` embarqué dans les dépendances **frontend** (jamais importé, alourdit/casse les builds selon les versions) | ✅ retiré du frontend |

## Docker / déploiement

| # | Bug | Statut |
|---|---|---|
| C1 | README `docker run` monte le volume sur `/spooty/backend/downloads` alors que l'app écrit dans `/spooty/dist/backend/downloads` → fichiers perdus | ✅ README corrigé |
| C2 | Image finale : yt-dlp téléchargé « latest » sans vérification qu'il fonctionne | ✅ `yt-dlp --version` vérifié pendant le build (`&&` dans le RUN) |
| C3 | `sqlite3` sur Alpine/musl : pas de binaire fiable → échec de build possible | ✅ `python3 make g++` ajoutés au stage builder |
| C4 | Render free = disque éphémère : db + downloads perdus à chaque redéploiement, et sans archive de reprise le re-téléchargement repart de zéro | 🔧 mitigé par l'archive (re-download rapide si le volume persiste) — vrai fix = disque persistant/bucket, voir [[07 - TODO et roadmap]] |

## À VÉRIFIER (pas encore reproduit)

- `spotify-url-info` : `detail.preview.title` plante si `preview` absent (certains albums) — correction défensive faite avec `detail.title ?? preview.title`, à tester sur un album.
- Karma (tests frontend) : nécessite Chrome headless, non vérifié sur ce poste.
- Render + bot-wall YouTube : les cookies restent probablement nécessaires sur IP cloud.
