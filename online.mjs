import { productionOrigin } from './online-config.mjs';

const find = suffix => document.getElementById('online-' + suffix);
const storageKey = 'thumb-battle-online-v1';
const invite = new URL(location.href).searchParams.get('room');
const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const endpoint = local ? 'http://127.0.0.1:8787' : productionOrigin;
const errors = {
  invalid: 'プレイヤー名と招待コード、または送信した選択を確認してください。',
  missing: 'ルームが見つかりません。招待コードを確認してください。',
  closed: '満員、またはすでに対戦が始まっています。',
  rate: '操作が続いています。1分ほど待ってからお試しください。',
  host: '対戦を開始できるのはルームの作成者です。',
  players: '接続中のプレイヤーが2人以上そろうまでお待ちください。',
  phase: 'ターンが切り替わりました。',
  locked: 'このターンの選択は確定済みです。'
};

let session, socket, state, retryTimer, retries = 0;
let entering = false, pending = '', online = false;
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
  find('status').textContent = text;
}

function mode(enabled) {
  if (online === enabled) return;
  online = enabled;
  document.getElementById('pc-mode').hidden = enabled;
  document.getElementById('level').hidden = enabled;
  document.getElementById('pc-mode-button').setAttribute('aria-pressed', !enabled);
  find('mode-button').setAttribute('aria-pressed', enabled);
  find('mode').hidden = !enabled;
  if (enabled && !endpoint) status('オンライン対戦は公開準備中です。');
  else if (enabled && session && !socket && !retryTimer) connect();
}

function inviteUrl(code) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  return url.href;
}

function renderConnection() {
  find('entry').hidden = !!session;
  find('room').hidden = !session;
  find('create').disabled = !endpoint || entering;
  find('join').disabled = !endpoint || entering;
  if (session) {
    find('room-code').textContent = session.code;
    find('invite-url').value = inviteUrl(session.code);
  } else {
    find('invite-url').hidden = true;
    find('players').replaceChildren();
  }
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
  status(text);
  render();
}

