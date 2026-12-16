/**
 * Project Service (Frontend)
 *
 * Handles CRUD operations for projects:
 * - Create
 * - Read (list/single)
 * - Update
 * - Delete (soft delete)
 */

import { api, apiClient } from './api/client';
import {
  type ProjectFormData,
  type ProjectStatus,
  PROJECT_STATUS_OPTIONS,
} from '@/validation/projectSchema';

export interface Project {
  id: string;
  code: string;
  projectCode: string;
  referenceCode: string;
  revision?: string;
  projectName: string;
  department: string;
  projectManager?: string | null;
  status: ProjectStatus;
  workDays?: number[];
  followCompanyHoliday?: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectFilters {
  department?: string;
  status?: ProjectStatus;
  isActive?: boolean;
  search?: string;
}

/**
 * Project Service
 */
class ProjectService {
  private normalize(project: any): Project {
    return {
      ...project,
      projectCode: project.projectCode ?? '',
      referenceCode: project.referenceCode ?? '',
      projectName: project.projectName ?? '',
      department: project.department ?? '',
      projectManager: project.projectManager ?? null,
      status: (project.status || PROJECT_STATUS_OPTIONS[0]) as ProjectStatus,
      workDays: project.workDays ?? [1, 2, 3, 4, 5, 6],
      followCompanyHoliday: project.followCompanyHoliday ?? true,
      createdAt: project.createdAt ? new Date(project.createdAt) : new Date(),
      updatedAt: project.updatedAt ? new Date(project.updatedAt) : new Date(),
    };
  }

  /**
   * Get all projects with optional filters
   */
  async getAll(filters?: ProjectFilters): Promise<Project[]> {
    const params: Record<string, any> = {};
    if (filters?.department) params.department = filters.department;
    if (filters?.status) params.status = filters.status;
    if (filters?.isActive !== undefined) params.isActive = filters.isActive;
    if (filters?.search) params.search = filters.search;

    const result = await api.get<Project[] | { items: Project[] }>('/projects', params);
    const items = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
    return items.map((project) => this.normalize(project));
  }

  /**
   * Get active projects only
   */
  async getActive(): Promise<Project[]> {
    return this.getAll({ status: PROJECT_STATUS_OPTIONS[0] });
  }

  /**
   * Get project options for helper users (cross-project support pickup):
   * own active projects ∪ active projects that currently have an open support request.
   * Used by TaskCreateModal so helper users can select the requesting project.
   */
  async getSupportOptions(): Promise<Project[]> {
    const result = await api.get<Project[] | { items: Project[] }>('/projects/support-options');
    const items = Array.isArray(result) ? result : Array.isArray(result?.items) ? result.items : [];
    return items.map((project) => this.normalize(project));
  }

  /**
   * Get a single project by ID
   */
  async getById(id: string): Promise<Project> {
    const project = await api.get<Project>(`/projects/${id}`);
    console.log(`[Frontend projectService] getById(${id}) raw response:`, project);
    const normalized = this.normalize(project);
    console.log(`[Frontend projectService] getById(${id}) normalized:`, normalized);
    return normalized;
  }

  /**
   * Create a new project
   */
  async create(data: ProjectFormData): Promise<Project> {
    const project = await api.post<Project>('/projects', data);
    return this.normalize(project);
  }

  async getNextCode(): Promise<string> {
    try {
      const result = await api.get<{ code?: string; lastCode?: string }>('/projects/next-code');
      const code = result.code || result.lastCode || '';
      return code || 'P001';
    } catch (error) {
      console.error('Failed to fetch next project code', error);
      return 'P001';
    }
  }

  /**
   * Update an existing project
   */
  async update(id: string, data: Partial<ProjectFormData>, revision?: string): Promise<Project> {
    const project = await api.put<Project>(`/projects/${id}`, { ...data, revision });
    return this.normalize(project);
  }

  /**
   * Delete a project
   */
  async delete(id: string): Promise<void> {
    await apiClient.delete(`/projects/${id}`);
  }

  /**
   * Get projects by department
   */
  async getByDepartment(department: string): Promise<Project[]> {
    return this.getAll({ department });
  }

  /**
   * Get projects by status
   */
  async getByStatus(status: ProjectStatus): Promise<Project[]> {
    return this.getAll({ status });
  }

  /**
   * Search projects by name or code
   */
  async search(query: string): Promise<Project[]> {
    return this.getAll({ search: query });
  }

  /**
   * Get unique department list from projects
   */
  async getDepartments(): Promise<string[]> {
    const departments = await api.get<string[]>('/projects/departments');
    return departments;
  }
}

export const projectService = new ProjectService();
export default projectService;
