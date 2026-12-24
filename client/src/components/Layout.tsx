import {
  type CSSProperties,
  ReactNode,
  Suspense,
  useEffect,
  lazy,
  useState,
} from "react";
import { useSpacingGuard } from "@/lib/useSpacingGuard";
import { Link, useLocation } from "wouter";
import {
  Menu,
  BarChart3,
  CheckCircle2,
  TrendingUp,
  Sun,
  Moon,
  LayoutDashboard,
  StickyNote,
  FileText,
  History,
  Brain,
  Wifi,
  UserCircle2,
  CalendarDays,
  ListChecks,
  Sparkles,
  Sheet,
  Settings,
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  Globe,
  ClipboardX,
  PenLine,
  Zap,
  FlaskConical,
  Target,
  Clock,
  LayoutGrid,
  BookOpen,
  Layers,
  X,
} from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { NotificationBell, NotificationInboxSync } from "./NotificationBell";
import { GlobalSearch, SearchButton } from "./GlobalSearch";
import { FontSizeControl, useFontScale } from "./FontSizeControl";
// changelog (51 KB de dados) só entra no bundle quando o modal abre
const ChangelogModal = lazy(() =>
  import("./ChangelogModal").then((m) => ({ default: m.ChangelogModal })),
);
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { trpc } from "@/lib/trpc";

declare const __APP_VERSION__: string;

// A linguagem visual do layout focado: Apple-like, sem alterar o clássico.
// A linguagem visual do layout focado: Apple-like, sem alterar o clássico.
const FOCUSED_LIGHT: Record<string, string> = {
  "--background": "#f5f5f7",
  "--foreground": "#1d1d1f",
  "--card": "#ffffff",
  "--card-foreground": "#1d1d1f",
  "--popover": "#ffffff",
  "--popover-foreground": "#1d1d1f",
  "--secondary": "#ececef",
  "--secondary-foreground": "#1d1d1f",
  "--muted": "#ececef",
  "--muted-foreground": "#6e6e73",
  "--accent": "#e8e8ed",
  "--accent-foreground": "#1d1d1f",
  "--destructive": "#d70015",
  "--destructive-foreground": "#ffffff",
  "--border": "#e0e0e5",
  "--input": "#e0e0e5",
  "--ring": "#0066cc",
  "--primary": "#0066cc",
  "--primary-foreground": "#ffffff",
  "--sidebar": "#f5f5f7",
  "--sidebar-foreground": "#1d1d1f",
  "--sidebar-primary": "#0066cc",
  "--sidebar-primary-foreground": "#ffffff",
  "--sidebar-accent": "#e8e8ed",
  "--sidebar-accent-foreground": "#1d1d1f",
  "--sidebar-border": "#e0e0e5",
  "--sidebar-ring": "#0066cc",
  "--app-bg": "#f5f5f7",
  "--app-fg": "#1d1d1f",
  "--card-bg": "#ffffff",
  "--card-border": "#e0e0e5",
  "--muted-text": "#6e6e73",
  "--stat-bg": "#ececef",
  "--input-bg": "#f5f5f7",
  "--header-bg": "rgba(245,245,247,0.94)",
  "--sidebar-bg": "#f5f5f7",
  "--sidebar-fg": "#1d1d1f",
  "--sidebar-border-color": "#e0e0e5",
  "--primary-bg-subtle": "rgba(0,102,204,0.10)",
  "--primary-border": "rgba(0,102,204,0.26)",
  "--mentor-accent":
    "color-mix(in srgb, var(--primary) 55%, var(--foreground))",
  "--primary-shadow": "rgba(0,102,204,0.18)",
  "--gold": "#0066cc",
  "--gold-light": "#0071e3",
  "--gold-dark": "#0055aa",
  "--accent-amber": "#0066cc",
  "--sidebar-active-bg": "rgba(0,102,204,0.10)",
  "--sidebar-active-fg": "#0066cc",
  "--sidebar-active-border": "rgba(0,102,204,0.20)",
  "--primary-rgb": "0, 102, 204",
  "--color-background": "#f5f5f7",
  "--color-foreground": "#1d1d1f",
  "--color-card": "#ffffff",
  "--color-card-foreground": "#1d1d1f",
  "--color-popover": "#ffffff",
  "--color-popover-foreground": "#1d1d1f",
  "--color-primary": "#0066cc",
  "--color-primary-foreground": "#ffffff",
  "--color-secondary": "#ececef",
  "--color-secondary-foreground": "#1d1d1f",
  "--color-muted": "#ececef",
  "--color-muted-foreground": "#6e6e73",
  "--color-accent": "#e8e8ed",
  "--color-accent-foreground": "#1d1d1f",
  "--color-border": "#e0e0e5",
  "--color-input": "#e0e0e5",
  "--color-ring": "#0066cc",
  "--color-sidebar": "#f5f5f7",
  "--color-sidebar-foreground": "#1d1d1f",
  "--color-sidebar-primary": "#0066cc",
  "--color-sidebar-primary-foreground": "#ffffff",
  "--color-sidebar-accent": "#e8e8ed",
  "--color-sidebar-accent-foreground": "#1d1d1f",
  "--color-sidebar-border": "#e0e0e5",
  "--color-sidebar-ring": "#0066cc",
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", sans-serif',
};

