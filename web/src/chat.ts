// The Chat's Direct links: one WebRTC data channel per pair of Members, set up through the server's
// SIGNAL relay. Messages go over the Direct link; only a pair without one falls back to the server's
// CHAT relay (docs/adr/0002).
export type LinkState = 'connecting' | 'open' | 'none';

export const MAX_MESSAGE = 500;
const GIVE_UP_MS = 10_000; // a link still not open by then shows as "no direct link" (it may still open later)

export const cleanMessage = (text: string) => text.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, MAX_MESSAGE);

// "Cy", "Cy and Di", "Cy, Di and Ed".
export const nameList = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

// The note under your own Message when it missed someone; '' when it reached everyone else.
export function missedNote(missed: string[], others: number) {
  if (!missed.length) return '';
  return missed.length === others && others > 1 ? 'Nobody else got this' : `${nameList(missed)} didn’t get this`;
}

// The standing note above the Chat while some Members have no Direct link; '' when everyone is linked.
export function linkNote(unlinked: string[], others: number) {
  if (!unlinked.length) return '';
  return unlinked.length === others && others > 1
    ? 'All your Messages go through the server: your browser couldn’t connect directly to anyone.'
    : `Messages with ${nameList(unlinked)} go through the server: your browsers couldn’t connect directly.`;
}

interface Link {
  pc?: RTCPeerConnection; // missing when this browser has WebRTC turned off
  channel?: RTCDataChannel;
  state: LinkState;
  timer?: ReturnType<typeof setTimeout>;
}

// Resolves once ICE candidates are gathered, so one offer and one answer carry everything (no trickle ICE).
const gathered = (pc: RTCPeerConnection) =>
  new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && resolve());
    setTimeout(resolve, 3000);
  });

export class Mesh {
  links = new Map<number, Link>();
  me = 0;
  sendSignal: (to: number, payload: string) => void;
  relay: (to: number, text: string) => boolean; // false when the server connection is down
  onMessage: (from: number, text: string) => void;
  onChange: () => void;

  constructor(sendSignal: Mesh['sendSignal'], relay: Mesh['relay'], onMessage: Mesh['onMessage'], onChange: Mesh['onChange']) {
    this.sendSignal = sendSignal;
    this.relay = relay;
    this.onMessage = onMessage;
    this.onChange = onChange;
  }

  // A Message from another Member, over their Direct link or the server's relay.
  receive(from: number, data: unknown) {
    const text = typeof data === 'string' ? cleanMessage(data) : '';
    if (text) this.onMessage(from, text);
  }

  state(member: number): LinkState {
    return this.links.get(member)?.state ?? 'none';
  }

  // Matches the links to the Members present: newcomers get a link, leavers lose theirs.
  sync(me: number, members: Iterable<number>) {
    if (me !== this.me) {
      for (const id of [...this.links.keys()]) this.close(id); // a reconnect gave us a new id: we are a newcomer again
      this.me = me;
    }
    const present = new Set(members);
    present.delete(me);
    for (const id of [...this.links.keys()]) if (!present.has(id)) this.close(id);
    for (const id of present) if (!this.links.has(id)) this.open(id);
  }

  // A SIGNAL from another Member: their offer (we answer it) or their answer to ours.
  async signal(from: number, payload: string) {
    const link = this.links.get(from);
    const pc = link?.pc;
    if (!link || !pc) return;
    try {
      const desc = JSON.parse(payload) as RTCSessionDescriptionInit;
      await pc.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        await pc.setLocalDescription(await pc.createAnswer());
        await gathered(pc);
        this.sendSignal(from, JSON.stringify(pc.localDescription));
      }
    } catch {
      this.set(link, 'none'); // malformed, or not what this side expects: show the Member as unreachable
    }
  }

  // Sends over each open Direct link and through the server to everyone else; returns the Members it reached.
  send(text: string): number[] {
    const reached: number[] = [];
    for (const [member, link] of this.links) {
      if (link.channel?.readyState === 'open') {
        link.channel.send(text);
        reached.push(member);
      } else if (this.relay(member, text)) {
        reached.push(member);
      }
    }
    return reached;
  }

  private open(id: number) {
    const link: Link = { state: 'connecting' };
    this.links.set(id, link);
    this.onChange();
    let pc: RTCPeerConnection;
    try {
      pc = link.pc = new RTCPeerConnection(); // no STUN/TURN servers: host candidates only, one machine or one network
    } catch {
      link.state = 'none'; // WebRTC is off in this browser: Messages go through the server's relay
      return;
    }
    link.timer = setTimeout(() => link.state === 'connecting' && this.set(link, 'none'), GIVE_UP_MS);
    const attach = (channel: RTCDataChannel) => {
      link.channel = channel;
      channel.onopen = () => this.set(link, 'open');
      channel.onclose = () => this.set(link, 'none');
      channel.onmessage = (e) => this.receive(id, e.data);
    };
    pc.onconnectionstatechange = () => pc.connectionState === 'failed' && this.set(link, 'none');
    if (this.me > id) {
      // The newer Member (higher id) makes the offer, so two Members never offer to each other at once.
      attach(pc.createDataChannel('chat'));
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => gathered(pc))
        .then(() => this.sendSignal(id, JSON.stringify(pc.localDescription)))
        .catch(() => this.set(link, 'none'));
    } else {
      pc.ondatachannel = (e) => attach(e.channel);
    }
  }

  private close(id: number) {
    const link = this.links.get(id)!;
    clearTimeout(link.timer);
    link.pc?.close();
    this.links.delete(id);
    this.onChange();
  }

  private set(link: Link, state: LinkState) {
    if (link.state === state) return;
    link.state = state;
    this.onChange();
  }
}
