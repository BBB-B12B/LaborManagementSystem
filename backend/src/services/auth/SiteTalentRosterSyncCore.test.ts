import { describe, expect, it } from 'vitest';
import { readRosterSyncCore, stableRosterDigest, type RosterSyncRow } from './SiteTalentRosterSyncCore';

const project='P001';
const cursor={generation:'GEN-NEW',revision:70};
const row=(id:string):RosterSyncRow=>({id,projectId:project,code:id,name:'Synthetic '+id,position:'QA',active:true});
const event=(n:number,id='X')=>({projectId:project,revision:n,items:[{id,kind:'upsert'}]});
function fake({size=200,proof=true,digest=true,events=[] as ReturnType<typeof event>[] }={}){
  const workers=Array.from({length:size},(_,i)=>row(i?'R'+i:'X'));
  const seen={history:0,historyRows:0,workers:0,changed:0,remember:0,invalidate:0};
  const summary={generation:cursor.generation,revision:cursor.revision,count:size,digest:digest?stableRosterDigest(workers):'0'.repeat(64)};
  return {seen,workers,store:{
    head:async()=>({authoritative:proof,...cursor,...(digest?{manifest:summary}:{})}),
    history:async()=>{seen.history++;seen.historyRows+=events.length;return events;},
    workers:async()=>{seen.workers++;return workers;},
    changed:async(ids:readonly string[])=>{seen.changed+=ids.length;return workers.filter(w=>ids.includes(w.id));},
    remember:()=>{seen.remember++;},
    invalidate:()=>{seen.invalidate++;},
  }};
}

describe('authorized stable roster cost and continuity gates',()=>{
  it('needs only the head on a trusted unchanged version',async()=>{
    const f=fake();expect((await readRosterSyncCore(f.store,project,cursor)).kind).toBe('unchanged');
    expect(f.seen).toEqual({history:0,historyRows:0,workers:0,changed:0,remember:0,invalidate:0});
  });
  it('receives no durable cursor from absent continuity',async()=>{
    const f=fake({proof:false});
    expect((await readRosterSyncCore(f.store,project,cursor)).kind).toBe('live');
    expect(f.seen.workers).toBe(1);expect(f.seen.remember).toBe(0);
  });
  it('rebuilds on generation change and materializes once when the head has no digest',async()=>{
    const f=fake({digest:false});
    expect((await readRosterSyncCore(f.store,project,{generation:'GEN-OLD',revision:70})).kind).toBe('snapshot');
    expect(f.seen.workers).toBe(1);expect(f.seen.remember).toBe(1);expect(f.seen.history).toBe(0);
  });
  it('reads 50 journal rows at the safe boundary but just one changed worker after deduplication',async()=>{
    const f=fake({events:Array.from({length:50},(_,i)=>event(i+21))});
    expect((await readRosterSyncCore(f.store,project,{...cursor,revision:20})).kind).toBe('delta');
    expect(f.seen.historyRows).toBe(50);expect(f.seen.changed).toBe(1);expect(f.seen.workers).toBe(0);
  });
  it('avoids any journal read for the 51-revision case or a small project with a costly catch-up',async()=>{
    const large=fake();const small=fake({size:20});
    expect((await readRosterSyncCore(large.store,project,{...cursor,revision:19})).kind).toBe('snapshot');
    expect((await readRosterSyncCore(small.store,project,{...cursor,revision:55})).kind).toBe('snapshot');
    for(const f of [large,small]){expect(f.seen.history).toBe(0);expect(f.seen.workers).toBe(1);}
  });
  it('fails safe on missing history and on mismatched rows under the same head',async()=>{
    const f=fake();expect((await readRosterSyncCore(f.store,project,{...cursor,revision:69})).kind).toBe('snapshot');
    const bad={...f.store,workers:async()=>[row('WRONG')]};
    expect((await readRosterSyncCore(bad,project,null)).kind).toBe('live');
    expect(f.seen.invalidate).toBe(1);
  });
});
