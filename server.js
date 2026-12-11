const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX = 4;
const ICONS = ['🦊', '🐙', '🐸', '🦄', '🐼', '🐯', '🦉', '🐳', '🦖', '🐝', '🐧', '🦋'];
const COLORS = ['#ff8fab', '#ffd166', '#4fd1c5', '#a78bfa'];
const LOBBY_NAMES = ['Sunset', 'Lagoon', 'Meadow', 'Ember', 'Glacier', 'Orchid'];

const rooms = LOBBY_NAMES.map((name, i) => ({
  id: i, name, players: [], phase: 'lobby', round: 0, words: {}, next: new Set(),
}));

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') { res.end('ok'); return; }
  fs.readFile(path.join(__dirname, 'public', 'index.html'), (err, data) => {
    if (err) { res.writeHead(500); res.end('Server error'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

function broadcastLobbies() {
  const list = rooms.map(r => ({ id: r.id, name: r.name, count: r.players.length, phase: r.phase }));
  for (const ws of wss.clients) send(ws, { t: 'lobbies', lobbies: list });
}

function broadcastRoom(room, note) {
  for (const p of room.players) {
    send(p.ws, {
      t: 'room',
      lobby: room.name,
      you: p.id,
      phase: room.phase,
      round: room.round,
      note: note || null,
      players: room.players.map(q => ({
        id: q.id, name: q.name, icon: q.icon, color: q.color,
        done: q.id in room.words, next: room.next.has(q.id),
      })),
      words: room.phase === 'reveal' ? room.words : null,
    });
  }
  broadcastLobbies();
}

function startRound(room) {
  room.phase = 'word';
  room.round += 1;
  room.words = {};
  room.next.clear();
}

function resetToLobby(room) {
  room.phase = 'lobby';
  room.round = 0;
  room.words = {};
  room.next.clear();
}

function removePlayer(ws) {
  const room = rooms[ws.roomId];
  if (!room) return;
  room.players = room.players.filter(p => p.ws !== ws);
  ws.roomId = undefined;
  ws.pid = undefined;
  let note = null;
  if (room.phase !== 'lobby') { resetToLobby(room); note = 'A player left, so the game went back to the lobby.'; }
  broadcastRoom(room, note);
}

let nextId = 1;

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  broadcastLobbies();

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const room = rooms[ws.roomId];

    if (m.t === 'join') {
      if (room) return;
      const target = rooms[m.lobby];
      const name = String(m.name || '').trim().slice(0, 16);
      if (!target || !name) return send(ws, { t: 'error', msg: 'Pick a username and a lobby.' });
      if (target.players.length >= MAX || target.phase !== 'lobby') return send(ws, { t: 'error', msg: 'That lobby is full.' });
      if (target.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return send(ws, { t: 'error', msg: 'That username is taken in this lobby.' });
      const usedIcons = target.players.map(p => p.icon);
      const usedColors = target.players.map(p => p.color);
      const icon = ICONS.filter(i => !usedIcons.includes(i)).sort(() => Math.random() - 0.5)[0];
      const color = COLORS.find(c => !usedColors.includes(c));
      const player = { id: nextId++, name, icon, color, ws };
      ws.roomId = target.id;
      ws.pid = player.id;
      target.players.push(player);
      broadcastRoom(target);
      return;
    }

    if (!room) return;

    if (m.t === 'leave') { removePlayer(ws); send(ws, { t: 'left' }); return; }

    if (m.t === 'start' && room.phase === 'lobby' && room.players.length === MAX) {
      room.round = 0; startRound(room); broadcastRoom(room);
    } else if (m.t === 'word' && room.phase === 'word' && !(ws.pid in room.words)) {
      const text = String(m.text || '').trim().slice(0, 30);
      if (!text) return;
      room.words[ws.pid] = text;
      if (Object.keys(room.words).length === room.players.length) room.phase = 'reveal';
      broadcastRoom(room);
    } else if (m.t === 'next' && room.phase === 'reveal') {
      room.next.add(ws.pid);
      if (room.next.size === room.players.length) startRound(room);
      broadcastRoom(room);
    } else if (m.t === 'newgame' && room.phase !== 'lobby') {
      resetToLobby(room); broadcastRoom(room);
    }
  });

  ws.on('close', () => removePlayer(ws));
});

// Drop dead connections (also keeps proxies like Render from timing out idle sockets)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`Same Wave running on http://localhost:${PORT}`));
