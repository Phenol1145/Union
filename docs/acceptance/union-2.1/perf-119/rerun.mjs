import {benchUniFlowEngineThroughput as flow} from './run-perf.mjs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {appendFileSync} from 'node:fs';
const {argv} = process;
process.env.TMPDIR = resolve('tmp');
if (argv[2] === 'sample') {
  const repoRoot=resolve('head');
  const initial=await flow({repoRoot});
  const rerun=await flow({repoRoot});
  console.log(JSON.stringify({initial:initial.metrics,rerun:rerun.metrics}));
} else {
  for(let i=0;i<Number(argv[3]??12);i++) {
    let {status,stdout,stderr}=spawnSync(process.execPath,[argv[1],'sample'],{encoding:'utf8'});
    if(status!==0){console.error(stderr);process.exit(1);}
    let entry={pair:i+1,...JSON.parse(stdout)};
    console.log(entry.pair,entry.initial.submitThroughputOpsPerSec,entry.rerun.submitThroughputOpsPerSec);
    appendFileSync(argv[2]??'rerun.ndjson',JSON.stringify(entry)+'\n');
  }
}
