/**
 * Project Routes
 * เส้นทาง API สำหรับโครงการ
 *
 * All routes require authentication
 * Create/Update/Delete require FM, PM, or Admin roles
 */

import { Router, type RequestHandler } from 'express';
import {
  getAllProjectsHandler,
  getActiveProjectsHandler,
  getProjectByIdHandler,
  createProjectHandler,
  updateProjectHandler,
  deleteProjectHandler,
  getDepartmentsHandler,
  getNextProjectCodeHandler,
  getSupportOptionsHandler,
} from '../../controllers/projectController';
import { isDesignatedRegistryEditor } from '../../services/project/ProjectRegistryPolicy';
import { authenticate, type AuthRequest } from '../middleware/auth';
import { authorize } from '../middleware/authorize';
import projectConfigsRoutes from './projectConfigs.routes';

const router = Router();

/**
 * All routes require authentication
 */
router.use(authenticate);
const defaultEditor = authorize(['FM', 'PM', 'AM']);
const registryEditor: RequestHandler = (req, res, next) => {
  if (isDesignatedRegistryEditor((req as AuthRequest).user, process.env)) return next();
  return defaultEditor(req, res, next);
};
router.get('/editor-capabilities', (req, res) => {
  res.set('Cache-Control','private, no-store');
  res.json({success:true,data:{delegatedEditor:isDesignatedRegistryEditor((req as AuthRequest).user, process.env)}});
});

/**
 * GET /api/projects
 * Get all projects with filters
 * All authenticated users can view
 */
router.get('/', getAllProjectsHandler);

/**
 * GET /api/projects/active
 * Get active projects only
 * All authenticated users can view
 */
router.get('/active', getActiveProjectsHandler);

/**
 * GET /api/projects/departments
 * Get all departments
 */
router.get('/departments', getDepartmentsHandler);

/**
 * GET /api/projects/next-code
 * Retrieve the next running project code
 */
router.get('/next-code', registryEditor, getNextProjectCodeHandler);

/**
 * GET /api/projects/support-options
 * Project options for helper users (cross-project support pickup).
 * Must be registered BEFORE /:id so it is not captured as an :id param.
 */
router.get('/support-options', getSupportOptionsHandler);

/**
 * GET /api/projects/:id
 * Get a single project
 * All authenticated users can view
 */
router.get('/:id', getProjectByIdHandler);

/**
 * POST /api/projects
 * Create a new project
 * Requires: FM, PM, AM roles
 */
router.post('/', registryEditor, createProjectHandler);

/**
 * PUT /api/projects/:id
 * Update an existing project
 * Requires: FM, PM, AM roles
 */
router.put('/:id', registryEditor, updateProjectHandler);

/**
 * DELETE /api/projects/:id
 * Delete a project (soft delete)
 * Requires: PM, AM roles (higher privileges)
 */
router.delete('/:id', authorize(['PM', 'AM']), deleteProjectHandler);

/**
 * Nested routes for Project Configs (Work Orders & Categories)
 */
router.use('/:projectId/configs', projectConfigsRoutes);

export default router;