const FOCUSED_DARK: Record<string, string> = {
  "--background": "#000000",
  "--foreground": "#f5f5f7",
  "--card": "#1c1c1e",
  "--card-foreground": "#f5f5f7",
  "--popover": "#1c1c1e",
  "--popover-foreground": "#f5f5f7",
  "--secondary": "#2c2c2e",
  "--secondary-foreground": "#f5f5f7",
  "--muted": "#2c2c2e",
  "--muted-foreground": "#a1a1a6",
  "--accent": "#2c2c2e",
  "--accent-foreground": "#f5f5f7",
  "--destructive": "#ff453a",
  "--destructive-foreground": "#ffffff",
  "--border": "#38383a",
  "--input": "#38383a",
  "--ring": "#2997ff",
  "--primary": "#2997ff",
  "--primary-foreground": "#000000",
  "--sidebar": "#161618",
  "--sidebar-foreground": "#f5f5f7",
  "--sidebar-primary": "#2997ff",
  "--sidebar-primary-foreground": "#000000",
  "--sidebar-accent": "#2c2c2e",
  "--sidebar-accent-foreground": "#f5f5f7",
  "--sidebar-border": "#38383a",
  "--sidebar-ring": "#2997ff",
  "--app-bg": "#000000",
  "--app-fg": "#f5f5f7",
  "--card-bg": "#1c1c1e",
  "--card-border": "#38383a",
  "--muted-text": "#a1a1a6",
  "--stat-bg": "#2c2c2e",
  "--input-bg": "#000000",
  "--header-bg": "rgba(0,0,0,0.82)",
  "--sidebar-bg": "#161618",
  "--sidebar-fg": "#f5f5f7",
  "--sidebar-border-color": "#38383a",
  "--primary-bg-subtle": "rgba(41,151,255,0.16)",
  "--primary-border": "rgba(41,151,255,0.32)",
  "--mentor-accent":
    "color-mix(in srgb, var(--primary) 55%, var(--foreground))",
  "--primary-shadow": "rgba(41,151,255,0.24)",
  "--gold": "#2997ff",
  "--gold-light": "#40a9ff",
  "--gold-dark": "#1f6feb",
  "--accent-amber": "#2997ff",
  "--sidebar-active-bg": "rgba(41,151,255,0.16)",
  "--sidebar-active-fg": "#2997ff",
  "--sidebar-active-border": "rgba(41,151,255,0.32)",
  "--primary-rgb": "41, 151, 255",
  "--color-background": "#000000",
  "--color-foreground": "#f5f5f7",
  "--color-card": "#1c1c1e",
  "--color-card-foreground": "#f5f5f7",
  "--color-popover": "#1c1c1e",
  "--color-popover-foreground": "#f5f5f7",
  "--color-primary": "#2997ff",
  "--color-primary-foreground": "#000000",
  "--color-secondary": "#2c2c2e",
  "--color-secondary-foreground": "#f5f5f7",
  "--color-muted": "#2c2c2e",
  "--color-muted-foreground": "#a1a1a6",
  "--color-accent": "#2c2c2e",
  "--color-accent-foreground": "#f5f5f7",
  "--color-border": "#38383a",
  "--color-input": "#38383a",
  "--color-ring": "#2997ff",
  "--color-sidebar": "#161618",
  "--color-sidebar-foreground": "#f5f5f7",
  "--color-sidebar-primary": "#2997ff",
  "--color-sidebar-primary-foreground": "#000000",
  "--color-sidebar-accent": "#2c2c2e",
  "--color-sidebar-accent-foreground": "#f5f5f7",
  "--color-sidebar-border": "#38383a",
  "--color-sidebar-ring": "#2997ff",
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", sans-serif',
};

const NAV_GROUPS = [
  {
    label: "Foco",
    items: [
      { path: "/", label: "Início", icon: LayoutDashboard },
      { path: "/plan", label: "Plano", icon: Target },
      { path: "/question-session", label: "Treinos", icon: ListChecks },
      { path: "/mentor", label: "Mentor IA", icon: Sparkles },
    ],
  },
  {
    label: "Estudos",
    items: [
      { path: "/disciplines", label: "Disciplinas", icon: BarChart3 },
      { path: "/revisions", label: "Revisões", icon: Clock },
      { path: "/sessions", label: "Sessões", icon: History },
      { path: "/calendar", label: "Calendário", icon: CalendarDays },
      { path: "/mock-exams", label: "Simulados", icon: ClipboardX },
      { path: "/statistics", label: "Estatísticas", icon: TrendingUp },
    ],
  },
  {
    label: "Conteúdo",
    items: [
      { path: "/ler", label: "Ler", icon: FileText },
      { path: "/flashcards", label: "Flashcards", icon: Brain },
      { path: "/notes", label: "Anotações", icon: StickyNote },
      { path: "/edital", label: "Editais", icon: Sheet },
    ],
  },
  {
    label: "Sistema",
    items: [
      { path: "/lab", label: "Treino adaptativo", icon: FlaskConical },
      { path: "/sync", label: "Sync & Backup", icon: Wifi },
    ],
  },
];

