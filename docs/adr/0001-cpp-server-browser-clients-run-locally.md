# C++ server, browser clients, run locally

Inkbubble grew out of two C++ socket course projects: a whiteboard where the server holds the shared canvas, and a peer-to-peer mesh chat with a C++ registration server. We kept that shape instead of moving to a managed platform (Cloudflare Durable Objects was the alternative we considered):
- **The server stays in C++.** It speaks WebSockets, since browsers can't open raw sockets.
- **The Board goes through the server.**
- **The Chat goes directly between browsers over WebRTC.** The server only introduces Members to each other.
- **Nothing is hosted.** The repo holds only the source, and anyone runs it on their own machine with one command.

## Consequences

- No live demo link. The portfolio shows the project through the README, screenshots and the source.
- No Chat history for late joiners: the server never stores a Message.
- A direct connection between two browsers can fail on some networks. A demo on one machine or one home network is the target. When it fails, the server relays that pair's Messages ([ADR 0002](0002-server-relay-when-no-direct-link.md)).
