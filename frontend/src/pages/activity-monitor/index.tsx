import React, { useState, useEffect, useCallback } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import {
  Box,
  Typography,
  Avatar,
  Chip,
  Stack,
  Divider,
  IconButton,
  Tooltip,
  CircularProgress,
  Button,
} from '@mui/material';
import { RefreshOutlined, Login as LoginIcon, Logout as LogoutIcon } from '@mui/icons-material';
import { format, isToday, isAfter, subDays } from 'date-fns';
import { th } from 'date-fns/locale';
import Layout from '@/components/layout/Layout';
import ProtectedRoute from '@/components/layout/ProtectedRoute';
import { useAuthStore } from '@/store/authStore';
import { api } from '@/services/api/client';
import * as XLSX from 'xlsx-js-style';

// ─── Types ───────────────────────────────────────────────────────────────────

interface PresenceUser {
  id: string;
  userId: string;
  name: string;
  roleCode: string;
  department: string;
  isOnline: boolean;
  lastSeen: string;
  loginAt: string;
}

interface ActivityLog {
  id: string;
  userId: string;
  userName: string;
  roleCode: string;
  department: string;
  action: 'login' | 'logout';
  timestamp: string;
  ipAddress?: string;
}

/**
 * What GET /api/activity/stats answers. "Used the system" here means a login event in
 * the window, counted once per person: someone who stays signed in for days without
 * signing in again is not counted on those days. The panel header says so, because the
 * number is read next to "Online now", which counts something else.
 */
interface UsageStats {
  generatedAt: string;
  accounts: { total: number; active: number; inactive: number };
  unique: { today: number; last7Days: number; last30Days: number };
  adoption: { today: number; last7Days: number; last30Days: number };
  daily: { date: string; count: number }[];
  byRole: { roleCode: string; total: number; used: number }[];
  followUp: {
    neverLoggedIn: { count: number; users: FollowUpUser[] };
    dormant30Days: { count: number; users: FollowUpUser[] };
  };
}

interface FollowUpUser {
  id: string;
  name: string;
  roleCode: string;
  department: string;
  lastLoginAt: string | null;
}

function StatTile({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <Box sx={{ bgcolor: '#fff', border: '1px solid #e5e7ed', borderRadius: '16px', p: 2.5 }}>
      <Typography sx={{ fontSize: 13, color: '#64748b' }}>{label}</Typography>
      <Typography sx={{ fontSize: 30, fontWeight: 700, color: '#0f172a', lineHeight: 1.25, mt: 0.5 }}>
        {value}
      </Typography>
      <Typography sx={{ fontSize: 12, color: '#94a3b8', mt: 0.25 }}>{sub}</Typography>
    </Box>
  );
}

type DateFilter = 'today' | '7d' | '30d' | 'all';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const ROLE_COLORS: Record<string, string> = {
  GOD: '#7c3aed',
  AM: '#2563eb',
  OE: '#0891b2',
  PE: '#0284c7',
  PM: '#0369a1',
  PD: '#0e7490',
  MD: '#164e63',
  FM: '#16a34a',
  SE: '#15803d',
  LD: '#0f766e',
};

const getRoleColor = (role: string) => ROLE_COLORS[role] || '#64748b';

const getInitial = (name: string) => {
  const en = name.match(/[A-Za-z]/);
  if (en) return en[0].toUpperCase();
  return name.charAt(0) || '?';
};

const formatTime = (iso: string) => {
  try {
    return format(new Date(iso), 'HH:mm', { locale: th });
  } catch {
    return '--:--';
  }
};

const formatDateTime = (iso: string) => {
  try {
    const d = new Date(iso);
    if (isToday(d)) return `วันนี้ ${format(d, 'HH:mm', { locale: th })}`;
    return format(d, 'd MMM HH:mm', { locale: th });
  } catch {
    return '—';
  }
};

// ─── Component ────────────────────────────────────────────────────────────────

