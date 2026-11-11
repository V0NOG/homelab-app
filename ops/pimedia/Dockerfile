FROM node:22-trixie-slim AS youtube-runtime
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_USER_DATA_DIR=/home/von/homelab-app/user_data \
    MUSICREQ_BASE_DIR=/home/von/music-requests \
    MUSICREQ_YTDLP=/usr/local/bin/yt-dlp \
    MUSICREQ_BEETS=/usr/bin/beet \
    MUSIC_BEET_BIN=/usr/bin/beet \
    ENABLE_DOCS=false

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        ffmpeg \
        beets \
        python3-requests \
        transmission-cli \
    && rm -rf /var/lib/apt/lists/*

COPY --from=youtube-runtime /usr/local/bin/node /usr/local/bin/node

COPY backend/requirements.txt backend/constraints.txt /app/backend/
# yt-dlp stays unpinned on purpose: YouTube breaks old releases within weeks.
RUN pip install --no-cache-dir -r /app/backend/requirements.txt -c /app/backend/constraints.txt \
    && pip install --no-cache-dir -U 'yt-dlp[default]'

# Run as an unprivileged user by default; compose files pick the UID that owns
# the media (user: PUID:PGID). /home/von stays writable for any UID so yt-dlp
# and beets caches work whichever one is used.
RUN useradd --uid 1000 --create-home --home-dir /home/von von \
    && chmod 1777 /home/von

COPY backend /app/backend
COPY frontend /app/frontend
# The installer ships inside the image, so a new user needs nothing but Docker:
#   docker run --rm ghcr.io/v0nog/pimedia installer | tar -xz -C ~/pimedia-installer
COPY ops/install/install.sh ops/install/docker-compose.yml ops/install/README.md /app/ops/install/
RUN printf '#!/bin/sh\nexec tar -C /app/ops/install -czf - install.sh docker-compose.yml README.md\n' > /usr/local/bin/installer \
    && chmod 755 /usr/local/bin/installer /app/ops/install/install.sh

WORKDIR /app/backend
EXPOSE 8009
USER 1000:1000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl --connect-timeout 1 --max-time 3 -fsS http://127.0.0.1:8009/health || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8009"]
