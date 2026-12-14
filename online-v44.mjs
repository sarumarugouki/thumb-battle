import { productionOrigin } from './online-config.mjs';

const find = suffix => document.getElementById('online-' + suffix);
const storageKey = 'thumb-battle-online-v1';
let invite = new URL(location.href).searchParams.get('room');
const isRoomCode = code => /^[0-9]{6}$/.test(code ?? '');
const byId = id => document.getElementById(id);
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const endpoint = local ? 'http://127.0.0.1:8787' : productionOrigin;
const errors = {
  invalid: 'プレイヤー名と招待コード、または送信した選択を確認してください。',
  missing: 'ルームが見つかりません。コードが違うか、招待の有効期限が切れています。友達に最新の招待を送ってもらってください。',
  full: 'ルームは満員です（最大4人）。空きができてからお試しください。',
  started: 'このルームではすでに対戦が始まっています。友達に新しいルームの招待を送ってもらってください。',
  closed: '満員、またはすでに対戦が始まっています。',
  rate: '操作が続いています。1分ほど待ってからお試しください。',
  host: '対戦を開始できるのはルームの作成者です。',
  players: '接続中のプレイヤーが2人以上そろうまでお待ちください。',
  phase: 'ターンが切り替わりました。',
  locked: 'このターンの選択は確定済みです。',
  confirmed: '確認は受け付け済みです。',
  ineligible: 'このラウンドは観戦中です。'
};

let session, socket, state, retryTimer, retries = 0;
let screen = 'title';
let entering = false, sharing = false, pending = '', online = false;
let localDeadline = 0, turnKey, announced, leaving = false;
let displayedMatch, arrangedIds = [];

try {
  const saved = JSON.parse(sessionStorage.getItem(storageKey));
  if (saved && /^[0-9]{6}$/.test(saved.code) &&
      /^tb-[a-f0-9]{24}\.[a-f0-9]{64}$/.test(saved.token)) session = saved;
} catch { /* Private browsing may disable session storage. */ }

function saveSession(value) {
  session = value;
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch { /* The live session still works without browser storage. */ }
}

function status(text = '') {
  const target = screen === 'invite' ? byId('invite-status') : find('status');
  target.textContent = text;
}

function showScreen(next, focus = true) {
  screen = next;
  online = screen === 'online';
  byId('title-screen').hidden = screen !== 'title';
  byId('invite-screen').hidden = screen !== 'invite';
  byId('game-shell').hidden = screen === 'title' || screen === 'invite';
  byId('pc-mode').hidden = screen !== 'pc';
  byId('toolbar-name').textContent = online ? '友達と対戦' : 'COM対戦';
  byId('reset').hidden = screen !== 'pc';
  find('mode').hidden = !online;
  if (screen === 'pc') window.reset();
  if (online) {
    if (!endpoint) status('友達と対戦は公開準備中です。');
    else if (session && !socket && !retryTimer) connect();
  }
  render();
  if (focus) byId(screen === 'invite' ? 'invite-heading' : screen === 'title' ? 'start-game' : 'title-back').focus({ preventScroll: true });
}

function updateDifficulty() {
  byId('difficulty').hidden = byId('mode-online').checked;
}

function setSound(enabled, remember = false) {
  for (const id of ['title-sound', 'sound']) {
    byId(id).checked = enabled;
    byId(id + '-state').textContent = enabled ? 'ON' : 'OFF';
  }
  if (remember) {
    try { localStorage.setItem('thumb-battle-sound', String(enabled)); } catch { /* Storage can be disabled. */ }
  }
}

function inviteUrl(code) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  return url.href;
}

function renderConnection() {
  find('landing').hidden = !!session;
  find('leave').hidden = !online || !session;
  find('room').hidden = !session;
  renderEntryButtons();
  find('share').disabled = sharing;
  if (session) {
    find('room-code').textContent = session.code;
    find('invite-url').value = inviteUrl(session.code);
  } else {
    find('invite-url').hidden = true;
    find('players').replaceChildren();
  }
}

