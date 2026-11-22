// Rendering. Turns a "display" object into DOM, reusing elements so CSS transitions can run.
import { makeCard, sortHand, rankOf, rankLabel, rankPlural, aRank } from './cards.js';
import * as fx from './fx.js';

export const $ = (sel, root = document) => root.querySelector(sel);

// ---------- shared bits ----------

export function showScreen(name) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('active', s.id === `screen-${name}`);
  document.body.dataset.screen = name;
}

function hue(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}

function paintAvatar(el, name, bot = false) {
  const h = hue(name);
  el.style.background = `linear-gradient(135deg, hsl(${h} 72% 62%), hsl(${(h + 40) % 360} 62% 42%))`;
  el.querySelector('.initial').textContent = [...name][0]?.toUpperCase() ?? '?';
  el.classList.toggle('is-bot', bot);
}

const avatarHTML =
  '<span class="avatar"><span class="initial"></span><span class="bot-badge" title="Computer player"><svg><use href="#bot-icon"/></svg></span></span>';

let toastTimer;
export function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

let connTimer;
export function setReconnecting(on) {
  clearTimeout(connTimer);
  if (on) connTimer = setTimeout(() => ($('#conn').hidden = false), 700);
  else $('#conn').hidden = true;
}

// ---------- home ----------

export function initHome({ name, code }) {
  $('#name').value = name ?? '';
  if (code) $('#code').value = code;
  const deco = $('#deco');
  if (!deco.childElementCount) {
    ['AS', 'KH', '7D'].forEach((c, i) => {
      const el = makeCard(c);
      el.style.setProperty('--i', i);
      if (i === 1) el.classList.add('flipper');
      deco.append(el);
    });
  }
}

export function homeError(text) {
  const e = $('#home-error');
  e.textContent = text ?? '';
  if (text) fx.shake($('#home-form'));
}

export function setHomeBusy(busy, label) {
  for (const b of [$('#btn-create'), $('#btn-solo'), $('#btn-join')]) b.disabled = busy;
  $('#btn-create').textContent = busy && label ? label : 'Play with friends';
}

// ---------- lobby ----------

const lobbyEls = new Map();

export function renderLobby(msg) {
  const tiles = $('#lobby-code');
  if (tiles.dataset.code !== msg.code) {
    tiles.dataset.code = msg.code;
    tiles.innerHTML = [...msg.code].map((ch, i) => `<span class="tile" style="--i:${i}">${ch}</span>`).join('');
  }

  const list = $('#lobby-players');
  const ids = new Set(msg.players.map((p) => p.id));
  for (const [id, el] of lobbyEls) if (!ids.has(id)) { el.remove(); lobbyEls.delete(id); }
  msg.players.forEach((p, i) => {
    let li = lobbyEls.get(p.id);
    if (!li) {
      li = document.createElement('li');
      li.innerHTML = `${avatarHTML}<span class="lp-name"></span><span class="tags"></span>`;
      lobbyEls.set(p.id, li);
    }
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
    paintAvatar(li.querySelector('.avatar'), p.name, p.bot);
    li.querySelector('.lp-name').textContent = p.name;
    li.querySelector('.tags').innerHTML =
      (p.id === msg.creatorId ? '<span class="tag gold">host</span>' : '') +
      (p.id === msg.you ? '<span class="tag">you</span>' : '') +
      (p.bot ? `<span class="tag bot">${msg.botLevel === 'easy' ? 'easy' : 'smart'} bot</span>` : '') +
      (p.bot && msg.creatorId === msg.you
        ? `<button type="button" class="remove-bot" data-remove-bot="${p.id}" aria-label="Remove ${p.name}">×</button>`
        : '');
  });

  const isCreator = msg.creatorId === msg.you;
  const creator = msg.players.find((p) => p.id === msg.creatorId);
  const n = msg.players.length;
  const bots = msg.players.filter((p) => p.bot).length;
  const start = $('#btn-start');
  start.hidden = !isCreator;
  start.disabled = n < 2;
  const winner = voteWinner(tallyVotes(msg));
  start.textContent = n < 2
    ? 'Waiting for players…'
    : winner ? `Start game: ${MODE_SHORT[winner]} (${n} players)` : `Start game (${n} players)`;

  $('#bot-controls').hidden = !isCreator;
  $('#btn-add-bot').disabled = n >= 6;
  $('#level-seg').hidden = bots === 0;
  for (const r of document.querySelectorAll('input[name="level"]')) r.checked = r.value === msg.botLevel;

  renderVotes(msg);
  const fresh = renderChat(msg);

  $('#lobby-hint').textContent = isCreator
    ? n < 2
      ? 'Share the code, or add a computer player.'
      : n >= 6 ? 'The table is full. Deal them in!' : 'Start when everyone is in. Up to 6 players.'
    : `Waiting for ${creator?.name ?? 'the host'} to start the game…`;
  return { fresh };
}

