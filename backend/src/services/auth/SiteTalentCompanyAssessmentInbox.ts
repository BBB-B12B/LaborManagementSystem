import { AppError } from '../../api/middleware/errorHandler';
import { db } from '../../config/firebase';
import { submitGuestCompanyAssessment, triageGuestCompanyAssessment } from '../siteTalent/companyAssessmentInbox';
import { companyAssessmentsEnabled } from './SiteTalentCompanyAssessments';
import { readSiteTalentScope } from './SiteTalentIdentity';

export const COMPANY_ASSESSMENT_INBOX_PATH='/sitetalent/company-assessment-inbox';
export const companyAssessmentInboxEnabled=()=>companyAssessmentsEnabled()&&
  process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_GUEST_ENABLED==='true';
export function guestInboxSubmission(input:unknown) {
  return !!input&&typeof input==='object'&&!Array.isArray(input)&&(input as {action?:unknown}).action==='submit';
}

export async function companyAssessmentInbox(session:string,input:unknown){
  if(!companyAssessmentInboxEnabled())throw new AppError('ยังไม่เปิดรับข้อเสนอแรงงานบริษัท',404);
  if(guestInboxSubmission(input)){
    if(process.env.LMS_SITETALENT_COMPANY_ASSESSMENT_WRITE_SCOPE!=='all-active')
      throw new AppError('หยุดรับข้อเสนอแรงงานบริษัทชั่วคราว',503);
    return submitGuestCompanyAssessment(db,input);
  }
  const {uid}=await readSiteTalentScope(session);
  return triageGuestCompanyAssessment(db,uid,input);
}
