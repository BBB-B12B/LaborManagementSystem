/**
 * Authentication Routes
 * เส้นทาง API สำหรับการยืนยันตัวตน
 *
 * Routes: POST /api/auth/login, /api/auth/logout, /api/auth/refresh
 */

import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { loginEmailEnabled } from '../../services/auth/LoginEmail';
import { authService } from '../../services/auth/AuthService';
import { AppError } from '../middleware/errorHandler';
import { rateLimit } from 'express-rate-limit';
import { grantSiteTalentProjects, issueSiteTalentInvitation, readSiteTalentScope, redeemSiteTalentInvitation, siteTalentRegistrationEnabled } from '../../services/auth/SiteTalentIdentity';
import { COMPANY_PHOTO_PATH, companyPhotos } from '../../services/auth/SiteTalentCompanyPhotos';
import { COMPANY_ASSESSMENTS_PATH, companyAssessments, companyAssessmentsEnabled } from '../../services/auth/SiteTalentCompanyAssessments';
import { COMPANY_ASSESSMENT_INBOX_PATH, companyAssessmentInbox, companyAssessmentInboxEnabled, guestInboxSubmission } from '../../services/auth/SiteTalentCompanyAssessmentInbox';
import { acceptsSiteTalentWorkload, COMPANY_PHOTOS_AUDIENCE, COMPANY_TRANSFERS_AUDIENCE, COMPANY_ASSESSMENTS_AUDIENCE, COMPANY_ASSESSMENT_INBOX_AUDIENCE } from '../../services/auth/SiteTalentWorkloadStatus';
import { acceptsSiteTalentStatusCheck } from '../../services/auth/SiteTalentProjectStatus';
import { readSiteTalentProjectRows, validSiteTalentProjectId } from '../../services/projectService';
import { readSiteTalentCompanyRoster } from '../../services/auth/SiteTalentCompanyRoster';
import { readSiteTalentCompanyRosterSync } from '../../services/auth/SiteTalentCompanyRosterSync';
import { querySiteTalentProjects } from '../../services/auth/SiteTalentProjects';
import { activityService } from '../../services/activity/ActivityService';

import { companyTransfers,companyTransfersEnabled } from '../../services/auth/SiteTalentCompanyTransfers';
const router = Router();

router.get('/login-options', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ success: true, data: { emailEnabled: loginEmailEnabled(), siteTalentRegistration: siteTalentRegistrationEnabled() } });
});

const joinLimiter = rateLimit({windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false});
function bearer(req: Request) {
  const header = req.get('authorization') ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}
