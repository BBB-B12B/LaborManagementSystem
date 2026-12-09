import { Router, Request, Response, NextFunction } from 'express';
import { projectConfigService } from '../../services/ProjectConfigService';
import { authenticate, AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { db } from '../../config/firebase';

const router = Router({ mergeParams: true });

// Require authentication for all config routes
router.use(authenticate);

// AM acts as a Leader (like LD) in every project — admin is the one who logs daily
// work/reports for cleaning staff (พนักงานทำความสะอาด), not just in the Warehouse project.
function actsAsLeader(userRole: string | undefined, _projectId: string): boolean {
  return userRole === 'LD' || userRole === 'AM';
}

// Roles that may create/rename/delete a Work Order and set who leads it. This mirrors
// exactly who can reach the two Workspace dialogs that call these endpoints, so the API
// is no longer wider than the UI. AM is excluded on purpose: an AM leads work orders, so
// letting one edit a Work Order would let it appoint itself. WBS import creates its own
// configs through POST /tasks/import-wbs and is unaffected by this list.
const WORK_ORDER_MANAGER_ROLES = ['MD', 'PD', 'PM', 'PE', 'OE', 'GOD'];

function assertCanManageWorkOrders(req: Request, action: string): void {
  const userRole = (req as AuthRequest).user?.roleCode;
  if (!userRole || !WORK_ORDER_MANAGER_ROLES.includes(userRole)) {
    throw new AppError(
      `คุณไม่มีสิทธิ์${action}หมวดงานหลัก (Only MD/PD/PM/PE/OE can manage Work Orders)`,
      403
    );
  }
}

async function validateLeaderAccess(userId: string, projectId: string, workOrderCode: string): Promise<boolean> {
  if (!projectId || !workOrderCode) return false;
  const doc = await db
    .collection('Project')
    .doc(projectId)
    .collection('workOrderConfigs')
    .doc(workOrderCode.trim().toUpperCase())
    .get();
  
  if (!doc.exists) return false;
  const data = doc.data();
  if (!data) return false;
  return data.leaderId === userId || 
         (data.leaderIds && Array.isArray(data.leaderIds) && data.leaderIds.includes(userId)) ||
         (data.AssignLD && Array.isArray(data.AssignLD) && data.AssignLD.includes(userId));
}

async function checkCategoryLeaderAccess(userId: string, projectId: string, categoryId: string): Promise<void> {
  const catDoc = await db
    .collection('Project')
    .doc(projectId)
    .collection('categoryConfigs')
    .doc(categoryId)
    .get();
  
  if (!catDoc.exists) {
    throw new AppError('ไม่พบหมวดหมู่ย่อยที่ต้องการเข้าถึง', 404);
  }

  const workOrderCode = catDoc.data()?.workOrderCode;
  const isAssigned = await validateLeaderAccess(userId, projectId, workOrderCode);
  if (!isAssigned) {
    throw new AppError('คุณไม่มีสิทธิ์เข้าถึงหรือจัดการหมวดหมู่ย่อยในหมวดงานนี้ (Access denied for this Work Order)', 403);
  }
}

// --- Work Order Configs ---

router.get('/work-orders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    const userRole = authReq.user?.roleCode;
    let data = await projectConfigService.getWorkOrders(projectId);

    if (actsAsLeader(userRole, projectId) && authReq.user) {
      data = data.filter(wo =>
        wo.leaderId === authReq.user!.id ||
        (wo.leaderIds && Array.isArray(wo.leaderIds) && wo.leaderIds.includes(authReq.user!.id)) ||
        (wo.AssignLD && Array.isArray(wo.AssignLD) && wo.AssignLD.includes(authReq.user!.id))
      );
    }

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/work-orders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    assertCanManageWorkOrders(req, 'สร้าง');

    const data = await projectConfigService.createWorkOrder(projectId, req.body, authReq.user?.id || 'system');
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.put('/work-orders/:code', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId, code } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    assertCanManageWorkOrders(req, 'แก้ไข');

    await projectConfigService.updateWorkOrder(projectId, code, req.body, authReq.user?.id || 'system');
    res.json({ success: true, message: 'Updated successfully' });
  } catch (err) {
    next(err);
  }
});

router.delete('/work-orders/:code', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId, code } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    assertCanManageWorkOrders(req, 'ลบ');

    await projectConfigService.deleteWorkOrder(projectId, code);
    res.json({ success: true, message: 'Deleted successfully' });
  } catch (err) {
    next(err);
  }
});

// --- Category Configs ---

router.get('/categories', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId } = req.params;
    const { workOrderCode } = req.query;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    const userRole = authReq.user?.roleCode;

    if (actsAsLeader(userRole, projectId) && authReq.user) {
      // Leader can only see categories under their assigned work orders
      const workOrders = await projectConfigService.getWorkOrders(projectId);
      const leaderWoCodes = workOrders
        .filter(wo => 
          wo.leaderId === authReq.user!.id || 
          (wo.leaderIds && Array.isArray(wo.leaderIds) && wo.leaderIds.includes(authReq.user!.id)) ||
          (wo.AssignLD && Array.isArray(wo.AssignLD) && wo.AssignLD.includes(authReq.user!.id))
        )
        .map(wo => wo.code.toUpperCase());

      if (workOrderCode) {
        if (!leaderWoCodes.includes((workOrderCode as string).toUpperCase())) {
          res.json({ success: true, data: [] });
          return;
        }
      } else {
        let data = await projectConfigService.getCategories(projectId);
        data = data.filter(cat => leaderWoCodes.includes(cat.workOrderCode.toUpperCase()));
        res.json({ success: true, data });
        return;
      }
    }

    const data = await projectConfigService.getCategories(projectId, workOrderCode as string);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/categories', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    const userRole = authReq.user?.roleCode;

    if (actsAsLeader(userRole, projectId) && authReq.user) {
      const { workOrderCode } = req.body;
      if (!workOrderCode) throw new AppError('workOrderCode is required', 400);
      const isAssigned = await validateLeaderAccess(authReq.user.id, projectId, workOrderCode);
      if (!isAssigned) {
        throw new AppError('คุณไม่มีสิทธิ์สร้างหมวดหมู่ย่อยในหมวดงานนี้ (Access denied for this Work Order)', 403);
      }
    }

    const data = await projectConfigService.createCategory(projectId, req.body, authReq.user?.id || 'system');
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.put('/categories/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId, id } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    const userRole = authReq.user?.roleCode;

    if (actsAsLeader(userRole, projectId) && authReq.user) {
      await checkCategoryLeaderAccess(authReq.user.id, projectId, id);
    }

    await projectConfigService.updateCategory(projectId, id, req.body, authReq.user?.id || 'system');
    res.json({ success: true, message: 'Updated successfully' });
  } catch (err) {
    next(err);
  }
});

router.delete('/categories/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { projectId, id } = req.params;
    if (!projectId) throw new AppError('projectId is required', 400);

    const authReq = req as AuthRequest;
    const userRole = authReq.user?.roleCode;

    if (actsAsLeader(userRole, projectId) && authReq.user) {
      await checkCategoryLeaderAccess(authReq.user.id, projectId, id);
    }

    await projectConfigService.deleteCategory(projectId, id);
    res.json({ success: true, message: 'Deleted successfully' });
  } catch (err) {
    next(err);
  }
});

export default router;
