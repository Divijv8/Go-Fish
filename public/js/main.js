import { connectToRoom } from './net.js';
import * as ui from './ui.js';
import * as fx from './fx.js';
import { rankOf, rankPlural, aRank } from './cards.js';

const { $ } = ui;

// ---------- storage (may be unavailable in private mode) ----------
const store = {
  get(k, fallback) {
    try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// ---------- state ----------
let session = store.get('gofish:session', null); // { code, name, token }
let conn = null;
let display = null; // what the table is currently showing
const queue = [];
let busy = false;
let selectedRank = null;
let pending = false;
let resultsShown = false;
let lastRoom = null;
let soloPending = false; // "Play vs computer": add a bot as soon as the room is ready

const myTurn = () => display?.status === 'playing' && display.turnId === display.you;
const playerById = (id) => display.players.find((p) => p.id === id);
const anchorOf = (id) => (id === display.you ? ui.meAnchor() : ui.seatEl(id) ?? ui.meAnchor());
const opts = (extra = {}) => ({ selectedRank, busy, pending, ...extra });
const render = (extra) => display && ui.renderTable(display, opts(extra));

// ---------- settings ----------
function loadSettings() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  Object.assign(fx.settings, { speed: reduced ? 'off' : 'normal', vibrate: true }, store.get('gofish:settings', {}));
  applySettings();
}
function applySettings() {
  document.documentElement.style.setProperty('--spd', String(fx.factor()));
  for (const r of document.querySelectorAll('input[name="speed"]')) r.checked = r.value === fx.settings.speed;
  $('#opt-vibrate').checked = fx.settings.vibrate;
}

// ---------- connection ----------
function connectTo(code, name, token) {
  session = { code, name, token: token ?? null };
  store.set('gofish:session', session);
  store.set('gofish:name', name);
  conn?.close();
  ui.setHomeBusy(true, 'Connecting…');
  conn = connectToRoom(code, {
    onOpen: () => conn.send({ t: 'join', name: session.name, token: session.token }),
    onMessage,
    onStatus: (s) => ui.setReconnecting(s === 'reconnecting'),
  });
}

function onMessage(msg) {
  if (msg.t === 'welcome') {
    session.token = msg.token;
    store.set('gofish:session', session);
    return;
  }
  if (msg.t === 'error') {
    pending = false;
    if (msg.fatal) return leaveToHome(msg.message);
    if (msg.code === 'NAME_TAKEN' || msg.code === 'BAD_NAME') return leaveToHome(msg.message, { keepCode: true });
    ui.toast(msg.message);
    if (msg.code === 'BAD_MOVE') ui.shakeHand();
    render();
    return;
  }
  if (msg.t === 'room') handleRoom(msg);
}

function handleRoom(msg) {
  lastRoom = msg;
  ui.setHomeBusy(false);
  ui.setReconnecting(false);
  if (location.search !== `?room=${msg.code}`) history.replaceState(null, '', `?room=${msg.code}`);

  if (msg.status === 'lobby') {
    queue.length = 0;
    display = null;
    selectedRank = null;
    pending = false;
    ui.hideResults();
    ui.resetTable();
    ui.showScreen('lobby');
    ui.renderLobby(msg);
    if (soloPending && msg.creatorId === msg.you) {
      soloPending = false;
      if (!msg.players.some((p) => p.bot)) conn?.send({ t: 'addBot' });
    }
    return;
  }

  if (document.body.dataset.screen !== 'table') {
    ui.showScreen('table');
    ui.setRoomCode(msg.code);
  }
  ui.setMode(msg.mode);
  queue.push(msg);
  pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) await play(queue.shift());
  } catch (err) {
    console.error(err);
  } finally {
    busy = false;
    fx.resetSkip();
    render();
  }
}

// ---------- playing a server update ----------

function snapshot(msg) {
  return {
    code: msg.code,
    status: msg.status,
    creatorId: msg.creatorId,
    you: msg.you,
    players: msg.players.map((p) => ({ ...p, books: [...p.books] })),
    hand: [...msg.hand],
    deckCount: msg.deckCount,
    turnId: msg.turnId,
    log: [...msg.log],
    standings: msg.standings,
    mode: msg.mode,
  };
}

