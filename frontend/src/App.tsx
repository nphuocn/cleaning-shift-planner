import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, isDemoBackend, type AuthUser, type Bootstrap } from './api';
import { ShiftDrawer } from './components/ShiftDrawer';
import { Badge, Spinner } from './components/ui';
import { ToastViewport, useToast } from './lib/toast';
import { AbsencePage } from './pages/AbsencePage';
import { ActivityPage } from './pages/ActivityPage';
import { LoginPage } from './pages/LoginPage';
import { MyDayPage } from './pages/MyDayPage';
import { PlannerPage } from './pages/PlannerPage';

type View = 'planner' | 'absences' | 'activity' | 'myday';

const THEME_KEY = 'cleanshift.theme';

/**
 * Whatever `data-theme` the host page had before we touched it.
 *
 * Some hosts (the published-artifact viewer, for one) stamp the root element
 * with the viewer's chosen theme. "Auto" has to put that stamp back rather
 * than delete it, otherwise the app would silently drop out of sync with the
 * surrounding page.
 */
const HOST_THEME = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-theme');

export function App() {
  const toast = useToast();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [view, setView] = useState<View>('planner');
  const [openShiftId, setOpenShiftId] = useState<number | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [resetting, setResetting] = useState(false);
  const [theme, setTheme] = useState<'auto' | 'light' | 'dark'>('auto');

  // --- theme ---------------------------------------------------------
  useEffect(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === 'light' || stored === 'dark') setTheme(stored);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (theme === 'auto') {
      if (HOST_THEME === null) {
        document.documentElement.removeAttribute('data-theme');
      } else {
        document.documentElement.setAttribute('data-theme', HOST_THEME);
      }
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
    try {
      if (theme === 'auto') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  // --- session restore -----------------------------------------------
  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((me) => {
        if (!cancelled) setUser(me);
      })
      .catch(() => {
        /* no valid session - show the sign-in screen */
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // --- bootstrap data -------------------------------------------------
  useEffect(() => {
    if (user === null) {
      setBootstrap(null);
      return;
    }
    let cancelled = false;
    api
      .bootstrap()
      .then((result) => {
        if (!cancelled) setBootstrap(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setUser(null);
          return;
        }
        toast.error(error, 'Could not load sites and staff');
      });
    return () => {
      cancelled = true;
    };
  }, [user, refreshKey, toast]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  function signOut(): void {
    api.setToken(null);
    setUser(null);
    setOpenShiftId(null);
    setView('planner');
  }

  async function resetDemo(): Promise<void> {
    setResetting(true);
    try {
      await api.resetDemo();
      toast.success('Demo data rebuilt', 'The fictitious dataset is back to its starting state.');
      setOpenShiftId(null);
      // The reset re-creates the rows, so re-read who we are.
      try {
        setUser(await api.me());
      } catch {
        signOut();
        return;
      }
      refresh();
    } catch (error) {
      toast.error(error, 'Could not reset the demo');
    } finally {
      setResetting(false);
    }
  }

  if (checkingSession) {
    return (
      <div className="login-wrap">
        <Spinner label="Starting the demo" />
      </div>
    );
  }

  if (user === null) {
    return (
      <>
        <LoginPage
          onSignedIn={(signedIn) => {
            setUser(signedIn);
            setView(signedIn.role === 'supervisor' ? 'planner' : 'myday');
          }}
        />
        <ToastViewport />
      </>
    );
  }

  const isSupervisor = user.role === 'supervisor';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            CS
          </span>
          <span>
            CleanShift
            <span className="brand-sub" style={{ display: 'block' }}>
              {isDemoBackend ? 'browser demo' : 'demo environment'}
            </span>
          </span>
        </div>

        <nav className="nav" aria-label="Main">
          {isSupervisor && (
            <>
              <button
                type="button"
                aria-current={view === 'planner' ? 'page' : undefined}
                onClick={() => setView('planner')}
              >
                Week plan
              </button>
              <button
                type="button"
                aria-current={view === 'absences' ? 'page' : undefined}
                onClick={() => setView('absences')}
              >
                Absences
              </button>
              <button
                type="button"
                aria-current={view === 'activity' ? 'page' : undefined}
                onClick={() => setView('activity')}
              >
                Activity
              </button>
            </>
          )}
          <button
            type="button"
            aria-current={view === 'myday' ? 'page' : undefined}
            onClick={() => setView('myday')}
          >
            My day
          </button>
          {!isSupervisor && (
            <button
              type="button"
              aria-current={view === 'absences' ? 'page' : undefined}
              onClick={() => setView('absences')}
            >
              Report absence
            </button>
          )}
        </nav>

        <div className="topbar-right">
          <button
            type="button"
            className="subtle tiny"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label="Toggle colour theme"
            title="Toggle light / dark"
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>

          {isSupervisor && bootstrap?.demo.reset_enabled === true && (
            <button type="button" className="tiny" disabled={resetting} onClick={() => void resetDemo()}>
              {resetting ? <Spinner label="Resetting" /> : 'Reset demo data'}
            </button>
          )}

          <div className="whoami">
            <strong>{user.full_name}</strong>
            <span>{user.role}</span>
          </div>
          <button type="button" className="subtle tiny" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      <div className="demo-banner">
        Demo environment
        <span>
          All people, customers and addresses are invented. Notifications are written to an in-app Outbox and
          never sent. {isDemoBackend ? 'This build runs entirely in your browser.' : 'Connected to the local PHP API.'}
        </span>
      </div>

      <main>
        {view === 'planner' && isSupervisor && (
          <PlannerPage
            currentUser={user}
            bootstrap={bootstrap}
            refreshKey={refreshKey}
            onOpenShift={setOpenShiftId}
            onChanged={refresh}
          />
        )}
        {view === 'absences' && (
          <AbsencePage
            currentUser={user}
            bootstrap={bootstrap}
            refreshKey={refreshKey}
            onOpenShift={setOpenShiftId}
            onChanged={refresh}
          />
        )}
        {view === 'activity' && isSupervisor && (
          <ActivityPage refreshKey={refreshKey} onOpenShift={setOpenShiftId} />
        )}
        {view === 'myday' && (
          <MyDayPage currentUser={user} refreshKey={refreshKey} onOpenShift={setOpenShiftId} />
        )}
        {view === 'planner' && !isSupervisor && (
          <div className="page">
            <Badge tone="warn">Planning is supervisor-only</Badge>
          </div>
        )}
      </main>

      {openShiftId !== null && (
        <ShiftDrawer
          shiftId={openShiftId}
          currentUser={user}
          onClose={() => setOpenShiftId(null)}
          onChanged={refresh}
        />
      )}

      <ToastViewport />
    </div>
  );
}
