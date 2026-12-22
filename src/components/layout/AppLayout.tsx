import { useAdministrationAccess } from "@/features/administration/api";
import { PublicationFeedback } from "@/features/instagram-publisher/PublicationSound";
import { InstagramAlerts, useInstagramMonitor } from "@/features/instagram-publisher/InstagramAlerts";
import {
  ShieldCheck,
  AlertTriangle,
  CalendarClock,
  CirclePlus,
  Image as ImageIcon,
  Link as LinkIcon,
  LayoutDashboard,
  UserRound,
  BarChart3,
  Settings,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  LogOut,
  Instagram,
  X,
  PlugZap,
  Download,
  Film,
  Layers,
  Code2,
  MoreHorizontal,
  ExternalLink,
  type LucideIcon,
} from "lucide-react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useEffect, useMemo, useRef, useState, type SVGProps } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { AppLayoutContext } from "@/contexts/AppLayoutContext";
import { loadAgoniaProfile } from "@/features/agonia/schedule";
import { SilverBrand } from "./SilverBrand";
import { Shortcuts } from "@/components/shortcuts/Shortcuts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import "./app-shell.css";

type NavIcon = LucideIcon | ((props: SVGProps<SVGSVGElement>) => JSX.Element);

interface NavItem {
  title: string;
  path: string;
  icon: NavIcon;
  exact?: boolean;
  matchPaths?: string[];
  externalTab?: boolean;
}

interface NavSection {
  label?: string;
  items: NavItem[];
}

const agoniaSections: NavSection[] = [
  {
    items: [
      { title: "Dashboard", path: "/avanca", icon: LayoutDashboard, exact: true },
      { title: "Modo Fluxo", path: "/avanca/fluxos", icon: Layers },
      { title: "Alertas", path: "/avanca/alertas", icon: AlertTriangle },
      { title: "Conectar", path: "/avanca/conectar", icon: LinkIcon },
      { title: "Meta Developer", path: "/avanca/meta-developer", icon: Code2 },
    ],
  },
  {
    label: "Publicação",
    items: [
      { title: "Instagram", path: "/avanca/instagram", icon: Instagram },
      { title: "Novo Reel", path: "/avanca/reels-new", icon: CirclePlus },
      { title: "Stories", path: "/avanca/stories", icon: ImageIcon },
      { title: "Agendamentos", path: "/avanca/scheduled", icon: CalendarClock },
      { title: "Publicados", path: "/avanca/reels", icon: Film, matchPaths: ["/avanca/reels", "/avanca/reels-test"] },
    ],
  },
];

// No computador ficam no menu da conta; no celular, no fim do menu.
const extraItems: NavItem[] = [
  { title: "Métricas", path: "/avanca/visualizacoes", icon: BarChart3, matchPaths: ["/avanca/visualizacoes", "/avanca/metricas"] },
  { title: "Baixar mídias", path: "/avanca/baixar-midias", icon: Download },
  { title: "Configurações", path: "/avanca/settings", icon: Settings },
];
const adminItem: NavItem = { title: "Administração", path: "/avanca/admin", icon: ShieldCheck };

/** Menu aberto ou recolhido: a escolha da pessoa vale mais que o tamanho da tela. */
const MENU_KEY = "avanca:menu-fixo";

function initialPinned() {
  try {
    const saved = localStorage.getItem(MENU_KEY);
    if (saved !== null) return saved === "1";
  } catch {
    // Sem armazenamento: decide só pela largura.
  }
  return window.innerWidth >= 1280;
}

const agoniaNavItems = [...agoniaSections.flatMap((s) => s.items), ...extraItems];

function AgoniaBrand({ compact = false }: { compact?: boolean }) {
  return <SilverBrand compact={compact} />;
}

function isItemActive(item: NavItem, pathname: string) {
  if (item.exact) {
    return pathname === "/" || pathname === "/avanca" || pathname === "/avanca/";
  }
  if (item.matchPaths) return item.matchPaths.includes(pathname);
  return pathname === item.path;
}

