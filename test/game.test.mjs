import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPlayer, advance, createRoom, play, RECONNECT_MS, snapshot } from '../worker/game.mjs';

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
