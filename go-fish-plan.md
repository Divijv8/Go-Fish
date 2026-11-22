# Go Fish (Cloudflare) — Project Plan

A small multiplayer Go Fish card game for me, my girlfriend, and maybe 1-2 friends. Runs entirely on Cloudflare's free plan. No cost.

## 1. Goals and non-goals

**Goals**
- Play Go Fish online with 2 players, scaling to 3-6 (6 is the classic limit).
- Zero cost: everything on Cloudflare's free plan, no paid libraries.
- Join with a short room code, no signup.
- Works in a browser on laptop and phone (mobile first).
- Survives phones going to the background, refreshes, and players dropping out.

**Non-goals**
- Ads, monetization, accounts, leaderboards.
- Public matchmaking, bots, anti-cheat.
- Native apps.

## 2. Is it free?

Everything runs on one Cloudflare Worker: it serves the web page and hosts the game rooms.

| Piece | Cloudflare product | Free plan limit | Our expected usage |
|---|---|---|---|
| Web page (HTML/CSS/JS) | Workers Static Assets | Static asset requests are free | Not counted |
| Room creation, WebSocket connects | Workers | 100,000 requests/day, 10 ms CPU per request | A handful per game |
| Game rooms | Durable Objects (SQLite-backed) | 100,000 requests/day (includes WebSocket messages, billed at 20:1) | ~20-30 requests per game |
| Room "awake" time | Durable Objects duration | 13,000 GB-s/day | See below |
| Room state | Durable Objects storage | Small free allowance | A few KB per room |

**Duration math:** a Durable Object is billed as 128 MB (0.125 GB) for every second it is awake. 13,000 GB-s / 0.125 GB = 104,000 s ≈ **29 hours of awake room time per day**. A 1-hour game uses ~450 GB-s (~3.5%) even with no hibernation. With the WebSocket Hibernation API it's close to zero.

**CPU math:** validating a move and sending 4 small JSON messages takes well under 1 ms. Waiting for players doesn't count as CPU time.

**If a limit is ever hit:** on the free plan, requests fail until the daily reset. There's no bill and no card on file.

Confirm current limits on Cloudflare's Workers and Durable Objects pricing pages before relying on them.

## 3. How it works (architecture)

```
Phone (girlfriend) ─┐
Laptop (me)        ─┼── WebSocket ──>  Cloudflare Worker  ──>  Durable Object "room K7QM"
Phone (friend)     ─┘                  (serves page,            (game state + rules,
                                        routes to room)          one per room)
```

- **One Durable Object per room.** It holds the deck, all hands, books, and whose turn it is, and it is the only thing that changes game state.
- **Room code → room.** The Worker generates a short code (e.g. `K7QM`) and maps it to a room with `idFromName(code)`.
- **Players send intents** ("ask Player 2 for 7s"). The room validates, updates state, and sends each player their own view.
- **Each player only receives what they should see:** their own hand, other players' hand sizes, books, deck count, whose turn, and the game log. No browser ever holds anyone else's cards.
- **No host player.** The room creator can start the game, but nobody's browser is the server. Anyone, including the creator, can leave and rejoin without ending the game.

### Key implementation rules
- **Use the WebSocket Hibernation API** (`ctx.acceptWebSocket()`, not `ws.accept()`), so the room sleeps between moves.
- **Keep-alive pings use `setWebSocketAutoResponse()`**, so pings don't wake the room.
- **Save state to Durable Object storage after every change.** Hibernation clears memory, so the room must reload its state from storage when it wakes.
- **Store each socket's player ID with `ws.serializeAttachment()`** so the room knows who's who after waking.
- **Send the full per-player view after every change**, not partial updates. It's tiny and keeps everyone in sync.
- **Clean up idle rooms:** set an alarm (e.g. 2 hours after the last activity) that deletes the room's storage.

## 4. Tech stack

