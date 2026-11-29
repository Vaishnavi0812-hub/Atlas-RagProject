import { lazy } from "react";
import { Navigate, createBrowserRouter, RouterProvider } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { RedirectIfAuthed, RequireAuth } from "@/components/auth/Guards";
import { TenantProvider } from "@/context/TenantContext";
import { OverviewPage } from "@/pages/OverviewPage";
import { SystemPage } from "@/pages/SystemPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { LoginPage } from "@/pages/auth/LoginPage";
import { RegisterPage } from "@/pages/auth/RegisterPage";
import { InvitePage } from "@/pages/auth/InvitePage";
import { OnboardingPage } from "@/pages/auth/OnboardingPage";
import { SettingsLayout } from "@/pages/settings/SettingsLayout";
import { ProfileSettings } from "@/pages/settings/ProfileSettings";
import { OrganizationSettings } from "@/pages/settings/OrganizationSettings";
import { MembersSettings } from "@/pages/settings/MembersSettings";
import { WorkspacesSettings } from "@/pages/settings/WorkspacesSettings";
import { ActivitySettings } from "@/pages/settings/ActivitySettings";

// Heavier pages (graph canvas, charts, PDF viewer) load on first visit.
const DocumentsPage = lazy(() => import("@/pages/DocumentsPage").then((m) => ({ default: m.DocumentsPage })));
const GraphPage = lazy(() => import("@/pages/GraphPage").then((m) => ({ default: m.GraphPage })));
const ChatPage = lazy(() => import("@/pages/ChatPage").then((m) => ({ default: m.ChatPage })));
const LabPage = lazy(() => import("@/pages/LabPage").then((m) => ({ default: m.LabPage })));
const EvaluationPage = lazy(() => import("@/pages/EvaluationPage").then((m) => ({ default: m.EvaluationPage })));
const InsightsPage = lazy(() => import("@/pages/InsightsPage").then((m) => ({ default: m.InsightsPage })));
const AnalyticsPage = lazy(() => import("@/pages/AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })));

const router = createBrowserRouter([
  {
    path: "/login",
    element: (
      <RedirectIfAuthed>
        <LoginPage />
      </RedirectIfAuthed>
    ),
  },
  {
    path: "/register",
    element: (
      <RedirectIfAuthed>
        <RegisterPage />
      </RedirectIfAuthed>
    ),
  },
  { path: "/invite/:token", element: <InvitePage /> },
  {
    path: "/onboarding",
    element: (
      <RequireAuth allowNoOrg>
        <OnboardingPage />
      </RequireAuth>
    ),
  },
  {
    element: (
      <RequireAuth>
        <TenantProvider>
          <AppShell />
        </TenantProvider>
      </RequireAuth>
    ),
    children: [
      { index: true, element: <OverviewPage /> },
      { path: "system", element: <SystemPage /> },
      { path: "documents", element: <DocumentsPage /> },
      { path: "graph", element: <GraphPage /> },
      { path: "chat", element: <ChatPage /> },
      { path: "insights", element: <InsightsPage /> },
      { path: "lab", element: <LabPage /> },
      { path: "evaluation", element: <EvaluationPage /> },
      { path: "analytics", element: <AnalyticsPage /> },
      {
        path: "settings",
        element: <SettingsLayout />,
        children: [
          { index: true, element: <Navigate to="profile" replace /> },
          { path: "profile", element: <ProfileSettings /> },
          { path: "organization", element: <OrganizationSettings /> },
          { path: "members", element: <MembersSettings /> },
          { path: "workspaces", element: <WorkspacesSettings /> },
          { path: "activity", element: <ActivitySettings /> },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
], {
  future: {
    v7_relativeSplatPath: true,
    v7_fetcherPersist: true,
    v7_normalizeFormMethod: true,
    v7_partialHydration: true,
    v7_skipActionErrorRevalidation: true,
  },
});

export default function App() {
  return <RouterProvider router={router} future={{ v7_startTransition: true }} />;
}
