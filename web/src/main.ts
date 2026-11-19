// Fonts are bundled (Latin only), so the app makes no requests to font hosts and works offline.
import '@fontsource/dela-gothic-one/latin-400.css';
import '@fontsource/shantell-sans/latin-400.css';
import '@fontsource/shantell-sans/latin-600.css';
import '@fontsource/shantell-sans/latin-ext-400.css';
import '@fontsource/zen-kaku-gothic-new/latin-500.css';
import '@fontsource/zen-kaku-gothic-new/latin-700.css';
import { Board, BOARD_H, BOARD_W, drawCommand, makeShape, penChunks, type ShapeType } from './board.ts';
import { cleanMessage, Mesh } from './chat.ts';
import { drawShape } from './draw.ts';
import './style.css';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') =>
  Object.assign(document.createElement(tag), { className, textContent: text });
const NAME_KEY = 'inkbubble.name';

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
          const card = el('a', 'room-card');
          card.href = `/r/${id}`;
          card.append(el('span', 'id', id), el('span', 'label', n === '0' ? 'empty, drawing kept' : `${n} here`));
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
  let stopped = false;

  const status = (text: string) => {
    $('status').textContent = text;
    $('status').hidden = !text;
  };
  const send = (msg: string) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  };
  const redraw = () => {
    sctx.clearRect(0, 0, BOARD_W, BOARD_H);
    for (const s of board.shapes.values()) drawShape(sctx, s);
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

  // ---------- Members and Chat ----------
  const renderMembers = () => {
    $('member-count').textContent = String(board.members.size);
    $('members').replaceChildren(
      ...[...board.members].map(([member, memberName]) => {
        const li = el('li', member === board.me ? 'me' : '');
        li.append(el('span', 'face', [...memberName][0].toUpperCase()), el('span', 'who', memberName));
        const link = mesh.state(member);
        if (member === board.me) li.append(el('span', 'tag you', 'you'));
        else if (link === 'connecting') li.append(el('span', 'tag connecting', 'connecting…'));
        else if (link === 'none') {
          const tag = el('span', 'tag none');
          tag.innerHTML = '<svg aria-hidden="true"><use href="#i-nolink"/></svg>'; // static markup only
          tag.append('no direct link');
          li.append(tag);
        }
        return li;
      }),
    );
  };

  const messages = $('messages');
  // `from` is null for your own Messages. Text goes in as text nodes only: Messages come from other browsers.
  const addMessage = (from: string | null, text: string, note = '') => {
    const li = el('li', `msg new ${from === null ? 'mine' : 'theirs'}`);
    if (from !== null) li.append(el('span', 'from', from));
    li.append(el('p', 'bubble', text));
    if (note) li.append(el('span', 'note', note));
    messages.append(li);
    messages.scrollTop = messages.scrollHeight;
  };

  const mesh = new Mesh(
    (to, payload) => send(`SIGNAL ${to} ${payload}`),
    (from, text) => addMessage(board.members.get(from) ?? 'someone who left', text),
    renderMembers,
  );

  const chatInput = $<HTMLInputElement>('message');
  $<HTMLFormElement>('chat').onsubmit = (e) => {
    e.preventDefault();
    const text = cleanMessage(chatInput.value);
    if (!text) return;
    const others = board.members.size - 1;
    const reached = mesh.send(text);
    addMessage(null, text, reached < others ? `reached ${reached} of ${others}` : '');
    chatInput.value = '';
  };

  // ---------- Connection ----------
  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${id}`);
    ws.onopen = () => {
      ws.send(`JOIN ${board.lastId} ${name}`);
      status('');
    };
    ws.onmessage = (e) => {
      let membersChanged = false;
      for (const line of String(e.data).split('\n')) {
        if (line.startsWith('SIGNAL ')) {
          const [, from, ...payload] = line.split(' ');
          mesh.signal(Number(from), payload.join(' '));
          continue;
        }
        const change = line ? board.apply(line) : null;
        if (!change) continue;
        if (change.kind === 'shape') drawShape(sctx, change.shape);
        else if (change.kind === 'redraw') redraw();
        else if (change.kind === 'members') membersChanged = true;
        else if (change.what === 'board') status('The Board is full. Clear it to keep drawing.');
        else {
          stopped = true;
          status(change.what === 'room' ? 'This Room is full (8 Members at most).' : 'The server is full right now.');
        }
      }
      if (membersChanged) {
        mesh.sync(board.me, board.members.keys()); // after the whole batch, so a WELCOME's list arrives complete
        renderMembers();
      }
    };
    ws.onclose = (e) => {
      if (e.code === 1008) {
        stopped = true;
        status('The server refused that display name.');
      }
      if (stopped) return;
      status('Connection lost. Reconnecting…');
      setTimeout(connect, 1000);
    };
  };
  connect();

  // ---------- Drawing ----------
  // Colour: a swatch, or the "any colour" picker, whichever was touched last.
  const chosen: Record<string, string> = { ink: '#111114', fill: '#111114' };
  const fillStyle = () => document.querySelector<HTMLInputElement>('input[name=fill-style]:checked')!.value;
  for (const group of document.querySelectorAll<HTMLFieldSetElement>('[data-color]')) {
    const kind = group.dataset.color!;
    const picker = $<HTMLInputElement>(kind);
    const custom = picker.closest<HTMLElement>('.swatch')!;
    const wantFill = () => {
      if (kind === 'fill' && fillStyle() === '-') group.querySelector<HTMLInputElement>('input[value=solid]')!.checked = true;
    };
    group.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      if (input.name !== kind) return;
      chosen[kind] = input.value;
      custom.classList.remove('picked');
      wantFill(); // picking a fill colour means you want a fill
    });
    picker.addEventListener('input', () => {
      chosen[kind] = picker.value;
      custom.style.setProperty('--c', picker.value);
      custom.classList.add('picked');
      for (const radio of group.querySelectorAll<HTMLInputElement>(`input[name=${kind}]`)) radio.checked = false;
      wantFill();
    });
  }
  const tool = () => document.querySelector<HTMLInputElement>('input[name=tool]:checked')!.value as ShapeType;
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
    if (e.button !== 0) return;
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
      for (const chunk of penChunks(points)) send(drawCommand(current(chunk)));
    } else if (x !== points[0] || y !== points[1]) {
      send(drawCommand(current([points[0], points[1], x, y])));
    }
    endPreview(); // the real Shape arrives from the server, the same way it reaches everyone
  };
  preview.onpointercancel = endPreview;

  // ---------- Undo and Clear ----------
  const confirmBox = $('confirm-clear');
  $('undo').onclick = () => send('UNDO');
  $('clear').onclick = () => {
    const r = $('clear').getBoundingClientRect();
    confirmBox.hidden = !confirmBox.hidden;
    confirmBox.style.top = `${r.bottom + 16}px`;
    confirmBox.style.right = `${Math.max(8, innerWidth - r.right - 24)}px`;
    if (!confirmBox.hidden) $('clear-no').focus();
  };
  $('clear-no').onclick = () => {
    confirmBox.hidden = true;
    $('clear').focus();
  };
  $('clear-yes').onclick = () => {
    send('CLEAR');
    confirmBox.hidden = true;
  };
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') confirmBox.hidden = true;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      send('UNDO');
    }
  });
}
