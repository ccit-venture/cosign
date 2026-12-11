# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# 1. Dependensi produksi (tanpa devDependencies)
# ---------------------------------------------------------------------------
FROM oven/bun:1.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ---------------------------------------------------------------------------
# 2. Build CSS — Tailwind butuh devDependency + views/public untuk @source,
#    jadi hasilnya dibangun terpisah lalu cuma style.css yang ikut ke runtime.
# ---------------------------------------------------------------------------
FROM oven/bun:1.4-alpine AS css
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY src/styles ./src/styles
COPY views ./views
COPY public ./public
RUN bunx @tailwindcss/cli -i src/styles/input.css -o /tmp/style.css

# ---------------------------------------------------------------------------
# 3. Runtime
# ---------------------------------------------------------------------------
FROM oven/bun:1.4-alpine AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/app/data/app.db

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock ./
COPY src ./src
COPY views ./views
COPY scripts ./scripts
COPY public ./public
COPY --from=css /tmp/style.css ./public/style.css

# `data/` dan `uploads/` dibuat di image supaya volume bernama mewarisi
# kepemilikan yang benar (aplikasi berjalan sebagai user non-root `bun`).
RUN mkdir -p data uploads && chown -R bun:bun data uploads

USER bun
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health'); process.exit(r.ok ? 0 : 1)"

CMD ["bun", "run", "src/index.ts"]
