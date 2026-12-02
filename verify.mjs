import './mute-auto.mjs'
import { MUTE_LAUNCH, muteContext } from './mute.mjs'
// 検証。node verify.mjs（音は出さない。切る操作は全部、ひもの画面座標を本物のマウス・指でなぞる／押す）
import { chromium, webkit } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
const ROOT = import.meta.dirname
mkdirSync(ROOT + '/shots', { recursive: true })
const PORT = Number(process.env.VPORT || 6271)
const server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) } })
await new Promise(r => setTimeout(r, 400))
const URL0 = `http://localhost:${PORT}/`
let pass = 0, fail = 0
const results = []
async function t(name, fn) {
  try { const r = await fn(); if (r === false) throw new Error('false'); pass++; results.push(`ok   ${name}${r && r !== true ? '  ' + JSON.stringify(r) : ''}`) }
  catch (e) { fail++; results.push(`FAIL ${name}  ${e.message.split('\n')[0]}`) }
}
const expect = (c, msg) => { if (!c) throw new Error(msg) }
async function open(browser, opts = {}, q = '') {
  const ctx = await browser.newContext({ locale: 'ja-JP', viewport: { width: 390, height: 844 }, ...opts })
  await muteContext(ctx)
  await ctx.addInitScript(() => { try { if (!sessionStorage.getItem('keep')) localStorage.clear() } catch (e) {} })
  const p = await ctx.newPage(); p.errs = []
  p.on('pageerror', e => p.errs.push('pageerror ' + e.message))
  p.on('console', m => { if (m.type() === 'error') p.errs.push('console ' + m.text()) })
  p.on('requestfailed', r => { if (!/fonts\.(googleapis|gstatic)/.test(r.url())) p.errs.push('reqfail ' + r.url()) })
  await p.goto(URL0 + q); await p.waitForFunction(() => window.__roperReady, null, { timeout: 15000 })
  return p
}
// ボタンを本物のマウス・指で押す（CTA は脈打つので座標で押す）
const tap = async (p, sel, touch) => { const r = await p.locator(sel).boundingBox(); if (!r) throw new Error('no box ' + sel); const x = r.x + r.width / 2, y = r.y + r.height / 2; if (touch) await p.touchscreen.tap(x, y); else await p.mouse.click(x, y) }
// ひもを横切る線（画面座標・72px）。直角から試し、横・斜めと角度を変えて「そのひもだけ」を横切る線を使う（人も角度を変えてなぞる）
async function swipeLine(p, id) {
  const r = await p.evaluate(id => {
    const E = window.RopeEngine, w = roper.w, v = roper.view, pt = E.ropePoint(w, id); if (!pt || pt.cut) return null
    const top = document.querySelector('.hud').getBoundingClientRect().bottom, W = innerWidth, H = innerHeight
    const segX = (ax, ay, bx, by, cx, cy, dx, dy) => { const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx); if (Math.abs(d) < 1e-9) return false; const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d, u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d; return t >= 0 && t <= 1 && u >= 0 && u <= 1 }
    const sx = x => v.ox + x * v.s, sy = y => v.oy + y * v.s, base = Math.atan2(pt.tx, -pt.ty), L = 36
    const X = sx(pt.x), Y = sy(pt.y)
    for (const a of [base, 0, base + 0.45, base - 0.45, base + 0.9, base - 0.9, base + 1.3, base - 1.3]) {
      const x0 = X - Math.cos(a) * L, y0 = Y - Math.sin(a) * L, x1 = X + Math.cos(a) * L, y1 = Y + Math.sin(a) * L
      if (Math.min(x0, x1) < 2 || Math.max(x0, x1) > W - 2 || Math.min(y0, y1) < top + 1 || Math.max(y0, y1) > H - 2) continue
      let clash = false
      for (const q of w.ropes) { if (q.anyCut) continue; let hit = false; for (let j = 0; j < q.n; j++) { const a0 = E.nodePos(q, j), a1 = E.nodePos(q, j + 1); if (segX(x0, y0, x1, y1, sx(a0.x), sy(a0.y), sx(a1.x), sy(a1.y))) { hit = true; break } } if (hit !== (q.id === id)) { clash = true; break } }
      if (!clash) return { x0, y0, x1, y1, x: X, y: Y }
    }
    return { none: true, x: X, y: Y }
  }, id)
  expect(r, 'rope not found ' + id); expect(!r.none, `no clean 72px swipe for ${id} at ${Math.round(r.x)},${Math.round(r.y)}`)
  return r
}
const cutState = p => p.evaluate(() => roper.w.ropes.map(r => r.id + (r.anyCut ? 1 : 0)).join())
// how: 'mouse'（なぞる）・'touch'（Chromium の指でなぞる。CDP の本物のタッチ）・'tap'（指で押すだけ）
async function cutRope(p, id, how) {
  const s = await swipeLine(p, id)
  const vw = await p.evaluate(() => [innerWidth, innerHeight, document.querySelector('.hud').getBoundingClientRect().bottom])
  expect(s.x > 0 && s.x < vw[0] && s.y > vw[2] && s.y < vw[1], `rope ${id} cut point off screen ${Math.round(s.x)},${Math.round(s.y)}`)
  const before = await p.evaluate(id => roper.w.ropes.find(r => r.id === id).anyCut, id)
  expect(!before, 'already cut ' + id)
  const others = await p.evaluate(id => roper.w.ropes.filter(r => r.id !== id).map(r => r.anyCut), id)
  if (how === 'tap') await p.touchscreen.tap(s.x, s.y)
  else if (how === 'touch') {
    const cdp = p.__cdp || (p.__cdp = await p.context().newCDPSession(p))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: s.x0, y: s.y0 }] })
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: s.x0 + (s.x1 - s.x0) * k / 8, y: s.y0 + (s.y1 - s.y0) * k / 8 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await p.mouse.move(s.x0, s.y0); await p.mouse.down()
    await p.mouse.move(s.x1, s.y1, { steps: 8 }); await p.mouse.up()
  }
  const after = await p.evaluate(id => roper.w.ropes.find(r => r.id === id).anyCut, id)
  expect(after, `${how} on rope ${id} did not cut`)
  const others2 = await p.evaluate(id => roper.w.ropes.filter(r => r.id !== id).map(r => r.anyCut), id)
  expect(others.every((v, i) => v === others2[i] || v), `${how} on ${id} also cut another rope`)
}
const finishRun = p => p.evaluate(() => { for (let i = 0; i < 2400 && !roper.sheet; i++) roper.dbg.step(1); return { state: roper.w.state, reason: roper.w.reason, t: +roper.w.t.toFixed(2), sheet: roper.sheet } })
// 台本と同じ間合いで、時間を止めたまま進めて切る
async function playLevel(p, i, steps, how) {
  await p.evaluate(i => { roper.load(i, { variant: { tie: false } }); roper.dbg.pause(true); roper.dbg.settleView() }, i)
  for (const [id, wait] of steps) {
    await p.evaluate(n => roper.dbg.step(n), Math.ceil(wait * 60 - 1e-6))
    if (await p.evaluate(() => roper.w.state !== 'play')) break   // 先に決着したら、残りは切れない
    await cutRope(p, id, how)
  }
  return finishRun(p)
}
const overflow = p => p.evaluate(() => {
  const W = document.documentElement.clientWidth, bad = []
  for (const el of document.querySelectorAll('main:not([hidden]) *')) {
    if (el.closest('[hidden]') || (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true }))) continue
    const r = el.getBoundingClientRect(); if (r.width && (r.right > W + 1 || r.left < -1)) bad.push((el.id || el.className || el.tagName) + ':' + Math.round(r.left) + '-' + Math.round(r.right))
  }
  return { sw: document.documentElement.scrollWidth, W, bad: bad.slice(0, 5) }
})
const fit = q => q.evaluate(() => {
  const H = innerHeight, de = document.documentElement, over = []
  if (de.scrollHeight > H + 1) over.push('page:' + de.scrollHeight)
  for (const el of document.querySelectorAll('main:not([hidden]) button,main:not([hidden]) a,#bMute')) { if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue; const r = el.getBoundingClientRect(); if (!r.width) continue; if (r.bottom > H + 1 || r.top < -1) over.push((el.id || el.className) + ':' + Math.round(r.top) + '-' + Math.round(r.bottom)) }
  return { H, over: over.slice(0, 6) }
})
const variance = (p, sel) => p.evaluate(sel => {
  const c = document.querySelector(sel), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  let s = 0, s2 = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 13) { const v = d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11; s += v; s2 += v * v; n++ }
  return Math.round(s2 / n - (s / n) ** 2)
}, sel)
const SIZES = [[360, 640, 'small'], [390, 844, 'phone'], [430, 932, 'big']]