function siteTalentError(res: Response, error: unknown) {
  const status = error instanceof AppError ? error.statusCode : 503;
  return res.status(status).json({success:false,error:status>=500?'LMS unavailable':(error as Error).message});
}
router.get('/sitetalent/scope', async (req,res) => {
  res.set('Cache-Control','private, no-store');
  try { return res.json({success:true,data:await readSiteTalentScope(bearer(req))}); }
  catch(e) { return siteTalentError(res,e); }
});
router.post('/sitetalent/projects/query', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { return res.json({ success: true, data: await querySiteTalentProjects(bearer(req), req.body) }); }
  catch (error) { return siteTalentError(res, error); }
});
// Read-only projection; canonical LMS session and project scope are checked on every request.
router.post('/sitetalent/company-roster/query', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { return res.json({ success: true, data: await readSiteTalentCompanyRoster(bearer(req), req.body) }); }
  catch (error) { return siteTalentError(res, error); }
});
// Cursor-based roster is separately gated and must retain the exact scope.
router.post('/sitetalent/company-roster/sync', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { return res.json({ success: true, data: await readSiteTalentCompanyRosterSync(bearer(req), req.body) }); }
  catch (error) { return siteTalentError(res, error); }
});
// Server-to-server company transfer actions require both separately verified identities.
router.post('/sitetalent/company-transfers',async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin'});
  if(!companyTransfersEnabled())return res.status(404).json({success:false,error:'ยังไม่เปิดระบบโอนแรงงานบริษัท'});
  const session=bearer(req);
  if(!session)return res.status(401).json({success:false});
  const subject=process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT;
  if(!subject||!await acceptsSiteTalentWorkload(req.get('x-sitetalent-workload-identity'),subject,undefined,COMPANY_TRANSFERS_AUDIENCE))
    return res.status(403).json({success:false});
  try{return res.json({success:true,data:await companyTransfers(session,req.body)});}
  catch(error){return siteTalentError(res,error);}
});
// Assessments use their own audience and require both the workload and current LMS identity.
router.post(COMPANY_ASSESSMENTS_PATH,async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin'});
  if(!companyAssessmentsEnabled())return res.status(404).json({success:false,error:'ยังไม่เปิดประเมินทักษะแรงงานบริษัท'});
  const session=bearer(req);
  if(!session)return res.status(401).json({success:false});
  const subject=process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT;
  if(!subject||!await acceptsSiteTalentWorkload(req.get('x-sitetalent-workload-identity'),subject,undefined,COMPANY_ASSESSMENTS_AUDIENCE))
    return res.status(403).json({success:false});
  try{return res.json({success:true,data:await companyAssessments(session,req.body)});}
  catch(error){return siteTalentError(res,error);}
});
// Only the exact SiteTalent workload can make guest submissions. All moderation
// additionally requires an authenticated, enabled and current LMS reviewer.
router.post(COMPANY_ASSESSMENT_INBOX_PATH,async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
  if(!companyAssessmentInboxEnabled())return res.status(404).json({success:false,error:'ยังไม่เปิดรับข้อเสนอแรงงานบริษัท'});
  const bytes=Number(req.get('content-length')??0);
  if(!Number.isFinite(bytes)||bytes>4096||!req.is('application/json'))return res.status(400).json({success:false});
  const session=bearer(req);
  if(!guestInboxSubmission(req.body)&&!session)return res.status(401).json({success:false});
  const subject=process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT;
  if(!subject||!await acceptsSiteTalentWorkload(req.get('x-sitetalent-workload-identity'),subject,undefined,COMPANY_ASSESSMENT_INBOX_AUDIENCE))
    return res.status(403).json({success:false});
  try{return res.json({success:true,data:await companyAssessmentInbox(session,req.body)});}
  catch(error){return siteTalentError(res,error);}
});
// Both the SiteTalent runtime identity and the individual LMS session must be valid.
router.post(COMPANY_PHOTO_PATH, async (req,res) => {
  res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
  const session = bearer(req);
  if (!session) return res.status(401).json({success:false});
  const subject = process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT;
  if (!subject || !await acceptsSiteTalentWorkload(req.get('x-sitetalent-workload-identity'),subject,undefined,COMPANY_PHOTOS_AUDIENCE))
    return res.status(403).json({success:false});
  try {
    const result=await companyPhotos(session,req.body);
    if ('jpeg' in result && Buffer.isBuffer(result.jpeg)) return res.type('image/jpeg').send(result.jpeg);
    return res.json({success:true,data:result});
  } catch(e) { return siteTalentError(res,e); }
});
// Server-to-server only. Even a valid request receives one current status bit, never a catalog or name.
router.post('/sitetalent/project-active', async (req,res) => {
  res.set('Cache-Control','private, no-store');
  const input=req.body;
  if (process.env.LMS_SITETALENT_MASTER_CATALOG_ENABLED !== 'true' ||
      !input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !validSiteTalentProjectId(input.id)) {
    return res.status(404).json({success:false});
  }
  const subject=process.env.LMS_SITETALENT_PROJECT_STATUS_WORKLOAD_SUBJECT;
  const verified=subject!==undefined
    ? await acceptsSiteTalentWorkload(req.get('x-sitetalent-workload-identity'),subject)
    : acceptsSiteTalentStatusCheck(input.id,req.get('x-sitetalent-project-proof'),process.env.LMS_SITETALENT_PROJECT_STATUS_KEY);
  if (!verified) {
    return res.status(404).json({success:false});
  }
  try {
    const [project]=await readSiteTalentProjectRows([input.id]);
    return res.json({success:true,data:{active:project?.status === 'กำลังดำเนินการอยู่'}});
  } catch(e) { return siteTalentError(res,e); }
});
router.post('/sitetalent/enroll', joinLimiter, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  try { return res.status(201).json({success:true,data:await redeemSiteTalentInvitation(req.body ?? {})}); }
  catch(e) { return siteTalentError(res,e); }
});
const projectGrantLimiter = rateLimit({windowMs: 60_000, limit: 12, standardHeaders: true, legacyHeaders: false});
router.post('/sitetalent/project-grants', projectGrantLimiter, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  try { return res.json({success:true,data:await grantSiteTalentProjects(bearer(req),req.body ?? {})}); }
  catch(e) { return siteTalentError(res,e); }
});
router.post('/sitetalent/invitations', joinLimiter, async (req,res) => {
  res.set('Cache-Control','private, no-store');
  try { return res.status(201).json({success:true,data:await issueSiteTalentInvitation(bearer(req),req.body ?? {})}); }
  catch(e) { return siteTalentError(res,e); }
});

/**
 * POST /api/auth/login
 * เข้าสู่ระบบ
 */
router.post(
  '/login',
  [
    body('username').isString().bail().trim().isLength({ min: 1, max: 254 }).withMessage('Username or email is required'),
    body('password').isString().bail().isLength({ min: 1, max: 1024 }).withMessage('Password is required'),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw new AppError('Validation failed', 400);
      }

      const { username, password } = req.body;
      const result = await authService.login({ username, password });

      // บันทึก activity log + ตั้ง presence (fire-and-forget)
      activityService.recordLogin(
        result.user.id,
        result.user.name,
        result.user.roleCode,
        result.user.department,
        req.ip || '',
      ).catch(() => {});

      res.json({
        success: true,
        data: result,
      });
    } catch (error: any) {
      if (error.message === 'Invalid username or password') {
        res.status(401).json({
          success: false,
          error: 'Invalid username or password',
        });
        return;
      }

      const statusCode = error.statusCode || 500;
      res.status(statusCode).json({
        success: false,
        error: error.message || 'Login failed',
      });
    }
  }
);

/**
 * POST /api/auth/logout
 * ออกจากระบบ
 */
router.post('/logout', async (req: Request, res: Response) => {
  try {
    // TODO: Get userId from session/token
    const userId = req.body.userId;

    await authService.logout(userId);

    // บันทึก logout activity (fire-and-forget)
    if (userId) {
      activityService.recordLogout(userId).catch(() => {});
    }

    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message || 'Logout failed',
    });
  }
});

/**
 * POST /api/auth/refresh
 * รีเฟรช token
 */
router.post('/refresh', async (req: Request, res: Response) => {
  try {
    // TODO: Get userId from refresh token
    const userId = req.body.userId;

    const newToken = await authService.refreshToken(userId);

    res.json({
      success: true,
      data: { token: newToken },
    });
  } catch (error: any) {
    res.status(401).json({
      success: false,
      error: error.message || 'Token refresh failed',
    });
  }
});

export default router;
