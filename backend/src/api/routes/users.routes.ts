/**
 * User Routes
 * เส้นทาง API สำหรับจัดการผู้ใช้งาน
 *
 * Routes: GET/POST/PUT/DELETE /api/users
 */

import { Router, Request, Response } from 'express';
import { body, query, validationResult } from 'express-validator';
import multer from 'multer';
import { userService } from '../../services/auth/UserService';
import { CreateUserInput, User } from '../../models/User';
import { AppError } from '../middleware/errorHandler';
import { logger } from '../../utils/logger';
import { authenticate, type AuthRequest } from '../middleware/auth';
import { authorize } from '../middleware/authorize';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const safeUserResponse = ({ passwordHash: _hash, rawPassword: _raw, ...publicProfile }: User) => publicProfile;

const normalizeKey = (value: string): string => value.trim().toLowerCase();

const router = Router();
router.use(authenticate);

function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let current = '';
  let row: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const char = content[i];

    if (inQuotes) {
      if (char === '"') {
        const next = content[i + 1];
        if (next === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(current);
      current = '';
    } else if (char === '\r') {
      // ignore carriage return
    } else if (char === '\n') {
      row.push(current);
      rows.push(row);
      row = [];
      current = '';
    } else {
      current += char;
    }
  }

  if (inQuotes) {
    throw new Error('CSV format error: unexpected end of file (unterminated quote)');
  }

  if (current.length > 0 || row.length > 0) {
    row.push(current);
    rows.push(row);
  }

  return rows
    .map((cols) => cols.map((value) => value.trim()))
    .filter((cols) => cols.some((value) => value.length > 0));
}

const createAccessor = (headers: string[]) => {
  const headerMap = new Map<string, number>();
  headers.forEach((header, index) => {
    headerMap.set(normalizeKey(header), index);
  });

  return (row: string[], key: string): string => {
    const idx = headerMap.get(normalizeKey(key));
    if (idx === undefined) {
      return '';
    }
    return row[idx] ?? '';
  };
};

const toBoolean = (value: string): boolean => {
  if (!value) return true;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
};

