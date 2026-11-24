# Relay Messages through the server when there's no Direct link

ADR 0001 sent every Message over a Direct link, so two Members whose browsers couldn't connect simply couldn't chat. In practice it happened even between two Firefox tabs on one Windows machine. The likely cause: browsers hide a computer's local address behind a random `.local` name, and without a STUN server the other browser has to look that name up on the network, a lookup that VPN, Docker or WSL network adapters can break.

So Messages still go over a Direct link when there is one, and otherwise the browser sends them to the server as `CHAT <member> <text>`, which passes them on to that one Member. We considered two alternatives:
- **A public STUN server.** It only helps on some networks, and it sends every visitor's IP address to a third party.
- **Relaying every Message.** It would drop WebRTC, and with it the peer-to-peer part of the project.

## Consequences

- A Message reaches everyone in the Room while the sender's server connection is up. The "didn't get this" note now only appears when that connection is down.
- Messages between Members without a Direct link pass through the server. The server forwards them without reading or storing them, so there's still no Chat history. The member list shows those Members as "via server", and a note above the Chat says so.
