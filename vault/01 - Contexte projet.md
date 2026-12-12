---
tags: [contexte, projet]
---
# 01 - Contexte projet

Retour : [[🏠 Index]]

## C'est quoi

**Spooty** = downloader Spotify *self-hosted*. Tu donnes une URL Spotify (playlist/album/track), il récupère la liste des titres via Spotify, retrouve chaque titre sur YouTube, et télécharge l'audio en mp3 sur le serveur. Le navigateur sert ensuite ces fichiers.

> ⚠️ Licence du projet MIT, mais télécharger de la musique protégée reste sous la responsabilité de l'utilisateur (voir README).

- Repo actif : `yanders007/spooty` (fork du projet original `Raiper34/spooty`)
- Origine : projet de Raiper34, repris/amélioré sur ce fork (commits "perf", "render", "yt-dlp bypass bot wall"...)

## Stack

| Couche | Techno |
|---|---|
| Backend | NestJS 10 (TypeScript), TypeORM + **SQLite**, BullMQ + **Redis**, Socket.IO |
| Frontend | Angular 19 (standalone components), Elf (@ngneat) pour le state, Bulma CSS |
| Téléchargement | **yt-dlp** (processus externe, comme Seal) + ffmpeg ; fallback `@distube/ytdl-core` + fluent-ffmpeg |
| Recherche YouTube | `yt-search` (scraping) |
| Métadonnées Spotify | `spotify-url-info` (page embed Spotify) — limité ! voir [[03 - Bugs connus et état]] |
| Déploiement | Docker (multi-stage, Node 20 Alpine), Render (`render.yaml`), docker-compose (+ redis séparé) |

## Versions Node — ⚠️ source de bugs

- `.nvmrc` du repo : **18.19.1** (obsolète)
- Dockerfile : **Node 20** Alpine
- Poste dev Windows de l'utilisateur : Node 24 → `sqlite3@5.1.7` n'a pas de binaire précompilé pour Node 24 et tente une compilation source interminable. **Utiliser Node 20 pour dev/build** (portable ou nvm). Voir [[05 - Décisions ADR]].

## Commandes

```bash
# racine (workspaces npm : src/backend + src/frontend)
npm install            # installe backend + frontend
npm run build          # build backend (dist/backend) puis frontend (dist/frontend/browser)
npm run start          # prod : node ../../dist/backend/main (depuis src/backend)
npm run start:be       # nest start --watch (backend seul)
npm run start:fe       # ng serve --proxy-config (frontend seul, proxy /api + socket vers :3000)

# backend seul
npm run build -w backend
npm run lint   -w backend
npm test       -w backend   # jest
```

⚠️ `npm start` racine lance `start:prod -w backend` = `node ../../dist/backend/main.js` → **il faut avoir build avant**, et Redis doit tourner (BullMQ). Sans `.env`, le backend doit utiliser les valeurs par défaut (corrigé, voir journal).

## Variables d'environnement (backend)

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | 3000 | Port HTTP (Render impose le sien, ex. 10000) |
| `DB_PATH` | `./config/db.sqlite` | SQLite, **relatif à la racine backend** (`dist/backend/` en prod, `src/backend/` en dev) |
| `FE_PATH` | `../frontend/browser` | Dossier build Angular servi en statique |
| `DOWNLOADS_PATH` | `./downloads` | Dossier des mp3, relatif racine backend |
| `FORMAT` | `mp3` | Format audio de sortie (ffmpeg/yt-dlp) |
| `REDIS_HOST` / `REDIS_PORT` | `localhost` / `6379` | Redis pour BullMQ |
| `REDIS_RUN` | `false` (dev) / `true` (Docker) | Démarre un `redis-server` embarqué au boot (Docker uniquement en pratique) |
| `YOUTUBE_COOKIES`, `YOUTUBE_COOKIES_BASE64`, `COOKIES_PATH` | — | Cookies YouTube Netscape/JSON/base64 pour contourner le mur "Sign in to confirm you're not a bot" |
| `YT_DLP_PATH` | `yt-dlp` | Binaire yt-dlp personnalisé |
| `SEARCH_CONCURRENCY` / `DOWNLOAD_CONCURRENCY` | 2 / 1 | Concurrence BullMQ (voir [[04 - Pipeline téléchargement — inspiré Seal]]) |
| `YTDLP_TIMEOUT_MS` | 240000 | Timeout par tentative yt-dlp |

Fichiers : `src/backend/.env.default` (dev), `src/backend/.env.docker` (copié en `/spooty/.env` dans l'image), vrais `.env` gitignorés.

## Prérequis système (hors npm)

- **yt-dlp** + **ffmpeg** sur le PATH — indispensable pour télécharger. Absents sur le poste Windows de l'utilisateur au moment de l'analyse (2026-12-11) → repli ytdl-core cassé par le bot-wall YouTube.
- **Redis** (ou Docker) pour les files BullMQ.
- Docker : image `Dockerfile` installe ffmpeg + redis + yt-dlp récent.

## Déploiement

- **Render** : blueprint `render.yaml` (service web Docker, health `/api`, plan free ⚠️ disque éphémère → downloads/db perdus aux redéploiements).
- **Docker Compose** : app + service `redis` séparé (`REDIS_RUN=false`, `REDIS_HOST=redis`), volumes `spooty-downloads` → `/spooty/dist/backend/downloads`, `spooty-db` → `/spooty/dist/backend/config`.
- **Docker seul** : `docker run -p 3000:3000 -v <dl>:/spooty/dist/backend/downloads raiper34/spooty` — ⚠️ l'ancien README indiquait `/spooty/backend/downloads` (chemin mort).
