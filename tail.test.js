'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const {analyze, queue} = require('./tail.js');
const read = f => readFileSync(__dirname+'/'+f,'utf8');
const demo = read('demo.csv'), repairs = read('resolved.csv');
const run = (csv, opts) => analyze(csv,{limit:4500,...opts});
const csv = rows => 'run_id,status,power_kw\n'+rows;
test('demo exposes a false sense of precision',()=>{
  const r=run(demo);
  assert.deepEqual(r.selected,{percentile:90,rank:18,observedOnly:4340,low:4300,high:null});
  assert.deepEqual([r.neededWithin,r.neededAbove,r.state],[2,2,'unresolved']);
  assert.deepEqual(r.exceedanceFraction,[.05,.2]);
});
test('preserve source order, disregard stale finite numbers on failures',()=>{
  assert.equal(queue(run(demo)),'run_id,reason\nC04,failed\nC11,nonfinite\nC20,timeout\n');
});
test('second export changes decision without changing original',()=>{
  const r=run(demo,{repairs});
  assert.deepEqual([r.selected.low,r.selected.high,r.state,r.repaired.length],[4510,4510,'above',3]);
  assert.equal(run(demo).missing,3);
});
test('patch only a subset and resolve early',()=>{
  assert.equal(run(demo,{repairs:csv('C04,ok,4400\nC20,ok,4500')}).state,'within');
  assert.equal(run(demo,{repairs:csv('C04,ok,4510\nC20,ok,4600')}).state,'above');
});
test('reject metric mismatch, unknown, resolved, repeated or still failed IDs',()=>{
  for(const patch of [repairs.replace('power_kw','power_mw'),csv('X,ok,1'),csv('C01,ok,0'),
    csv('C11,ok,5\nC11,ok,6'),csv('C20,ok,inf'),'']) assert.throws(()=>run(demo,{repairs:patch}));
});
test('count absent rows without inventing IDs',()=>{
  const r=run(demo,{planned:22});
  assert.deepEqual([r.missing,r.absent,r.retry.length,r.selected.rank],[5,2,3,20]);
});
test('no resolved runs',()=>{
  const r=run(csv('1,ok,\n2,ok,-Inf\n3,ok,Infinity\n4,missing,\n5,ok,+NaN'));
  assert.deepEqual(r.selected,{percentile:90,rank:5,observedOnly:null,low:null,high:null});
  assert.deepEqual(r.exceedanceFraction,[0,1]);
});
test('ties, signed outputs, equality and 100th percentile',()=>{
  const r=run(csv('1,ok,-1e-2\n2,ok,-.01\n3,ok,-3'),{limit:-.01,percentile:100});
  assert.equal(r.state,'within');
  assert.equal(r.selected.high,-.01);
});
test('unknowns need not change a percentile with ties',()=>{
  const r=run(csv('1,ok,0\n2,ok,0\n3,failed,'),{percentile:50,limit:0});
  assert.deepEqual([r.selected.low,r.selected.high,r.state],[0,0,'within']);
});
test('reject invalid rows and duplicate IDs',()=>{
  for (const body of ['','a,ok,3\na,ok,5','1,ok,3,0','x,unknown,1','1,ok,0x10',
    '=calc,failed,','1,ok,1e400','1,ok,2 kW','1,ok,1\n\n2,ok,2']) assert.throws(()=>run(csv(body)));
  assert.throws(()=>run('bad'));
});
test('BOM and CRLF survive',()=>{
  assert.deepEqual(run('\ufeff'+demo.replace(/\r?\n/g,'\r\n')),run(demo));
});
test('reject invalid settings',()=>{
  for (const opts of [{planned:19},{planned:1.5},{planned:1e12},{limit:''},{limit:Infinity},
    {percentile:90.5},{percentile:101},{percentile:0}]) assert.throws(()=>run(demo,opts));
});
test('compare all 100 ranks against explicit low and high completions',()=>{
  for(let n=1;n<=16;n++) for(let m=0;m<=n;m++){
    const a=Array.from({length:n-m},(_,i)=>i%5-2);
    const rows=Array.from({length:n},(_,i)=>i<a.length?i+',ok,'+a[i]:i+',failed,');
    const r=run(csv(rows.join('\n')),{limit:0});
    const completed=x=>a.concat(Array(m).fill(x)).sort((x,y)=>x-y);
    const lo=completed(-Infinity),hi=completed(Infinity);
    for(const b of r.curve){
      const i=Math.ceil(b.percentile*n/100)-1;
      assert.equal(b.low??-Infinity,lo[i]);
      assert.equal(b.high??Infinity,hi[i]);
    }
    assert.equal(r.state,hi[r.selected.rank-1]<=0?'within':lo[r.selected.rank-1]>0?'above':'unresolved');
  }
});
test('CLI gate distinguishes failure, success and invalid data',()=>{
  const cli=(...args)=>spawnSync(process.execPath,['tail.js','demo.csv',...args],{cwd:__dirname,encoding:'utf8'});
  const pending=cli('--limit=4500','--check');
  assert.equal(pending.status,1);
  assert.equal(JSON.parse(pending.stdout).state,'unresolved');
  assert.equal(cli('--limit=4500','--check','--repairs=resolved.csv').status,1);
  assert.equal(cli('--limit=4700','--check','--repairs=resolved.csv').status,0);
  assert.equal(cli('--limit=a').status,2);
  assert.equal(cli('--limit=4500','--queue').stdout,queue(run(demo)));
});

const ids='run_id\nA01\nA02\nA03', batch=csv('A01,ok,1\nA03,ok,2');
test('name omitted runs and keep the planned denominator',()=>{
  const r=run(batch,{manifest:ids});
  assert.deepEqual([r.total,r.absent,r.missing,r.state],[3,0,1,'unresolved']);
  assert.equal(queue(r),'run_id,reason\nA02,absent\n');
});
test('fill omissions without losing provenance',()=>{
  const r=run(batch,{manifest:ids,repairs:csv('A02,ok,4400')});
  assert.deepEqual(r.absentIds,['A02']);
  assert.equal(r.missing,0);
  assert.equal(r.state,'within');
});
test('reject manifest disagreements, duplicates and bad headers',()=>{
  for (const manifest of [ids+'\nA01',ids.replace('A03','A04'),ids.replace('run_id','id'),ids+'\n=1','']) {
    assert.throws(()=>run(batch,{manifest}));
  }
  assert.throws(()=>run(batch,{manifest:ids,planned:4}));
});
test('CLI supports manifest files with CRLF and BOM',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'tail-'));
  const file=path.join(tmp,'ids.csv');
  fs.writeFileSync(file,'\ufeffrun_id\r\n'+demo.trim().split(/\r?\n/).slice(1).map(s=>s.split(',')[0]).join('\r\n')+'\r\nextra');
  const cli=spawnSync(process.execPath,['tail.js','demo.csv','--limit=4500','--manifest='+file,'--queue'],{cwd:__dirname,encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert.match(cli.stdout,/extra,absent/);
});
