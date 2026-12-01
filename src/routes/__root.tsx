import { RejectReasonHost } from "@/components/RejectReasonHost";
import { AccountingSignHost } from "@/components/AccountingSignHost";
import { AppToaster } from "@/components/ui-kit/AppToaster";
import "@/lib/promiseTryPolyfill";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useLocation,
  useNavigate,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { AuthProvider, useAuth } from "@/lib/auth";
import { ThemeProvider } from "@/lib/theme";
import { AnnouncementBanner } from "@/components/AnnouncementBanner";
import { TraineeAttendanceReviewModal } from "@/components/TraineeAttendanceReviewModal";
import { TraineeDecisionPrompt } from "@/components/TraineeDecisionPrompt";
import { PasswordChangeReminder } from "@/components/PasswordChangeReminder";
import { FrozenAccountModal } from "@/components/FrozenAccountModal";
import { TermsGate } from "@/components/TermsGate";
import { LateTicketCompletionModal } from "@/components/LateTicketCompletionModal";
import { TicketSearchFab } from "@/components/TicketSearchFab";
import { FloatingMessenger } from "@/components/FloatingMessenger";
import { PageLoadTracker } from "@/components/PageLoadTracker";
import { reportPageCrash } from "@/lib/clientErrors";
import { SessionKickedOutBanner } from "@/components/SessionKickedOutBanner";
import { ViewAsRoleBanner } from "@/components/ViewAsRoleBanner";
import { TechnicianLocationTracker } from "@/components/TechnicianLocationTracker";
import { LiveLocationProvider } from "@/lib/liveLocationContext";
import { InactiveNameMask } from "@/components/InactiveNameMask";
import { RouteLoadError } from "@/components/RouteLoadError";
import { installStaleChunkReload } from "@/lib/staleChunkReload";

import appCss from "../styles.css?url";
import faviconUrl from "@/assets/Admin Hub Solutions Logo no Text.png";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="panel max-w-md text-center">
        <h1 className="text-6xl font-bold">404</h1>
        <h2 className="mt-3 text-lg font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          That page isn't part of Admin Hub Solutions.
        </p>
        <div className="mt-5">
          <Link to="/home" className="btn btn-primary">Go to dashboard</Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  // Screen Errors (AHS Server Status): a page that failed to show.
  useEffect(() => reportPageCrash(error), [error]);
  const router = useRouter();
  return (
    <RouteLoadError error={error}>
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="panel max-w-md text-center">
        <h1 className="text-xl font-semibold">This page didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">Something went wrong. Try again or head home.</p>
        <div className="mt-5 flex gap-2 justify-center">
          <button className="btn btn-primary" onClick={() => { router.invalidate(); reset(); }}>Try again</button>
          <a href="/home" className="btn">Go home</a>
        </div>
      </div>
    </div>
    </RouteLoadError>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  ssr: false,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Admin Hub Solutions" },
      { name: "description", content: "Operations console for dispatch, parts, and ticketing." },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: faviconUrl },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&family=Dancing+Script:wght@700&family=Great+Vibes&family=Pacifico&family=Sacramento&display=swap" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

/**
 * Redirects to /profile (where the existing self-service password form
 * lives) whenever an admin has flagged this account via Reset Password /
 * Reset All Passwords (see migration 0103). The user already logged in
 * with their existing password — this only blocks reaching the rest of
 * the dashboards until they actually change it, which clears the flag
 * (see profile.tsx's changePassword). Skipped on hideChrome pages (no
 * authenticated chrome there anyway) and while already on /profile.
 */
function MustChangePasswordGate({ hideChrome }: { hideChrome: boolean }) {
  const auth = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (hideChrome) return;
    if (!auth.ready || !auth.mustChangePassword) return;
    if (location.pathname === "/profile") return;
    navigate({ to: "/profile", replace: true });
  }, [hideChrome, auth.ready, auth.mustChangePassword, location.pathname, navigate]);

  return null;
}

function RootShell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head><HeadContent /></head>
      <body>{children}<Scripts /></body>
    </html>
  );
}

// SUPERSUPERADMIN (the platform-level role) may only ever be on /superadmin
// or its per-company detail page — home.tsx/landing.tsx already redirect it
// there right after login, but nothing stopped direct navigation elsewhere
// afterward. This is the backstop for every other route (rendered
// unconditionally, not gated by hideChrome, so it still runs on /landing,
// /mobile, etc).
function SuperSuperAdminGuard() {
  const { ready, role } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!ready) return;
    if (role?.toUpperCase() !== "SUPERSUPERADMIN") return;
    const allowed = location.pathname === "/superadmin" || location.pathname.startsWith("/superadmin/company/");
    if (!allowed) navigate({ to: "/superadmin", replace: true });
  }, [ready, role, location.pathname, navigate]);

  return null;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const location = useLocation();
  const isLandingPage = location.pathname === "/landing" || location.pathname === "/announcements";
  const isSuperAdminPage = location.pathname === "/superadmin" || location.pathname.startsWith("/superadmin/company/");
  const isMobilePage = location.pathname === "/mobile";
  // Public custom-form fill page — no AHS account, so none of the
  // authenticated chrome below (announcement banner, ticket search, module
  // navigator) applies or would even render sensibly.
  const isApplyPage = location.pathname.startsWith("/apply/");
  // No-login page — an anonymous external recipient signing a document has
  // no Firebase session, so the authenticated chrome below can't render.
  const isSignExternalPage = location.pathname.startsWith("/sign-external/");
  const hideChrome = isLandingPage || isSuperAdminPage || isMobilePage || isApplyPage || isSignExternalPage;
  // A page file from before the last deploy → reload once to the new version (lib/staleChunkReload.ts).
  useEffect(() => installStaleChunkReload(), []);
  
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <LiveLocationProvider>
            <SuperSuperAdminGuard />
            {/* Page Speed: times every page (AHS Server Status → Page Speed). */}
            <PageLoadTracker />
            {/* Unconditional, same as SuperSuperAdminGuard above — must run
                on /mobile too, since that's exactly where technicians clock
                in/out day to day. */}
            <TechnicianLocationTracker />
            {/* Deactivated people's names show as "—" (kept on Payroll / HR Paperworks / signing pages). */}
            {!isSignExternalPage && !isApplyPage && <InactiveNameMask />}
            <SessionKickedOutBanner />
            {!hideChrome && <ViewAsRoleBanner />}
            <MustChangePasswordGate hideChrome={hideChrome} />
            {/* Terms & Conditions to accept (Admin → Terms & Conditions, migration 0455) — mobile too. Not on sign-in / apply / external signing pages. */}
            {(!hideChrome || isMobilePage) && <TermsGate device={isMobilePage ? "mobile" : "web"} />}
            {!hideChrome && <AnnouncementBanner />}
            {!hideChrome && <TraineeAttendanceReviewModal />}
            {/* Hire / keep training / let go — mobile too, where managers often are. */}
            {(!hideChrome || isMobilePage) && <TraineeDecisionPrompt />}
            {!hideChrome && <PasswordChangeReminder />}
            {!hideChrome && <FrozenAccountModal />}
            {!hideChrome && <LateTicketCompletionModal />}
            <Outlet />
            {/* "Reason for rejecting" popup for every Reject action — mobile too. */}
            <RejectReasonHost />
            <AccountingSignHost />
            <AppToaster mobile={isMobilePage} />
            {!hideChrome && <TicketSearchFab />}
            {!hideChrome && <FloatingMessenger />}
          </LiveLocationProvider>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
