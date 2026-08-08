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

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt \
    && pip install --no-cache-dir -U yt-dlp

COPY backend /app/backend
COPY frontend /app/frontend

WORKDIR /app/backend
EXPOSE 8009

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl --connect-timeout 1 --max-time 3 -fsS http://127.0.0.1:8009/health || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8009"]
