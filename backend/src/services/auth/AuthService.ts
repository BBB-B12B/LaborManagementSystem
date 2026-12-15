/**
 * Authentication Service
 */

import { userService } from './UserService';
import { User } from '../../models/User';
import { auth as firebaseAuth } from '../../config/firebase';
import { loginEmailEnabled } from './LoginEmail';

export interface LoginCredentials {
  username: string;
  password: string;
}

export interface AuthResponse {
  user: {
    id: string;
    employeeId: string;
    username: string;
    name: string;
    fullNameEn?: string;
    roleId: string;
    roleCode: string;
    department: string;
    projectLocationIds: string[];
    isActive: boolean;
  };
  token?: string;
}

export class AuthService {
  /**
   * Login with username and password (single source: `users` collection)
   */
  async login(credentials: LoginCredentials): Promise<AuthResponse> {
    const { username, password } = credentials;
    const user = await userService.findForSignIn(username);
    if (!user || !user.isActive || user.isDeleted || !(await userService.verifyPassword(user.id, password))) {
      throw new Error('Invalid username or password');
    }

    // Recheck changed/disabled alias or role after asynchronous password verification.
    const current = loginEmailEnabled() ? await userService.findForSignIn(username) : user;
    if (!current || current.id !== user.id || !current.isActive || current.isDeleted ||
        current.passwordHash !== user.passwordHash) throw new Error('Invalid username or password');

    const customClaims = {
      role: current.roleId,
      department: current.department,
    };

    // Create Firebase Custom Token
    // Frontend must use signInWithCustomToken() to exchange this for an ID Token
    const token = await firebaseAuth.createCustomToken(current.id, customClaims);

    return {
      user: {
        id: current.id,
        employeeId: current.employeeId,
        username: current.username,
        name: current.name,
        fullNameEn: current.fullNameEn || current.name,
        roleId: current.roleId,
        roleCode: current.roleId,
        department: current.department,
        projectLocationIds: current.projectLocationIds || [],
        isActive: current.isActive,
      },
      token,
    };
  }

  /**
   * Logout (clear session/token)
   */
  async logout(_userId: string): Promise<void> {
    return;
  }

  /**
   * Refresh authentication token
   */
  async refreshToken(_userId: string): Promise<string> {
    throw new Error('Not implemented');
  }

  /**
   * Verify authentication token
   */
  async verifyToken(_token: string): Promise<User | null> {
    throw new Error('Not implemented');
  }
}

export const authService = new AuthService();