function renderEntryButtons() {
  const available = endpoint && !entering && !session;
  const hasName = find('name').value.trim();
  find('create').disabled = !available || !hasName;
  find('join').disabled = !available || !hasName || !isRoomCode(find('code').value.trim());
  byId('invite-join').disabled = !available || !isRoomCode(invite) || !byId('invite-name').value.trim();
  byId('invite-back').disabled = byId('title-back').disabled = entering;
}

function endSession(text) {
  const previous = socket;
  socket = null;
  clearTimeout(retryTimer);
  retryTimer = null;
  previous?.close();
  saveSession(null);
  state = null;
  pending = '';
  leaving = false;
  retries = 0;
  announced = displayedMatch = turnKey = undefined;
  arrangedIds = [];
  if (online && invite !== null) showScreen('invite');
  status(text);
  render();
}

async function enter(action) {
  const fromInvite = screen === 'invite';
  const input = fromInvite ? byId('invite-name') : find('name');
  if (!endpoint || entering || session || !input.reportValidity()) return;
  const name = input.value.trim();
  const code = fromInvite ? invite : find('code').value.trim();
  if (!name || [...name].length > 20) return status('プレイヤー名を1〜20文字で入力してください。');
  if (action === 'join' && !isRoomCode(code)) return status('6桁のルームコードを入力してください。');

  entering = true;
  renderConnection();
  status('接続中…');
  try {
    const response = await fetch(endpoint + '/rooms/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, code }), signal: AbortSignal.timeout(12_000)
    });
    const data = await response.json();
    if (!response.ok) {
      const reason = data.error === 'closed' ? data.reason : null;
      status(errors[reason] ?? errors[data.error] ?? '接続できませんでした。時間をおいてお試しください。');
      return;
    }
    saveSession({ code: data.code, token: data.token });
    find('code').value = data.code;
    if (fromInvite) showScreen('online');
    else connect();
    status('ルームに接続中…');
  } catch {
    status('接続できませんでした。通信環境を確認してお試しください。');
  } finally {
    entering = false;
    render();
  }
}

function connect() {
  if (!session || !endpoint) return;
  const url = new URL('/rooms/' + session.code + '/socket', endpoint);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('confirm', '1');
  const connection = new WebSocket(url, session.token);
  socket = connection;
  render();
  const timer = setTimeout(() => {
    if (connection.readyState === WebSocket.CONNECTING) connection.close();
  }, 7_000);
  connection.addEventListener('message', event => {
    if (socket !== connection) return;
    const message = JSON.parse(event.data);
    if (message.type === 'error') {
      pending = '';
      status(errors[message.error] ?? '操作を受け付けられませんでした。');
    } else {
      clearTimeout(timer);
      retries = 0;
      state = message;
      if (pending !== 'confirm' || state.phase !== 'confirm' || state.confirmation?.confirmed) pending = '';
      localDeadline = performance.now() + (state.deadline - state.now);
      status();
    }
    render();
  });
  connection.addEventListener('close', event => {
    clearTimeout(timer);
    if (socket !== connection) return;
    socket = null;
    pending = '';
    if (leaving || [4001, 4004].includes(event.code)) {
      endSession(leaving ? '退出しました。' :
        event.code === 4001 ? '別の画面で再接続しました。' : 'ルームを終了しました。');
      return;
    }
    if (retries >= 6) {
      endSession('再接続できませんでした。ルームコードから参加し直してください。');
      return;
    }
    status('接続が切れました。再接続しています…');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, Math.min(15_000, 1000 * 2 ** retries++));
    render();
  });
}

function send(type, fields = {}) {
  if (socket?.readyState !== WebSocket.OPEN || !state) return;
  pending = type;
  socket.send(JSON.stringify({ type, match: state.match, round: state.round, ...fields }));
  render();
}

function options(select, min, max, preferred) {
  const current = Number(preferred);
  if (select.dataset.range !== min + ':' + max) {
    select.dataset.range = min + ':' + max;
    select.replaceChildren();
    for (let value = min; value <= max; value++) select.add(new Option(String(value), value));
  }
  select.value = String(Math.max(min, Math.min(max, current)));
}