async function play(msg) {
  const events = msg.events ?? [];
  const hasDeal = events.some((e) => e.type === 'deal');
  if (hasDeal) {
    ui.hideResults();
    resultsShown = false;
    selectedRank = null;
  }
  if (events.length) pending = false;

  const animate = events.length > 0 && fx.factor() > 0 && !document.hidden && (display || hasDeal);
  if (animate) {
    if (hasDeal || !display) {
      ui.resetTable();
      display = {
        ...snapshot(msg),
        players: msg.players.map((p) => ({ ...p, handSize: 0, books: [] })),
        hand: [],
        deckCount: 52,
        turnId: null,
        log: [],
        status: 'playing',
      };
      render();
    } else {
      // Keep connection/creator info fresh while animating.
      for (const p of display.players) {
        const fresh = msg.players.find((x) => x.id === p.id);
        if (fresh) p.connected = fresh.connected;
      }
      display.creatorId = msg.creatorId;
    }
    for (const ev of events) {
      if (fx.isSkipping()) break;
      await animateEvent(ev, msg);
    }
  }

  display = snapshot(msg);
  if (!myTurn() || (selectedRank && !display.hand.some((c) => rankOf(c) === selectedRank))) selectedRank = null;
  render();

  if (msg.status === 'finished' && !resultsShown) {
    resultsShown = true;
    if (animate) await fx.sleep(600);
    ui.showResults(display);
  }
}

async function animateEvent(ev) {
  const me = display.you;
  switch (ev.type) {
    case 'deal': return animDeal(ev);

    case 'ask': {
      const target = ui.seatEl(ev.to);
      target?.classList.add('asked');
      await fx.bubble(anchorOf(ev.from), `Got any ${rankPlural(ev.rank)}?`, { hold: 1050 });
      return;
    }

    case 'transfer': {
      const n = ev.cards.length;
      const giver = playerById(ev.from);
      const taker = playerById(ev.to);
      fx.bubble(anchorOf(ev.from), n > 1 ? `Here, take all ${n}…` : 'Here you go…', { tone: 'sad', hold: 800 });
      await fx.sleep(250);

      if (ev.to === me) {
        giver.handSize = Math.max(0, giver.handSize - n);
        display.hand.push(...ev.cards);
        const from = fx.rectOf(anchorOf(ev.from));
        const spawn = Object.fromEntries(ev.cards.map((c, i) => [c, { from, delay: i * 110 }]));
        render({ spawn });
        fx.vibrate([20, 30, 20]);
        await fx.sleep(700 + n * 110);
      } else {
        const fromRects = ev.from === me
          ? ui.takeHandCards(ev.cards)
          : ev.cards.map(() => fx.rectOf(anchorOf(ev.from)));
        if (ev.from === me) display.hand = display.hand.filter((c) => !ev.cards.includes(c));
        else giver.handSize = Math.max(0, giver.handSize - n);
        render();
        const to = fx.rectOf(anchorOf(ev.to));
        const flights = ev.cards.map((c, i) => fx.flyCard({
          card: c, from: fromRects[i] ?? fx.rectOf(anchorOf(ev.from)), to,
          startFace: 'up', endFace: ev.to === me ? 'up' : 'down',
          scaleFrom: ev.from === me ? 1 : 0.45, scaleTo: 0.4, delay: i * 110, duration: 680,
        }).done);
        await Promise.all(flights);
        if (ev.to !== me) taker.handSize += n;
        render();
        await fx.sleep(250);
      }
      document.querySelectorAll('.seat.asked').forEach((s) => s.classList.remove('asked'));
      return;
    }

    case 'gofish': {
      await fx.goFish(ui.pondEl(), anchorOf(ev.to));
      document.querySelectorAll('.seat.asked').forEach((s) => s.classList.remove('asked'));
      if (ev.from === me) fx.vibrate(40);
      return;
    }

    case 'draw': return animDraw(ev);
    case 'book': return animBook(ev);

    case 'turn': {
      display.turnId = ev.playerId;
      render();
      if (ev.playerId === me) {
        fx.vibrate(25);
        fx.pop($('#status'));
      }
      await fx.sleep(280);
      return;
    }

    case 'skip': {
      const text = ev.reason === 'empty' ? 'Out of cards!' : 'Skipped';
      await fx.bubble(anchorOf(ev.playerId), text, { tone: 'sad', hold: 700 });
      return;
    }

    case 'gameover': {
      if (ev.mode !== 'empty') return; // results screen follows the snapshot
      // Someone just went out: celebrate on their seat before the results.
      const anchor = anchorOf(ev.winnerId);
      fx.sparkle(fx.rectOf(anchor), { count: 22, spread: 90 });
      fx.ripple(fx.rectOf(anchor), { rings: 2, color: 'rgba(240,198,107,.8)' });
      if (ev.winnerId === me) fx.vibrate([40, 60, 40, 60, 120]);
      await fx.bubble(anchor, ev.winnerId === me ? "I'm out! I win!" : 'Out of cards!', { tone: 'happy', hold: 1300 });
      return;
    }

    default:
      return;
  }
}

