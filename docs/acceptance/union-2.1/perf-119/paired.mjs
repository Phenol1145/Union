import {benchUniFlowEngineThroughput as bench} from './run-perf.mjs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {appendFileSync} from 'node:fs';
const {argv} = process;
process.env.TMPDIR = resolve('tmp');
if (argv[2] === 'sample') {
  const {metrics, config} = await bench({repoRoot:resolve(argv[3])});
  console.log(JSON.stringify({at:new Date(),side:argv[3],config,...metrics}));
} else {
  const file=argv[2] ?? 'paired.ndjson';
  for(let i=0;i<Number(argv[3]??16);i++) {
    for(const side of i%2?['head','base']:['base','head']){
      let {status,stdout,stderr}= spawnSync(process.execPath, [argv[1], 'sample',side], {encoding:'utf8'});
      if (status !== 0) {console.error(stderr); process.exit(1);}
      let entry={pair:i+1,...JSON.parse(stdout)};
      console.log(entry.pair,entry.side,entry.submitThroughputOpsPerSec,entry.pollThroughputOpsPerSec);
      appendFileSync(file,JSON.stringify(entry)+'\n');
    }
  }
}