function roster() {
  const players = [...state.players];
  if (state.phase === 'finished') players.sort((a, b) => a.rank - b.rank);
  find('players').replaceChildren(...players.map(player => {
    const li = document.createElement('li');
    const tags = [];
    if (player.id === state.you) tags.push('あなた');
    if (player.id === state.host) tags.push('ホスト');
    if (player.forfeited) tags.push('棄権');
    if (player.left) tags.push('退出');
    else if (!player.connected) tags.push('切断中');
    if (player.ready) tags.push('確定');
    li.textContent = (player.rank ? player.rank + '位　' : '') + player.name +
      (state.phase === 'lobby' ? '' : '　' + '●'.repeat(player.hands) + '○'.repeat(2 - player.hands)) +
      (tags.length ? '　' + tags.join('・') : '');
    return li;
  }));
}

function insertHands(container, id, enemy) {
  for (let i = 0; i < 2; i++) {
    const item = document.createElement('div');
    item.className = 'hand';
    item.innerHTML = window.hand('online' + id + i, i, enemy);
    container.append(item);
  }
}

function arena(elapsed, showingResult) {
  const order = state.players.filter(player => player.id !== state.you).map(player => player.id);
  const fingerprints = [state.you, ...order];
  if (displayedMatch !== state.match || fingerprints.join(',') !== arrangedIds.join(',')) {
    displayedMatch = state.match;
    arrangedIds = fingerprints;
    find('hands').replaceChildren();
    insertHands(find('hands'), state.you, false);
    find('opponents').replaceChildren(...order.map(id => {
      const seat = document.createElement('div');
      const label = document.createElement('div');
      const name = document.createElement('div');
      const details = document.createElement('div');
      const hands = document.createElement('div');
      seat.className = 'online-opponent';
      label.className = 'seat-label';
      name.className = 'seat-name';
      hands.className = 'seat-hands';
      name.textContent = state.players.find(player => player.id === id).name;
      label.append(name, details);
      insertHands(hands, id, true);
      seat.append(label, hands);
      return seat;
    }));
  }
  for (const player of state.players) {
    const ownSeat = player.id === state.you;
    const seat = ownSeat ? null : find('opponents').children[order.indexOf(player.id)];
    const holder = ownSeat ? find('hands') : seat.lastChild;
    const details = ownSeat ? find('own-status') : seat.firstChild.lastChild;
    const beforeLoss = showingResult && elapsed < 2400;
    const hands = beforeLoss ? state.reveal.hands[player.id] ?? player.hands : player.hands;
    const raised = showingResult && elapsed >= 1100 ? state.reveal.choices[player.id] ?? 0 : 0;
    const count = player.rank && !beforeLoss ? player.rank + '位' : '●'.repeat(hands) + '○'.repeat(2 - hands);
    const detail = (ownSeat ? 'YOU ' : '') + count +
      (player.left ? ' 退出' : !player.connected ? ' 切断中' : player.ready ? ' 確定' : '');
    if (details.textContent !== detail) details.textContent = detail;
    Array.from(holder.children).forEach((element, index) => {
      element.classList.toggle('gone', index >= hands || player.forfeited && !beforeLoss);
      element.classList.toggle('up', index < raised && index < hands);
    });
  }
}

