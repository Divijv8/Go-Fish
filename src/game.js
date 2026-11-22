// Pure Go Fish rules. No networking, no DOM, no Cloudflare APIs.
// Functions mutate the state object they are given and return the events that happened,
// so the room can save the state and the UI can animate the events.
//
// Cards are 2-character strings: rank + suit, e.g. "7H", "TS" (ten of spades), "AD".

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K'];
export const SUITS = ['S', 'H', 'D', 'C'];
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const TOTAL_BOOKS = RANKS.length;
const LOG_LIMIT = 60;

export const rankOf = (card) => card[0];
export const suitOf = (card) => card[1];

const RANK_NAMES = { A: 'Ace', T: '10', J: 'Jack', Q: 'Queen', K: 'King' };
export const rankName = (rank) => RANK_NAMES[rank] ?? rank;
export const rankPlural = (rank) => `${rankName(rank)}s`;
export const aRank = (rank) => `${rank === 'A' || rank === '8' ? 'an' : 'a'} ${rankName(rank)}`;

export function newDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(r + s);
  return deck;
}

export function shuffle(cards, rng = Math.random) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

export function sortHand(hand) {
  return hand.sort(
    (a, b) =>
      RANKS.indexOf(rankOf(a)) - RANKS.indexOf(rankOf(b)) ||
      SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)),
  );
}

export const handSizeFor = (playerCount) => (playerCount >= 4 ? 5 : 7);

/**
 * How the game is won:
 * - "books": play until all 13 books are made; most books wins.
 * - "empty": the first player whose hand runs out (for any reason) wins immediately.
 */
export const MODES = ['books', 'empty'];

/**
 * Start a new game.
 * @param {{id: string, name: string}[]} players in seat order
 * @param {() => number} rng
 * @param {{ mode?: 'books' | 'empty' }} options
 * @returns {{state: object, events: object[]}}
 */
export function createGame(players, rng = Math.random, { mode = 'books' } = {}) {
  if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    throw new Error(`Go Fish needs ${MIN_PLAYERS}-${MAX_PLAYERS} players.`);
  }
  if (new Set(players.map((p) => p.id)).size !== players.length) {
    throw new Error('Player ids must be unique.');
  }
  if (!MODES.includes(mode)) throw new Error(`Unknown mode: ${mode}`);

  const state = {
    mode,
    status: 'playing',
    players: players.map((p) => ({ id: p.id, name: p.name, hand: [], books: [] })),
    deck: shuffle(newDeck(), rng),
    turnIndex: Math.floor(rng() * players.length),
    log: [],
    standings: null,
    pending: null, // { from, to, rank } while the asked player decides what to give
  };
  const events = [];

  const perPlayer = handSizeFor(players.length);
  for (let round = 0; round < perPlayer; round++) {
    for (const p of state.players) p.hand.push(state.deck.pop());
  }
  for (const p of state.players) sortHand(p.hand);

  events.push({
    type: 'deal',
    hands: Object.fromEntries(state.players.map((p) => [p.id, [...p.hand]])),
  });
  addLog(state, `Dealt ${perPlayer} cards each. ${state.players[state.turnIndex].name} goes first.`);

  for (const p of state.players) collectBooks(state, p, events);
  beginTurn(state, events);
  return { state, events };
}

export const currentPlayer = (state) => state.players[state.turnIndex];
export const findPlayer = (state, id) => state.players.find((p) => p.id === id);
export const totalBooks = (state) => state.players.reduce((n, p) => n + p.books.length, 0);

/**
 * The current player asks another player for a rank. This only opens the question:
 * the asked player then answers with `answer` (hand over the cards, or say "Go Fish").
 * @returns {{error: string} | {events: object[]}}
 */
export function ask(state, askerId, targetId, rank) {
  if (state.status !== 'playing') return { error: 'The game is not in progress.' };
  const asker = currentPlayer(state);
  if (asker.id !== askerId) return { error: "It's not your turn." };
  if (state.pending) {
    return { error: `Waiting for ${findPlayer(state, state.pending.to)?.name ?? 'them'} to answer.` };
  }
  const target = findPlayer(state, targetId);
  if (!target || target === asker) return { error: 'Pick another player to ask.' };
  if (target.hand.length === 0) return { error: `${target.name} has no cards.` };
  if (!RANKS.includes(rank) || !asker.hand.some((c) => rankOf(c) === rank)) {
    return { error: 'You can only ask for a rank you hold.' };
  }

  state.pending = { from: asker.id, to: target.id, rank };
  addLog(state, `${asker.name} asked ${target.name} for ${rankPlural(rank)}.`);
  return { events: [{ type: 'ask', from: asker.id, to: target.id, rank }] };
}

