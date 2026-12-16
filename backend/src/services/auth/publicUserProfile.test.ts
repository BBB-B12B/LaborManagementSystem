import { describe, expect, it } from 'vitest';
import type { User } from '../../models/User';
import { safeUserResponse } from './publicUserProfile';

describe('public account profiles', () => {
  it('returns only explicit fields, even for raw legacy account rows', () => {
    const user = {
      id: 'QA-USER', username: 'qa-user', roleId: 'FM', projectLocationIds: ['QA-SITE'],
      Password: 'mock', password: 'mock', confirmPassword: 'mock', rawPassword: 'mock',
      passwordHash: 'mock', futurePrivateField: 'mock', portraitGallery: { internal: 'mock' },
    } as unknown as User;
    const publicUser = JSON.parse(JSON.stringify(safeUserResponse(user)));
    expect(publicUser).toEqual({
      id: 'QA-USER', username: 'qa-user', roleId: 'FM', projectLocationIds: ['QA-SITE'],
    });
  });
});