const toDate = (value: string): Date | undefined => {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

const toProjectIds = (value: string): string[] => {
  if (!value) return [];
  return value
    .split(/[|,]/)
    .map((item) => item.trim())
    .filter(Boolean);
};
/**
 * GET /api/users
 * ดึงรายการผู้ใช้ทั้งหมด (พร้อม pagination)
 */
router.get(
  '/',
  authorize(['AM', 'PM', 'PD', 'SE', 'FM', 'PE', 'OE', 'MD', 'LD']),
  [
    query('page').optional().isInt({ min: 1 }),
    query('pageSize').optional().isInt({ min: 1, max: 1000 }),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        logger.error('User create validation failed', {
          errors: errors.array(),
        });
        throw new AppError('Validation failed', 400);
      }

      const page = parseInt(req.query.page as string) || 1;
      const pageSize = parseInt(req.query.pageSize as string) || 50;
      const roleId = req.query.roleId as string;
      const department = req.query.department as string;
      const projectId = req.query.projectId as string;
      
      let isActive: boolean | undefined;
      if (req.query.isActive !== undefined) {
        isActive = req.query.isActive === 'true' || req.query.isActive === '1';
      }

      const result = await userService.getAllUsers({
        page,
        pageSize,
        roleId,
        department,
        isActive,
        projectId
      });

      res.json({
        success: true,
        data: {
          users: result.items.map(safeUserResponse),
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          totalPages: result.totalPages,
        },
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * GET /api/users/:id
 * ดึงข้อมูลผู้ใช้ตาม ID
 */
router.get('/:id', authorize(['AM', 'PM', 'PD', 'SE']), async (req: Request, res: Response) => {
  try {
    const user = await userService.getById(req.params.id);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    res.json({
      success: true,
      data: safeUserResponse(user),
    });
  } catch (error: any) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * POST /api/users
 * สร้างผู้ใช้ใหม่
 */
router.post(
  '/',
  authorize(['AM']),
  [
    body('username').notEmpty().withMessage('Username is required'),
    body('password')
      .isLength({ min: 6 })
      .withMessage('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'),
    body('name').notEmpty().withMessage('Name is required'),
    body('employeeId').notEmpty().withMessage('Employee ID is required'),
    body('roleId').notEmpty().withMessage('Role ID is required'),
    body('department')
      .isIn(['PD01', 'PD02', 'PD03', 'PD04', 'PD05', 'HO', 'WH'])
      .withMessage('Invalid department'),
    body('projectLocationIds').isArray().withMessage('Project location IDs must be an array'),
    body('startDate').optional({ nullable: true }).isISO8601().withMessage('Start date must be a valid ISO8601 date'),
  ],
  async (req: Request, res: Response) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        const fieldErrors = errors.array().map((e: any) => `${e.path ?? e.param}: ${e.msg}`).join('; ');
        logger.warn('[POST /api/users] Validation failed', { fields: errors.array().map((e: any) => e.path ?? e.param) });
        throw new AppError(`Validation failed — ${fieldErrors}`, 400);
      }

      const createdBy = (req as AuthRequest).user?.id;
      if (!createdBy) {
        throw new AppError('Unauthorized - Missing user context', 401);
      }

      const startDate = req.body.startDate ? new Date(req.body.startDate) : new Date();
      if (Number.isNaN(startDate.getTime())) {
        throw new AppError('Invalid start date', 400);
      }

      const payload: CreateUserInput = {
        username: req.body.username,
        email: req.body.email,
        password: req.body.password,
        name: req.body.name,
        employeeId: req.body.employeeId,
        roleId: req.body.roleId,
        department: req.body.department,
        startDate,

        projectLocationIds: Array.isArray(req.body.projectLocationIds)
          ? req.body.projectLocationIds
          : [],
        isActive: req.body.isActive,
      };

      const user = await userService.createUser(payload, createdBy);

      res.status(201).json({
        success: true,
        data: safeUserResponse(user),
      });
    } catch (error: any) {
      res.status(error.statusCode || 500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

router.post(
  '/import',
  authorize(['AM']),
  upload.single('file'),
  async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        throw new AppError('กรุณาอัปโหลดไฟล์ CSV', 400);
      }

      const csvContent = req.file.buffer.toString('utf-8');
      const rows = parseCsv(csvContent);

      if (rows.length === 0) {
        throw new AppError('ไฟล์ไม่มีข้อมูล', 400);
      }

      const headers = rows[0];
      const dataRows = rows.slice(1);

      if (dataRows.length === 0) {
        throw new AppError('ไม่พบข้อมูลผู้ใช้ในไฟล์', 400);
      }

      const getValue = createAccessor(headers);

      const summary = {
        success: 0,
        failed: 0,
      };

      for (let index = 0; index < dataRows.length; index += 1) {
        const row = dataRows[index];
        const rowNumber = index + 2;

        const employeeId = getValue(row, 'Employee ID');
        const username = getValue(row, 'Username');
        const email = getValue(row, 'Email');
        const password = getValue(row, 'Password');
        const fullName = getValue(row, 'Full Name');
        const roleIdRaw = getValue(row, 'Role ID');
        const departmentRaw = getValue(row, 'Department');
        const projectIdsRaw = getValue(row, 'Project Location IDs (comma-separated)');
        const startDateValue = getValue(row, 'Start Date (YYYY-MM-DD)');

        const isActive = toBoolean(getValue(row, 'Is Active (TRUE/FALSE)'));

        const requiredMissing = [
          employeeId,
          username,
          password,
          fullName,
          roleIdRaw,
          departmentRaw,
        ].some((value) => !value);

        if (requiredMissing) {
          summary.failed += 1;
          logger.warn('User import skipped: missing required fields', { rowNumber, employeeId });
          continue;
        }

        const roleId = roleIdRaw.toUpperCase();
        const department = departmentRaw.toUpperCase();
        if (!['AM', 'FM', 'SE', 'OE', 'PE', 'PM', 'PD', 'MD', 'LD'].includes(roleId)) {
          summary.failed += 1;
          logger.warn('User import skipped: invalid role', { rowNumber, employeeId, roleId });
          continue;
        }
        if (!['PD01', 'PD02', 'PD03', 'PD04', 'PD05', 'HO', 'WH'].includes(department)) {
          summary.failed += 1;
          logger.warn('User import skipped: invalid department', {
            rowNumber,
            employeeId,
            department,
          });
          continue;
        }

        const startDate = toDate(startDateValue) ?? new Date();

        const payload: CreateUserInput = {
          employeeId,
          username,
          email: email || undefined,
          password,
          name: fullName,
          roleId,
          department: department as CreateUserInput['department'],
          projectLocationIds: toProjectIds(projectIdsRaw),
          startDate,

          isActive,
        };

        try {
          await userService.createUser(payload, 'import-csv');
          summary.success += 1;
        } catch (error: any) {
          summary.failed += 1;
          logger.error('Failed to import user row', {
            rowNumber,
            employeeId,
            error: error?.message,
          });
        }
      }

      res.json({
        success: true,
        data: summary,
      });
    } catch (error: any) {
      const statusCode = error.statusCode || 500;
      res.status(statusCode).json({
        success: false,
        error: error.message || 'ไม่สามารถนำเข้าข้อมูลผู้ใช้ได้',
      });
    }
  }
);

/**
 * PUT /api/users/:id
 * อัปเดทข้อมูลผู้ใช้
 */
router.put('/:id', authorize(['AM']), async (req: Request, res: Response) => {
  try {
    const updatedBy = (req as AuthRequest).user?.id;
    if (!updatedBy) {
      throw new AppError('Unauthorized - Missing user context', 401);
    }

    const user = await userService.updateUser(req.params.id, req.body, updatedBy);

    if (!user) {
      throw new AppError('User not found', 404);
    }

    res.json({
      success: true,
      data: safeUserResponse(user),
    });
  } catch (error: any) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * DELETE /api/users/:id
 * ลบผู้ใช้ (soft delete)
 */
router.delete('/:id', authorize(['AM']), async (req: Request, res: Response) => {
  try {
    const success = await userService.softDelete(req.params.id);

    if (!success) {
      throw new AppError('User not found', 404);
    }

    res.json({
      success: true,
      message: 'User deleted successfully',
    });
  } catch (error: any) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({
      success: false,
      error: error.message,
    });
  }
});

export default router;