const browser = await chromium.launch(MUTE_LAUNCH)
const p = await open(browser)
const N = await p.evaluate(() => window.LEVELS.length), NB = await p.evaluate(() => window.LEVELS.filter(d => !d.adv).length)
await t('起動時にエラーが出ない・ロード画面が消える', async () => { expect(p.errs.length === 0, p.errs.join('|')); const g = await p.evaluate(() => document.getElementById('boot').classList.contains('gone')); expect(g, 'boot visible') })
await t('ブラウザの拡大が起きない（viewport・ピンチ・Ctrl+ホイール・Ctrl+プラス）', async () => {
  const r = await p.evaluate(() => {
    const vp = document.querySelector('meta[name=viewport]').content
    const g = new Event('gesturestart', { cancelable: true }); document.dispatchEvent(g)
    const w = new WheelEvent('wheel', { ctrlKey: true, deltaY: -10, bubbles: true, cancelable: true }); window.dispatchEvent(w)
    const k = new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true, cancelable: true }); window.dispatchEvent(k)
    return { vp, gesture: g.defaultPrevented, wheel: w.defaultPrevented, key: k.defaultPrevented, ta: getComputedStyle(document.documentElement).touchAction, us: getComputedStyle(document.body).userSelect, cta: getComputedStyle(document.getElementById('stage')).touchAction }
  })
  expect(/user-scalable=no/.test(r.vp) && r.gesture && r.wheel && r.key && r.ta === 'manipulation' && r.us === 'none' && r.cta === 'none', JSON.stringify(r))
})
await t('OGP 一式がある', async () => {
  const r = await p.evaluate(() => ['og:title', 'og:description', 'og:image', 'og:url', 'og:type'].map(k => !!document.querySelector(`meta[property="${k}"]`)).concat(!!document.querySelector('meta[name="twitter:card"]')))
  expect(r.every(Boolean), JSON.stringify(r))
})
await t('全30面・基本12面', async () => { expect(N === 30 && NB === 12, N + ' ' + NB); return N })
await t('広告の言葉がどこにも無い（文言・題名・OGP・画面）', async () => {
  const r = await p.evaluate(() => {
    const txt = JSON.stringify(window.TXT, (k, v) => typeof v === 'function' ? v.toString() + v(3, true) + v(0) + v(2) : v)
    const meta = [...document.querySelectorAll('meta')].map(m => m.content).join(' ') + document.title + document.body.innerText
    return { ja: /広告/.test(txt + meta), en: /\b(ad|ads|the ad)\b/i.test(txt.replace(/\badv/g, '')), title: document.title }
  })
  expect(!r.ja && !r.en && /ひもを切れ/.test(r.title), JSON.stringify(r)); return r.title
})
await t('タイトルの後ろで勝手に解く（何か描けている・ひもが切れる）', async () => {
  await p.waitForFunction(() => roper.w.cuts.length >= 1, null, { timeout: 8000 }).catch(() => {}); const v = await variance(p, '#stage'); const cut = await p.evaluate(() => roper.w.cuts.length)
  expect(v > 300 && cut >= 1, JSON.stringify({ v, cut })); return v
})
await t('始めるで1面・チュートリアルの指がひもの近くにある', async () => {
  await tap(p, '#bStart')
  const r = await p.evaluate(() => ({ lv: roper.lv, tut: roper.tutor, mode: roper.mode }))
  expect(r.lv === 0 && r.tut && r.mode === 'play', JSON.stringify(r))
  await p.waitForTimeout(200)
  const d = await p.evaluate(() => { const el = document.getElementById('tutor').getBoundingClientRect(), xy = roper.ropeXY('A'); return { dx: Math.round(el.left + 60 - xy.x), dy: Math.round(el.top - xy.y) } })
  expect(Math.abs(d.dx) < 4 && d.dy > 0 && d.dy < 20, JSON.stringify(d)); return d
})
await t('チュートリアルは切ると消える・遊び中の文字は2つまで・音は実際には無音（Chromium）', async () => {
  await p.evaluate(() => roper.dbg.pause(true))
  await cutRope(p, 'A', 'mouse')
  await p.evaluate(() => roper.dbg.step(30))
  const r = await p.evaluate(() => ({ tut: roper.tutor, texts: roper.texts(), ok: window.__muteOk(), calls: window.__soundCalls }))
  expect(!r.tut && r.texts.length <= 2 && r.ok && r.calls > 0, JSON.stringify(r)); return r
})

