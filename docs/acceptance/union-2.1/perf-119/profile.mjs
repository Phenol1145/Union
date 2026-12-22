import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {basename,resolve,sep} from 'node:path';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {argv}=process;
process.env.TMPDIR=resolve('tmp');
if (argv[2] === 'sample') {
  const mode=argv[3];
  assert(['FULL','OFF'].includes(mode));
  let startCpu,run=false,begin,jobDb,checks=0,trace={mode,commitMs:0,commitCpuMs:0,commits:0,calls:0};
  const cpuMs=cpu=>{let {user,system}=process.threadCpuUsage(cpu); return (user+system)/1000};
  const original=DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec=function(sql){
    if (sql.includes('PRAGMA synchronous=FULL;') && sql.includes('flow_jobs')) {
      assert(this.location().startsWith(process.env.TMPDIR+sep+'union-perf-flow-'));
      assert.equal(basename(this.location()),'jobs.sqlite');
      jobDb=this;
      // Only the isolated, synthetic benchmark database can enter this branch.
      sql=sql.replace('PRAGMA synchronous=FULL;','PRAGMA synchronous='+mode+';');
      const res=original.call(this,sql);
      trace.sync=this.prepare('PRAGMA synchronous').get().synchronous;
      trace.journal=this.prepare('PRAGMA journal_mode').get().journal_mode;
      return res;
    }
    if (!run || this!==jobDb || sql!=='COMMIT') return original.call(this,sql);
    let cpu=process.threadCpuUsage(),now=performance.now();
    const r=original.call(this,sql);
    trace.commitMs+=performance.now()-now;
    trace.commitCpuMs+=cpuMs(cpu);
    trace.commits++;
    return r;
  };
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(...args)=>{if(run)trace.calls++;return originalFetch(...args);};
  globalThis.probeStart=()=>{run=true;startCpu=process.threadCpuUsage();begin=performance.now();};
  globalThis.probeEnd=()=>{trace.wallMs=performance.now()-begin;trace.cpuMs=cpuMs(startCpu);run=false;};
  const {benchUniFlowEngineThroughput:bench}=await import('./instrumented.mjs');
  const {metrics}=await bench({repoRoot:resolve('head')});
  assert.equal(trace.commits,24);
  assert.equal(trace.calls,48);
  assert.equal(trace.sync,mode==='FULL'?2:0);
  console.log(JSON.stringify({...trace,...metrics}));
} else {
  writeFileSync('instrumented.mjs',readFileSync('run-perf.mjs','utf8')
    .replace('const submitT0 = performance.now();','globalThis.probeStart(); const submitT0 = performance.now();')
    .replace('const submitTotalMs = performance.now() - submitT0;','const submitTotalMs = performance.now() - submitT0; globalThis.probeEnd();'));
  const file=argv[2] ?? 'profile.ndjson';
  for(let i=0;i<Number(argv[3]??12);i++) {
    for(const mode of i%2?['OFF','FULL']:['FULL','OFF']){
      let {status,stdout,stderr}= spawnSync(process.execPath, [argv[1], 'sample',mode], {encoding:'utf8'});
      if (status !== 0) {console.error(stderr); process.exit(1);}
      let entry={pair:i+1,...JSON.parse(stdout)};
      console.log(entry.pair,entry.mode,entry.submitThroughputOpsPerSec,entry.wallMs,entry.cpuMs,entry.commitMs);
      appendFileSync(file,JSON.stringify(entry)+'\n');
    }
  }
}
