# Inkbubble

A shared drawing board with a chat beside it. People join a Room together, draw on the same Board and talk in the same Chat.

## Language

**Room**:
The shared space people join, reached by its own link. Each Room has exactly one Board and one Chat, and joining the Room means joining both. One running Inkbubble hosts several Rooms.
_Avoid_: session, channel, server

**Lobby**:
The landing page that lists the open Rooms with how many Members each has, and offers a new Room.
_Avoid_: home, room list, dashboard

**Member**:
A person currently in a Room, known only by their Display name. There are no accounts.
_Avoid_: user, client, peer, participant

**Display name**:
The name a Member types when joining a Room. It's how others see them in the Chat and the member list.
_Avoid_: username, nickname, handle

**Board**:
The Room's shared drawing surface. Every Member sees the same Shapes in the same order.
_Avoid_: canvas, whiteboard

**Shape**:
One drawn item on the Board.
_Avoid_: object, element, drawing

**Screentone**:
A manga-style printed pattern (dots or hatching) that fills a Shape, as an alternative to a solid fill.
_Avoid_: texture, pattern fill

**Clear**:
Removing every Shape from the Board, for everyone in the Room at once.
_Avoid_: reset, wipe

**Chat**:
The Room's running text conversation, shown beside the Board.
_Avoid_: messenger, channel

**Message**:
One piece of text a Member sends to the Chat. It reaches the Members who were in the Room when it was sent: over a Direct link where there is one, otherwise through the server.
_Avoid_: post, chat (for a single message)

**Direct link**:
A connection straight between two Members' browsers that carries their Messages. Without one, the server relays their Messages instead.
_Avoid_: peer connection, P2P link