/**
 * The asked player answers: `cards` are the cards they hand over, or [] for "Go Fish".
 * Honesty is enforced: you must hand over every card of the asked rank you hold.
 * @returns {{error: string, code?: string} | {events: object[]}}
 */
export function answer(state, responderId, cards) {
  if (state.status !== 'playing') return { error: 'The game is not in progress.' };
  const p = state.pending;
  if (!p) return { error: 'Nobody is asking you for anything right now.' };
  const target = findPlayer(state, p.to);
  const asker = findPlayer(state, p.from);
  if (responderId !== target.id) return { error: `It's ${target.name}'s turn to answer.` };
  if (!Array.isArray(cards)) return { error: 'Pick the cards to give.' };

  const picked = [...new Set(cards.map(String))];
  const held = target.hand.filter((c) => rankOf(c) === p.rank);
  if (picked.some((c) => !target.hand.includes(c))) return { error: "You don't have that card." };
  if (picked.some((c) => rankOf(c) !== p.rank)) {
    return { error: `${asker.name} asked for ${rankPlural(p.rank)}. Only give those.`, code: 'WRONG_CARD' };
  }
  if (picked.length === 0 && held.length > 0) {
    return { error: "Don't be smart, ik you have it. Give it to them! 😏", code: 'NICE_TRY' };
  }
  if (picked.length < held.length) {
    return { error: `You have ${held.length} ${rankPlural(p.rank)}. Give them all!`, code: 'GIVE_ALL' };
  }

  state.pending = null;
  const rank = p.rank;
  const events = [];

  if (held.length > 0) {
    target.hand = target.hand.filter((c) => rankOf(c) !== rank);
    asker.hand.push(...held);
    sortHand(asker.hand);
    events.push({ type: 'transfer', from: target.id, to: asker.id, cards: held });
    addLog(
      state,
      `${asker.name} took ${held.length === 1 ? aRank(rank) : `${held.length} ${rankPlural(rank)}`} from ${target.name}.`,
    );
    // "First out" mode: handing over your last cards empties your hand, so you win.
    if (checkGameOver(state, events)) return { events };
    collectBooks(state, asker, events);
    beginTurn(state, events); // same player goes again
    return { events };
  }

  events.push({ type: 'gofish', from: asker.id, to: target.id, rank });
  addLog(state, `${target.name} said "Go Fish!"`);

  if (state.deck.length > 0) {
    const card = draw(state, asker, events, 'fish', rank);
    collectBooks(state, asker, events);
    if (rankOf(card) !== rank) nextPlayer(state);
  } else {
    nextPlayer(state);
  }
  beginTurn(state, events);
  return { events };
}

/** Answer honestly on the asked player's behalf (bots, and players who are away). */
export function autoAnswer(state, note) {
  const p = state.pending;
  if (!p) return { error: 'Nothing to answer.' };
  const target = findPlayer(state, p.to);
  if (note) addLog(state, note);
  return answer(state, p.to, target.hand.filter((c) => rankOf(c) === p.rank));
}

/** Skip the current player's turn (e.g. they are offline). */
export function skipTurn(state) {
  if (state.status !== 'playing') return { error: 'The game is not in progress.' };
  const p = currentPlayer(state);
  state.pending = null; // an open question dies with the turn
  const events = [{ type: 'skip', playerId: p.id, reason: 'away' }];
  addLog(state, `${p.name}'s turn was skipped.`);
  nextPlayer(state);
  beginTurn(state, events);
  return { events };
}

/** Hide what a viewer shouldn't see in an event. */
export function redactEvent(event, viewerId) {
  if (event.type === 'deal') {
    const sizes = Object.fromEntries(Object.entries(event.hands).map(([id, h]) => [id, h.length]));
    return { type: 'deal', sizes, yours: event.hands[viewerId] ?? [] };
  }
  if (event.type === 'draw' && event.playerId !== viewerId && !event.lucky) {
    const { card, ...rest } = event;
    return rest;
  }
  return event;
}

