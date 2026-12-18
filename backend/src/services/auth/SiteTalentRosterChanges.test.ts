import { describe, expect, it } from 'vitest';
import { applyRosterJournal, rosterChanges, rosterRow } from './SiteTalentRosterChanges';
const a={id:'WORKER-A',projectLocationId:'P003',employeeId:'DC001',name:'Fictional Test',skillId:'Mason',isActive:true};
const b={...a,projectLocationId:'P018'};
const row=rosterRow(a)!;

describe('company roster sync contract (synthetic)',()=>{
  it('emits exactly one upsert for displayed edits and none for payroll-only edits',()=>{
    const before={...a,wage:400},after={...a,wage:500};
    expect(rosterChanges(before,after)).toEqual([]);
    expect(rosterChanges(a,{...a,name:'Corrected'})).toEqual([{projectId:'P003',kind:'upsert',row:{...row,name:'Corrected'}}]);
    expect(JSON.stringify(rosterChanges(null,before))).not.toContain('wage');
  });
  it('represents movement to both projects and removes a deleted or unassigned worker',()=>{
    const [remove,upsert]=rosterChanges(a,b);
    expect(remove).toEqual({projectId:'P003',kind:'remove',id:a.id});
    expect(upsert).toEqual({projectId:'P018',kind:'upsert',row:rosterRow(b)});
    expect(rosterChanges(a,null)).toEqual([remove]);
    expect(rosterChanges(a,{...a,projectLocationId:''})).toEqual([remove]);
    expect(rosterChanges(a,{...a,isActive:false})).toEqual([{projectId:'P003',kind:'upsert',row:{...row,active:false}}]);
    expect(applyRosterJournal('P003',{revision:1,rows:[row]},2,[{revision:2,ops:[remove]}])).toEqual({mode:'ready',revision:2,rows:[]});
  });
  it('cannot claim unchanged across a gap, a reversed cursor or a mixed-project batch',()=>{
    const local={revision:4,rows:[row]};
    expect(applyRosterJournal('P003',local,4,[])).toEqual({mode:'ready',...local});
    expect(applyRosterJournal('P003',local,5,[])).toEqual({mode:'reset'});
    expect(applyRosterJournal('P003',local,3,[])).toEqual({mode:'reset'});
    expect(applyRosterJournal('P003',local,5,[{revision:5,ops:rosterChanges(null,b)}])).toEqual({mode:'reset'});
  });
});