// Visão focada: três destinos principais. Ferramentas ficam no hub Estudar.
const FOCUSED_NAV_GROUPS = [
  {
    label: "Hoje",
    items: [
      { path: "/", label: "Início", icon: LayoutDashboard },
      { path: "/plan", label: "Plano", icon: Target },
      { path: "/calendar", label: "Calendário", icon: CalendarDays },
    ],
  },
  {
    label: "Aprender",
    items: [
      { path: "/study", label: "Estudar", icon: BookOpen },
      { path: "/ler", label: "Ler", icon: FileText },
      { path: "/mentor", label: "Mentor IA", icon: Sparkles },
    ],
  },
  {
    label: "Sistema",
    items: [
      { path: "/sessions", label: "Sessões", icon: History },
      { path: "/statistics", label: "Estatísticas", icon: TrendingUp },
      { path: "/sync", label: "Sync & Backup", icon: Wifi },
    ],
  },
];

// Flat list for mobile bottom bar — only the most-used 4 items + "More"
const MOBILE_PRIMARY = [
  { path: "/", label: "Início", icon: LayoutDashboard },
  { path: "/question-session", label: "Treinos", icon: ListChecks },
  { path: "/mentor", label: "Mentor IA", icon: Sparkles },
  { path: "/calendar", label: "Calendário", icon: CalendarDays },
];

const MOBILE_SECONDARY = [
  {
    path: "/plan",
    label: "Plano",
    icon: Target,
    color: "#f97316",
  },
  {
    path: "/disciplines",
    label: "Disciplinas",
    icon: BarChart3,
    color: "#3b82f6",
  },
  {
    path: "/revisions",
    label: "Revisões",
    icon: Clock,
    color: "#0ea5e9",
  },
  {
    path: "/statistics",
    label: "Estatísticas",
    icon: TrendingUp,
    color: "#10b981",
  },
  { path: "/flashcards", label: "Flashcards", icon: Brain, color: "#f59e0b" },
  { path: "/notes", label: "Anotações", icon: StickyNote, color: "#8b5cf6" },
  { path: "/edital", label: "Editais", icon: Sheet, color: "#ec4899" },
  {
    path: "/mock-exams",
    label: "Simulados",
    icon: ListChecks,
    color: "#6366f1",
  },
  { path: "/sync", label: "Sincronizar", icon: Wifi, color: "#06b6d4" },
  { path: "/profile", label: "Perfil", icon: UserCircle2, color: "#64748b" },
];

// Mobile no layout focado: hub Estudar no lugar de Treinos.
const FOCUSED_MOBILE_PRIMARY = [
  { path: "/", label: "Hoje", icon: LayoutDashboard },
  { path: "/plan", label: "Plano", icon: Target },
  { path: "/study", label: "Estudar", icon: BookOpen },
  { path: "/mentor", label: "Mentor IA", icon: Sparkles },
];

const FOCUSED_MOBILE_SECONDARY = [
  {
    path: "/calendar",
    label: "Calendário",
    icon: CalendarDays,
    color: "#0ea5e9",
  },
  {
    path: "/mock-exams",
    label: "Simulados",
    icon: ClipboardX,
    color: "#8b5cf6",
  },
  {
    path: "/statistics",
    label: "Estatísticas",
    icon: TrendingUp,
    color: "#10b981",
  },
  { path: "/sync", label: "Sincronizar", icon: Wifi, color: "#06b6d4" },
  { path: "/profile", label: "Perfil", icon: UserCircle2, color: "#64748b" },
];

function isActivePath(location: string, path: string) {
  if (path === "/") return location === "/";
  return location === path || location.startsWith(path + "/");
}

function SoeLogo({ size = 28 }: { size?: number }) {
  return (
    <div
      className="rounded-lg flex items-center justify-center flex-shrink-0 border border-primary/20 bg-card shadow-sm"
      style={{
        width: size,
        height: size,
        color: "var(--primary)",
      }}
    >
      <svg
        width={Math.round(size * 0.5)}
        height={Math.round(size * 0.5)}
        viewBox="0 0 52 52"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M4 12H25V38H4V12Z"
          className="stroke-primary"
          strokeWidth="6"
        />
        <path
          d="M27 12H48V38H27V12Z"
          className="stroke-primary"
          strokeWidth="6"
        />
        <rect x="23" y="38" width="6" height="6" className="fill-primary" />
      </svg>
    </div>
  );
}

function NavItem({
  path,
  label,
  icon: Icon,
  collapsed,
  active,
}: {
  path: string;
  label: string;
  icon: any;
  collapsed: boolean;
  active: boolean;
}) {
  return (
    <Link
      href={path}
      id={`tour-nav-${path.replace("/", "") || "home"}`}
      aria-current={active ? "page" : undefined}
      title={collapsed ? label : undefined}
      className={`flex items-center gap-3 soe-nav-item px-3 py-2 rounded-lg transition-all duration-200 group relative ${collapsed ? "justify-center mx-1" : "mx-2"} ${
        active
          ? "bg-[color-mix(in_srgb,var(--primary)_9%,var(--card))] text-primary border border-[color-mix(in_srgb,var(--primary)_22%,var(--border))]"
          : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground border border-transparent"
      }`}
    >
      <Icon
        className={`w-4 h-4 flex-shrink-0 ${active ? "text-primary" : "text-muted-foreground group-hover:text-foreground"}`}
      />
      {!collapsed && (
        <span
          className={`soe-nav-label text-[11px] uppercase tracking-wider ${active ? "font-bold" : "font-semibold"}`}
        >
          {label}
        </span>
      )}
      {active && !collapsed && (
        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-4 bg-primary rounded-full" />
      )}
    </Link>
  );
}

