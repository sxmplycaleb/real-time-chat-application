import React from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import {
  LogOut,
  MessageCircle,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Users,
  X,
  UserPlus,
  Trash2
} from 'lucide-react';
import './styles.css';

const API_URL = import.meta.env.VITE_API_URL || window.location.origin;

function apiClient(token) {
  async function request(path, options = {}) {
    const response = await fetch(`${API_URL}/api${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || 'Request failed');
    return data;
  }

  return {
    request,
    register: (body) => request('/auth/register', { method: 'POST', body: JSON.stringify(body) }),
    login: (body) => request('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
    users: () => request('/users'),
    conversations: () => request('/conversations'),
    direct: (userId) => request(`/conversations/direct/${userId}`, { method: 'POST' }),
    messages: (id, search = '') => request(`/conversations/${id}/messages?limit=50&search=${encodeURIComponent(search)}`),
    media: (id) => request(`/conversations/${id}/media`),
    createGroup: (body) => request('/groups', { method: 'POST', body: JSON.stringify(body) }),
    addMember: (groupId, userId) => request(`/groups/${groupId}/members`, { method: 'POST', body: JSON.stringify({ userId }) }),
    removeMember: (groupId, userId) => request(`/groups/${groupId}/members/${userId}`, { method: 'DELETE' }),
    seen: (conversationId, messageId) => request(`/conversations/${conversationId}/messages/${messageId}/seen`, { method: 'POST' })
  };
}

function formatTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

function lastSeen(user) {
  if (user.online) return 'Active now';
  if (!user.lastSeen) return 'Offline';
  return `Last seen ${new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(user.lastSeen))}`;
}

function conversationTitle(conversation, me) {
  if (!conversation) return 'Select a conversation';
  if (conversation.type === 'group') return conversation.name;
  return conversation.members.find((member) => member.id !== me.id)?.username || 'Direct message';
}

function AuthScreen({ onAuth }) {
  const [mode, setMode] = React.useState('login');
  const [form, setForm] = React.useState({ username: '', email: '', password: '' });
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const client = apiClient();

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = mode === 'login' ? await client.login(form) : await client.register(form);
      onAuth(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-panel">
        <div className="brand-row">
          <span className="brand-mark"><MessageCircle size={24} /></span>
          <div>
            <h1>ChatFlow</h1>
            <p>Secure real-time messaging</p>
          </div>
        </div>
        <div className="mode-switch">
          <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Login</button>
          <button className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>Register</button>
        </div>
        <form onSubmit={submit} className="auth-form">
          {mode === 'register' && (
            <label>
              Username
              <input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} minLength={3} required />
            </label>
          )}
          <label>
            Email
            <input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
          </label>
          <label>
            Password
            <input type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} minLength={6} required />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="primary-btn" type="submit" disabled={busy}>
            <ShieldCheck size={18} />
            {busy ? 'Please wait' : mode === 'login' ? 'Login' : 'Create account'}
          </button>
        </form>
      </section>
    </main>
  );
}

function GroupModal({ users, onClose, onCreate }) {
  const [name, setName] = React.useState('');
  const [avatarUrl, setAvatarUrl] = React.useState('');
  const [selected, setSelected] = React.useState(new Set());

  function toggle(userId) {
    const next = new Set(selected);
    next.has(userId) ? next.delete(userId) : next.add(userId);
    setSelected(next);
  }

  return (
    <div className="modal-backdrop">
      <section className="modal">
        <div className="modal-head">
          <h2>Create group</h2>
          <button className="icon-btn" onClick={onClose} title="Close"><X size={18} /></button>
        </div>
        <label>
          Group name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Product squad" />
        </label>
        <label>
          Avatar URL
          <input value={avatarUrl} onChange={(event) => setAvatarUrl(event.target.value)} placeholder="https://..." />
        </label>
        <div className="select-list">
          {users.map((user) => (
            <button key={user.id} className={selected.has(user.id) ? 'selected member-option' : 'member-option'} onClick={() => toggle(user.id)}>
              <span className={user.online ? 'dot online' : 'dot'} />
              {user.username}
            </button>
          ))}
        </div>
        <button className="primary-btn" onClick={() => onCreate({ name, avatarUrl, memberIds: [...selected] })}>
          <Users size={18} />
          Create group
        </button>
      </section>
    </div>
  );
}

function Sidebar({ me, users, conversations, activeId, onSelect, onDirect, onGroup, onLogout }) {
  return (
    <aside className="sidebar">
      <div className="profile">
        <div className="avatar">{me.username.slice(0, 1).toUpperCase()}</div>
        <div>
          <strong>{me.username}</strong>
          <span>Online</span>
        </div>
        <button className="icon-btn" onClick={onLogout} title="Logout"><LogOut size={18} /></button>
      </div>
      <div className="side-section-title">
        <span>Chats</span>
        <button className="icon-btn" onClick={onGroup} title="New group"><Plus size={18} /></button>
      </div>
      <div className="conversation-list">
        {conversations.map((conversation) => (
          <button
            key={conversation.id}
            className={conversation.id === activeId ? 'conversation active' : 'conversation'}
            onClick={() => onSelect(conversation.id)}
          >
            <span className="avatar small">
              {conversation.type === 'group' ? <Users size={17} /> : conversationTitle(conversation, me).slice(0, 1).toUpperCase()}
            </span>
            <span>
              <strong>{conversationTitle(conversation, me)}</strong>
              <small>{conversation.lastMessage || `${conversation.members.length} member${conversation.members.length === 1 ? '' : 's'}`}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="side-section-title">
        <span>People</span>
      </div>
      <div className="user-list">
        {users.map((user) => (
          <button key={user.id} className="person" onClick={() => onDirect(user.id)}>
            <span className={user.online ? 'dot online' : 'dot'} />
            <span>
              <strong>{user.username}</strong>
              <small>{lastSeen(user)}</small>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}

function ChatHeader({ conversation, me, users, onAddMember, onRemoveMember }) {
  const [memberId, setMemberId] = React.useState('');
  if (!conversation) return <header className="chat-head empty"><h2>Messages</h2></header>;
  const isAdmin = conversation.members.find((member) => member.id === me.id)?.role === 'admin';
  const availableUsers = users.filter((user) => !conversation.members.some((member) => member.id === user.id));

  return (
    <header className="chat-head">
      <div>
        <h2>{conversationTitle(conversation, me)}</h2>
        <p>{conversation.type === 'group' ? `${conversation.members.length} members` : lastSeen(conversation.members.find((member) => member.id !== me.id) || {})}</p>
      </div>
      {conversation.type === 'group' && isAdmin && (
        <div className="admin-tools">
          <select value={memberId} onChange={(event) => setMemberId(event.target.value)}>
            <option value="">Add member</option>
            {availableUsers.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
          </select>
          <button className="icon-btn" onClick={() => memberId && onAddMember(Number(memberId))} title="Add member"><UserPlus size={18} /></button>
        </div>
      )}
      {conversation.type === 'group' && (
        <div className="member-strip">
          {conversation.members.map((member) => (
            <span key={member.id} className="member-pill">
              {member.username}{member.role === 'admin' ? ' · admin' : ''}
              {isAdmin && member.id !== me.id && (
                <button onClick={() => onRemoveMember(member.id)} title="Remove member"><Trash2 size={12} /></button>
              )}
            </span>
          ))}
        </div>
      )}
    </header>
  );
}

function Messages({ messages, me, typingUsers, bottomRef, onSeen }) {
  React.useEffect(() => {
    messages.forEach((message) => {
      if (message.senderId !== me.id && !message.seenAt) onSeen(message);
    });
  }, [messages, me.id, onSeen]);

  return (
    <div className="messages">
      {messages.map((message) => {
        const mine = message.senderId === me.id;
        return (
          <article key={message.id} className={mine ? 'bubble mine' : 'bubble'}>
            {!mine && <strong>{message.senderName}</strong>}
            <p>{message.content}</p>
            {message.mediaUrl && <a href={message.mediaUrl} target="_blank" rel="noreferrer">{message.mediaUrl}</a>}
            <footer>
              <span>{formatTime(message.createdAt)}</span>
              {mine && <span>{message.seenAt ? 'Seen' : message.deliveredAt ? 'Delivered' : 'Sent'}</span>}
            </footer>
          </article>
        );
      })}
      {typingUsers.length > 0 && <div className="typing">{typingUsers.join(', ')} {typingUsers.length === 1 ? 'is' : 'are'} typing...</div>}
      <div ref={bottomRef} />
    </div>
  );
}

function ChatApp({ initialUser, token, onLogout }) {
  const client = React.useMemo(() => apiClient(token), [token]);
  const [me] = React.useState(initialUser);
  const [users, setUsers] = React.useState([]);
  const [conversations, setConversations] = React.useState([]);
  const [activeId, setActiveId] = React.useState(null);
  const [messages, setMessages] = React.useState([]);
  const [draft, setDraft] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [typing, setTyping] = React.useState(new Map());
  const [showGroup, setShowGroup] = React.useState(false);
  const socketRef = React.useRef(null);
  const bottomRef = React.useRef(null);
  const typingTimer = React.useRef(null);

  const activeConversation = conversations.find((conversation) => conversation.id === activeId);

  const loadData = React.useCallback(async () => {
    const [userData, conversationData] = await Promise.all([client.users(), client.conversations()]);
    setUsers(userData.users);
    setConversations(conversationData.conversations);
    if (!activeId && conversationData.conversations[0]) setActiveId(conversationData.conversations[0].id);
  }, [client, activeId]);

  React.useEffect(() => {
    loadData();
  }, [loadData]);

  React.useEffect(() => {
    const socket = io(API_URL, { auth: { token } });
    socketRef.current = socket;

    socket.on('message:new', (message) => {
      setConversations((current) => current.map((conversation) => (
        conversation.id === message.conversationId
          ? { ...conversation, lastMessage: message.content, lastMessageAt: message.createdAt }
          : conversation
      )));
      setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message]);
    });

    socket.on('message:seen', ({ messageId, seenAt }) => {
      setMessages((current) => current.map((message) => message.id === messageId ? { ...message, seenAt } : message));
    });

    socket.on('presence:update', (user) => {
      setUsers((current) => current.map((item) => item.id === user.id ? user : item));
      setConversations((current) => current.map((conversation) => ({
        ...conversation,
        members: conversation.members.map((member) => member.id === user.id ? { ...member, ...user } : member)
      })));
    });

    socket.on('typing:update', ({ conversationId, userId, username, typing: isTyping }) => {
      setTyping((current) => {
        const next = new Map(current);
        const key = `${conversationId}:${userId}`;
        isTyping ? next.set(key, { conversationId, username }) : next.delete(key);
        return next;
      });
    });

    socket.on('group:notification', () => loadData());

    return () => socket.disconnect();
  }, [token, loadData]);

  React.useEffect(() => {
    if (!activeId) return;
    client.messages(activeId, search).then((data) => setMessages(data.messages)).catch(console.error);
  }, [activeId, search, client]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typing]);

  async function startDirect(userId) {
    const { conversation } = await client.direct(userId);
    await loadData();
    setActiveId(conversation.id);
  }

  async function createGroup(body) {
    if (!body.name.trim()) return;
    const { conversation } = await client.createGroup(body);
    setShowGroup(false);
    await loadData();
    setActiveId(conversation.id);
  }

  function sendMessage(event) {
    event.preventDefault();
    if (!draft.trim() || !activeId) return;
    socketRef.current?.emit('message:send', { conversationId: activeId, content: draft }, (response) => {
      if (!response.ok) console.error(response.message);
    });
    socketRef.current?.emit('typing:stop', { conversationId: activeId });
    setDraft('');
  }

  function updateDraft(value) {
    setDraft(value);
    if (!activeId) return;
    socketRef.current?.emit('typing:start', { conversationId: activeId });
    window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => {
      socketRef.current?.emit('typing:stop', { conversationId: activeId });
    }, 900);
  }

  async function addMember(userId) {
    if (!activeId) return;
    const { members } = await client.addMember(activeId, userId);
    setConversations((current) => current.map((conversation) => conversation.id === activeId ? { ...conversation, members } : conversation));
  }

  async function removeMember(userId) {
    if (!activeId) return;
    const { members } = await client.removeMember(activeId, userId);
    setConversations((current) => current.map((conversation) => conversation.id === activeId ? { ...conversation, members } : conversation));
  }

  const activeTyping = [...typing.values()]
    .filter((entry) => entry.conversationId === activeId)
    .map((entry) => entry.username);

  return (
    <main className="app-shell">
      <Sidebar
        me={me}
        users={users}
        conversations={conversations}
        activeId={activeId}
        onSelect={setActiveId}
        onDirect={startDirect}
        onGroup={() => setShowGroup(true)}
        onLogout={onLogout}
      />
      <section className="chat-panel">
        <ChatHeader conversation={activeConversation} me={me} users={users} onAddMember={addMember} onRemoveMember={removeMember} />
        {activeConversation ? (
          <>
            <div className="search-row">
              <Search size={17} />
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search messages" />
            </div>
            <Messages messages={messages} me={me} typingUsers={activeTyping} bottomRef={bottomRef} onSeen={(message) => client.seen(activeId, message.id)} />
            <form className="composer" onSubmit={sendMessage}>
              <input value={draft} onChange={(event) => updateDraft(event.target.value)} placeholder={`Message ${conversationTitle(activeConversation, me)}`} />
              <button className="primary-btn icon-only" title="Send"><Send size={19} /></button>
            </form>
          </>
        ) : (
          <div className="empty-state">
            <MessageCircle size={44} />
            <h2>Start a conversation</h2>
            <p>Choose a person or create a group.</p>
          </div>
        )}
      </section>
      {showGroup && <GroupModal users={users} onClose={() => setShowGroup(false)} onCreate={createGroup} />}
    </main>
  );
}

function App() {
  const [session, setSession] = React.useState(() => {
    const raw = localStorage.getItem('chat-session');
    return raw ? JSON.parse(raw) : null;
  });

  function onAuth(data) {
    localStorage.setItem('chat-session', JSON.stringify(data));
    setSession(data);
  }

  function logout() {
    localStorage.removeItem('chat-session');
    setSession(null);
  }

  if (!session) return <AuthScreen onAuth={onAuth} />;
  return <ChatApp initialUser={session.user} token={session.token} onLogout={logout} />;
}

createRoot(document.getElementById('root')).render(<App />);
