---
tags: [yt-dlp, seal, téléchargement]
---
# 04 - Pipeline téléchargement — inspiré Seal

Retour : [[🏠 Index]]

Référence : **Seal** (https://github.com/JunkFood02/Seal) — GUI Android légère au-dessus de yt-dlp. Spooty garde sa propre architecture (Spotify → recherche → téléchargement par titre, statuts en DB, UI web temps réel), mais adopte les mécanismes de fiabilité de Seal/yt-dlp qui comptent pour les longues playlists.

## Ce qu'on prend à Seal / yt-dlp

| Mécanisme Seal | Application Spooty |
|---|---|
| yt-dlp appelé en **processus unique par tâche**, jamais de parsing des pages YouTube à la main | 1 processus yt-dlp par titre (`execFile`, tableau d'args, aucun shell) |
| Historique + **reprise** : un téléchargement interrompu ne repart pas de zéro | `--download-archive <playlist>/.archive.txt` (contient les ids vidéo déjà faits — un redémarrage de Spooty ou de Render ne retélécharge pas ce qui est déjà là), `-c/--continue` pour les `.part`, skip immédiat si le fichier final existe |
| Options anti-fragilité yt-dlp systématiques | `--retries 10 --fragment-retries 10 --concurrent-fragments 4 --socket-timeout 30 --sleep-requests 1` (anti-429 entre titres) |
| Métadonnées embarquées (Seal utilise mutagen ; yt-dlp fait ffmpeg `-x`) | `--embed-metadata --embed-thumbnail` → tags ID3 + pochette dans les mp3 |
| **Commandes custom** de l'utilisateur (templates Seal) | `YT_DLP_EXTRA_ARGS="--foo --bar"` découpé en args, ajouté à chaque invocation |
| Anti-bot : clients alternatifs du *player* | Ordre vérifié en réel : client **par défaut** d'abord (le plus fiable sans cookies), puis `mweb,ios`, `android`, `tv_embedded` ; cookies optionnels dans tous les cas, fallback ytdl-core en dernier (souvent cassé par les changements de player YouTube, ne pas compter dessus) |
| Progression par entrée | Spooty équivalent : statut DB + WebSocket par titre (mieux adapté au web que la notif Android de Seal) |

## Ce qu'on ne prend pas (et pourquoi)

- **Télécharger une playlist YouTube en 1 invocation yt-dlp** : chez Seal l'URL source *est* une playlist YouTube. Chez Spooty la source est Spotify ; il faut résoudre chaque titre vers une vidéo → 1 invocation par titre reste nécessaire. Le gain Seal (1 process) devient : 1 process **courant** par titre (pas 3 stratégies + fallback en pire cas), archive partagée, requête de recherche scorée plutôt que `videos[0]`.
- **aria2c** (Seal l'embarque comme accélérateur externe) : yt-dlp a déjà `--concurrent-fragments` ; aria2 en frontal ajoute une dépendance binaire et peut casser le suivi d'archive. À reconsidérer si les téléchargements restent lents sur grosses playlists (voir [[07 - TODO et roadmap]]).

## Longues playlists — les 4 verrous cassés

1. **Récupération** : pagination Spotify par tranches de 100 (token web anonyme mis en cache jusqu'à expiration, offsets successifs, `total` fait foi) ; repli embed existant si l'API refuse.
2. **Enfilement** : insert bulk + `addBulk` → la création, même de 2 000 titres, répond en < 1 s, le reste est asynchrone (files + WS).
3. **Recherche** : concurrence 2 par défaut (configurable), timeout 30 s par recherche, scoring anti-karaoké/cover/boucle 10 h. 500 titres ≈ 2–4 min au lieu de 15+.
4. **Téléchargement** : concurrence 1 par défaut (RAM Render free : yt-dlp+ffmpeg ≈ 100–200 Mo/job), mais chaque job est court et **reprenable** : archive + `.part` + skip-if-exists. Un restart ne coûte plus la playlist entière.

## Réglages conseillés

- Instance locale/fibre : `DOWNLOAD_CONCURRENCY=3`, `SEARCH_CONCURRENCY=4`.
- VPS 1 Go RAM : `DOWNLOAD_CONCURRENCY=2`.
- Render free (512 Mo) : garder 1 / 2, et idéalement un disque persistant sinon l'archive meurt avec l'instance.
- IP datacenter bloquée (« Sign in to confirm you're not a bot ») : fournir `YOUTUBE_COOKIES*` (export Netscape du navigateur) — voir [[01 - Contexte projet]].

## Flux d'un téléchargement (détail)

```
TrackService.downloadFromYoutube(track)
  ├─ fichier final déjà présent (>0 o)        → Completed (skip, façon archive Seal)
  ├─ pour chaque stratégie player_client :
  │     yt-dlp -x --audio-format <FORMAT> --audio-quality 0
  │            --embed-metadata --embed-thumbnail
  │            --download-archive <dossier playlist>/.archive.txt
  │            --continue --concurrent-fragments 4 --retries 10 --fragment-retries 10
  │            --socket-timeout 30 --sleep-requests 1 --no-playlist --no-warnings
  │            [--cookies <cookies.txt>] [YT_DLP_EXTRA_ARGS...]
  │            --extractor-args "youtube:player_client=..."
  │            --print after_move:filepath
  │            -o "<dossier>/<artiste> - <titre>.%(ext)s" <youtubeUrl>
  │     succès + fichier trouvé               → Completed
  ├─ toutes les stratégies KO                  → fallback ytdl-core + ffmpeg (extraits audio)
  └─ échec total                               → Error (message yt-dlp tronqué en DB + WS)
```