async function animDeal(ev) {
  const me = display.you;
  await fx.shuffle(document.querySelectorAll('.pond-cards .card'));
  const order = display.players.map((p) => p.id);
  const rounds = Math.max(...Object.values(ev.sizes));
  const yours = [...ev.yours];
  const flights = [];
  for (let r = 0; r < rounds; r++) {
    for (const id of order) {
      if (r >= (ev.sizes[id] ?? 0) || fx.isSkipping()) continue;
      const from = ui.pondTopRect();
      display.deckCount -= 1;
      if (id === me) {
        const card = yours[r];
        display.hand.push(card);
        render({ spawn: { [card]: { from } } });
      } else {
        render();
        const p = playerById(id);
        flights.push(fx.flyCard({ from, to: fx.rectOf(anchorOf(id)), scaleTo: 0.35, duration: 520 }).done.then(() => {
          p.handSize += 1;
          render();
        }));
      }
      await fx.sleep(90);
    }
  }
  await Promise.all(flights);
  await fx.sleep(450);
}

async function animDraw(ev) {
  const me = display.you;
  const from = ui.pondTopRect();
  display.deckCount = Math.max(0, display.deckCount - 1);

  if (ev.playerId === me) {
    display.hand.push(ev.card);
    render({ spawn: { [ev.card]: { from } } });
    await fx.sleep(650);
    if (ev.lucky) {
      const el = ui.handCardEl(ev.card);
      if (el) fx.sparkle(fx.rectOf(el));
      fx.vibrate([30, 40, 30]);
      const caught = aRank(ev.card[0]);
      await fx.bubble(ui.meAnchor(), `Lucky! ${caught[0].toUpperCase()}${caught.slice(1)}!`, { tone: 'happy', hold: 900 });
    }
    return;
  }

  render();
  const p = playerById(ev.playerId);
  const to = fx.rectOf(anchorOf(ev.playerId));
  if (ev.lucky && ev.card) {
    // Show the lucky card to everyone before it goes into their hand.
    const c = fx.rectOf(ui.pondEl());
    const show = { left: c.left + c.width / 2, top: c.top + c.height / 2 - 20, width: 0, height: 0 };
    const { el, done } = fx.flyCard({ card: ev.card, from, to: show, startFace: 'down', endFace: 'up', scaleTo: 1.15, keep: true, duration: 560 });
    await done;
    fx.sparkle(fx.rectOf(el));
    fx.bubble(anchorOf(ev.playerId), 'Lucky catch!', { tone: 'happy', hold: 800 });
    await fx.sleep(700);
    const r = to;
    await fx.moveGhost(el, { x: r.left + r.width / 2 - el.offsetWidth / 2, y: r.top + r.height / 2 - el.offsetHeight / 2, s: 0.35, r: 0 }, { duration: 500, easing: 'cubic-bezier(.4,0,.2,1)', opacity: 0.2 });
    el.remove();
  } else {
    await fx.flyCard({ from, to, scaleTo: 0.35, duration: 560 }).done;
  }
  p.handSize += 1;
  render();
  await fx.sleep(150);
}

