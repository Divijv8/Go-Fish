import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, ask, answer, autoAnswer, skipTurn, redactEvent, newDeck, rankOf, currentPlayer,
  standingsOf, totalBooks, handSizeFor,
} from '../src/game.js';

// Deterministic RNG so failures are reproducible.
// Ask, then have the asked player answer honestly: one full move.
function play(state, askerId, targetId, rank) {
  const asked = ask(state, askerId, targetId, rank);
  if (asked.error) return asked;
  const answered = autoAnswer(state);
  if (answered.error) return answered;
  return { events: [...asked.events, ...answered.events] };
}

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const people = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));

// Build a hand-crafted state; deck is drawn from the END (pop).
function makeState(hands, deck = [], turnIndex = 0) {
  return {
    status: 'playing',
    players: hands.map((hand, i) => ({ id: `p${i}`, name: `P${i}`, hand: [...hand], books: [] })),
    deck: [...deck],
    turnIndex,
    log: [],
    standings: null,
  };
}

function allCards(state) {
  return [
    ...state.deck,
    ...state.players.flatMap((p) => p.hand),
    ...state.players.flatMap((p) => p.books.flatMap((r) => ['S', 'H', 'D', 'C'].map((s) => r + s))),
  ];
}

test('a new deck has 52 unique cards', () => {
  const deck = newDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck).size, 52);
});

test('deals 7 cards for 2-3 players and 5 for 4-6', () => {
  assert.equal(handSizeFor(2), 7);
  assert.equal(handSizeFor(3), 7);
  assert.equal(handSizeFor(4), 5);
  assert.equal(handSizeFor(6), 5);
  for (const n of [2, 3, 4, 5, 6]) {
    const { state, events } = createGame(people(n), mulberry32(n));
    const deal = events.find((e) => e.type === 'deal');
    for (const hand of Object.values(deal.hands)) assert.equal(hand.length, handSizeFor(n));
    assert.equal(allCards(state).length, 52);
    assert.equal(new Set(allCards(state)).size, 52);
  }
});

test('rejects too few or too many players', () => {
  assert.throws(() => createGame(people(1)));
  assert.throws(() => createGame(people(7)));
});

test('books dealt in the opening hand are collected immediately', () => {
  // Find a seed where someone is dealt four of a kind.
  for (let seed = 1; seed < 20000; seed++) {
    const { state, events } = createGame(people(2), mulberry32(seed));
    const book = events.find((e) => e.type === 'book');
    if (!book) continue;
    const p = state.players.find((x) => x.id === book.playerId);
    assert.ok(p.books.includes(book.rank));
    assert.ok(!p.hand.some((c) => rankOf(c) === book.rank));
    return;
  }
  assert.fail('no seed produced an opening book');
});

test('validates asks', () => {
  const s = makeState([['7H', '8C'], ['7S', '2D']], ['3C']);
  assert.match(play(s, 'p1', 'p0', '7').error, /not your turn/);
  assert.match(play(s, 'p0', 'p0', '7').error, /another player/);
  assert.match(play(s, 'p0', 'nobody', '7').error, /another player/);
  assert.match(play(s, 'p0', 'p1', '2').error, /rank you hold/);
  assert.match(play(s, 'p0', 'p1', 'Z').error, /rank you hold/);
});

test('cannot ask a player with no cards', () => {
  const s = makeState([['7H'], [], ['5D']], ['3C']);
  assert.match(play(s, 'p0', 'p1', '7').error, /no cards/);
});

test('a successful ask transfers all matching cards and keeps the turn', () => {
  const s = makeState([['7H', '8C'], ['7S', '7D', '2D']], ['3C']);
  const { events } = play(s, 'p0', 'p1', '7');
  assert.deepEqual(s.players[0].hand, ['7S', '7H', '7D', '8C']);
  assert.deepEqual(s.players[1].hand, ['2D']);
  assert.equal(currentPlayer(s).id, 'p0');
  assert.deepEqual(events.map((e) => e.type), ['ask', 'transfer', 'turn']);
});