const MODE_SHORT = { books: 'Most books', empty: 'First out' };

/** The mode with the most votes, or null for a tie / no votes. */
export function voteWinner(tally) {
  const b = tally.books.length;
  const e = tally.empty.length;
  return b === e ? null : b > e ? 'books' : 'empty';
}

/** Votes from people still in the room: { books: [players], empty: [players] }. */
export function tallyVotes(msg) {
  const out = { books: [], empty: [] };
  for (const p of msg.players) {
    const v = msg.votes?.[p.id];
    if (out[v]) out[v].push(p);
  }
  return out;
}

function renderVotes(msg) {
  const tally = tallyVotes(msg);
  for (const b of document.querySelectorAll('.vote-btn')) {
    const voters = tally[b.dataset.mode];
    const mine = msg.votes?.[msg.you] === b.dataset.mode;
    b.setAttribute('aria-pressed', String(mine));
    b.classList.toggle('mine', mine);
    b.classList.toggle('leading', voteWinner(tally) === b.dataset.mode);
    const count = b.querySelector('.vote-count');
    if (count.textContent !== String(voters.length)) {
      count.textContent = voters.length;
      fx.pop(count);
    }
    const box = b.querySelector('.vote-voters');
    const key = voters.map((p) => p.id).join(',');
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = voters.map(() => avatarHTML).join('');
      [...box.children].forEach((a, i) => {
        paintAvatar(a, voters[i].name);
        a.title = voters[i].name;
      });
    }
  }
}

const chatSeen = { code: null, ids: new Set() };

/** Render the quick-chat feed; returns messages that arrived since the last render. */
function renderChat(msg) {
  const list = $('#chat-list');
  if (chatSeen.code !== msg.code) {
    chatSeen.code = msg.code;
    chatSeen.ids = new Set(msg.chat.map((c) => c.id)); // what's already there isn't "new"
    list.replaceChildren();
  }
  const fresh = [];
  const ids = new Set(msg.chat.map((c) => c.id));
  for (const li of [...list.children]) if (!ids.has(li.dataset.id)) li.remove();
  for (const c of msg.chat) {
    if (list.querySelector(`[data-id="${c.id}"]`)) continue;
    const li = document.createElement('li');
    li.dataset.id = c.id;
    const mine = c.from === msg.you;
    li.className = mine ? 'mine' : '';
    li.innerHTML = `${mine ? '' : '<span class="chat-name"></span>'}<span class="chat-text"></span>`;
    if (!mine) li.querySelector('.chat-name').textContent = c.name;
    li.querySelector('.chat-text').textContent = c.text;
    if (!chatSeen.ids.has(c.id)) {
      li.classList.add('new');
      chatSeen.ids.add(c.id);
      fresh.push(c);
    }
    list.append(li);
  }
  list.classList.toggle('empty', msg.chat.length === 0);
  if (fresh.length) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  else list.scrollTop = list.scrollHeight;
  return fresh;
}

export function renderChatChips(lines) {
  const box = $('#chat-chips');
  if (box.childElementCount) return;
  box.innerHTML = lines.map((t, i) => `<button type="button" class="chip" data-chat="${i}">${escapeHTML(t)}</button>`).join('');
}

// ---------- table ----------

const seatEls = new Map();
const handEls = new Map();
const bookEls = new Map();
let lastLogText = '';
let lastStatus = '';

export const seatEl = (id) => seatEls.get(id);
export const meAnchor = () => $('#me-badge');
export const pondEl = () => $('#pond');
export const handEl = () => $('#hand');

export function pondTopRect() {
  const top = $('.pond-cards').lastElementChild;
  return fx.rectOf(top ?? $('#pond'));
}

export function tableCenterRect() {
  const r = fx.rectOf($('#pond'));
  return { left: r.left, top: r.top - 10, width: r.width, height: r.height };
}

export function bookTargetRect(playerId, you) {
  if (playerId === you) {
    const books = $('#my-books');
    const r = fx.rectOf(books);
    return { left: r.right - 30, top: r.top, width: 26, height: 36 };
  }
  return fx.rectOf(seatEls.get(playerId)?.querySelector('.meta-books') ?? $('#seats'));
}