function updateClock() {
  if (!online || !state || state.phase === 'lobby') return;
  const remaining = Math.max(0, localDeadline - performance.now());
  const showingResult = !!state.reveal && ['reveal', 'confirm'].includes(state.phase);
  const elapsed = state.phase === 'reveal' ? 2800 - remaining : Infinity;
  let call = 'READY?';
  let number = null;
  let opponent = false;
  let verdict = false;
  let turnText = '';
  let timeText = '';
  if (state.phase === 'turn') {
    const declarer = state.players.find(player => player.id === state.declarer);
    turnText = declarer.id === state.you ? 'あなたのターン' : declarer.name + 'のターン';
    timeText = '残り ' + Math.ceil(remaining / 1000) + ' 秒';
    if (!remaining) find('lock').disabled = true;
  } else if (showingResult) {
    const { declaration, hit, declarer } = state.reveal;
    const revealKey = state.match + ':' + state.round;
    if (announced !== revealKey) {
      announced = revealKey;
      if (elapsed < 900 && byId('sound').checked) {
        try {
          const voice = new SpeechSynthesisUtterance('いっせーのーせ' + (declaration === null ? '' : '、' + declaration));
          voice.lang = 'ja-JP';
          speechSynthesis.speak(voice);
        } catch { /* Speech synthesis is optional. */ }
      }
    }
    verdict = elapsed >= 1800;
    call = elapsed < 550 ? 'いっせー' : elapsed < 1100 ? 'のー' :
      !verdict ? 'せっ！' : hit ? 'HIT！' : 'MISS！';
    if (elapsed >= 1100) {
      number = declaration;
      opponent = declarer !== state.you;
    }
    turnText = state.phase === 'confirm' ? '結果確認' : '結果を表示中';
  } else {
    const winner = state.players.find(player => player.rank === 1);
    call = winner?.id === state.you && !winner.forfeited ? 'YOU WIN!' : '対戦終了';
    turnText = '対戦終了';
  }
  for (const [id, text] of [['call', call], ['turn', turnText], ['time', timeText]]) {
    if (find(id).textContent !== text) find(id).textContent = text;
  }
  find('call').classList.toggle('round-verdict', verdict);
  window.showDeclaration(find('number'), number, opponent);
  arena(elapsed, showingResult);
}

function render() {
  renderConnection();
  const inGame = state && state.phase !== 'lobby';
  const active = ['turn', 'reveal', 'confirm'].includes(state?.phase);
  find('mode').toggleAttribute('data-active', active);
  const waiting = state?.phase === 'lobby';
  find('invite').hidden = !!inGame;
  find('waiting').hidden = !waiting;
  if (waiting) {
    const count = '参加人数 ' + state.players.length + '/4人';
    if (find('player-count').textContent !== count) find('player-count').textContent = count;
    find('waiting-hint').hidden = state.host === state.you;
  }
  find('players').hidden = active;
  const isConnected = socket?.readyState === WebSocket.OPEN && !!state;
  find('game').hidden = !inGame;
  find('choice').hidden = true;
  find('review').hidden = true;
  find('start').hidden = true;
  if (!state) return;
  roster();

  const me = state.players.find(player => player.id === state.you);
  if (!inGame || state.phase === 'finished') {
    find('start').textContent = inGame ? '再戦する' : '対戦開始';
    find('start').hidden = state.host !== state.you;
    find('start').disabled = !isConnected || !!pending ||
      state.players.some(player => !player.left && !player.connected) ||
      state.players.filter(player => player.connected).length < 2;
  }
  if (!inGame) return;
  if (state.phase === 'confirm' && state.confirmation) {
    const { count, total, eligible, confirmed } = state.confirmation;
    find('review').hidden = false;
    find('confirm-progress').textContent = '確認済み ' + count + '/' + total + '人';
    find('confirm').disabled = !isConnected || !!pending || confirmed || !eligible;
    find('confirm-wait').textContent = confirmed || !eligible ? 'ほかのプレイヤーの確認待ち' : '';
  }
  find('round').textContent = 'ROUND ' + state.round;
  const key = state.match + ':' + state.round;
  if (key !== turnKey) {
    turnKey = key;
    find('thumbs').value = '0';
    find('guess').value = '0';
  }
  if (state.phase === 'turn' && me.hands && !me.rank) {
    find('choice').hidden = false;
    const canChoose = isConnected && !me.ready && !pending && performance.now() < localDeadline;
    find('thumbs').disabled = find('guess').disabled = find('lock').disabled = !canChoose;
    find('lock').textContent = me.ready ? '確定済み' : '選択を確定';
    options(find('thumbs'), 0, me.hands, find('thumbs').value);
    const isDeclarer = state.declarer === me.id;
    find('guess-label').hidden = !isDeclarer;
    if (isDeclarer) {
      const thumbs = Number(find('thumbs').value);
      const others = state.players.filter(p => p.id !== me.id && !p.rank);
      options(find('guess'), thumbs, thumbs + others.reduce((sum, p) => sum + p.hands, 0),
        find('guess').value);
    }
  }
  updateClock();
}