test('go fish draws a card and passes the turn', () => {
  const s = makeState([['7H'], ['2D']], ['9C', '3C']);
  const { events } = play(s, 'p0', 'p1', '7');
  assert.deepEqual(s.players[0].hand, ['3C', '7H']);
  assert.equal(currentPlayer(s).id, 'p1');
  assert.deepEqual(events.map((e) => e.type), ['ask', 'gofish', 'draw', 'turn']);
  assert.equal(events[2].lucky, false);
});

test('fishing the asked rank is lucky and keeps the turn', () => {
  const s = makeState([['7H'], ['2D']], ['9C', '7C']);
  const { events } = play(s, 'p0', 'p1', '7');
  assert.equal(currentPlayer(s).id, 'p0');
  assert.equal(events.find((e) => e.type === 'draw').lucky, true);
});

test('go fish with an empty pile just passes the turn', () => {
  const s = makeState([['7H'], ['2D']], []);
  play(s, 'p0', 'p1', '7');
  assert.equal(currentPlayer(s).id, 'p1');
});

test('four of a kind becomes a book', () => {
  const s = makeState([['7H', '7C', '7D', '2S'], ['7S', '3D']], ['9C']);
  const { events } = play(s, 'p0', 'p1', '7');
  assert.deepEqual(s.players[0].books, ['7']);
  assert.deepEqual(s.players[0].hand, ['2S']);
  const book = events.find((e) => e.type === 'book');
  assert.equal(book.rank, '7');
  assert.equal(book.cards.length, 4);
});

test('a player who runs out of cards draws at the start of their turn', () => {
  // p0 completes a book with their last cards, so their hand is empty and they go again.
  const s = makeState([['7H', '7C', '7D'], ['7S', '3D']], ['9C']);
  const { events } = play(s, 'p0', 'p1', '7');
  assert.deepEqual(s.players[0].hand, ['9C']);
  assert.equal(currentPlayer(s).id, 'p0');
  const drawEvent = events.find((e) => e.type === 'draw');
  assert.equal(drawEvent.reason, 'empty');
});

test('a player with no cards and an empty pile is skipped', () => {
  // p0 takes p1's last card; turn later reaches p1, who is empty with no pile.
  const s = makeState([['7H', '2C'], ['7S'], ['2D', '9S']], [], 0);
  play(s, 'p0', 'p1', '7'); // p0 keeps turn
  const { events } = play(s, 'p0', 'p2', '7'); // go fish, empty pile, turn passes to p1 -> skipped -> p2
  assert.ok(events.some((e) => e.type === 'skip' && e.playerId === 'p1'));
  assert.equal(currentPlayer(s).id, 'p2');
});

test('skipTurn moves to the next player', () => {
  const s = makeState([['7H'], ['2D'], ['3S']], ['9C']);
  skipTurn(s);
  assert.equal(currentPlayer(s).id, 'p1');
});

test('the game ends when all 13 books are made, with tied places', () => {
  const s = makeState([['KH', 'KC', 'KD'], ['KS']], []);
  // Give everyone pre-made books so this ask completes the 13th.
  s.players[0].books = ['A', '2', '3', '4', '5', '6'];
  s.players[1].books = ['7', '8', '9', 'T', 'J', 'Q'];
  const { events } = play(s, 'p0', 'p1', 'K');
  assert.equal(s.status, 'finished');
  assert.equal(totalBooks(s), 13);
  const over = events.find((e) => e.type === 'gameover');
  assert.equal(over.standings[0].id, 'p0');
  assert.equal(over.standings[0].books, 7);

  const tie = makeState([[], []]);
  tie.players[0].books = ['A', '2'];
  tie.players[1].books = ['3', '4'];
  assert.deepEqual(standingsOf(tie).map((r) => r.place), [1, 1]);
});

// ---------- "first out" mode ----------

