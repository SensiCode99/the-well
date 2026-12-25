// Headless test for The Well remaster (teaching pass).
// Runs the game's <script> in a vm with DOM/canvas/audio stubs and drives the
// exported hooks: how-to overlay, guided first ticket, clarity helpers, 600 frames.
const fs = require('fs');
const vm = require('vm');

const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  ok -', name); }
  else { failed++; console.log('  FAIL -', name); }
}

function universalStub() {
  const fn = function () { return proxy; };
  const proxy = new Proxy(fn, {
    get(t, k) {
      if (k === 'width') return 120;
      if (k === Symbol.toPrimitive) return () => 0;
      return proxy;
    },
    apply() { return proxy; },
    set() { return true; }
  });
  return proxy;
}

function makeCtx() {
  const grad = { addColorStop() {} };
  return {
    canvas: null,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: () => ({ width: 120 }),
    getImageData: () => ({ data: [] })
  };
}

function makeEnv(seed) {
  const store = new Map(Object.entries(seed || {}));
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  const ctxStub = new Proxy(makeCtx(), {
    get(t, k) { if (k in t) return t[k]; return typeof k === 'string' ? (() => {}) : undefined; },
    set() { return true; }
  });
  const canvas = {
    getContext: () => ctxStub,
    addEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 })
  };
  const elStub = { appendChild() {}, addEventListener() {}, style: {}, textContent: '' };
  let rafCb = null;
  const sandbox = {
    console, Math, JSON, Date, setTimeout, clearTimeout,
    localStorage,
    document: {
      getElementById: id => (id === 'game' ? canvas : Object.assign({}, elStub)),
      createElement: () => Object.assign({}, elStub),
      addEventListener() {}
    },
    navigator: { userActivation: null },
    AudioContext: universalStub(),
    webkitAudioContext: universalStub(),
    fetch: () => Promise.reject(new Error('offline')),
    requestAnimationFrame: cb => { rafCb = cb; return 1; },
    module: { exports: {} },
    addEventListener() {},
    innerWidth: 1200, innerHeight: 800
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'the-well.js' });
  return { api: sandbox.module.exports, store, frame: ts => { const cb = rafCb; rafCb = null; if (cb) cb(ts); } };
}

(async function () {
  // ---- first visit: how-to auto-opens, guided ticket teaches ----
  let env = makeEnv();
  let api = env.api;
  check('exports present', !!api && typeof api.startShift === 'function');
  check('how-to auto-opens on first visit', api.state().howto === true);
  api.setHowto(false);
  api.startShift();
  let st = api.state();
  check('shift starts', st.state === 'playing');
  check('tutorial active on first run', st.tut === true);
  check('exactly one (guided) ticket', st.tickets.length === 1);
  const tutTicket = st.tickets[0];
  check('guided drink is Gin & Tonic (3 steps)', tutTicket.drinks[0].def.name === 'Gin & Tonic' && tutTicket.drinks[0].def.recipe.length === 3);
  check('guided ticket is selected', st.selTicketId === tutTicket.id);

  api.tapIngredient('vodka'); // wrong bottle
  st = api.state();
  check('wrong tap keeps built at 0 during tutorial', st.tickets[0].drinks[0].built.length === 0 && st.tut === true);

  api.tapIngredient('gin');
  api.tapIngredient('tonic');
  st = api.state();
  check('two correct steps register', st.tickets[0].drinks[0].built.length === 2);
  const patienceBefore = st.tickets[0].patience;
  for (let i = 0; i < 300; i++) { api.update(1 / 60); env.frame(i * 16.7); }
  st = api.state();
  check('guided ticket patience frozen while learning', st.tickets.length >= 1 && (st.tickets.find(t => t.id === tutTicket.id) || {}).patience === patienceBefore);
  check('no extra tickets spawn during tutorial', st.tickets.length === 1);

  api.tapIngredient('lime'); // completes the guided ticket
  st = api.state();
  check('guided ticket completes', st.ticketsDone === 1);
  check('tutorial releases after first ticket', st.tut === false);
  check('coach cheer banner shows', st.tutCheer > 0);
  check('tutored flag persisted', env.store.get('thewell_tutored') === '1');

  // ---- 600 frames of live play after the tutorial ----
  let err = null;
  try {
    for (let i = 0; i < 600; i++) { api.update(1 / 60); env.frame(5000 + i * 16.7); }
  } catch (e) { err = e; }
  check('600 frames post-tutorial run clean', !err);
  if (err) console.log('    error:', err.message);
  st = api.state();
  check('new tickets spawn after tutorial', st.tickets.length > 0 || st.ticketsDone > 1);

  // a normal ticket can be finished end-to-end via hooks
  if (st.tickets.length) {
    const t = st.tickets[0];
    api.selectTicket(t.id);
    let guard = 0;
    while (api.state().tickets.some(x => x.id === t.id) && guard++ < 40) {
      const cur = api.state().tickets.find(x => x.id === t.id);
      const d = cur.drinks.find(dr => !dr.done);
      if (!d) break;
      api.tapIngredient(d.def.recipe[d.built.length]);
    }
    check('a regular ticket can be completed', !api.state().tickets.some(x => x.id === t.id));
  }

  // ---- returning player: no tutorial, no auto how-to ----
  let env2 = makeEnv({ thewell_tutored: '1', thewell_seen_howto: '1', sensicode99_game_stats: '{}' });
  let api2 = env2.api;
  check('returning player: how-to stays closed', api2.state().howto === false);
  api2.startShift();
  check('returning player: no guided ticket', api2.state().tut === false);

  // ---- spill: a wrong tap removes only the last-poured ingredient ----
  const spillTicket = api2.addTicket();
  check('spill setup: ticket added', !!spillTicket);
  if (spillTicket) {
    api2.selectTicket(spillTicket.id);
    const sd = spillTicket.drinks[0];
    const wrongKeyFor = idx => Object.keys(api2.ING).find(k => k !== sd.def.recipe[idx]);
    api2.tapIngredient(sd.def.recipe[0]);
    api2.tapIngredient(sd.def.recipe[1]);
    check('spill setup: two ingredients built', sd.built.length === 2);
    api2.tapIngredient(wrongKeyFor(2)); // wrong bottle on the third step
    check('wrong tap removes exactly one ingredient', sd.built.length === 1);
    check('wrong tap removes the last-poured ingredient', sd.built.length === 1 && sd.built[0] === sd.def.recipe[0]);
    api2.tapIngredient(wrongKeyFor(1)); // spill the remaining pour
    check('second wrong tap empties the build one step at a time', sd.built.length === 0);
    let emptyErr = null;
    try { api2.tapIngredient(wrongKeyFor(0)); } catch (e) { emptyErr = e; }
    check('wrong tap on an empty build does not crash', !emptyErr && sd.built.length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR:', e); process.exit(1); });