// ---- 全12面: 本物のなぞりで、解き方ならクリア・間違いなら失敗・何もしないとクリアしない
for (let i = 0; i < N; i++) {
  const d = await p.evaluate(i => ({ solve: window.LEVELS[i].solve, wrong: window.LEVELS[i].wrong, wrongs: window.LEVELS[i].wrongs || [] }), i)
  await t(`${i + 1}面: 解き方でクリア ${d.solve.map(s => s.join('@')).join('→')}`, async () => {
    const r = await playLevel(p, i, d.solve, 'mouse'); expect(r.state === 'clear' && r.sheet, JSON.stringify(r))
    const nx = await p.evaluate(() => document.getElementById('bNext').textContent); expect(nx === '次へ', nx)
    await p.screenshot({ path: `${ROOT}/shots/lv${i + 1}-clear.png` })
    return r.t
  })
  await t(`${i + 1}面: 間違いで失敗 ${d.wrong.map(s => s.join('@')).join('→')}`, async () => {
    const r = await playLevel(p, i, d.wrong, 'mouse'); expect(r.state === 'fail' && r.sheet, JSON.stringify(r))
    const nx = await p.evaluate(() => [document.getElementById('bNext').textContent, document.getElementById('narr').textContent])
    expect(nx[0] === 'もう一回' && nx[1].length > 4, JSON.stringify(nx))
    await p.screenshot({ path: `${ROOT}/shots/lv${i + 1}-fail.png` })
    return r.reason
  })
  for (const [k, wr] of d.wrongs.entries()) await t(`${i + 1}面: 間違い${k + 2}で失敗 ${wr.map(s => s.slice(0, 2).join('@')).join('→')}`, async () => {
    const r = await playLevel(p, i, wr, 'mouse'); expect(r.state === 'fail' && r.sheet, JSON.stringify(r)); return r.reason
  })
  await t(`${i + 1}面: 何もしないとクリアしない（20秒）`, async () => {
    await p.evaluate(i => { roper.load(i, { variant: { tie: false } }); roper.dbg.pause(true); roper.dbg.step(1200) }, i)
    const r = await p.evaluate(() => ({ s: roper.w.state, cuts: roper.w.cuts.length })); expect(r.s !== 'clear' && r.cuts === 0, JSON.stringify(r)); return r.s
  })
}
await t('ひもの無い所をなぞっても・押しても切れない', async () => {
  await p.evaluate(() => { roper.load(0); roper.dbg.pause(true); roper.dbg.settleView() })
  const v = await p.evaluate(() => roper.view)
  await p.mouse.move(v.ox + 230 * v.s, v.oy + 400 * v.s); await p.mouse.down(); await p.mouse.move(v.ox + 330 * v.s, v.oy + 380 * v.s, { steps: 6 }); await p.mouse.up()
  await p.mouse.click(v.ox + 300 * v.s, v.oy + 200 * v.s)
  const n = await p.evaluate(() => roper.w.cuts.length); expect(n === 0, n)
})
await t('押すだけ（クリック）でも切れる', async () => {
  await p.evaluate(() => { roper.load(0); roper.dbg.pause(true); roper.dbg.settleView() })
  const xy = await p.evaluate(() => roper.ropeXY('A')); await p.mouse.click(xy.x + 8, xy.y)
  const n = await p.evaluate(() => roper.w.cuts.map(c => c.id).join()); expect(n === 'A', n)
})
await t('2本まとめてなぞると2本とも切れる', async () => {
  await p.evaluate(() => { roper.load(1); roper.dbg.pause(true); roper.dbg.settleView() })
  const a = await p.evaluate(() => roper.ropeXY('A')), b = await p.evaluate(() => roper.ropeXY('B'))
  await p.mouse.move(a.x - 30, a.y); await p.mouse.down(); await p.mouse.move(b.x + 30, b.y, { steps: 14 }); await p.mouse.up()
  const n = await p.evaluate(() => roper.w.cuts.map(c => c.id).sort().join()); expect(n === 'A,B', n)
})
await t('2回失敗した面は、次に切るひもが光る（ヒント）', async () => {
  const before = await p.evaluate(() => { roper.load(1); return roper.hint })   // 2面は上で1回失敗している
  await playLevel(p, 1, await p.evaluate(() => window.LEVELS[1].wrong), 'mouse')
  const after = await p.evaluate(() => { roper.load(1); return roper.hint })
  expect(before === null && after === 'B', JSON.stringify({ before, after }))
  await p.evaluate(() => roper.dbg.pause(true)); await cutRope(p, 'B', 'mouse'); expect(await p.evaluate(() => roper.hint) === 'A', 'hint moves to next rope')
})
for (let i = NB; i < N; i++) await t(`${i + 1}面: 2回失敗するとヒントが順に光る（本物のなぞりで台本どおり）`, async () => {
  const st = await p.evaluate(i => window.LEVELS[i].solve, i)
  await p.evaluate(i => { roper.dbg.fails(i, 2); roper.load(i, { variant: { tie: false } }); roper.dbg.pause(true); roper.dbg.settleView() }, i)
  const seen = []
  for (const [id, wait, flag] of st) {
    const h0 = await p.evaluate(() => roper.hint); expect(h0 === id, `hint ${h0} expected ${id}`)
    await p.evaluate(n => roper.dbg.step(n), Math.ceil(wait * 60 - 1e-6))
    const now = await p.evaluate(() => roper.dbg.hintNow()); expect(now, `hint not bright at ${id}`)
    await cutRope(p, id, 'mouse'); seen.push(id)
  }
  const r = await finishRun(p); expect(r.state === 'clear', JSON.stringify(r)); return seen.join('')
})
await t('タイミングの手のヒントは、早すぎると薄い（21面・26面）', async () => {
  const r = await p.evaluate(() => [20, 25].map(i => { roper.dbg.fails(i, 2); roper.load(i); roper.dbg.pause(true); const a = roper.dbg.hintNow(); roper.dbg.step(Math.round(window.LEVELS[i].solve[0][1] * 60)); return [a, roper.dbg.hintNow()] }))
  expect(r.every(([a, b]) => a === false && b === true), JSON.stringify(r))
})
await t('12面クリアで上級13面へ続く（語りが変わる）', async () => {
  const r = await playLevel(p, NB - 1, await p.evaluate(i => window.LEVELS[i].solve, NB - 1), 'mouse'); expect(r.state === 'clear', JSON.stringify(r))
  const n = await p.evaluate(() => document.getElementById('narr').textContent)
  await tap(p, '#bNext'); const lv = await p.evaluate(() => [roper.mode, roper.lv])
  expect(n === '基本は、ここまでです。この先は上級です。' && lv[0] === 'play' && lv[1] === NB, JSON.stringify([n, lv]))
})
await t('タイミングの面のヒントは、切る時だけ強く光る（7面）', async () => {
  const r = await p.evaluate(() => { roper.dbg.fails(6, 2); roper.load(6); roper.dbg.pause(true); const a = [roper.hint, roper.dbg.hintNow()]; roper.dbg.step(Math.round(3.6 * 60)); a.push(roper.dbg.hintNow()); return a })
  expect(r[0] === 'A' && r[1] === false && r[2] === true, JSON.stringify(r))
})
await t('失敗の語りは最初が「練習では、うまくいっていました。」', async () => {
  const q = await open(browser)
  await q.evaluate(() => { roper.load(0); roper.dbg.pause(true); roper.dbg.settleView() })
  await q.evaluate(() => roper.dbg.step(30)); await cutRope(q, 'B', 'mouse'); await finishRun(q)
  const n = await q.evaluate(() => document.getElementById('narr').textContent); await q.close()
  expect(n === '練習では、うまくいっていました。', n)
})
await t('Xでポスト（失敗の画面）', async () => {
  await playLevel(p, 0, [['B', 0.5]], 'mouse')
  expect(!(await p.$('#bSave')) && !(await p.$('#bEndSave')), 'save buttons removed')
  const href = await p.evaluate(() => document.getElementById('bPost').href)
  expect(/x\.com\/intent\/post/.test(href) && /tom3games\.github\.io%2Frope-rescue/.test(href), href)
})
await t('まれな変化（ネクタイの魔物）でも落ちない', async () => {
  await p.evaluate(() => { roper.load(4, { variant: { tie: true } }); roper.dbg.pause(true); roper.dbg.settleView() })
  const st = await p.evaluate(() => window.LEVELS[4].solve)
  for (const [id, wait] of st) { await p.evaluate(n => roper.dbg.step(n), Math.ceil(wait * 60 - 1e-6)); await cutRope(p, id, 'mouse') }
  const r = await finishRun(p); await p.screenshot({ path: `${ROOT}/shots/rare.png` })
  expect(r.state === 'clear' && !p.errs.length, JSON.stringify(r) + p.errs.join('|'))
})
await t('30面クリアで最後の画面（絵が描けている・最初から・支援リンク）', async () => {
  const r = await playLevel(p, N - 1, await p.evaluate(i => window.LEVELS[i].solve, N - 1), 'mouse'); expect(r.state === 'clear', JSON.stringify(r))
  await tap(p, '#bNext'); await p.waitForTimeout(300)
  const v = await variance(p, '#endCv'), m = await p.evaluate(() => roper.mode), sup = await p.evaluate(() => !!document.getElementById('tmSupport'))
  await p.screenshot({ path: `${ROOT}/shots/end.png` })
  expect(m === 'end' && v > 300 && sup, JSON.stringify({ m, v, sup }))
  await tap(p, '#bAgain'); expect(await p.evaluate(() => roper.mode === 'play' && roper.lv === 0), 'again')
})
await t('ステージ選択: 基本12・上級18の2ページ（上級はクリアした所まで開く）', async () => {
  await tap(p, '#bMenu'); await tap(p, '#bStages')
  await tap(p, '#tabB'); const a = await p.evaluate(() => [document.querySelectorAll('#grid button').length, document.getElementById('tabB').classList.contains('on')])
  await tap(p, '#tabA'); const b = await p.evaluate(() => [document.querySelectorAll('#grid button').length, document.querySelectorAll('#grid button:not(.lock)').length, document.querySelector('#grid button b').textContent])
  await p.screenshot({ path: `${ROOT}/shots/stages-adv.png` })
  await tap(p, '#grid button:not(.lock) >> nth=0'); const c = await p.evaluate(() => [roper.mode, roper.lv])
  expect(a[0] === 12 && a[1] && b[0] === 18 && b[1] >= 1 && b[2] === '13' && c[0] === 'play' && c[1] === 12, JSON.stringify([a, b, c]))
})
await t('English に切り替えると文言が英語', async () => {
  await tap(p, '#bMenu'); await tap(p, '#bLang'); await tap(p, '#langMenu [data-l="en"]')
  const r = await p.evaluate(() => [document.getElementById('bStart').textContent, document.getElementById('tl2').textContent])
  await p.screenshot({ path: `${ROOT}/shots/title-en.png` })
  for (const [w, h] of [[360, 640], [390, 844], [430, 932]]) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(150)
    const o = await p.evaluate(() => { const rg = document.createRange(); rg.selectNodeContents(document.getElementById('tl2')); const b = rg.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), innerWidth] })
    expect(o[0] >= 0 && o[1] <= o[2], 'english title overflow ' + JSON.stringify(o))
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await tap(p, '#bStart')
  const c = await p.evaluate(() => document.getElementById('capT').textContent)
  expect(/Play|Continue/.test(r[0]) && /[A-Za-z]/.test(c), JSON.stringify(r) + c)
  await tap(p, '#bMenu'); await tap(p, '#bLang'); await tap(p, '#langMenu [data-l="ja"]')
})
await t('ミュートの切り替え', async () => {
  await tap(p, '#bMute'); const a = await p.evaluate(() => Snd.muted); await tap(p, '#bMute'); const b = await p.evaluate(() => Snd.muted)
  expect(a === true && b === false, [a, b])
})
await t('ここまでエラーなし（Chromium）', async () => { expect(p.errs.length === 0, p.errs.join('|')) })
await p.close()

