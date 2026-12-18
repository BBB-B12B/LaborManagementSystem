import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Typography,
  IconButton,
  Button,
  Stack,
  Menu,
  MenuItem,
  Badge,
  Tooltip,
  Grid,
  Divider,
  LinearProgress,
  CircularProgress,
  Avatar,
} from '@mui/material';
import {
  Close as CloseIcon,
  LockOpen as LockOpenIcon,
  Lock as LockIcon,
  Info as InfoIcon,
  EventBusy as EventBusyIcon,
  AssignmentTurnedIn as AssignmentTurnedInIcon,
  CheckCircle as CheckCircleIcon,
  Cancel as CancelIcon,
  PhotoCamera as PhotoCameraIcon,
  Sync as SyncIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  NotificationsActive as NotificationsActiveIcon,
} from '@mui/icons-material';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns';
import { DateCalendar } from '@mui/x-date-pickers/DateCalendar';
import { PickersDay, PickersDayProps } from '@mui/x-date-pickers/PickersDay';
import { format, isBefore, subDays, startOfDay, isSameDay } from 'date-fns';
import { th } from 'date-fns/locale';
import { dailyReportService } from '@/services/dailyReportService';
import { taskService, type Task } from '@/services/taskService';
import { useSnackbar } from 'notistack';
import { useAuthStore } from '@/store/authStore';
import { useConfirmDialog } from '@/components/common/ConfirmDialog';
import { useQueryClient } from '@tanstack/react-query';
import TaskRejectModal from './TaskRejectModal';

interface TaskDailyReportModalProps {
  open: boolean;
  onClose: () => void;
  task: Task | null;
  onTaskUpdated?: () => void;
  initialDate?: Date | null;
}

interface DailySummary {
  hasSiteReport: boolean;
  hasSupportReport: boolean;
  progressAdded: number;
  totalProgress: number;
  pastProgress: number;
  siteWorkerCount: number;
  siteFmSelfPerformed: boolean;
  supportWorkerCount: number;
  siteTotalHours: number;
  supportTotalHours: number;
  siteRegularHours: number;
  supportRegularHours: number;
  siteOtMorning: number;
  supportOtMorning: number;
  siteOtNoon: number;
  supportOtNoon: number;
  siteOtEvening: number;
  supportOtEvening: number;
  sitePhotos: string[];
  laborPhotos: string[];
  siteReportStatus?: string;
}

const today = startOfDay(new Date());
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

const getImageUrl = (url: string) => {
  if (url && url.startsWith('/uploads')) {
    return `${API_URL}${url}`;
  }
  return url;
};

const parseSafeDate = (val: any): Date | null => {
  if (!val) return null;
  let d: Date;
  if (typeof val === 'object' && ('_seconds' in val || 'seconds' in val)) {
    const secs = val._seconds || val.seconds;
    d = new Date(secs * 1000);
  } else {
    d = new Date(val);
  }
  return isNaN(d.getTime()) ? null : d;
};

/**
 * The daily summary is styled from the brand palette, not from generic slate: the dark head
 * is the same Deep Indigo -> Dark Navy gradient the sidebar uses, so the dialog reads as part
 * of the app rather than a window floating over it. Green stays the colour of progress by the
 * user's call - orange is the brand accent, but people here read green as "done".
 */
const SUMMARY = {
  navyFrom: '#2A2F55',
  navyTo: '#0F1226',
  ink: '#0F1226',
  rule: '#E8EBF2',
  label: '#0F1226',
  body: '#0F1226',
  unit: '#0F1226',
  muted: '#0F1226',
  green: '#22C55E',
  greenBright: '#4ADE80',
};

/**
 * One number with its unit, so every figure in the daily summary is set the same way.
 */
function MetricValue({
  value,
  unit,
  small,
}: {
  value: number | string;
  unit: string;
  small?: boolean;
}) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'baseline' }}>
      <Typography
        component="span"
        sx={{
          fontSize: small ? 20 : 25,
          fontWeight: 700,
          color: SUMMARY.ink,
          lineHeight: 1.1,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
      </Typography>
      <Typography component="span" sx={{ fontSize: 13, color: SUMMARY.unit, ml: 0.625 }}>
        {unit}
      </Typography>
    </Box>
  );
}

/**
 * One line per shift that actually has hours. Shifts with nothing recorded fold into a
 * single muted line instead of three rows reading "-": an empty row used to take as much
 * space as a real one, which is what made a quiet day look like a broken screen.
 */
function HoursRows({
  regular,
  otMorning,
  otNoon,
  otEvening,
}: {
  regular: number;
  otMorning: number;
  otNoon: number;
  otEvening: number;
}) {
  const rows = [
    { label: 'เวลาปกติ', value: Number(regular) || 0 },
    { label: 'OT เช้า', value: Number(otMorning) || 0 },
    { label: 'OT เที่ยง', value: Number(otNoon) || 0 },
    { label: 'OT เย็น', value: Number(otEvening) || 0 },
  ];
  const filled = rows.filter((r) => r.value > 0);
  const empty = rows.filter((r) => r.value <= 0);

  if (filled.length === 0) {
    // Listing four empty shifts says nothing; one quiet sentence says the same thing.
    return (
      <Typography sx={{ fontSize: 13.5, color: SUMMARY.muted }}>ยังไม่มีการบันทึกชั่วโมงทำงาน</Typography>
    );
  }

  return (
    <>
      {filled.map((r) => (
        <Stack key={r.label} direction="row" justifyContent="space-between" sx={{ py: 0.625 }}>
          <Typography sx={{ fontSize: 13.5, color: SUMMARY.body }}>{r.label}</Typography>
          <Typography
            sx={{ fontSize: 13.5, fontWeight: 600, color: SUMMARY.ink, fontVariantNumeric: 'tabular-nums' }}
          >
            {r.value} ชม.
          </Typography>
        </Stack>
      ))}
      {empty.length > 0 && (
        <Stack direction="row" justifyContent="space-between" sx={{ py: 0.625 }}>
          <Typography sx={{ fontSize: 13.5, color: SUMMARY.muted }}>
            {empty.map((r) => r.label).join(' · ')}
          </Typography>
          <Typography sx={{ fontSize: 13.5, color: SUMMARY.muted }}>ไม่มี</Typography>
        </Stack>
      )}
    </>
  );
}

