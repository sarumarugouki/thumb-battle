export const TURN_MS = 15_000;
export const REVEAL_MS = 2_800;
export const CONFIRM_MS = 30_000;
export const RECONNECT_MS = 60_000;
export const IDLE_MS = 30 * 60_000;

const active = room => room.players.filter(player => player.hands > 0 && !player.rank);
const live = player => !player.left && !player.reconnectBy;

export function createRoom(code, now) {
  return { code, players: [], host: null, phase: 'lobby', expires: now + IDLE_MS, match: 0 };
}

export function addPlayer(room, player, now) {
  if (room.phase !== 'lobby' || room.players.length >= 4) return false;
  room.players.push({ ...player, hands: 2, reconnectBy: now + RECONNECT_MS });
  room.host ??= player.id;
  room.expires = now + IDLE_MS;
  return true;
}

function nextPlayer(room) {
  const index = room.players.findIndex(player => player.id === room.declarer);
  for (let offset = 1; offset <= room.players.length; offset++) {
    const player = room.players[(index + offset) % room.players.length];
    if (player.hands && !player.rank) return player.id;
  }
  return null;
}

function openTurn(room, now) {
  room.phase = 'turn';
  room.round++;
  room.choices = {};
  room.reveal = null;
  delete room.confirmed;
  room.deadline = now + TURN_MS;
}

function start(room, now) {
  room.players = room.players.filter(live);
  // Keep the same protocol for the whole match, even on reconnect.
  room.manualConfirmation = room.players.every(player => player.confirmProtocol);
  for (const player of room.players) {
    Object.assign(player, { hands: 2, rank: null, idle: 0, forfeited: false });
  }
  room.match++;
  room.round = 0;
  room.declarer = room.players[(room.match - 1) % room.players.length].id;
  room.winners = 0;
  room.expires = now + 3 * IDLE_MS;
  openTurn(room, now);
}

function finish(room, now) {
  room.phase = 'finished';
  room.deadline = null;
  room.expires = now + IDLE_MS;
}

function rankLast(room, now) {
  const remaining = active(room);
  if (remaining.length > 1) return false;
  if (remaining.length) remaining[0].rank = ++room.winners;
  finish(room, now);
  return true;
}

function forfeit(room, player) {
  if (!player.rank) {
    player.rank = room.winners + active(room).length;
    player.forfeited = true;
  }
}

function reveal(room, now) {
  const players = active(room);
  const declaration = room.choices[room.declarer]?.guess ?? null;
  const hands = {};
  const choices = {};
  let total = 0;
  for (const player of players) {
    const choice = room.choices[player.id];
    hands[player.id] = player.hands;
    choices[player.id] = choice?.thumbs ?? 0;
    total += choices[player.id];
    player.idle = choice ? 0 : player.idle + 1;
  }
  const hit = declaration === total;
  if (hit) {
    const declarer = players.find(player => player.id === room.declarer);
    declarer.hands--;
    if (!declarer.hands) declarer.rank = ++room.winners;
  }
  for (const player of players) {
    if (player.idle >= 3) forfeit(room, player);
  }
  room.reveal = { declaration, total, hit, hands, choices, declarer: room.declarer, startedAt: now };
  room.phase = 'reveal';
  room.deadline = now + REVEAL_MS;
}

function confirmationPlayers(room) {
  return room.players.filter(player => !player.left && !player.forfeited);
}

function nextTurnOrFinish(room, now) {
  delete room.confirmed;
  if (rankLast(room, now)) return;
  room.declarer = nextPlayer(room);
  openTurn(room, now);
}

function finishConfirmation(room, now) {
  if (room.phase !== 'confirm') return false;
  if (now < room.deadline && !confirmationPlayers(room).every(player => room.confirmed.includes(player.id))) {
    return false;
  }
  nextTurnOrFinish(room, now);
  return true;
}

export function removePlayer(room, player, now) {
  const playing = ['turn', 'reveal', 'confirm'].includes(room.phase);
  if (room.phase === 'lobby') {
    room.players = room.players.filter(member => member !== player);
  } else {
    if (playing) forfeit(room, player);
    player.left = true;
    player.reconnectBy = null;
    delete player.tokenHash;
  }
  if (room.host === player.id) {
    room.host = room.players.find(live)?.id ?? room.players.find(member => !member.left)?.id ?? null;
  }
  if (room.phase === 'turn' && !rankLast(room, now)) {
    if (player.id === room.declarer) {
      room.declarer = nextPlayer(room);
      openTurn(room, now);
    } else if (active(room).every(member => room.choices[member.id])) {
      reveal(room, now);
    }
  }
}

