import { DurableObject } from 'cloudflare:workers';
import {
  createGame, ask, answer, autoAnswer, skipTurn, redactEvent, currentPlayer,
  MIN_PLAYERS, MAX_PLAYERS, MODES,
} from './game.js';
import {
  BOT_LEVELS, BOT_NAMES, newMemory, observe, chooseBotMove, animationMs,
} from './bot.js';

export const PROTOCOL_VERSION = 5;
const BOT_THINK_MS = [900, 2100]; // extra random "thinking" time after animations finish
const BOT_ANSWER_MS = [700, 1500]; // a bot "checking its hand" before answering
const AWAY_ANSWER_MS = 6000; // an offline player is answered for after this long
const SLOW_ANSWER_MS = 90_000; // ...and a player who is here but idle, after this long
const REACT_GAP_MS = 600;
// Reactions are only relayed, never saved. Keep in sync with public/js/main.js.
// Quick-chat lines for the lobby, sent by index. Keep in sync with public/js/main.js.
export const QUICK_CHAT = [
  'Hi! 👋',
  'I think First out is better 🏃',
  'Most books, please! 📚',
  'Either is fine with me 🤷',
  'Ready when you are!',
  'One sec, almost there ⏳',
  'Add a computer player? 🤖',
  "Let's goooo! 🔥",
  "You're going down 😏",
  'Good luck 💛',
];
const CHAT_KEEP = 15;
const CHAT_GAP_MS = 900;
export const REACTIONS = ['😂', '😍', '😮', '😭', '😡', '🤔', '👏', '😏', '🐟', '💛', '🔥', '🙈'];
const IDLE_MS = 6 * 60 * 60 * 1000; // delete rooms after 6 hours without activity
const NAME_MAX = 16;

// Errors that mean "stop trying to reconnect to this room".
const FATAL = new Set(['NO_ROOM', 'STARTED', 'FULL', 'VERSION', 'REPLACED']);

/**
 * One game room. State lives in Durable Object storage so it survives hibernation:
 * the room sleeps between moves and reloads `this.room` when it wakes.
 */
