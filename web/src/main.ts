import { Board, BOARD_H, BOARD_W, drawCommand, makeShape, penChunks, type ShapeType } from './board.ts';
import { cleanMessage, Mesh } from './chat.ts';
import { drawShape } from './draw.ts';
import './style.css';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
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
          const li = document.createElement('li');
          const a = document.createElement('a');
          a.href = `/r/${id}`;
          a.textContent = id;
          li.append(a, ` (${n} here)`);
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
  const form = $<HTMLFormElement>('join');
  const input = $<HTMLInputElement>('name');
  $('join-room').textContent = id;
  form.hidden = false;
  try {
    input.value = localStorage.getItem(NAME_KEY) ?? '';
  } catch {}
  input.focus();
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.replace(/[\x00-\x1f\x7f]/g, '').trim(); // the server refuses control characters
    if (!name) return;
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {}
    form.hidden = true;
    enterRoom(id, name);
  };
}

function enterRoom(id: string, name: string) {
  $('room').hidden = false;
  const board = new Board();
  const shapes = $<HTMLCanvasElement>('shapes');
  const preview = $<HTMLCanvasElement>('preview');
  const sctx = shapes.getContext('2d')!;
  const pctx = preview.getContext('2d')!;
  const ink = $<HTMLInputElement>('ink');
  const fill = $<HTMLInputElement>('fill');
  const fillStyle = $<HTMLSelectElement>('fill-style');
  const status = (text: string) => ($('status').textContent = text);
  let ws: WebSocket;
  let stopped = false;

  const redraw = () => {
    sctx.clearRect(0, 0, BOARD_W, BOARD_H);
    for (const s of board.shapes.values()) drawShape(sctx, s);
  };

  // The largest BOARD_W x BOARD_H box that fits, backed at device resolution.
  new ResizeObserver(() => {
    const box = $('board').getBoundingClientRect();
    const scale = Math.min(box.width / BOARD_W, box.height / BOARD_H);
    for (const [canvas, ctx] of [[shapes, sctx], [preview, pctx]] as const) {
      canvas.style.width = `${BOARD_W * scale}px`;
      canvas.style.height = `${BOARD_H * scale}px`;
      canvas.width = Math.round(BOARD_W * scale * devicePixelRatio);
      canvas.height = Math.round(BOARD_H * scale * devicePixelRatio);
      ctx.setTransform(canvas.width / BOARD_W, 0, 0, canvas.height / BOARD_H, 0, 0);
    }
    redraw();
  }).observe($('board'));

  const send = (msg: string) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  };

  const LINK_LABELS = { open: '', connecting: ' (connecting…)', none: ' (no direct link)' };
  const renderMembers = () =>
    $('members').replaceChildren(
      ...[...board.members].map(([member, memberName]) => {
        const li = document.createElement('li');
        li.textContent = memberName + (member === board.me ? ' (you)' : LINK_LABELS[mesh.state(member)]);
        return li;
      }),
    );

  const messages = $('messages');
  const addMessage = (who: string, text: string, note = '') => {
    const li = document.createElement('li');
    const author = document.createElement('b');
    author.textContent = `${who}: `;
    li.append(author, text); // text nodes only: Messages come from other browsers
    if (note) li.append(Object.assign(document.createElement('small'), { textContent: ` (${note})` }));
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
    addMessage(`${name} (you)`, text, reached < others ? `reached ${reached} of ${others}` : '');
    chatInput.value = '';
  };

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

  const tool = () => document.querySelector<HTMLInputElement>('input[name=tool]:checked')!.value as ShapeType;
  const current = (points: number[]) =>
    makeShape(tool(), ink.value, fillStyle.value === '-' ? '-' : `${fillStyle.value}:${fill.value}`, points);
  const toBoard = (e: PointerEvent) => {
    const r = preview.getBoundingClientRect();
    const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
    return [clamp(((e.clientX - r.left) / r.width) * BOARD_W, BOARD_W), clamp(((e.clientY - r.top) / r.height) * BOARD_H, BOARD_H)];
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

  for (const swatch of document.querySelectorAll<HTMLButtonElement>('[data-swatch]')) {
    swatch.onclick = () => {
      $<HTMLInputElement>(swatch.dataset.for!).value = swatch.dataset.swatch!;
      if (swatch.dataset.for === 'fill') fill.dispatchEvent(new Event('input'));
    };
  }
  fill.oninput = () => {
    if (fillStyle.value === '-') fillStyle.value = 'solid'; // picking a fill colour means you want a fill
  };
  $('undo').onclick = () => send('UNDO');
  $('clear').onclick = () => {
    if (confirm('Clear the Board for everyone in this Room?')) send('CLEAR');
  };
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      send('UNDO');
    }
  });
}