- **Language:** vanilla JavaScript (ES modules). No framework.
- **Server:** Cloudflare Workers + Durable Objects.
- **Networking:** plain browser WebSockets.
- **UI:** HTML + CSS cards with CSS 3D effects and the Web Animations API (see section 14).
- **Hosting:** the same Worker serves the static files via Workers Static Assets, on a free `*.workers.dev` URL.
- **Tooling:** VS Code, Git, Node, Wrangler (Cloudflare's CLI). `wrangler dev` runs everything locally, including Durable Objects.

## 5. File structure

```
go-fish/
├── wrangler.jsonc        # Worker config, Durable Object binding, static assets
├── package.json
├── public/               # static files served to the browser
│   ├── index.html
│   ├── style.css
│   └── js/
│       ├── main.js       # wires everything together
│       ├── net.js        # WebSocket connect / reconnect
│       └── ui.js         # rendering, event handlers
├── src/
│   ├── worker.js         # routes: create room, WebSocket upgrade to room
│   ├── room.js           # GameRoom Durable Object
│   └── game.js           # pure game logic, no networking, no DOM
└── tests/
    └── game.test.js      # logic tests (run in Node)
```

Keep `game.js` pure so it can be tested without Cloudflare or a browser.

## 6. Game rules to implement

- 2-6 players. Deal 7 cards each for 2-3 players, 5 each for 4+.
- Check for books right after dealing (a dealt hand can already hold four of a kind).
- Turn: ask one other player for a rank you already hold.
- **The asked player answers by hand:** they tap each card of that rank and press Give, or press Go Fish. The room checks the answer: saying Go Fish while holding the rank is refused ("Don't be smart, ik you have it. Give it to them! 😏"), and so is handing over only some of them. Bots answer by themselves; a player who is offline is answered for (honestly) after 6 s, and one who is here but idle after 90 s.
- If they have it, they give you all cards of that rank, and you go again.
- If not, "Go Fish": draw one card. If it's the rank you asked for, go again. Otherwise the turn passes.
- Four of a kind forms a book, which is laid down.
- A player can run out of cards on someone else's turn. A player with an empty hand draws (if the pile has cards) at the start of their turn.
- A player with an empty hand and an empty pile is out for the rest of the game.
- **How you win is chosen by the host before every match** (on Start and on Play again):
  - **Most books:** the game ends when all 13 books are made. Most books wins; ties are allowed.
  - **First out:** the first player whose hand becomes empty wins immediately, whether they handed over their last cards or used them to complete a book. Others are ranked by fewest cards left, then books.

## 7. Game state (in the room)

```js
{
  code: "K7QM",
  status: "lobby" | "playing" | "finished",
  creatorId,
  players: [{ id, token, name, hand: [], books: [], connected: true }],
  deck: [],
  turnIndex: 0,
  log: [],
  lastActivity: 1732262400000
}
```

## 8. Message protocol

Every message includes a protocol version `v`. If it doesn't match, the client shows "New version available, please refresh."

**Client → Room**
- `join { name, token? }`: a new player, or a returning one with a saved token
- `start { mode }` (creator only; `mode` is `"books"` or `"empty"`)
- `ask { targetId, rank }`: opens a question; the game waits for the target's `answer`
- `answer { cards }` (only the asked player): the cards handed over, or `[]` for "Go Fish"
- `vote { mode }` (lobby): vote `"books"` or `"empty"`, or `null` to take the vote back. Saved in the room. On Start, a clear winner is used straight away; on a tie or no votes (and on rematch) the host picks, with the tally shown
- `chat { i }` (lobby): send preset quick-chat line number `i`; the room keeps the last 15 so reconnecting players see them, at most one per 0.9 s
- `react { emoji }`: one of a fixed set of emoji; relayed to everyone, never stored, at most one per 0.6 s
- `skip` (creator only, when the current player is offline)
- `rematch { mode }` (creator only)
- `addBot`, `removeBot { id }`, `botLevel { level }` (creator only, in the lobby)
- `leave`
- Plain-text `ping` every 25 s; the room auto-answers `pong` without waking up.

**Room → Client**
- `welcome { playerId, token }`: the client saves the token in `localStorage` for reconnecting
- `room { code, status, creatorId, you, players: [{ id, name, connected, handSize, books }], hand, deckCount, turnId, pending, log, standings, events }` (`pending` is `{ from, to, rank }` while an ask is waiting for its answer; also `votes { playerId: mode }` and, in the lobby, `chat [{ id, from, name, text, at }]`): one message for lobby, game and game over. `events` lists what just happened (`deal`, `ask`, `transfer`, `gofish`, `draw`, `book`, `turn`, `skip`, `gameover`), already redacted for that player, so the UI can animate it (see section 14)
- `react { from, emoji }`: show that emoji in a thought cloud over that player
- `error { code, message, fatal }`: `fatal` means stop reconnecting (room gone, full, already started)

**HTTP**
- `POST /api/rooms` → `{ code }` creates a room
- `GET /ws/:code` → WebSocket upgrade to that room

The room validates every `ask`: it must be that player's turn, no other ask can be waiting, the target must be a valid player with cards, and the rank must be in the asker's hand. It validates every `answer`: only the asked player, only cards they hold of the asked rank, and all of them (`NICE_TRY`, `GIVE_ALL`, `WRONG_CARD` errors otherwise).

Protocol version is **5** (4: two-step asks and reactions; 5: lobby votes and quick chat).

## 9. Milestones

1. **Game logic (no UI):** deck, deal, ask/go-fish, books, win check. Test in Node.
2. **Local UI:** play hot-seat on one screen to verify the flow.
3. **Worker + Durable Object:** create a room, connect two tabs over WebSocket in `wrangler dev`, exchange a test message.
4. **Wire logic to the room:** room-authoritative state, per-player views, saved to storage.
5. **Lobby:** names, 2-6 players, creator starts the game.
6. **Reconnect:** saved token, rejoin the same seat after refresh or a phone going to the background.
7. **Animation and polish:** everything in section 14, then the mobile layout. Test on a real low-end phone.
8. **Deploy:** `wrangler deploy` to `*.workers.dev`, test with real devices on Wi-Fi and mobile data.

## 10. Edge cases to handle

- Joining a code that was never created: reject. (`idFromName` would otherwise create an empty room.)
- Joining a full room, or one that already started (unless rejoining with a valid token).
- Duplicate or empty names.
- Player disconnects mid-game: mark them disconnected and keep their seat. If it's their turn, show "Waiting for X…" and let the creator skip them.
- Phone goes to the background: auto-reconnect with the saved token when the tab returns.
- Empty draw pile: players keep asking until all books are made.
- Player with an empty hand and an empty pile: skip their turn.
- Room wakes from hibernation: reload state from storage before handling the message.
- Idle room: an alarm deletes it after a period of no activity.

## 11. Testing plan

- Unit tests for `game.js` (dealing counts, books on deal, book detection, turn passing, empty hands, end condition).
- Two browser tabs against `wrangler dev`.
- Refresh a tab mid-game and confirm it rejoins the same seat.
- Laptop + phone on the same Wi-Fi, then phone on mobile data.
- Lock the phone or switch apps mid-game and confirm it reconnects.
- 3-6 players once 2 players works.

## 12. Stretch goals

- Sound effects.
- Custom card backs and table themes.
- Spectator mode.

## 12b. Computer players (built)

- **Home → "Play vs computer"** creates a room with one bot already seated. In any lobby, the host can add bots (up to 6 players total), remove them, and pick **Easy** or **Smart**.
- **Bots run inside the room's Durable Object** (`src/bot.js`), so they work no matter whose browser is slow or closed.
- **They play fair:** only their own hand plus public information (who asked for what, who handed over what, who said "Go Fish", which books were made). Never other hands or unrevealed draws.
  - *Easy:* random rank, random player.
  - *Smart:* remembers who holds what, asks for the rank it's closest to booking, avoids players known to lack it, and "forgets" ~10% of the time. Beats Easy in ~63% of games (Go Fish is mostly luck).
- **Timing:** a bot moves after the clients' animations for the last move (estimated per event type) plus 0.9–2.1 s of "thinking". Scheduled with the room's single alarm, which also handles idle cleanup.
- **Cost:** bots pause when no human is connected, so an abandoned room stays asleep. Each bot move is one alarm (one request), still far inside the free limits.

## 13. Decisions

- **Visual style:** 2D cards with CSS 3D effects (Option A), not a full 3D engine. Animation quality is a top priority; see section 14.

## 14. Animation and visual design

The goal: it should feel like a premium card game app, built with nothing but HTML, CSS and a little JS.

### Performance rules (non-negotiable)
- Animate only `transform` and `opacity`, so the GPU does the work. Never animate `top`, `left`, `width` or `height`.
- Target a steady 60 fps on a mid-range Android phone. Test on a real cheap phone, not just a laptop.
- Use `will-change: transform` only on cards that are about to move, and remove it afterwards.
- Cap how many cards animate at once. Big moves (like dealing) are staggered, not simultaneous.

### Techniques
- **FLIP** (First, Last, Invert, Play) for every card that moves between places: measure where it is, move it in the DOM, then animate it from the old spot to the new one. This is what makes cards fly smoothly from an opponent into your hand.
- **Web Animations API** (`element.animate()`) for one-off moves, and CSS transitions for hover and press states.
- **Spring-like easing** with the CSS `linear()` easing function, so cards overshoot slightly and settle instead of stopping dead.
- **Curved flight paths:** a card travelling between players moves on a gentle arc and rotates slightly in flight, rather than sliding in a straight line.
- **CSS custom properties** (`--i`, `--n`) to fan the hand in an arc, so the hand re-fans smoothly whenever a card is added or removed.

### The cards
- Drawn entirely in HTML/CSS + inline SVG suit symbols. No image files, so they're sharp at any size and load instantly.
- Original design: clean faces, a custom card back, soft layered shadows that grow when a card lifts.
- Two faces with `backface-visibility: hidden` and `perspective` on the table, for a real 3D flip.

### Every moment, animated
| Moment | Animation |
|---|---|
| Game start | Deck shuffles (riffle effect), then cards deal out one at a time to each seat, staggered ~60 ms. Only your cards flip face-up as they land. |
| The table | Slightly tilted felt with perspective, a soft vignette, and opponents arranged around the top. |
| The draw pile ("the pond") | Face-down cards scattered loosely in the middle, gently overlapping, like a real messy pile. |
| Your turn | A glowing ring pulses around your avatar, your hand lifts slightly, and playable cards become tappable. |
| Choosing a card | The card rises and tilts toward you, the others dim a little. Tapping an opponent shows a speech bubble: "Got any 7s?" |
| They have it | Their cards lift out of their hand, arc across the table and flip into yours. Your hand re-fans to make room. |
| Go Fish! | A "Go Fish!" splash pops up with a water-ripple effect over the pond; one card lifts from the pond, flies to you and flips over. |
| Lucky draw (drew the rank you asked for) | The drawn card flips with a little bounce and a sparkle. |
| Book completed | The four cards pull together, snap into a stack, a gold shimmer sweeps across, then the stack slides to the player's book area and their count ticks up. |
| Invalid action | A quick horizontal shake. |
| Opponent's turn | Their avatar glows; their face-down cards wiggle slightly while they "think". |
| Game over | The winner's books fan out, confetti falls (pure CSS particles), and the standings slide in. |

### Feel
- Every tap gets instant visual feedback (press-down scale), even before the server responds.
- Light vibration on Android for key moments (`navigator.vibrate`). iPhones don't support it, and that's fine.
- Optional sound effects later (stretch goal).

### Animation queue
State from the room arrives instantly, but animations must play in order. The client keeps a queue: each `state` message includes an `events` list (for example `{ type: "transfer", from, to, rank, count }`, `{ type: "draw", playerId }`, `{ type: "book", playerId, rank }`), and the UI plays them one after another before showing the final state. Tapping the table fast-forwards the queue.

### Accessibility
- Respect `prefers-reduced-motion`: replace flights and flips with quick fades.
- An "animation speed" setting: normal, fast, off.
