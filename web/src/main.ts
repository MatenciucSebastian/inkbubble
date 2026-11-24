// Fonts are bundled (Latin only), so the app makes no requests to font hosts and works offline.
import '@fontsource/dela-gothic-one/latin-400.css';
import '@fontsource/shantell-sans/latin-400.css';
import '@fontsource/shantell-sans/latin-600.css';
import '@fontsource/shantell-sans/latin-ext-400.css';
import '@fontsource/zen-kaku-gothic-new/latin-500.css';
import '@fontsource/zen-kaku-gothic-new/latin-700.css';
import { Board, BOARD_H, BOARD_W, drawCommand, makeShape, penChunks, type ShapeType } from './board.ts';
import { cleanMessage, linkNote, Mesh, missedNote } from './chat.ts';
import { drawShape } from './draw.ts';
import './style.css';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });
const NAME_KEY = 'inkbubble.name';
const ROOM_LIMIT = 8; // the server's Room::MAX_MEMBERS
const TOOL_NAMES: Record<ShapeType, string> = { pen: 'Pen', line: 'Line', rectangle: 'Rectangle', circle: 'Circle', ellipse: 'Ellipse' };
// Why the server turned you away, shown on the join screen (the Room reloads there with ?error=<key>).
const JOIN_ERRORS: Record<string, string> = {
  full: `That Room is full: ${ROOM_LIMIT} people are already drawing in it. Try again in a while, or start your own from the Lobby.`,
  server: 'This server is full right now. Try again in a while.',
  name: 'That name didn’t work. Use 1 to 24 characters, without tabs or line breaks.',
};
const motion = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const roomId = location.pathname.match(/^\/r\/([a-z0-9]{1,16})\/?$/)?.[1];
if (roomId) showJoin(roomId);
else showLobby();

function showLobby() {
  $('lobby').hidden = false;
  $('new-room').onclick = () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    location.href = '/r/' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => chars[n % chars.length]).join('');
  };
  const refresh = async () => {
    try {
      const rooms = (await (await fetch('/rooms')).text()).split('\n').filter(Boolean).map((l) => l.split(' '));
      $('rooms').replaceChildren(
        ...rooms.map(([, id, n]) => {
          const count = Number(n);
          const full = count >= ROOM_LIMIT;
          const card = el(full ? 'div' : 'a', full ? 'room-card full' : 'room-card');
          if (!full) (card as HTMLAnchorElement).href = `/r/${id}`;
          const label = full ? `Full: ${count} of ${ROOM_LIMIT}` : count === 0 ? 'empty, drawing kept' : `${count} here`;
          card.append(el('span', 'id', id), el('span', 'label', label));
          const li = el('li');
          li.append(card);
          return li;
        }),
      );
      $('no-rooms').hidden = rooms.length > 0;
    } catch {
      // server unreachable for a moment: keep the last list
    }
  };
  refresh();
  setInterval(refresh, 5000);
}

function showJoin(id: string) {
  const input = $<HTMLInputElement>('name');
  $('join-view').hidden = false;
  $('join-room').textContent = id;
  const error = JOIN_ERRORS[new URLSearchParams(location.search).get('error') ?? ''];
  if (error) {
    $('join-error').textContent = error;
    $('join-error').hidden = false;
    history.replaceState(null, '', location.pathname); // a refresh starts clean
  }
  try {
    input.value = localStorage.getItem(NAME_KEY) ?? '';
  } catch {}
  input.focus();
  $<HTMLFormElement>('join').onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.replace(/[\x00-\x1f\x7f]/g, '').trim(); // the server refuses control characters
    if (!name) return;
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {}
    $('join-view').hidden = true;
    enterRoom(id, name);
  };
}

