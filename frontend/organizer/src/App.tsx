import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Hub } from "aws-amplify/utils";
import { inspectAuthSession, isInvalidAuthSession, requireAuthSession, signOut as cognitoSignOut } from "./features/auth/services/authService";
import { matchPath, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Sidebar, Topbar } from "./components/layout";
import { ErrorState, LoadingState } from "./components/page";
import { PublicApp } from "./features/auth/PublicPage";
import { EventsProvider, useEvents } from "./features/events/EventsContext";
import { EventWorkspace } from "./features/events/EventWorkspace";
import { CreateEventModal } from "./features/events/components/CreateEventModal";
import { AcceptInvitation, invitationAcceptancePath } from "./features/collaboration/AcceptInvitation";
import { isPublicGuestPage, pagePath, workspaceDestination } from "./routes/navigation";
import type { Page, PublicPage } from "./types";

type ToastTone = "success" | "warning" | "error";

const named = <K extends string, P extends object>(load: () => Promise<Record<K, React.ComponentType<P>>>, key: K) =>
  lazy(() => load().then((module) => ({ default: module[key] })));

const Dashboard = named(() => import("./features/dashboard/Dashboard"), "Dashboard");
const Events = named(() => import("./features/events/Events"), "Events");
const Templates = named(() => import("./features/events/Templates"), "Templates");
const Budget = named(() => import("./features/budgets/Budget"), "Budget");
const Expenses = named(() => import("./features/expenses/Expenses"), "Expenses");
const Vendors = named(() => import("./features/vendors/Vendors"), "Vendors");
const Contracts = named(() => import("./features/vendors/Contracts"), "Contracts");
const Guests = named(() => import("./features/guests/Guests"), "Guests");
const Invitations = named(() => import("./features/guests/Invitations"), "Invitations");
const Tasks = named(() => import("./features/planning/Tasks"), "Tasks");
const Timeline = named(() => import("./features/planning/Timeline"), "Timeline");
const Documents = named(() => import("./features/documents/Documents"), "Documents");
const CoPlanners = named(() => import("./features/collaboration/CoPlanners"), "CoPlanners");
const Alerts = named(() => import("./features/alerts/Alerts"), "Alerts");
const GuestGallery = named(() => import("./features/photos/GuestGallery"), "GuestGallery");
const GuestTimeline = named(() => import("./features/planning/GuestTimeline"), "GuestTimeline");
const GuestRsvp = named(() => import("./features/guests/GuestRsvp"), "GuestRsvp");
const Photos = named(() => import("./features/photos/Photos"), "Photos");

const publicPaths: Record<PublicPage, string> = {
  landing: "/",
  login: "/login",
  signup: "/signup",
  reset: "/reset-password",
};

function PublicRoute({ page, authenticated, onAuthenticated }: {
  page: PublicPage;
  authenticated: boolean;
  onAuthenticated: () => void;
}) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const destination = workspaceDestination(state?.returnTo);
  if (authenticated && page !== "landing") return <Navigate to={destination} replace />;
  return (
    <PublicApp
      page={page}
      setPage={(nextPage) => navigate(publicPaths[nextPage], nextPage === "landing" ? undefined : { state: { returnTo: destination } })}
      enterApp={onAuthenticated}
    />
  );
}

function WorkspaceCreateEvent({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refresh, expireSession } = useEvents();
  const navigate = useNavigate();
  if (!open) return null;
  return <CreateEventModal onClose={onClose} onComplete={onClose}
    onSessionExpired={expireSession}
    onCreated={async ({ userId, event }) => {
      const loaded = await refresh({ userId, id: event.event_id });
      if (loaded) navigate("/app/dashboard");
      return loaded;
    }} />;
}

