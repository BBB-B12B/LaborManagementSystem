/**
 * Project List Page
 * หน้ารายการโครงการ
 */

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useAuthStore } from '@/store/authStore';
import { parseProjectEditorLink, PROJECT_EDITOR_ROLES, PROJECT_REGISTRY_ENTRY_ROLES } from '@/page-components/project-management/editorLink';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Container,
  Box,
  Typography,
  Button,
  Paper,
  Chip,
  IconButton,
  Tooltip,
} from '@mui/material';
import { Add as AddIcon, Edit as EditIcon, Delete as DeleteIcon } from '@mui/icons-material';
import { DataGrid, GridColDef, GridRenderCellParams } from '@mui/x-data-grid';
import { Layout, ProtectedRoute } from '@/components/layout';
import { BackButton, LoadingSpinner, useToast, useDeleteConfirmDialog } from '@/components/common';
import { useDelegatedRegistryEditor } from '@/page-components/project-management/useDelegatedRegistryEditor';
import { projectService, type Project } from '@/services/projectService';
import { ProjectDrawer } from '@/page-components/project-management/components/ProjectDrawer';
import { ProjectCreateModal } from '@/page-components/project-management/components/ProjectCreateModal';
import { PROJECT_STATUS_OPTIONS, type ProjectFormData } from '@/validation/projectSchema';
import { getSpecificErrorMessage } from '@/utils/errorHandler';

const CODE_PREFIX = 'P';
const CODE_PAD = 3;
const ACTIVE_STATUS = PROJECT_STATUS_OPTIONS[0];
const STATUS_COLOR_MAP: Record<string, 'success' | 'warning' | 'error'> = {
  [PROJECT_STATUS_OPTIONS[0]]: 'success',
  [PROJECT_STATUS_OPTIONS[1]]: 'warning',
  [PROJECT_STATUS_OPTIONS[2]]: 'error',
};

const extractCodeNumber = (code?: string | null): number | null => {
  if (!code) return null;
  const match = code.match(/(\d+)$/);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isNaN(num) ? null : num;
};

const getNextProjectCodeFromList = (items: Project[]): string => {
  const max = items.reduce((acc, item) => {
    const value = extractCodeNumber(item.code) ?? extractCodeNumber(item.id);
    return value !== null && value > acc ? value : acc;
  }, 0);
  const next = Math.max(max + 1, 1);
  return `${CODE_PREFIX}${next.toString().padStart(CODE_PAD, '0')}`;
};

