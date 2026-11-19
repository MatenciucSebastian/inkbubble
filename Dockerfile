# Builds and unit-tests the server, then ships the binary alone in a slim image.
FROM debian:trixie-slim AS server
RUN apt-get update && apt-get install -y --no-install-recommends g++ make && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY server/ .
RUN make test inkbubble

FROM debian:trixie-slim
COPY --from=server /src/inkbubble /app/inkbubble
EXPOSE 8080
CMD ["/app/inkbubble", "8080", "/app/web"]