export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get('room')) ?? null;
    });
    // Answer keep-alive pings without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---------- called by the Worker ----------

  /** RPC: claim this room for a new game. Returns false if the code is already in use. */
  async create(code) {
    if (this.room) return false;
    this.room = {
      code,
      status: 'lobby',
      creatorId: null,
      players: [], // { id, token, name, connected, bot }
      game: null,
      botLevel: 'smart',
      botMemory: newMemory(),
      botDueAt: null, // when the next bot move is due (ms), or null
      lastActivity: Date.now(),
    };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
    return true;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server); // hibernation-friendly accept
    server.serializeAttachment({ playerId: null });
    if (!this.room) this.fail(server, 'NO_ROOM', "That room doesn't exist (or it expired).");
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- WebSocket events (these wake the room) ----------

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || !this.room) return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.v !== PROTOCOL_VERSION) {
      return this.fail(ws, 'VERSION', 'A new version of the game is available. Please refresh.');
    }

    const playerId = ws.deserializeAttachment()?.playerId ?? null;
    if (msg.t === 'join') return this.onJoin(ws, msg);
    if (!playerId) return this.error(ws, 'NOT_JOINED', 'Join the room first.');

    switch (msg.t) {
      case 'start': return this.onStart(ws, playerId, msg);
      case 'ask': return this.onAsk(ws, playerId, msg);
      case 'answer': return this.onAnswer(ws, playerId, msg);
      case 'react': return this.onReact(ws, playerId, msg);
      case 'vote': return this.onVote(ws, playerId, msg);
      case 'chat': return this.onChat(ws, playerId, msg);
      case 'skip': return this.onSkip(ws, playerId);
      case 'rematch': return this.onRematch(ws, playerId, msg);
      case 'leave': return this.onLeave(ws, playerId);
      case 'addBot': return this.onAddBot(ws, playerId);
      case 'removeBot': return this.onRemoveBot(ws, playerId, msg);
      case 'botLevel': return this.onBotLevel(ws, playerId, msg);
      default: return this.error(ws, 'UNKNOWN', 'Unknown message.');
    }
  }

  async webSocketClose(ws) {
    await this.onSocketGone(ws);
  }

  async webSocketError(ws) {
    await this.onSocketGone(ws);
  }

  /** One alarm does two jobs: bot moves when they're due, and deleting idle rooms. */
  async alarm() {
    if (!this.room) return;
    if (this.room.botDueAt && Date.now() >= this.room.botDueAt - 25) {
      this.room.botDueAt = null;
      this.room.dueKind = null;
      await this.autoAct();
      return; // autoAct commits, which sets the next alarm
    }
    const idleFor = Date.now() - this.room.lastActivity;
    if (idleFor < IDLE_MS) {
      await this.ctx.storage.setAlarm(this.nextAlarmAt());
      return;
    }
    for (const ws of this.ctx.getWebSockets()) this.fail(ws, 'NO_ROOM', 'This room expired.');
    await this.ctx.storage.deleteAll();
    this.room = null;
  }

  // ---------- handlers ----------

  async onJoin(ws, msg) {
    const r = this.room;
    const existing = msg.token ? r.players.find((p) => p.token === msg.token) : null;

    if (existing) {
      // Returning player: give them their seat back, and close any older tab of theirs.
      for (const other of this.socketsFor(existing.id)) {
        if (other !== ws) this.fail(other, 'REPLACED', 'You joined from another tab.');
      }
      ws.serializeAttachment({ playerId: existing.id });
      existing.connected = true;
      this.send(ws, { t: 'welcome', playerId: existing.id, token: existing.token });
      return this.commit([]);
    }

    if (r.status !== 'lobby') return this.fail(ws, 'STARTED', 'That game has already started.');
    if (r.players.length >= MAX_PLAYERS) return this.fail(ws, 'FULL', 'That room is full.');

    const name = cleanName(msg.name);
    if (!name) return this.error(ws, 'BAD_NAME', 'Please enter a name.');
    if (r.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return this.error(ws, 'NAME_TAKEN', `Someone in this room is already called ${name}.`);
    }

    const player = { id: crypto.randomUUID(), token: crypto.randomUUID(), name, connected: true };
    r.players.push(player);
    r.creatorId ??= player.id;
    ws.serializeAttachment({ playerId: player.id });
    this.send(ws, { t: 'welcome', playerId: player.id, token: player.token });
    return this.commit([]);
  }

  async onStart(ws, playerId, msg) {
    const r = this.room;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can start.');
    if (r.status !== 'lobby') return this.error(ws, 'STARTED', 'The game already started.');
    if (r.players.length < MIN_PLAYERS) return this.error(ws, 'TOO_FEW', 'You need at least 2 players.');
    if (msg.mode !== undefined && !MODES.includes(msg.mode)) return this.error(ws, 'BAD_MODE', 'Unknown way to win.');
    return this.startGame(msg.mode);
  }

  async onAsk(ws, playerId, msg) {
    const r = this.room;
    if (r.status !== 'playing') return this.error(ws, 'NOT_PLAYING', 'The game is not in progress.');
    const res = ask(r.game, playerId, String(msg.targetId), String(msg.rank));
    if (res.error) return this.error(ws, 'BAD_MOVE', res.error);
    return this.commit(res.events);
  }

  async onAnswer(ws, playerId, msg) {
    const r = this.room;
    if (r.status !== 'playing') return this.error(ws, 'NOT_PLAYING', 'The game is not in progress.');
    const cards = Array.isArray(msg.cards) ? msg.cards.slice(0, 4).map(String) : null;
    const res = answer(r.game, playerId, cards);
    if (res.error) return this.error(ws, res.code ?? 'BAD_MOVE', res.error);
    return this.commit(res.events);
  }

  /** Emoji reactions: relayed to everyone right away, never stored. */
  onReact(ws, playerId, msg) {
    if (!REACTIONS.includes(msg.emoji)) return;
    const att = ws.deserializeAttachment() ?? {};
    const now = Date.now();
    if (now - (att.lastReact ?? 0) < REACT_GAP_MS) return;
    ws.serializeAttachment({ ...att, lastReact: now });
    for (const other of this.ctx.getWebSockets()) {
      if (other.deserializeAttachment()?.playerId) this.send(other, { t: 'react', from: playerId, emoji: msg.emoji });
    }
  }

  /** Lobby vote on how to win. The host still makes the final pick. `mode: null` takes a vote back. */
  async onVote(ws, playerId, msg) {
    const r = this.room;
    if (r.status !== 'lobby') return;
    if (msg.mode !== null && !MODES.includes(msg.mode)) return this.error(ws, 'BAD_MODE', 'Unknown way to win.');
    r.votes ??= {};
    if (msg.mode) r.votes[playerId] = msg.mode;
    else delete r.votes[playerId];
    return this.commit([]);
  }

  /** Quick chat: one of the preset lines, kept briefly so people who reconnect still see it. */
  async onChat(ws, playerId, msg) {
    const r = this.room;
    const text = QUICK_CHAT[msg.i];
    if (r.status !== 'lobby' || typeof msg.i !== 'number' || !text) return;
    const att = ws.deserializeAttachment() ?? {};
    const now = Date.now();
    if (now - (att.lastChat ?? 0) < CHAT_GAP_MS) return;
    ws.serializeAttachment({ ...att, lastChat: now });
    const player = r.players.find((p) => p.id === playerId);
    r.chat ??= [];
    r.chat.push({ id: crypto.randomUUID().slice(0, 8), from: playerId, name: player?.name ?? '?', text, at: now });
    if (r.chat.length > CHAT_KEEP) r.chat.splice(0, r.chat.length - CHAT_KEEP);
    return this.commit([]);
  }

  async onSkip(ws, playerId) {
    const r = this.room;
    if (r.status !== 'playing') return;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can skip.');
    const current = r.players.find((p) => p.id === currentPlayer(r.game).id);
    if (current?.connected) return this.error(ws, 'ONLINE', `${current.name} is still here.`);
    return this.commit(skipTurn(r.game).events);
  }

  async onRematch(ws, playerId, msg) {
    const r = this.room;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can start a rematch.');
    if (r.status !== 'finished') return this.error(ws, 'NOT_FINISHED', 'The game is still going.');
    if (msg.mode !== undefined && !MODES.includes(msg.mode)) return this.error(ws, 'BAD_MODE', 'Unknown way to win.');
    if (msg.mode) r.mode = msg.mode;
    r.players = r.players.filter((p) => p.connected);
    if (r.players.length < MIN_PLAYERS) {
      // Not enough people for a rematch: back to the lobby to wait for more.
      r.status = 'lobby';
      r.game = null;
      return this.commit([]);
    }
    return this.startGame();
  }

  async onAddBot(ws, playerId) {
    const r = this.room;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can add computer players.');
    if (r.status !== 'lobby') return this.error(ws, 'STARTED', 'The game already started.');
    if (r.players.length >= MAX_PLAYERS) return this.error(ws, 'FULL_TABLE', 'The table is full (6 players).');
    const taken = new Set(r.players.map((p) => p.name.toLowerCase()));
    const name = BOT_NAMES.find((n) => !taken.has(n.toLowerCase())) ?? `Bot ${r.players.length + 1}`;
    r.players.push({ id: `bot-${crypto.randomUUID()}`, token: null, name, connected: true, bot: true });
    return this.commit([]);
  }

  async onRemoveBot(ws, playerId, msg) {
    const r = this.room;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can remove computer players.');
    if (r.status !== 'lobby') return this.error(ws, 'STARTED', 'The game already started.');
    r.players = r.players.filter((p) => !(p.bot && p.id === msg.id));
    return this.commit([]);
  }

  async onBotLevel(ws, playerId, msg) {
    const r = this.room;
    if (playerId !== r.creatorId) return this.error(ws, 'NOT_CREATOR', 'Only the room creator can change this.');
    if (!BOT_LEVELS.includes(msg.level)) return this.error(ws, 'BAD_LEVEL', 'Unknown difficulty.');
    r.botLevel = msg.level;
    return this.commit([]);
  }

  /** Timed moves: a bot answering or asking, or answering for a player who is away. */
  async autoAct() {
    const r = this.room;
    if (r.status !== 'playing') return this.commit([]);
    const g = r.game;
    if (g.pending) {
      const target = r.players.find((p) => p.id === g.pending.to);
      const note = target && !target.bot ? `${target.name} didn't answer, so their hand was checked for them.` : undefined;
      const res = autoAnswer(g, note);
      if (res.error) {
        console.error('auto answer rejected', res.error);
        return this.commit(skipTurn(g).events);
      }
      return this.commit(res.events);
    }
    const current = currentPlayer(g);
    if (!r.players.find((p) => p.id === current.id)?.bot) return this.commit([]);
    const move = chooseBotMove(r.game, current.id, r.botMemory, r.botLevel);
    const res = ask(r.game, current.id, move.targetId, move.rank);
    if (res.error) {
      // Should never happen; don't let the game get stuck on a bot.
      console.error('bot move rejected', res.error);
      return this.commit(skipTurn(r.game).events);
    }
    return this.commit(res.events);
  }

  async onLeave(ws, playerId) {
    ws.serializeAttachment({ playerId: null });
    this.removeOrDisconnect(playerId, ws);
    try { ws.close(1000, 'left'); } catch {}
    await this.commit([]);
  }

  async onSocketGone(ws) {
    if (!this.room) return;
    const playerId = ws.deserializeAttachment()?.playerId;
    if (!playerId) return;
    try { ws.close(1000, 'closed'); } catch {}
    this.removeOrDisconnect(playerId, ws);
    await this.commit([]);
  }

  // ---------- helpers ----------

  async startGame(mode) {
    const r = this.room;
    r.mode = mode ?? r.mode ?? 'books';
    const { state, events } = createGame(r.players.map(({ id, name }) => ({ id, name })), Math.random, { mode: r.mode });
    r.game = state;
    r.status = state.status;
    return this.commit(events);
  }

  /** In the lobby a player who leaves loses their seat; mid-game they keep it. */
  removeOrDisconnect(playerId, closingWs) {
    const r = this.room;
    const player = r.players.find((p) => p.id === playerId);
    if (!player) return;
    const stillHere = this.socketsFor(playerId).some((s) => s !== closingWs);
    if (stillHere) return;
    if (r.status === 'lobby') {
      r.players = r.players.filter((p) => p.id !== playerId);
      if (r.votes) delete r.votes[playerId];
      if (!r.players.some((p) => !p.bot)) r.players = []; // bots don't stay in an empty room
      if (r.creatorId === playerId) r.creatorId = r.players.find((p) => !p.bot)?.id ?? null;
    } else {
      player.connected = false;
    }
  }

  socketsFor(playerId) {
    return this.ctx.getWebSockets().filter(
      (ws) => ws.readyState === WebSocket.OPEN && ws.deserializeAttachment()?.playerId === playerId,
    );
  }

  /** Save state and send everyone their own view plus what just happened. */
  async commit(events) {
    const r = this.room;
    if (r.game && r.game.status === 'finished') r.status = 'finished';
    r.lastActivity = Date.now();
    observe((r.botMemory ??= newMemory()), events);
    this.scheduleBot(events);
    await this.save();
    await this.ctx.storage.setAlarm(this.nextAlarmAt());
    for (const ws of this.ctx.getWebSockets()) {
      const playerId = ws.deserializeAttachment()?.playerId;
      if (playerId) this.send(ws, this.viewFor(playerId, events));
    }
  }

  /**
   * Schedule the next timed move (see autoAct) for after the clients finish animating:
   * a bot's turn, a bot answering, or answering for an asked player who is away or idle.
   * Everything pauses while no human is connected, so an abandoned room goes quiet.
   */
  scheduleBot(events) {
    const r = this.room;
    const g = r.status === 'playing' ? r.game : null;
    const humansHere = r.players.some((p) => !p.bot && p.connected);
    let kind = null;
    if (g && humansHere) {
      if (g.pending) {
        const t = r.players.find((p) => p.id === g.pending.to);
        kind = t?.bot ? 'botAnswer' : t?.connected ? 'slowAnswer' : 'awayAnswer';
      } else if (r.players.find((p) => p.id === currentPlayer(g).id)?.bot) {
        kind = 'botTurn';
      }
    }
    if (!kind) {
      r.botDueAt = null;
      r.dueKind = null;
      return;
    }
    // Nothing happened (e.g. someone reconnected) and the plan still fits: keep it.
    if (events.length === 0 && r.botDueAt && r.dueKind === kind) return;
    const between = ([lo, hi]) => lo + Math.random() * (hi - lo);
    const wait = {
      botTurn: () => between(BOT_THINK_MS),
      botAnswer: () => between(BOT_ANSWER_MS),
      awayAnswer: () => AWAY_ANSWER_MS,
      slowAnswer: () => SLOW_ANSWER_MS,
    }[kind]();
    r.botDueAt = Date.now() + animationMs(events) + wait;
    r.dueKind = kind;
  }

  nextAlarmAt() {
    const r = this.room;
    return Math.min(r.botDueAt ?? Infinity, r.lastActivity + IDLE_MS);
  }

  viewFor(playerId, events) {
    const r = this.room;
    const g = r.game;
    const gp = (id) => g?.players.find((p) => p.id === id);
    return {
      t: 'room',
      code: r.code,
      status: r.status,
      creatorId: r.creatorId,
      botLevel: r.botLevel ?? 'smart',
      mode: g?.mode ?? r.mode ?? 'books',
      votes: r.votes ?? {},
      chat: r.status === 'lobby' ? r.chat ?? [] : [],
      you: playerId,
      players: r.players.map((p) => ({
        id: p.id,
        name: p.name,
        bot: !!p.bot,
        connected: p.connected,
        handSize: gp(p.id)?.hand.length ?? 0,
        books: gp(p.id)?.books ?? [],
      })),
      hand: gp(playerId)?.hand ?? [],
      deckCount: g?.deck.length ?? 0,
      turnId: g?.status === 'playing' ? currentPlayer(g).id : null,
      pending: g?.status === 'playing' ? g.pending ?? null : null,
      log: g?.log.slice(-30) ?? [],
      standings: g?.standings ?? null,
      events: events.map((e) => redactEvent(e, playerId)),
    };
  }

  save() {
    return this.ctx.storage.put('room', this.room);
  }

  send(ws, msg) {
    try {
      ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
    } catch {
      // socket already closed
    }
  }

  error(ws, code, message) {
    this.send(ws, { t: 'error', code, message, fatal: FATAL.has(code) });
  }

  fail(ws, code, message) {
    this.error(ws, code, message);
    try { ws.close(4000, code); } catch {}
  }
}

function cleanName(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
}
