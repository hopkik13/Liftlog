// Grael smoke test: runs the whole app in demo mode (no real accounts or database) and fails on any error.
// GitHub runs this before every update goes live. Run locally with: node tests/smoke.mjs
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = pathToFileURL(path.join(root, 'index.html')).href + '?demo';
const failures = [];
const check = (ok, what) => { console.log((ok ? '  ✓ ' : '  ✗ ') + what); if (!ok) failures.push(what); };
{ const fs = await import('node:fs'); const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))); const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  check(sw.length > 500 && /addEventListener\('push'/.test(sw) && /const CACHE = 'grael-v\d+'/.test(sw), 'service worker file is intact (offline cache + push notifications)'); }

const browser = await chromium.launch();
for (const scheme of ['dark', 'light']) {
  console.log(`\n${scheme} mode`);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // never talk to the real backend from a test
  await page.route(/supabase\.co/, r => r.abort());
  await page.goto(url); await page.waitForTimeout(500);
  check(await page.locator('#landView').isVisible() && await page.locator('#landView video').count() === 1, 'homepage shows for first-time visitors');
  await page.click('#landIn'); await page.waitForTimeout(200);
  check(await page.locator('#authView').isVisible(), 'sign-in screen shows');

  // sign up: short passwords are refused, 8+ works
  await page.click('#tabUp'); await page.fill('#aName', 'Test Member'); await page.fill('#aEmail', 'test@example.com');
  await page.fill('#aPw', 'short12'); await page.click('#aGo'); await page.waitForTimeout(300);
  check(!(await page.locator('#setupView').isVisible()) && (await page.evaluate(() => $('aPw').minLength)) === 8, 'sign-up refuses a 7-character password');
  await page.fill('#aPw', 'longer123'); await page.click('#aGo'); await page.waitForTimeout(800);
  check(await page.locator('#setupView').isVisible(), 'sign-up works and opens setup');

  // 3-step setup → recommended programs
  for (let i = 0; i < 2; i++) await page.click('#setupView .stepnav button:text-is("Next")');
  await page.click('#setupView .startbtn'); await page.waitForTimeout(800);
  check(await page.locator('text=Recommended for you').count() > 0, 'program picker shows recommendations');
  await page.click('text=Just do single workouts'); await page.waitForTimeout(1500);
  await page.evaluate(() => { savePrefs({ toured: true }); closeSheet(true); });

  // every main screen renders
  for (const v of ['home', 'today', 'lib', 'prog', 'fuel', 'mind', 'learn', 'me', 'feed']) {
    await page.evaluate(v => setView(v), v); await page.waitForTimeout(250);
    check(await page.locator('#v-' + v).isVisible() && (await page.locator('#v-' + v).innerText()).length > 40, `${v} screen renders`);
  }
  for (const k of ['today', 'grit', 'breathe', 'journal', 'rest']) {
    await page.evaluate(k => { mindTab = k; setView('mind'); }, k); await page.waitForTimeout(200);
  }
  check(errors.length === 0, 'Mind tabs render');

  // a workout: warm-ups on barbell lifts only, lift goal, logging a set, share card
  const res = await page.evaluate(async () => {
    const t = { kind: 'lift', label: 'Test day', exercises: [
      { name: 'Back Squat', sets: 3, reps: '5', t: 'c', warmups: [{ w: '', r: 5 }] },
      { name: 'Deadlift', sets: 2, reps: '5', t: 'c', warmups: [{ w: '', r: 5 }] },
      { name: 'Dumbbell Curl', sets: 2, reps: '10', warmups: [{ w: '', r: 8 }] }] };
    setView('today'); Object.assign(state, fromTemplate(todayStr(), t)); render();
    const wu = state.exercises.map(e => e.warmups.length);
    const card = await drawCard('workout', Object.assign(workoutCardData({ date: todayStr(), label: 'Test', exercises: [{ name: 'Bench Press', sets: [{ w: '135', r: '8' }] }] }), meTag()), 'post');
    return { wu, card: card.width === 1080 };
  });
  check(res.wu[0] > 0 && res.wu[1] > 0 && res.wu[2] === 0, 'warm-ups on squat and deadlift, not on curls');
  const lib = await page.evaluate(() => ({n: allExercises().length, rdl: allExercises().filter(x => exMatch(x.name, 'rdl')).map(x => x.name), auto: EXDB.filter(x => x.fl.includes('x') && x.alts.length === 0).length}));
  check(lib.n >= 200 && lib.rdl.includes('Romanian deadlift'), 'exercise library loads and search finds aliases');
  const vid = await page.evaluate(() => { const c = demoCard('Barbell bench'); const v = c && c.querySelector('video'); return {v: !!v && v.getAttribute('src') === 'ex/barbell-bench.mp4', fig: !!(demoCard('Barbell curl') || {}).querySelector}; });
  check(vid.v && vid.fig, 'exercise video demos load (figure kept for the rest)');
  const gp = await page.evaluate(() => { try { const g = gritPoints(); return !!gritPointsCard() && g.lvl >= 1 && GP_LV.length === 30; } catch (e) { return e.message; } });
  check(gp === true, 'Grit Points compute and render' + (gp === true ? '' : ': ' + gp));
  check(res.card, 'share card draws');
  const reps = page.locator('#v-today .card:has(.exname)').first().locator('.sets input.num');
  await reps.nth(1).fill('5'); await reps.nth(1).dispatchEvent('change'); await page.waitForTimeout(800);
  await page.evaluate(() => closeSheet(true));
  check(await page.evaluate(() => [...state.exercises[0].warmups, ...state.exercises[0].sets].some(s => s.r === '5')), 'logging a set works');

  // owner dashboard sections load in demo
  await page.evaluate(() => { const fb = document.createElement('div'); document.body.append(fb); usageAdmin(fb); gritAdmin(fb); });
  await page.waitForTimeout(400);
  check(errors.length === 0, 'no JavaScript errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await page.close();
}
await browser.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed.`); process.exit(1); }
console.log('\nAll checks passed.');