function Sidebar({
  collapsed,
  onToggle,
  location,
  navMode,
  onToggleNavMode,
  examName,
  examDays,
  account,
}: {
  collapsed: boolean;
  onToggle: () => void;
  location: string;
  navMode: "focused" | "complete";
  onToggleNavMode: () => void;
  examName?: string;
  examDays?: number;
  account?: { name: string; image?: string };
}) {
  const navGroups = navMode === "focused" ? FOCUSED_NAV_GROUPS : NAV_GROUPS;
  return (
    <aside
      className={`hidden md:flex flex-col flex-shrink-0 transition-all duration-300 ease-in-out relative ${collapsed ? "w-[64px]" : "w-[216px]"} bg-sidebar border-r border-border`}
    >
      <div
        className={`px-4 py-6 flex items-center ${collapsed ? "justify-center" : "justify-between"}`}
      >
        <Link
          href="/"
          className={`flex items-center gap-2.5 ${collapsed ? "justify-center" : ""}`}
        >
          <SoeLogo size={24} />
          {!collapsed && (
            <div className="flex flex-col">
              <span className="font-bold text-lg tracking-tighter leading-none text-foreground">
                SOE
              </span>
              {navMode === "focused" && (
                <span className="mt-0.5 text-[10px] leading-3 text-muted-foreground">
                  Organização de estudo
                </span>
              )}
            </div>
          )}
        </Link>
        {!collapsed && (
          <button
            onClick={onToggle}
            className="w-8 h-8 rounded-full bg-secondary/40 border border-border/70 flex items-center justify-center hover:bg-secondary/60 transition-all opacity-40 hover:opacity-100"
            title="Recolher menu"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {!collapsed && navMode !== "focused" && (
        <Link
          href="/plan"
          className="mx-3 mb-3 rounded-lg border border-border bg-card px-3 py-2.5 transition-colors hover:border-primary/30"
        >
          <p className="text-[7.5px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
            Foco atual
          </p>
          <p className="mt-1 truncate text-[11px] font-semibold text-foreground">
            {examName || "Definir prova"}
          </p>
          <p className="mt-0.5 text-[9px] text-muted-foreground">
            {typeof examDays === "number"
              ? `${examDays} dias restantes`
              : "sem data definida"}
          </p>
        </Link>
      )}

      {collapsed && (
        <div className="flex justify-center pb-4">
          <button
            onClick={onToggle}
            className="w-8 h-8 rounded-full bg-secondary/40 border border-border/70 flex items-center justify-center hover:bg-secondary/60 transition-all"
            title="Expandir menu"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <nav className="flex-1 min-h-0 overflow-y-auto px-1 py-4 space-y-6 custom-scrollbar">
        {navGroups.map((group) => (
          <div key={group.label} className="space-y-2">
            {!collapsed ? (
              <p
                className={
                  navMode === "focused"
                    ? "px-6 mb-2 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                    : "px-6 mb-2 text-[9px] font-black uppercase tracking-[0.25em]"
                }
                style={
                  navMode === "focused"
                    ? undefined
                    : { color: "var(--primary)", opacity: 0.4 }
                }
              >
                {group.label}
              </p>
            ) : (
              <div className="my-4 mx-auto w-4 h-[1px] bg-secondary/40" />
            )}
            <div className="space-y-1">
              {group.items.map((item) => (
                <NavItem
                  key={item.path}
                  path={item.path}
                  label={item.label}
                  icon={item.icon}
                  collapsed={collapsed}
                  active={isActivePath(location, item.path)}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-4 mt-auto">
        <Link
          href="/profile"
          title={collapsed ? "Configurações" : undefined}
          className={`flex items-center gap-3 px-3 py-2.5 rounded-md transition-all group ${collapsed ? "justify-center mx-1" : "mx-2"} ${
            isActivePath(location, "/profile")
              ? "bg-secondary text-primary border border-border shadow-sm"
              : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground border border-transparent"
          }`}
        >
          <Settings
            className={`w-4 h-4 flex-shrink-0 transition-transform ${isActivePath(location, "/profile") ? "text-primary" : ""}`}
          />
          {!collapsed && (
            <span
              className={`text-xs ${isActivePath(location, "/profile") ? "font-semibold" : "font-medium"}`}
              style={{ letterSpacing: "-0.2px" }}
            >
              Configurações
            </span>
          )}
        </Link>
        {!collapsed && (
          <button
            onClick={onToggleNavMode}
            className="mt-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-[10px] font-semibold text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
            title="Alternar organização do menu"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            {navMode === "focused"
              ? "Ver visão completa"
              : "Voltar à visão focada"}
          </button>
        )}
        {!collapsed && (
          <div className="px-5 pt-4 flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[10px] font-black opacity-20 tracking-widest uppercase">
                Versão
              </span>
              <button
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("soe-open-changelog"))
                }
                className="text-[10px] font-mono opacity-20 hover:opacity-100 hover:text-[var(--primary)] transition-all cursor-pointer"
                title="Ver novidades desta atualização"
              >
                {typeof __APP_VERSION__ !== "undefined"
                  ? "v" + __APP_VERSION__
                  : ""}
              </button>
            </div>
          </div>
        )}
      </div>

      {account && <Link href="/profile" title="Meu perfil"
        className="flex min-h-12 items-center gap-2.5 border-t border-border px-3 py-2 hover:bg-secondary/50">
        <span className="soe-mobile-avatar shrink-0" aria-hidden>
          {account.image ? <img src={account.image} alt="" className="h-full w-full object-cover" /> : account.name.split(" ").slice(0,2).map(word => word[0]).join("").toUpperCase()}
        </span>
        {!collapsed && <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {account.name}<span className="block text-[11px] text-muted-foreground">Meu perfil</span>
        </span>}
      </Link>}
      <Suspense fallback={null}>
        <ChangelogModal />
      </Suspense>
    </aside>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("soe_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () => {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem("soe_sidebar_collapsed", next ? "1" : "0");
      } catch {}
      return next;
    });
  };
  const [navMode, setNavMode] = useState<"focused" | "complete">("focused");
  const updateUiMode = trpc.v10.updateV10Settings.useMutation({
    onError: () => {},
  });
  const toggleNavMode = () => {
    setNavMode((current) => {
      const next = current === "focused" ? "complete" : "focused";
      try {
        localStorage.setItem("soe_nav_mode", next);
      } catch {}
      updateUiMode.mutate({ uiMode: next });
      return next;
    });
  };
  useFontScale();
  // v6.9.11 (A1/4.2): uma vez por dia, ao abrir o app.
  useSpacingGuard();
  const [location] = useLocation();
  // O chat do Mentor é tela cheia dentro da área de conteúdo: sem padding,
  // sem rolagem do main e com a cadeia de alturas fechada (h-full/min-h-0).
  // Só esta rota muda; as demais seguem com a rolagem e o respiro de sempre.
  const isMentorRoute =
    location === "/mentor" || location.startsWith("/mentor?");
  const { theme, toggleTheme, appearanceLayout } = useTheme();
  const modern = appearanceLayout !== "previous";
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => { if (desktop.matches) setMoreOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [moreOpen]);

  const { data: user } = trpc.auth.me.useQuery();
  const { data: contextStats } = trpc.dashboard.getStats.useQuery();
  useEffect(() => {
    const serverMode = (contextStats?.settings as any)?.uiMode;
    if (serverMode === "focused" || serverMode === "complete") {
      setNavMode(serverMode);
    }
  }, [contextStats?.settings]);
  const { data: contextOverview } = trpc.study.overview.useQuery({
    minutes: Number((contextStats?.settings as any)?.dailyGoalMinutes) || 240,
  });
  const nextExam = (() => {
    const exams = ((contextStats?.settings as any)?.exams || []) as Array<{
      name: string;
      date: string;
    }>;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return exams
      .filter((exam) => exam.date)
      .map((exam) => ({
        ...exam,
        days: Math.ceil(
          (new Date(`${exam.date}T00:00:00`).getTime() - today.getTime()) /
            86_400_000,
        ),
      }))
      .filter((exam) => exam.days >= 0)
      .sort((a, b) => a.days - b.days)[0];
  })();

  const allItems = [...NAV_GROUPS, ...FOCUSED_NAV_GROUPS].flatMap(
    (g) => g.items,
  );
  const mobilePrimary =
    navMode === "focused" ? FOCUSED_MOBILE_PRIMARY : MOBILE_PRIMARY;
  const mobileSecondary =
    navMode === "focused" ? FOCUSED_MOBILE_SECONDARY : MOBILE_SECONDARY;
  const moreItems =
    appearanceLayout !== "previous" && navMode === "focused"
      ? [
          ...mobileSecondary,
          {
            path: "/sessions",
            label: "Sessões",
            icon: History,
            color: "#bc9eff",
          },
        ]
      : mobileSecondary;
  const activeMobilePath =
    mobilePrimary.find((item) => isActivePath(location, item.path))?.path ??
    (navMode === "focused" &&
    [
      "/questoes",
      "/question-session",
      "/question-errors",
      "/flashcards",
      "/revisions",
      "/ler",
      "/disciplines",
      "/edital",
      "/notes",
    ].some((path) => isActivePath(location, path))
      ? "/study"
      : undefined);
  const moreActive =
    moreOpen || moreItems.some((item) => isActivePath(location, item.path));
  const currentLabel =
    allItems.find((n) => isActivePath(location, n.path))?.label ||
    (isActivePath(location, "/profile")
      ? navMode === "focused"
        ? "Mais"
        : "Configurações"
      : "SOE");

  return (
    <div
      data-soe-layout={appearanceLayout}
      data-soe-page={location.split("?")[0] || "/"}
      data-soe-surface={navMode === "focused" ? "focus" : undefined}
      className={`soe-app-shell flex flex-col md:flex-row ${theme === "dark" ? "dark" : ""} ${
        navMode === "focused" ? "ui-focus" : ""
      }`}
      style={
        {
          ...(navMode === "focused" && appearanceLayout === "previous"
            ? theme === "dark"
              ? FOCUSED_DARK
              : FOCUSED_LIGHT
            : {}),
          background: "var(--app-bg)",
          color: "var(--app-fg)",
        } as CSSProperties
      }
    >
      <Sidebar
        collapsed={collapsed}
        onToggle={toggleCollapsed}
        location={location}
        navMode={navMode}
        onToggleNavMode={toggleNavMode}
        examName={nextExam?.name}
        examDays={nextExam?.days}
        account={modern && user?.name ? {name: user.name, image: user.settings?.profileImage} : undefined}
      />

      <div
        className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden"
        style={{ background: "var(--app-bg)" }}
      >
        {modern && (
          <header className="soe-mobile-header md:hidden flex shrink-0 items-center justify-between px-4">
            <Link
              href="/"
              aria-label="Início do SOE"
              className="flex min-h-11 items-center gap-2 text-[15px] font-bold text-foreground"
            >
              <Layers size={22} className="text-primary" aria-hidden /> SOE
            </Link>
            <div className="flex items-center">
              <SearchButton />
              <NotificationBell />
              <Link
                href="/profile"
                aria-label="Seu perfil"
                className="grid h-11 w-11 place-items-center rounded-full"
              >
                <span className="soe-mobile-avatar">
                  {user?.settings?.profileImage ? (
                    <img
                      src={user.settings.profileImage}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    user?.name
                      ?.trim()
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((part) => part[0])
                      .join("")
                      .toUpperCase() || "U"
                  )}
                </span>
              </Link>
            </div>
          </header>
        )}
        {!modern && navMode === "focused" && !isMentorRoute && (
          <header
            className="md:hidden flex flex-shrink-0 items-center justify-between px-4 py-0.5"
            style={{
              background: "var(--header-bg)",
              borderBottom: "1px solid var(--card-border)",
              backdropFilter: "blur(12px)",
              paddingTop: "max(2px, env(safe-area-inset-top, 0px))",
            }}
          >
            <Link
              href="/profile"
              className="grid h-11 w-11 shrink-0 place-items-center"
              title="Sua conta"
            >
              <span className="grid h-7 w-7 place-items-center overflow-hidden rounded-full border border-border bg-secondary">
                {user?.settings?.profileImage ? (
                  <img
                    src={user.settings.profileImage}
                    alt="Perfil"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-[10px] font-semibold text-muted-foreground">
                    {(user?.name || "U").slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
            </Link>
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-foreground">
              SOE
            </span>
            <SearchButton />
          </header>
        )}

        {!modern && navMode !== "focused" && !isMentorRoute && (
          <header
            className="md:hidden flex items-center justify-between px-4 py-2 flex-shrink-0"
            style={{
              background: "var(--header-bg)",
              borderBottom: "1px solid var(--card-border)",
              backdropFilter: "blur(12px)",
              paddingTop: "max(0.5rem, env(safe-area-inset-top, 0px))",
            }}
          >
            <div className="flex items-center gap-2.5">
              <SoeLogo size={28} />
              <div className="flex flex-col leading-tight">
                <span
                  className="font-bold text-[13px] tracking-[-0.3px]"
                  style={{ color: "var(--primary)" }}
                >
                  SOE
                </span>
                <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {currentLabel}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <SearchButton />
              <button
                onClick={toggleTheme}
                className="grid h-11 w-11 place-items-center rounded-xl hover:bg-secondary/40 active:scale-95 transition-all"
                style={{ color: "var(--muted-text)" }}
              >
                {theme === "light" ? (
                  <Moon className="w-[22px] h-[22px]" />
                ) : (
                  <Sun className="w-[22px] h-[22px]" />
                )}
              </button>
              <Link
                href="/sync"
                className="grid h-11 w-11 place-items-center rounded-xl active:scale-95 transition-all"
                style={{
                  color: isActivePath(location, "/sync")
                    ? "var(--primary)"
                    : "var(--muted-text)",
                }}
              >
                <Wifi className="w-[22px] h-[22px]" />
              </Link>
              <Link
                href="/profile"
                className="grid h-11 w-11 place-items-center rounded-lg active:scale-95 transition-all"
                title="Sua conta"
              >
                <span
                  className="overflow-hidden flex items-center justify-center border border-border bg-card shadow-sm p-[1px] rounded-lg"
                  style={{ width: "32px", height: "32px" }}
                >
                  <span className="w-full h-full rounded-[7px] overflow-hidden bg-secondary flex items-center justify-center">
                    {user?.settings?.profileImage ? (
                      <img
                        src={user.settings.profileImage}
                        alt="Profile"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <UserCircle2 className="w-[18px] h-[18px] text-muted-foreground" />
                    )}
                  </span>
                </span>
              </Link>
            </div>
          </header>
        )}

        {navMode === "focused" && (
          <header
            className="hidden md:flex flex-shrink-0 items-center justify-between gap-4 px-5 py-2.5"
            style={{
              background: "var(--header-bg)",
              borderBottom: "1px solid var(--card-border)",
              backdropFilter: "blur(12px)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
              <button
                type="button"
                onClick={toggleCollapsed}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/60"
                title={collapsed ? "Expandir menu" : "Recolher menu"}
              >
                <Menu size={15} />
              </button>
              <span className="shrink-0 text-muted-foreground">SOE</span>
              <span className="shrink-0 text-muted-foreground/40">/</span>
              <span className="truncate font-medium text-foreground">
                {currentLabel}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <SearchButton />
              {modern && <NotificationBell />}
              <Link
                href="/statistics"
                className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/60"
                title="Estatísticas"
              >
                <BarChart3 size={15} />
              </Link>
              <button
                type="button"
                onClick={toggleTheme}
                className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/60"
                title={theme === "light" ? "Modo Escuro" : "Modo Claro"}
              >
                {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
              </button>
              <span className="mx-1 h-4 w-px bg-border" />
              <Link
                href="/profile"
                className="grid h-7 w-7 place-items-center overflow-hidden rounded-full border border-border bg-secondary"
                title="Sua conta"
              >
                {user?.settings?.profileImage ? (
                  <img
                    src={user.settings.profileImage}
                    alt="Perfil"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-[10px] font-semibold text-muted-foreground">
                    {(user?.name || "U").slice(0, 1).toUpperCase()}
                  </span>
                )}
              </Link>
            </div>
          </header>
        )}

        {navMode !== "focused" && (
          <header
            className="hidden md:flex items-center justify-between px-6 py-3 flex-shrink-0"
            style={{
              background: "var(--header-bg)",
              borderBottom: "1px solid var(--card-border)",
              backdropFilter: "blur(12px)",
            }}
          >
            <div className="flex min-w-0 items-center gap-3">
              <h2
                className="truncate text-[13px] font-semibold"
                style={{ color: "var(--foreground)", letterSpacing: "-0.25px" }}
              >
                {currentLabel}
              </h2>
              <div className="hidden items-center gap-1.5 xl:flex">
                {contextOverview && (
                  <>
                    <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[9px] font-semibold text-muted-foreground">
                      Base {contextOverview.base?.coveragePct ?? 0}%
                    </span>
                    <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[9px] font-semibold text-muted-foreground">
                      Edital {contextOverview.coverage.weightedCoveragePct}%
                    </span>
                  </>
                )}
                {nextExam && (
                  <span className="rounded-full border border-primary/25 bg-primary/5 px-2 py-0.5 text-[9px] font-semibold text-primary">
                    {nextExam.name.slice(0, 22)} · {nextExam.days}d
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <FontSizeControl />
              <SearchButton />
              {modern && <NotificationBell />}
              <button
                onClick={toggleTheme}
                className="p-2 rounded-xl hover:opacity-70 transition-opacity"
                style={{ color: "var(--muted-text)" }}
                title={theme === "light" ? "Modo Escuro" : "Modo Claro"}
              >
                {theme === "light" ? (
                  <Moon className="w-4 h-4" />
                ) : (
                  <Sun className="w-4 h-4" />
                )}
              </button>
              <button
                id="tour-trigger"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("soe-start-tour"))
                }
                className="p-2 rounded-md hover:bg-secondary text-muted-foreground hover:text-primary transition-all flex items-center gap-1.5"
                title="Iniciar Tour Guiado"
              >
                <Zap size={14} />
                <span className="text-[10px] font-bold uppercase tracking-wider hidden lg:inline">
                  Tour
                </span>
              </button>
              <Link
                href="/profile"
                className="p-[1px] rounded-lg hover:border-primary transition-all ml-1 overflow-hidden flex items-center justify-center border border-border bg-card shadow-sm"
                style={{
                  width: "30px",
                  height: "30px",
                }}
                title="Configurações"
              >
                <div className="w-full h-full rounded-[7px] overflow-hidden bg-secondary flex items-center justify-center">
                  {user?.settings?.profileImage ? (
                    <img
                      src={user.settings.profileImage}
                      alt="Profile"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <UserCircle2 className="w-[18px] h-[18px] text-muted-foreground" />
                  )}
                </div>
              </Link>
            </div>
          </header>
        )}

        <main
          className={
            isMentorRoute
              ? "flex-1 min-h-0 overflow-hidden overscroll-contain w-full"
              : "flex-1 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain w-full"
          }
          style={{ background: "var(--app-bg)" }}
        >
          <div
            className={
              isMentorRoute
                ? "h-full min-h-0 w-full"
                : "mx-auto w-full max-w-[1600px] p-3 md:p-6"
            }
          >
            {children}
          </div>
        </main>
      </div>

      {modern ? (
        <nav
          data-mobile-nav
          className="soe-mobile-tabs relative z-50 grid shrink-0 grid-cols-5 md:hidden"
          aria-label="Navegação principal"
        >
          {mobilePrimary.map(({ path, label, icon: Icon }) => (
            <Link
              key={path}
              href={path}
              className="soe-mobile-tab"
              data-active={!moreOpen && activeMobilePath === path}
              aria-current={isActivePath(location, path) ? "page" : undefined}
            >
              <span className="soe-mobile-tab-icon">
                <Icon size={19} aria-hidden />
              </span>
              {label}
            </Link>
          ))}
          <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
            <DialogTrigger asChild>
              <button
                type="button"
                className="soe-mobile-tab"
                data-active={moreActive}
              >
                <span className="soe-mobile-tab-icon">
                  <MoreHorizontal size={20} aria-hidden />
                </span>
                Mais
              </button>
            </DialogTrigger>
            <DialogContent
              showCloseButton={false}
              overlayClassName="bottom-[var(--soe-mobile-tabs-height)] md:hidden"
              className="soe-more-sheet top-auto bottom-[var(--soe-mobile-tabs-height)] z-[60] max-h-[calc(100dvh-var(--soe-mobile-tabs-height)-env(safe-area-inset-top,0px)-12px)] max-w-none translate-y-0 gap-0 rounded-t-[22px] rounded-b-none bg-card px-4 pt-2 pb-2 data-[state=open]:slide-in-from-bottom-6 md:hidden"
            >
              <div
                className="mx-auto h-1 w-9 rounded-full bg-muted-foreground/45"
                aria-hidden
              />
              <div className="flex items-center justify-between">
                <DialogTitle className="py-2 text-base font-semibold">
                  Mais
                </DialogTitle>
                <DialogDescription className="sr-only">
                  Outras áreas do SOE
                </DialogDescription>
                <DialogClose asChild>
                  <button
                    type="button"
                    aria-label="Fechar"
                    className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-secondary"
                  >
                    <X size={17} />
                  </button>
                </DialogClose>
              </div>
              <div className="divide-y divide-border">
                {moreItems.map(({ path, label, icon: Icon, color }) => (
                  <DialogClose asChild key={path}>
                    <Link
                      href={path}
                      aria-current={
                        isActivePath(location, path) ? "page" : undefined
                      }
                      className="soe-more-link flex min-h-12 items-center gap-3 px-1 py-2 text-[13px] font-medium hover:bg-secondary/60"
                    >
                      <span
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px]"
                        style={{
                          background: `color-mix(in srgb, ${color} 16%, var(--card))`,
                          color,
                        }}
                      >
                        <Icon size={17} aria-hidden />
                      </span>
                      <span className="flex-1">{label}</span>
                      <ChevronRight
                        size={15}
                        className="text-muted-foreground"
                        aria-hidden
                      />
                    </Link>
                  </DialogClose>
                ))}
              </div>
              <DialogClose asChild>
                <button
                  type="button"
                  onClick={toggleNavMode}
                  className="mt-1 flex min-h-11 items-center gap-2 border-t border-border px-2 text-left text-xs text-muted-foreground hover:text-foreground"
                >
                  <LayoutGrid size={15} aria-hidden />
                  {navMode === "focused"
                    ? "Ver visão completa"
                    : "Voltar ao menu focado"}
                </button>
              </DialogClose>
            </DialogContent>
          </Dialog>
        </nav>
      ) : (
        <nav
          data-mobile-nav
          className="md:hidden relative z-50 shrink-0"
          style={{
            background: "var(--sidebar-bg)",
            borderTop:
              "1px solid var(--sidebar-border-color, var(--card-border))",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
            boxShadow: "0 -4px 12px rgba(0,0,0,0.05)",
          }}
        >
          <div className="flex justify-around items-center px-1 py-1">
            {mobilePrimary.map((item) => {
              const Icon = item.icon;
              const active = isActivePath(location, item.path);
              return (
                <Link
                  key={item.path}
                  href={item.path}
                  className="flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl min-w-[64px] transition-all"
                  style={{
                    color: active ? "var(--primary)" : "var(--sidebar-fg)",
                  }}
                >
                  <div
                    className="p-1.5 rounded-lg"
                    style={{
                      background: active
                        ? "var(--primary-bg-subtle)"
                        : "transparent",
                    }}
                  >
                    <Icon
                      className="w-[20px] h-[20px]"
                      style={{ opacity: active ? 1 : 0.75 }}
                    />
                  </div>
                  <span
                    className="text-[11px] leading-none tracking-tight font-semibold"
                    style={{ opacity: active ? 1 : 0.8 }}
                  >
                    {item.label}
                  </span>
                </Link>
              );
            })}

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  className="flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-xl min-w-[64px] outline-none"
                  style={{ color: "var(--sidebar-fg)" }}
                >
                  <div className="p-1.5 rounded-lg">
                    <MoreHorizontal
                      className="w-[20px] h-[20px]"
                      style={{ opacity: 0.75 }}
                    />
                  </div>
                  <span
                    className="text-[11px] leading-none tracking-tight font-semibold"
                    style={{ opacity: 0.8 }}
                  >
                    Mais
                  </span>
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  side="top"
                  align="end"
                  sideOffset={12}
                  className="z-[100] max-h-[var(--radix-dropdown-menu-content-available-height)] w-[92vw] max-w-[400px] overflow-y-auto rounded-3xl p-4 animate-in slide-in-from-bottom-4 duration-200"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                    boxShadow: "0 10px 40px rgba(0,0,0,0.2)",
                    backdropFilter: "blur(20px)",
                  }}
                >
                  <div className="grid grid-cols-4 gap-4">
                    {moreItems.map((item) => {
                      const Icon = item.icon;
                      const active = isActivePath(location, item.path);
                      return (
                        <DropdownMenu.Item key={item.path} asChild>
                          <Link
                            href={item.path}
                            className="flex flex-col items-center gap-2 p-2 rounded-2xl outline-none"
                            aria-current={active ? "page" : undefined}
                          >
                            <div
                              className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center"
                              style={{
                                background: `rgba(${item.color === "#3b82f6" ? "59,130,246" : item.color === "#10b981" ? "16,185,129" : "128,128,128"}, 0.1)`,
                                color: item.color,
                              }}
                            >
                              <Icon className="w-5 h-5" />
                            </div>
                            <span
                              className="text-xs font-semibold text-left leading-tight"
                              style={{ color: "var(--app-fg)" }}
                            >
                              {item.label}
                            </span>
                          </Link>
                        </DropdownMenu.Item>
                      );
                    })}
                  </div>
                  <DropdownMenu.Separator className="my-2 h-px bg-border" />
                  <DropdownMenu.Item
                    onSelect={toggleNavMode}
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-[12px] font-semibold text-muted-foreground outline-none data-[highlighted]:bg-secondary"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                    {navMode === "focused"
                      ? "Ver menu completo"
                      : "Voltar ao menu focado"}
                  </DropdownMenu.Item>
                  <DropdownMenu.Arrow
                    className="fill-current"
                    style={{ color: "var(--card-border)" }}
                  />
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </nav>
      )}

      <NotificationInboxSync />
      <GlobalSearch />
    </div>
  );
}
