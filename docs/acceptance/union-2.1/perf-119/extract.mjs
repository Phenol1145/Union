import {execFileSync} from 'node:child_process';
import {computePerfReportDigest} from './run-perf.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const repo='Phenol1145/Union';
const earlier=process.argv[2]==='earlier';
const artifact=earlier?17585410750:17589833182;
const sha=earlier?'5b35eccbef201edc05bc8fa5365db636ccee2400':'53c641341259bf9667e75bc7ac3297b9bbf53066';
const handle='perf-benchmark-macos-arm64.json';
const readRemote=()=>{
 const input=execFileSync('gh',['api','repos/'+repo+'/actions/artifacts/'+artifact+'/zip'],{maxBuffer:5_000_000});
 return JSON.parse(execFileSync('python3',['-c','import sys, zipfile, io; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); sys.stdout.buffer.write(z.read(next(n for n in z.namelist() if n.endswith(sys.argv[1]))))',handle],{input,encoding:'utf8'}));
};
function extract(data){
 assert.equal(computePerfReportDigest(data),data.reportSha256);
 const {nodeVersion,hardwareProfile,commitSha,reportSha256,platform,scenarios,comparison}=data;
 return {nodeVersion,hardwareProfile,commitSha,reportSha256,platform,metrics:Object.fromEntries(Object.entries(scenarios).map(([k,v])=>[k,v.metrics])),regressions:comparison.regressions};
}
let local=extract(JSON.parse(readFileSync('../logs/ci-'+sha+'/'+handle,'utf8'))),remote=extract(readRemote());
assert.equal(remote.commitSha,sha); assert.equal(local.commitSha,sha);
console.log(JSON.stringify({repo,artifact,local,remote},null,2));
