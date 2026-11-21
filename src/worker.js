// Entry point. Static files in /public are served by Cloudflare before this runs.
// This handles: POST /api/rooms (create a room) and GET /ws/:code (join a room).
export { GameRoom } from './room.js';

// No 0/O or 1/I so codes are easy to read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_PATTERN = /^\/ws\/([A-Z0-9]{4})$/i;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomCode();
        if (await roomStub(env, code).create(code)) return Response.json({ code });
      }
      return Response.json({ error: 'Could not create a room. Try again.' }, { status: 503 });
    }

    const match = url.pathname.match(CODE_PATTERN);
    if (match) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket', { status: 426 });
      }
      return roomStub(env, match[1].toUpperCase()).fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};

function roomStub(env, code) {
  return env.ROOMS.get(env.ROOMS.idFromName(code));
}

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
