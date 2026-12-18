import { expect,it,vi } from 'vitest';
import { acceptsSiteTalentWorkload, COMPANY_PHOTOS_AUDIENCE, STATUS_AUDIENCE } from './SiteTalentWorkloadStatus';

it('checks the immutable workload identity and keeps photo and project-status audiences separate',async()=>{
  const subject='123456789012345678901';
  const verifier=vi.fn(async(token:string,audience:string)=>token==='status.jwt.token'&&audience===STATUS_AUDIENCE?subject:
    token==='photo.jwt.token'&&audience===COMPANY_PHOTOS_AUDIENCE?subject:undefined);
  await expect(acceptsSiteTalentWorkload('status.jwt.token',subject,verifier)).resolves.toBe(true);
  await expect(acceptsSiteTalentWorkload('status.jwt.token',subject,verifier,COMPANY_PHOTOS_AUDIENCE)).resolves.toBe(false);
  await expect(acceptsSiteTalentWorkload('photo.jwt.token',subject,verifier,COMPANY_PHOTOS_AUDIENCE)).resolves.toBe(true);
  await expect(acceptsSiteTalentWorkload('photo.jwt.token','123456789012345678909',verifier,COMPANY_PHOTOS_AUDIENCE)).resolves.toBe(false);
});
