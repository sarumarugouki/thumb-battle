import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPlayer, advance, createRoom, play, CONFIRM_MS, RECONNECT_MS, TURN_MS, snapshot } from '../worker/game.mjs';

function setup(count) {
  const room = createRoom('001234', 0);
  for (let n = 0; n < count; n++) {
    assert(addPlayer(room, { id: String(n), name: 'Seat ' + n, tokenHash: 'private' }, 0));
    room.players.at(-1).reconnectBy = null;
  }
  assert.equal(play(room, room.players[0], { type: 'start', match: 0 }, 0), null);
  return room;
}

for (const count of [2, 3, 4]) test(count + ' players finish in order and can rematch', () => {
  const room = setup(count);
  let now = 0;
  while (room.phase === 'turn') {
    const active = room.players.filter(player => !player.rank);
    for (const player of active) {
      const fields = player.id === room.declarer ? { guess: active.length } : {};
      assert.equal(play(room, player, { type: 'choose', match: room.match, round: room.round, thumbs: 1, ...fields }, now), null);
    }
    assert.equal(room.reveal.total, active.length);
    assert(room.reveal.hit);
    now = room.deadline;
    assert.equal(advance(room, now), 'changed');
  }
  assert.equal(room.phase, 'finished');
  assert.deepEqual(room.players.map(player => player.rank), room.players.map((_, index) => index + 1));
  assert.equal(play(room, room.players[0], { type: 'start', match: 1 }, now), null);
  assert.equal(room.match, 2);
  assert.equal(room.declarer, '1');
  assert(room.players.every(player => player.hands === 2 && !player.rank));
});

test('keeps choices private and rejects invalid, duplicate, stale and unauthorized actions', () => {
  const room = setup(2);
  const [host, guest] = room.players;
  assert.equal(play(room, guest, { type: 'start', match: 1 }, 1), 'host');
  const selection = { type: 'choose', match: 1, round: 1, thumbs: 2 };
  assert.equal(play(room, host, { ...selection, guess: 1 }, 1), 'invalid');
  assert.equal(play(room, guest, { ...selection, guess: 1 }, 1), 'invalid');
  assert.equal(play(room, guest, { ...selection, thumbs: -1 }, 1), 'invalid');
  assert.equal(play(room, guest, { ...selection, match: 0 }, 1), 'phase');
  assert.equal(play(room, guest, { ...selection, round: 0 }, 1), 'phase');
  assert.equal(play(room, guest, selection, 1), null);
  assert.equal(play(room, guest, { ...selection, thumbs: 0 }, 2), 'locked');
  const view = snapshot(room, host.id, 2);
  assert.equal(view.reveal, null);
  assert.equal(view.players[1].ready, true);
  assert(!JSON.stringify(view).match(/tokenHash|private|thumbs|guess/));
});

test('the server expires turns, uses zero for missing choices and ends idle matches', () => {
  const room = setup(2);
  assert.equal(room.deadline, 15_000);
  assert.equal(advance(room, 14_999), 'same');
  assert.equal(play(room, room.players[0], { type: 'choose', match: 1, round: 1, thumbs: 0, guess: 0 }, 15_000), 'phase');
  for (let round = 0; round < 3; round++) {
    assert.equal(advance(room, room.deadline), 'changed');
    assert.equal(room.reveal.declaration, null);
    assert.equal(room.reveal.total, 0);
    assert.equal(advance(room, room.deadline), 'changed');
  }
  assert.equal(room.phase, 'finished');
  assert(room.players.every(player => player.forfeited));
});

test('lost seats can resume within the grace period and explicit leave ranks last', () => {
  const room = setup(3);
  const [host, guest] = room.players;
  guest.reconnectBy = 200 + RECONNECT_MS;
  assert.equal(snapshot(room, host.id, 200).players[1].connected, false);
  guest.reconnectBy = null;
  assert.equal(snapshot(room, host.id, 300).players[1].connected, true);
  assert.equal(play(room, host, { type: 'leave' }, 301), null);
  assert.equal(host.rank, 3);
  assert(host.forfeited);
  assert.equal(room.host, guest.id);
  assert.equal(room.declarer, guest.id);
  guest.reconnectBy = 302 + RECONNECT_MS;
  assert.equal(advance(room, guest.reconnectBy), 'changed');
  assert.equal(room.phase, 'finished');
  assert.deepEqual(room.players.map(player => player.rank), [3, 2, 1]);
});

test('empty rooms expire and capacity is limited to four', () => {
  const room = createRoom('001234', 0);
  for (let n = 0; n < 4; n++) assert(addPlayer(room, { id: String(n) }, 0));
  assert.equal(addPlayer(room, { id: '4' }, 0), false);
  assert.equal(advance(room, RECONNECT_MS), 'expired');
});

