// Computer players. Pure logic, no networking.
//
// Bots play fair: they see their own hand plus PUBLIC information only (who asked for what,
// who handed over what, who said "Go Fish", which books were made). They never look at
// other hands or unrevealed draws.
import { rankOf, findPlayer } from './game.js';

export const BOT_LEVELS = ['easy', 'smart'];
export const BOT_NAMES = ['Finn', 'Pearl', 'Skipper', 'Coral', 'Reef', 'Minnow', 'Kelp', 'Bubbles'];

/** Public memory shared by all bots in a room: ranks each player is known to hold / lack. */
export function newMemory() {
  return { has: {}, lacks: {} };
}

const add = (map, id, rank) => {
  const list = (map[id] ??= []);
  if (!list.includes(rank)) list.push(rank);
};
const remove = (map, id, rank) => {
  if (map[id]) map[id] = map[id].filter((r) => r !== rank);
};

/** Update memory from the (unredacted) events of one move, using only public facts. */
export function observe(mem, events) {
  for (const e of events) {
    switch (e.type) {
      case 'deal':
        mem.has = {};
        mem.lacks = {};
        break;
      case 'ask': // you can only ask for a rank you hold
        add(mem.has, e.from, e.rank);
        remove(mem.lacks, e.from, e.rank);
        break;
      case 'transfer': {
        const rank = rankOf(e.cards[0]);
        remove(mem.has, e.from, rank);
        add(mem.lacks, e.from, rank);
        add(mem.has, e.to, rank);
        remove(mem.lacks, e.to, rank);
        break;
      }
      case 'gofish':
        add(mem.lacks, e.to, e.rank);
        remove(mem.has, e.to, e.rank);
        break;
      case 'draw':
        // An unseen card could be anything, so what we knew they lacked may no longer hold.
        mem.lacks[e.playerId] = [];
        if (e.lucky) add(mem.has, e.playerId, rankOf(e.card));
        break;
      case 'book':
        for (const id of Object.keys(mem.has)) remove(mem.has, id, e.rank);
        for (const id of Object.keys(mem.lacks)) remove(mem.lacks, id, e.rank);
        break;
      default:
        break;
    }
  }
  return mem;
}

const pick = (list, rng) => list[Math.floor(rng() * list.length)];

/**
 * Decide what the bot asks for. Only call when it's this bot's turn.
 * @returns {{ targetId: string, rank: string }}
 */
export function chooseBotMove(state, botId, mem, level = 'smart', rng = Math.random) {
  const me = findPlayer(state, botId);
  const opponents = state.players.filter((p) => p.id !== botId && p.hand.length > 0);
  const counts = {};
  for (const c of me.hand) counts[rankOf(c)] = (counts[rankOf(c)] ?? 0) + 1;
  const myRanks = Object.keys(counts);

  if (level !== 'smart') {
    return { targetId: pick(opponents, rng).id, rank: rankOf(pick(me.hand, rng)) };
  }

  // 1. Someone is known to hold a rank I have: ask them (prefer the rank I'm closest to booking).
  //    Smart, not perfect: occasionally "forgets", so it doesn't feel like a machine.
  const known = [];
  for (const o of opponents) {
    for (const r of mem.has[o.id] ?? []) if (counts[r]) known.push({ targetId: o.id, rank: r, score: counts[r] });
  }
  if (known.length && rng() < 0.9) {
    const best = Math.max(...known.map((k) => k.score));
    const { targetId, rank } = pick(known.filter((k) => k.score === best), rng);
    return { targetId, rank };
  }

  // 2. Otherwise ask for the rank I hold most of, from the player with the most cards
  //    who isn't known to lack it.
  const ranked = [...myRanks].sort((a, b) => counts[b] - counts[a] || rng() - 0.5);
  for (const rank of ranked) {
    const candidates = opponents.filter((o) => !(mem.lacks[o.id] ?? []).includes(rank));
    if (!candidates.length) continue;
    const most = Math.max(...candidates.map((c) => c.hand.length));
    return { targetId: pick(candidates.filter((c) => c.hand.length === most), rng).id, rank };
  }

  // 3. Everyone is known to lack everything I have: any legal ask.
  return { targetId: pick(opponents, rng).id, rank: pick(ranked, rng) };
}

/** Roughly how long clients spend animating these events, so bots don't move mid-animation. */
export function animationMs(events) {
  let ms = 0;
  for (const e of events) {
    switch (e.type) {
      case 'deal': ms += 1500 + Object.values(e.hands).flat().length * 90; break;
      case 'ask': ms += 1100; break;
      case 'transfer': ms += 1300 + e.cards.length * 110; break;
      case 'gofish': ms += 1000; break;
      case 'draw': ms += e.lucky ? 2200 : 800; break;
      case 'book': ms += 2600; break;
      case 'turn': ms += 300; break;
      case 'skip': ms += 750; break;
      default: break;
    }
  }
  return ms;
}
