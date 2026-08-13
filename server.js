const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const store = require('./store');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// ===================== Auth config =====================
// Set JWT_SECRET in your Koyeb environment variables. Without it, a random
// secret is generated per process start — accounts (and their passwords)
// still persist fine via the data store, but every restart invalidates
// existing login sessions, forcing everyone to log in again.
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn(
    '[warning] JWT_SECRET is not set. Using a random secret for this process only — ' +
    'existing login sessions will NOT survive a restart/redeploy. Set JWT_SECRET in your ' +
    'Koyeb service environment variables for sessions that persist across restarts.'
  );
}
const TOKEN_EXPIRY = '180d';

const AVATAR_COLORS = ['#F08C4B', '#4FB0A5', '#7C83FD', '#E85D75', '#3CA6A6', '#F2B84B', '#8D6AE0', '#4E9BF5', '#F76C5E', '#5CC29E'];
function colorForId(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}
function publicProfile(u) {
  return { id: u.id, username: u.username, name: u.name, avatarColor: u.avatarColor };
}
function issueToken(u) {
  return jwt.sign({ sub: u.id }, JWT_SECRET, { expiresIn: TOKEN_EXPIRY });
}
function validUsername(u) {
  return typeof u === 'string' && /^[a-zA-Z0-9_]{3,20}$/.test(u);
}