export function setRoomCode(code) {
  $('#room-chip').textContent = `Room ${code}`;
}

export const MODE_LABELS = { books: 'Most books wins', empty: 'First out wins' };

export function setMode(mode) {
  const chip = $('#mode-chip');
  const text = MODE_LABELS[mode] ?? '';
  if (chip.textContent !== text) {
    chip.textContent = text;
    chip.dataset.mode = mode;
    fx.pop(chip);
  }
}

/**
 * Ask how this match is won. Resolves with 'books' | 'empty', or null if cancelled.
 * `tally` (optional) shows the lobby votes on each option.
 */
export function chooseMode(lastMode, tally = null) {
  const dlg = $('#dlg-mode');
  for (const b of dlg.querySelectorAll('.mode-option')) {
    b.classList.toggle('last', b.dataset.mode === lastMode);
    const voters = tally?.[b.dataset.mode] ?? [];
    const pill = b.querySelector('.vote-pill');
    pill.textContent = voters.length
      ? `${voters.length} vote${voters.length > 1 ? 's' : ''}: ${voters.map((p) => p.name).join(', ')}`
      : '';
    pill.hidden = !voters.length;
  }
  if (tally && tally.books.length !== tally.empty.length) {
    lastMode = tally.books.length > tally.empty.length ? 'books' : 'empty'; // focus the favourite
  }
  return new Promise((resolve) => {
    let picked = null;
    const onClick = (e) => {
      const opt = e.target.closest('.mode-option');
      if (!opt) return;
      picked = opt.dataset.mode;
      dlg.close();
    };
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('close', () => {
      dlg.removeEventListener('click', onClick);
      resolve(picked);
    }, { once: true });
    dlg.showModal();
    dlg.querySelector(`.mode-option[data-mode="${lastMode}"]`)?.focus();
  });
}

/** Remove my hand cards immediately (they continue as ghost cards) and return their rects. */
export function takeHandCards(cards) {
  return cards.map((c) => {
    const el = handEls.get(c);
    if (!el) return null;
    const rect = fx.rectOf(el);
    handEls.delete(c);
    el.remove();
    return rect;
  });
}

export function handCardEl(card) {
  return handEls.get(card);
}

/**
 * @param d display state
 * @param o { selectedRank, giveSel: Set of cards picked to give, busy, pending, spawn: { [card]: { from: rect, delay } }, newBook: rank, newBookFor: id }
 */
export function renderTable(d, o = {}) {
  const myTurn = d.status === 'playing' && d.turnId === d.you;
  renderSeats(d, o, myTurn);
  renderPond(d);
  renderMe(d, o, myTurn);
  renderHand(d, o, myTurn);
  renderStatus(d, o, myTurn);
  renderActions(d, o, myTurn);

  const last = d.log.at(-1) ?? '';
  if (last !== lastLogText) {
    lastLogText = last;
    const ll = $('#last-log');
    ll.textContent = last;
    ll.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: fx.dur(350) || 1 });
  }
}

function renderSeats(d, o, myTurn) {
  const box = $('#seats');
  const others = d.players.filter((p) => p.id !== d.you);
  box.classList.toggle('many', others.length > 3);
  const ids = new Set(others.map((p) => p.id));
  for (const [id, el] of seatEls) if (!ids.has(id)) { el.remove(); seatEls.delete(id); }

  others.forEach((p, i) => {
    let el = seatEls.get(p.id);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'seat';
      el.dataset.id = p.id;
      el.innerHTML = `${avatarHTML}<span class="seat-name"></span><span class="mini-fan"></span>
        <span class="seat-meta"><span class="meta-cards"><b class="n-cards">0</b> cards</span>
        <span class="meta-books" title="Books"><svg><use href="#book-icon"/></svg><b class="n-books">0</b></span></span>
        <span class="offline-tag">offline</span>`;
      seatEls.set(p.id, el);
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] ?? null);
    paintAvatar(el.querySelector('.avatar'), p.name, p.bot);
    el.querySelector('.seat-name').textContent = p.name;
    el.classList.toggle('turn', d.status === 'playing' && d.turnId === p.id);
    el.classList.toggle('offline', !p.connected);
    el.classList.toggle('empty', p.handSize === 0);
    el.classList.toggle('targetable', myTurn && !d.pending && !!o.selectedRank && !o.busy && !o.pending && p.handSize > 0);
    el.classList.toggle('asked', d.status === 'playing' && d.pending?.to === p.id);
    el.setAttribute('aria-label', `${p.name}${p.bot ? ' (computer)' : ''}, ${p.handSize} cards, ${p.books.length} books`);

    const fan = el.querySelector('.mini-fan');
    const n = Math.min(p.handSize, 9);
    while (fan.childElementCount > n) fan.lastElementChild.remove();
    while (fan.childElementCount < n) fan.append(document.createElement('i'));
    [...fan.children].forEach((m, j) => {
      m.className = 'mini';
      m.style.setProperty('--i', j);
      m.style.setProperty('--n', n);
    });

    const nc = el.querySelector('.n-cards');
    if (nc.textContent !== String(p.handSize)) nc.textContent = p.handSize;
    const nb = el.querySelector('.n-books');
    if (nb.textContent !== String(p.books.length)) {
      const grew = Number(nb.textContent) < p.books.length;
      nb.textContent = p.books.length;
      if (grew) fx.pop(el.querySelector('.meta-books'));
    }
  });
}

