import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, ask, autoAnswer, currentPlayer, rankOf, standingsOf } from '../src/game.js';
import { newMemory, observe, chooseBotMove, animationMs } from '../src/bot.js';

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

function makeState(hands, deck = [], turnIndex = 0) {
  return {
    status: 'playing',
    players: hands.map((hand, i) => ({ id: `p${i}`, name: `P${i}`, hand: [...hand], books: [] })),
    deck: [...deck], turnIndex, log: [], standings: null,
  };
}

test('memory learns from asks, transfers, go-fish and books', () => {
  const m = newMemory();
  observe(m, [{ type: 'ask', from: 'p1', to: 'p0', rank: '7' }, { type: 'gofish', from: 'p1', to: 'p0', rank: '7' }]);
  assert.deepEqual(m.has.p1, ['7']);
  assert.deepEqual(m.lacks.p0, ['7']);

  observe(m, [{ type: 'transfer', from: 'p1', to: 'p2', cards: ['7H', '7S'] }]);
  assert.deepEqual(m.has.p1, []);
  assert.deepEqual(m.has.p2, ['7']);
  assert.deepEqual(m.lacks.p1, ['7']);

  observe(m, [{ type: 'book', playerId: 'p2', rank: '7', cards: [] }]);
  assert.deepEqual(m.has.p2, []);
  assert.deepEqual(m.lacks.p1, []);
});

test('memory forgets what a player lacked after they draw an unseen card', () => {
  const m = newMemory();
  observe(m, [{ type: 'gofish', from: 'p1', to: 'p0', rank: '7' }]);
  observe(m, [{ type: 'draw', playerId: 'p0', card: '7H', reason: 'fish', lucky: false }]);
  assert.deepEqual(m.lacks.p0, []);
  assert.equal(m.has.p0, undefined, 'an unlucky draw is private and must not be learned');
});

test('smart bot asks the player known to hold a rank it has', () => {
  const s = makeState([['7H', '2C'], ['9S'], ['3D']], ['4C']);
  const m = newMemory();
  observe(m, [{ type: 'ask', from: 'p2', to: 'p1', rank: '7' }]);
  // Pretend p2 still holds a 7 (memory is all the bot uses).
  let hits = 0;
  for (let i = 0; i < 50; i++) {
    const mv = chooseBotMove(s, 'p0', m, 'smart', mulberry32(i));
    if (mv.targetId === 'p2' && mv.rank === '7') hits++;
  }
  assert.ok(hits >= 40, `expected mostly 7s from p2, got ${hits}/50`);
});

test('smart bot avoids players known to lack a rank', () => {
  const s = makeState([['7H', '7C'], ['9S', '9D', '9C'], ['3D']], ['4C']);
  const m = newMemory();
  observe(m, [{ type: 'gofish', from: 'p2', to: 'p1', rank: '7' }]);
  for (let i = 0; i < 30; i++) {
    const mv = chooseBotMove(s, 'p0', m, 'smart', mulberry32(i));
    assert.equal(mv.rank, '7');
    assert.equal(mv.targetId, 'p2');
  }
});

test('bot moves are always legal; bot-only games always finish', () => {
  for (const level of ['easy', 'smart']) {
    for (let seed = 1; seed <= 400; seed++) {
      const rng = mulberry32(seed);
      const n = 2 + (seed % 5);
      const players = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
      const { state, events } = createGame(players, rng);
      const mem = observe(newMemory(), events);
      let moves = 0;
      while (state.status === 'playing') {
        const id = currentPlayer(state).id;
        const mv = chooseBotMove(state, id, mem, level, rng);
        const res = play(state, id, mv.targetId, mv.rank);
        assert.equal(res.error, undefined, `${level} seed ${seed}: ${res.error}`);
        observe(mem, res.events);
        assert.ok(++moves < 3000);
      }
    }
  }
});

test('smart bots beat easy bots most of the time', () => {
  let smartWins = 0;
  const games = 600;
  for (let seed = 1; seed <= games; seed++) {
    const rng = mulberry32(seed * 7);
    const players = [{ id: 'smart', name: 'S' }, { id: 'easy', name: 'E' }];
    const { state, events } = createGame(players, rng);
    const mem = observe(newMemory(), events);
    while (state.status === 'playing') {
      const id = currentPlayer(state).id;
      const mv = chooseBotMove(state, id, mem, id, rng);
      observe(mem, play(state, id, mv.targetId, mv.rank).events);
    }
    const top = standingsOf(state)[0];
    if (top.id === 'smart' && top.place === 1 && standingsOf(state)[1].books < top.books) smartWins++;
  }
  assert.ok(smartWins / games > 0.6, `smart win rate ${(smartWins / games).toFixed(2)}`);
  console.log(`  smart bot beat easy bot in ${((smartWins / games) * 100).toFixed(0)}% of games`);
});

test('animation estimate grows with what happened', () => {
  assert.equal(animationMs([]), 0);
  assert.ok(animationMs([{ type: 'book', cards: [] }]) > animationMs([{ type: 'turn' }]));
  assert.ok(animationMs([{ type: 'deal', hands: { a: Array(7).fill('2H'), b: Array(7).fill('3H') } }]) > 2000);
  assert.equal(rankOf('7H'), '7');
});
