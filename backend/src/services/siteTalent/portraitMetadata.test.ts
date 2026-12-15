import assert from "node:assert/strict";
import { test } from "node:test";
import { hasPortrait,nextGallery, type PortraitOwner } from "./portraitMetadata";

const employee:PortraitOwner={collection:"users",id:"QA-1"};
const worker:PortraitOwner={collection:"dailyContractors",id:"QA-1"};
const approved=(id:string,owner=employee)=>({id,owner,approved:true});
test("existing people with no photo stay readable; employee and worker can hold independent cover references",()=>{
  assert.equal(hasPortrait(undefined),false);
  for(const owner of [employee,worker]){
    const gallery=nextGallery(owner,null,0,[approved("IMG-1",owner)],"IMG-1");
    assert.deepEqual(gallery,{version:1,ids:["IMG-1"],coverId:"IMG-1"});
    assert.equal(hasPortrait(gallery),true);
  }
});
test("never registers a URL, foreign record, pending image, or a duplicate; bound by approved retention",()=>{
  for(const images of [
    [approved("https://example.invalid/photo")],[approved("IMG-1",worker)],
    [{...approved("IMG-1"),approved:false}],[approved("IMG-1"),approved("IMG-1")],
    Array.from({length:11},(_,i)=>approved(`IMG-${i}`)),
  ]) assert.throws(()=>nextGallery(employee,null,0,images,"IMG-1"));
});
test("requires chosen cover and refuses stale writers; explicit removal keeps revision",()=>{
  const ten=Array.from({length:10},(_,i)=>approved(`IMG-${i}`));
  const saved=nextGallery(employee,null,0,ten,"IMG-1");
  assert.throws(()=>nextGallery(employee,saved,0,[] ,null));
  assert.throws(()=>nextGallery(employee,saved,1,ten,"MISSING"));
  assert.deepEqual(nextGallery(employee,saved,1,[],null),{version:2,ids:[],coverId:null});
});
