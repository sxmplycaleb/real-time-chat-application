import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { authRequired, signToken } from './auth.js';
import {
  db,
  fetchMessage,
  getConversationForUser,
  isConversationAdmin,
  listConversationMembers,
  now,
  publicUser,
  serializeMessage
} from './db.js';

export function createApi(io, userSockets) {
  const router = Router();

  router.post('/auth/register', async (req, res) => {
    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (username.length < 3 || !email.includes('@') || password.length < 6) {
      return res.status(400).json({ message: 'Use a username, valid email, and 6+ character password.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    try {
      const result = db.prepare(`
        INSERT INTO users (username, email, password_hash, last_seen)
        VALUES (?, ?, ?, ?)
      `).run(username, email, passwordHash, now());
      const user = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid));
      return res.status(201).json({ user, token: signToken(user) });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        return res.status(409).json({ message: 'Username or email is already registered.' });
      }
      return res.status(500).json({ message: 'Could not create account.' });
    }
  });

  router.post('/auth/login', async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);

    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const user = publicUser(row);
    return res.json({ user, token: signToken(user) });
  });

  router.get('/auth/me', authRequired, (req, res) => {
    res.json({ user: req.user });
  });

  router.get('/users', authRequired, (req, res) => {
    const users = db.prepare('SELECT * FROM users WHERE id != ? ORDER BY online DESC, username ASC').all(req.user.id);
    res.json({ users: users.map(publicUser) });
  });

  router.get('/conversations', authRequired, (req, res) => {
    const rows = db.prepare(`
      SELECT
        c.*,
        (
          SELECT m.content FROM messages m
          WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1
        ) AS last_message,
        (
          SELECT m.created_at FROM messages m
          WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1
        ) AS last_message_at
      FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id
      WHERE cm.user_id = ?
      ORDER BY COALESCE(last_message_at, c.created_at) DESC
    `).all(req.user.id);

    const conversations = rows.map((row) => ({
      id: row.id,
      type: row.type,
      name: row.name,
      avatarUrl: row.avatar_url,
      createdBy: row.created_by,
      createdAt: row.created_at,
      lastMessage: row.last_message,
      lastMessageAt: row.last_message_at,
      members: listConversationMembers(row.id)
    }));

    res.json({ conversations });
  });

  router.post('/conversations/direct/:userId', authRequired, (req, res) => {
    const otherUserId = Number(req.params.userId);
    if (!otherUserId || otherUserId === req.user.id) {
      return res.status(400).json({ message: 'Choose another user.' });
    }

    const other = db.prepare('SELECT * FROM users WHERE id = ?').get(otherUserId);
    if (!other) return res.status(404).json({ message: 'User not found.' });

    const existing = db.prepare(`
      SELECT c.*
      FROM conversations c
      JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
      JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
      WHERE c.type = 'direct'
      LIMIT 1
    `).get(req.user.id, otherUserId);

    if (existing) return res.json({ conversation: { ...existing, members: listConversationMembers(existing.id) } });

    const result = db.prepare("INSERT INTO conversations (type, created_by) VALUES ('direct', ?)").run(req.user.id);
    const conversationId = Number(result.lastInsertRowid);
    const addMember = db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, ?)');
    addMember.run(conversationId, req.user.id, 'admin');
    addMember.run(conversationId, otherUserId, 'member');

    const conversation = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId);
    res.status(201).json({ conversation: { ...conversation, members: listConversationMembers(conversationId) } });
  });

  router.post('/groups', authRequired, (req, res) => {
    const name = String(req.body.name || '').trim();
    const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(Number) : [];
    const uniqueMemberIds = [...new Set([req.user.id, ...memberIds])].filter(Boolean);

    if (name.length < 2) return res.status(400).json({ message: 'Group name is required.' });

    const result = db.prepare(`
      INSERT INTO conversations (type, name, avatar_url, created_by)
      VALUES ('group', ?, ?, ?)
    `).run(name, req.body.avatarUrl || null, req.user.id);

    const conversationId = Number(result.lastInsertRowid);
    const addMember = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, ?)');
    uniqueMemberIds.forEach((memberId) => addMember.run(conversationId, memberId, memberId === req.user.id ? 'admin' : 'member'));

    const conversation = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId);
    io.to(`conversation:${conversationId}`).emit('group:notification', {
      conversationId,
      message: `${req.user.username} created ${name}`,
      createdAt: now()
    });
    res.status(201).json({ conversation: { ...conversation, members: listConversationMembers(conversationId) } });
  });

  router.post('/groups/:id/members', authRequired, (req, res) => {
    const conversationId = Number(req.params.id);
    if (!isConversationAdmin(conversationId, req.user.id)) {
      return res.status(403).json({ message: 'Only group admins can add members.' });
    }

    const userId = Number(req.body.userId);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, ?)')
      .run(conversationId, userId, 'member');

    for (const socketId of userSockets.get(userId) || []) {
      io.sockets.sockets.get(socketId)?.join(`conversation:${conversationId}`);
    }

    io.to(`conversation:${conversationId}`).emit('group:notification', {
      conversationId,
      message: `${req.user.username} added ${user.username}`,
      createdAt: now()
    });
    res.json({ members: listConversationMembers(conversationId) });
  });

  router.delete('/groups/:id/members/:userId', authRequired, (req, res) => {
    const conversationId = Number(req.params.id);
    const userId = Number(req.params.userId);
    if (!isConversationAdmin(conversationId, req.user.id)) {
      return res.status(403).json({ message: 'Only group admins can remove members.' });
    }
    if (userId === req.user.id) {
      return res.status(400).json({ message: 'Admins cannot remove themselves.' });
    }

    const removed = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(conversationId, userId);

    for (const socketId of userSockets.get(userId) || []) {
      io.sockets.sockets.get(socketId)?.leave(`conversation:${conversationId}`);
    }

    io.to(`conversation:${conversationId}`).emit('group:notification', {
      conversationId,
      message: `${req.user.username} removed ${removed?.username || 'a member'}`,
      createdAt: now()
    });
    res.json({ members: listConversationMembers(conversationId) });
  });

  router.get('/conversations/:id/messages', authRequired, (req, res) => {
    const conversationId = Number(req.params.id);
    if (!getConversationForUser(conversationId, req.user.id)) {
      return res.status(404).json({ message: 'Conversation not found.' });
    }

    const limit = Math.min(Number(req.query.limit) || 30, 75);
    const cursor = Number(req.query.cursor) || null;
    const search = String(req.query.search || '').trim();
    const params = [conversationId];
    let where = 'WHERE m.conversation_id = ?';

    if (cursor) {
      where += ' AND m.id < ?';
      params.push(cursor);
    }

    if (search) {
      where += ' AND m.content LIKE ?';
      params.push(`%${search}%`);
    }

    params.push(limit);
    const messages = db.prepare(`
      SELECT m.*, u.username AS sender_name
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      ${where}
      ORDER BY m.id DESC
      LIMIT ?
    `).all(...params).reverse().map(serializeMessage);

    res.json({ messages, nextCursor: messages[0]?.id || null });
  });

  router.get('/conversations/:id/media', authRequired, (req, res) => {
    const conversationId = Number(req.params.id);
    if (!getConversationForUser(conversationId, req.user.id)) {
      return res.status(404).json({ message: 'Conversation not found.' });
    }

    const media = db.prepare(`
      SELECT m.*, u.username AS sender_name
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = ? AND m.media_url IS NOT NULL
      ORDER BY m.created_at DESC
    `).all(conversationId).map(serializeMessage);
    res.json({ media });
  });

  router.post('/conversations/:id/messages/:messageId/seen', authRequired, (req, res) => {
    const conversationId = Number(req.params.id);
    const messageId = Number(req.params.messageId);
    if (!getConversationForUser(conversationId, req.user.id)) {
      return res.status(404).json({ message: 'Conversation not found.' });
    }

    const readAt = now();
    db.prepare('INSERT OR REPLACE INTO message_reads (message_id, user_id, read_at) VALUES (?, ?, ?)')
      .run(messageId, req.user.id, readAt);
    db.prepare('UPDATE messages SET seen_at = COALESCE(seen_at, ?) WHERE id = ? AND sender_id != ?')
      .run(readAt, messageId, req.user.id);
    const message = fetchMessage(messageId);
    io.to(`conversation:${conversationId}`).emit('message:seen', { messageId, conversationId, seenAt: message.seenAt });
    res.json({ message });
  });

  return router;
}