function seeded(k) {
  const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function renderPond(d) {
  const wrap = $('.pond-cards');
  const n = Math.min(d.deckCount, 14);
  while (wrap.childElementCount > n) wrap.lastElementChild.remove();
  while (wrap.childElementCount < n) {
    const i = wrap.childElementCount;
    const c = makeCard(null, { faceDown: true });
    c.classList.add('pond-card');
    const x = (seeded(i * 3 + 1) - 0.5) * 1.7;
    const y = (seeded(i * 3 + 2) - 0.5) * 0.75;
    const r = (seeded(i * 3 + 3) - 0.5) * 90;
    c.style.transform = `translate(calc(-50% + ${x} * var(--cw)), calc(-50% + ${y} * var(--cw))) rotate(${r}deg)`;
    wrap.append(c);
  }
  const count = $('.pond-count span');
  count.textContent = d.deckCount > 0 ? `${d.deckCount} in the pond` : 'The pond is empty';
  $('#pond').classList.toggle('dry', d.deckCount === 0);
}

function renderMe(d, o, myTurn) {
  const me = d.players.find((p) => p.id === d.you);
  const badge = $('#me-badge');
  if (me) {
    paintAvatar(badge.querySelector('.avatar'), me.name);
    badge.querySelector('.me-name').textContent = me.name;
  }
  badge.classList.toggle('turn', myTurn);
  badge.classList.toggle('asked', isAnswering(d));

  const box = $('#my-books');
  const books = me?.books ?? [];
  const set = new Set(books);
  for (const [rank, el] of bookEls) if (!set.has(rank)) { el.remove(); bookEls.delete(rank); }
  for (const rank of books) {
    if (bookEls.has(rank)) continue;
    const el = document.createElement('span');
    el.className = 'book-chip';
    el.textContent = rankLabel(rank);
    el.title = `Book of ${rankPlural(rank)}`;
    if (o.newBook === rank && o.newBookFor === d.you) el.classList.add('pop');
    bookEls.set(rank, el);
    box.append(el);
  }
}

/** Is someone asking me for cards right now? */
export const isAnswering = (d) => d?.status === 'playing' && d.pending?.to === d.you;

function renderHand(d, o, myTurn) {
  const hand = d.hand;
  const answering = isAnswering(d);
  const box = $('#hand');
  const sorted = sortHand([...hand]);
  const present = new Set(sorted);
  const spawn = o.spawn ?? {};

  for (const [id, el] of handEls) {
    if (present.has(id)) continue;
    handEls.delete(id);
    el.animate([{ opacity: 1 }, { opacity: 0, transform: `${el.style.transform} translateY(30px) scale(.8)` }], { duration: fx.dur(250) || 1 })
      .finished.catch(() => {}).then(() => el.remove());
  }

  const created = [];
  for (const id of sorted) {
    if (handEls.has(id)) continue;
    const el = makeCard(id, { faceDown: !!spawn[id] });
    box.append(el);
    handEls.set(id, el);
    created.push(id);
  }

  // New cards start where they came from (pond, another player), then glide into the fan.
  const boxRect = box.getBoundingClientRect();
  for (const id of created) {
    const el = handEls.get(id);
    const s = spawn[id];
    if (s?.from) {
      const cw = el.offsetWidth;
      const ch = el.offsetHeight;
      const baseX = boxRect.left + boxRect.width / 2;
      const baseY = boxRect.top + HAND_TOP + ch / 2;
      const fx0 = s.from.left + s.from.width / 2 - baseX;
      const fy0 = s.from.top + s.from.height / 2 - baseY;
      el.style.transition = 'none';
      el.style.transform = `translate(${fx0}px, ${fy0}px) rotate(-24deg) scale(${Math.max(0.35, s.from.width / cw)})`;
      el.getBoundingClientRect(); // commit the start position
      el.style.transition = '';
      el.style.transitionDelay = `${fx.dur(s.delay ?? 0)}ms`;
      setTimeout(() => {
        el.classList.remove('down');
        el.style.transitionDelay = '';
      }, fx.dur((s.delay ?? 0) + 160));
    } else {
      el.classList.add('appear');
    }
  }

  // Order DOM so later cards sit on top.
  sorted.forEach((id) => box.append(handEls.get(id)));
  box.classList.toggle('mine', ((myTurn && !d.pending) || answering) && !o.busy && !o.pending);
  box.classList.toggle('choosing', !!o.selectedRank || answering);
  layoutHand(sorted, o.selectedRank, o.giveSel);
}

const HAND_TOP = 26;

export function layoutHand(sorted = [...handEls.keys()], selectedRank = null, picked = null) {
  const box = $('#hand');
  const n = sorted.length;
  if (!n) return;
  const W = box.clientWidth;
  const cw = handEls.get(sorted[0]).offsetWidth;
  const usable = Math.max(0, W - cw - 20);
  const spacing = n > 1 ? Math.min(cw * 0.6, usable / (n - 1)) : 0;
  const mid = (n - 1) / 2;
  const maxRot = Math.min(13, n * 1.9);
  const arc = Math.min(16, n * 2.2);
  sorted.forEach((id, i) => {
    const el = handEls.get(id);
    const t = n > 1 ? (i - mid) / mid : 0;
    const selected = (selectedRank && rankOf(id) === selectedRank) || !!picked?.has(id);
    const x = (i - mid) * spacing;
    const y = t * t * arc - (selected ? cw * 0.34 : 0);
    const r = t * maxRot;
    el.style.transform = `translate(${x}px, ${y}px) rotate(${r}deg)`;
    el.style.zIndex = String(i + 1);
    el.classList.toggle('selected', !!selected);
  });
}

function renderStatus(d, o, myTurn) {
  const st = $('#status');
  let text = '';
  const pend = d.status === 'playing' ? d.pending : null;
  const nameOf = (id) => d.players.find((x) => x.id === id);
  if (d.status === 'finished') text = 'Game over';
  else if (pend) {
    const asker = nameOf(pend.from);
    const target = nameOf(pend.to);
    if (pend.to === d.you) {
      const n = o.giveSel?.size ?? 0;
      text = o.pending ? 'Answering…' : n ? `Giving ${n}… tap Give when ready` : `${asker?.name ?? 'Someone'} wants your ${rankPlural(pend.rank)}!`;
    } else if (pend.from === d.you) {
      text = target?.connected === false ? `Waiting for ${target.name} (offline)…` : `Waiting for ${target?.name ?? 'them'} to answer…`;
    } else {
      text = `${target?.name ?? 'Someone'} is checking for ${rankPlural(pend.rank)}…`;
    }
  } else if (myTurn) {
    text = o.pending ? 'Asking…' : o.selectedRank ? `Who has ${rankPlural(o.selectedRank)}? Tap a player` : 'Your turn! Pick a card';
  } else if (d.turnId) {
    const p = d.players.find((x) => x.id === d.turnId);
    text = p ? (p.connected ? `${p.name} is thinking…` : `Waiting for ${p.name} (offline)`) : '';
  }
  st.classList.toggle('mine', ((myTurn && !pend) || isAnswering(d)) && !o.busy);
  st.style.visibility = text ? 'visible' : 'hidden';
  if (text !== lastStatus) {
    lastStatus = text;
    st.querySelector('.status-text').textContent = text;
    st.animate([{ transform: 'scale(.92)', opacity: 0.4 }, { transform: 'scale(1)', opacity: 1 }], { duration: fx.dur(380) || 1, easing: fx.SPRING });
  }
  const current = d.players.find((x) => x.id === d.turnId);
  $('#btn-skip').hidden = !(d.status === 'playing' && d.creatorId === d.you && current && !current.connected && current.id !== d.you);
}

function renderActions(d, o, myTurn) {
  const box = $('#actions');
  if (isAnswering(d) && !o.busy && !o.pending) return renderAnswer(box, d.pending.rank, o.giveSel?.size ?? 0);
  box.classList.remove('answer');
  const show = myTurn && !d.pending && !!o.selectedRank && !o.busy && !o.pending;
  const targets = d.players.filter((p) => p.id !== d.you && p.handSize > 0);
  const key = show ? `${o.selectedRank}|${targets.map((t) => t.id).join(',')}` : '';
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = show
      ? targets.map((p, i) => `<button type="button" class="ask-btn" data-target="${p.id}" style="--i:${i}">${avatarHTML}<span>Ask ${escapeHTML(p.name)}</span></button>`).join('')
      : '';
    box.querySelectorAll('.ask-btn').forEach((b) => {
      const p = targets.find((t) => t.id === b.dataset.target);
      paintAvatar(b.querySelector('.avatar'), p.name, p.bot);
    });
  }
  box.classList.toggle('show', show);
}

