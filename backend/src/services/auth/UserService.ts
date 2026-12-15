/**
 * User Service
 * บริการจัดการผู้ใช้งาน
 *
 * Service for managing users with authentication
 */

import bcrypt from 'bcrypt';
import { collections } from '../../config/collections';
import { db } from '../../config/firebase';
import {
  findVerifiedLoginEmailUid, loginEmailEnabled, matchingUsernameIds,
  normalizeLoginEmail, normalizeUsername, stageLoginIdentifiers,
} from './LoginEmail';
import { BaseCrudService } from '../base/BaseCrudService';
import { User, CreateUserInput, UpdateUserInput, userConverter } from '../../models/User';
import type { PaginatedResult, PaginationOptions } from '../base/BaseCrudService';

import { AppError } from '../../api/middleware/errorHandler';
import { logger } from '../../utils/logger';

export class UserService extends BaseCrudService<User> {
  constructor() {
    super(collections.users as any, 'users');
  }

  /**
   * Find user by username (Case Insensitive)
   */
  async findByUsername(username: string): Promise<User | null> {
    const normalizedUsername = normalizeUsername(username);
    
    // 1. Try modern username field
    let users = await this.query([
      { field: 'username', operator: '==', value: normalizedUsername }
    ]);
    
    // 2. Fallback to legacy UsernameLower field
    if (users.length === 0) {
      users = await this.query([
        { field: 'UsernameLower', operator: '==', value: normalizedUsername }
      ]);
    }
    
    return users.length > 0 ? users[0] : null;
  }

  /** Preserve existing usernames; only verified, unambiguous aliases can log in. */
  async findForSignIn(identifier: string): Promise<User | null> {
    if (!loginEmailEnabled()) return this.findByUsername(identifier);
    const email = normalizeLoginEmail(identifier);
    const [usernames, emailUid] = await Promise.all([
      matchingUsernameIds(db, normalizeUsername(identifier)),
      email ? findVerifiedLoginEmailUid(db, email) : Promise.resolve(null),
    ]);
    if (emailUid) usernames.add(emailUid);
    if (usernames.size !== 1) return null;
    const uid = [...usernames][0];
    return this.getById(uid);
  }

  /**
   * Find user by employeeId
   */
  async findByEmployeeId(employeeId: string): Promise<User | null> {
    // If we enforce ID=EmployeeID, we could just use getById.
    // But to be safe and support query by field:
    const users = await this.query([
      { field: 'employeeId', operator: '==', value: employeeId }
    ]);
    return users.length > 0 ? users[0] : null;
  }

  /**
   * Verify password for a user
   */
  async verifyPassword(userId: string, plainPassword: string): Promise<boolean> {
    const user = await this.getById(userId);
    if (!user) return false;

    // Check with modern bcrypt hash
    if (user.passwordHash) {
      return bcrypt.compare(plainPassword, user.passwordHash);
    }
    
    // Legacy support: plain text password comparison
    if ((user as any).Password) {
      return (user as any).Password === plainPassword;
    }

    return false;
  }