async function animBook(ev) {
  const me = display.you;
  const center = ui.tableCenterRect();
  const c = { x: center.left + center.width / 2, y: center.top + center.height / 2 };
  const fan = (i) => ({ left: c.x + (i - 1.5) * 34 - 1, top: c.y - 1, width: 2, height: 2 });
  let ghosts;

  if (ev.playerId === me) {
    const rects = ui.takeHandCards(ev.cards);
    display.hand = display.hand.filter((x) => !ev.cards.includes(x));
    render();
    ghosts = await Promise.all(ev.cards.map((card, i) => fx.flyCard({
      card, from: rects[i] ?? fx.rectOf(ui.handEl()), to: fan(i), startFace: 'up',
      rotTo: (i - 1.5) * 8, scaleTo: 1, keep: true, delay: i * 70, duration: 560,
    }).done));
  } else {
    const p = playerById(ev.playerId);
    p.handSize = Math.max(0, p.handSize - ev.cards.length);
    render();
    const from = fx.rectOf(anchorOf(ev.playerId));
    ghosts = await Promise.all(ev.cards.map((card, i) => fx.flyCard({
      card, from, to: fan(i), startFace: 'down', endFace: 'up', scaleFrom: 0.4,
      rotTo: (i - 1.5) * 8, scaleTo: 1, keep: true, delay: i * 70, duration: 620,
    }).done));
  }

  if (!fx.isSkipping()) {
    fx.vibrate(ev.playerId === me ? [30, 50, 80] : 15);
    await fx.bookCeremony(ghosts, center, `Book of ${rankPlural(ev.rank)}!`);
    const t = ui.bookTargetRect(ev.playerId, me);
    const tx = t.left + t.width / 2;
    const ty = t.top + t.height / 2;
    await Promise.all(ghosts.map((g, i) => fx.moveGhost(g, {
      x: tx - g.offsetWidth / 2, y: ty - g.offsetHeight / 2, s: 0.3, r: 0,
    }, { duration: 520, delay: i * 30, easing: 'cubic-bezier(.5,0,.3,1)', opacity: 0.4 })));
  }
  ghosts.forEach((g) => g.remove());
  playerById(ev.playerId).books.push(ev.rank);
  render({ newBook: ev.rank, newBookFor: ev.playerId });
  await fx.sleep(200);
}

// ---------- actions ----------

function doAsk(targetId) {
  if (!selectedRank || !myTurn() || busy || pending) return;
  const target = playerById(targetId);
  if (!target || target.handSize === 0) {
    ui.toast(`${target?.name ?? 'They'} has no cards.`);
    return;
  }
  if (!conn?.send({ t: 'ask', targetId, rank: selectedRank })) {
    ui.toast('Reconnecting… try again in a moment.');
    return;
  }
  pending = true;
  selectedRank = null;
  render();
}

function leaveToHome(message, { keepCode = false } = {}) {
  const code = session?.code;
  conn?.close();
  conn = null;
  session = null;
  store.del('gofish:session');
  display = null;
  lastRoom = null;
  queue.length = 0;
  selectedRank = null;
  pending = false;
  soloPending = false;
  fx.skipAll();
  fx.resetSkip();
  ui.resetTable();
  ui.hideResults();
  ui.setReconnecting(false);
  ui.setHomeBusy(false);
  history.replaceState(null, '', keepCode && code ? `?room=${code}` : '/');
  $('#code').value = keepCode && code ? code : '';
  ui.showScreen('home');
  ui.homeError(message ?? '');
}

function leaveRoom() {
  conn?.send({ t: 'leave' });
  leaveToHome();
}

// ---------- wiring ----------

