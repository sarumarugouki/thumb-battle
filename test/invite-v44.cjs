const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const base = process.env.THUMB_PAGE || 'http://127.0.0.1:8080/';
const sizes = [[375,490],[375,667],[375,812],[390,844],[430,932],[1280,800]];
test('normal and direct invitation routes at all requested sizes', async t => {
  const browser = await chromium.launch();
  t.after(()=>browser.close());
  for (const [width,height] of sizes) {
    const page = await browser.newPage({viewport:{width,height},isMobile:width<500,hasTouch:width<500});
    await page.goto(base);
    await page.getByText('Ver.4.4',{exact:true}).waitFor();
    assert(await page.getByText('1人で気軽に遊ぶ').isVisible());
    assert(await page.getByText('2〜4人で一緒に遊ぶ').isVisible());
    await page.goto(base+'?room=012345');
    await page.getByText('対戦に招待されました！',{exact:true}).waitFor();
    assert(await page.locator('#title-screen').isHidden());
    assert(await page.locator('#online-create').isHidden());
    assert(await page.locator('#online-code').isHidden());
    assert.equal(await page.locator('#invite-code').textContent(),'012345');
    assert(await page.locator('#invite-join').isDisabled());
    await page.locator('#invite-name').fill('   ');
    assert(await page.locator('#invite-join').isDisabled());
    await page.locator('#invite-name').fill('Guest');
    assert(await page.locator('#invite-join').isEnabled());
    const box=await page.locator('#invite-join').boundingBox();
    const viewport=await page.evaluate(()=>visualViewport.height);
    assert(box.y+box.height<=viewport && box.height>=44);
    await page.close();
  }
});
test('invalid and unavailable invitations, including expired links',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(base+'?room=abc');
  await page.locator('#invite-status').filter({hasText:'有効な6桁'}).waitFor();
  assert(await page.locator('#invite-join').isDisabled());
  await page.locator('#invite-back').click();
  assert.equal(new URL(page.url()).search,'');
  await page.locator('#title-screen').waitFor();
  for(const [status,data,line] of [
    [404,{error:'missing'},'有効期限が切れています'],
    [409,{error:'closed',reason:'full'},'満員です'],
    [409,{error:'closed',reason:'started'},'すでに対戦が始まっています']
  ]){
    await page.route('**/rooms/join',route=>route.fulfill({status,json:data}));
    await page.goto(base+'?room=012345');
    await page.locator('#invite-name').fill('Guest');
    await page.locator('#invite-join').click();
    await page.locator('#invite-status').filter({hasText:line}).waitFor();
    assert(await page.locator('#invite-back').isEnabled());
    await page.unroute('**/rooms/join');
  }
});
test('copy, share and fallback; 4-, 3- and 2-player complete matches', {timeout:120000}, async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const pages=[];
  const make=async()=>{const p=await browser.newPage({viewport:{width:375,height:490},hasTouch:true,isMobile:true});pages.push(p);return p;};
  const host=await make();
  await host.addInitScript(()=>{
    window.copies=[];
    window.shares=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async data=>{copies.push(data);}}});
    Object.defineProperty(navigator,'share',{configurable:true,writable:true,value:async data=>{shares.push(data);}});
    Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});
  });
  await host.goto(base);
  await host.locator('#game-modes').getByText('友達と対戦',{exact:true}).click();
  await host.locator('#start-game').click();
  await host.getByText('ルームコードで参加',{exact:true}).waitFor();
  await host.locator('#online-name').fill('Host');
  await host.locator('#online-create').click();
  await host.locator('#online-waiting-title').waitFor();
  const code=await host.locator('#online-room-code').textContent();
  const url=base+'?room='+code;
  await host.locator('#online-copy').click();
  assert.deepEqual(await host.evaluate(()=>copies),[url]);
  await host.locator('#online-share').click();
  assert.equal(await host.evaluate(()=>shares[0].url),url);
  await host.evaluate(()=>{navigator.share=undefined;});
  await host.locator('#online-share').click();
  assert.deepEqual(await host.evaluate(()=>copies),[url,url]);
  for(let i=1;i<4;i++) {
    const p=await make();
    let posts=0;
    p.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/rooms/join'))posts++;});
    await p.goto(url);
    await p.locator('#invite-name').fill('Seat '+i);
    await p.evaluate(()=>{
      const button=document.querySelector('#invite-join');
      button.click();button.click();button.click();
    });
    await p.locator('#online-waiting-title').waitFor();
    assert.equal(posts,1);
    assert(await p.locator('#online-start').isHidden());
    assert(await p.getByText('ホストが対戦を開始するとゲームが始まります',{exact:true}).isVisible());
    assert((await p.locator('#online-players').textContent()).includes('Seat '+i+'　あなた'));
  }
  await host.locator('#online-player-count').filter({hasText:'4/4人'}).waitFor();
  assert((await host.locator('#online-players').textContent()).includes('Host　あなた・ホスト'));
  const extra=await browser.newPage();
  await extra.goto(url);
  await extra.locator('#invite-name').fill('Extra');
  await extra.locator('#invite-join').click();
  await extra.locator('#invite-status').filter({hasText:'満員です'}).waitFor();
  for(let count=4;count>=2;count--) {
    await host.locator('#online-start').click();
    if(count===4){
      await extra.locator('#invite-join').click();
      await extra.locator('#invite-status').filter({hasText:'すでに対戦が始まっています'}).waitFor();
      await extra.close();
    }
    for(let round=1;round<=2*count-1;round++){
      for(const p of pages) await p.locator('#online-round').filter({hasText:new RegExp('^ROUND '+round+'$')}).waitFor();
      assert(await host.locator('#online-waiting-title').isHidden());
      const choices=await Promise.all(pages.map(p=>p.locator('#online-choice').isVisible()));
      await Promise.all(pages.filter((_,i)=>choices[i]).map(p=>p.locator('#online-lock').click()));
      await Promise.all(pages.map(p=>p.locator('#online-confirm').waitFor()));
      await Promise.all(pages.map(p=>p.locator('#online-confirm').click()));
    }
    await host.locator('#online-start').filter({hasText:'再戦する'}).waitFor();
    assert.equal(await host.locator('#online-players li').count(),count);
    const leaving=pages.pop();
    await leaving.locator('#online-leave').click();
    await leaving.locator('#invite-status').filter({hasText:'退出しました'}).waitFor();
    await leaving.close();
    console.log(count+' players: completed match and rankings');
  }
  await host.locator('#online-leave').click();
  await host.getByText('退出しました。',{exact:true}).waitFor();
  const ended = await browser.newPage();
  await ended.goto(url);
  await ended.locator('#invite-name').fill('Late guest');
  await ended.locator('#invite-join').click();
  await ended.locator('#invite-status').filter({hasText:'ルームが見つかりません'}).waitFor();
});
