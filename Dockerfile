# Tests and builds the web UI, tests and builds the server, then ships both in a slim image.
FROM node:24-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web/ .
RUN npm test && npm run build

FROM debian:trixie-slim AS server
RUN apt-get update && apt-get install -y --no-install-recommends g++ make && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY server/ .
RUN make test inkbubble

FROM debian:trixie-slim
COPY --from=server /src/inkbubble /app/inkbubble
COPY --from=web /web/dist /app/web
EXPOSE 8080
CMD ["/app/inkbubble", "8080", "/app/web"]