export default function ActivityMonitorPage() {
  const { user } = useAuthStore();
  const router = useRouter();

  const [onlineUsers, setOnlineUsers] = useState<PresenceUser[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loadingPresence, setLoadingPresence] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [dateFilter, setDateFilter] = useState<DateFilter>('today');
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);

  // ─── Guard: GOD only ─────────────────────────────────────────────────────
  useEffect(() => {
    if (user && user.roleCode !== 'GOD') {
      router.replace('/dashboard');
    }
  }, [user, router]);

  // ─── Fetch presence ──────────────────────────────────────────────────────
  const fetchPresence = useCallback(async () => {
    setLoadingPresence(true);
    try {
      const data = await api.get<PresenceUser[]>('/activity/presence');
      setOnlineUsers(data || []);
      setLastUpdated(new Date());
    } catch {
      // silently fail
    } finally {
      setLoadingPresence(false);
    }
  }, []);

  // ─── Fetch history ───────────────────────────────────────────────────────
  const fetchLogs = useCallback(async (filter: DateFilter) => {
    setLoadingLogs(true);
    try {
      const data = await api.get<ActivityLog[]>('/activity', { dateFilter: filter });
      setLogs(data || []);
    } catch {
      // silently fail
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  // ─── Fetch adoption stats ────────────────────────────────────────────────
  // Counted on the server: the history endpoint caps at 200 rows, so counting distinct
  // people from it here would quietly under-report the moment a month passes 200 logins.
  const fetchStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const data = await api.get<UsageStats>('/activity/stats');
      setStats(data || null);
    } catch {
      // silently fail
    } finally {
      setLoadingStats(false);
    }
  }, []);

  // ─── Init + auto-refresh presence every 30s ──────────────────────────────
  useEffect(() => {
    if (!user || user.roleCode !== 'GOD') return;
    fetchPresence();
    fetchLogs(dateFilter);
    const interval = setInterval(fetchPresence, 30000);
    return () => clearInterval(interval);
  }, [user, dateFilter, fetchPresence, fetchLogs]);

  // The dashboard is a day-grain figure, so it is fetched once per visit rather than on
  // the 30-second presence tick, and again only when the user asks for a refresh.
  useEffect(() => {
    if (!user || user.roleCode !== 'GOD') return;
    fetchStats();
  }, [user, fetchStats]);

  // ─── Filter logs by date ─────────────────────────────────────────────────
  const filteredLogs = logs;

  const handleRefresh = () => {
    fetchPresence();
    fetchLogs(dateFilter);
    fetchStats();
  };

  // One workbook, four sheets: the headline figures a manager reads first, then the
  // three tables behind them so the numbers can be checked rather than taken on trust.
  const handleExportReport = () => {
    if (!stats) return;
    const stamp = format(new Date(), 'yyyy-MM-dd');
    const book = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['รายงานการใช้งานระบบ LMS'],
        ['ออกรายงานเมื่อ', format(new Date(stats.generatedAt), 'dd/MM/yyyy HH:mm')],
        ['นับจาก', 'จำนวนผู้ที่เข้าสู่ระบบ (ไม่นับซ้ำ)'],
        [],
        ['บัญชีที่สร้างไว้ทั้งหมด', stats.accounts.total],
        ['เปิดใช้งานอยู่', stats.accounts.active],
        ['ปิดใช้งาน', stats.accounts.inactive],
        [],
        ['ช่วงเวลา', 'จำนวนคน', 'คิดเป็น % ของบัญชีที่เปิดใช้'],
        ['วันนี้', stats.unique.today, stats.adoption.today + '%'],
        ['7 วัน', stats.unique.last7Days, stats.adoption.last7Days + '%'],
        ['30 วัน', stats.unique.last30Days, stats.adoption.last30Days + '%'],
        [],
        ['ยังไม่เคยเข้าใช้เลย', stats.followUp.neverLoggedIn.count],
        ['เงียบเกิน 30 วัน', stats.followUp.dormant30Days.count],
      ]),
      'สรุป'
    );

    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['วันที่', 'จำนวนผู้เข้าใช้ (ไม่นับซ้ำ)'],
        ...stats.daily.map((d) => [d.date, d.count]),
      ]),
      'รายวัน'
    );

    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['ตำแหน่ง', 'เข้าใช้ใน 30 วัน', 'บัญชีทั้งหมด', 'คิดเป็น %'],
        ...stats.byRole.map((r) => [
          r.roleCode,
          r.used,
          r.total,
          (r.total > 0 ? Math.round((r.used / r.total) * 100) : 0) + '%',
        ]),
      ]),
      'ตามตำแหน่ง'
    );

    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['สถานะ', 'ชื่อ', 'ตำแหน่ง', 'หน่วยงาน', 'เข้าใช้ล่าสุด'],
        ...stats.followUp.neverLoggedIn.users.map((u) => [
          'ไม่เคยเข้าเลย',
          u.name,
          u.roleCode,
          u.department,
          '-',
        ]),
        ...stats.followUp.dormant30Days.users.map((u) => [
          'เงียบเกิน 30 วัน',
          u.name,
          u.roleCode,
          u.department,
          u.lastLoginAt ? format(new Date(u.lastLoginAt), 'dd/MM/yyyy') : '-',
        ]),
      ]),
      'ยังไม่ได้ใช้'
    );

    XLSX.writeFile(book, `LMS-usage-${stamp}.xlsx`, { bookType: 'xlsx' });
  };

  if (!user || user.roleCode !== 'GOD') return null;

  return (
    <ProtectedRoute>
      <Layout>
        <Head>
          <title>Activity Monitor — Labor Manager</title>
        </Head>

        {/* ── Header ── */}
        <Box sx={{ mb: 3 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between">
            <Stack direction="row" alignItems="center" spacing={1.5}>
              <Box
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  bgcolor: '#22c55e',
                  boxShadow: '0 0 0 3px rgba(34,197,94,0.25)',
                  animation: 'pulse 2s ease-in-out infinite',
                  '@keyframes pulse': {
                    '0%, 100%': { boxShadow: '0 0 0 3px rgba(34,197,94,0.25)' },
                    '50%': { boxShadow: '0 0 0 6px rgba(34,197,94,0.1)' },
                  },
                }}
              />
              <Typography variant="h5" sx={{ fontWeight: 800, color: '#1c1e2b' }}>
                Activity Monitor
              </Typography>
            </Stack>
            <Tooltip title="รีเฟรชข้อมูล">
              <IconButton
                onClick={handleRefresh}
                disabled={loadingPresence || loadingLogs}
                sx={{
                  bgcolor: '#fff',
                  border: '1px solid #e5e7ed',
                  borderRadius: '50%',
                  '&:hover': { bgcolor: '#f0f1f5' },
                }}
              >
                <RefreshOutlined
                  fontSize="small"
                  sx={{
                    color: '#64748b',
                    animation: (loadingPresence || loadingLogs) ? 'spin 1s linear infinite' : 'none',
                    '@keyframes spin': {
                      '0%': { transform: 'rotate(0deg)' },
                      '100%': { transform: 'rotate(360deg)' },
                    },
                  }}
                />
              </IconButton>
            </Tooltip>
          </Stack>
          <Typography variant="body2" sx={{ color: '#94a3b8', mt: 0.5 }}>
            ตรวจสอบการใช้งานของ User ในระบบ
            {lastUpdated && (
              <> · อัปเดตล่าสุด {format(lastUpdated, 'HH:mm:ss', { locale: th })}</>
            )}
          </Typography>
        </Box>

        {/* ── Adoption Dashboard ── */}
        {!stats && loadingStats && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={22} />
          </Box>
        )}
        {stats &&
          (() => {
            const peak = Math.max(1, ...stats.daily.map((d) => d.count));
            return (
              <Box sx={{ mb: 3 }}>
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  sx={{ mb: 1.5 }}
                >
                  <Box>
                    <Typography sx={{ fontSize: 16, fontWeight: 700, color: '#0f172a' }}>
                      ภาพรวมการใช้งาน
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: '#94a3b8' }}>
                      นับจำนวนผู้ที่เข้าสู่ระบบ ไม่นับซ้ำ · คนที่ค้างล็อกอินไว้จะไม่ถูกนับใหม่ทุกวัน
                    </Typography>
                  </Box>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={handleExportReport}
                    sx={{
                      borderRadius: '10px',
                      textTransform: 'none',
                      borderColor: '#e5e7ed',
                      color: '#475569',
                      flexShrink: 0,
                    }}
                  >
                    ออกรายงาน
                  </Button>
                </Stack>

                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(4, 1fr)' },
                    gap: 2,
                    mb: 2,
                  }}
                >
                  <StatTile
                    label="บัญชีที่สร้างไว้"
                    value={stats.accounts.total}
                    sub={`เปิดใช้ ${stats.accounts.active} · ปิด ${stats.accounts.inactive}`}
                  />
                  <StatTile
                    label="เข้าใช้วันนี้"
                    value={stats.unique.today}
                    sub={`${stats.adoption.today}% ของบัญชีที่เปิดใช้`}
                  />
                  <StatTile
                    label="เข้าใช้ 7 วัน"
                    value={stats.unique.last7Days}
                    sub={`${stats.adoption.last7Days}% ของบัญชีที่เปิดใช้`}
                  />
                  <StatTile
                    label="เข้าใช้ 30 วัน"
                    value={stats.unique.last30Days}
                    sub={`${stats.adoption.last30Days}% ของบัญชีที่เปิดใช้`}
                  />
                </Box>

                <Box
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', md: '1fr 320px' },
                    gap: 3,
                    alignItems: 'stretch',
                  }}
                >
                  <Box
                    sx={{
                      bgcolor: '#fff',
                      border: '1px solid #e5e7ed',
                      borderRadius: '16px',
                      p: 2.5,
                    }}
                  >
                    <Stack direction="row" alignItems="center" justifyContent="space-between">
                      <Typography sx={{ fontSize: 14, fontWeight: 700, color: '#0f172a' }}>
                        ผู้เข้าใช้รายวัน
                      </Typography>
                      <Typography sx={{ fontSize: 12, color: '#94a3b8' }}>30 วันล่าสุด</Typography>
                    </Stack>
                    <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: 140, mt: 2 }}>
                      {stats.daily.map((d) => (
                        <Tooltip key={d.date} title={`${d.date} · ${d.count} คน`} arrow>
                          <Box
                            sx={{
                              flex: 1,
                              height: '100%',
                              display: 'flex',
                              alignItems: 'flex-end',
                            }}
                          >
                            <Box
                              sx={{
                                width: '100%',
                                height: `${d.count > 0 ? Math.max(6, Math.round((d.count / peak) * 100)) : 2}%`,
                                bgcolor: d.count > 0 ? '#FF7A1A' : '#e5e7ed',
                                borderRadius: '3px 3px 0 0',
                              }}
                            />
                          </Box>
                        </Tooltip>
                      ))}
                    </Box>
                    <Box sx={{ display: 'flex', gap: '3px', mt: 0.75 }}>
                      {stats.daily.map((d, i) => (
                        <Box
                          key={d.date}
                          sx={{
                            flex: 1,
                            textAlign: 'center',
                            fontSize: 10,
                            color: '#cbd5e1',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {i % 5 === 0 ? d.date.slice(8) : ""}
                        </Box>
                      ))}
                    </Box>
                  </Box>

                  <Box
                    sx={{
                      bgcolor: '#fff',
                      border: '1px solid #e5e7ed',
                      borderRadius: '16px',
                      p: 2.5,
                    }}
                  >
                    <Typography sx={{ fontSize: 14, fontWeight: 700, color: '#0f172a', mb: 2 }}>
                      แยกตามตำแหน่ง · 30 วัน
                    </Typography>
                    {stats.byRole.map((r) => {
                      const share = r.total > 0 ? Math.round((r.used / r.total) * 100) : 0;
                      return (
                        <Box key={r.roleCode} sx={{ mb: 1.5 }}>
                          <Stack direction="row" justifyContent="space-between" sx={{ mb: 0.5 }}>
                            <Typography sx={{ fontSize: 13, color: '#0f172a' }}>{r.roleCode}</Typography>
                            <Typography sx={{ fontSize: 12, color: '#64748b' }}>
                              {r.used}/{r.total} · {share}%
                            </Typography>
                          </Stack>
                          <Box sx={{ height: 6, borderRadius: '3px', bgcolor: '#f1f5f9', overflow: 'hidden' }}>
                            <Box
                              sx={{
                                height: 6,
                                borderRadius: '3px',
                                width: `${share}%`,
                                bgcolor: ROLE_COLORS[r.roleCode] || '#94a3b8',
                              }}
                            />
                          </Box>
                        </Box>
                      );
                    })}
                  </Box>
                </Box>

                {(stats.followUp.neverLoggedIn.count > 0 ||
                  stats.followUp.dormant30Days.count > 0) && (
                  <Box
                    sx={{
                      bgcolor: '#fff',
                      border: '1px solid #e5e7ed',
                      borderRadius: '16px',
                      p: 2.5,
                      mt: 2,
                    }}
                  >
                    <Stack direction="row" alignItems="baseline" spacing={3} sx={{ mb: 1.5 }}>
                      <Box>
                        <Typography sx={{ fontSize: 24, fontWeight: 700, color: '#0f172a' }}>
                          {stats.followUp.neverLoggedIn.count}
                        </Typography>
                        <Typography sx={{ fontSize: 12, color: '#64748b' }}>ไม่เคยเข้าเลย</Typography>
                      </Box>
                      <Box>
                        <Typography sx={{ fontSize: 24, fontWeight: 700, color: '#0f172a' }}>
                          {stats.followUp.dormant30Days.count}
                        </Typography>
                        <Typography sx={{ fontSize: 12, color: '#64748b' }}>เงียบเกิน 30 วัน</Typography>
                      </Box>
                    </Stack>
                    <Divider sx={{ mb: 1.5 }} />
                    <Stack direction="row" flexWrap="wrap" sx={{ gap: 1 }}>
                      {[
                        ...stats.followUp.neverLoggedIn.users,
                        ...stats.followUp.dormant30Days.users,
                      ]
                        .slice(0, 12)
                        .map((u) => (
                          <Chip
                            key={u.id}
                            size="small"
                            label={`${u.name} · ${u.roleCode}${u.department ? " · " + u.department : ""}`}
                            sx={{ bgcolor: '#f8fafc', color: '#475569', fontSize: 12 }}
                          />
                        ))}
                    </Stack>
                  </Box>
                )}
              </Box>
            );
          })()}

        {/* ── Main Grid ── */}
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', md: '300px 1fr' },
            gap: 3,
            alignItems: 'start',
          }}
        >
          {/* ── Online Now Panel ── */}
          <Box
            sx={{
              bgcolor: '#fff',
              border: '1px solid #e5e7ed',
              borderRadius: '16px',
              overflow: 'hidden',
            }}
          >
            {/* Panel header */}
            <Box sx={{ p: 2, borderBottom: '1px solid #f1f5f9', bgcolor: '#f8fafc' }}>
              <Stack direction="row" alignItems="center" spacing={1}>
                <Box
                  sx={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    bgcolor: '#22c55e',
                  }}
                />
                <Typography variant="subtitle2" sx={{ fontWeight: 800, color: '#1e293b' }}>
                  Online Now
                </Typography>
                <Chip
                  label={onlineUsers.length}
                  size="small"
                  sx={{
                    height: 20,
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    bgcolor: '#dcfce7',
                    color: '#16a34a',
                    ml: 'auto',
                  }}
                />
              </Stack>
              <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                รีเฟรชทุก 30 วินาที
              </Typography>
            </Box>

            {/* Online user list */}
            <Box sx={{ maxHeight: 480, overflowY: 'auto' }}>
              {loadingPresence && onlineUsers.length === 0 ? (
                <Box sx={{ p: 4, textAlign: 'center' }}>
                  <CircularProgress size={24} sx={{ color: '#FF7A1A' }} />
                </Box>
              ) : onlineUsers.length === 0 ? (
                <Box sx={{ p: 4, textAlign: 'center' }}>
                  <Typography variant="body2" sx={{ color: '#94a3b8', fontStyle: 'italic' }}>
                    ไม่มีผู้ใช้งานออนไลน์
                  </Typography>
                </Box>
              ) : (
                onlineUsers.map((u, idx) => (
                  <React.Fragment key={u.userId}>
                    {idx > 0 && <Divider sx={{ borderColor: '#f1f5f9' }} />}
                    <Box sx={{ p: 2, display: 'flex', gap: 1.5, alignItems: 'center' }}>
                      <Avatar
                        sx={{
                          width: 36,
                          height: 36,
                          bgcolor: getRoleColor(u.roleCode),
                          fontSize: '0.85rem',
                          fontWeight: 700,
                          flexShrink: 0,
                        }}
                      >
                        {getInitial(u.name)}
                      </Avatar>
                      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                        <Typography
                          variant="body2"
                          sx={{
                            fontWeight: 700,
                            color: '#1e293b',
                            fontSize: '0.85rem',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {u.name}
                        </Typography>
                        <Stack direction="row" spacing={0.5} alignItems="center" sx={{ mt: 0.25 }}>
                          <Chip
                            label={u.roleCode}
                            size="small"
                            sx={{
                              height: 18,
                              fontSize: '0.65rem',
                              fontWeight: 700,
                              bgcolor: getRoleColor(u.roleCode) + '20',
                              color: getRoleColor(u.roleCode),
                            }}
                          />
                          <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                            {u.department}
                          </Typography>
                        </Stack>
                        <Typography variant="caption" sx={{ color: '#64748b', display: 'block', mt: 0.25 }}>
                          เข้า {u.loginAt ? formatTime(u.loginAt) : '—'} น.
                        </Typography>
                      </Box>
                    </Box>
                  </React.Fragment>
                ))
              )}
            </Box>
          </Box>

          {/* ── Login History Panel ── */}
          <Box
            sx={{
              bgcolor: '#fff',
              border: '1px solid #e5e7ed',
              borderRadius: '16px',
              overflow: 'hidden',
            }}
          >
            {/* Panel header */}
            <Box
              sx={{
                p: 2,
                borderBottom: '1px solid #f1f5f9',
                bgcolor: '#f8fafc',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 1,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 800, color: '#1e293b' }}>
                Login History
              </Typography>

              {/* Date filter chips */}
              <Stack direction="row" spacing={0.75}>
                {(['today', '7d', '30d', 'all'] as DateFilter[]).map((f) => (
                  <Chip
                    key={f}
                    label={f === 'today' ? 'วันนี้' : f === '7d' ? '7 วัน' : f === '30d' ? '30 วัน' : 'ทั้งหมด'}
                    size="small"
                    onClick={() => setDateFilter(f)}
                    sx={{
                      height: 26,
                      fontSize: '0.72rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      bgcolor: dateFilter === f ? '#FF7A1A' : '#f1f5f9',
                      color: dateFilter === f ? '#fff' : '#64748b',
                      '&:hover': {
                        bgcolor: dateFilter === f ? '#e06b20' : '#e5e7ed',
                      },
                    }}
                  />
                ))}
              </Stack>
            </Box>

            {/* Log list */}
            <Box sx={{ maxHeight: 540, overflowY: 'auto' }}>
              {loadingLogs && logs.length === 0 ? (
                <Box sx={{ p: 4, textAlign: 'center' }}>
                  <CircularProgress size={24} sx={{ color: '#FF7A1A' }} />
                </Box>
              ) : filteredLogs.length === 0 ? (
                <Box sx={{ p: 4, textAlign: 'center' }}>
                  <Typography variant="body2" sx={{ color: '#94a3b8', fontStyle: 'italic' }}>
                    ไม่มีข้อมูลในช่วงเวลานี้
                  </Typography>
                </Box>
              ) : (
                filteredLogs.map((log, idx) => (
                  <React.Fragment key={log.id}>
                    {idx > 0 && <Divider sx={{ borderColor: '#f1f5f9' }} />}
                    <Box
                      sx={{
                        px: 2,
                        py: 1.25,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1.5,
                        '&:hover': { bgcolor: '#f8fafc' },
                      }}
                    >
                      {/* Action icon */}
                      <Box
                        sx={{
                          width: 32,
                          height: 32,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          bgcolor: log.action === 'login' ? '#dcfce7' : '#fee2e2',
                          flexShrink: 0,
                        }}
                      >
                        {log.action === 'login' ? (
                          <LoginIcon sx={{ fontSize: 16, color: '#16a34a' }} />
                        ) : (
                          <LogoutIcon sx={{ fontSize: 16, color: '#dc2626' }} />
                        )}
                      </Box>

                      {/* User info */}
                      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                        <Stack direction="row" alignItems="center" spacing={0.75}>
                          <Typography
                            variant="body2"
                            sx={{
                              fontWeight: 700,
                              color: '#1e293b',
                              fontSize: '0.82rem',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              maxWidth: 160,
                            }}
                          >
                            {log.userName}
                          </Typography>
                          <Chip
                            label={log.roleCode}
                            size="small"
                            sx={{
                              height: 18,
                              fontSize: '0.62rem',
                              fontWeight: 700,
                              bgcolor: getRoleColor(log.roleCode) + '20',
                              color: getRoleColor(log.roleCode),
                              flexShrink: 0,
                            }}
                          />
                        </Stack>
                        <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                          {log.department}
                        </Typography>
                      </Box>

                      {/* Action label + time */}
                      <Box sx={{ textAlign: 'right', flexShrink: 0 }}>
                        <Typography
                          variant="caption"
                          sx={{
                            fontWeight: 700,
                            color: log.action === 'login' ? '#16a34a' : '#dc2626',
                            display: 'block',
                          }}
                        >
                          {log.action === 'login' ? 'เข้าสู่ระบบ' : 'ออกจากระบบ'}
                        </Typography>
                        <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                          {log.timestamp ? formatDateTime(log.timestamp) : '—'}
                        </Typography>
                      </Box>
                    </Box>
                  </React.Fragment>
                ))
              )}
            </Box>
          </Box>
        </Box>
      </Layout>
    </ProtectedRoute>
  );
}
