// Card helpers and the card DOM. Cards are "7H", "TS" (ten of spades), "AD", ...

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K'];
export const SUITS = ['S', 'H', 'D', 'C'];
export const rankOf = (c) => c[0];
export const suitOf = (c) => c[1];
export const isRed = (c) => c[1] === 'H' || c[1] === 'D';

const RANK_NAMES = { A: 'Ace', T: '10', J: 'Jack', Q: 'Queen', K: 'King' };
const SUIT_NAMES = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
export const rankName = (r) => RANK_NAMES[r] ?? r;
export const rankLabel = (r) => (r === 'T' ? '10' : r);
export const rankPlural = (r) => `${rankName(r)}s`;
export const aRank = (r) => `${r === 'A' || r === '8' ? 'an' : 'a'} ${rankName(r)}`;

export function sortHand(hand) {
  return hand.sort(
    (a, b) =>
      RANKS.indexOf(rankOf(a)) - RANKS.indexOf(rankOf(b)) ||
      SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)),
  );
}

// Pip positions (x%, y%) inside the pip area for number cards. Pips below the middle are upside-down.
const PIPS = {
  2: [[50, 0], [50, 100]],
  3: [[50, 0], [50, 50], [50, 100]],
  4: [[0, 0], [100, 0], [0, 100], [100, 100]],
  5: [[0, 0], [100, 0], [50, 50], [0, 100], [100, 100]],
  6: [[0, 0], [100, 0], [0, 50], [100, 50], [0, 100], [100, 100]],
  7: [[0, 0], [100, 0], [50, 25], [0, 50], [100, 50], [0, 100], [100, 100]],
  8: [[0, 0], [100, 0], [50, 25], [0, 50], [100, 50], [50, 75], [0, 100], [100, 100]],
  9: [[0, 0], [100, 0], [0, 33.3], [100, 33.3], [50, 50], [0, 66.6], [100, 66.6], [0, 100], [100, 100]],
  T: [[0, 0], [100, 0], [50, 16.6], [0, 33.3], [100, 33.3], [0, 66.6], [100, 66.6], [50, 83.3], [0, 100], [100, 100]],
};

const pip = (s, cls = '', style = '') =>
  `<svg class="pip ${cls}"${style ? ` style="${style}"` : ''}><use href="#suit-${s}"/></svg>`;

function faceHTML(card) {
  const r = rankOf(card);
  const s = suitOf(card);
  const label = rankLabel(r);
  const corner = `<span class="ix-r${label.length > 1 ? ' ten' : ''}">${label}</span>${pip(s, 'ix-s')}`;
  let middle;
  if (r === 'A') {
    middle = `<div class="ace">${pip(s, 'ace-pip')}</div>`;
  } else if ('JQK'.includes(r)) {
    middle = `<div class="court"><span class="court-letter">${r}</span>${pip(s, 'court-pip')}</div>`;
  } else {
    middle = `<div class="pips">${PIPS[r]
      .map(([x, y]) => pip(s, y > 50 ? 'flip' : '', `left:${x}%;top:${y}%`))
      .join('')}</div>`;
  }
  return `<div class="ix tl">${corner}</div>${middle}<div class="ix br">${corner}</div>`;
}

// Card backs carry the A&D monogram.
const BACK_HTML = '<div class="face back"><span class="emblem mono">A<span class="amp">&amp;</span>D</span></div>';

/** Build a card element. `card` may be null for an unknown (face-down) card. */
export function makeCard(card, { faceDown = false } = {}) {
  const el = document.createElement('div');
  el.className = 'card' + (faceDown ? ' down' : '');
  if (card) {
    el.dataset.card = card;
    el.classList.add(isRed(card) ? 'red' : 'black');
    el.setAttribute('aria-label', `${rankName(rankOf(card))} of ${SUIT_NAMES[suitOf(card)]}`);
  }
  el.innerHTML = `<div class="card-inner"><div class="face front">${card ? faceHTML(card) : ''}</div>${BACK_HTML}</div>`;
  return el;
}
