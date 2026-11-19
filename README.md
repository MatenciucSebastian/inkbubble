# Inkbubble

A shared drawing board with a chat beside it, styled like a manga page. Everyone in a Room draws on the same Board and talks in speech bubbles.

![A Room: the Board with screentoned shapes, the member list and the Chat](docs/screenshots/room.png)

Under the hood it is built close to the wire: a C++ server with a hand-written WebSocket implementation keeps the Board in sync, and the Chat goes straight between browsers over WebRTC, so Messages never touch the server.

## Run it

You need Docker.

```sh
docker compose up
```

Open <http://localhost:8080>, press **New room** and share the link. Other devices on the same network can join at `http://<this computer's IP>:8080`.

Without Docker, on Linux (needs g++ and Node 22+):

```sh
make -C server
npm --prefix web ci && npm --prefix web run build
./server/inkbubble 8080 web/dist
```

Native Windows is not supported, because the server uses POSIX sockets; use Docker or WSL.

## What it does

- **Rooms by link.** New room makes `/r/<id>` and Invite copies its link; the Lobby lists the open Rooms and how many people are in each. A full Room sends you back with the reason instead of letting you in.
- **The Board.** Pen, line, rectangle, circle and ellipse, in any colour, with solid or screentone fills (dots, hatching). Undo takes back your own last drawing. Clear empties the Board for everyone, says who did it, and anyone can bring it back for 10 seconds.
- **The Chat.** Speech bubbles beside the Board, sent directly between browsers, with join and leave lines. If two browsers can't connect, the member list says "no direct link", a note above the Chat explains it, and your Message says who didn't get it.
- **Reconnects.** A dropped connection resumes by itself and receives only what it missed; drawing pauses until it's back.

| Lobby | A Room in dark mode |
| --- | --- |
| ![The Lobby](docs/screenshots/lobby.png) | ![A Room in dark mode](docs/screenshots/room-dark.png) |

## How it works

```mermaid
flowchart LR
  A["Browser (Ana)"] -- "WebSocket: Board events, SIGNAL" --> S["C++ server"]
  B["Browser (Bo)"] -- "WebSocket" --> S
  A <-. "WebRTC data channel: Chat" .-> B
```

### Server: C++17, no libraries ([`server/src`](server/src))

- **One port, one loop.** A single-threaded `poll()` loop serves the web UI over HTTP and runs every Room over WebSockets.
- **WebSockets by hand (RFC 6455).** The upgrade handshake (with its own SHA-1 and base64), frame parsing with client masking, fragmented messages, ping/pong and close codes. Every frame from a browser is checked: masking, reserved bits, control-frame rules, size caps and UTF-8.
- **The Board protocol** is plain text lines, documented at the top of [`room.hpp`](server/src/room.hpp). Every Board event gets an id, and a reconnecting browser sends the last id it saw to get only what it missed. The server rebuilds each Shape from the values it parsed, so nothing a browser sends is passed on as-is.
- **Safe defaults.** Pages from other sites can't open a WebSocket to the server (Origin check), and web files are read into memory at startup, so a request can't reach anything outside them.

| Limit | Value |
| --- | --- |
| Members per Room | 8 |
| Rooms per server | 32 |
| Board size | 8 MB of Shapes, then Clear to keep drawing |
| An empty Room is kept for | 10 minutes |
| Storage | memory only |

### Chat: WebRTC

Each pair of Members shares one data channel. The server only relays the connection setup (`SIGNAL` lines) and never sees a Message; the newer Member makes the offer, so two browsers never offer to each other at once. There are no STUN or TURN servers, so links work on one machine or one local network ([ADR 0001](docs/adr/0001-cpp-server-browser-clients-run-locally.md)).

### Web UI: TypeScript and Vite, no framework ([`web/src`](web/src))

`board.ts` rebuilds the Board from the server's lines, `draw.ts` renders Shapes and screentones on a canvas, `chat.ts` manages the Direct links and `main.ts` runs the pages. Everyone shares one 1600×1000 Board that each screen scales to fit.

## Tests

| Command | What it checks |
| --- | --- |
| `make -C server test` | The WebSocket layer and the Room protocol, under AddressSanitizer and UBSan, plus random bytes fed to the frame parser. Also runs in the Docker build. |
| `npm --prefix web test` | Board state, pen-stroke splitting and the Chat's link logic, with Node's built-in test runner. |
| `node server/tests/e2e.mjs` | A running server, over real sockets: Rooms, Shapes, Undo, SIGNAL relay, the 8-Member limit, the handshake, the Origin check and malformed frames. |

## Develop

Start the server with `docker compose up`, then run `npm --prefix web run dev` for a live-reloading UI on <http://localhost:5173> that forwards to the server.

## Background

Inkbubble grew out of two Computer Networks course projects: a whiteboard whose C++ UDP server kept every client's canvas in sync, and a peer-to-peer mesh chat with a C++ TCP registration server. Browsers can't open raw sockets, so the whiteboard moved to WebSockets (its packet-recovery ids now resume dropped connections) and the mesh chat moved to WebRTC (the registration server became the signalling relay). Design decisions are in [`docs/adr`](docs/adr) and the project's vocabulary is in [`GLOSSARY.md`](GLOSSARY.md).

## License

MIT, see [LICENSE](LICENSE). Fonts: Dela Gothic One, Shantell Sans and Zen Kaku Gothic New, under the SIL Open Font License, bundled through Fontsource.