function SideNav({
  collapsed,
  onNavigate,
  extras,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
  extras?: NavItem[];
}) {
  const location = useLocation();
  const monitor = useInstagramMonitor();
  const activeAlerts = monitor.data?.alerts?.filter((a) => !a.resolved_at) ?? [];
  const activeAlertsCount = activeAlerts.length;
  // Only health problems deserve the red badge; follower milestones are good news.
  const healthAlertsCount =
    activeAlerts.filter((a) => a.state !== "followers").length;
  const alertBadgeTone = healthAlertsCount > 0
    ? "bg-destructive"
    : "bg-emerald-500";
  const sections = extras ? [...agoniaSections, { label: "Mais", items: extras }] : agoniaSections;

  return (
    <>
      {sections.map((section, sectionIdx) => (
        <div key={section.label || sectionIdx} className="shell-nav-section">
          {section.label && !collapsed && (
            <p className="shell-nav-section-label">{section.label}</p>
          )}
          {section.label && collapsed && (
            <span className="shell-nav-section-rule" aria-hidden="true" />
          )}
          {section.items.map((item) => {
            const isActive = isItemActive(item, location.pathname);
            const showAlertBadge = item.path === "/avanca/alertas" && activeAlertsCount > 0;
            return (
              <NavLink
                key={item.path}
                to={item.path}
                target={item.externalTab ? "_blank" : undefined}
                rel={item.externalTab ? "noopener noreferrer" : undefined}
                onClick={onNavigate}
                title={item.externalTab ? `${item.title} · abre em nova aba` : item.title}
                aria-label={item.title}
                className={cn(
                  "shell-nav-link",
                  isActive && "is-active",
                  collapsed && "is-collapsed",
                )}
              >
                <span className="shell-nav-icon relative">
                  <item.icon className="h-[17px] w-[17px] shrink-0" aria-hidden="true" />
                  {collapsed && showAlertBadge && (
                    <span
                      aria-hidden="true"
                      className={`-right-1 -top-1 absolute flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9px] font-bold text-white ${alertBadgeTone}`}
                    >
                      {activeAlertsCount}
                    </span>
                  )}
                </span>
                {!collapsed && (
                  <span className="shell-nav-label">
                    <span className="truncate">{item.title}</span>
                    {showAlertBadge && (
                      <span
                        aria-hidden="true"
                        className={`ml-auto flex h-4 min-w-4 items-center justify-center rounded-full px-1.5 text-[10px] font-semibold text-white tabular-nums ${alertBadgeTone}`}
                      >
                        {activeAlertsCount}
                      </span>
                    )}
                    {item.externalTab && (
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-40" aria-hidden="true" />
                    )}
                  </span>
                )}
              </NavLink>
            );
          })}
        </div>
      ))}
    </>
  );
}

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [menuPinned, setMenuPinned] = useState(initialPinned);
  const [menuHovered, setMenuHovered] = useState(false);
  const desktopSidebarOpen = menuPinned || menuHovered;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileFocusMode, setMobileFocusMode] = useState(false);
  const [profileTick, setProfileTick] = useState(0);
  const desktopSidebarRef = useRef<HTMLElement>(null);
  const mobileMenuRef = useRef<HTMLElement>(null);
  const location = useLocation();
  const { signOut, user } = useAuth();
  const access = useAdministrationAccess();
  const extras = access.data?.is_admin ? [...extraItems, adminItem] : extraItems;
  const [scrolled, setScrolled] = useState(false);

  // No topo da página a barra é transparente, para a arte do painel passar por trás dela.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const toggleMenu = () => {
    const next = !menuPinned;
    setMenuPinned(next);
    setMenuHovered(false);
    try {
      localStorage.setItem(MENU_KEY, next ? "1" : "0");
    } catch {
      // Vale só até recarregar.
    }
  };

  useEffect(() => {
    if (!menuHovered) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.pointerType !== "mouse" &&
        event.target instanceof Node &&
        !desktopSidebarRef.current?.contains(event.target)
      ) {
        setMenuHovered(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [menuHovered]);

  useEffect(() => {
    const onProfileUpdate = () => setProfileTick((n) => n + 1);
    window.addEventListener("agonia-profile-updated", onProfileUpdate);
    return () => window.removeEventListener("agonia-profile-updated", onProfileUpdate);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    mobileMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
      if (event.key === "Tab") {
        const focusable = mobileMenuRef.current?.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), input:not([disabled])",
        );
        if (!focusable?.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        }
        if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
      previousFocus?.focus();
    };
  }, [mobileMenuOpen]);

  const layoutContext = useMemo(() => ({ setMobileFocusMode }), []);

  const metadataName = user?.user_metadata?.display_name;
  const fallbackName =
    (typeof metadataName === "string" && metadataName.trim()) ||
    user?.email?.split("@")[0] ||
    "Minha conta";

  const agoniaProfile = useMemo(
    () => loadAgoniaProfile(user?.id, fallbackName),
    [user?.id, fallbackName, profileTick],
  );
  const displayName = agoniaProfile.username || fallbackName;
  const avatar = agoniaProfile.avatarDataUrl ? (
    <img src={agoniaProfile.avatarDataUrl} alt={displayName} className="h-full w-full rounded-full object-cover" />
  ) : (
    <img src="/branding/avanca-simbolo.png" alt="" className="shell-avatar-mark" />
  );

  const currentPage = useMemo(() => {
    if (location.pathname === "/avanca/alertas") return "Alertas de contas";
    if (location.pathname === "/avanca/reels-new") return "Novo Reel";
    if (location.pathname === "/avanca/profile") return "Meu Perfil";
    if (location.pathname === "/avanca/admin") return "Administração";
    if (location.pathname === "/avanca/reels-test") return "Diagnóstico de Publicação";
    const match = agoniaNavItems.find((item) =>
      isItemActive(item, location.pathname),
    );
    return match?.title || "Dashboard";
  }, [location.pathname]);

  // Mobile bottom bar: 4 primary destinations + "Mais" drawer trigger
  const mobilePrimaryItems = useMemo(
    () => agoniaNavItems.filter((item) =>
      ["/avanca", "/avanca/fluxos", "/avanca/scheduled", "/avanca/reels"].includes(item.path),
    ),
    [],
  );

  return (
    <AppLayoutContext.Provider value={layoutContext}>
      <div
        className={cn(
          "workspace-shell avanca-dark-shell min-h-[100dvh] min-w-0 shell-agonia-mode",
          desktopSidebarOpen && "shell-expanded",
          menuPinned && "shell-pinned",
          mobileFocusMode && "shell-mobile-focus",
        )}
      >
        <a href="#workspace-content" className="shell-skip-link">
          Ir para o conteúdo
        </a>

        {/* Desktop Sidebar */}
        <aside
          ref={desktopSidebarRef}
          id="desktop-workspace-menu"
          className="app-desktop-sidebar shell-rail hidden lg:flex"
          aria-label="Menu lateral"
          onMouseEnter={() => setMenuHovered(true)}
          onMouseLeave={() => setMenuHovered(false)}
        >
          <div className="shell-rail-top">
            <NavLink
              to="/avanca"
              className="shell-brand"
              title="AVANÇA · Dashboard"
              aria-label="AVANÇA · Dashboard"
            >
              <AgoniaBrand compact={!desktopSidebarOpen} />
            </NavLink>
            <button
              type="button"
              aria-label={menuPinned ? "Recolher menu lateral" : "Expandir menu lateral"}
              aria-expanded={menuPinned}
              aria-controls="desktop-workspace-menu"
              onClick={toggleMenu}
              className={cn(
                "shell-icon-button shell-collapse-btn",
                !desktopSidebarOpen && "sr-only focus:not-sr-only",
              )}
              title={menuPinned ? "Recolher menu" : "Manter menu aberto"}
            >
              {menuPinned ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>
          </div>

          <nav className="shell-rail-nav" aria-label="Menu principal">
            <SideNav collapsed={!desktopSidebarOpen} />
          </nav>

          <img className="shell-rail-art" src="/branding/painel/brilho-menu.png" alt="" />

          <div className="shell-rail-footer">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger
                className={cn("shell-rail-account", !desktopSidebarOpen && "is-collapsed")}
                title={`${displayName} · Conta`}
                aria-label="Abrir menu da conta"
              >
                <span className="shell-avatar">{avatar}</span>
                {desktopSidebarOpen && (
                  <span className="shell-account-name">
                    {displayName}
                    <span>{user?.email || "Configurações"}</span>
                  </span>
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="z-[70] w-56">
                {[{ title: "Meu Perfil", path: "/avanca/profile", icon: UserRound }, ...extras].map((item) => (
                  <DropdownMenuItem key={item.path} asChild>
                    <Link to={item.path} className="flex cursor-pointer items-center gap-2.5">
                      <item.icon className="h-4 w-4" aria-hidden="true" /> {item.title}
                    </Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              onClick={signOut}
              className={cn(
                "shell-icon-button shell-rail-signout",
                !desktopSidebarOpen && "sr-only focus:not-sr-only",
              )}
              title="Sair da conta"
              aria-label="Sair da conta"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </aside>

        {/* Top Bar */}
        <header className={cn("app-header shell-header", scrolled && "is-scrolled", mobileFocusMode && "max-lg:hidden")}>
          <button
            type="button"
            aria-label={mobileMenuOpen ? "Fechar menu" : "Abrir menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-workspace-menu"
            onClick={() => setMobileMenuOpen((open) => !open)}
            className="shell-icon-button shell-mobile-toggle lg:hidden"
          >
            {mobileMenuOpen ? <X className="h-[18px] w-[18px]" /> : <Menu className="h-[18px] w-[18px]" />}
          </button>

          <div className="shell-header-title">
            <span className="shell-eyebrow"><SilverBrand compact /></span>
            <Link to="/avanca" className="shell-crumb">avança</Link>
            <span className="shell-crumb-sep" aria-hidden="true">/</span>
            <span className="shell-current-page">{currentPage}</span>
          </div>

          <div className="shell-header-space" />

          <div className="shell-header-tools">
            <div className="shell-shortcuts hidden lg:block"><Shortcuts key={user?.id} /></div>
            <PublicationFeedback />
            <InstagramAlerts />
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div
            className="app-mobile-drawer shell-mobile-overlay fixed inset-0 z-[60] lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div className="absolute inset-0 bg-black/70" />
            <aside
              ref={mobileMenuRef}
              id="mobile-workspace-menu"
              className="shell-mobile-menu relative h-full w-[min(18.5rem,86vw)] animate-slide-in-left"
              onClick={(event) => event.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-label="Menu principal"
            >
              <div className="shell-mobile-brand">
                <NavLink
                  to="/avanca"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="AVANÇA"
                >
                  <AgoniaBrand />
                </NavLink>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="shell-icon-button"
                  aria-label="Fechar menu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <nav className="shell-mobile-nav px-3" aria-label="Menu principal">
                <SideNav extras={extras} onNavigate={() => setMobileMenuOpen(false)} />
              </nav>

              <div className="shell-mobile-account">
                <NavLink
                  to="/avanca/profile"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex min-w-0 flex-1 items-center gap-2.5"
                >
                  <span className="shell-avatar">{avatar}</span>
                  <span className="shell-account-name">
                    {displayName}
                    <span>{user?.email || "Configurações"}</span>
                  </span>
                </NavLink>
                <button
                  type="button"
                  onClick={signOut}
                  className="shell-icon-button ml-auto"
                  title="Sair"
                  aria-label="Sair da conta"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Workspace */}
        <div className={cn("app-body flex min-h-[100dvh] min-w-0", mobileFocusMode && "app-body-focus")}>
          <main
            id="workspace-content"
            tabIndex={-1}
            className={cn("app-main min-w-0 flex-1 overflow-x-clip", mobileFocusMode && "app-main-focus")}
          >
            <div className={cn("app-page-frame min-w-0", mobileFocusMode && "app-page-frame-focus")}>
              {children}
            </div>
          </main>
        </div>

        {/* Mobile Bottom Bar */}
        <nav
          className={cn(
            "mobile-bottom-nav shell-bottom-nav fixed inset-x-0 bottom-0 z-50 flex items-center justify-around lg:hidden",
            mobileFocusMode && "hidden",
          )}
          aria-label="Navegação rápida"
        >
          {mobilePrimaryItems.map((item) => {
            const isActive = isItemActive(item, location.pathname);
            return (
              <NavLink
                key={item.path}
                to={item.path}
                aria-label={item.title}
                className={cn(
                  "shell-bottom-link flex min-w-0 flex-1 touch-manipulation flex-col items-center",
                  isActive && "is-active",
                )}
              >
                <span className="shell-bottom-icon">
                  <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                </span>
                <span className="w-full truncate text-center text-[11px] font-medium">{item.title}</span>
              </NavLink>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Mais opções"
            aria-expanded={mobileMenuOpen}
            className={cn(
              "shell-bottom-link flex min-w-0 flex-1 touch-manipulation flex-col items-center",
              mobileMenuOpen && "is-active",
            )}
          >
            <span className="shell-bottom-icon">
              <MoreHorizontal className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            </span>
            <span className="w-full truncate text-center text-[11px] font-medium">Mais</span>
          </button>
        </nav>
      </div>
    </AppLayoutContext.Provider>
  );
}