export function advance(room, now) {
  if (room.expires <= now) return 'expired';
  let changed = false;
  for (const player of [...room.players]) {
    if (!player.left && player.reconnectBy && player.reconnectBy <= now) {
      removePlayer(room, player, now);
      changed = true;
    }
  }
  if (!room.players.some(player => !player.left)) return 'expired';
  if (room.phase === 'confirm') {
    changed = finishConfirmation(room, now) || changed;
  } else if (room.deadline && room.deadline <= now) {
    if (room.phase === 'turn') {
      reveal(room, now);
    } else if (room.manualConfirmation && confirmationPlayers(room).length) {
      room.phase = 'confirm';
      room.confirmed = [];
      room.deadline = now + CONFIRM_MS;
    } else {
      nextTurnOrFinish(room, now);
    }
    changed = true;
  }
  return changed ? 'changed' : 'same';
}

export function wakeAt(room) {
  return Math.min(room.expires, room.deadline ?? Infinity,
    ...room.players.map(player => player.reconnectBy ?? Infinity));
}

export function play(room, player, message, now) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return 'invalid';
  if (message.type === 'leave') {
    removePlayer(room, player, now);
    if (room.players.some(member => !member.left)) finishConfirmation(room, now);
    return null;
  }
  if (message.type === 'start') {
    if (room.host !== player.id) return 'host';
    if (!['lobby', 'finished'].includes(room.phase) || message.match !== room.match) return 'phase';
    if (room.players.filter(live).length < 2 || room.players.some(p => !p.left && !live(p))) {
      return 'players';
    }
    start(room, now);
    return null;
  }
  if (message.type === 'confirm') {
    if (room.phase !== 'confirm' || now >= room.deadline ||
        message.match !== room.match || message.round !== room.round) return 'phase';
    if (player.left || player.forfeited || player.reconnectBy) return 'ineligible';
    if (room.confirmed.includes(player.id)) return 'confirmed';
    room.confirmed.push(player.id);
    finishConfirmation(room, now);
    return null;
  }
  if (message.type !== 'choose') return 'invalid';
  if (room.phase !== 'turn' || now >= room.deadline || message.match !== room.match || message.round !== room.round) {
    return 'phase';
  }
  if (player.rank || !player.hands || room.choices[player.id]) return 'locked';
  const { thumbs, guess } = message;
  if (!Number.isInteger(thumbs) || thumbs < 0 || thumbs > player.hands) return 'invalid';
  const isDeclarer = room.declarer === player.id;
  const otherHands = active(room).reduce((sum, member) =>
    sum + (member.id === player.id ? 0 : member.hands), 0);
  if (isDeclarer && (!Number.isInteger(guess) || guess < thumbs || guess > thumbs + otherHands)) {
    return 'invalid';
  }
  if (!isDeclarer && Object.hasOwn(message, 'guess')) return 'invalid';
  room.choices[player.id] = isDeclarer ? { thumbs, guess } : { thumbs };
  if (active(room).every(member => room.choices[member.id])) reveal(room, now);
  return null;
}

export function snapshot(room, viewer, now, confirmProtocol = true) {
  const reviewing = room.phase === 'confirm';
  const legacyReview = reviewing && !confirmProtocol;
  const participants = reviewing && confirmProtocol ? confirmationPlayers(room) : [];
  return {
    type: 'state', code: room.code, you: viewer, host: room.host,
    phase: legacyReview ? 'reveal' : room.phase,
    match: room.match, round: room.round, declarer: room.declarer,
    deadline: legacyReview ? room.reveal.startedAt + REVEAL_MS : room.deadline,
    now, reveal: ['reveal', 'confirm', 'finished'].includes(room.phase) ? room.reveal : null,
    confirmation: reviewing && confirmProtocol ? {
      total: participants.length,
      count: participants.filter(player => room.confirmed.includes(player.id)).length,
      eligible: participants.some(player => player.id === viewer),
      confirmed: room.confirmed.includes(viewer)
    } : null,
    players: room.players.map(player => ({
      id: player.id, name: player.name, hands: player.hands, rank: player.rank,
      left: !!player.left, connected: live(player), forfeited: !!player.forfeited,
      ready: room.phase === 'turn' && !player.rank && !!room.choices[player.id]
    }))
  };
}
