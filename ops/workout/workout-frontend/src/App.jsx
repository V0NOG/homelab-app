import React, { useEffect, useMemo, useState, useContext, createContext, useRef } from "react";
import { api, setToken } from "./api";
import dayjs from "dayjs";
import Today from "./Today.jsx";
import Templates from "./Templates.jsx";
import Stats from "./Stats.jsx";
import Player from "./Player.jsx";
import { Button } from "./components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import ThemeToggle from "./components/ThemeToggle.jsx";

/* =========================================================
   Minimal themed toast system
   ========================================================= */
export const ToastCtx = createContext({ push: () => {}, remove: () => {} });

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  function push({ title, description = "", variant = "info", duration = 3800 }) {
    const id = Math.random().toString(36).slice(2);
    setItems((arr) => [...arr, { id, title, description, variant }]);
    setTimeout(() => remove(id), duration);
    return id;
  }
  function remove(id) { setItems((arr) => arr.filter((t) => t.id !== id)); }
  return (
    <ToastCtx.Provider value={{ push, remove }}>
      {children}
      <ToastViewport items={items} onClose={remove} />
    </ToastCtx.Provider>
  );
}
export function useToast() { return useContext(ToastCtx); }
function ToastViewport({ items, onClose }) {
  return (
    <>
      <style>{`@keyframes toast-in{from{transform:translateY(-8px);opacity:0}to{transform:translateY(0);opacity:1}}`}</style>
      <div className="pointer-events-none fixed top-4 right-4 z-50 flex w-[min(100%,420px)] flex-col gap-2">
        {items.map((t) => {
          const palette =
            t.variant === "error" ? "border-red-500/40 bg-red-500/10"
            : t.variant === "success" ? "border-emerald-500/40 bg-emerald-500/10"
            : "border-blue-500/40 bg-blue-500/10";
          return (
            <div key={t.id} className={`pointer-events-auto rounded-xl border p-4 shadow-lg backdrop-blur-sm ring-1 ring-black/5 animate-[toast-in_180ms_ease-out] ${palette}`} role="status">
              <div className="flex items-start gap-3">
                <div className="mt-1 h-2 w-2 shrink-0 rounded-full bg-foreground/70" />
                <div className="min-w-0">
                  <div className="font-medium leading-5">{t.title}</div>
                  {t.description ? <div className="small text-muted-foreground mt-0.5 whitespace-pre-line">{t.description}</div> : null}
                </div>
                <button onClick={() => onClose(t.id)} className="ml-auto shrink-0 rounded-md border border-border/80 bg-background px-2 py-1 text-xs hover:bg-muted">Close</button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/* =========================================================
   Small helpers
   ========================================================= */
function initialsOf(user) {
  const f = (user?.firstName || "").trim();
  const l = (user?.lastName || "").trim();
  const e = (user?.email || "").trim();
  if (f || l) return `${(f[0] || "").toUpperCase()}${(l[0] || "").toUpperCase() || ""}` || (e[0] || "?").toUpperCase();
  return (e[0] || "?").toUpperCase();
}
function useClickAway(ref, onAway) {
  useEffect(() => {
    function onDoc(e) {
      if (!ref.current) return;
      if (!ref.current.contains(e.target)) onAway();
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [ref, onAway]);
}

/* =========================================================
   Avatar Dropdown + Profile Dialog
   ========================================================= */
function AvatarDropdown({ user, onLogout, onOpenProfile }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  useClickAway(rootRef, () => setOpen(false));
  const label = initialsOf(user);

  return (
    <div ref={rootRef} className="relative">
      <button
        className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-input bg-muted text-sm font-semibold"
        onClick={() => setOpen((s) => !s)}
        aria-haspopup="menu"
        aria-expanded={open ? "true" : "false"}
      >
        {label}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-64 rounded-xl border border-border bg-popover shadow-lg ring-1 ring-black/5 p-2"
        >
          <div className="px-3 py-2 text-xs text-muted-foreground">
            Signed in as <span className="font-medium">{user?.email}</span>
          </div>
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onOpenProfile(); }}
            className="w-full text-left px-3 py-2 rounded-lg hover:bg-muted transition"
          >
            Profile
          </button>
          <div className="my-2 border-t border-border" />
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onLogout(); }}
            className="w-full text-left px-3 py-2 rounded-lg hover:bg-muted transition text-red-600"
          >
            Logout
          </button>
        </div>
      )}
    </div>
  );
}

function ProfileDialog({ open, onClose, user, onSave }) {
  const { push: toast } = useToast();
  const [firstName, setFirst] = useState(user?.firstName || "");
  const [lastName, setLast] = useState(user?.lastName || "");
  const [tz, setTz] = useState(user?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setFirst(user?.firstName || "");
      setLast(user?.lastName || "");
      setTz(user?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    }
  }, [open, user]);

  async function save() {
    try {
      setSaving(true);
      const patch = { firstName: firstName.trim(), lastName: lastName.trim(), tz: tz.trim() };
      const updated = await api.updateMe(patch);
      await onSave(updated);
      toast({ title: "Profile updated", variant: "success" });
      onClose();
    } catch (e) {
      toast({ title: "Update failed", description: e?.message || "Please try again.", variant: "error" });
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="absolute inset-0 grid place-items-center px-3">
        <div className="w-full max-w-lg rounded-2xl border border-border bg-background shadow-xl p-6 md:p-7">
          <div className="text-lg font-semibold mb-4">Your Profile</div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>First name</Label>
              <Input value={firstName} onChange={(e) => setFirst(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Last name</Label>
              <Input value={lastName} onChange={(e) => setLast(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            <div className="space-y-2">
              <Label>Email</Label>
              <Input value={user?.email || ""} disabled />
              <div className="small text-muted-foreground">Email changes aren’t supported here.</div>
            </div>
            <div className="space-y-2">
              <Label>Timezone</Label>
              <div className="flex gap-2">
                <Input value={tz} onChange={(e) => setTz(e.target.value)} className="flex-1" />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")}
                >
                  Use browser
                </Button>
              </div>
            </div>
          </div>

          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* =========================================================
   App Shell
   ========================================================= */
export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [tab, setTab] = useState("today");
  const [profileOpen, setProfileOpen] = useState(false);
  const [appSwitcherOpen, setAppSwitcherOpen] = useState(false);

  useEffect(() => {
    (async () => {
      const params = new URLSearchParams(String(window.location.hash || '').replace(/^#/, ''));
      const piMediaToken = params.get('pimedia_token') || '';
      if (piMediaToken) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
        try {
          const result = await api.piMediaToken(piMediaToken);
          setToken(result.token);
          setUser(result.user);
          return;
        } catch {
          setToken('');
        } finally {
          setAuthReady(true);
        }
        return;
      }
      const t = localStorage.getItem("token");
      if (!t) { setAuthReady(true); return; }
      try {
        setUser(await api.me());
      } catch {
        setToken("");
        setUser(null);
      } finally {
        setAuthReady(true);
      }
    })();
  }, []);

  function piMediaUrl(tab = '') {
    const host = window.location.hostname || 'pimedia.local';
    return `http://${host}:8009/${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`;
  }

  async function handleAuth(payload, mode) {
    const res =
      mode === "login"
        ? await api.login(payload.email, payload.password)
        : await api.register(payload);
    setToken(res.token);
    setUser(res.user);
  }
  function logout() {
    setToken("");
    setUser(null);
  }

  return (
    <ToastProvider>
      <div className="container pb-safe-b">
        {user && (
          <header
            className="
              app-header sticky top-0 z-10 hidden sm:flex items-center gap-3 pb-3
              backdrop-blur supports-[backdrop-filter]:bg-background/60
            "
          >
            <div className="text-lg md:text-xl font-extrabold shrink-0">
              Octa<span className="text-primary">Rep</span>
            </div>

            {/* Desktop/Tablet Tabs (hidden on mobile; mobile gets bottom bar) */}
            <div className="hidden sm:block">
              <Tabs value={tab} onValueChange={setTab} className="ml-1">
                <TabsList
                  className="
                    overflow-x-auto no-scrollbar whitespace-nowrap
                    rounded-xl
                  "
                >
                  <TabsTrigger value="today">Today</TabsTrigger>
                  <TabsTrigger value="player">Player</TabsTrigger>
                  <TabsTrigger value="templates">Templates</TabsTrigger>
                  <TabsTrigger value="stats">Stats</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            <div className="flex-1" />

            <button className="octa-back-pimedia" onClick={() => { window.location.href = piMediaUrl('activity'); }} aria-label="Back to PiMedia Home">
              <MobileIcon name="activity" />
              <span>Back to PiMedia</span>
            </button>

            <ThemeToggle />

            {/* Avatar dropdown */}
            <div className="ml-1">
              <AvatarDropdown
                user={user}
                onLogout={logout}
                onOpenProfile={() => setProfileOpen(true)}
              />
            </div>
          </header>
        )}

        {user && (
          <header className="octa-mobile-top sm:hidden">
            <button className="octa-mobile-brand" onClick={() => setAppSwitcherOpen(true)}>
              <small>{dayjs().format("dddd · MMMM D")}</small>
              <strong>Workout</strong>
            </button>
            <span>
              <button className="octa-mobile-back-pimedia" onClick={() => { window.location.href = piMediaUrl('activity'); }} aria-label="Back to PiMedia"><MobileIcon name="activity" /></button>
              <button onClick={() => setAppSwitcherOpen(true)} aria-label="Go somewhere else"><MobileIcon name="apps" /></button>
              <button onClick={() => { window.location.href = piMediaUrl('settings'); }} aria-label="Open settings"><MobileIcon name="settings" /></button>
            </span>
          </header>
        )}

        {!authReady ? (
          <div className="min-h-screen grid place-items-center"><div className="card p-6 text-center"><strong>Connecting to PiMedia…</strong><div className="small mt-2">Using your current account securely.</div></div></div>
        ) : !user ? (
          <AuthCard onAuth={handleAuth} />
        ) : (
          <main className="stack mt-3 md:mt-4 mb-[calc(env(safe-area-inset-bottom)+78px)] sm:mb-4">
            {tab === "today" && (
              <section className="octa-mobile-hero sm:hidden">
                <small>Today’s training</small>
                <h1>Train now. Review the numbers later.</h1>
                <p>Your session, progress and rest timing stay together in one focused view.</p>
                <button onClick={() => document.querySelector("main .card")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Open today’s plan</button>
              </section>
            )}
            {tab === "today" && <Today />}
            {tab === "player" && <Player />}
            {tab === "templates" && <Templates />}
            {tab === "stats" && <Stats />}
            <div className="small">Today: {dayjs().format("YYYY-MM-DD")}</div>
          </main>
        )}

        <ProfileDialog
          open={!!profileOpen}
          onClose={() => setProfileOpen(false)}
          user={user}
          onSave={(u) => setUser(u)}
        />

        {/* ===== Mobile Bottom Tab Bar (phones only) ===== */}
        {user && (
          <nav
            className="
              sm:hidden fixed bottom-0 left-0 right-0 z-20
              border-t border-border bg-card/95 backdrop-blur
              pb-safe-b
            "
          >
            <div className="octa-mobile-nav-grid">
              <MobileTabButton icon="today" label="Today" active={tab==="today"} onClick={()=>setTab("today")} />
              <MobileTabButton icon="player" label="Player" active={tab==="player"} onClick={()=>setTab("player")} />
              <MobileTabButton icon="templates" label="Plans" active={tab==="templates"} onClick={()=>setTab("templates")} />
              <MobileTabButton icon="stats" label="Stats" active={tab==="stats"} onClick={()=>setTab("stats")} />
            </div>
          </nav>
        )}

        {user && appSwitcherOpen && (
          <div className="octa-app-sheet sm:hidden" onClick={(event) => event.target === event.currentTarget && setAppSwitcherOpen(false)}>
            <section>
              <header><span><small>PiMedia</small><strong>Go somewhere else</strong><p>Open another workspace on your server.</p></span><button onClick={() => setAppSwitcherOpen(false)} aria-label="Close">×</button></header>
              <div>
                {[
                  ["Home", "activity"], ["Torrents", "torrent_cinema"], ["Music", "music_cinema"],
                  ["Books", "books"], ["Manga", "manga_cinema"], ["Offline", "offline"],
                  ["Files", "files"], ["Workout", "workout"], ["Settings", "settings"],
                ].map(([label, destination]) => (
                  <button key={destination} className={destination === "workout" ? "active" : ""} onClick={() => {
                    if (destination === "workout") return setAppSwitcherOpen(false);
                    window.location.href = piMediaUrl(destination);
                  }}><span><MobileIcon name={destination} /></span><strong>{label}</strong><small>{destination === "workout" ? "You are here" : "Open workspace"}</small></button>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </ToastProvider>
  );
}

function MobileIcon({ name }) {
  if (name === "apps") return <svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="14" width="6.5" height="6.5" rx="1.5"/></svg>;
  if (name === "settings") return <svg viewBox="0 0 24 24"><path d="M9.5 3.8 10 2h4l.5 1.8a8.5 8.5 0 0 1 1.7.7L18 3.6l2.8 2.8-.9 1.8c.3.5.5 1.1.7 1.7l1.9.6v4l-1.9.5a8.5 8.5 0 0 1-.7 1.7l.9 1.8-2.8 2.8-1.8-.9a8.5 8.5 0 0 1-1.7.7L14 22h-4l-.5-1.9a8.5 8.5 0 0 1-1.7-.7l-1.8.9-2.8-2.8.9-1.8a8.5 8.5 0 0 1-.7-1.7l-1.9-.5v-4l1.9-.6c.2-.6.4-1.2.7-1.7l-.9-1.8L6 3.6l1.8.9a8.5 8.5 0 0 1 1.7-.7Z"/><circle cx="12" cy="12" r="3"/></svg>;
  if (name === "activity") return <svg viewBox="0 0 24 24"><path d="m3.5 11 8.5-7.5 8.5 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6"/></svg>;
  if (name === "torrent_cinema") return <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="m10 8 6 4-6 4Z"/></svg>;
  if (name === "music_cinema") return <svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>;
  if (name === "books") return <svg viewBox="0 0 24 24"><path d="M4 5.5A3.5 3.5 0 0 1 7.5 2H12v18H7.5A3.5 3.5 0 0 0 4 23ZM20 5.5A3.5 3.5 0 0 0 16.5 2H12v18h4.5A3.5 3.5 0 0 1 20 23Z"/></svg>;
  if (name === "manga_cinema") return <svg viewBox="0 0 24 24"><rect x="3.5" y="3" width="7" height="18" rx="2"/><rect x="13.5" y="3" width="7" height="18" rx="2"/><path d="M7 7h.01M17 7h.01M7 17h.01M17 17h.01"/></svg>;
  if (name === "offline") return <svg viewBox="0 0 24 24"><path d="M12 3v11m0 0-4-4m4 4 4-4M5 19h14"/></svg>;
  if (name === "files") return <svg viewBox="0 0 24 24"><path d="M3 7.5h7l2-3h9v15H3Z"/><path d="M3 8h18"/></svg>;
  if (name === "workout") return <svg viewBox="0 0 24 24"><path d="M20.8 5.8a5.4 5.4 0 0 0-7.7 0L12 7l-1.1-1.2a5.4 5.4 0 0 0-7.7 7.6L12 22l8.8-8.6a5.4 5.4 0 0 0 0-7.6Z"/><path d="M6.5 12h3l1.2-2.5 2.1 5 1.2-2.5h3.5"/></svg>;
  if (name === "today") return <svg viewBox="0 0 24 24"><path d="M4 6h16v14H4zM8 3v6M16 3v6M4 10h16"/></svg>;
  if (name === "player") return <svg viewBox="0 0 24 24"><path d="M4 10v4M20 10v4M7 8v8M17 8v8M7 12h10M2 9v6M22 9v6"/></svg>;
  if (name === "templates") return <svg viewBox="0 0 24 24"><path d="M5 3h14v18H5zM8 7h8M8 11h8M8 15h5"/></svg>;
  return <svg viewBox="0 0 24 24"><path d="M4 19V9M10 19V4M16 19v-7M22 19V7"/></svg>;
}

function MobileTabButton({ icon, label, active, onClick }) {
  return (
    <button
      onClick={onClick}
      className={active ? "active" : ""}
      aria-pressed={active}
    >
      <MobileIcon name={icon} /><span>{label}</span>
    </button>
  );
}

/* =========================================================
   Auth Card (unchanged logic, touch-friendly tweaks)
   ========================================================= */

function AuthCard({ onAuth }) {
  const { push: toast } = useToast();
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirst] = useState("");
  const [lastName, setLast] = useState("");
  const [confirm, setConfirm] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const [showForgot, setShowForgot] = useState(false);
  const [loading, setLoading] = useState(false);
  const [inlineError, setInlineError] = useState("");
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);

  const authInputClass = [
    "auth-input h-12 rounded-2xl",
    "border border-input bg-background text-foreground",
    "placeholder:text-muted-foreground",
    "shadow-sm",
    "focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:border-ring"
  ].join(" ");

  function strengthScore(pw) {
    let score = 0;
    const len = pw.length;
    const hasLower = /[a-z]/.test(pw);
    const hasUpper = /[A-Z]/.test(pw);
    const hasNum = /\d/.test(pw);
    const hasSym = /[^A-Za-z0-9]/.test(pw);
    const kinds = [hasLower, hasUpper, hasNum, hasSym].filter(Boolean).length;
    if (len >= 8) score++;
    if (len >= 12) score++;
    if (kinds >= 2) score++;
    if (kinds >= 3) score++;
    return Math.min(4, score);
  }
  const strength = strengthScore(password);
  const strengthLabel = strength <= 1 ? "Weak" : strength === 2 ? "Fair" : strength === 3 ? "Good" : "Strong";

  const canRegister =
    mode === "register" &&
    firstName.trim() &&
    lastName.trim() &&
    email.includes("@") &&
    password.length >= 8 &&
    confirm === password &&
    strength >= 2;

  async function doAuth() {
    if (loading) return;
    setInlineError("");
    try {
      setLoading(true);
      if (mode === "login") {
        if (!email || !password) throw new Error("Enter email and password.");
        await onAuth({ email, password }, "login");
        toast({ title: "Welcome back!", description: "You’re now signed in.", variant: "success" });
      } else {
        if (!canRegister) throw new Error("Please complete all fields and meet password requirements.");
        await onAuth({ firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim(), password, tz }, "register");
        toast({ title: "Account created", description: `Hi ${firstName}!`, variant: "success" });
      }
    } catch (e) {
      const msg = e?.message || "Something went wrong.";
      setInlineError(msg);
      toast({ title: mode === "login" ? "Sign-in failed" : "Could not create account", description: msg, variant: "error" });
    } finally {
      setLoading(false);
    }
  }
  async function doForgot() {
    if (!resetEmail || loading) return;
    setInlineError("");
    try {
      setLoading(true);
      await api.requestPasswordReset(resetEmail);
      toast({ title: "Reset link", description: "If the email exists, a reset URL was generated (check backend console in dev).", variant: "info" });
      setShowForgot(false);
    } catch (e) {
      const msg = e?.message || "Request failed.";
      setInlineError(msg);
      toast({ title: "Could not send reset", description: msg, variant: "error" });
    } finally {
      setLoading(false);
    }
  }
  function onKeyDown(e) { if (e.key === "Enter" && !showForgot) doAuth(); }

  return (
    <div className="min-h-screen grid place-items-center px-2">
      <style>{`.auth-input:-webkit-autofill,.auth-input:-webkit-autofill:hover,.auth-input:-webkit-autofill:focus{-webkit-box-shadow:0 0 0px 1000px hsl(var(--background)) inset!important;box-shadow:0 0 0px 1000px hsl(var(--background)) inset!important;-webkit-text-fill-color:hsl(var(--foreground))!important;caret-color:hsl(var(--foreground))!important}`}</style>
      <div className="card w-full max-w-md p-5 md:p-8 space-y-5" onKeyDown={onKeyDown}>
        <div className="space-y-1">
          <div className="text-2xl font-extrabold tracking-tight">Welcome to <span className="text-primary">OctaRep</span></div>
          <p className="small">Simple daily workout tracking — targets, sets, and streaks.</p>
        </div>

        {inlineError ? <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm">{inlineError}</div> : null}

        {!showForgot ? (
          <>
            <div className="inline-flex h-10 items-center rounded-lg border border-input bg-muted px-1">
              <button type="button" onClick={() => setMode("login")} className={["px-3 py-1.5 rounded-md text-sm font-medium transition", mode === "login" ? "bg-background text-foreground shadow-sm border border-input" : "text-muted-foreground"].join(" ")}>Log in</button>
              <button type="button" onClick={() => setMode("register")} className={["px-3 py-1.5 rounded-md text-sm font-medium transition", mode === "register" ? "bg-background text-foreground shadow-sm border border-input" : "text-muted-foreground"].join(" ")}>Create account</button>
            </div>

            {mode === "register" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="first">First name</Label>
                  <Input id="first" autoComplete="given-name" value={firstName} onChange={(e) => setFirst(e.target.value)} className={authInputClass} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="last">Last name</Label>
                  <Input id="last" autoComplete="family-name" value={lastName} onChange={(e) => setLast(e.target.value)} className={authInputClass} />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="email">{mode === "register" ? "Email address" : "Email"}</Label>
              <Input id="email" type="email" placeholder="you@example.com" autoComplete={mode === "register" ? "email" : "username"} value={email} onChange={(e) => setEmail(e.target.value)} className={authInputClass} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" placeholder="••••••••" autoComplete={mode === "register" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} className={authInputClass} />
              {mode === "register" && (
                <div className="space-y-1">
                  <div className="h-2 w-full rounded-full bg-[var(--secondary)] border border-border overflow-hidden">
                    <div className={["h-full transition-all", strength <= 1 ? "bg-red-500" : strength === 2 ? "bg-yellow-500" : strength === 3 ? "bg-green-500" : "bg-emerald-500"].join(" ")} style={{ width: `${(strength / 4) * 100}%` }} />
                  </div>
                  <div className="small text-muted-foreground">
                    Strength: <span className="font-medium">{strengthLabel}</span>{" "}
                    <span className="opacity-80">
                      {password.length < 8 ? "• Use 8+ characters. " : ""}
                      {!/[A-Z]/.test(password) ? "• Add uppercase. " : ""}
                      {!/\d/.test(password) ? "• Add a number. " : ""}
                      {!/[^A-Za-z0-9]/.test(password) ? "• Add a symbol. " : ""}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {mode === "register" && (
              <div className="space-y-2">
                <Label htmlFor="confirm">Confirm password</Label>
                <Input id="confirm" type="password" placeholder="Match your password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className={authInputClass} />
                {confirm && confirm !== password && <div className="small text-red-600">Passwords do not match.</div>}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <Button className="flex-1 shadow-sm active:scale-[.99]" onClick={doAuth} disabled={loading || (mode === "register" && !canRegister)}>
                {loading ? "Please wait…" : mode === "register" ? "Create account" : "Log in"}
              </Button>
              {mode === "login" && (
                <Button variant="outline" className="flex-1" onClick={() => setShowForgot(true)} disabled={loading}>
                  Forgot password
                </Button>
              )}
            </div>
          </>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="resetEmail">Reset email</Label>
              <Input id="resetEmail" type="email" placeholder="you@example.com" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} className={authInputClass} />
            </div>
            <div className="flex gap-2">
              <Button onClick={doForgot} disabled={loading}>Send reset</Button>
              <Button variant="outline" onClick={() => setShowForgot(false)} disabled={loading}>Back</Button>
            </div>
          </div>
        )}

        <div className="small text-center text-muted-foreground">Be kind to your future self.</div>
      </div>
    </div>
  );
}