/** Someone asked me: "Give" (the cards I picked) or "Go Fish!". */
function renderAnswer(box, rank, n) {
  const key = `answer|${rank}`;
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = `<button type="button" class="ask-btn give-btn" style="--i:0"></button>
      <button type="button" class="ask-btn fish-btn" style="--i:1"><svg aria-hidden="true"><use href="#fish"/></svg>Go Fish!</button>`;
  }
  const give = box.querySelector('.give-btn');
  const label = n ? `Give ${n === 1 ? aRank(rank) : `${n} ${rankPlural(rank)}`}` : `Tap your ${rankPlural(rank)} to give`;
  if (give.textContent !== label) give.textContent = label;
  give.classList.toggle('waiting', n === 0);
  give.setAttribute('aria-disabled', String(n === 0));
  box.classList.add('show', 'answer');
}

function escapeHTML(s) {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export function resetTable() {
  for (const m of [seatEls, handEls, bookEls]) {
    for (const el of m.values()) el.remove();
    m.clear();
  }
  $('.pond-cards').replaceChildren();
  lastLogText = '';
  lastStatus = '';
}

export function shakeHand() {
  fx.shake($('#hand'));
}

// ---------- log & results ----------

export function renderLog(log) {
  $('#log-list').innerHTML = log.map((l) => `<li>${escapeHTML(l)}</li>`).reverse().join('');
}

/** Shows the results; returns true if I'm among the winners. */
export function showResults(d) {
  const rows = d.standings ?? [];
  const empty = d.mode === 'empty';
  const winners = rows.filter((r) => r.place === 1);
  const iWon = winners.some((w) => w.id === d.you);
  $('#results-eyebrow').textContent = `Game over · ${MODE_LABELS[d.mode] ?? ''}`;
  $('#results-title').textContent = empty
    ? iWon ? 'You went out first!' : `${winners[0]?.name ?? 'Someone'} went out first!`
    : winners.length > 1 ? (iWon ? 'You tied for the win!' : "It's a tie!") : iWon ? 'You win!' : `${winners[0]?.name ?? 'Someone'} wins!`;
  const medals = ['🥇', '🥈', '🥉'];
  $('#standings').innerHTML = rows.map((r, i) => {
    const p = d.players.find((x) => x.id === r.id);
    const books = (p?.books ?? []).map((b) => `<span class="mini-book">${rankLabel(b)}</span>`).join('');
    const count = empty
      ? `<b class="st-count cards">${r.cards === 0 ? 'out!' : `${r.cards} left`}</b>`
      : `<b class="st-count">${r.books}</b>`;
    return `<li class="${r.place === 1 ? 'winner' : ''}" style="--i:${i}">
      <span class="place">${medals[r.place - 1] ?? r.place}</span>
      <span class="st-name">${escapeHTML(r.name)}${r.id === d.you ? ' <small>(you)</small>' : ''}</span>
      <span class="st-books">${books}</span>
      ${count}</li>`;
  }).join('');
  const isCreator = d.creatorId === d.you;
  const creator = d.players.find((p) => p.id === d.creatorId);
  $('#btn-rematch').hidden = !isCreator;
  $('#results-hint').textContent = isCreator ? '' : `Waiting for ${creator?.name ?? 'the host'} to start a rematch…`;
  $('#results').hidden = false;
  fx.confetti(iWon ? 180 : 90);
  return iWon;
}

export function hideResults() {
  $('#results').hidden = true;
}
