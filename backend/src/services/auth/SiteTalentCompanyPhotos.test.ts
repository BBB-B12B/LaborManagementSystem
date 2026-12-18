import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const docs = new Map<string, Record<string,unknown>>();
  const read: string[] = [];
  const doc = (path:string): any => ({path, collection:(group:string)=>({doc:(key:string)=>doc(path+'/'+group+'/'+key)})});
  const db = {
    collection:(group:string)=>({doc:(key:string)=>doc(group+'/'+key)}),
    runTransaction:async (work:(tx:unknown)=>Promise<unknown>)=>{
      const writes:Array<()=>unknown>=[];
      const result=await work({
        get:async (ref:{path:string})=>{
          read.push(ref.path); const record=docs.get(ref.path);
          return {data:()=>record,get:(key:string)=>record?.[key],createTime:record?{seconds:1,nanoseconds:5}:undefined,updateTime:record?{seconds:Number(record._revision??1),nanoseconds:3}:undefined};
        },
        set:(ref:{path:string},value:Record<string,unknown>)=>writes.push(()=>docs.set(ref.path,value)),
        create:(ref:{path:string},value:Record<string,unknown>)=>writes.push(()=>docs.set(ref.path,value)),
        delete:(ref:{path:string})=>writes.push(()=>docs.delete(ref.path)),
      });
      for(const write of writes)write();
      return result;
    },
  };
  return {docs,read,db};
});
vi.mock('../../config/firebase',()=>({db:state.db}));
vi.mock('../../config/collections',()=>({COLLECTIONS:{USERS:'users',PROJECT_LOCATIONS:'Project',DAILY_CONTRACTORS:'dailyContractors'}}));
vi.mock('./SiteTalentIdentity',()=>({readSiteTalentScope:vi.fn(async(token:string)=>{
  if(token==='expired')throw Error('invalid LMS session');
  const user=state.docs.get('users/'+token);
  return {uid:token,roleId:user?.roleId,projectLocationIds:user?.projectLocationIds};
})}));
import { chooseCompanyPhotoGallery,companyPhotos } from './SiteTalentCompanyPhotos';

const jpeg=Buffer.from([255,216,255,224,65,255,217]);
const person={workerId:'example-worker',projectId:'P003'};
const storedPrefix='lmsPrivateSiteTalentCompanyPhotos/example-worker';
const send=(action:string,fields:Record<string,unknown>={},user='AM')=>companyPhotos(user,{...person,action,...fields});

beforeEach(()=>{
  state.docs.clear();state.read.length=0;
  process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED='true';
  state.docs.set('users/AM',{roleId:'AM',projectLocationIds:['P003'],isActive:true});
  state.docs.set('users/FM',{roleId:'FM',projectLocationIds:['P003'],isActive:true});
  state.docs.set('users/foreign',{roleId:'AM',projectLocationIds:['P004'],isActive:true});
  state.docs.set('Project/P003',{status:'กำลังดำเนินการอยู่'});
  state.docs.set('dailyContractors/example-worker',{projectLocationId:'P003',isActive:true});
});

describe('company photo workflow',()=>{
  it('stages separately, reviews, publishes a selected cover and records the result without modifying LMS worker details',async()=>{
    const first=await send('upload',{photos:[jpeg.toString('base64'),jpeg.toString('base64')]});
    const requestId='requestId' in first?first.requestId:undefined;
    expect(requestId).toBeTruthy();
    expect(await send('details')).toMatchObject({gallery:{ids:[]},pending:{requestId,photoCount:2}});
    await expect(send('cover')).rejects.toMatchObject({statusCode:404});
    await expect(send('pending-photo',{requestId,index:1})).resolves.toEqual({jpeg});
    await expect(send('upload',{photos:[jpeg.toString('base64')]})).rejects.toMatchObject({statusCode:409});
    const coverPhotoId=requestId+'-2';
    await expect(send('decide',{decision:'APPROVE',requestId,keepPhotoIds:[requestId,coverPhotoId],coverPhotoId})).resolves.toEqual({status:'APPROVED'});
    expect(await send('details')).toMatchObject({gallery:{ids:[requestId,coverPhotoId],coverId:coverPhotoId},pending:null});
    await expect(send('cover')).resolves.toEqual({jpeg});
    await expect(send('pending-photo',{requestId,index:0})).rejects.toMatchObject({statusCode:404});
    expect(state.docs.get(storedPrefix+'/audit/'+requestId)).toMatchObject({decision:'APPROVE',reviewer:'AM'});
    expect(state.docs.get('dailyContractors/example-worker')).toEqual({projectLocationId:'P003',isActive:true});
  });
  it('rejects invalid files, expired/foreign/read-only roles, changed assignments and inactive projects',async()=>{
    await expect(send('upload',{photos:['AAAA']})).rejects.toMatchObject({statusCode:400});
    await expect(send('upload',{photos:Array(4).fill(jpeg.toString('base64'))})).rejects.toMatchObject({statusCode:400});
    for(const user of ['foreign','FM'])await expect(send('details',{},user)).rejects.toMatchObject({statusCode:403});
    await expect(send('details',{},'expired')).rejects.toThrow();
    expect(state.read).toHaveLength(0);
    const first=await send('upload',{photos:[jpeg.toString('base64')]});
    const requestId='requestId' in first?first.requestId:undefined;
    state.docs.set('dailyContractors/example-worker',{projectLocationId:'P004',isActive:true,_revision:2});
    await expect(send('pending-photo',{requestId,index:0})).rejects.toMatchObject({statusCode:403});
    state.docs.set('dailyContractors/example-worker',{projectLocationId:'P003',isActive:true,_revision:3});
    await expect(send('decide',{decision:'APPROVE',requestId})).rejects.toMatchObject({statusCode:409});
    state.docs.set('Project/P003',{status:'ปิดโครงการ'});
    await expect(send('details')).rejects.toMatchObject({statusCode:403});
  });
  it('requires a deliberate retention selection once the gallery is full',()=>{
    const ids=Array.from({length:10},(_,i)=>'old-'+i);
    const gallery={ids,coverId:ids[0]};
    expect(()=>chooseCompanyPhotoGallery(gallery,'new',3,undefined,undefined)).toThrow();
    expect(()=>chooseCompanyPhotoGallery(gallery,'new',3,[...ids,'new'],undefined)).toThrow();
    expect(()=>chooseCompanyPhotoGallery(gallery,'new',3,[...ids.slice(1),'new'],'unknown')).toThrow();
    expect(chooseCompanyPhotoGallery(gallery,'new',3,[...ids.slice(1),'new'],'new')).toMatchObject({ids:[...ids.slice(1),'new'],coverId:'new'});
  });
});
