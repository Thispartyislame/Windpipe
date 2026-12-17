// Runs every test file in tests/ (or the ones named: node tests/run-all.js boot render).
const fs = require('fs');
const path = require('path');
const skip = new Set(['lib.js', 'run-all.js']);
const named = process.argv.slice(2).map(n => n.replace(/\.js$/, '') + '.js');
const files = named.length ? named : fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && !skip.has(f)).sort();
(async () => {
  let failed = 0;
  for (const f of files) {
    const t0 = Date.now();
    try { await require(path.join(__dirname, f))(); console.log('PASS', f, (Date.now() - t0) + ' ms'); }
    catch (e) { failed++; console.log('FAIL', f, '-', e && e.message || e); }
  }
  console.log(failed ? failed + ' failed' : 'all ' + files.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