export function standingsOf(state) {
  const empty = state.mode === 'empty';
  // Most books first; in "first out" mode, fewest cards left first (books break ties).
  const key = (r) => (empty ? [r.cards, -r.books] : [-r.books]);
  const rows = state.players
    .map((p) => ({ id: p.id, name: p.name, books: p.books.length, cards: p.hand.length }))
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return ka[0] - kb[0] || (ka[1] ?? 0) - (kb[1] ?? 0);
    });
  let place = 0;
  rows.forEach((row, i) => {
    const prev = rows[i - 1];
    const same = prev && key(prev).every((v, j) => v === key(row)[j]);
    if (!same) place = i + 1;
    row.place = place;
  });
  return rows;
}

// ---------- internals ----------

function addLog(state, text) {
  state.log.push(text);
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
}

function nextPlayer(state) {
  state.turnIndex = (state.turnIndex + 1) % state.players.length;
}

function draw(state, player, events, reason, askedRank = null) {
  const card = state.deck.pop();
  player.hand.push(card);
  sortHand(player.hand);
  const lucky = reason === 'fish' && rankOf(card) === askedRank;
  events.push({ type: 'draw', playerId: player.id, card, reason, lucky });
  if (lucky) addLog(state, `${player.name} fished the ${rankName(askedRank)} they asked for! They go again.`);
  else if (reason !== 'fish') addLog(state, `${player.name} drew a card.`);
  return card;
}

function collectBooks(state, player, events) {
  const counts = {};
  for (const c of player.hand) counts[rankOf(c)] = (counts[rankOf(c)] ?? 0) + 1;
  for (const rank of RANKS) {
    if (counts[rank] !== 4) continue;
    const cards = player.hand.filter((c) => rankOf(c) === rank);
    player.hand = player.hand.filter((c) => rankOf(c) !== rank);
    player.books.push(rank);
    events.push({ type: 'book', playerId: player.id, rank, cards });
    addLog(state, `${player.name} completed a book of ${rankPlural(rank)}!`);
  }
}

function checkGameOver(state, events) {
  if (state.status === 'finished') return true;

  if (state.mode === 'empty') {
    const out = state.players.find((p) => p.hand.length === 0);
    if (!out) return false;
    state.status = 'finished';
    state.standings = standingsOf(state);
    addLog(state, `${out.name} ran out of cards first and wins!`);
    events.push({ type: 'gameover', mode: 'empty', winnerId: out.id, standings: state.standings });
    return true;
  }

  if (totalBooks(state) < TOTAL_BOOKS) return false;
  state.status = 'finished';
  state.standings = standingsOf(state);
  const top = state.standings.filter((r) => r.place === 1);
  addLog(
    state,
    top.length === 1
      ? `${top[0].name} wins with ${top[0].books} books!`
      : `It's a tie between ${top.map((r) => r.name).join(' and ')}!`,
  );
  events.push({ type: 'gameover', mode: 'books', standings: state.standings });
  return true;
}

// Resolve automatic steps at the start of a turn until someone can actually ask.
function beginTurn(state, events) {
  for (let guard = 0; guard < 500; guard++) {
    if (checkGameOver(state, events)) return;
    const p = currentPlayer(state);

    if (p.hand.length === 0) {
      if (state.deck.length > 0) {
        draw(state, p, events, 'empty');
        collectBooks(state, p, events);
        continue; // re-check: now they have a card
      }
      events.push({ type: 'skip', playerId: p.id, reason: 'empty' });
      addLog(state, `${p.name} is out of cards.`);
      nextPlayer(state);
      continue;
    }

    const someoneToAsk = state.players.some((o) => o !== p && o.hand.length > 0);
    if (!someoneToAsk) {
      if (state.deck.length > 0) {
        draw(state, p, events, 'noTarget');
        collectBooks(state, p, events);
        nextPlayer(state);
        continue;
      }
      // Unreachable with a valid deck (the remaining cards would all be complete books),
      // but never leave the game stuck.
      state.status = 'finished';
      state.standings = standingsOf(state);
      events.push({ type: 'gameover', standings: state.standings });
      return;
    }

    events.push({ type: 'turn', playerId: p.id });
    return;
  }
  throw new Error('beginTurn did not settle');
}
