import { expect,it } from 'vitest';
import { planRosterRead } from './SiteTalentRosterReadPlan';

it('avoids roster reads when unchanged and falls back when history is missing or out of scope',()=>{
  expect(planRosterRead('P001',9,9)).toEqual({kind:'unchanged'});
  expect(planRosterRead('P001',1,100)).toEqual({kind:'refresh'});
  expect(planRosterRead('P001',9,10,[])).toEqual({kind:'refresh'});
  expect(planRosterRead('P001',9,10,[{revision:10,projectId:'P002',items:[{id:'A',kind:'upsert'}]}])).toEqual({kind:'refresh'});
});
it('reads one current record per affected ID and preserves removal even after preceding edits',()=>{
  expect(planRosterRead('P001',9,11,[
    {revision:10,projectId:'P001',items:[{id:'A',kind:'upsert'}]},
    {revision:11,projectId:'P001',items:[{id:'A',kind:'remove'},{id:'B',kind:'upsert'}]},
  ])).toEqual({kind:'delta',changes:[{id:'A',kind:'remove'},{id:'B',kind:'upsert'}]});
});
