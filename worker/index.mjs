import { DurableObject } from 'cloudflare:workers';
import { addPlayer, advance, createRoom, play, RECONNECT_MS, snapshot, wakeAt } from './game.mjs';

const roomCode = /^[0-9]{6}$/;
const ticket = /^tb-[a-f0-9]{24}\.[a-f0-9]{64}$/;
const cache = { 'Cache-Control': 'no-store' };

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...cache, ...headers } });
}

async function bodyOf(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 384) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return JSON.parse(chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode());
  } catch {
    return null;
  }
}

const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const hash = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

function randomCode() {
  const value = new Uint32Array(1);
  do crypto.getRandomValues(value); while (value[0] >= 4_294_000_000);
  return String(value[0] % 1_000_000).padStart(6, '0');
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/health' && request.method === 'GET') return json({ ok: true, protocol: 2 });
    const origin = request.headers.get('Origin');
    if (!origin || !env.ALLOWED_ORIGINS.split(',').map(value => value.trim()).includes(origin)) {
      return json({ error: 'origin' }, 403);
    }
    const cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    const isEntry = pathname === '/rooms/create' || pathname === '/rooms/join';
    if (isEntry && request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600'
      } });
    }
    const socketCode = /^\/rooms\/([0-9]{6})\/socket$/.exec(pathname)?.[1];
    const isSocket = socketCode && request.method === 'GET' &&
      request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
    if (!(isEntry && request.method === 'POST') && !isSocket) return json({ error: 'route' }, 404, cors);
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const allowed = await env.ENTRY_LIMIT.limit({ key: ip });
    if (!allowed.success) return json({ error: 'rate' }, 429, cors);
    if (isSocket) {
      const protocol = request.headers.get('Sec-WebSocket-Protocol') ?? '';
      if (!ticket.test(protocol)) return json({ error: 'session' }, 401, cors);
      return env.ROOMS.getByName(socketCode).fetch(request);
    }
    const globalLimit = await env.EDGE_ENTRY_LIMIT.limit({ key: 'entry' });
    if (!globalLimit.success) return json({ error: 'rate' }, 429, cors);

    const input = await bodyOf(request);
    const name = typeof input?.name === 'string' ? input.name.normalize('NFC').trim() : '';
    const joining = pathname === '/rooms/join';
    if (!name || [...name].length > 20 || /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name) ||
        (joining && (typeof input.code !== 'string' || !roomCode.test(input.code)))) {
      return json({ error: 'invalid' }, 400, cors);
    }

    for (let attempt = 0; attempt < (joining ? 1 : 4); attempt++) {
      const code = joining ? input.code : randomCode();
      const response = await env.ROOMS.getByName(code).fetch('https://internal' + pathname, {
        method: 'POST', body: JSON.stringify({ code, name })
      });
      if (!joining && response.status === 409) continue;
      return new Response(response.body, { status: response.status, headers: {
        'Content-Type': 'application/json', ...cache, ...cors
      } });
    }
    return json({ error: 'retry' }, 503, cors);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.alarmAt = null;
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get('room')) ?? null;
      this.alarmAt = await ctx.storage.getAlarm();
    });
  }

  fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.tick();
      if (request.method === 'GET') return this.connect(request);
      const { pathname } = new URL(request.url);
      const creating = pathname === '/rooms/create';
      if (creating && this.room) return json({ error: 'occupied' }, 409);
      if (!creating && !this.room) return json({ error: 'missing' }, 404);
      const { code, name } = await request.json();
      const id = random(12);
      const secret = random(32);
      const tokenHash = await hash(secret);
      this.room ??= createRoom(code, Date.now());
      if (!addPlayer(this.room, { id, name, tokenHash }, Date.now())) {
        return json({ error: 'closed', reason: this.room.phase === 'lobby' ? 'full' : 'started' }, 409);
      }
      await this.persist();
      this.broadcast();
      return json({ code, token: 'tb-' + id + '.' + secret });
    });
  }

  async connect(request) {
    const protocol = request.headers.get('Sec-WebSocket-Protocol');
    const [id, secret] = protocol.slice(3).split('.');
    const player = this.room?.players.find(member => member.id === id && !member.left);
    if (!player || player.tokenHash !== await hash(secret)) return json({ error: 'session' }, 401);

    const [client, server] = Object.values(new WebSocketPair());
    // Register the replacement before closing the old socket so it keeps the same seat.
    const previous = this.ctx.getWebSockets(id);
    this.ctx.acceptWebSocket(server, [id]);
    const confirmProtocol = new URL(request.url).searchParams.get('confirm') === '1';
    server.serializeAttachment({ id, window: 0, count: 0, confirmProtocol });
    for (const socket of previous) socket.close(4001, 'Replaced');
    if (player.reconnectBy || Boolean(player.confirmProtocol) !== confirmProtocol) {
      player.reconnectBy = null;
      player.confirmProtocol = confirmProtocol;
      await this.persist();
    }
    this.broadcast();
    return new Response(null, { status: 101, webSocket: client, headers: {
      'Sec-WebSocket-Protocol': protocol
    } });
  }

  webSocketMessage(socket, raw) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const connection = socket.deserializeAttachment();
      if (!connection || !this.ctx.getWebSockets(connection.id).includes(socket) || socket.readyState !== 1) return;
      if (now - connection.window >= 10_000) Object.assign(connection, { window: now, count: 0 });
      if (++connection.count > 16 || typeof raw !== 'string' || raw.length > 256) {
        socket.close(1008, 'Invalid traffic');
        return;
      }
      socket.serializeAttachment(connection);
      await this.tick();
      const player = this.room?.players.find(member => member.id === connection.id && !member.left);
      if (!player) {
        if (socket.readyState === 1) socket.close(4004, 'Session ended');
        return;
      }

      let message;
      try { message = JSON.parse(raw); } catch { message = null; }
      const error = play(this.room, player, message, Date.now());
      if (error) {
        this.send(socket, { type: 'error', error });
        return;
      }
      if (message.type === 'leave') {
        if (!this.room.players.some(member => !member.left)) {
          await this.clear();
          return;
        }
        await this.persist();
        socket.close(4004, 'Left');
      } else {
        await this.persist();
      }
      this.broadcast();
    });
  }

  webSocketClose(socket, code) {
    return this.disconnected(socket, code);
  }

  webSocketError(socket) {
    return this.disconnected(socket, 1011);
  }

  disconnected(socket, code) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const id = socket.deserializeAttachment()?.id;
      if (socket.readyState < 3) {
        try {
          if (code === 1000 || code >= 3000 && code < 5000) socket.close(code);
          else socket.close();
        } catch { /* The runtime may already have closed it. */ }
      }
      const player = this.room?.players.find(member => member.id === id && !member.left);
      if (!player || player.reconnectBy ||
          this.ctx.getWebSockets(id).some(other => other !== socket && other.readyState === 1)) return;
      player.reconnectBy = Date.now() + RECONNECT_MS;
      await this.persist();
      this.broadcast();
    });
  }

  alarm() {
    return this.ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = null;
      await this.tick();
      if (this.room) await this.schedule();
    });
  }

  async tick() {
    if (!this.room) return;
    const result = advance(this.room, Date.now());
    if (result === 'expired') return this.clear();
    if (result === 'changed') {
      await this.persist();
      this.broadcast();
    }
  }

  async schedule() {
    const at = wakeAt(this.room);
    if (this.alarmAt === at) return;
    await this.ctx.storage.setAlarm(at);
    this.alarmAt = at;
  }

  async persist() {
    await Promise.all([this.ctx.storage.put('room', this.room), this.schedule()]);
  }

  async clear() {
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    this.room = this.alarmAt = null;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState === 1) socket.close(4004, 'Room ended');
    }
  }

  send(socket, value) {
    if (socket.readyState !== 1) return;
    try { socket.send(JSON.stringify(value)); } catch { /* Closed during delivery. */ }
  }

  broadcast() {
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      const connection = socket.deserializeAttachment();
      const id = connection?.id;
      if (this.room.players.some(player => player.id === id && !player.left)) {
        this.send(socket, snapshot(this.room, id, now, connection.confirmProtocol === true));
      } else if (socket.readyState === 1) {
        socket.close(4004, 'Session ended');
      }
    }
  }
}
