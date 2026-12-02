# 🐟 Go Fish

A cozy, animated online Go Fish card game for a few friends. Play from any phone or laptop browser: no app, no signup, no ads. Create a room, share the 4-letter code, and play.

It runs entirely on Cloudflare's **free plan**, so it costs nothing to host.

<table align="center">
  <tr>
    <td align="center"><img src="docs/gifs/start-a-game.gif" alt="Starting a game against the computer: lobby, voting, quick chat and the deal" width="240"></td>
    <td align="center"><img src="docs/gifs/your-turn.gif" alt="Your turn: picking a card, asking a player, cards flying over and a Go Fish splash" width="240"></td>
    <td align="center"><img src="docs/gifs/answering.gif" alt="A bot asks for your sevens and you hand them over" width="240"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Start a game</b><br>lobby, vote, deal</sub></td>
    <td align="center"><sub><b>Your turn</b><br>ask, catch, Go Fish!</sub></td>
    <td align="center"><sub><b>Got any 7s?</b><br>hand over your cards</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Home screen" width="200">
  <img src="docs/screenshots/table.png" alt="Game table" width="200">
  <img src="docs/screenshots/choose-mode.png" alt="Choosing how to win" width="200">
  <img src="docs/screenshots/results.png" alt="Results screen" width="200">
</p>

## Features

- **Online multiplayer for 2–6 players.** Join with a short room code or an invite link.
- **Play against the computer.** Add bots to any game, at **Easy** or **Smart** level. Bots play fair: they only use information every player can see, never your hand.
- **Two ways to win, picked before each match:**
  - **Most books:** play until all 13 sets of four are made; most sets wins.
  - **First out:** the first player to run out of cards wins on the spot.
- **You hand over your own cards.** When someone asks you, tap each matching card and press **Give**, or press **Go Fish!** No fibbing: the game knows. *"Don't be smart, ik you have it. Give it to them! 😏"*
- **Decide together in the lobby.** Vote on how to win (the most-voted mode is what Start plays; on a tie the host picks) and send quick-chat lines like *"I think First out is better 🏃"*, with no need to switch to another app.
- **Emoji reactions.** Tap the smiley next to your name and your emoji pops up in a thought cloud over your head, for everyone at the table.
- **Sound effects** for card taps, dealing, Go Fish splashes, completed books and winning, all generated in the browser (no audio files).
- **Animations for every move:** dealing, cards flying between players, "Go Fish!" splashes, glowing sets of four, confetti. Tap during an animation to skip ahead.
- **Built for phones:** drop out, lock your screen or refresh, and you rejoin the same seat automatically.
- **Accessible:** respects "reduce motion", with animation speed (normal / fast / off), sound and vibration settings.

## How to play

1. Open the game, enter your name, and tap **Play with friends** (or **Play vs computer**).
2. Share the room code or invite link. Anyone who opens it can join.
3. The host taps **Start game** and chooses how to win.
4. On your turn, tap a card to pick its rank, then tap a player to ask them for it.
   - The player you asked picks out every card of that rank and hands them over, and you go again.
   - If they have none, they say **Go Fish!** and you draw from the pond. Draw the rank you asked for and you go again.
   - Players who are offline are answered for automatically after a few seconds, so the game never gets stuck.
5. Four of a kind makes a **book**.

## How it works

```
Phones / laptops ── WebSocket ──>  Cloudflare Worker  ──>  Durable Object (one per room)
                                   serves the page,        holds the deck, hands and turn,
                                   routes to the room      enforces the rules, runs the bots
```

- **The server is the referee.** Each room is a [Durable Object](https://developers.cloudflare.com/durable-objects/) that holds the game state and validates every move. Each player is only ever sent their own hand.
- **Rooms sleep between moves** (WebSocket Hibernation API), and keep-alive pings are answered without waking them. That's what keeps it inside the free tier.
- **State is saved after every move**, so a room survives hibernation and players can reconnect. Idle rooms delete themselves after 6 hours.
- **Reactions are relayed, never stored:** they don't touch the saved game, so they cost almost nothing.
- **Smooth animations:** the server sends each player a list of what just happened (`deal`, `ask`, `transfer`, `gofish`, `draw`, `book`, …) and the browser plays those events in order. Animations only move and fade elements (`transform`/`opacity`), so they run smoothly on phones.
- **No framework, no build step:** plain JavaScript modules, HTML and CSS. The cards are drawn with CSS and inline SVG, with no image files.

### Free-tier budget

| Free limit (per day) | Typical game | Headroom |
|---|---|---|
| 100,000 requests | ~30–60 requests | thousands of games |
| 13,000 GB-s Durable Object duration | a few GB-s (rooms hibernate) | many hours of play |

On the free plan, hitting a limit just pauses the game until the daily reset. You can't be charged. Check Cloudflare's current limits on their [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) pricing pages.

## Project structure

```
├── public/              # the web page (served as static assets)
│   ├── index.html
│   ├── style.css        # cards, table, and all the motion styling
│   └── js/
│       ├── main.js      # controller: server updates → animation queue
│       ├── ui.js        # rendering (seats, pond, hand fan, lobby, results)
│       ├── fx.js        # animation toolkit (card flights, bubbles, confetti…)
│       ├── cards.js     # card faces and backs
│       ├── sound.js     # synthesized sound effects (WebAudio)
│       └── net.js       # WebSocket with auto-reconnect
├── src/
│   ├── worker.js        # routes: create room, connect to room
│   ├── room.js          # GameRoom Durable Object
│   ├── game.js          # pure Go Fish rules (no networking, no DOM)
│   └── bot.js           # computer players
├── tests/               # Node tests for the rules and the bots
├── wrangler.jsonc       # Cloudflare config
└── go-fish-plan.md      # design notes and message protocol
```

## Run it locally

Requires [Node.js](https://nodejs.org/) 20 or newer.

```bash
npm install
npm run dev        # http://localhost:8787 (open two tabs to play yourself)
npm test           # rules and bot tests
```

To test on a phone on the same Wi-Fi, run `npx wrangler dev --ip 0.0.0.0` and open `http://<your-computer's-IP>:8787` on the phone.

## Deploy your own (free)

1. Create a free account at [cloudflare.com](https://dash.cloudflare.com/sign-up). No credit card needed.
2. Log in from your terminal:
   ```bash
   npx wrangler login
   ```
3. Deploy:
   ```bash
   npm run deploy
   ```
   The first time, Wrangler asks you to choose a `workers.dev` subdomain. Your game will be at `https://go-fish.<subdomain>.workers.dev`.

Run `npm run deploy` again whenever you change something. If you change the message format, bump `PROTOCOL_VERSION` in both `src/room.js` and `public/js/net.js` so open tabs are asked to refresh.

## Tests

`npm test` runs the rule and bot tests, including thousands of simulated full games in both win modes. They check that every game ends correctly, no cards are lost, and bots only make legal moves.

---

<p align="center"><sub>Made with love for A &amp; D 💛</sub></p>
