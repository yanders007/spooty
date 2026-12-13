[![npm version](https://img.shields.io/docker/pulls/raiper34/spooty)](https://hub.docker.com/r/raiper34/spooty)
[![npm version](https://img.shields.io/docker/image-size/raiper34/spooty)](https://hub.docker.com/r/raiper34/spooty)
[![npm version](https://img.shields.io/docker/stars/raiper34/spooty)](https://hub.docker.com/r/raiper34/spooty)
[![GitHub License](https://img.shields.io/github/license/raiper34/spooty)](https://github.com/Raiper34/spooty)
[![GitHub Repo stars](https://img.shields.io/github/stars/raiper34/spooty)](https://github.com/Raiper34/spooty)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/yanders007/spooty)

![spooty logo](assets/logo.svg)
# Spooty - selfhosted Spotify downloader
Spooty is a self-hosted Spotify downloader.
It allows download track/playlist/album from the Spotify url.
It can also subscribe to a playlist or author page and download new songs upon release.
Spooty basically downloads nothing from Spotify, it only gets information from spotify and then finds relevant and downloadeds music on Youtube. 
The project is based on NestJS and Angular.

> [!IMPORTANT]
> Please do not use this tool for piracy! Download only music you own rights! Use this tool only on your responsibility.

![demo](assets/demo.gif)

### Content
- [🚀 Installation](#-installation)
  - [Docker](#docker)
    - [Docker command](#docker-command)
    - [Docker compose](#docker-compose)
  - [Build from source](#build-from-source)
    - [Process](#requirements)
    - [Requirements](#process)
  - [Environment variables](#environment-variables)
- [⚖️ License](#-license)

## 🚀 Installation
Recommended and the easiest way how to start to use of Spooty is using docker.

### Docker

Just run docker command or use docker compose configuration.
For detailed configuration, see available [environment variables](#environment-variables).

#### Docker command
```shell
docker run -d -p 3000:3000 -v /path/to/downloads:/spooty/dist/backend/downloads raiper34/spooty:latest
```

#### Docker compose
```yaml
services:
  spooty:
    image: raiper34/spooty:latest
    container_name: spooty
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - /path/to/downloads:/spooty/backend/downloads
```

### Build from source

Spooty can be also build from source files on your own.

#### Requirements
- Node **20** LTS (see `.nvmrc`; do not use Node 24 with the current `sqlite3` version — it has no prebuilt binary for it)
- `yt-dlp` and `ffmpeg` on your `PATH` (required to actually download; Docker image already contains them)
- Redis running locally (BullMQ queues). With Docker Compose a separate `redis` service is provided.

> Long playlists: creation is bulk/non-blocking, Spotify pagination goes beyond the first 100 tracks, and each playlist folder keeps a `.ytdlp-archive.txt` (yt-dlp download archive) so a restart/resume does not re-download finished tracks. See `vault/04 - Pipeline téléchargement — inspiré Seal.md`.

#### Process
- install Node 20 using `nvm install` and use that node version `nvm use`
- from project root install all dependencies using `npm install`
- copy `.env.default` as `.env` in `src/backend` folder and modify desired environment properties (see [environment variables](#environment-variables))
- build source files `npm run build`
    - built project will be stored in `dist` folder
- start server `npm run start`

### Environment variables

Some behaviour and settings of Spooty can be configured using environment variables and `.env` file.

 Name           | Default                                     | Description                                                                                                                                                      |
----------------|---------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------|
 DB_PATH        | `./config/db.sqlite` (relative to backend)  | Path where Spooty database will be stored                                                                                                                        |
 FE_PATH        | `../frontend/browser` (relative to backend) | Path to frontend part of application                                                                                                                             |
 DOWNLOADS_PATH | `./downloads` (relative to backend)         | Path where downaloded files will be stored                                                                                                                       |
 FORMAT         | `mp3`                                       | Format of downloaded files (currently fully supported only `mp3` but you can try whatever you want from [ffmpeg](https://ffmpeg.org/ffmpeg-formats.html#Muxers)) |
 PORT           | 3000                                        | Port of Spooty server                                                                                                                                            |
 REDIS_PORT     | 6379                                        | Port of Redis server                                                                                                                                             |
 REDIS_HOST     | localhost                                   | Host of Redis server                                                                                                                                             |
 REDIS_RUN      | false                                       | Whenever Redis server should be started from backend (recommended for Docker environment)                                                                        |

| SEARCH_CONCURRENCY | 2 | Parallel YouTube searches (search queue) |
| DOWNLOAD_CONCURRENCY | 1 | Parallel downloads (keep 1 on small/cloud instances, raise locally) |
| SEARCH_DELAY_MS / DOWNLOAD_DELAY_MS | 300 / 0 | Pacing between jobs (ms) |
| SEARCH_TIMEOUT_MS / YTDLP_TIMEOUT_MS | 30000 / 240000 | Per-search / per-attempt timeouts |
| YT_DLP_PATH / YT_DLP_EXTRA_ARGS | `yt-dlp` / — | yt-dlp binary path / extra yt-dlp arguments (Seal-style custom command) |
| YOUTUBE_COOKIES(_BASE64) / COOKIES_PATH | — | YouTube cookies (Netscape/JSON/base64) for the cloud-IP bot wall — **required on Render/cloud IPs** (export from your browser, `base64 -w0 cookies.txt`) |
| YTDLP_JS_RUNTIME | `deno,node` | JS runtimes for yt-dlp 2026 EJS solver (`none` to disable); Docker image ships deno |
| YTDLP_REMOTE_COMPONENTS | `ejs:github` | yt-dlp remote components (`none` to disable) |
| SEARCH_ENGINE | `yts` | YouTube search engine: `yts` (yt-search) or `ytdlp` (yt-dlp `ytsearch10:`) |
| API_TOKEN | — | Optional shared-token auth for the whole API + WebSocket (healthcheck exempt). Enter it in the UI with the 🔑 button |

# ⚖️ License
[MIT](https://choosealicense.com/licenses/mit/)
