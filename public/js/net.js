// WebSocket connection to a room, with automatic reconnects.
export const PROTOCOL_VERSION = 3;
const PING_MS = 25_000;

/**
 * @param {string} code room code
 * @param {{ onOpen(): void, onMessage(msg: object): void, onStatus(s: 'open'|'reconnecting'): void }} handlers
 */
export function connectToRoom(code, handlers) {
  let ws = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer = null;
  let pingTimer = null;

  function open() {
    clearTimeout(retryTimer);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(code)}`);
    ws = sock;

    sock.onopen = () => {
      if (sock !== ws) return;
      attempt = 0;
      handlers.onStatus('open');
      handlers.onOpen();
      clearInterval(pingTimer);
      pingTimer = setInterval(() => sock.readyState === WebSocket.OPEN && sock.send('ping'), PING_MS);
    };

    sock.onmessage = (e) => {
      if (sock !== ws || e.data === 'pong') return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      handlers.onMessage(msg);
    };

    sock.onclose = () => {
      if (sock !== ws) return; // an older socket finishing up
      clearInterval(pingTimer);
      if (stopped) return;
      handlers.onStatus('reconnecting');
      const delay = Math.min(8000, 400 * 2 ** attempt++) + Math.random() * 300;
      retryTimer = setTimeout(open, delay);
    };
  }

  // Phones freeze background tabs; reconnect right away when the tab comes back.
  const wake = () => {
    if (stopped || document.hidden) return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) open();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);

  open();

  return {
    send(msg) {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
      return true;
    },
    close() {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      try { ws?.close(1000, 'bye'); } catch { /* already closed */ }
    },
  };
}