const emptyMode = (s) => Object.assign(s, { mode: 'empty' });

test('first out: handing over your last cards wins the game', () => {
  const s = emptyMode(makeState([['7H', '2C'], ['7S'], ['3D', '4D']], ['9C']));
  const { events } = play(s, 'p0', 'p1', '7');
  assert.equal(s.status, 'finished');
  const over = events.find((e) => e.type === 'gameover');
  assert.equal(over.mode, 'empty');
  assert.equal(over.winnerId, 'p1');
  assert.equal(over.standings[0].id, 'p1');
  assert.equal(over.standings[0].cards, 0);
});

test('first out: completing a book with your last cards wins', () => {
  const s = emptyMode(makeState([['7H', '7C', '7D'], ['7S', '3D']], ['9C']));
  const { events } = play(s, 'p0', 'p1', '7');
  assert.equal(events.find((e) => e.type === 'gameover').winnerId, 'p0');
  assert.deepEqual(s.players[0].hand, [], 'winner does not draw a new card');
});

test('first out: a lucky draw that completes a book can win', () => {
  const s = emptyMode(makeState([['7H', '7C', '7D'], ['2S', '3D']], ['9C', '7S']));
  const { events } = play(s, 'p0', 'p1', '7');
  assert.equal(events.find((e) => e.type === 'gameover').winnerId, 'p0');
});

test('first out: the game keeps going while everyone still has cards', () => {
  const s = emptyMode(makeState([['7H', '2C'], ['7S', '5D'], ['3D']], ['9C']));
  play(s, 'p0', 'p1', '7');
  assert.equal(s.status, 'playing');
});

test('first out: standings rank by fewest cards left, then books', () => {
  const s = emptyMode(makeState([[], ['2C', '3C'], ['4C'], ['5C']]));
  s.players[2].books = ['A'];
  const rows = standingsOf(s);
  assert.deepEqual(rows.map((r) => r.id), ['p0', 'p2', 'p3', 'p1']);
  assert.deepEqual(rows.map((r) => r.place), [1, 2, 3, 4]);
});

test('createGame stores the mode and rejects unknown ones', () => {
  assert.equal(createGame(people(2), mulberry32(1)).state.mode, 'books');
  assert.equal(createGame(people(2), mulberry32(1), { mode: 'empty' }).state.mode, 'empty');
  assert.throws(() => createGame(people(2), mulberry32(1), { mode: 'nope' }));
});

test('thousands of random "first out" games end with exactly one empty-handed winner', () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const rng = mulberry32(seed + 99);
    const n = 2 + (seed % 5);
    const { state } = createGame(people(n), rng, { mode: 'empty' });
    let moves = 0;
    while (state.status === 'playing') {
      const me = currentPlayer(state);
      const targets = state.players.filter((p) => p !== me && p.hand.length > 0);
      const target = targets[Math.floor(rng() * targets.length)];
      const rank = rankOf(me.hand[Math.floor(rng() * me.hand.length)]);
      const res = play(state, me.id, target.id, rank);
      assert.equal(res.error, undefined, `seed ${seed}: ${res.error}`);
      assert.equal(allCards(state).length, 52);
      assert.ok(++moves < 3000, `seed ${seed}: game did not end`);
    }
    const empties = state.players.filter((p) => p.hand.length === 0);
    assert.equal(empties.length, 1, `seed ${seed}: one player out`);
    assert.equal(state.standings[0].id, empties[0].id);
  }
});

test('redaction hides other hands and unlucky draws', () => {
  const { events } = createGame(people(3), mulberry32(7));
  const deal = redactEvent(events.find((e) => e.type === 'deal'), 'p1');
  assert.equal(deal.hands, undefined);
  assert.equal(deal.yours.length, 7);
  assert.deepEqual(Object.values(deal.sizes), [7, 7, 7]);

  const d = { type: 'draw', playerId: 'p0', card: '7H', reason: 'fish', lucky: false };
  assert.equal(redactEvent(d, 'p1').card, undefined);
  assert.equal(redactEvent(d, 'p0').card, '7H');
  assert.equal(redactEvent({ ...d, lucky: true }, 'p1').card, '7H');
});