// ---- Chromium のスマホ（本物のタッチでなぞる）で全12面
{
  const q = await open(browser, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  for (let i = 0; i < N; i++) await t(`タッチでなぞって ${i + 1}面クリア`, async () => { const r = await playLevel(q, i, await q.evaluate(i => window.LEVELS[i].solve, i), 'touch'); expect(r.state === 'clear', JSON.stringify(r)) })
  await t('タッチ: エラーなし・無音', async () => { const r = await q.evaluate(() => window.__muteOk()); expect(r && !q.errs.length, q.errs.join('|')) })
  await q.close()
}

// ---- 3サイズ × 全画面で一画面に収まる・切る所が全部画面内で押せる幅
async function sizeWalk(br, w, h, name, qs = '', extra = {}) {
  const q = await open(br, { viewport: { width: w, height: h }, ...extra }, qs)
  const views = {}, seen = [], ko = /lang=ko/.test(qs)
  await q.waitForTimeout(400)
  views.title = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-title.png` })
  await t(`${name}: 題名の文字が画面からはみ出さない`, async () => { const o = await q.evaluate(() => { const rg = document.createRange(); rg.selectNodeContents(document.getElementById('tl2')); const b = rg.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right), innerWidth] }); expect(o[0] >= 0 && o[1] <= o[2], JSON.stringify(o)); return o })
  await tap(q, '#bHow'); views.how = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-how.png` }); await tap(q, '#bHowClose')
  await tap(q, '#bStages'); views.stages = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-stages.png` })
  await tap(q, '#tabA'); views.stagesAdv = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-stages-adv.png` }); await tap(q, '#bStBack')
  await tap(q, '#bStart'); await q.waitForTimeout(300); views.play = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-play.png` })
  await t(`${name}: 全${N}面のひもの切る所となぞる線が画面内・押せる幅44px以上`, async () => {
    const out = []
    for (let i = 0; i < N; i++) {
      const r = await q.evaluate(i => { roper.load(i); roper.dbg.pause(true); roper.dbg.settleView(); const v = roper.view, hud = document.querySelector('.hud').getBoundingClientRect().bottom; return { pts: roper.w.ropes.map(r => [r.id, roper.ropeXY(r.id)]), s: v.s, top: v.oy, hud, W: innerWidth, H: innerHeight } }, i)
      for (const [id, xy] of r.pts) {
        if (xy.x < 2 || xy.x > r.W - 2 || xy.y < r.hud || xy.y > r.H - 2) out.push(`${i + 1}${id}:${Math.round(xy.x)},${Math.round(xy.y)}`)
        try { await swipeLine(q, id) } catch (e) { out.push(`${i + 1}${id}:${e.message}`) }
      }
      if (r.top < r.hud - 1) out.push(`${i + 1}: world under hud`)
      if (Math.max(14, 23 / r.s) * 2 * r.s < 44) out.push(`${i + 1}: hit ${r.s}`)
    }
    expect(!out.length, out.join(' '))
  })
  await q.evaluate(() => { roper.load(0); roper.dbg.pause(true); roper.dbg.settleView() })
  await cutRope(q, 'B', 'mouse'); await finishRun(q); await q.evaluate(() => roper.dbg.pause(false)); await q.waitForTimeout(700)
  views.fail = await fit(q); if (ko) seen.push(await q.evaluate(() => document.body.innerText)); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-fail.png` })
  await t(`${name}: 決着の時、勇者が板に隠れない`, async () => {
    const r = await q.evaluate(() => { const v = roper.view, top = document.getElementById('sheet').getBoundingClientRect().top; return { heroY: v.oy + 576 * v.s, top } })
    expect(r.heroY <= r.top + 2, JSON.stringify(r)); return r
  })
  await playLevel(q, N - 1, await q.evaluate(i => window.LEVELS[i].solve, N - 1), 'mouse')
  await tap(q, '#bNext'); await q.waitForTimeout(300)
  views.end = await fit(q); await q.screenshot({ path: `${ROOT}/shots/fit-${name}-end.png` })
  for (const [v, r] of Object.entries(views)) await t(`一画面に収まる ${name} ${w}x${h} ${v}`, async () => { expect(!r.over.length, JSON.stringify(r)) })
  await t(`${name}: はみ出し・エラーなし`, async () => { const o = await overflow(q); expect(o.sw <= o.W && !o.bad.length && !q.errs.length, JSON.stringify(o) + q.errs.join('|')) })
  if (ko) await t(`${name}: 韓国語の全画面（タイトル・遊び方・ステージ・失敗の語り・最後の画面）にかな・漢字・「」が残らない`, async () => {
    seen.push(await q.evaluate(() => { const out = [document.body.innerText]; for (const e of document.querySelectorAll('main,section,.how,#vStages,#vTitle')) { const h = e.hidden; e.hidden = false; out.push(e.innerText); e.hidden = h } out.push(document.getElementById('bLang').textContent); return out.join(' ') }))
    const bad = seen.filter(x => /[ぁ-んァ-ヶ一-龠「」]/.test(x)).map(x => x.match(/.{0,20}[ぁ-んァ-ヶ一-龠「」].{0,20}/)[0]); expect(!bad.length && /[가-힣]/.test(seen.join('')), bad.join(' / '))
  })
  await q.close()
}
for (const [w, h, name] of SIZES) await sizeWalk(browser, w, h, name)
await sizeWalk(browser, 360, 640, 'ko-small', '?lang=ko')
await t('韓国語: 語り・勇者の声・面の名前・UI の辞書に抜けなし', async () => {
  const q = await open(browser); const r = await q.evaluate(() => { const bad = []; const d = (a, b, p) => { for (const k in a) { if (!(k in b)) bad.push('miss ' + p + k); else if (a[k] && typeof a[k] === 'object') { if (Array.isArray(a[k]) && a[k].length !== b[k].length) bad.push('len ' + p + k); d(a[k], b[k], p + k + '.') } } }; d(TXT.ja, TXT.ko, ''); const m = JSON.stringify(TXT.ko).match(/.{0,15}[ぁ-んァ-ヶ一-龠「」].{0,15}/); if (m) bad.push(m[0]); return bad }); await q.close()
  expect(!r.length, r.join(' / '))
})
await t('韓国語: ?lang=ko と韓国語の端末は韓国語で開く・言語ボタンで3つから選べる・外を押すと閉じる', async () => {
  const c1 = await browser.newContext({ locale: 'ko-KR' }); await muteContext(c1); const a = await c1.newPage(); await a.goto(URL0); await a.waitForTimeout(1500)
  const k1 = await a.evaluate(() => [document.documentElement.lang, document.querySelector('#bStart').textContent, document.querySelector('#bLang').textContent]); await c1.close()
  const c2 = await browser.newContext({ locale: 'ja-JP' }); await muteContext(c2); const b = await c2.newPage(); await b.goto(URL0 + '?lang=ko'); await b.waitForTimeout(1500)
  const k2 = await b.evaluate(() => document.documentElement.lang)
  const seq = []; for (const l of ['ja', 'en', 'ko']) { await b.click('#bLang'); const open = await b.evaluate(() => !document.querySelector('#langMenu').hidden); await b.click(`#langMenu [data-l="${l}"]`); seq.push(await b.evaluate(() => document.documentElement.lang) + (open ? '' : '-menu-not-open')) }
  await b.click('#bLang'); { const r = await b.evaluate(() => { const e = document.querySelector('#bStart').getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 } }); await b.mouse.click(r.x, r.y) } const closed = await b.evaluate(() => [document.querySelector('#langMenu').hidden, roper.mode]); if (!closed[0] || closed[1] === 'play') seq.push('outside-tap:' + closed)
  await b.click('#bLang'); await b.waitForTimeout(100); await b.screenshot({ path: ROOT + '/shots/v-langmenu.png' })
  await c2.close()
  expect(k1[0] === 'ko' && /[가-힣]/.test(k1[1]) && k1[2] === '한국' && k2 === 'ko' && seq.join() === 'ja,en,ko', JSON.stringify({ k1, k2, seq })); return { k1, seq }
})
await browser.close()

