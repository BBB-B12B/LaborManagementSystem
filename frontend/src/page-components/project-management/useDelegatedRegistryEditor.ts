import { useQuery } from '@tanstack/react-query';
import { api } from '@/services/api/client';
import { useAuthStore } from '@/store/authStore';

export function useDelegatedRegistryEditor() {
  const { user, isAuthenticated } = useAuthStore();
  return useQuery({
    queryKey: ['projectRegistryEditor', user?.id],
    enabled: isAuthenticated && user?.isActive === true && (user.roleCode || user.roleId) === 'MD',
    queryFn: async () => (await api.get<{delegatedEditor:boolean}>('/projects/editor-capabilities'))?.delegatedEditor === true,
    retry: false,
    staleTime: 0,
  });
}
