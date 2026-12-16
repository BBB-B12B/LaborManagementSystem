import type { User } from '../../models/User';

/** A strict API allowlist: raw Firestore documents can also include legacy credential fields. */
export function safeUserResponse(user: User) {
  return {
    id: user.id,
    employeeId: user.employeeId,
    username: user.username,
    name: user.name,
    fullNameEn: user.fullNameEn,
    roleId: user.roleId,
    department: user.department,
    dateOfBirth: user.dateOfBirth,
    startDate: user.startDate,
    projectLocationIds: user.projectLocationIds,
    isActive: user.isActive,
    isDeleted: user.isDeleted,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    createdBy: user.createdBy,
    updatedBy: user.updatedBy,
    systemCode: user.systemCode,
  };
}