// ---- WebKit（iPhone 相当）: 指で押して切る・マウスでなぞる
const wb = await webkit.launch()
await sizeWalk(wb, 390, 844, 'webkit-ko', '?lang=ko', { isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
const wp = await open(wb, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
await t('WebKit: 2本指の touchmove を止める', async () => {
  const r = await wp.evaluate(() => { const e = new Event('touchmove', { cancelable: true, bubbles: true }); Object.defineProperty(e, 'touches', { value: [{}, {}] }); document.body.dispatchEvent(e); return e.defaultPrevented })
  expect(r, r)
})
await t('WebKit: 始めるをタップして1面を指で切って解く', async () => {
  await tap(wp, '#bStart', true); await wp.evaluate(() => roper.dbg.pause(true))
  await cutRope(wp, 'A', 'tap'); const r = await finishRun(wp)
  expect(r.state === 'clear', JSON.stringify(r))
})
await t('WebKit: 実際には無音（タップで音を鳴らしたあと）', async () => { const r = await wp.evaluate(() => ({ ok: window.__muteOk(), calls: window.__soundCalls })); expect(r.ok && r.calls > 0, JSON.stringify(r)); return r })
for (let i = 1; i < N; i++) {
  await t(`WebKit: ${i + 1}面を指で押して解く`, async () => { const r = await playLevel(wp, i, await wp.evaluate(i => window.LEVELS[i].solve, i), 'tap'); expect(r.state === 'clear', JSON.stringify(r)) })
}
await t('WebKit: マウスでなぞって2面を解く', async () => { const r = await playLevel(wp, 1, await wp.evaluate(() => window.LEVELS[1].solve), 'mouse'); expect(r.state === 'clear', JSON.stringify(r)) })
await wp.screenshot({ path: `${ROOT}/shots/webkit-2.png` })
await t('WebKit: エラーなし', async () => { expect(wp.errs.length === 0, wp.errs.join('|')) })
// ページを離れた時に音を止める（2026-11-11 練り消し: 横丁に戻っても iPhone で BGM が鳴り続けた）。音は鳴らさない（mute.mjs）
{
  const awb = await webkit.launch(), ap = await open(awb, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  await t('WebKit: 裏に回ると BGM と環境音が止まり suspend。戻っても触るまで鳴らない（bfcache の pageshow でも）', async () => {
    await ap.evaluate(() => { Snd.init(); 0; Snd.loop('awayTest', Object.values(Snd.files).flat()[0], 0.2) })
    await ap.waitForFunction(() => Snd.playing().length >= 1, null, { timeout: 15000 })
    const r = await ap.evaluate(async () => {
      const c = Snd.ctx; let sus = 0; const os = c.suspend.bind(c); c.suspend = () => { sus++; return os() }
      const before = Snd.playing().length
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))
      const hid = { away: Snd.away, playing: Snd.playing().length, sus, gain: Snd.master.gain.value }
      const name = Object.keys(Snd.files)[0], src = Snd.play(name); Snd.loop('awayTest2', Object.values(Snd.files).flat()[0], 0.2)   // 裏にいる間の音は鳴らさない
      await new Promise(r => setTimeout(r, 400)); const quiet = { playing: Snd.playing().length, src: src === null }
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      await new Promise(r => setTimeout(r, 400)); const back = { away: Snd.away, playing: Snd.playing().length, gain: Snd.master.gain.value }
      Snd.loop('awayTest2', null)
      return { before, hid, quiet, back }
    })
    await ap.touchscreen.tap(12, 300); await ap.waitForTimeout(800)
    const after = await ap.evaluate(() => ({ away: Snd.away, playing: Snd.playing().length, wake: Snd.life.wake, mute: window.__muteOk() }))
    const pe = ap.errs.filter(e => e.startsWith('pageerror'))
    expect(r.before >= 1 && r.hid.away && r.hid.playing === 0 && r.hid.sus === 1 && r.hid.gain === 0 && r.quiet.playing === 0 && r.quiet.src && r.back.away && r.back.playing === 0 && r.back.gain === 0 && !after.away && after.playing >= r.before && after.wake === 1 && after.mute && !pe.length, JSON.stringify({ r, after, pe }))
    return { before: r.before, after: after.playing }
  })
  await t('WebKit: 別のページへ移る（pagehide）と止まり、戻るで戻っても鳴っていない', async () => {
    await ap.evaluate(() => addEventListener('pagehide', () => { try { sessionStorage.setItem('awayHide', JSON.stringify({ away: Snd.away, playing: Snd.playing().length, hide: Snd.life.hide })) } catch (e) {} }))
    await ap.goto(URL0 + 'privacy.html'); await ap.waitForTimeout(300)
    const hid = await ap.evaluate(() => sessionStorage.getItem('awayHide'))
    await ap.goBack(); await ap.waitForFunction(() => typeof Snd === 'object' && document.readyState === 'complete', null, { timeout: 30000 }); await ap.waitForTimeout(800)
    const back = await ap.evaluate(() => ({ playing: Snd.playing().length, ctx: !!Snd.ctx, away: Snd.away, mute: window.__muteOk() }))
    const h = JSON.parse(hid || '{}')
    expect(h.away && h.playing === 0 && back.playing === 0 && back.mute, JSON.stringify({ h, back })); return { h, back }
  })
  await awb.close()
}
await wb.close()
server.kill()
console.log(results.join('\n'))
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
