# ============================================
# Stage 1: Build
# ============================================
FROM node:20-alpine AS builder
WORKDIR /spooty

# sqlite3 (musl) peut nécessiter une compilation native selon la version
RUN apk add --no-cache python3 make g++

# Copy package files first for better layer caching
COPY package.json package-lock.json ./
COPY src/backend/package.json ./src/backend/
COPY src/frontend/package.json ./src/frontend/

RUN npm ci

# Copy source code
COPY . .
RUN npm run build

# ============================================
# Stage 2: Production
# ============================================
FROM node:20-alpine
WORKDIR /spooty

# Install runtime dependencies: ffmpeg, redis, python3, curl, ca-certificates and latest yt-dlp
# deno (build musl officiel) = runtime JS du solver EJS de yt-dlp 2026.x (bug Y10 Render).
# python3 sert à dézipper deno sans ajouter unzip à l'image.
RUN apk add --no-cache ffmpeg redis curl python3 ca-certificates \
    && curl -sSL https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-musl.zip -o /tmp/deno.zip \
    && python3 -m zipfile -e /tmp/deno.zip /tmp/deno-extract \
    && cp /tmp/deno-extract/deno /usr/local/bin/deno && chmod a+rx /usr/local/bin/deno && rm -rf /tmp/deno.zip /tmp/deno-extract \
    && deno --version \
    && (curl -sSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod a+rx /usr/local/bin/yt-dlp || apk add --no-cache yt-dlp) \
    && yt-dlp --version \
    && addgroup -S spooty && adduser -S spooty -G spooty

# Copy built app and dependencies
COPY --from=builder /spooty/dist ./dist
COPY --from=builder /spooty/package.json ./package.json
COPY --from=builder /spooty/package-lock.json ./package-lock.json
COPY --from=builder /spooty/src/backend/package.json ./src/backend/
COPY --from=builder /spooty/src/frontend/package.json ./src/frontend/

# Install production deps only
RUN npm ci --omit=dev && rm -rf package.json package-lock.json src

# Copy env config
COPY --from=builder /spooty/src/backend/.env.docker ./.env

# Create data directories
RUN mkdir -p /spooty/dist/backend/downloads /spooty/dist/backend/config \
    && chown -R spooty:spooty /spooty

# Switch to non-root user
USER spooty

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -f http://localhost:${PORT:-3000}/api || exit 1

CMD ["node", "dist/backend/main.js"]