  /**
   * Create a new user with password hashing
   */
  async createUser(input: CreateUserInput, createdBy: string): Promise<User> {
    const { email: requestedEmail, password: _secret, ...accountInput } = input;
    const email = normalizeLoginEmail(requestedEmail);
    if (loginEmailEnabled() && !email) throw new AppError('กรุณากรอกอีเมลที่ถูกต้อง', 400);
    if (!loginEmailEnabled() && requestedEmail) throw new AppError('ยังไม่เปิดใช้การเข้าสู่ระบบด้วยอีเมล', 400);
    const normalizedUsername = normalizeUsername(input.username);
    if (!normalizedUsername) throw new AppError('กรุณากรอกชื่อผู้ใช้', 400);

    const existingByEmpId = await this.findByEmployeeId(input.employeeId);
    if (existingByEmpId) {
      throw new AppError(`รหัสพนักงาน ${input.employeeId} มีอยู่ในระบบแล้ว`, 409);
    }

    const existingUser = await this.findByUsername(normalizedUsername);
    if (existingUser) {
      throw new AppError(`Username "${normalizedUsername}" มีอยู่ในระบบแล้ว`, 409);
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const now = new Date();

    const userData = {
      ...accountInput,
      username: normalizedUsername, // Save as lowercase
      passwordHash,
      createdAt: now,
      updatedAt: now,
      createdBy,
      updatedBy: createdBy,
      isActive: input.isActive ?? true,
    };

    // Use employeeId as the Firestore Document ID
    if (!loginEmailEnabled()) return this.createWithId(input.employeeId, userData as any);
    const ref = this.collection.doc(input.employeeId);
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).exists) throw new AppError('รหัสพนักงานนี้มีอยู่ในระบบแล้ว', 409);
      await stageLoginIdentifiers(db, tx, ref.id, undefined, normalizedUsername, email!);
      tx.create(ref.withConverter(null), userConverter.toFirestore(userData));
    });
    return (await this.getById(ref.id))!;
  }

  /**
   * Update user
   */
  async updateUser(id: string, input: UpdateUserInput, updatedBy: string): Promise<User | null> {
    const user = await this.getById(id);
    if (!user) return null;

    const { email: requestedEmail } = input;
    const email = normalizeLoginEmail(requestedEmail);
    if (requestedEmail && (!loginEmailEnabled() || !email))
      throw new AppError('อีเมลไม่ถูกต้อง หรือยังไม่เปิดใช้การเข้าสู่ระบบด้วยอีเมล', 400);
    const updates: Partial<Omit<User, 'id'>> = { updatedAt: new Date(), updatedBy };
    const editable = ['employeeId','name','roleId','department','startDate','projectLocationIds','isActive'] as const;
    for (const key of editable) {
      if (input[key] !== undefined) Object.assign(updates, { [key]: input[key] });
    }

    // Normalize username if being updated
    if (input.username) {
      const normalizedUsername = normalizeUsername(input.username);

      // Check for duplicate only if username is changing
      if (normalizedUsername !== user.username) {
        const existing = await this.findByUsername(normalizedUsername);
        if (existing) {
          throw new AppError('Username already exists', 400);
        }
      }
      updates.username = normalizedUsername;
    }

    if (input.password) {
      updates.passwordHash = await bcrypt.hash(input.password, 10);
    }

    if (!loginEmailEnabled() || (!updates.username && !email)) return this.update(id, updates);
    const ref = this.collection.doc(id);
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (!current) throw new AppError('ไม่พบบัญชีผู้ใช้', 404);
      const afterUsername = updates.username || normalizeUsername(current.username);
      if (!afterUsername) throw new AppError('กรุณากรอกชื่อผู้ใช้', 400);
      await stageLoginIdentifiers(db, tx, id, current.username, afterUsername, email ?? undefined);
      tx.update(ref, updates);
    });
    return this.getById(id);
  }
  async getAllUsers(options?: PaginationOptions & {
    roleId?: string;
    department?: string;
    isActive?: boolean;
    projectId?: string;
  }): Promise<PaginatedResult<User>> {
    const page = options?.page || 1;
    const pageSize = options?.pageSize || 50;

    let queryRef: any = this.collection;

    if (options?.roleId) {
      queryRef = queryRef.where('roleId', '==', options.roleId);
    }
    if (options?.department) {
      queryRef = queryRef.where('department', '==', options.department);
    }
    if (options?.isActive !== undefined) {
      queryRef = queryRef.where('isActive', '==', options.isActive);
    }
    if (options?.projectId) {
      queryRef = queryRef.where('projectLocationIds', 'array-contains', options.projectId);
    }

    // 1. Efficient count aggregation O(1)
    let total = 0;
    try {
      const countSnapshot = await queryRef.count().get();
      total = countSnapshot.data().count;
    } catch (countError: any) {
      logger.warn(`[UserService] Error getting users count, falling back to get().size:`, countError.message);
      const fullSnapshot = await queryRef.get();
      total = fullSnapshot.size;
    }

    // 2. Paginated native query
    let paginatedQuery = queryRef.orderBy('createdAt', 'desc');

    const offset = (page - 1) * pageSize;
    if (offset > 0) {
      paginatedQuery = paginatedQuery.offset(offset);
    }
    paginatedQuery = paginatedQuery.limit(pageSize);

    const snapshot = await paginatedQuery.get();
    const paginatedItems = snapshot.docs.map((doc: any) => doc.data() as User);

    // Remove passwordHash from results
    const items = paginatedItems.map((user: User) => {
      const { passwordHash, ...userWithoutPassword } = user;
      return userWithoutPassword as User;
    });

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }
}

export const userService = new UserService();