function wire() {
  // Home
  const nameInput = $('#name');
  const codeInput = $('#code');
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  });
  const readName = () => {
    const name = nameInput.value.trim();
    if (!name) {
      ui.homeError('Enter your name first.');
      nameInput.focus();
      return null;
    }
    return name;
  };
  const createRoom = async (solo) => {
    const name = readName();
    if (!name) return;
    ui.homeError('');
    ui.setHomeBusy(true, 'Creating…');
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      soloPending = solo;
      connectTo(data.code, name, null);
    } catch (err) {
      ui.setHomeBusy(false);
      ui.homeError(err.message || 'Could not create a room. Check your connection.');
    }
  };
  $('#btn-create').addEventListener('click', () => createRoom(false));
  $('#btn-solo').addEventListener('click', () => createRoom(true));
  const join = () => {
    const name = readName();
    if (!name) return;
    const code = codeInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) {
      ui.homeError('Room codes are 4 letters/numbers.');
      codeInput.focus();
      return;
    }
    ui.homeError('');
    connectTo(code, name, null);
  };
  $('#btn-join').addEventListener('click', join);
  codeInput.addEventListener('keydown', (e) => e.key === 'Enter' && join());
  nameInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (codeInput.value.length === 4) join();
    else $('#btn-create').click();
  });

  // Before every match, the host picks how it's won.
  const startWithMode = async (kind) => {
    const mode = await ui.chooseMode(store.get('gofish:mode', 'books'));
    if (!mode) return;
    store.set('gofish:mode', mode);
    conn?.send({ t: kind, mode });
  };

  // Lobby
  $('#btn-start').addEventListener('click', () => startWithMode('start'));
  $('#btn-leave-lobby').addEventListener('click', leaveRoom);
  $('#btn-add-bot').addEventListener('click', () => conn?.send({ t: 'addBot' }));
  $('#lobby-players').addEventListener('click', (e) => {
    const id = e.target.closest('[data-remove-bot]')?.dataset.removeBot;
    if (id) conn?.send({ t: 'removeBot', id });
  });
  for (const r of document.querySelectorAll('input[name="level"]')) {
    r.addEventListener('change', () => conn?.send({ t: 'botLevel', level: r.value }));
  }
  $('#btn-share').addEventListener('click', async () => {
    const code = lastRoom?.code;
    if (!code) return;
    const url = `${location.origin}/?room=${code}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Go Fish', text: `Join my Go Fish game! Room ${code}`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      ui.toast('Invite link copied!');
    } catch (err) {
      if (err?.name !== 'AbortError') ui.toast(url);
    }
  });

  // Table: tapping during animations fast-forwards them.
  $('#screen-table').addEventListener('click', (e) => {
    if (!busy || e.target.closest('.topbar')) return;
    fx.skipAll();
    e.stopPropagation();
  }, true);

  $('#hand').addEventListener('click', (e) => {
    const card = e.target.closest('.card');
    if (!card || !display) return;
    if (!myTurn()) {
      fx.shake(card.firstElementChild);
      ui.toast(display.status === 'playing' ? 'Wait for your turn.' : 'The game is over.');
      return;
    }
    if (pending) return;
    const r = rankOf(card.dataset.card);
    selectedRank = selectedRank === r ? null : r;
    fx.vibrate(8);
    render();
  });

  $('#seats').addEventListener('click', (e) => {
    const seat = e.target.closest('.seat');
    if (!seat || !display) return;
    if (!myTurn()) return;
    if (!selectedRank) {
      ui.toast('Pick a card from your hand first.');
      ui.shakeHand();
      return;
    }
    doAsk(seat.dataset.id);
  });

  $('#actions').addEventListener('click', (e) => {
    const b = e.target.closest('.ask-btn');
    if (b) doAsk(b.dataset.target);
  });

  $('#btn-skip').addEventListener('click', () => conn?.send({ t: 'skip' }));

  // Results
  $('#btn-rematch').addEventListener('click', () => startWithMode('rematch'));
  $('#btn-results-leave').addEventListener('click', leaveRoom);

  // Dialogs
  $('#btn-menu').addEventListener('click', () => $('#dlg-menu').showModal());
  $('#btn-log').addEventListener('click', () => {
    ui.renderLog(display?.log ?? []);
    $('#dlg-log').showModal();
  });
  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
    });
  }
  $('#btn-leave-game').addEventListener('click', () => {
    $('#dlg-menu').close();
    if (confirm('Leave this game? You won’t be able to rejoin it. (Just closing the tab keeps your seat.)')) leaveRoom();
  });
  for (const r of document.querySelectorAll('input[name="speed"]')) {
    r.addEventListener('change', () => {
      fx.settings.speed = r.value;
      store.set('gofish:settings', { ...fx.settings });
      applySettings();
    });
  }
  $('#opt-vibrate').addEventListener('change', (e) => {
    fx.settings.vibrate = e.target.checked;
    store.set('gofish:settings', { ...fx.settings });
    if (e.target.checked) fx.vibrate(20);
  });

  // Re-fan the hand when the screen size changes.
  let resizeTimer;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => render(), 120);
  });
}

function boot() {
  loadSettings();
  wire();
  const roomParam = new URLSearchParams(location.search).get('room')?.toUpperCase() ?? null;
  ui.initHome({ name: store.get('gofish:name', ''), code: roomParam });
  if (session?.code && session.name && (!roomParam || roomParam === session.code)) {
    connectTo(session.code, session.name, session.token);
  } else {
    if (session) store.del('gofish:session');
    session = null;
    ui.showScreen('home');
    if (roomParam) $('#name').focus();
  }
}

boot();
