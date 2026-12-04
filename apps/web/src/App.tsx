import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './context/AuthContext';
import { UploadProvider } from './context/UploadContext';
import { LoginPage } from './pages/LoginPage';

const ActivityPage = React.lazy(() =>
  import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })),
);
const ApiKeysPage = React.lazy(() =>
  import('./pages/ApiKeysPage').then((m) => ({ default: m.ApiKeysPage })),
);
const DashboardPage = React.lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const FilesPage = React.lazy(() =>
  import('./pages/FilesPage').then((m) => ({ default: m.FilesPage })),
);
const PrivacyPage = React.lazy(() =>
  import('./pages/PrivacyPage').then((m) => ({ default: m.PrivacyPage })),
);
const PublicSharePage = React.lazy(() =>
  import('./pages/PublicSharePage').then((m) => ({ default: m.PublicSharePage })),
);
const RecycleBinPage = React.lazy(() =>
  import('./pages/RecycleBinPage').then((m) => ({ default: m.RecycleBinPage })),
);
const SettingsPage = React.lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const SharedPage = React.lazy(() =>
  import('./pages/SharedPage').then((m) => ({ default: m.SharedPage })),
);
const StorageAccountsPage = React.lazy(() =>
  import('./pages/StorageAccountsPage').then((m) => ({ default: m.StorageAccountsPage })),
);
const TermsPage = React.lazy(() =>
  import('./pages/TermsPage').then((m) => ({ default: m.TermsPage })),
);

function RouteFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
      Loading AkaiDrive...
    </div>
  );
}

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return <RouteFallback />;
  }

  if (!user) {
    return (
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/s/:token" element={<PublicSharePage />} />
          <Route path="/embed/:token" element={<PublicSharePage embed />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/reset-password" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/s/:token" element={<PublicSharePage />} />
        <Route path="/embed/:token" element={<PublicSharePage embed />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route element={<Layout />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/files" element={<FilesPage />} />
          <Route path="/shared" element={<SharedPage />} />
          <Route path="/recycle-bin" element={<RecycleBinPage />} />
          <Route path="/storage" element={<StorageAccountsPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/api-keys" element={<ApiKeysPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <UploadProvider>
          <AppRoutes />
        </UploadProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
