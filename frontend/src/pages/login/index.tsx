/**
 * Login Page
 * หน้าเข้าสู่ระบบ (Modern Redesign)
 */

import React, { useState } from 'react';
import { useRouter } from 'next/router';
import {
  parseProjectEditorLink, PROJECT_MANAGEMENT_PATH,
} from '@/page-components/project-management/editorLink';
import {
  Box,
  Container,
  Typography,
  Grid,
  Stack,
  useTheme,
  useMediaQuery,
  Paper,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import LoginForm from '@/page-components/login/LoginForm';
import { LoginFormData } from '@/page-components/login/loginSchema';
import { authService } from '@/services/api/auth.service';
import { useAuthStore } from '@/store/authStore';

export default function LoginPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { login } = useAuthStore();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (data: LoginFormData) => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await authService.login({
        username: data.username,
        password: data.password,
      });
      login(response.user, response.token);
      const projectEditor = parseProjectEditorLink(router.query);
      router.push(projectEditor ? { pathname: PROJECT_MANAGEMENT_PATH, query: projectEditor } : '/');
    } catch (err: any) {
      const errorMessage = err.response?.status === 401 ? 'ชื่อผู้ใช้ อีเมล หรือรหัสผ่านไม่ถูกต้อง' : t('auth.loginError');
      setError(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        backgroundColor: '#f8f9fd', // Soft light background
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      <Grid container sx={{ minHeight: '100vh' }}>
        {/* LEFT SIDE - Content */}
        <Grid
          item
          xs={12}
          md={5}
          lg={5}
          sx={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            position: 'relative',
            zIndex: 2,
            p: { xs: 4, md: 8, lg: 12 },
          }}
        >
          <Box sx={{ maxWidth: 480, width: '100%', mx: 'auto' }}>
            {/* Title Section */}
            <Box sx={{ mb: 6 }}>
              {/* REMOVED: System Admin Badge */}

              <Box component="h1" sx={{ m: 0, mb: 3 }}>
                <Box
                  component="img"
                  src="/brand/logo-full.svg"
                  alt="Labor Management System"
                  draggable={false}
                  sx={{
                    width: '100%',
                    maxWidth: { xs: 300, md: 420 },
                    height: 'auto',
                    display: 'block',
                    userSelect: 'none',
                  }}
                />
              </Box>

              <Typography
                variant="body1"
                sx={{
                  color: theme.palette.text.secondary,
                  fontSize: '1.1rem',
                  maxWidth: '90%',
                  lineHeight: 1.6,
                }}
              >
                ระบบบริหารแรงงานก่อสร้างและคำนวณค่าแรง ที่ช่วยลดความยุ่งยาก เพิ่มความแม่นยำ
                และทำงานได้รวดเร็วขึ้น
              </Typography>
            </Box>

            {/* Login Form */}
            <LoginForm onSubmit={handleLogin} isLoading={isLoading} error={error} />

            {/* Footer */}
            <Stack
              direction="row"
              spacing={3}
              alignItems="center"
              justifyContent="space-between"
              sx={{ mt: 6, width: '100%' }}
            >
              <Typography variant="caption" sx={{ color: theme.palette.text.disabled }}>
                © 2025 LMS Corp
              </Typography>
              <Box
                component="a"
                href="/doc/manual/index.html"
                target="_blank"
                rel="noopener noreferrer"
                sx={{
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  color: theme.palette.primary.main,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 0.5,
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: `1px solid ${theme.palette.primary.light}`,
                  transition: 'all 0.2s ease-in-out',
                  '&:hover': {
                    backgroundColor: 'rgba(25, 118, 210, 0.04)',
                    borderColor: theme.palette.primary.main,
                    boxShadow: '0 2px 8px rgba(25, 118, 210, 0.15)',
                  },
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 11.55C9.64 9.35 6.48 8 3 8v11c3.48 0 6.64 1.35 9 3.55 2.36-2.2 5.52-3.55 9-3.55V8c-3.48 0-6.64 1.35-9 3.55zM12 8c1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3 1.34 3 3 3z" />
                </svg>
                คู่มือการใช้งาน
              </Box>
            </Stack>
          </Box>
        </Grid>

        {/* RIGHT SIDE - Brand hero image (Hidden on mobile) */}
        {!isMobile && (
          <Grid
            item
            md={7}
            lg={7}
            sx={{
              position: 'relative',
              background: 'linear-gradient(160deg, #2A2F55 0%, #0F1226 100%)', // Deep Indigo -> Dark Navy
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            <Box
              component="picture"
              sx={{ position: 'absolute', inset: 0, display: 'block' }}
            >
              <source srcSet="/brand/hero.webp" type="image/webp" />
              <Box
                component="img"
                src="/brand/hero.jpg"
                alt="Labor Management System - Workforce, Structure & Task Management"
                draggable={false}
                sx={{
                  width: '100%',
                  height: '100%',
                  display: 'block',
                  objectFit: 'cover',
                  // Anchored left of centre: the image is 4:3 while this panel is
                  // nearly square, so cover always trims the sides. Trimming more
                  // from the right keeps the logo (which starts at 9.9% of the
                  // image width) intact at every window shape.
                  objectPosition: '15% center',
                  userSelect: 'none',
                }}
              />
            </Box>
          </Grid>
        )}
      </Grid>
    </Box>
  );
}
