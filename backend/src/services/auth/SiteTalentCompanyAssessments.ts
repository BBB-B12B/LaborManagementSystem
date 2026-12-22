import { AppError } from '../../api/middleware/errorHandler';
import { db } from '../../config/firebase';
import { runCompanyAssessment } from '../siteTalent/companyAssessment';
import { readSiteTalentScope } from './SiteTalentIdentity';

export const COMPANY_ASSESSMENTS_PATH='/sitetalent/company-assessments';
export const companyAssessmentsEnabled=()=>process.env.LMS_SITETALENT_COMPANY_ASSESSMENTS_ENABLED==='true'&&
  process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED==='true';

export async function companyAssessments(token:string,input:unknown) {
  if(!companyAssessmentsEnabled())throw new AppError('ยังไม่เปิดประเมินทักษะแรงงานบริษัท',404);
  const {uid}=await readSiteTalentScope(token);
  return runCompanyAssessment(db,uid,input);
}