function reviewRoom(count = 3, legacy = false) {
  const room = createRoom('002345', 0);
  for (let index = 0; index < count; index++) {
    addPlayer(room, { id: String(index), confirmProtocol: !legacy || index !== count - 1 }, 0);
    room.players.at(-1).reconnectBy = null;
  }
  assert.equal(play(room, room.players[0], { type: 'start', match: 0 }, 0), null);
  return room;
}

function act(room, player, type, now, fields = {}) {
  return play(room, player, { type, match: room.match, round: room.round, ...fields }, now);
}

function chooseAll(room, now) {
  const players = room.players.filter(player => !player.rank);
  for (const player of players) {
    const fields = { thumbs: 1 };
    if (player.id === room.declarer) fields.guess = players.length;
    assert.equal(act(room, player, 'choose', now, fields), null);
  }
  assert.equal(room.phase, 'reveal');
  const at = room.deadline;
  assert.equal(advance(room, at), 'changed');
  return at;
}

for (const count of [2, 3, 4]) test(count + ' players confirm each result, including the winning round', () => {
  const room = reviewRoom(count);
  let now = 1;
  while (room.phase === 'turn') {
    now = chooseAll(room, now);
    const round = room.round;
    assert.equal(room.phase, 'confirm');
    assert.equal(room.deadline, now + CONFIRM_MS);
    assert.equal(snapshot(room, '0', now).reveal.hit, true);
    assert.equal(act(room, room.players[0], 'confirm', now, { round: round - 1 }), 'phase');
    assert.equal(act(room, room.players[0], 'confirm', now, { match: room.match - 1 }), 'phase');
    assert.equal(act(room, room.players[0], 'choose', now, { thumbs: 0 }), 'phase');
    assert.equal(act(room, room.players[0], 'confirm', now), null);
    assert.equal(act(room, room.players[0], 'confirm', now), 'confirmed');
    assert.deepEqual(snapshot(room, '0', now).confirmation, { count: 1, total: count, eligible: true, confirmed: true });
    assert.equal(advance(room, now + 15_000), 'same');
    assert.equal(room.round, round);
    now += 15_000;
    for (const player of room.players.slice(1)) assert.equal(act(room, player, 'confirm', now), null);
    if (room.phase === 'turn') {
      assert.equal(room.round, round + 1);
      assert.equal(room.deadline, now + TURN_MS);
      assert.equal(snapshot(room, '0', now).reveal, null);
    }
  }
  assert.equal(room.phase, 'finished');
  assert.deepEqual(room.players.map(player => player.rank), room.players.map((_, index) => index + 1));
  assert.equal(act(room, room.players[0], 'start', now), null);
  assert.equal(room.match, 2);
  assert.equal(act(room, room.players[0], 'confirm', now, { match: 1 }), 'phase');
});

test('a confirmation timeout keeps the reserved seat available for reconnect', () => {
  const room = reviewRoom();
  const [host, guest, last] = room.players;
  const now = chooseAll(room, 1);
  guest.reconnectBy = now + RECONNECT_MS;
  assert.equal(act(room, host, 'confirm', now), null);
  assert.equal(act(room, last, 'confirm', now), null);
  assert.equal(act(room, guest, 'confirm', now), 'ineligible');
  assert.equal(advance(room, now + CONFIRM_MS - 1), 'same');
  assert.equal(act(room, guest, 'confirm', now + CONFIRM_MS), 'phase');
  assert.equal(advance(room, now + CONFIRM_MS), 'changed');
  assert.equal(room.phase, 'turn');
  assert.equal(guest.forfeited, false);
  assert.equal(guest.reconnectBy, now + RECONNECT_MS);
});

test('confirmation survives reconnection, and an explicit exit removes the remaining waiter', () => {
  const room = reviewRoom();
  const [host, guest, last] = room.players;
  const now = chooseAll(room, 1);
  act(room, host, 'confirm', now);
  act(room, guest, 'confirm', now);
  guest.reconnectBy = now + RECONNECT_MS;
  assert.equal(snapshot(room, guest.id, now).confirmation.confirmed, true);
  guest.reconnectBy = null;
  assert.equal(act(room, guest, 'confirm', now), 'confirmed');
  assert.equal(act(room, last, 'leave', now + 1), null);
  assert.equal(last.forfeited, true);
  assert.equal(room.round, 2);
  assert.equal(room.deadline, now + 1 + TURN_MS);
});

test('mixed rooms keep legacy timing, and old clients can read an active confirmation', () => {
  const mixed = reviewRoom(2, true);
  const at = chooseAll(mixed, 1);
  assert.equal(mixed.phase, 'turn');
  assert.equal(mixed.deadline, at + TURN_MS);
  const room = reviewRoom(2);
  const reviewingAt = chooseAll(room, 1);
  const legacy = snapshot(room, '0', reviewingAt, false);
  assert.equal(legacy.phase, 'reveal');
  assert.equal(legacy.deadline, reviewingAt);
  assert.equal(legacy.confirmation, null);
});