byId('game-modes').onchange = updateDifficulty;
byId('start-game').onclick = () => showScreen(byId('mode-online').checked ? 'online' : 'pc');
function returnToTitle() {
  const url = new URL(location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    window.history.replaceState(null, '', url.href);
    invite = null;
  }
  window.stopPc();
  try { speechSynthesis.cancel(); } catch { /* Speech synthesis is optional. */ }
  showScreen('title');
}
byId('title-back').onclick = byId('invite-back').onclick = returnToTitle;
const settings = byId('settings');
byId('settings-open').onclick = () => settings.showModal();
byId('reset').onclick = () => {
  settings.close();
  window.reset();
};
for (const id of ['title-sound', 'sound']) {
  byId(id).onchange = event => {
    setSound(event.target.checked, true);
    if (!event.target.checked) {
      try { speechSynthesis.cancel(); } catch { /* Speech synthesis is optional. */ }
    }
  };
}
for (const id of ['online-name', 'online-code', 'invite-name']) byId(id).addEventListener('input', renderEntryButtons);
byId('invite-entry').onsubmit = event => { event.preventDefault(); enter('join'); };
find('create').onclick = () => enter('create');
find('entry').onsubmit = event => { event.preventDefault(); enter('join'); };
find('start').onclick = () => send('start');
find('thumbs').onchange = render;
find('lock').onclick = () => {
  const fields = { thumbs: Number(find('thumbs').value) };
  if (state.declarer === state.you) fields.guess = Number(find('guess').value);
  send('choose', fields);
};
find('confirm').onclick = () => {
  if (state?.phase === 'confirm' && state.confirmation?.eligible && !state.confirmation.confirmed && !pending) {
    send('confirm');
  }
};
find('leave').onclick = () => {
  if (!state || socket?.readyState !== WebSocket.OPEN) return endSession('退出しました。');
  if (leaving) return;
  leaving = true;
  send('leave');
};
async function copyInvite() {
  const field = find('invite-url');
  try {
    await navigator.clipboard.writeText(field.value);
    status('招待URLをコピーしました。');
  } catch {
    field.hidden = false;
    field.select();
    status('表示した招待URLをコピーしてください。');
  }
}
find('copy').onclick = copyInvite;
find('share').onclick = async () => {
  if (sharing || !session) return;
  const data = { title: 'THUMB BATTLE', text: '友達と指スマで勝負しよう！', url: inviteUrl(session.code) };
  sharing = true;
  find('share').disabled = true;
  try {
    if (typeof navigator.share === 'function' &&
        (typeof navigator.canShare !== 'function' || navigator.canShare(data))) {
      try {
        await navigator.share(data);
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    if (session && data.url === inviteUrl(session.code)) await copyInvite();
  } finally {
    sharing = false;
    find('share').disabled = false;
  }
};

if (invite !== null) {
  byId('invite-code').textContent = isRoomCode(invite) ? invite : '—';
  if (isRoomCode(invite) && session && session.code !== invite) saveSession(null);
}
if (session || invite !== null) byId('mode-online').checked = true;
updateDifficulty();
let soundEnabled = true;
try { soundEnabled = localStorage.getItem('thumb-battle-sound') !== 'false'; } catch { /* Storage can be disabled. */ }
setSound(soundEnabled);
showScreen(invite !== null && (!session || invite !== session.code) ? 'invite' : session ? 'online' : 'title', false);
if (screen === 'invite' && !isRoomCode(invite)) {
  status('この招待URLには有効な6桁のルームコードがありません。友達から届いたリンクを確認してください。');
} else if (screen === 'invite' && !endpoint) {
  status('現在、友達と対戦は利用できません。時間をおいてお試しください。');
}
setInterval(updateClock, 50);
