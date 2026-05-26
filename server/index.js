import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { verifyToken } from './auth.js';
import { createApi } from './routes.js';
import { db, fetchMessage, getConversationForUser, listConversationMembers, now, publicUser } from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distPath = join(__dirname, '..', 'dist');
const app = express();
const server = createServer(app);
const port = Number(process.env.PORT) || 5173;
const clientOrigin = process.env.CLIENT_ORIGIN || `http://localhost:${port}`;
const userSockets = new Map();

app.use(cors({ origin: clientOrigin, credentials: true }));
app.use(express.json());

const io = new Server(server, {
  cors: { origin: clientOrigin, credentials: true }
});

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) throw new Error('Missing token');
    const payload = verifyToken(token);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) throw new Error('Unknown user');
    socket.user = publicUser(user);
    next();
  } catch {
    next(new Error('Authentication failed'));
  }
});

function broadcastPresence(userId) {
  const user = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
  io.emit('presence:update', user);
}

io.on('connection', (socket) => {
  const userId = socket.user.id;
  const sockets = userSockets.get(userId) || new Set();
  sockets.add(socket.id);
  userSockets.set(userId, sockets);

  db.prepare('UPDATE users SET online = 1 WHERE id = ?').run(userId);
  broadcastPresence(userId);

  const conversations = db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ?').all(userId);
  conversations.forEach(({ conversation_id }) => socket.join(`conversation:${conversation_id}`));

  socket.on('message:send', (payload, ack) => {
    try {
      const conversationId = Number(payload.conversationId);
      const content = String(payload.content || '').trim();
      const mediaUrl = String(payload.mediaUrl || '').trim() || null;
      if (!content && !mediaUrl) throw new Error('Message cannot be empty.');
      if (!getConversationForUser(conversationId, userId)) throw new Error('Conversation not found.');

      const members = listConversationMembers(conversationId);
      const delivered = members.some((member) => member.id !== userId && userSockets.has(member.id));
      const result = db.prepare(`
        INSERT INTO messages (conversation_id, sender_id, content, media_url, delivered_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(conversationId, userId, content, mediaUrl, delivered ? now() : null);

      const message = fetchMessage(Number(result.lastInsertRowid));
      io.to(`conversation:${conversationId}`).emit('message:new', message);
      ack?.({ ok: true, message });
    } catch (error) {
      ack?.({ ok: false, message: error.message });
    }
  });

  socket.on('typing:start', ({ conversationId }) => {
    socket.to(`conversation:${Number(conversationId)}`).emit('typing:update', {
      conversationId: Number(conversationId),
      userId,
      username: socket.user.username,
      typing: true
    });
  });

  socket.on('typing:stop', ({ conversationId }) => {
    socket.to(`conversation:${Number(conversationId)}`).emit('typing:update', {
      conversationId: Number(conversationId),
      userId,
      username: socket.user.username,
      typing: false
    });
  });

  socket.on('disconnect', () => {
    const active = userSockets.get(userId);
    active?.delete(socket.id);
    if (!active || active.size === 0) {
      userSockets.delete(userId);
      db.prepare('UPDATE users SET online = 0, last_seen = ? WHERE id = ?').run(now(), userId);
      broadcastPresence(userId);
    }
  });
});

app.use('/api', createApi(io, userSockets));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

if (existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get(/^\/(?!api|socket\.io|health).*/, (_req, res) => {
    res.sendFile(join(distPath, 'index.html'));
  });
}

server.listen(port, () => {
  console.log(`ChatFlow running on http://localhost:${port}`);
});
