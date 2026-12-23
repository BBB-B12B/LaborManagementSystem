import { db } from '../../config/firebase';
import admin from 'firebase-admin';
import { bangkokDateLabel, bangkokInstantDayBounds } from '../../utils/bangkokTime';

/**
 * Start of the Bangkok day `days - 1` days before today (days = 1 means today 00:00).
 * activityLogs.timestamp is a real instant, so the window must start at a real +07:00
 * midnight: new Date() truncated with setHours on Cloud Run (UTC) starts "today" at
 * 07:00 Bangkok and silently drops every login before that.
 */
function bangkokWindowStart(days: number): Date {
  const start = bangkokInstantDayBounds(new Date()).start;
  start.setDate(start.getDate() - (days - 1));
  return start;
}

class ActivityService {
  async recordLogin(
    userId: string,
    userName: string,
    roleCode: string,
    department: string,
    ipAddress?: string,
  ): Promise<void> {
    const now = admin.firestore.Timestamp.now();
    const batch = db.batch();

    batch.set(db.collection('activityLogs').doc(), {
      userId,
      userName,
      roleCode,
      department,
      action: 'login',
      timestamp: now,
      ipAddress: ipAddress || null,
    });

    batch.set(db.collection('presence').doc(userId), {
      userId,
      name: userName,
      roleCode,
      department,
      isOnline: true,
      lastSeen: now,
      loginAt: now,
    });

    await batch.commit();
  }

  async recordLogout(userId: string): Promise<void> {
    const now = admin.firestore.Timestamp.now();
    const presenceRef = db.collection('presence').doc(userId);
    const presenceDoc = await presenceRef.get();
    const presence = presenceDoc.data();

    const batch = db.batch();

    batch.set(db.collection('activityLogs').doc(), {
      userId,
      userName: presence?.name || userId,
      roleCode: presence?.roleCode || '',
      department: presence?.department || '',
      action: 'logout',
      timestamp: now,
    });

    if (presenceDoc.exists) {
      batch.update(presenceRef, { isOnline: false, lastSeen: now });
    }

    await batch.commit();
  }

  async updateHeartbeat(userId: string): Promise<void> {
    const ref = db.collection('presence').doc(userId);
    await ref.set({
      lastSeen: admin.firestore.Timestamp.now(),
      isOnline: true,
    }, { merge: true });
  }

  /** ดึง users ที่ isOnline=true และ lastSeen ภายใน 3 นาที */
  async getPresence(): Promise<any[]> {
    const threeMinutesAgo = new Date(Date.now() - 3 * 60 * 1000);
    const snapshot = await db.collection('presence')
      .where('lastSeen', '>=', admin.firestore.Timestamp.fromDate(threeMinutesAgo))
      .get();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .filter((p: any) => p.isOnline)
      .map((p: any) => ({
        ...p,
        lastSeen: p.lastSeen?.toDate?.()?.toISOString?.() ?? null,
        loginAt: p.loginAt?.toDate?.()?.toISOString?.() ?? null,
      }));
  }