app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// ===================== Auth REST endpoints =====================
app.post('/api/signup', async (req, res) => {
  try {
    const { username, password, name } = req.body || {};
    if (!validUsername(username)) {
      return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, underscore.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (store.findUserByUsername(username)) {
      return res.status(409).json({ error: 'That username is taken.' });
    }
    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);
    const displayName = (name && String(name).trim().slice(0, 24)) || username;
    const user = store.createUser({
      id,
      username,
      passwordHash,
      name: displayName,
      avatarColor: colorForId(id),
      createdAt: Date.now(),
    });
    res.json({ token: issueToken(user), user: publicProfile(user) });
  } catch (e) {
    console.error('signup error', e);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const user = username && store.findUserByUsername(username);
    if (!user) return res.status(401).json({ error: 'Incorrect username or password.' });
    const ok = await bcrypt.compare(password || '', user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Incorrect username or password.' });
    res.json({ token: issueToken(user), user: publicProfile(user) });
  } catch (e) {
    console.error('login error', e);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

app.get('/api/me', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token.' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = store.findUserById(payload.sub);
    if (!user) return res.status(401).json({ error: 'Account no longer exists.' });
    res.json({ user: publicProfile(user) });
  } catch (e) {
    res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
});

// ===================== Socket.IO auth =====================
io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  if (!token) return next(new Error('unauthorized'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = store.findUserById(payload.sub);
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    socket.data.name = user.name;
    socket.data.avatarColor = user.avatarColor;
    next();
  } catch (e) {
    next(new Error('unauthorized'));
  }
});

// ===================== In-memory presence + call rooms =====================
// This part deliberately stays in-memory (not persisted) — "who's online
// right now" and "who's in which call" are live facts, not durable data.
// Only accounts and chat history go through store.js.

// userId -> { name, avatarColor, socketIds: Set<string> } — a Set so the
// same account can be online from more than one device (e.g. the Android
// app and a browser tab) at once without one connection evicting the other.
const onlineUsers = new Map();

// roomId -> { members: Map<socketId, { name, userId, avatarColor }>, callType }
const rooms = new Map();
const MAX_ROOM_SIZE = 8;

function publicUser(userId) {
  const u = onlineUsers.get(userId);
  if (!u) return null;
  return { id: userId, name: u.name, avatarColor: u.avatarColor };
}
function emitToUser(userId, event, payload) {
  const u = onlineUsers.get(userId);
  if (!u) return false;
  u.socketIds.forEach((sid) => io.to(sid).emit(event, payload));
  return true;
}

io.on('connection', (socket) => {
  let currentRoom = null;
  const userId = socket.data.userId;

  const firstConnectionForUser = !onlineUsers.has(userId);
  if (firstConnectionForUser) {
    onlineUsers.set(userId, { name: socket.data.name, avatarColor: socket.data.avatarColor, socketIds: new Set() });
  }
  const entry = onlineUsers.get(userId);
  entry.name = socket.data.name; // refresh from DB-backed value in case it changed
  entry.socketIds.add(socket.id);

  const others = [...onlineUsers.keys()].filter((id) => id !== userId).map((id) => publicUser(id));
  socket.emit('online-list', { users: others });
  if (firstConnectionForUser) socket.broadcast.emit('user-online', publicUser(userId));

  socket.on('update-profile', ({ name }) => {
    if (!name || !String(name).trim()) return;
    const trimmed = String(name).trim().slice(0, 24);
    store.updateUserName(userId, trimmed);
    const e = onlineUsers.get(userId);
    if (e) e.name = trimmed;
    socket.broadcast.emit('user-online', publicUser(userId));
  });

  socket.on('chat-message', ({ to, text, system }) => {
    if (!to || !text || !String(text).trim()) return;
    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      from: userId,
      text: String(text).trim().slice(0, 2000),
      ts: Date.now(),
      system: !!system,
    };
    store.appendMessage(userId, to, msg);
    emitToUser(to, 'chat-message', msg);
  });

  socket.on('typing', ({ to, isTyping }) => {
    if (!to) return;
    emitToUser(to, 'typing', { from: userId, isTyping: !!isTyping });
  });

  socket.on('get-history', ({ withId }) => {
    if (!withId) return;
    socket.emit('history', { withId, messages: store.getHistory(userId, withId) });
  });

  socket.on('call-invite', ({ roomId, targetIds, callType }) => {
    if (!roomId || !Array.isArray(targetIds) || targetIds.length === 0) return;
    const unavailable = [];
    targetIds.forEach((tid) => {
      const delivered = emitToUser(tid, 'incoming-call', {
        roomId, callType, from: publicUser(userId), groupSize: targetIds.length,
      });
      if (!delivered) unavailable.push(tid);
    });
    if (unavailable.length > 0) socket.emit('call-unavailable', { targetIds: unavailable });
  });

  socket.on('call-decline', ({ roomId, callerId }) => {
    emitToUser(callerId, 'call-declined', { roomId, by: publicUser(userId) });
  });

  socket.on('cancel-call', ({ roomId, targetIds }) => {
    (targetIds || []).forEach((tid) => emitToUser(tid, 'call-cancelled', { roomId }));
  });

  // ---------- Mesh call room signaling (per-connection, socket-id keyed) ----------
  socket.on('join-room', ({ roomId, name, callType }) => {
    if (!roomId || !name) return;
    if (currentRoom && currentRoom !== roomId) leaveCurrentRoom();

    const room = rooms.has(roomId) ? rooms.get(roomId) : { members: new Map(), callType };
    rooms.set(roomId, room);

    if (room.members.size >= MAX_ROOM_SIZE) {
      socket.emit('room-full', { max: MAX_ROOM_SIZE });
      return;
    }

    const avatarColor = onlineUsers.get(userId)?.avatarColor;
    currentRoom = roomId;
    socket.join(roomId);
    room.members.set(socket.id, { name, userId, avatarColor });

    const others = [...room.members.entries()]
      .filter(([id]) => id !== socket.id)
      .map(([id, info]) => ({ id, name: info.name, avatarColor: info.avatarColor }));

    socket.emit('joined', { selfId: socket.id, others, callType: room.callType });
    socket.to(roomId).emit('user-joined', { id: socket.id, name, avatarColor });
  });

  socket.on('signal', ({ to, data }) => {
    if (!to) return;
    const senderUser = onlineUsers.get(userId);
    io.to(to).emit('signal', { from: socket.id, name: senderUser?.name, avatarColor: senderUser?.avatarColor, data });
  });

  socket.on('media-state', ({ micOn, camOn }) => {
    if (!currentRoom) return;
    socket.to(currentRoom).emit('media-state', { from: socket.id, micOn, camOn });
  });

  socket.on('leave-room', () => leaveCurrentRoom());

  socket.on('disconnect', () => {
    leaveCurrentRoom();
    const e = onlineUsers.get(userId);
    if (e) {
      e.socketIds.delete(socket.id);
      if (e.socketIds.size === 0) {
        onlineUsers.delete(userId);
        socket.broadcast.emit('user-offline', { id: userId });
      }
    }
  });

  function leaveCurrentRoom() {
    if (currentRoom && rooms.has(currentRoom)) {
      const room = rooms.get(currentRoom);
      room.members.delete(socket.id);
      socket.to(currentRoom).emit('peer-left', { id: socket.id });
      if (room.members.size === 0) rooms.delete(currentRoom);
    }
    currentRoom = null;
  }
});

const PORT = process.env.PORT || 8000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on port ${PORT}`);
});
