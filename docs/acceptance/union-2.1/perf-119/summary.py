from json import loads,dumps
from pathlib import Path
from statistics import median
from math import comb
def rows(kind): return [loads(x) for x in Path(kind+'.ndjson').read_text().splitlines()]
def summary(v):
    return dict(zip(('min','median','max'),[round(f(v),3) for f in (min,median,max)]))
def delta(a,b):
    diffs=sorted(100*(x/y-1) for x,y in zip(b,a))
    n=len(diffs)
    k=max(k for k in range(n) if sum(comb(n,i) for i in range(k)) / (2**n) <= 0.025)
    return {"medianPairedDeltaPct":round(median(diffs),3),"signIntervalPct":[round(diffs[k-1],3),round(diffs[-k],3)],"increases":sum(v>0 for v in diffs)}
def paired(kind,field,n,groups,metrics):
    records=rows(kind)
    assert len(records)==n*2
    def group(g):
        cohort=[v for v in records if v[field]==g]
        assert [v['pair'] for v in cohort]==list(range(1,n+1))
        return cohort
    for i in range(n):assert [v[field] for v in records[2*i:2*i+2]]==list(groups[::(-1 if i%2 else 1)])
    out={}
    for m in metrics:
        a,b=[[v[m] for v in group(g)] for g in groups]
        out[m]={groups[0]:summary(a),groups[1]:summary(b),**delta(a,b)}
    return out
m='submitThroughputOpsPerSec'
results={'paired':paired('paired','side',20,['base','head'],[m,'submitP95Ms','pollThroughputOpsPerSec','runP95Ms']),
         'profile':paired('profile','mode',12,['FULL','OFF'],[m,'wallMs','cpuMs','commitMs','commitCpuMs'])}
a,b=[[r[g][m] for r in rows('rerun')] for g in ('initial','rerun')]
assert len(a)==len(b)==12
results['rerun']={m:{'initial':summary(a),'rerun':summary(b),**delta(a,b)}}
print(dumps(results,indent=2))