function WorkspaceLayout({ accountId, onSignOut, onSessionExpired, onEventDeleted }: { accountId: string; onSignOut: () => void; onSessionExpired: () => void; onEventDeleted: () => void }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const openCreate = useCallback(() => setCreateOpen(true), []);
  const closeCreate = useCallback(() => setCreateOpen(false), []);
  const navigate = useNavigate();

  return (
    <EventsProvider accountId={accountId} onSessionExpired={onSessionExpired} onCreate={openCreate} onEdit={closeCreate}
      onDeleted={() => { closeCreate(); navigate("/app/events"); onEventDeleted(); }}>
      <div className="app-shell">
        <Sidebar open={sidebarOpen} close={() => setSidebarOpen(false)} />
        <div className="app-main">
          <Topbar
            toggleMenu={() => setSidebarOpen(true)}
            goAlerts={() => navigate(pagePath("alerts"))}
            exit={onSignOut}
          />
          <main className="page-content">
            <Suspense fallback={<LoadingState />}><Outlet /></Suspense>
          </main>
        </div>
      </div>
      <WorkspaceCreateEvent open={createOpen} onClose={closeCreate} />
    </EventsProvider>
  );
}

export default function App() {
  const [authenticatedUser, setAuthenticatedUser] = useState<string | null>(null);
  const authenticated = authenticatedUser !== null;
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const sessionVersion = useRef(0);
  const signOutPending = useRef(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone; accountId?: string | null } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const navigate = useNavigate();
  const { pathname, search, hash, state: routeState } = useLocation();
  const returnTo = workspaceDestination(pathname + (search ?? "") + (hash ?? ""));
  // Guest gallery and guest timeline links work without signing in.
  const publicGuestPage = isPublicGuestPage(pathname);
  const go = (page: Page) => navigate(pagePath(page));

  const onEventSessionExpired = useCallback(async () => {
    if (signOutPending.current) return;
    const checkedVersion = sessionVersion.current;
    const session = await inspectAuthSession();
    if (checkedVersion !== sessionVersion.current || signOutPending.current) return;
    if (session.status === "active") { setAuthenticatedUser(session.userId); return; }
    if (session.status !== "invalid") return;
    signOutPending.current = true;
    ++sessionVersion.current;
    setSigningOut(true);
    try {
      await cognitoSignOut();
      setToast({ message: "Your session has expired. Please sign in again.", tone: "error" });
    } catch {
      setToast({ message: "Your session is unavailable. Please sign in again.", tone: "error" });
    } finally {
      signOutPending.current = false;
      setAuthenticatedUser(null);
      setSessionUnavailable(false);
      setCheckingSession(false);
      setSigningOut(false);
      navigate("/login", { replace: true, state: { returnTo } });
    }
  }, [navigate, returnTo]);

  const notify = useCallback((message: string, tone: ToastTone = "success") => {
    setToast({ message, tone, accountId: authenticatedUser });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), tone === "success" ? 2600 : 6000);
  }, [authenticatedUser]);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const refreshSession = useCallback(async () => {
    if (signOutPending.current) return;
    const version = ++sessionVersion.current;
    const session = await inspectAuthSession();
    if (version !== sessionVersion.current) return;
    setSessionUnavailable(session.status === "unavailable");
    if (session.status !== "unavailable") setAuthenticatedUser(session.status === "active" ? session.userId : null);
    setCheckingSession(false);
  }, []);

  useEffect(() => {
    if (publicGuestPage) return;
    void refreshSession();
    const refresh = () => { void refreshSession(); };
    const unsubscribe = Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedOut" ||
          (payload.event === "tokenRefresh_failure" && isInvalidAuthSession(payload.data?.error))) {
        ++sessionVersion.current;
        setAuthenticatedUser(null);
        setSessionUnavailable(false);
        setCheckingSession(false);
      } else if (payload.event === "signedIn") {
        setAuthenticatedUser(null);
        refresh();
      }
    });
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      ++sessionVersion.current;
      unsubscribe();
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [publicGuestPage, refreshSession]);

  const enterWorkspace = async () => {
    if (signOutPending.current) return;
    const version = ++sessionVersion.current;
    try {
      const { user } = await requireAuthSession();
      if (version !== sessionVersion.current) return;
      setAuthenticatedUser(user.userId);
      setSessionUnavailable(false);
      setCheckingSession(false);
      navigate(workspaceDestination(routeState?.returnTo), { replace: true });
    } catch (error) {
      if (version !== sessionVersion.current) return;
      if (isInvalidAuthSession(error)) setAuthenticatedUser(null);
      else notify("We couldn't check your sign-in. Check your connection and try again.", "error");
      setSessionUnavailable(false);
      setCheckingSession(false);
      if (pathname !== "/login") navigate("/login", { state: { returnTo: workspaceDestination(routeState?.returnTo) } });
    }
  };

  const signOut = async (destination: "/" | null) => {
    if (signOutPending.current) return;
    signOutPending.current = true;
    ++sessionVersion.current;
    setSigningOut(true);
    try {
      await cognitoSignOut();
      setAuthenticatedUser(null);
      setToast(null);
      if (destination) navigate(destination);
    } catch {
      notify("We couldn't sign you out. Please try again.", "error");
    } finally {
      signOutPending.current = false;
      setSigningOut(false);
      setCheckingSession(false);
    }
  };

  if ((checkingSession || signingOut) && !publicGuestPage && !matchPath(invitationAcceptancePath, pathname)) {
    return <LoadingState label={signingOut ? "Signing out..." : "Checking your sign-in..."} />;
  }

  const workspacePages: Record<Page, React.ReactNode> = {
    dashboard: <Dashboard go={go} />,
    events: <Events go={go} />,
    budget: <Budget />,
    expenses: <Expenses />,
    vendors: <Vendors onToast={notify} />,
    guests: <Guests onToast={notify} />,
    templates: <Templates />,
    tasks: <Tasks onToast={notify} />,
    timeline: <Timeline onToast={notify} />,
    documents: <Documents />,
    invitations: <Invitations />,
    coplanners: <CoPlanners />,
    alerts: <Alerts />,
    photos: <Photos onToast={notify} />,
    contracts: <Contracts />,
  };

  return (
    <>
      <Routes>
        <Route path="/gallery/:share" element={
          <Suspense fallback={<LoadingState label="Loading gallery…" />}><GuestGallery /></Suspense>
        } />
        <Route path="/timeline/:share" element={
          <Suspense fallback={<LoadingState label="Loading the schedule…" />}><GuestTimeline /></Suspense>
        } />
        <Route path="/rsvp/:token" element={
          <Suspense fallback={<LoadingState label="Loading your invitation…" />}><GuestRsvp /></Suspense>
        } />
        <Route path={invitationAcceptancePath} element={<AcceptInvitation
          authenticated={authenticated} checkingSession={checkingSession || signingOut}
          onAuthenticated={() => void refreshSession()} onSwitchAccount={() => void signOut(null)}
        />} />
        <Route path="/" element={<PublicRoute authenticated={authenticated} page="landing" onAuthenticated={enterWorkspace} />} />
        <Route path="/login" element={<PublicRoute authenticated={authenticated} page="login" onAuthenticated={enterWorkspace} />} />
        <Route path="/signup" element={<PublicRoute authenticated={authenticated} page="signup" onAuthenticated={enterWorkspace} />} />
        <Route
          path="/reset-password"
          element={<PublicRoute authenticated={authenticated} page="reset" onAuthenticated={enterWorkspace} />}
        />

        <Route
          path="/app"
          element={
            authenticatedUser ? <WorkspaceLayout key={authenticatedUser} accountId={authenticatedUser}
              onSignOut={() => void signOut("/")} onSessionExpired={onEventSessionExpired}
              onEventDeleted={() => notify("Event deleted successfully.")} />
              : sessionUnavailable ? <ErrorState message="We couldn't check your sign-in. Check your connection and try again."
                onRetry={() => { setCheckingSession(true); void refreshSession(); }} />
              : <Navigate to="/login" replace state={{ returnTo }} />
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          {(Object.keys(workspacePages) as Page[]).map(page => (
            <Route key={page} path={page} element={<EventWorkspace page={page}>{workspacePages[page]}</EventWorkspace>} />
          ))}
          <Route path="*" element={<Navigate to={pagePath("dashboard")} replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {toast && (toast.accountId === undefined || toast.accountId === authenticatedUser) && (
        <div
          className={`toast${toast.tone === "success" ? "" : ` toast-${toast.tone}`}`}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          <span aria-hidden="true">{toast.tone === "success" ? "✓" : "!"}</span>
          {toast.message}
        </div>
      )}
    </>
  );
}
