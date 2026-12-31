'use strict';

const TailLedger = (() => {
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  function number(s) {
    return decimal.test(s) && Number.isFinite(Number(s));
  }
  function read(csv) {
    if (typeof csv !== 'string' || csv.length > 12_000_000) throw Error('Expected CSV up to 12 million characters.');
    const lines = csv.trim().split(/\r?\n/);
    const [head, ...rows] = lines;
    const fields = line => line.split(',').map(x => x.trim());
    const names = fields(head);
    if (names.length !== 3 || names[0] !== 'run_id' || names[1] !== 'status' ||
        !/^[a-z][a-z0-9_]{0,63}$/i.test(names[2]) || names.slice(0,2).includes(names[2])) {
      throw Error('Expected header run_id,status,power_kw or replace power_kw with your metric name.');
    }
    if (!rows.length || rows.length > 100000) throw Error('Provide 1 to 100,000 rows.');
    const runs = new Map();
    for (const [i, line] of rows.entries()) {
      const cells = fields(line);
      const [id, status, raw] = cells;
      const at = 'Line ' + (i + 2) + ': ';
      if (cells.length !== 3 || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id))
        throw Error(at + 'expected three unquoted fields with a simple run ID.');
      if (runs.has(id)) throw Error(at + 'duplicate ID ' + id);
      if (!['ok', 'failed', 'timeout', 'missing'].includes(status))
        throw Error(at + 'status must be ok, failed, timeout or missing.');
      let reason = null;
      if (status !== 'ok') reason = status;
      else if (!raw) reason = 'blank';
      else if (/^[+-]?(nan|inf(inity)?)$/i.test(raw)) reason = 'nonfinite';
      else if (!number(raw)) throw Error(at + 'invalid numeric output for ' + id);
      runs.set(id, {id, status, reason, value:reason ? null : Number(raw)});
    }
    return {metric:names[2], runs};
  }

  function analyze(csv, {limit, percentile = 90, planned, repairs, manifest} = {}) {
    const {metric, runs} = read(csv);
    if (!number(String(limit))) throw Error('Enter a finite upper limit.');
    limit = Number(limit);
    const absentIds = [];
    if (manifest !== undefined) {
      if (typeof manifest !== 'string' || manifest.length > 12000000) throw Error('Invalid manifest size.');
      const ids = manifest.trim().split(/\r?\n/).map(x => x.trim());
      if (ids.shift() !== 'run_id' || !ids.length || ids.length > 100000)
        throw Error('Manifest requires header run_id and 1 to 100,000 IDs.');
      const expected = new Set(ids);
      if (expected.size !== ids.length || ids.some(id=>!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id)))
        throw Error('Invalid or duplicate manifest ID.');
      for (const id of runs.keys()) if (!expected.has(id)) throw Error('Unexpected batch ID: ' + id);
      if (planned !== undefined && Number(planned) !== ids.length) throw Error('Planned count must match manifest size.');
      for (const id of ids) if (!runs.has(id)) {
        absentIds.push(id);
        runs.set(id,{id,status:'missing',reason:'absent',value:null});
      }
    }
    const total = Number(planned ?? runs.size);
    if (!Number.isInteger(total) || total < runs.size || total > 1_000_000_000)
      throw Error('Planned count must be an integer from the CSV row count to one billion.');
    const p = Number(percentile);
    if (!Number.isInteger(p) || p < 1 || p > 100) throw Error('Use a whole percentile from 1 to 100.');
    const repaired = [];
    if (repairs !== undefined) {
      const patch = read(repairs);
      if (patch.metric !== metric) throw Error('Rerun metric must match ' + metric);
      for (const [id, row] of patch.runs) {
        if (!runs.get(id)?.reason || row.reason) throw Error('Rerun requires a previously unresolved ID and a finite ok result: ' + id);
        runs.set(id, row);
        repaired.push(id);
      }
    }
    const known = [], retry = [];
    for (const row of runs.values()) (row.reason ? retry : known).push(row);
    known.sort((a,b) => a.value - b.value);
    const missing = total - known.length;
    const rank = q => Math.ceil(total * q / 100);
    function bounds(q) {
      const k = rank(q);
      const at = i => known[i - 1]?.value ?? null;
      return {
        percentile:q, rank:k, observedOnly:at(Math.ceil(known.length * q / 100)),
        low:at(k - missing), high:at(k)
      };
    }
    const within = known.filter(row => row.value <= limit).length;
    const above = known.length - within;
    const need = rank(p) - within;
    const state = need <= 0 ? 'within' : need > missing ? 'above' : 'unresolved';
    return {
      metric, limit, total, valid:known.length, missing, absent:total - runs.size,
      manifestUsed:manifest !== undefined, absentIds, repaired, retry, within, above, state, selected:bounds(p),
      neededWithin:Math.max(0, need), neededAbove:Math.max(0, missing - need + 1),
      exceedanceFraction:[above / total, (above + missing) / total],
      curve:Array.from({length:100}, (_, i) => bounds(i + 1))
    };
  }
  function queue(report) {
    return ['run_id,reason', ...report.retry.map(r => r.id + ',' + r.reason)].join('\n') + '\n';
  }
  return {analyze, queue};
})();

if (typeof module !== 'undefined') {
  module.exports = TailLedger;
  if (require.main === module) {
    const fs = require('node:fs');
    try {
      const [path,...args] = process.argv.slice(2);
      const usage = 'node tail.js runs.csv --limit=4500 [--percentile=90] [--planned=20] [--manifest=plan.csv] [--repairs=file.csv] [--queue | --check]';
      if (path === '--help') { console.log(usage); process.exit(0); }
      if (!path) throw Error(usage);
      const opts = Object.create(null);
      for (const arg of args) {
        const m = /^--(?:(limit|percentile|planned|repairs|manifest)=(.+)|(check|queue))$/.exec(arg);
        if (!m || Object.hasOwn(opts,m[1] || m[3])) throw Error(usage);
        opts[m[1] || m[3]] = m[2] ?? true;
      }
      if (opts.queue && opts.check) throw Error(usage);
      if (opts.manifest) opts.manifest = fs.readFileSync(opts.manifest,'utf8');
      if (opts.repairs) opts.repairs = fs.readFileSync(opts.repairs,'utf8');
      const report = TailLedger.analyze(fs.readFileSync(path,'utf8'),opts);
      process.stdout.write(opts.queue ? TailLedger.queue(report) : JSON.stringify(report,null,2) + '\n');
      if (opts.check && report.state !== 'within') process.exitCode = 1;
    } catch (e) {
      console.error(e.message);
      process.exitCode = 2;
    }
  }
}