test('thousands of random games always finish with all cards accounted for', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const rng = mulberry32(seed);
    const n = 2 + (seed % 5);
    const { state } = createGame(people(n), rng);
    let moves = 0;
    while (state.status === 'playing') {
      const me = currentPlayer(state);
      const targets = state.players.filter((p) => p !== me && p.hand.length > 0);
      const target = targets[Math.floor(rng() * targets.length)];
      const rank = rankOf(me.hand[Math.floor(rng() * me.hand.length)]);
      const res = play(state, me.id, target.id, rank);
      assert.equal(res.error, undefined, `seed ${seed}: ${res.error}`);
      assert.equal(allCards(state).length, 52, `seed ${seed}: card count`);
      assert.ok(++moves < 2000, `seed ${seed}: game did not end`);
    }
    assert.equal(totalBooks(state), 13);
    assert.equal(state.deck.length, 0);
    assert.ok(state.players.every((p) => p.hand.length === 0));
  }
});

// ---------- answering an ask ----------

test('asking opens a question; nothing moves until the asked player answers', () => {
  const s = makeState([['7H', '8C'], ['7S', '7D', '2D']], ['3C']);
  const { events } = ask(s, 'p0', 'p1', '7');
  assert.deepEqual(events.map((e) => e.type), ['ask']);
  assert.deepEqual(s.pending, { from: 'p0', to: 'p1', rank: '7' });
  assert.deepEqual(s.players[1].hand, ['7S', '7D', '2D']);
  assert.match(ask(s, 'p0', 'p1', '8').error, /Waiting for P1/);
});

test('the asked player must hand over every card of that rank', () => {
  const s = makeState([['7H', '8C'], ['7S', '7D', '2D']], ['3C']);
  ask(s, 'p0', 'p1', '7');
  assert.equal(answer(s, 'p0', []).error, "It's P1's turn to answer.");
  const cheat = answer(s, 'p1', []);
  assert.equal(cheat.code, 'NICE_TRY');
  assert.match(cheat.error, /Don't be smart/);
  assert.equal(answer(s, 'p1', ['7S']).code, 'GIVE_ALL');
  assert.equal(answer(s, 'p1', ['7S', '2D']).code, 'WRONG_CARD');
  assert.match(answer(s, 'p1', ['7C']).error, /don't have/);
  assert.ok(s.pending, 'still waiting after bad answers');

  const { events } = answer(s, 'p1', ['7D', '7S']);
  assert.deepEqual(events.map((e) => e.type), ['transfer', 'turn']);
  assert.equal(s.pending, null);
  assert.deepEqual(s.players[1].hand, ['2D']);
  assert.equal(currentPlayer(s).id, 'p0');
});

test('saying Go Fish when you have none sends the asker fishing', () => {
  const s = makeState([['7H'], ['2D']], ['9C', '3C']);
  ask(s, 'p0', 'p1', '7');
  const { events } = answer(s, 'p1', []);
  assert.deepEqual(events.map((e) => e.type), ['gofish', 'draw', 'turn']);
  assert.equal(currentPlayer(s).id, 'p1');
});

test('autoAnswer answers honestly and skipTurn drops an open question', () => {
  const s = makeState([['7H', '2C'], ['7S', '5D'], ['3D']], ['9C']);
  ask(s, 'p0', 'p1', '7');
  const { events } = autoAnswer(s, 'P1 was away.');
  assert.equal(events[0].type, 'transfer');
  assert.ok(s.log.includes('P1 was away.'));

  ask(s, 'p0', 'p2', '2');
  skipTurn(s);
  assert.equal(s.pending, null);
  assert.equal(currentPlayer(s).id, 'p1');
});
