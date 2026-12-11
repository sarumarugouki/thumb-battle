const $=id=>document.getElementById(id);let y,c,own,guess,turn,round,busy,over,history,awaiting,playAfter,version=0,uy=0,uc=0,timer;
function hand(id,i,enemy){return '<svg viewBox="0 0 125 190" width="100%" height="100%" style="transform:'+(enemy?'rotate(180deg) ':'')+(i?'scaleX(-1)':'')+'"><defs><linearGradient id="s'+id+'" x2="1" y2=".4"><stop stop-color="#f4d3b5"/><stop offset=".48" stop-color="#e1b28d"/><stop offset="1" stop-color="#b78260"/></linearGradient></defs><g fill="url(#s'+id+')" stroke="#b18466" stroke-width=".7"><path d="M25 190 L20 144 Q9 124 11 100 Q5 79 19 68 Q28 53 40 63 Q45 48 59 58 Q69 49 79 66 Q94 64 104 82 Q113 109 100 139 L99 190Z"/><path d="M15 91 Q22 73 40 78 Q52 80 58 91 M27 70 Q42 63 53 77 M47 63 Q60 58 70 74" fill="none" opacity=".5"/><g class="thumb"><path d="M65 127 Q48 106 60 83 L65 24 Q65 7 80 5 Q97 5 99 24 L98 72 Q106 98 98 124 Q82 139 65 127Z"/><rect x="71" y="10" width="22" height="27" rx="9" fill="#e8bcb0"/><path d="M67 49 Q82 44 97 49 M67 55 Q83 51 97 55" fill="none"/></g></g></svg>'}
for(const s of ['you','pc'])for(let i=0;i<2;i++){let d=document.createElement('div');d.className='hand';d.innerHTML=hand(s+i,i,s==='pc');$(s).append(d)}
function popup(){clearTimeout(timer);$('banner').textContent=turn?'COMのターン':'あなたのターン';$('banner').style.background=turn?'#b74d36':'#2869b8';$('popup').className='';void $('popup').offsetWidth;$('popup').className='show';timer=setTimeout(()=>$('popup').className='',1200)}
function buttons(id, max, val, disabled, fn, suffix = '') {
  const row = $(id);
  while (row.children.length > max + 1) row.lastElementChild.remove();
  for (let i = 0; i <= max; i++) {
    let button = row.children[i];
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.textContent = i + suffix;
      row.append(button);
    }
    button.classList.toggle('on', i === val);
    button.setAttribute('aria-pressed', String(i === val));
    button.disabled = disabled(i);
    button.onclick = () => fn(i);
  }
}
function render() {
  for (const [side, hands, raised] of [['you', y, uy], ['pc', c, uc]]) {
    Array.from($(side).children).forEach((element, i) => {
      element.className = 'hand' + (i >= hands ? ' gone' : '') + (i < raised && i < hands ? ' up' : '');
    });
  }
  $('ys').textContent = 'YOU ' + '●'.repeat(y) + '○'.repeat(2 - y);
  $('cs').textContent = 'COM ' + '●'.repeat(c) + '○'.repeat(2 - c);
  $('round').textContent = 'ROUND ' + round;
  $('bar').textContent = over ? '対戦終了' : turn ? 'COMのターン' : 'あなたのターン';
  $('bar').style.background = $('play').style.background = turn ? '#b74d36' : '#2869b8';
  const locked = busy || awaiting || over;
  buttons('own', y, own, () => locked, value => {
    own = value;
    guess = Math.max(own, Math.min(own + c, guess));
    render();
  }, '本');
  buttons('guess', y + c, guess, value => locked || turn || value < own || value > own + c, value => {
    guess = value;
    render();
  });
  $('guessarea').hidden = !!turn || over;
  $('notice').hidden = !turn || over;
  $('play').hidden = awaiting;
  $('pc-confirm').hidden = !awaiting;
  $('pc-confirm').textContent = over ? 'もう一度' : '確認・次へ';
  $('play').disabled = locked;
  $('play').textContent = over ? '対戦終了' : busy ? '対戦中…' : turn ? 'COMと対戦！' : 'いっせーのーせ、' + guess + '！';
}

