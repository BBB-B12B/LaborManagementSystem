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
import { activityService } from '../../services/activity/ActivityService';

const router = Router();

router.get('/login-options', (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ success: true, data: { emailEnabled: loginEmailEnabled() } });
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