async function enter(action) {
  if (!endpoint || entering || session || !find('name').reportValidity()) return;
  const name = find('name').value.trim();
  const code = find('code').value.trim();
  if (!name || [...name].length > 20) return status('プレイヤー名を1〜20文字で入力してください。');
  if (action === 'join' && !/^[0-9]{6}$/.test(code)) return status('6桁の招待コードを入力してください。');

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
      status(errors[data.error] ?? '接続できませんでした。時間をおいてお試しください。');
      return;
    }
    saveSession({ code: data.code, token: data.token });
    find('code').value = data.code;
    connect();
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
  const connection = new WebSocket(url, session.token);
  socket = connection;
  render();
  const timer = setTimeout(() => {
    if (connection.readyState === WebSocket.CONNECTING) connection.close();
  }, 7_000);
  connection.addEventListener('message', event => {
    if (socket !== connection) return;
    const message = JSON.parse(event.data);
    pending = '';
    if (message.type === 'error') {
      status(errors[message.error] ?? '操作を受け付けられませんでした。');
    } else {
      clearTimeout(timer);
      retries = 0;
      state = message;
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
      endSession('再接続できませんでした。招待コードから参加し直してください。');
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

function arena(showReveal) {
  const order = state.players.filter(player => player.id !== state.you).map(player => player.id);
  const fingerprints = [state.you, ...order];
  if (displayedMatch !== state.match || fingerprints.join(',') !== arrangedIds.join(',')) {
    displayedMatch = state.match;
    arrangedIds = fingerprints;
    find('hands').replaceChildren();
    insertHands(find('hands'), state.you, false);
    find('opponents').replaceChildren(...order.map(id => {
      const seat = document.createElement('div');
      const name = document.createElement('span');
      const hands = document.createElement('div');
      seat.className = 'online-opponent';
      name.textContent = state.players.find(player => player.id === id).name;
      insertHands(hands, id, true);
      seat.append(name, hands);
      return seat;
    }));
  }
  for (const player of state.players) {
    const ownSeat = player.id === state.you;
    const holder = ownSeat ? find('hands') : find('opponents').children[order.indexOf(player.id)].lastChild;
    const showing = state.phase === 'reveal' && showReveal < 1800;
    const hands = showing ? state.reveal.hands[player.id] ?? player.hands : player.hands;
    const raised = showing && showReveal >= 1100 ? state.reveal.choices[player.id] ?? 0 : 0;
    Array.from(holder.children).forEach((element, index) => {
      element.classList.toggle('gone', index >= hands || player.forfeited && !showing);
      element.classList.toggle('up', index < raised);
    });
  }
}

function updateClock() {
  if (!online || !state || state.phase === 'lobby') return;
  const remaining = Math.max(0, localDeadline - performance.now());
  const elapsed = state.phase === 'reveal' ? 2800 - remaining : Infinity;
  let call = 'READY?';
  let result = '';
  let turnText = '';
  if (state.phase === 'turn') {
    const declarer = state.players.find(player => player.id === state.declarer);
    turnText = (declarer.id === state.you ? 'あなたのターン' : declarer.name + 'のターン') +
      ' ／ 残り ' + Math.ceil(remaining / 1000) + ' 秒';
    if (!remaining) find('lock').disabled = true;
  } else if (state.phase === 'reveal') {
    const { declaration, total, hit, declarer } = state.reveal;
    const revealKey = state.match + ':' + state.round;
    if (announced !== revealKey) {
      announced = revealKey;
      if (elapsed < 900 && find('sound').checked) {
        try {
          const voice = new SpeechSynthesisUtterance('いっせーのーせ' + (declaration === null ? '' : '、' + declaration));
          voice.lang = 'ja-JP';
          speechSynthesis.speak(voice);
        } catch { /* Speech synthesis is optional. */ }
      }
    }
    call = elapsed < 550 ? 'いっせー' : elapsed < 1100 ? 'のー' :
      elapsed < 1800 ? 'せ！' : hit ? 'HIT！' : 'MISS！';
    if (elapsed >= 1100) {
      const name = state.players.find(player => player.id === declarer).name;
      result = name + (declaration === null ? 'は時間切れ' : 'の宣言 ' + declaration + '本') +
        ' ／ 実際 ' + total + '本';
    }
    turnText = '結果を表示中';
  } else {
    const winner = state.players.find(player => player.rank === 1);
    call = winner?.id === state.you && !winner.forfeited ? 'YOU WIN!' : '対戦終了';
    result = winner && !winner.forfeited ? '1位 ' + winner.name : '';
    turnText = '対戦終了';
  }
  for (const [id, text] of [['call', call], ['result', result], ['turn', turnText]]) {
    if (find(id).textContent !== text) find(id).textContent = text;
  }
  arena(elapsed);
}

function render() {
  renderConnection();
  const inGame = state && state.phase !== 'lobby';
  const isConnected = socket?.readyState === WebSocket.OPEN && !!state;
  find('game').hidden = !inGame;
  find('choice').hidden = true;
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
    if (!inGame && isConnected && !find('status').textContent) status('対戦相手を待っています。');
  }
  if (!inGame) return;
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
    find('guess').hidden = find('guess-label').hidden = !isDeclarer;
    if (isDeclarer) {
      const thumbs = Number(find('thumbs').value);
      const others = state.players.filter(p => p.id !== me.id && !p.rank);
      options(find('guess'), thumbs, thumbs + others.reduce((sum, p) => sum + p.hands, 0),
        find('guess').value);
    }
  }
  updateClock();
}

find('mode-button').onclick = () => mode(true);
document.getElementById('pc-mode-button').onclick = () => mode(false);
find('create').onclick = () => enter('create');
find('entry').onsubmit = event => { event.preventDefault(); enter('join'); };
find('start').onclick = () => send('start');
find('thumbs').onchange = render;
find('lock').onclick = () => {
  const fields = { thumbs: Number(find('thumbs').value) };
  if (state.declarer === state.you) fields.guess = Number(find('guess').value);
  send('choose', fields);
};
find('leave').onclick = () => {
  if (!state || socket?.readyState !== WebSocket.OPEN) return endSession('退出しました。');
  if (leaving) return;
  leaving = true;
  send('leave');
};
find('copy').onclick = async () => {
  const field = find('invite-url');
  try {
    await navigator.clipboard.writeText(field.value);
    status('招待URLをコピーしました。');
  } catch {
    field.hidden = false;
    field.select();
    status('表示した招待URLをコピーしてください。');
  }
};

if (invite && /^[0-9]{6}$/.test(invite)) {
  find('code').value = invite;
  if (session && session.code !== invite) saveSession(null);
}
render();
if (session || invite && /^[0-9]{6}$/.test(invite)) mode(true);
setInterval(updateClock, 200);