function showDeclaration(element, value, opponent) {
  element.parentElement.toggleAttribute('data-declared', value !== null);
  if (value === null) {
    if (element.textContent) element.textContent = '';
    element.hidden = true;
    return;
  }
  const number = String(value);
  if (element.textContent !== number) element.textContent = number;
  element.classList.toggle('opponent-declaration', opponent);
  element.hidden = false;
}

function pcMessage(message, result = false) {
  $('msg').textContent = message;
  $('msg').classList.toggle('round-verdict', result);
}
function say(t){if(!$('sound').checked)return;try{let u=new SpeechSynthesisUtterance(t);u.lang='ja-JP';speechSynthesis.speak(u)}catch(e){}}
function reset() {
  version++;
  y = c = 2;
  own = 0;
  guess = 2;
  turn = 0;
  round = 1;
  busy = over = awaiting = false;
  playAfter = 0;
  history = [];
  uy = uc = 0;
  $('confetti').replaceChildren();
  $('pc-winner').textContent = '';
  $('pc-winner').classList.remove('opponent-win');
  pcMessage('READY?');
  showDeclaration($('pc-number'), null);
  try { speechSynthesis.cancel(); } catch { /* Speech synthesis is optional. */ }
  render();
  popup();
}
function predict(n){if($('level').value==='easy')return n+Math.floor(Math.random()*(y+1));let p=$('level').value==='hard'&&history.length?Math.max(.1,Math.min(.9,history.reduce((a,b)=>a+b,0)/history.length)):.5;let a=y===1?[1-p,p]:[(1-p)**2,2*p*(1-p),p*p];let best=a.map((v,i)=>v===Math.max(...a)?i:-1).filter(i=>i>=0);return n+best[Math.floor(Math.random()*best.length)]}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
$('play').onclick = async () => {
  if (busy || awaiting || over || performance.now() < playAfter) return;
  const token = version;
  let pcThumbs = 0;
  for (let i = 0; i < c; i++) if (Math.random() < .5) pcThumbs++;
  const declaration = turn ? predict(pcThumbs) : guess;
  const playerThumbs = own;
  busy = true;
  render();
  say('いっせーのーせ、' + declaration);
  for (const call of ['いっせー', 'のー']) {
    pcMessage(call);
    await wait(550);
    if (token !== version) return;
  }

  pcMessage('せっ！');
  showDeclaration($('pc-number'), declaration, !!turn);
  uy = playerThumbs;
  uc = pcThumbs;
  render();
  await wait(700);
  if (token !== version) return;

  const hit = playerThumbs + pcThumbs === declaration;
  history.push(playerThumbs / y);
  pcMessage(hit ? 'HIT！' : 'MISS！', true);
  if (hit) {
    await wait(600);
    if (token !== version) return;
    if (turn) c--;
    else y--;
    render();
    await wait(400);
    if (token !== version) return;
  }
  busy = false;
  awaiting = true;
  over = !y || !c;
  if (over) showWinner();
  render();
};

function showWinner() {
  $('pc-winner').textContent = !y ? 'あなたの勝ち' : 'COMの勝ち';
  $('pc-winner').classList.toggle('opponent-win', !!y);
  if (!y) {
    for (let i = 0; i < 55; i++) {
      const piece = document.createElement('i');
      piece.style.cssText = 'left:' + Math.random() * 100 + '%;background:' +
        ['#f5cb65', '#fff', '#6faaff', '#f08283', '#7ce0b1'][i % 5] +
        ';animation-delay:' + Math.random() * .9 + 's';
      $('confetti').append(piece);
    }
  }
  say(!y ? 'あなたの勝利！' : 'COMの勝利！');
}

$('pc-confirm').onclick = () => {
  if (!awaiting) return;
  awaiting = false;
  if (over) {
    reset();
    // Leave a short guard for a second tap where the play button now appears.
    playAfter = performance.now() + 350;
    return;
  }
  uy = uc = own = 0;
  guess = Math.min(2, c);
  turn = 1 - turn;
  round++;
  // A second tap on the same spot must not start the newly visible turn.
  playAfter = performance.now() + 350;
  showDeclaration($('pc-number'), null);
  pcMessage('READY?');
  render();
  popup();
};
for (let i = 0; i < 2; i++) {
  const illustration = document.createElement('div');
  illustration.className = 'hand up';
  illustration.innerHTML = hand('title' + i, i, false);
  $('title-art').append(illustration);
}

function stopPc() {
  version++;
  clearTimeout(timer);
  $('popup').className = '';
}