export default function ProjectListPage() {
  const toast = useToast();
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading, user } = useAuthStore();
  const role = user?.roleCode || user?.roleId || '';
  const delegatedEditor = useDelegatedRegistryEditor();
  const canManage = !authLoading && isAuthenticated && user?.isActive === true && (PROJECT_EDITOR_ROLES.includes(role) || (role==='MD' && delegatedEditor.data===true));
  const editorLink = parseProjectEditorLink(router.query);
  const consumedEditor = useRef(false);
  const queryClient = useQueryClient();
  const { confirmDelete: showDeleteConfirm, ConfirmDialog: DeleteConfirmDialog } =
    useDeleteConfirmDialog();

  const [searchFilter, setSearchFilter] = useState<string>('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit'>('create');
  const [drawerInitialValues, setDrawerInitialValues] = useState<
    Partial<ProjectFormData> | undefined
  >(undefined);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editRevision, setEditRevision] = useState<string>();
  const [drawerLoading, setDrawerLoading] = useState(false);

  const { data: projects = [], isLoading, isFetching, isSuccess, isError } = useQuery({
    queryKey: ['projects', user?.id, searchFilter],
    enabled: canManage,
    staleTime: 0,
    queryFn: () => projectService.getAll({ search: searchFilter || undefined }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => projectService.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['projectDepartments'] });
      toast.success('ลบโครงการสำเร็จ');
    },
    onError: (error) => {
      toast.error(`เกิดข้อผิดพลาด: ${(error as Error).message}`);
    },
  });

  const createMutation = useMutation({
    mutationFn: (data: ProjectFormData) => projectService.create(data),
    onSuccess: () => {
      toast.success('สร้างโครงการสำเร็จ');
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['projectDepartments'] });
      handleCloseDrawer();
    },
    onError: (error: any) => {
      toast.error(getSpecificErrorMessage(error));
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: ProjectFormData }) =>
      projectService.update(id, data, editRevision),
    onSuccess: () => {
      toast.success('อัปเดตโครงการสำเร็จ');
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['projectDepartments'] });
      handleCloseDrawer();
    },
    onError: (error: any) => {
      toast.error(getSpecificErrorMessage(error));
    },
  });

  const handleCloseDrawer = () => {
    setDrawerOpen(false);
    setEditingProjectId(null);
    setEditRevision(undefined);
    setDrawerInitialValues(undefined);
    setDrawerLoading(false);
  };

  const handleCreate = () => {
    setCreateModalOpen(true);
  };

  const handleCreateSubmit = async (data: ProjectFormData) => {
    await createMutation.mutateAsync(data);
    setCreateModalOpen(false);
  };

  const handleEdit = async (project: Project) => {
    setDrawerMode('edit');
    setDrawerLoading(true);
    setDrawerOpen(true);
    try {
      const detail = await projectService.getById(project.id);
      setEditingProjectId(project.id);
      setEditRevision(detail.revision);
      setDrawerInitialValues({
        code: detail.code,
        projectCode: detail.projectCode || '',
        referenceCode: detail.referenceCode || '',
        projectName: detail.projectName,
        department: detail.department,
        status: detail.status,
        projectManager: detail.projectManager || '',
        workDays: detail.workDays,
        followCompanyHoliday: detail.followCompanyHoliday,
      });
    } catch (error: any) {
      toast.error(error.message || 'ไม่สามารถโหลดข้อมูลโครงการได้');
      handleCloseDrawer();
    } finally {
      setDrawerLoading(false);
    }
  };

  useEffect(() => {
    if (!router.isReady || !canManage || !editorLink || consumedEditor.current) return;
    if (editorLink.editor === 'edit' && (isFetching || (!isSuccess && !isError))) return;
    consumedEditor.current = true;
    // Consume the link so close/refresh does not reopen it. No submit path is invoked here.
    void router.replace({ pathname: router.pathname }, undefined, { shallow: true });
    if (editorLink.editor === 'create') {
      handleCreate();
    } else {
      const project = isSuccess && projects.find(item => item.id === editorLink.projectId);
      if (project) void handleEdit(project);
      else toast.error('ไม่พบโครงการ หรือคุณไม่มีสิทธิ์เข้าถึง');
    }
  }, [router, canManage, editorLink, projects, isFetching, isSuccess, isError, toast]);

  const handleDelete = async (id: string, projectName?: string) => {
    const displayName = projectName || id;
    await showDeleteConfirm(`โครงการ: ${displayName}`, async () => {
      await deleteMutation.mutateAsync(id);
    });
  };

  const handleDrawerSubmit = async (data: ProjectFormData) => {
    if (drawerMode === 'create') {
      await createMutation.mutateAsync(data);
    } else if (editingProjectId) {
      await updateMutation.mutateAsync({ id: editingProjectId, data });
    }
  };

  const columns: GridColDef[] = [
    {
      field: 'code',
      headerName: 'ลำดับ',
      width: 140,
    },
    {
      field: 'projectCode',
      headerName: 'รหัสโครงการ',
      width: 160,
    },
    {
      field: 'projectName',
      headerName: 'ชื่อโครงการ',
      flex: 1,
      minWidth: 220,
      valueGetter: (params) => params.value || '-',
    },
    {
      field: 'department',
      headerName: 'สังกัด',
      width: 120,
      renderCell: (params) => <Chip label={params.value || '-'} size="small" color="default" />,
    },
    {
      field: 'status',
      headerName: 'สถานะ',
      width: 160,
      renderCell: (params) => {
        return (
          <Chip
            label={params.value || '-'}
            size="small"
            color={STATUS_COLOR_MAP[params.value as string] || 'default'}
          />
        );
      },
    },
    {
      field: 'actions',
      headerName: 'จัดการ',
      width: 120,
      sortable: false,
      filterable: false,
      renderCell: (params: GridRenderCellParams) => (
        <Box>
          <Tooltip title="แก้ไข">
            <IconButton
              size="small"
              onClick={() => handleEdit(params.row as Project)}
              color="primary"
            >
              <EditIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          {role!=='MD' && <Tooltip title="ลบ">
            <IconButton
              size="small"
              onClick={() =>
                handleDelete(params.id as string, params.row.projectName || params.row.code)
              }
              color="error"
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          </Tooltip>}
        </Box>
      ),
    },
  ];

  if (!router.isReady) return <LoadingSpinner fullPage message="กำลังโหลด..." size="large" />;

  return (
    <ProtectedRoute requiredRoles={PROJECT_REGISTRY_ENTRY_ROLES} signInQuery={editorLink ?? undefined}>
      <Layout>
        {role==='MD'&&!canManage ? <Container sx={{my:4}}>{delegatedEditor.isFetching ?
          <LoadingSpinner message="กำลังตรวจสิทธิ์ทะเบียนโครงการ" /> :
          <Typography>บัญชีนี้ยังไม่ได้รับสิทธิ์จัดการทะเบียนโครงการ</Typography>}</Container> :
        <Container maxWidth="xl" sx={{ mt: 4, mb: 4 }}>
          {/* <BackButton href="/management" /> removed as per global header change */}
          <Box
            sx={{ mb: 3, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Typography variant="h4">จัดการโครงการ</Typography>
            <Button variant="contained" color="info" startIcon={<AddIcon />} onClick={handleCreate}>
              สร้างโครงการใหม่
            </Button>
          </Box>

          <Paper sx={{ width: '100%' }}>
            {isLoading ? (
              <Box sx={{ p: 4, display: 'flex', justifyContent: 'center' }}>
                <LoadingSpinner size="large" />
              </Box>
            ) : (
              <DataGrid
                rows={projects || []}
                columns={columns}
                autoHeight
                disableSelectionOnClick
                hideFooter
                pageSize={100}
                initialState={{
                  sorting: { sortModel: [{ field: 'code', sort: 'asc' }] },
                }}
                sx={{
                  '& .MuiDataGrid-cell': {
                    borderBottom: '1px solid #f0f0f0',
                  },
                  '& .MuiDataGrid-columnHeaders': {
                    backgroundColor: '#fafafa',
                    borderBottom: '2px solid #e0e0e0',
                  },
                }}
              />
            )}
          </Paper>
          <DeleteConfirmDialog />

          <ProjectDrawer
            key={drawerMode === 'edit' ? (editingProjectId ?? 'edit') : 'create'}
            open={drawerOpen}
            onClose={handleCloseDrawer}
            mode={drawerMode}
            defaultValues={drawerInitialValues}
            loading={drawerLoading}
            isLoading={updateMutation.isPending}
            onSubmit={handleDrawerSubmit}
          />

          <ProjectCreateModal
            open={createModalOpen}
            onClose={() => setCreateModalOpen(false)}
            onSubmit={handleCreateSubmit}
            isLoading={createMutation.isPending}
          />
        </Container>}
      </Layout>
    </ProtectedRoute>
  );
}