  /** ดึง login/logout history ล่าสุด */
  async getActivityLogs(dateFilter = 'today', limitCount = 200): Promise<any[]> {
    let query = db.collection('activityLogs').orderBy('timestamp', 'desc');

    if (dateFilter !== 'all') {
      // Counted the way the labels read: "7 วัน" is today plus the six days before it.
      const days = dateFilter === 'today' ? 1 : dateFilter === '7d' ? 7 : 30;
      const startDate = bangkokWindowStart(days);
      query = query.where('timestamp', '>=', admin.firestore.Timestamp.fromDate(startDate));
    }

    const snapshot = await query.limit(limitCount).get();
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
      timestamp: doc.data().timestamp?.toDate?.()?.toISOString?.() ?? null,
    }));
  }
  /**
   * Numbers behind the adoption dashboard.
   *
   * Counting rule: a person counts as having used the system on a day when there is a
   * LOGIN event for them that day. Someone who stays signed in all week without signing
   * in again counts only on the day they signed in, so these figures read as "how many
   * distinct people signed in", not "how many were active" - the dashboard says as much.
   *
   * Three reads, all small: users, presence (one doc per person who has ever signed in,
   * carrying their last loginAt) and 30 days of activityLogs. The log query ranges on
   * timestamp alone and filters action in code, so it needs no composite index.
   */
  async getUsageStats(): Promise<any> {
    const todayStart = bangkokWindowStart(1);
    const start7 = bangkokWindowStart(7);
    const start30 = bangkokWindowStart(30);

    const [usersSnap, presenceSnap, logsSnap] = await Promise.all([
      db.collection('users').get(),
      db.collection('presence').get(),
      db.collection('activityLogs')
        .where('timestamp', '>=', admin.firestore.Timestamp.fromDate(start30))
        .get(),
    ]);

    const accounts = { total: 0, active: 0, inactive: 0 };
    const userById = new Map<string, any>();
    usersSnap.forEach((doc) => {
      const data: any = doc.data() || {};
      userById.set(doc.id, data);
      accounts.total += 1;
      if (data.isActive === false) accounts.inactive += 1;
      else accounts.active += 1;
    });

    const idsToday = new Set<string>();
    const ids7 = new Set<string>();
    const ids30 = new Set<string>();
    const perDay = new Map<string, Set<string>>();
    const perRole = new Map<string, Set<string>>();

    logsSnap.forEach((doc) => {
      const data: any = doc.data() || {};
      if (data.action !== 'login' || !data.userId) return;
      const at: Date | undefined = data.timestamp?.toDate?.();
      if (!at) return;

      ids30.add(data.userId);
      if (at >= start7) ids7.add(data.userId);
      if (at >= todayStart) idsToday.add(data.userId);

      const label = bangkokDateLabel(at);
      if (!perDay.has(label)) perDay.set(label, new Set());
      perDay.get(label)!.add(data.userId);

      const role = data.roleCode || userById.get(data.userId)?.roleId || '-';
      if (!perRole.has(role)) perRole.set(role, new Set());
      perRole.get(role)!.add(data.userId);
    });

    // Every one of the 30 days, quiet ones included: a missing bar must read as "nobody
    // signed in", never as "no data".
    const daily: { date: string; count: number }[] = [];
    for (let i = 0; i < 30; i += 1) {
      const day = new Date(start30);
      day.setDate(day.getDate() + i);
      const label = bangkokDateLabel(day);
      daily.push({ date: label, count: perDay.get(label)?.size || 0 });
    }

    const roleTotals = new Map<string, number>();
    userById.forEach((data) => {
      if (data.isActive === false) return;
      const role = data.roleId || '-';
      roleTotals.set(role, (roleTotals.get(role) || 0) + 1);
    });
    const byRole = Array.from(roleTotals.entries())
      .map(([roleCode, total]) => ({ roleCode, total, used: perRole.get(roleCode)?.size || 0 }))
      .sort((a, b) => b.total - a.total || a.roleCode.localeCompare(b.roleCode));

    const lastLoginById = new Map<string, Date>();
    presenceSnap.forEach((doc) => {
      const at: Date | undefined = (doc.data() as any)?.loginAt?.toDate?.();
      if (at) lastLoginById.set(doc.id, at);
    });

    const describe = (id: string) => {
      const data: any = userById.get(id) || {};
      const last = lastLoginById.get(id);
      return {
        id,
        name: data.name || data.username || id,
        roleCode: data.roleId || '-',
        department: data.department || '',
        lastLoginAt: last ? last.toISOString() : null,
      };
    };

    // An account with no presence doc has never signed in at all - presence is written on
    // the first login and never deleted, so its absence is the whole test.
    const neverLoggedIn: any[] = [];
    const dormant: any[] = [];
    userById.forEach((data, id) => {
      if (data.isActive === false) return;
      const last = lastLoginById.get(id);
      if (!last) neverLoggedIn.push(describe(id));
      else if (last < start30) dormant.push(describe(id));
    });
    dormant.sort((a, b) => String(a.lastLoginAt).localeCompare(String(b.lastLoginAt)));
    neverLoggedIn.sort((a, b) => String(a.name).localeCompare(String(b.name)));

    const share = (n: number) => (accounts.active > 0 ? Math.round((n / accounts.active) * 100) : 0);

    return {
      generatedAt: new Date().toISOString(),
      windowStart: {
        today: todayStart.toISOString(),
        last7Days: start7.toISOString(),
        last30Days: start30.toISOString(),
      },
      accounts,
      unique: { today: idsToday.size, last7Days: ids7.size, last30Days: ids30.size },
      adoption: {
        today: share(idsToday.size),
        last7Days: share(ids7.size),
        last30Days: share(ids30.size),
      },
      daily,
      byRole,
      followUp: {
        neverLoggedIn: { count: neverLoggedIn.length, users: neverLoggedIn.slice(0, 50) },
        dormant30Days: { count: dormant.length, users: dormant.slice(0, 50) },
      },
    };
  }
}

export const activityService = new ActivityService();