function enterRoom(id: string, name: string) {
  $('room').hidden = false;
  $('room-id').textContent = id;
  document.title = `${id} · Inkbubble`;
  const board = new Board();
  const shapes = $<HTMLCanvasElement>('shapes');
  const preview = $<HTMLCanvasElement>('preview');
  const panel = document.querySelector<HTMLElement>('.board-panel')!;
  const sctx = shapes.getContext('2d')!;
  const pctx = preview.getContext('2d')!;
  let ws: WebSocket;
  let live = false; // joined and connected: drawing pauses otherwise, instead of losing Shapes
  let stopped = false;
  let myStrokes: number[] = []; // how many Shapes each of my drawings became, so Undo takes back a whole long stroke

  // ---------- The narration box over the Board ----------
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  const status = (text: string, action?: { label: string; run: () => void }, ms = 0) => {
    clearTimeout(statusTimer);
    $('status-text').textContent = text;
    const button = $<HTMLButtonElement>('status-action');
    button.hidden = !action;
    if (action) {
      button.textContent = action.label;
      button.onclick = () => {
        action.run();
        status('');
      };
    }
    $('status').hidden = !text;
    if (ms) statusTimer = setTimeout(() => status(''), ms);
  };
  const send = (msg: string) => {
    if (ws.readyState !== WebSocket.OPEN) return false;
    ws.send(msg);
    return true;
  };
  const announce = (text: string) => ($('announce').textContent = text);

  const redraw = () => {
    sctx.clearRect(0, 0, BOARD_W, BOARD_H);
    for (const s of board.shapes.values()) drawShape(sctx, s);
    $('board-hint').hidden = board.shapes.size > 0;
  };

  // The panel hugs the largest BOARD_W x BOARD_H box that fits (room above it for the stamp), backed at device resolution.
  new ResizeObserver(() => {
    const box = $('board').getBoundingClientRect();
    const scale = Math.min((box.width - 8) / BOARD_W, (box.height - 22) / BOARD_H);
    if (scale <= 0) return;
    panel.style.width = `${BOARD_W * scale}px`;
    panel.style.height = `${BOARD_H * scale}px`;
    for (const [canvas, ctx] of [[shapes, sctx], [preview, pctx]] as const) {
      canvas.width = Math.round(BOARD_W * scale * devicePixelRatio);
      canvas.height = Math.round(BOARD_H * scale * devicePixelRatio);
      ctx.setTransform(canvas.width / BOARD_W, 0, 0, canvas.height / BOARD_H, 0, 0);
    }
    redraw();
  }).observe($('board'));

  // ---------- Invite ----------
  const link = location.origin + location.pathname;
  $('lan-hint').hidden = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  for (const button of document.querySelectorAll<HTMLButtonElement>('.copy-link')) {
    const label = button.querySelector('span')!;
    const original = label.textContent;
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(link);
        label.textContent = 'Link copied';
        announce('Link copied');
        setTimeout(() => (label.textContent = original), 2000);
      } catch {
        // The clipboard needs a secure page (localhost or https). On a network address, show the link to copy by hand.
        const field = $<HTMLInputElement>('link-field');
        field.value = link;
        field.hidden = false;
        field.select();
      }
    };
  }

  // ---------- Members and Chat ----------
  const LINK_TAGS = { connecting: 'connecting…', none: 'via server' };
  let known = new Map<number, string>(); // Members at the last update, to say who joined or left
  let chatted = false; // a real Message has appeared (not just join and leave lines)
  const others = () => [...board.members.keys()].filter((m) => m !== board.me);
  const nameOf = (member: number) => (member === board.me ? 'You' : (board.members.get(member) ?? 'Someone'));

  const renderChatHelp = () => {
    const alone = board.members.size <= 1;
    $('solo').hidden = !alone || !board.me;
    $('chat-hint').hidden = alone || chatted;
  };
  const renderMembers = () => {
    $('member-count').textContent = String(board.members.size);
    $('members').replaceChildren(
      ...[...board.members].map(([member, memberName]) => {
        const li = el('li', member === board.me ? 'me' : '');
        li.append(el('span', 'face', [...memberName][0].toUpperCase()), el('span', 'who', memberName));
        const state = mesh.state(member);
        if (member === board.me) {
          li.append(el('span', 'tag you', 'you'));
        } else if (state !== 'open') {
          const tag = el('span', `tag ${state}`);
          if (state === 'none') {
            tag.innerHTML = '<svg aria-hidden="true"><use href="#i-nolink"/></svg>'; // static markup only
            tag.title = 'Your browsers couldn’t connect directly, so chat Messages between you go through the server.';
          }
          tag.append(LINK_TAGS[state]);
          li.append(tag);
        }
        return li;
      }),
    );
    const unlinked = others().filter((m) => mesh.state(m) === 'none').map((m) => board.members.get(m)!);
    const note = linkNote(unlinked, others().length);
    $('link-note').hidden = !note;
    $('link-note').querySelector('span')!.textContent = note;
    renderChatHelp();
  };

  // On a phone the Chat sits below the Board: say when a Message arrives out of sight.
  const unread = $<HTMLButtonElement>('unread');
  let chatInView = true;
  new IntersectionObserver(([entry]) => {
    chatInView = entry.isIntersecting;
    if (chatInView) unread.hidden = true;
  }).observe(document.querySelector('.chat-panel')!);
  unread.onclick = () => {
    unread.hidden = true;
    $('message').scrollIntoView({ block: 'center', behavior: motion() });
    $('message').focus({ preventScroll: true });
  };

  const messages = $('messages');
  const addLine = (li: HTMLElement) => {
    messages.append(li);
    messages.scrollTop = messages.scrollHeight;
  };
  // `from` is null for your own Messages. Text goes in as text nodes only: Messages come from other browsers.
  const addMessage = (from: string | null, text: string, note = '') => {
    const li = el('li', `msg new ${from === null ? 'mine' : 'theirs'}`);
    if (from !== null) li.append(el('span', 'from', from));
    li.append(el('p', 'bubble', text));
    if (note) li.append(el('span', 'note', note));
    addLine(li);
    chatted = true;
    renderChatHelp();
    if (from !== null && !chatInView) unread.hidden = false;
  };
  const addSystem = (text: string) => addLine(el('li', 'msg system', text));

  const mesh = new Mesh(
    (to, payload) => send(`SIGNAL ${to} ${payload}`),
    (to, text) => send(`CHAT ${to} ${text}`),
    (from, text) => addMessage(board.members.get(from) ?? 'Someone who left', text),
    renderMembers,
  );

  const chatInput = $<HTMLInputElement>('message');
  $<HTMLFormElement>('chat').onsubmit = (e) => {
    e.preventDefault();
    const text = cleanMessage(chatInput.value);
    if (!text) return;
    const reached = new Set(mesh.send(text));
    const missed = others().filter((m) => !reached.has(m)).map((m) => board.members.get(m)!);
    addMessage(null, text, missedNote(missed, others().length));
    chatInput.value = '';
  };

  // ---------- Drawing ----------
  // Colour: a swatch, or the "any colour" picker, whichever was touched last.
  const chosen = { ink: '#111114', fill: '#111114' };
  const fillGroup = $<HTMLFieldSetElement>('fill-group');
  const fillStyle = () => document.querySelector<HTMLInputElement>('input[name=fill-style]:checked')!.value;
  const tool = () => document.querySelector<HTMLInputElement>('input[name=tool]:checked')!.value as ShapeType;
  // Fill only applies to closed Shapes, and its colours only matter once a fill style is picked.
  const syncTools = () => {
    const open = tool() === 'pen' || tool() === 'line';
    $('tool-legend').textContent = `Tool: ${TOOL_NAMES[tool()]}`;
    fillGroup.disabled = open;
    fillGroup.title = open ? 'Pen and Line draw only an outline' : '';
    $('fill-legend').textContent = open ? 'Fill: shapes only' : 'Fill';
    document.querySelector<HTMLElement>('.fill-colors')!.hidden = fillStyle() === '-';
  };
  $('toolbar').addEventListener('change', syncTools);
  syncTools();
  for (const group of document.querySelectorAll<HTMLFieldSetElement>('[data-color]')) {
    const kind = group.dataset.color as 'ink' | 'fill';
    const picker = $<HTMLInputElement>(kind);
    const custom = picker.closest<HTMLElement>('.swatch')!;
    group.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      if (input.name !== kind) return;
      chosen[kind] = input.value;
      custom.classList.remove('picked');
    });
    picker.addEventListener('input', () => {
      chosen[kind] = picker.value;
      custom.style.setProperty('--c', picker.value);
      custom.classList.add('picked');
      for (const radio of group.querySelectorAll<HTMLInputElement>(`input[name=${kind}]`)) radio.checked = false;
    });
  }
  const current = (points: number[]) =>
    makeShape(tool(), chosen.ink, fillStyle() === '-' ? '-' : `${fillStyle()}:${chosen.fill}`, points);
  const toBoard = (e: PointerEvent) => {
    const r = preview.getBoundingClientRect();
    const clamp = (v: number) => Math.min(Math.max(v, 0), 1);
    return [clamp((e.clientX - r.left) / r.width) * BOARD_W, clamp((e.clientY - r.top) / r.height) * BOARD_H];
  };

  let points: number[] = []; // the Shape being dragged out; empty when not drawing
  const endPreview = () => {
    points = [];
    pctx.clearRect(0, 0, BOARD_W, BOARD_H);
  };
  preview.onpointerdown = (e) => {
    if (e.button !== 0 || !live) return;
    preview.setPointerCapture(e.pointerId);
    points = toBoard(e);
  };
  preview.onpointermove = (e) => {
    if (!points.length) return;
    const [x, y] = toBoard(e);
    if (tool() !== 'pen') points = [points[0], points[1], x, y];
    else if (Math.hypot(x - points.at(-2)!, y - points.at(-1)!) >= 2) points.push(x, y); // skip jitter
    pctx.clearRect(0, 0, BOARD_W, BOARD_H);
    if (points.length >= 4) drawShape(pctx, current(points), tool() !== 'pen');
  };
  preview.onpointerup = (e) => {
    if (!points.length) return;
    const [x, y] = toBoard(e);
    if (tool() === 'pen') {
      points.push(x, y); // a tap still makes a 2-point stroke: a dot
      const chunks = penChunks(points);
      for (const chunk of chunks) send(drawCommand(current(chunk)));
      myStrokes.push(chunks.length);
    } else if (x !== points[0] || y !== points[1]) {
      send(drawCommand(current([points[0], points[1], x, y])));
      myStrokes.push(1);
    }
    endPreview(); // the real Shape arrives from the server, the same way it reaches everyone
  };
  preview.onpointercancel = endPreview;

  // ---------- Undo and Clear ----------
  const undo = () => send(Array(myStrokes.pop() ?? 1).fill('UNDO').join('\n'));
  const confirmBox = $('confirm-clear');
  const clearButton = $('clear');
  const closeConfirm = (refocus: boolean) => {
    if (confirmBox.hidden) return;
    confirmBox.hidden = true;
    if (refocus) clearButton.focus();
  };
  $('undo').onclick = undo;
  clearButton.onclick = () => {
    if (!confirmBox.hidden) return closeConfirm(false);
    confirmBox.hidden = false;
    // Keep the bubble on screen (it is fixed-position), with its tail pointing at the Clear button.
    const r = clearButton.getBoundingClientRect();
    const w = confirmBox.offsetWidth;
    const left = Math.min(Math.max(8, r.right + 24 - w), innerWidth - w - 8);
    confirmBox.style.left = `${left}px`;
    confirmBox.style.top = `${r.bottom + 16}px`;
    confirmBox.style.setProperty('--tail', `${Math.min(Math.max(16, left + w - (r.left + r.width / 2) - 8), w - 32)}px`);
    $('clear-no').focus();
  };
  $('clear-no').onclick = () => closeConfirm(true);
  $('clear-yes').onclick = () => {
    send('CLEAR');
    closeConfirm(true);
  };
  addEventListener('pointerdown', (e) => {
    const target = e.target as Node;
    if (!confirmBox.contains(target) && !clearButton.contains(target)) closeConfirm(false);
  });
  // Ctrl+Z works anywhere except while typing (radio buttons and colour pickers are not typing).
  const typing = (t: EventTarget | null) =>
    t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !['radio', 'color'].includes(t.type));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeConfirm(true);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing(e.target)) {
      e.preventDefault();
      undo();
    }
  });

  // ---------- Connection ----------
  const turnAway = (reason: string) => {
    stopped = true;
    location.replace(`${location.pathname}?error=${reason}`);
  };
  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${id}`);
    ws.onopen = () => ws.send(`JOIN ${board.lastId} ${name}`);
    ws.onmessage = (e) => {
      let membersChanged = false;
      let welcomed = false;
      for (const line of String(e.data).split('\n')) {
        if (line.startsWith('SIGNAL ') || line.startsWith('CHAT ')) {
          const [command, from, ...payload] = line.split(' ');
          if (command === 'SIGNAL') mesh.signal(Number(from), payload.join(' '));
          else mesh.receive(Number(from), payload.join(' '));
          continue;
        }
        if (line.startsWith('WELCOME ')) welcomed = true;
        const change = line ? board.apply(line) : null;
        if (!change) continue;
        if (change.kind === 'shape') {
          drawShape(sctx, change.shape);
          $('board-hint').hidden = true;
        } else if (change.kind === 'redraw') {
          redraw();
          if (change.clearedBy) {
            myStrokes = [];
            const who = nameOf(change.clearedBy);
            addSystem(`${who} cleared the Board`);
            status(`${who} cleared the Board.`, { label: 'Bring it back', run: () => send('RESTORE') }, 10_000);
          }
        } else if (change.kind === 'restored') {
          status('');
          addSystem(`${nameOf(change.by)} brought the Board back`);
        } else if (change.kind === 'members') {
          membersChanged = true;
        } else if (change.what === 'board') {
          myStrokes.pop(); // that drawing never landed
          status('The Board is full. Clear it to keep drawing.');
        } else {
          turnAway(change.what === 'room' ? 'full' : 'server');
        }
      }
      if (welcomed) {
        live = true;
        myStrokes = [];
        panel.classList.remove('offline');
        status('');
      }
      if (membersChanged) {
        if (!welcomed) {
          for (const [m, n] of board.members) if (!known.has(m)) addSystem(`${n} joined`);
          for (const [m, n] of known) if (!board.members.has(m)) addSystem(`${n} left`);
        }
        known = new Map(board.members);
        mesh.sync(board.me, board.members.keys()); // after the whole batch, so a WELCOME's list arrives complete
        renderMembers();
      }
    };
    ws.onclose = (e) => {
      live = false;
      if (e.code === 1008) return turnAway('name');
      if (stopped) return;
      panel.classList.add('offline');
      endPreview();
      status('Connection lost. Reconnecting… Drawing is paused until it’s back.');
      setTimeout(connect, 1000);
    };
  };
  redraw();
  connect();
}
