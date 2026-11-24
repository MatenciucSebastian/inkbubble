# Inkbubble

A shared drawing board with a chat beside it, styled like a manga page. Everyone in a Room draws on the same Board and talks in speech bubbles.

![A Room: the Board with screentoned shapes, the member list and the Chat](docs/screenshots/room.png)

A C++ server with a hand-written WebSocket implementation keeps the Board in sync. The Chat goes directly between browsers over WebRTC, and the server relays Messages only between browsers that can't connect.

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

- New room makes a Room at `/r/<id>`, and Invite copies its link. The Lobby lists the open Rooms and how many people are in each. If a Room is full, you're sent back and told why.
- The Board has a pen, line, rectangle, circle and ellipse, in any colour, with solid or screentone fills (dots, hatching). Undo takes back your own last drawing. Clear empties the Board for everyone and shows who did it, and for 10 seconds anyone can bring the Board back.
- The Chat puts speech bubbles beside the Board, sent directly between browsers, with join and leave lines. If two browsers can't connect, their Messages go through the server instead: the member list says "via server" and a note above the Chat explains it.
- A dropped connection resumes by itself and receives only what it missed. Drawing pauses until it's back.

| Lobby | Lobby in dark mode | A Room in dark mode |
| --- | --- | --- |
| ![The Lobby](docs/screenshots/lobby.png) | ![The Lobby in dark mode](docs/screenshots/lobby-dark.png) | ![A Room in dark mode](docs/screenshots/room-dark.png) |

## How it works

```mermaid
flowchart LR
  A["Browser (Ana)"] -- "WebSocket: Board events, SIGNAL, CHAT" --> S["C++ server"]
  B["Browser (Bo)"] -- "WebSocket" --> S
  A <-. "WebRTC data channel: Chat" .-> B
```

### Server: C++17, no libraries ([`server/src`](server/src))

- A single-threaded `poll()` loop serves the web UI over HTTP and runs every Room over WebSockets, all on one port.
- The WebSocket layer (RFC 6455) is written by hand: the upgrade handshake with its own SHA-1 and base64, frame parsing with client masking, fragmented messages, ping/pong and close codes. Every frame from a browser is checked for masking, reserved bits, control-frame rules, size caps and valid UTF-8.
- The Board protocol is plain text lines, documented at the top of [`room.hpp`](server/src/room.hpp). Every Board event gets an id, and a reconnecting browser sends the last id it saw to get only what it missed. The server rebuilds each Shape from the values it parsed, so no Shape a browser sends is passed on as-is.
- An Origin check stops pages on other sites from opening a WebSocket to the server. Web files are read into memory at startup, so a request can't reach any file outside them.

| Limit | Value |
| --- | --- |
| Members per Room | 8 |
| Rooms per server | 32 |
| Board size | 8 MB of Shapes, then Clear to keep drawing |
| An empty Room is kept for | 10 minutes |
| Storage | memory only |

### Chat: WebRTC

Each pair of Members shares one data channel, set up through the server's `SIGNAL` relay. The newer Member makes the offer, so two browsers never offer to each other at once. There are no STUN or TURN servers, so links only work within one machine or one local network ([ADR 0001](docs/adr/0001-cpp-server-browser-clients-run-locally.md)), and even there a browser can fail to find the other's address. For a pair without a link, the sender passes each Message to the server as a `CHAT` line, which the server forwards to that one Member without storing it ([ADR 0002](docs/adr/0002-server-relay-when-no-direct-link.md)).

### Web UI: TypeScript and Vite, no framework ([`web/src`](web/src))

`board.ts` rebuilds the Board from the server's lines, `draw.ts` renders Shapes and screentones on a canvas, `chat.ts` manages the Direct links and `main.ts` runs the pages. Everyone shares one 1600×1000 Board that each screen scales to fit.

## Tests

| Command | What it checks |
| --- | --- |
| `make -C server test` | The WebSocket layer and the Room protocol, under AddressSanitizer and UBSan, plus random bytes fed to the frame parser. Also runs in the Docker build. |
| `npm --prefix web test` | Board state, pen-stroke splitting and the Chat's link and relay logic, with Node's built-in test runner. |
| `node server/tests/e2e.mjs` | A running server, over real sockets: Rooms, Shapes, Undo, SIGNAL and CHAT relay, the 8-Member limit, the handshake, the Origin check and malformed frames. |

## Develop

Start the server with `docker compose up`, then run `npm --prefix web run dev` for a live-reloading UI on <http://localhost:5173> that forwards to the server.

## Background

Inkbubble grew out of two Computer Networks course projects: a whiteboard whose C++ UDP server kept every client's canvas in sync, and a peer-to-peer mesh chat with a C++ TCP registration server. Browsers can't open raw sockets, so the whiteboard moved to WebSockets (its packet-recovery ids now resume dropped connections) and the mesh chat moved to WebRTC (the registration server became the signalling relay). Design decisions are in [`docs/adr`](docs/adr) and the project's vocabulary is in [`docs/glossary.md`](docs/glossary.md).

## License

MIT, see [LICENSE](LICENSE). Fonts: Dela Gothic One, Shantell Sans and Zen Kaku Gothic New, under the SIL Open Font License, bundled through Fontsource.