export default function TaskDailyReportModal({ open, onClose, task, onTaskUpdated, initialDate }: TaskDailyReportModalProps) {
  const { enqueueSnackbar } = useSnackbar();
  const { user } = useAuthStore();

  const resolvedTaskId = useMemo(() => {
    if (!task) return '';
    return task.id;
  }, [task]);
  
  const [selectedDate, setSelectedDate] = useState<Date | null>(today);

  useEffect(() => {
    if (open) {
      if (initialDate) {
        setSelectedDate(startOfDay(initialDate));
      } else {
        setSelectedDate(today);
      }
    }
  }, [open, initialDate]);
  const [unlockAnchorEl, setUnlockAnchorEl] = useState<null | HTMLElement>(null);
  const [loading, setLoading] = useState(false);
  const [reportData, setReportData] = useState<Record<string, DailySummary>>({});
  const [reportDates, setReportDates] = useState<string[]>([]);
  const [allAvailableDates, setAllAvailableDates] = useState<string[]>([]);
  const [actionLoading, setActionLoading] = useState(false);
  const [previewImages, setPreviewImages] = useState<string[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number>(0);
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);


  const isActingAsSupport = useMemo(() => {
    if (!task || !user) return false;
    if (!task.isSupportRequest) return false;

    // 1. Explicit assignee check
    const uEmpId = String(user.employeeId || user.id || '').toLowerCase().trim();
    const uId = String(user.id || '').toLowerCase().trim();
    const isSupportAssignee = task.supportAssignees?.some((a: any) => {
      const aEmpId = String(a.employeeId || a.id || '').toLowerCase().trim();
      return aEmpId === uEmpId || aEmpId === uId;
    });
    if (isSupportAssignee) return true;

    // 2. Cross-project + Support Request check
    const isViewingCrossProject = user.projectLocationIds ? !user.projectLocationIds.includes(task.projectId) : false;
    return isViewingCrossProject;
  }, [task, user]);

  const { confirm, ConfirmDialog } = useConfirmDialog();
  const queryClient = useQueryClient();

  // Roles that can approve/grant unlock requests (matches backend checkApproveAccess in tasks.routes.ts).
  const UNLOCK_APPROVER_ROLES = ['LD', 'AM', 'OE', 'PE', 'PM', 'PD', 'MD'];
  const userRoleUpper = String(user?.roleCode || user?.roleId || '').toUpperCase();
  const canApproveUnlock = UNLOCK_APPROVER_ROLES.includes(userRoleUpper);
  const canApprove = canApproveUnlock;
  // Mirrors TaskService.submitDailyReport: AM may backdate past the 3-day window without
  // unlocking first, so those days must not be drawn as locked for an AM. The revision
  // boundary still applies to everyone, AM included.
  const canBackdateWithoutUnlock = userRoleUpper === 'AM';

  const fetchReports = useCallback(async (forceRefresh = false) => {
    if (!resolvedTaskId || !open) return;
    setLoading(true);
    try {
      const isSupportTask = task?.isSupportRequest && task?.isPickedUpBySupport;

      // Always fetch both if it's a support task
      let siteReports: any[] = [];
      let supportReports: any[] = [];

      if (isSupportTask) {
        const [siteRes, supportRes] = await Promise.all([
          dailyReportService.getAllTaskReports(resolvedTaskId, forceRefresh, false).catch(() => []),
          dailyReportService.getAllTaskReports(resolvedTaskId, forceRefresh, true).catch(() => [])
        ]);
        siteReports = siteRes;
        supportReports = supportRes;
      } else {
        siteReports = await dailyReportService.getAllTaskReports(resolvedTaskId, forceRefresh, false).catch(() => []);
      }

      // T-051: scope reports to the CURRENT revision only. getAllTaskReports returns EVERY
      // revision (each tagged _revisionId); without this filter a prior (rejected) revision's
      // reports — including its 100% — bleed onto this revision's calendar. currentRevision is
      // the authoritative field (rejectTask always bumps it); revisionId is a stale fallback.
      const siteRevId = (task?.currentRevision || task?.revisionId || 'rev00').replace('help', 'rev');
      const supportRevId = siteRevId.replace('rev', 'help');
      siteReports = siteReports.filter((r: any) => ((r._revisionId || r.revisionId) ?? 'rev00') === siteRevId);
      supportReports = supportReports.filter((r: any) => ((r._revisionId || r.revisionId) ?? 'help00') === supportRevId);

      // The reports to determine the current user's calendar dots
      const currentUserReports = isActingAsSupport ? supportReports : siteReports;
      const currentUserDates: string[] = [];
      const availableDatesSet = new Set<string>();

      // Build a unified map of dates
      const combinedReportsMap = new Map<string, { site: any, support: any }>();

      const addToMap = (report: any, type: 'site' | 'support') => {
        if (!report.reportDate) return;
        let rDate: Date;
        if (typeof report.reportDate === 'object' && ('_seconds' in report.reportDate || 'seconds' in report.reportDate)) {
          rDate = new Date((report.reportDate._seconds || report.reportDate.seconds) * 1000);
        } else {
          rDate = new Date(report.reportDate);
        }
        const dateStr = format(rDate, 'yyyy-MM-dd');
        availableDatesSet.add(dateStr);
        if (!combinedReportsMap.has(dateStr)) {
          combinedReportsMap.set(dateStr, { site: null, support: null });
        }
        combinedReportsMap.get(dateStr)![type] = report;
      };

      siteReports.forEach(r => addToMap(r, 'site'));
      supportReports.forEach(r => addToMap(r, 'support'));

      currentUserReports.forEach((report: any) => {
        if (!report.reportDate) return;
        let rDate: Date;
        if (typeof report.reportDate === 'object' && ('_seconds' in report.reportDate || 'seconds' in report.reportDate)) {
          rDate = new Date((report.reportDate._seconds || report.reportDate.seconds) * 1000);
        } else {
          rDate = new Date(report.reportDate);
        }
        currentUserDates.push(format(rDate, 'yyyy-MM-dd'));
      });

      const newData: Record<string, DailySummary> = {};
      
      const parseHours = (timeStr?: string, isRegular: boolean = false): number => {
        if (!timeStr) return 0;
        const [start, end] = timeStr.split(' - ');
        if (!start || !end) return 0;
        const [sh, sm] = start.split(':').map(Number);
        const [eh, em] = end.split(':').map(Number);
        let hours = (eh + em / 60) - (sh + sm / 60);
        if (hours < 0) hours += 24;
        if (isRegular && hours >= 5) hours -= 1; // ลบพักเที่ยง
        return hours;
      };

      const calculateLaborStats = (report: any) => {
        let count = 0;
        let reg = 0;
        let otM = 0;
        let otN = 0;
        let otE = 0;
        if (report && report.labor && Array.isArray(report.labor)) {
          count = report.labor.length;
          report.labor.forEach((l: any) => {
            if (l.shifts?.normal) reg += parseHours(l.shiftTimes?.day, true);
            if (l.shifts?.otMorning) otM += parseHours(l.shiftTimes?.otMorning);
            if (l.shifts?.otNoon) otN += parseHours(l.shiftTimes?.otNoon);
            if (l.shifts?.otEvening) otE += parseHours(l.shiftTimes?.otEvening);
          });
        }
        return { count, reg, otM, otN, otE, total: reg + otM + otN + otE };
      };

      // Sort dates chronologically to calculate progress added correctly
      const sortedDates = Array.from(availableDatesSet).sort();
      let previousProgress = 0;
      let runningProgress = 0;

      sortedDates.forEach(dateStr => {
        const entry = combinedReportsMap.get(dateStr)!;
        const siteStats = calculateLaborStats(entry.site);
        const supportStats = calculateLaborStats(entry.support);

        if (entry.site && entry.site.progress !== undefined) {
          runningProgress = entry.site.progress;
        }

        const progressAdded = Math.max(0, runningProgress - previousProgress);

        newData[dateStr] = {
          hasSiteReport: !!entry.site,
          hasSupportReport: !!entry.support,
          progressAdded,
          totalProgress: runningProgress,
          pastProgress: previousProgress,
          siteWorkerCount: siteStats.count,
          siteFmSelfPerformed: !!entry.site?.fmSelfPerformed,
          supportWorkerCount: supportStats.count,
          siteTotalHours: siteStats.total,
          supportTotalHours: supportStats.total,
          siteRegularHours: siteStats.reg,
          supportRegularHours: supportStats.reg,
          siteOtMorning: siteStats.otM,
          supportOtMorning: supportStats.otM,
          siteOtNoon: siteStats.otN,
          supportOtNoon: supportStats.otN,
          siteOtEvening: siteStats.otE,
          supportOtEvening: supportStats.otE,
          sitePhotos: entry.site?.photos?.site || [],
          laborPhotos: entry.site?.photos?.labor || [],
          siteReportStatus: entry.site?.status,
        };
        
        if (entry.site && entry.site.progress !== undefined) {
          previousProgress = runningProgress;
        }
      });

      setReportData(newData);
      setReportDates(currentUserDates);
      setAllAvailableDates(Array.from(availableDatesSet));
      if (forceRefresh) enqueueSnackbar('อัปเดตข้อมูลล่าสุดแล้ว', { variant: 'success' });
    } catch (error) {
      console.error('Failed to fetch daily reports:', error);
      enqueueSnackbar('โหลดข้อมูลล้มเหลว', { variant: 'error' });
    } finally {
      setLoading(false);
    }
  }, [resolvedTaskId, open, enqueueSnackbar]);

  useEffect(() => {
    fetchReports(false);
    const handleSync = () => fetchReports(true);
    window.addEventListener('globalSync', handleSync);
    return () => window.removeEventListener('globalSync', handleSync);
  }, [fetchReports]);

  const handleUnlockClick = (event: React.MouseEvent<HTMLElement>) => setUnlockAnchorEl(event.currentTarget);
  const handleUnlockClose = () => setUnlockAnchorEl(null);
  const handleUnlock = async (days: number) => {
    handleUnlockClose();
    if (!task || !selectedDate) return;
    
    const dateStr = format(selectedDate, 'yyyy-MM-dd');
    const isConfirmed = await confirm({
      title: 'ยืนยันการปลดล็อคสิทธิ์',
      message: `คุณต้องการขยายเวลาให้ผู้คุมงานลงรายงานย้อนหลังสำหรับวันที่ ${format(selectedDate, 'dd/MM/yyyy')} เป็นเวลา ${days} วัน ใช่หรือไม่?`,
      confirmText: 'ยืนยัน',
      cancelText: 'ยกเลิก',
      severity: 'warning'
    });

    if (isConfirmed) {
      try {
        await taskService.unlockTaskReport(resolvedTaskId, dateStr, days, isActingAsSupport, {
          projectId: task.projectId,
          projectName: task.projectName,
          workOrderId: task.workOrderId,
          workOrderName: task.workOrderName,
          categoryId: task.categoryId,
          categoryName: task.categoryName,
          taskId: task.taskId,
          taskName: task.taskName,
          subtaskName: task.subtaskName,
        });
        enqueueSnackbar('ปลดล็อคสิทธิ์เรียบร้อยแล้ว', { variant: 'success' });
        
        const unlockedDatesField = isActingAsSupport ? 'supportUnlockedDates' : 'unlockedDates';
        const requestsField = isActingAsSupport ? 'supportUnlockRequests' : 'unlockRequests';

        if (!task[unlockedDatesField]) task[unlockedDatesField] = {};
        const until = new Date();
        until.setDate(until.getDate() + days);
        task[unlockedDatesField][dateStr] = { unlockedUntil: until, unlockedBy: user?.id || '' };
        
        if (task[requestsField] && task[requestsField][dateStr]) {
          delete task[requestsField][dateStr];
        }

        if (onTaskUpdated) {
          onTaskUpdated();
        }
        
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
      } catch (error: any) {
        enqueueSnackbar(error.message || 'ไม่สามารถปลดล็อคได้', { variant: 'error' });
      }
    }
  };

  const handleApprove = async () => {
    if (!task) return;
    try {
      setActionLoading(true);
      await taskService.approveTask(resolvedTaskId);
      enqueueSnackbar('อนุมัติงานเรียบร้อยแล้ว (Task Completed)', { variant: 'success' });
      if (onTaskUpdated) onTaskUpdated();
      onClose();
    } catch (error: any) {
      enqueueSnackbar(error.message || 'Failed to approve task', { variant: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleReject = () => {
    setIsRejectModalOpen(true);
  };

  const closedWageDate = startOfDay(subDays(today, 6));

  const boundaryDate = useMemo(() => {
    if (!task) return null;

    if (isActingAsSupport && task.supportCreatedAt) {
      const d = parseSafeDate(task.supportCreatedAt);
      if (d) {
        d.setHours(0, 0, 0, 0);
        return d;
      }
    }
    if (
      !isActingAsSupport &&
      task.revisionCreatedAt &&
      task.revisionId &&
      task.revisionId !== 'rev00'
    ) {
      const d = parseSafeDate(task.revisionCreatedAt);
      if (d) {
        d.setHours(0, 0, 0, 0);
        return d;
      }
    }
    return null;
  }, [task, isActingAsSupport]);

  const earliestReportDateStr = useMemo(() => {
    if (!reportDates || reportDates.length === 0) return null;
    const sorted = [...reportDates].sort();
    return sorted[0];
  }, [reportDates]);

  const effectiveBoundaryDate = useMemo(() => {
    const dates: Date[] = [];

    if (isActingAsSupport && task?.supportCreatedAt) {
      const sd = parseSafeDate(task.supportCreatedAt);
      if (sd) dates.push(sd);
    } else if (!isActingAsSupport && task?.revisionCreatedAt && task?.revisionId && task.revisionId !== 'rev00') {
      const rd = parseSafeDate(task.revisionCreatedAt);
      if (rd) dates.push(rd);
    } else {
      // rev00 non-support task: allow 30 days back so users can backdate before creation
      dates.push(subDays(new Date(), 30));
    }

    if (earliestReportDateStr) {
      dates.push(new Date(earliestReportDateStr));
    }

    const minTimestamp = Math.min(...dates.map((d) => d.getTime()));
    const d = new Date(minTimestamp);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [task, isActingAsSupport, boundaryDate, earliestReportDateStr]);

  const completionDateStr = useMemo(() => {
    const reportsToSearch = Object.entries(reportData).map(([dateStr, summary]) => ({
      dateStr,
      progress: summary.totalProgress,
    }));

    if (reportsToSearch.length === 0 || !task) return null;

    const completedReports = reportsToSearch.filter((r) => r.progress >= 100);
    if (completedReports.length === 0) return null;

    const dates = completedReports.map((r) => r.dateStr);
    dates.sort();
    return dates[dates.length - 1];
  }, [task, reportData]);

  const isSelectedDateLocked = useMemo(() => {
    if (!selectedDate) return false;
    const dateStr = format(selectedDate, 'yyyy-MM-dd');
    const isOld = isBefore(selectedDate, subDays(today, 3));
    const hasReport = reportDates.includes(dateStr);
    return isOld && !hasReport;
  }, [selectedDate, reportDates]);

  const isWagePeriodClosed = useMemo(() => {
    if (!selectedDate) return false;
    return selectedDate <= closedWageDate;
  }, [selectedDate]);

  const selectedDateStr = selectedDate ? format(selectedDate, 'yyyy-MM-dd') : '';
  const selectedSummary = reportData[selectedDateStr] || null;

  const currentUnlockedUntil = useMemo(() => {
    if (!task || !selectedDateStr) return null;
    const unlockedDatesField = isActingAsSupport ? 'supportUnlockedDates' : 'unlockedDates';
    const unlockedDates = task[unlockedDatesField];
    if (!unlockedDates) return null;
    const data = unlockedDates[selectedDateStr];
    if (!data || !data.unlockedUntil) return null;
    return new Date(data.unlockedUntil);
  }, [task, selectedDateStr, isActingAsSupport]);

  const isUnlocked = useMemo(() => {
    if (!currentUnlockedUntil) return false;
    return isBefore(new Date(), currentUnlockedUntil);
  }, [currentUnlockedUntil]);

  // Pending unlock requests from FM (dates awaiting supervisor approval)
  const pendingUnlockDates = useMemo(() => {
    if (!task) return [];
    const requestsField = isActingAsSupport ? 'supportUnlockRequests' : 'unlockRequests';
    const requests = task[requestsField] || {};
    // Return sorted list of dates that have requests but NOT yet been unlocked
    const unlockedDatesField = isActingAsSupport ? 'supportUnlockedDates' : 'unlockedDates';
    const unlockedDates = task[unlockedDatesField] || {};
    return Object.keys(requests)
      .filter(dateStr => {
        // Only include dates that are still pending (not yet unlocked or unlock expired)
        const unlockData = unlockedDates[dateStr];
        if (!unlockData) return true;
        return !isBefore(new Date(), new Date(unlockData.unlockedUntil));
      })
      .sort();
  }, [task, isActingAsSupport]);

  const handleJumpToFirstUnlockRequest = () => {
    if (pendingUnlockDates.length > 0) {
      const firstDate = new Date(pendingUnlockDates[0] + 'T00:00:00');
      setSelectedDate(firstDate);
    }
  };

  // Latest site report status — used to gate approve/reject buttons (draft = not ready)
  // 'draft' if ANY date still has a draft report — all dates must be submitted before approve
  const latestSiteReportStatus = useMemo(() => {
    if (!reportDates.length) return undefined;
    const hasDraft = reportDates.some(d => reportData[d]?.siteReportStatus === 'draft');
    if (hasDraft) return 'draft';
    const lastDate = [...reportDates].sort().pop()!;
    return reportData[lastDate]?.siteReportStatus;
  }, [reportDates, reportData]);

  const handleUnapprove = async () => {
    if (!task) return;
    try {
      setActionLoading(true);
      await taskService.unapproveTask(resolvedTaskId);
      enqueueSnackbar('ยกเลิก Approve เรียบร้อยแล้ว งานกลับเป็น "รอตรวจสอบ"', { variant: 'success' });
      if (onTaskUpdated) onTaskUpdated();
      onClose();
    } catch (error: any) {
      enqueueSnackbar(error.message || 'ไม่สามารถยกเลิก Approve ได้', { variant: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

  const CustomPickersDay = (props: PickersDayProps) => {
    const { day, outsideCurrentMonth, ...other } = props;
    const dateStr = format(day, 'yyyy-MM-dd');
    const hasReport = reportDates.includes(dateStr);

    const unlockedDatesField = isActingAsSupport ? 'supportUnlockedDates' : 'unlockedDates';
    const unlockedDates = task?.[unlockedDatesField];
    const unlockData = unlockedDates?.[dateStr];
    const isExplicitlyUnlocked = !!(unlockData && isBefore(new Date(), new Date(unlockData.unlockedUntil)));

    // 1. Boundary Lock: Hide dots for dates before task creation / revision boundary
    if (effectiveBoundaryDate && !hasReport && !isExplicitlyUnlocked) {
      const boundDateStr = format(effectiveBoundaryDate, 'yyyy-MM-dd');
      if (dateStr < boundDateStr) {
        return <PickersDay {...other} outsideCurrentMonth={outsideCurrentMonth} day={day} />;
      }
    }

    // 2. Completion Lock: Hide dots for dates after task completion
    if (completionDateStr && !hasReport) {
      if (dateStr > completionDateStr) {
        return <PickersDay {...other} outsideCurrentMonth={outsideCurrentMonth} day={day} />;
      }
    }

    const requestsField = isActingAsSupport ? 'supportUnlockRequests' : 'unlockRequests';
    const isRequested = !!(task?.[requestsField] && task[requestsField][dateStr]);
    const isPast = isBefore(day, today) && !isSameDay(day, today);
    
    const boundDateStr = effectiveBoundaryDate ? format(effectiveBoundaryDate, 'yyyy-MM-dd') : '';
    const isBeforeBound = !!(boundDateStr && dateStr < boundDateStr);

    const isLocked = (isPast && isBefore(day, subDays(today, 3)) && !isExplicitlyUnlocked && !canBackdateWithoutUnlock) || (isBeforeBound && !isExplicitlyUnlocked);
    const isMissingReport = (isPast || isBeforeBound) && !hasReport && !outsideCurrentMonth;

    let badgeColor = undefined;
    // Purple dot = FM has sent an unlock request (always shown regardless of report status)
    if (isRequested) {
      badgeColor = '#a855f7';
    } else if (isMissingReport) {
      badgeColor = isLocked ? 'error.main' : 'warning.main';
    }

    const summary = reportData[dateStr];
    const progress = summary ? (summary.totalProgress ?? 0) : 0;
    const isCompleted = progress === 100 || task?.status === 'completed';

    return (
      <Box sx={{ position: 'relative', display: 'inline-flex' }} key={props.day.toString()}>
        <PickersDay
          {...other}
          outsideCurrentMonth={outsideCurrentMonth}
          day={day}
          sx={{
            ...(hasReport && !outsideCurrentMonth && {
              fontWeight: 'bold',
              '&:not(.Mui-selected)': {
                ...(isCompleted ? {
                  backgroundColor: 'rgba(5, 150, 105, 0.15) !important',
                  color: '#059669 !important',
                  '&:hover': {
                    backgroundColor: 'rgba(5, 150, 105, 0.25) !important',
                  },
                } : {
                  backgroundColor: 'rgba(217, 119, 6, 0.15) !important',
                  color: '#d97706 !important',
                  '&:hover': {
                    backgroundColor: 'rgba(217, 119, 6, 0.25) !important',
                  },
                }),
              },
            }),
          }}
        />
        {badgeColor && (
          <Box
            sx={{
              position: 'absolute',
              bottom: 4,
              left: '50%',
              transform: 'translateX(-50%)',
              width: 6,
              height: 6,
              bgcolor: badgeColor,
              borderRadius: '50%',
              pointerEvents: 'none',
            }}
          />
        )}
      </Box>
    );
  };

  return (
    <Dialog 
      open={open} 
      onClose={onClose} 
      maxWidth="lg" 
      fullWidth 
      PaperProps={{ sx: { borderRadius: 4, minHeight: 600 } }}
    >
      <DialogTitle sx={{ pb: 1, pt: { xs: 2, md: 3 }, px: { xs: 2, md: 3 }, borderBottom: '1px solid #eef0f4', position: 'relative', pr: { xs: 6, md: 7 } }}>
        {/* Mobile: column layout — title on top, actions on bottom */}
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          justifyContent="space-between"
          alignItems={{ xs: 'stretch', md: 'center' }}
          gap={{ xs: 1, md: 0 }}
        >
          {/* Left: Title block */}
          <Box sx={{ minWidth: 0, flex: 1, pr: { xs: 0, md: 1 } }}>
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
                fontWeight: 700,
                fontSize: { xs: '0.68rem', md: '0.75rem' },
                letterSpacing: 0.2,
                display: 'block',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {task?.projectName} - {task?.categoryName}
            </Typography>
            <Typography
              sx={{
                fontWeight: 800,
                color: '#1c1e2b',
                fontSize: { xs: '0.82rem', md: '1rem' },
                lineHeight: 1.4,
                wordBreak: 'break-word',
                mt: 0.25,
              }}
            >
              <Box component="span" sx={{ color: '#FF7A1A', fontFamily: 'monospace', fontSize: { xs: '0.75rem', md: '0.875rem' } }}>
                {task?.taskId}
                {task?.revisionId && task.revisionId !== 'rev00' && (
                  <Box component="span" sx={{ color: '#ef4444' }}>
                    -{task.revisionId}
                  </Box>
                )}
              </Box>
              {' · '}
              {isActingAsSupport && task?.supportTaskName
                ? task.supportTaskName
                : (task?.subtaskName ? `${task.taskName} > ${task.subtaskName}` : task?.taskName)}
            </Typography>

            {task?.description && (
              <Typography
                variant="caption"
                sx={{
                  display: 'block',
                  color: 'text.secondary',
                  fontSize: { xs: '0.7rem', md: '0.75rem' },
                  mt: 0.25,
                  lineHeight: 1.5,
                  wordBreak: 'break-word',
                }}
              >
                {task.description}
              </Typography>
            )}
          </Box>

          {/* Right: Action row — wraps naturally on mobile */}
          <Stack
            direction="row"
            spacing={1}
            alignItems="center"
            flexWrap="wrap"
            gap={0.75}
            justifyContent={{ xs: 'flex-start', md: 'flex-end' }}
          >
            {/* Assignee chip */}
            <Box sx={{ display: 'flex', alignItems: 'center', bgcolor: '#f1f5f9', px: 1.25, py: 0.4, borderRadius: '99px', flexShrink: 0 }}>
              <Avatar sx={{ width: 20, height: 20, bgcolor: '#334155', fontSize: 10, fontWeight: 700, mr: 0.75 }}>
                {isActingAsSupport
                  ? (task?.supportAssignees?.[0]?.name ? task.supportAssignees[0].name.substring(0, 2) : 'NA')
                  : (task?.assignees?.[0]?.name ? task.assignees[0].name.substring(0, 2) : 'NA')}
              </Avatar>
              <Typography variant="caption" sx={{ fontWeight: 600, color: '#334155', fontSize: '0.7rem' }}>
                {isActingAsSupport
                  ? (task?.supportAssignees?.[0]?.name || 'ไม่ระบุ')
                  : (task?.assignees?.[0]?.name || 'ไม่ระบุ')}
              </Typography>
            </Box>

            {canApproveUnlock && pendingUnlockDates.length > 0 && (
              <Box
                onClick={handleJumpToFirstUnlockRequest}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  bgcolor: '#fef9c3',
                  color: '#92400e',
                  border: '1.5px solid #fde047',
                  px: 1.25,
                  py: 0.6,
                  borderRadius: 2,
                  cursor: 'pointer',
                  transition: 'all 0.15s',
                  '&:hover': { bgcolor: '#fef08a' },
                }}
              >
                <Badge badgeContent={pendingUnlockDates.length} color="warning" sx={{ '& .MuiBadge-badge': { fontWeight: 700 } }}>
                  <NotificationsActiveIcon sx={{ fontSize: 18 }} />
                </Badge>
                <Typography variant="caption" sx={{ fontWeight: 700, ml: 0.75, whiteSpace: 'nowrap', display: { xs: 'none', sm: 'block' } }}>
                  คำขอปลดล็อค {pendingUnlockDates.length} รายการ
                </Typography>
              </Box>
            )}

            {isActingAsSupport && task?.status === 'for-checking' && (
              <Box sx={{ bgcolor: '#fef3c7', color: '#d97706', px: 1.5, py: 0.6, borderRadius: 2, display: 'flex', alignItems: 'center', border: '1px solid #fde68a' }}>
                <InfoIcon sx={{ fontSize: 16, mr: 0.5 }} />
                <Typography variant="caption" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>รอตรวจสอบ</Typography>
              </Box>
            )}

            {task?.status === 'completed' && (
              <Box sx={{ bgcolor: '#dcfce7', color: '#166534', px: 1.5, py: 0.6, borderRadius: 2, display: 'flex', alignItems: 'center', border: '1px solid #bbf7d0', gap: 0.5 }}>
                <CheckCircleIcon sx={{ fontSize: 16 }} />
                <Typography variant="caption" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                  <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>อนุมัติแล้วเมื่อ: </Box>
                  {task.updatedAt && parseSafeDate(task.updatedAt) ? format(parseSafeDate(task.updatedAt)!, 'dd/MM/yy HH:mm', { locale: th }) : '-'}
                </Typography>
              </Box>
            )}

            {!isActingAsSupport && canApprove && task?.dailyProgress === 100 && task?.status !== 'completed' && !loading && latestSiteReportStatus === 'draft' && (
              <Box sx={{ bgcolor: '#fef9c3', color: '#854d0e', px: 1.5, py: 0.6, borderRadius: 2, display: 'flex', alignItems: 'center', border: '1px solid #fde047', gap: 0.5 }}>
                <Typography variant="caption" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                  📋 รายงานยังเป็น Draft — รอ FM Submit
                </Typography>
              </Box>
            )}

            {!isActingAsSupport && canApprove && task?.dailyProgress === 100 && task?.status !== 'completed' && !loading && latestSiteReportStatus !== 'draft' && (
              <>
                <Button
                  variant="outlined"
                  color="error"
                  startIcon={<CancelIcon />}
                  onClick={handleReject}
                  disabled={actionLoading}
                  size="small"
                  sx={{ borderRadius: 2, fontWeight: 700, px: { xs: 1.5, md: 2 }, minWidth: 0 }}
                >
                  Reject
                </Button>
                <Tooltip title={pendingUnlockDates.length > 0 ? `มีคำขอปลดล็อค ${pendingUnlockDates.length} รายการ — กรุณาดำเนินการก่อน Approve` : ''} arrow>
                  <span>
                    <Button
                      variant="contained"
                      color="success"
                      startIcon={<CheckCircleIcon />}
                      onClick={handleApprove}
                      disabled={actionLoading || pendingUnlockDates.length > 0}
                      size="small"
                      sx={{ borderRadius: 2, fontWeight: 700, px: { xs: 1.5, md: 2 }, boxShadow: 'none', minWidth: 0 }}
                    >
                      Approve
                    </Button>
                  </span>
                </Tooltip>
              </>
            )}

            {canApproveUnlock && task?.status === 'completed' && task?.unapproveRequest && (
              <Button
                variant="outlined"
                color="warning"
                size="small"
                onClick={handleUnapprove}
                disabled={actionLoading}
                sx={{ borderRadius: 2, fontWeight: 700, px: { xs: 1.5, md: 2 }, minWidth: 0 }}
              >
                ยกเลิก Approve
              </Button>
            )}
          </Stack>
        </Stack>

        {/* Close button — fixed at top-right corner */}
        <IconButton
          onClick={onClose}
          size="small"
          sx={{
            position: 'absolute',
            top: { xs: 10, md: 14 },
            right: { xs: 10, md: 14 },
            bgcolor: '#f1f5f9',
            '&:hover': { bgcolor: '#e2e8f0' },
          }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ px: 3, pb: 4, pt: 3, overflowX: 'hidden' }}>
        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 400 }}>
            <CircularProgress />
          </Box>
        ) : (
          <Grid container rowSpacing={4} columnSpacing={{ md: 4 }} sx={{ mt: 1.5 }}>
            <Grid item xs={12} md={5}>
              <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <Box sx={{ mb: 3, display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: '32px' }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800, color: '#1e293b' }}>
                    Daily Report Log
                  </Typography>
                  {(() => {
                    if (!canApproveUnlock) return null;
                    const requestsField = isActingAsSupport ? 'supportUnlockRequests' : 'unlockRequests';
                    const hasRequest = task?.[requestsField] && task[requestsField][selectedDateStr];
                    return hasRequest ? (
                      <Button
                        variant={isUnlocked ? "outlined" : "contained"}
                        color={isUnlocked ? "primary" : "warning"}
                        size="small"
                        startIcon={isUnlocked ? <LockOpenIcon /> : <LockIcon />}
                        onClick={handleUnlockClick}
                        sx={{ borderRadius: '999px', textTransform: 'none', fontWeight: 700, boxShadow: 'none', px: 2 }}
                      >
                        {isUnlocked ? 'ขยายเวลา' : 'ปลดล็อคสิทธิ์'}
                      </Button>
                    ) : null;
                  })()}
                </Box>

                <Box sx={{ border: '1px solid #eef0f4', borderRadius: 4, p: 2, flexGrow: 1 }}>
                  <Menu
                    anchorEl={unlockAnchorEl}
                    open={Boolean(unlockAnchorEl)}
                    onClose={handleUnlockClose}
                    PaperProps={{ sx: { borderRadius: 2, mt: 1, boxShadow: '0 4px 20px rgba(0,0,0,0.1)' } }}
                  >
                    <MenuItem onClick={() => handleUnlock(1)}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>ปลดล็อค 1 วัน</Typography>
                    </MenuItem>
                    <MenuItem onClick={() => handleUnlock(3)}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>ปลดล็อค 3 วัน</Typography>
                    </MenuItem>
                  </Menu>

                  {isWagePeriodClosed && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, p: 1, bgcolor: 'error.50', borderRadius: 2, color: 'error.700' }}>
                      <InfoIcon fontSize="small" />
                      <Typography variant="caption" sx={{ fontWeight: 600 }}>
                        รอบค่าแรงปิดแล้ว ค่อยผูกสิทธิ์ภายหลัง
                      </Typography>
                    </Box>
                  )}

                  <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={th}>
                    <DateCalendar
                      value={selectedDate}
                      onChange={(newDate) => setSelectedDate(newDate)}
                      slots={{ day: CustomPickersDay }}
                      sx={{
                        width: '100%',
                        maxWidth: '320px',
                        mx: 'auto',
                        '& .MuiPickersDay-root': { fontWeight: 600 },
                        '& .MuiPickersDay-today': { borderColor: 'primary.main' },
                        '& .Mui-selected': { backgroundColor: 'primary.main', color: '#fff', '&:hover': { backgroundColor: 'primary.dark' } },
                      }}
                    />
                  </LocalizationProvider>

                  <Stack spacing={1.5} sx={{ mt: 3, px: 2 }}>
                    {/* Row 1: Reports Submitted (Background highlight) */}
                    <Stack direction="row" spacing={2} justifyContent="center" flexWrap="wrap" useFlexGap>
                      <Stack direction="row" alignItems="center" spacing={1}>
                        <Box sx={{ width: 14, height: 14, bgcolor: 'rgba(5, 150, 105, 0.15)', border: '1px solid #059669', borderRadius: 0.5 }} />
                        <Typography variant="caption" sx={{ color: '#475569', fontWeight: 600 }}>ส่งแล้ว (ครบ 100%)</Typography>
                      </Stack>
                      <Stack direction="row" alignItems="center" spacing={1}>
                        <Box sx={{ width: 14, height: 14, bgcolor: 'rgba(217, 119, 6, 0.15)', border: '1px solid #d97706', borderRadius: 0.5 }} />
                        <Typography variant="caption" sx={{ color: '#475569', fontWeight: 600 }}>ส่งแล้ว (กำลังทำ)</Typography>
                      </Stack>
                    </Stack>

                    {/* Row 2: Missing Reports (Bottom Status Dots) */}
                    <Stack direction="row" spacing={2} justifyContent="center" flexWrap="wrap" useFlexGap>
                      <Stack direction="row" alignItems="center" spacing={1}>
                        <Box sx={{ width: 8, height: 8, bgcolor: 'warning.main', borderRadius: '50%' }} />
                        <Typography variant="caption" sx={{ color: '#475569', fontWeight: 600 }}>ยังไม่ได้ลง (ส่งได้)</Typography>
                      </Stack>
                      <Stack direction="row" alignItems="center" spacing={1}>
                        <Box sx={{ width: 8, height: 8, bgcolor: 'error.main', borderRadius: '50%' }} />
                        <Typography variant="caption" sx={{ color: '#475569', fontWeight: 600 }}>ไม่มีข้อมูล (ล็อค)</Typography>
                      </Stack>
                      <Stack direction="row" alignItems="center" spacing={1}>
                        <Box sx={{ width: 8, height: 8, bgcolor: '#a855f7', borderRadius: '50%' }} />
                        <Typography variant="caption" sx={{ color: '#475569', fontWeight: 600 }}>ขอปลดล็อคลงย้อนหลัง</Typography>
                      </Stack>
                    </Stack>
                  </Stack>
                </Box>
              </Box>
            </Grid>

            <Grid item xs={12} md={7}>
              <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <Box sx={{ mb: 3, display: 'flex', alignItems: 'center', justifyContent: { xs: 'center', md: 'flex-start' }, height: '32px' }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 800, color: '#1e293b', textAlign: { xs: 'center', md: 'left' } }}>
                    สรุปข้อมูลวันที่{' '}
                    <Box component="span" sx={{ color: '#FF7A1A' }}>
                      {selectedDate ? format(selectedDate, 'dd/MM/yyyy', { locale: th }) : ''}
                    </Box>
                  </Typography>
                </Box>

                {selectedSummary ? (
                  <Stack spacing={3} sx={{ flexGrow: 1 }}>
                                        {/*
                      One surface, not five panels. The head carries the day's headline on the sidebar's own navy
                      gradient and everything else sits on white below it, so the eye lands on progress first
                      without reading a word. Depth comes from a soft shadow rather than a hard 1px outline.
                    */}
                    <Box
                      sx={{
                        borderRadius: '20px',
                        overflow: 'hidden',
                        bgcolor: '#fff',
                        boxShadow: '0 1px 2px rgba(15,18,38,0.05), 0 14px 32px -16px rgba(15,18,38,0.28)',
                      }}
                    >
                      <Box
                        sx={{
                          background: `linear-gradient(135deg, ${SUMMARY.navyFrom} 0%, ${SUMMARY.navyTo} 100%)`,
                          px: 3,
                          py: 2.5,
                        }}
                      >
                        {selectedSummary.hasSiteReport ? (
                          <>
                            <Stack direction="row" alignItems="flex-start" justifyContent="space-between" spacing={1.5}>
                              <Box>
                                <Typography
                                  sx={{ fontSize: 11, letterSpacing: '0.09em', color: 'rgba(255,255,255,0.5)', mb: 1.25 }}
                                >
                                  ความคืบหน้าของวัน
                                </Typography>
                                <Box sx={{ display: 'flex', alignItems: 'baseline' }}>
                                  <Typography
                                    component="span"
                                    sx={{
                                      fontSize: 46,
                                      fontWeight: 700,
                                      color: '#fff',
                                      lineHeight: 1,
                                      // Large figures set at normal tracking read as spaced-out and clumsy;
                                      // pulling them together is most of what makes a number look designed.
                                      letterSpacing: '-1.5px',
                                      fontVariantNumeric: 'tabular-nums',
                                    }}
                                  >
                                    {selectedSummary.totalProgress}
                                  </Typography>
                                  <Typography
                                    component="span"
                                    sx={{ fontSize: 20, fontWeight: 600, color: 'rgba(255,255,255,0.55)', ml: 0.375 }}
                                  >
                                    %
                                  </Typography>
                                </Box>
                              </Box>
                              {selectedSummary.progressAdded > 0 && (
                                <Box
                                  sx={{
                                    fontSize: 13,
                                    fontWeight: 700,
                                    color: SUMMARY.greenBright,
                                    bgcolor: 'rgba(34,197,94,0.16)',
                                    px: 1.625,
                                    py: 0.75,
                                    borderRadius: '999px',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  +{selectedSummary.progressAdded}% วันนี้
                                </Box>
                              )}
                            </Stack>

                            {/*
                              The track is NOT clipped: the lit edge on the segment added today is a box-shadow,
                              and overflow:hidden would cut it off. Each segment rounds its own outer end instead.
                            */}
                            <Box
                              sx={{
                                position: 'relative',
                                width: '100%',
                                height: 10,
                                borderRadius: '999px',
                                bgcolor: 'rgba(255,255,255,0.1)',
                                mt: 2.25,
                              }}
                            >
                              {selectedSummary.pastProgress > 0 && (
                                <Box
                                  sx={{
                                    position: 'absolute',
                                    left: 0,
                                    top: 0,
                                    height: 10,
                                    width: `${selectedSummary.pastProgress}%`,
                                    bgcolor: 'rgba(255,255,255,0.32)',
                                    borderRadius:
                                      selectedSummary.progressAdded > 0
                                        ? '999px 0 0 999px'
                                        : '999px',
                                  }}
                                />
                              )}
                              {selectedSummary.progressAdded > 0 && (
                                <Box
                                  sx={{
                                    position: 'absolute',
                                    left: `${selectedSummary.pastProgress}%`,
                                    top: 0,
                                    height: 10,
                                    width: `${selectedSummary.progressAdded}%`,
                                    bgcolor: SUMMARY.green,
                                    boxShadow: '0 0 14px rgba(34,197,94,0.75)',
                                    borderRadius:
                                      selectedSummary.pastProgress > 0
                                        ? '0 999px 999px 0'
                                        : '999px',
                                  }}
                                />
                              )}
                            </Box>

                            <Stack direction="row" spacing={2.25} sx={{ mt: 1.375 }}>
                              <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.52)' }}>
                                <Box
                                  component="span"
                                  sx={{
                                    display: 'inline-block',
                                    width: 7,
                                    height: 7,
                                    borderRadius: '2px',
                                    bgcolor: 'rgba(255,255,255,0.32)',
                                    mr: 0.75,
                                  }}
                                />
                                ก่อนหน้า {selectedSummary.pastProgress}%
                              </Typography>
                              <Typography sx={{ fontSize: 11.5, color: 'rgba(255,255,255,0.52)' }}>
                                <Box
                                  component="span"
                                  sx={{
                                    display: 'inline-block',
                                    width: 7,
                                    height: 7,
                                    borderRadius: '2px',
                                    bgcolor: SUMMARY.green,
                                    mr: 0.75,
                                  }}
                                />
                                เพิ่มวันนี้ {selectedSummary.progressAdded}%
                              </Typography>
                            </Stack>
                          </>
                        ) : (
                          <Box sx={{ py: 1.25, textAlign: 'center' }}>
                            <Typography sx={{ fontSize: 13, color: 'rgba(255,255,255,0.55)' }}>
                              ทีม Site ยังไม่อัปเดตความคืบหน้าของวันนี้
                            </Typography>
                          </Box>
                        )}
                      </Box>

                      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                        <Box sx={{ px: 3, py: 2.125, borderRight: `1px solid ${SUMMARY.rule}` }}>
                          <Typography sx={{ fontSize: 11, letterSpacing: '0.07em', color: SUMMARY.label, mb: 0.75 }}>
                            แรงงาน (DC)
                          </Typography>
                          {task?.isSupportRequest ? (
                            <Stack direction="row" spacing={2.5}>
                              <Box>
                                <Typography sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em' }}>
                                  SITE
                                </Typography>
                                <MetricValue value={selectedSummary.siteWorkerCount} unit="คน" small />
                              </Box>
                              <Box>
                                <Typography sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em' }}>
                                  SUPPORT
                                </Typography>
                                <MetricValue value={selectedSummary.supportWorkerCount} unit="คน" small />
                              </Box>
                            </Stack>
                          ) : (
                            <MetricValue value={selectedSummary.siteWorkerCount} unit="คน" />
                          )}
                          {selectedSummary.siteFmSelfPerformed && (
                            <Typography sx={{ fontSize: 12, color: SUMMARY.label, mt: 0.625 }}>
                              โฟร์แมนทำงานนี้ด้วยตัวเอง
                            </Typography>
                          )}
                        </Box>
                        <Box sx={{ px: 3, py: 2.125 }}>
                          <Typography sx={{ fontSize: 11, letterSpacing: '0.07em', color: SUMMARY.label, mb: 0.75 }}>
                            ชั่วโมงรวม
                          </Typography>
                          {task?.isSupportRequest ? (
                            <Stack direction="row" spacing={2.5}>
                              <Box>
                                <Typography sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em' }}>
                                  SITE
                                </Typography>
                                <MetricValue value={selectedSummary.siteTotalHours} unit="ชม." small />
                              </Box>
                              <Box>
                                <Typography sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em' }}>
                                  SUPPORT
                                </Typography>
                                <MetricValue value={selectedSummary.supportTotalHours} unit="ชม." small />
                              </Box>
                            </Stack>
                          ) : (
                            <MetricValue value={selectedSummary.siteTotalHours} unit="ชม." />
                          )}
                        </Box>
                      </Box>

                      <Box sx={{ px: 3, py: 2, borderTop: `1px solid ${SUMMARY.rule}` }}>
                        <Typography sx={{ fontSize: 11, letterSpacing: '0.07em', color: SUMMARY.label, mb: 1.375 }}>
                          รายละเอียดชั่วโมง
                        </Typography>
                        {task?.isSupportRequest ? (
                          <Stack direction="row" spacing={3}>
                            <Box sx={{ flex: 1 }}>
                              <Typography
                                sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em', mb: 0.5 }}
                              >
                                SITE
                              </Typography>
                              <HoursRows
                                regular={selectedSummary.siteRegularHours}
                                otMorning={selectedSummary.siteOtMorning}
                                otNoon={selectedSummary.siteOtNoon}
                                otEvening={selectedSummary.siteOtEvening}
                              />
                            </Box>
                            <Box sx={{ flex: 1 }}>
                              <Typography
                                sx={{ fontSize: 10.5, fontWeight: 700, color: SUMMARY.label, letterSpacing: '0.06em', mb: 0.5 }}
                              >
                                SUPPORT
                              </Typography>
                              <HoursRows
                                regular={selectedSummary.supportRegularHours}
                                otMorning={selectedSummary.supportOtMorning}
                                otNoon={selectedSummary.supportOtNoon}
                                otEvening={selectedSummary.supportOtEvening}
                              />
                            </Box>
                          </Stack>
                        ) : (
                          <HoursRows
                            regular={selectedSummary.siteRegularHours}
                            otMorning={selectedSummary.siteOtMorning}
                            otNoon={selectedSummary.siteOtNoon}
                            otEvening={selectedSummary.siteOtEvening}
                          />
                        )}
                      </Box>

                      {(() => {
                        const allPhotos = [
                          ...(selectedSummary.hasSiteReport ? selectedSummary.sitePhotos : []),
                          ...(selectedSummary.hasSiteReport ? selectedSummary.laborPhotos : []),
                        ].map((url) => getImageUrl(url));
                        const totalCount = allPhotos.length;

                        return (
                          <Box
                            sx={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 1.5,
                              px: 3,
                              py: 2,
                              borderTop: `1px solid ${SUMMARY.rule}`,
                            }}
                          >
                            <Typography
                              sx={{ fontSize: 11, letterSpacing: '0.07em', color: SUMMARY.label, whiteSpace: 'nowrap' }}
                            >
                              {totalCount > 0 ? `รูปแนบ ${totalCount} รูป` : 'รูปแนบ'}
                            </Typography>
                            {totalCount > 0 ? (
                              <Stack direction="row" spacing={0.875}>
                                {/* Three thumbnails and a count beats one large one labelled "1/5", which read
                                    as a page number rather than as "there are five of these". */}
                                {allPhotos.slice(0, 3).map((url, i) => (
                                  <Box
                                    key={`${url}-${i}`}
                                    component="img"
                                    src={url}
                                    onClick={() => {
                                      setPreviewImages(allPhotos);
                                      setPreviewIndex(i);
                                    }}
                                    sx={{
                                      width: 42,
                                      height: 42,
                                      borderRadius: '11px',
                                      objectFit: 'cover',
                                      cursor: 'zoom-in',
                                      transition: 'transform 0.18s ease, box-shadow 0.18s ease',
                                      '&:hover': {
                                        transform: 'translateY(-2px)',
                                        boxShadow: '0 6px 16px -6px rgba(15,18,38,0.45)',
                                      },
                                    }}
                                  />
                                ))}
                                {totalCount > 3 && (
                                  <Box
                                    onClick={() => {
                                      setPreviewImages(allPhotos);
                                      setPreviewIndex(3);
                                    }}
                                    sx={{
                                      width: 42,
                                      height: 42,
                                      borderRadius: '11px',
                                      bgcolor: '#F4F6FA',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      cursor: 'pointer',
                                      fontSize: 12.5,
                                      fontWeight: 600,
                                      color: SUMMARY.navyFrom,
                                      transition: 'background-color 0.18s ease',
                                      '&:hover': { bgcolor: SUMMARY.rule },
                                    }}
                                  >
                                    +{totalCount - 3}
                                  </Box>
                                )}
                              </Stack>
                            ) : (
                              <Typography sx={{ fontSize: 13.5, color: SUMMARY.muted }}>ไม่มีรูปภาพแนบ</Typography>
                            )}
                          </Box>
                        );
                      })()}
                    </Box>
                  </Stack>
                ) : (
                  <Box sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', bgcolor: '#f8fafc', border: '2px dashed #cbd5e1', borderRadius: 4, p: 3, textAlign: 'center' }}>
                    <EventBusyIcon sx={{ fontSize: 48, color: '#94a3b8', mb: 2 }} />
                    <Typography variant="body1" sx={{ fontWeight: 700, color: '#475569', mb: 1 }}>
                      ไม่มีข้อมูลรายงานการทำงาน
                    </Typography>
                  </Box>
                )}
              </Box>
            </Grid>
          </Grid>
        )}
      </DialogContent>

      {/* Approve/Reject Footer removed as requested - already in header */}

      <Dialog open={previewImages.length > 0} onClose={() => setPreviewImages([])} maxWidth="md" fullWidth>
        <Box sx={{ position: 'relative', bgcolor: '#000', textAlign: 'center', p: 1, minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <IconButton onClick={() => setPreviewImages([])} sx={{ position: 'absolute', top: 12, right: 12, color: '#fff', bgcolor: 'rgba(0,0,0,0.5)', '&:hover': { bgcolor: 'rgba(0,0,0,0.7)' }, zIndex: 10 }}>
            <CloseIcon />
          </IconButton>
          
          {previewImages.length > 1 && (
            <>
              <IconButton 
                onClick={() => setPreviewIndex((prev) => (prev > 0 ? prev - 1 : previewImages.length - 1))}
                sx={{ position: 'absolute', left: 12, color: '#fff', bgcolor: 'rgba(0,0,0,0.3)', '&:hover': { bgcolor: 'rgba(0,0,0,0.5)' }, zIndex: 10 }}
              >
                <ChevronLeftIcon sx={{ fontSize: 40 }} />
              </IconButton>
              <IconButton 
                onClick={() => setPreviewIndex((prev) => (prev < previewImages.length - 1 ? prev + 1 : 0))}
                sx={{ position: 'absolute', right: 12, color: '#fff', bgcolor: 'rgba(0,0,0,0.3)', '&:hover': { bgcolor: 'rgba(0,0,0,0.5)' }, zIndex: 10 }}
              >
                <ChevronRightIcon sx={{ fontSize: 40 }} />
              </IconButton>
            </>
          )}

          {previewImages.length > 0 && (
            <Box sx={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <img 
                src={previewImages[previewIndex]} 
                alt={`Preview ${previewIndex + 1}`} 
                style={{ maxWidth: '100%', maxHeight: '80vh', objectFit: 'contain' }} 
              />
              <Typography variant="caption" sx={{ color: '#fff', mt: 1, bgcolor: 'rgba(0,0,0,0.5)', px: 2, py: 0.5, borderRadius: 2 }}>
                {previewIndex + 1} / {previewImages.length}
              </Typography>
            </Box>
          )}
        </Box>
      </Dialog>

      <TaskRejectModal
        open={isRejectModalOpen}
        onClose={() => setIsRejectModalOpen(false)}
        onSuccess={() => {
          if (onTaskUpdated) onTaskUpdated();
          onClose();
        }}
        task={task ? { ...task, id: resolvedTaskId } : null}
      />
      <ConfirmDialog />
    </Dialog>
  );
}
