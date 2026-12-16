import { useState, useEffect, useRef, useMemo, useCallback, Suspense, lazy, startTransition } from 'react';
import { Home, ShoppingCart, Store, Users, Download, FlaskConical, Moon, Sun, BarChart3, WifiOff, X, Settings, Clock, Layers } from 'lucide-react';

import DashboardView from './views/DashboardView';

// Lazy-loaded views con cargadores reutilizables para precarga silenciosa (prefetch)
const loadSalesView = () => import('./views/SalesView');
const loadProductsView = () => import('./views/ProductsView');
const loadSettingsView = () => import('./views/SettingsView');
const loadCustomersView = () => import('./views/CustomersView');
const loadReportsView = () => import('./views/ReportsView');
const loadKardexView = () => import('./views/KardexView');

const TAB_PREFETCHERS = {
  ventas: loadSalesView,
  catalogo: loadProductsView,
  clientes: loadCustomersView,
  reportes: loadReportsView,
  kardex: loadKardexView,
  ajustes: loadSettingsView,
};
const prefetchedTabs = new Set();
function prefetchTab(tabId) {
  const loader = TAB_PREFETCHERS[tabId];
  if (!loader || prefetchedTabs.has(tabId)) return;
  prefetchedTabs.add(tabId);
  loader().catch(() => { prefetchedTabs.delete(tabId); });
}

const SalesView = lazy(loadSalesView);
const ProductsView = lazy(loadProductsView);
const SettingsView = lazy(loadSettingsView);
const CustomersView = lazy(loadCustomersView);
const ReportsView = lazy(loadReportsView);
const KardexView = lazy(loadKardexView);
const TesterView = lazy(() => import('./views/TesterView').then(m => ({ default: m.TesterView })));


import { useRates } from './hooks/useRates';
import { useSecurity } from './hooks/useSecurity';
import { ProductProvider } from './context/ProductContext';
import { CartProvider } from './context/CartContext';
import PremiumGuard from './components/security/PremiumGuard';

import ErrorBoundary from './components/ErrorBoundary';
import { useOfflineQueue } from './hooks/useOfflineQueue';
import { useAutoBackup } from './hooks/useAutoBackup';
import CommandPalette from './components/CommandPalette';
import LockScreen from './components/security/LockScreen';
import { useAutoLock } from './hooks/useAutoLock';
import { useAuthStore } from './hooks/store/useAuthStore';
import { LogOut } from 'lucide-react';
import { purgeOldEntries } from './services/auditService';
import { useCloudSync } from './hooks/useCloudSync';
import SupervisorRateNotification from './components/SupervisorRateNotification';
import SupervisorInventoryNotification from './components/SupervisorInventoryNotification';
import BsCongeladoAlertBanner from './components/Products/BsCongeladoAlertBanner';
import BsCongeladoWizardModal from './components/Products/BsCongeladoWizardModal';
import { useProductContext } from './context/ProductContext';
import IntercomWidget from './components/IntercomWidget';
import { IntercomNavButton } from './components/IntercomModal';
import DesktopNavRail from './components/DesktopNavRail';

const OwnerMonitorView = lazy(() => import('./views/OwnerMonitorView'));
const PairingScanScreen = lazy(() => import('./components/PairingScanScreen'));

function GlobalBsCongeladoHandler({ triggerHaptic, isAdmin }) {
  const {
    isBsWizardOpen,
    closeBsCongeladoWizard,
    bsCongeladoAlert,
    previousRate,
    products,
    setProducts,
    effectiveRate,
    bsRoundingStep,
    rateDropGuard,
    resolveRateDropLocally,
  } = useProductContext();

  const isHoldingRate = rateDropGuard?.status === 'holding' && Number(rateDropGuard?.floorRate) > 0;

  return (
    <>
      <BsCongeladoAlertBanner />
      {isHoldingRate && (
        <div className="fixed bottom-20 md:bottom-4 right-3 z-[140] max-w-md bg-amber-50 dark:bg-amber-950/90 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 rounded-2xl shadow-lg px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold">
            Tasa protegida en <strong>{Number(rateDropGuard.floorRate).toFixed(2)} Bs</strong>{' '}
            <span className="opacity-75">(mercado: {Number(rateDropGuard.liveRate).toFixed(2)} Bs)</span>
          </span>
          {isAdmin && (
            <div className="flex items-center gap-1.5 ml-auto">
              {rateDropGuard.decision === 'pending' && (
                <button
                  type="button"
                  onClick={() => { triggerHaptic?.(); resolveRateDropLocally('keep', 'Admin (Caja)'); }}
                  className="px-2.5 py-1 rounded-lg bg-brand text-white font-black text-[11px] hover:bg-brand-dark cursor-pointer"
                >
                  Mantener
                </button>
              )}
              <button
                type="button"
                onClick={() => { triggerHaptic?.(); resolveRateDropLocally('lower', 'Admin (Caja)'); }}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-emerald-400 text-emerald-700 dark:text-emerald-300 font-black text-[11px] hover:bg-emerald-50 cursor-pointer"
              >
                Bajar
              </button>
            </div>
          )}
        </div>
      )}
      <BsCongeladoWizardModal
        isOpen={isBsWizardOpen}
        onClose={closeBsCongeladoWizard}
        prevRate={bsCongeladoAlert?.prevRate || previousRate || 0}
        newRate={effectiveRate}
        products={products}
        onSaveProducts={async (updatedProductsList) => {
          if (!updatedProductsList || updatedProductsList.length === 0) return;
          const updatedMap = new Map(updatedProductsList.map(p => [p.id, p]));
          const mergedCatalog = (products || []).map(p => updatedMap.get(p.id) || p);
          setProducts(mergedCatalog);
        }}
        triggerHaptic={triggerHaptic}
        bsRoundingStep={bsRoundingStep}
      />
    </>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState('inicio');
  const [installPrompt, setInstallPrompt] = useState(null);
  const [showIOSInstall, setShowIOSInstall] = useState(false);
  const [mountedViews, setMountedViews] = useState({});
  const [showPairingScan, setShowPairingScan] = useState(false);
  const [intercomOpenRequest, setIntercomOpenRequest] = useState(0);
  const [intercomUnreadCount, setIntercomUnreadCount] = useState(0);
  // NOTA: isMonitorMode se calcula más abajo, después de que deviceId esté disponible.

  useEffect(() => {
    setMountedViews(prev => (prev[activeTab] ? prev : { ...prev, [activeTab]: true }));
  }, [activeTab]);

  const navigateTab = useCallback((tabId) => {
    prefetchTab(tabId);
    startTransition(() => {
      setActiveTab(tabId);
    });
  }, []);

  const { isPremium, deviceId, forceHeartbeat } = useSecurity();
  const { isOnline, cacheRates } = useOfflineQueue();
  useAutoBackup(isPremium, false, deviceId);

  // Guarda-rail anti-autovinculación: si el dj_paired_device_id coincide con el
  // deviceId actual, la PC principal se está intentando monitorear a sí misma.
  // Esto provoca un bucle donde la caja nunca sincroniza comandos correctamente.
  // Se resetea automáticamente y se retorna false para desactivar el modo monitor.
  const isMonitorMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const rawMode = localStorage.getItem('dj_pairing_mode');
    const pairedId = localStorage.getItem('dj_paired_device_id');
    if (rawMode !== 'monitor' || !pairedId) return false;
    if (deviceId && pairedId === deviceId) {
      console.warn('[App] Dispositivo principal no puede ser monitor de sí mismo. Reseteando modo monitor.');
      localStorage.removeItem('dj_pairing_mode');
      localStorage.removeItem('dj_paired_device_id');
      return false;
    }
    return true;
  }, [deviceId]);

  const { usuarioActivo, requireLogin } = useAuthStore();
  const { logout } = useAuthStore();
  useAutoLock();

  // Forzar pestaña 'inicio' al iniciar sesión y redirigir si es Cajero e intenta acceder a Admin
  useEffect(() => {
    if (usuarioActivo) {
      if (usuarioActivo.rol === 'CAJERO' && (activeTab === 'reportes' || activeTab === 'ajustes' || activeTab === 'kardex')) {
        setActiveTab('ventas');
      }
    }
  }, [usuarioActivo, activeTab]);

  // Al recargar la página, cerrar sesión si el login está activado
  useEffect(() => {
    if (requireLogin) logout();
  }, []);



  // Inicializar Sincronización Realtime con Supabase (device_id como clave)
  useCloudSync(isMonitorMode ? null : deviceId);

  // Precarga silenciosa de las pestañas más usadas cuando el equipo queda libre
  // para que la primera apertura de Vender/Inventario/Contactos sea instantánea.
  useEffect(() => {
    if (isMonitorMode) return;
    let cancelled = false;
    const warmUp = () => {
      if (cancelled) return;
      prefetchTab('ventas');
      setTimeout(() => {
        if (cancelled) return;
        prefetchTab('catalogo');
        prefetchTab('clientes');
      }, 800);
    };
    let idleId = null;
    let timerId = null;
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(warmUp, { timeout: 2500 });
    } else {
      timerId = setTimeout(warmUp, 1200);
    }
    return () => {
      cancelled = true;
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [isMonitorMode]);

  // Detectar iOS Safari (no standalone) para mostrar instrucciones manuales
  const isIOS = useMemo(() => /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream, []);
  const isStandalone = useMemo(() => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone, []);
  const showIOSButton = isIOS && !isStandalone && !localStorage.getItem('ios_install_dismissed');

  // Admin Panel States
  const [adminClicks, setAdminClicks] = useState(0);
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [showTester, setShowTester] = useState(false);

  
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  const lastClickTimeRef = useRef(0);

  const { rates, loading: loadingRates, updateData } = useRates();

  // Purge old audit log entries on startup
  useEffect(() => { 
    purgeOldEntries(); 
    if (!localStorage.getItem('business_name')) {
      localStorage.setItem('business_name', 'Donde Juancho');
    }
    localStorage.setItem('dj_terms_accepted', 'true');
  }, []);

  // Cache rates whenever they update
  useEffect(() => { if (rates) cacheRates(rates); }, [rates, cacheRates]);

  useEffect(() => {
    const handler = (e) => { e.preventDefault(); setInstallPrompt(e); };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === 'accepted') setInstallPrompt(null);
  };


  // Theme
  const [theme, setTheme] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('theme');
      if (saved) return saved;
      return 'light'; // Forced light mode by default for Bodega
    }
    return 'light';
  });

  useEffect(() => {
    const root = window.document.documentElement;
    // v1.2.0: actualizar AMBOS class (.dark) y data-theme attribute para compat
    // con Tailwind darkMode y con CSS del styleguide ([data-theme="dark"]).
    if (theme === 'dark') {
      root.classList.add('dark');
      root.setAttribute('data-theme', 'dark');
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-theme', 'light');
    }
    localStorage.setItem('theme', theme);

    // Apply saved UI scale
    const savedScale = parseInt(localStorage.getItem('ui_scale'));
    if (savedScale >= 60 && savedScale <= 140) {
      root.style.zoom = `${savedScale}%`;
    }

    // Update theme-color meta: cian #01696f (light) / carbón #1a1917 (dark)
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#1a1917' : '#193275');
  }, [theme]);

  const toggleTheme = () => setTheme(prev => prev === 'light' ? 'dark' : 'light');

  // Haptic (estable para no invalidar React.memo en SalesView / CategoryBar)
  const triggerHaptic = useCallback(() => {
    if (typeof window !== 'undefined' && window.navigator && window.navigator.vibrate) {
      window.navigator.vibrate(10);
    }
  }, []);

  // Admin Panel Logic (Hidden — 10 clicks on top-left corner)
  const handleLogoClick = () => {
    const now = Date.now();
    if (lastClickTimeRef.current && (now - lastClickTimeRef.current > 1000)) {
      setAdminClicks(1);
    } else {
      setAdminClicks(prev => prev + 1);
    }
    lastClickTimeRef.current = now;

    if (adminClicks + 1 >= 10) {
      setShowAdminPanel(true);
      setAdminClicks(0);
      triggerHaptic();
    }
  };

  // Keyboard detection
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const baseHeight = useRef(0);

  useEffect(() => {
    if (!window.visualViewport) return;
    if (!baseHeight.current) baseHeight.current = window.visualViewport.height;

    const handleViewport = () => {
      setIsKeyboardOpen(window.visualViewport.height < baseHeight.current - 100);
    };
    const handleFocusBack = () => setTimeout(handleViewport, 300);

    window.visualViewport.addEventListener('resize', handleViewport);
    window.visualViewport.addEventListener('scroll', handleViewport);
    window.addEventListener('focusin', handleFocusBack);
    window.addEventListener('focusout', handleFocusBack);

    return () => {
      window.visualViewport?.removeEventListener('resize', handleViewport);
      window.visualViewport?.removeEventListener('scroll', handleViewport);
      window.removeEventListener('focusin', handleFocusBack);
      window.removeEventListener('focusout', handleFocusBack);
    };
  }, []);

  const isCajero = usuarioActivo?.rol === 'CAJERO';

  const ALL_TABS = [
    { id: 'inicio', label: 'Inicio', icon: Home },
    { id: 'ventas', label: 'Vender', icon: ShoppingCart },
    { id: 'catalogo', label: 'Inventario', icon: Store, premiumOnly: true },
    { id: 'clientes', label: 'Contactos', icon: Users },
    { id: 'reportes', label: 'Reportes', icon: BarChart3, adminOnly: true },
    { id: 'ajustes', label: 'Ajustes', icon: Settings, adminOnly: true },
  ];
  const TABS = ALL_TABS.filter(tab =>
    (!tab.premiumOnly || isPremium) && (!tab.adminOnly || !isCajero)
  );

  if (isMonitorMode) {
    return (
      <ErrorBoundary>
        <ProductProvider rates={rates}>
          <Suspense fallback={<div className="flex-1 flex items-center justify-center p-6 text-slate-500 font-bold">Cargando monitor...</div>}>
            <OwnerMonitorView theme={theme} toggleTheme={toggleTheme} triggerHaptic={triggerHaptic} />
          </Suspense>
        </ProductProvider>
      </ErrorBoundary>
    );
  }

  return (
    <div className="font-sans antialiased bg-slate-50 dark:bg-black h-[100dvh] flex flex-col lg:flex-row overflow-clip transition-colors duration-300">




      {/* Lock Screen — solo si login está activado y no hay sesión activa */}
      {requireLogin && !usuarioActivo && <LockScreen onOpenPairing={() => setShowPairingScan(true)} />}

      {showPairingScan && (
        <Suspense fallback={null}>
          <PairingScanScreen onCancel={() => setShowPairingScan(false)} triggerHaptic={triggerHaptic} />
        </Suspense>
      )}


      {/* Offline Banner */}
      {!isOnline && (
        <div className="fixed top-0 left-0 right-0 z-[200] flex justify-center pt-[env(safe-area-inset-top)]">
          <div className="mt-2 px-4 py-2 bg-slate-900/95 backdrop-blur-md rounded-full border border-red-500/30 shadow-xl flex items-center gap-2 animate-in slide-in-from-top-4">
            <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            <WifiOff size={14} className="text-red-400" />
            <span className="text-xs font-bold text-white">Sin internet (guardando en caja)</span>
          </div>
        </div>
      )}



      {/* Golden Tester View Overlay */}
      {showTester && (
        <div className="fixed inset-0 z-[150] bg-slate-50 dark:bg-slate-950">
          <TesterView onBack={() => setShowTester(false)} />
        </div>
      )}


      <CartProvider>
      <ProductProvider rates={rates}>
        <GlobalBsCongeladoHandler triggerHaptic={triggerHaptic} isAdmin={!isCajero} />
        <DesktopNavRail
          tabs={TABS}
          activeTab={activeTab}
          onSelectTab={(tabId) => { triggerHaptic(); navigateTab(tabId); }}
          onPrefetchTab={prefetchTab}
          showIntercom={!requireLogin || Boolean(usuarioActivo)}
          intercomUnreadCount={intercomUnreadCount}
          onOpenIntercom={() => { triggerHaptic(); setIntercomOpenRequest(n => n + 1); }}
          showLogout={Boolean(requireLogin && usuarioActivo)}
          userName={usuarioActivo?.nombre || ''}
          onLogout={() => { triggerHaptic(); logout(); }}
        />
        <main className={`flex-1 min-w-0 min-h-0 w-full max-w-full px-0 lg:px-4 xl:px-5 mx-auto relative ${isKeyboardOpen ? 'pb-4' : 'pb-24 lg:pb-3'} flex flex-col overflow-y-auto`}>

          {/* Hidden Admin Trigger Area (solo PC y fuera de Vender para no interferir con el botón ☰ táctil) */}
        {activeTab !== 'ventas' && (
          <div
            className="hidden md:block absolute top-0 left-0 w-20 h-20 z-10 cursor-pointer opacity-0"
            onClick={handleLogoClick}
            title="Ssshh..."
          ></div>
        )}

        {/* Lazy views — mount on first access, then stay persistent (visibilidad controlada por CSS) */}
        <div className={`flex-1 min-h-0 flex flex-col ${activeTab === 'ventas' ? '' : 'hidden'}`}>
          <ErrorBoundary>
            <PremiumGuard featureName="Punto de Venta" isShop={true}>
              {(activeTab === 'ventas' || mountedViews.ventas) && (
                <Suspense fallback={<div className="flex-1 p-4 space-y-4"><div className="skeleton h-10 w-40" /><div className="skeleton h-32" /><div className="skeleton h-48" /></div>}>
                  <SalesView
                    rates={rates}
                    triggerHaptic={triggerHaptic}
                    onNavigate={navigateTab}
                    isActive={activeTab === 'ventas'}
                  />
                </Suspense>
              )}
            </PremiumGuard>
          </ErrorBoundary>
        </div>

        <div className={`flex-1 flex flex-col ${activeTab === 'catalogo' ? '' : 'hidden'}`}>
          <ErrorBoundary>
            <PremiumGuard featureName="Inventario de Productos">
              {(activeTab === 'catalogo' || mountedViews.catalogo) && (
                <Suspense fallback={<div className="flex-1 p-4 space-y-4"><div className="skeleton h-10 w-40" /><div className="skeleton h-32" /><div className="skeleton h-48" /></div>}>
                  <ProductsView rates={rates} triggerHaptic={triggerHaptic} />
                </Suspense>
              )}
            </PremiumGuard>
          </ErrorBoundary>
        </div>

        <div className={`flex-1 flex flex-col ${activeTab === 'inicio' ? '' : 'hidden'}`}>
          <ErrorBoundary>
            <DashboardView rates={rates} onRefreshRates={updateData} loadingRates={loadingRates} triggerHaptic={triggerHaptic} onNavigate={(tab) => { if (tab === 'ajustes') { if (!isCajero) navigateTab('ajustes'); } else { navigateTab(tab); } }} theme={theme} toggleTheme={toggleTheme} isActive={activeTab === 'inicio'} />
          </ErrorBoundary>
        </div>

        {/* Lazy views — mount on first access, then stay persistent */}
        <Suspense fallback={<div className="flex-1 p-4 space-y-4"><div className="skeleton h-10 w-40" /><div className="skeleton h-32" /><div className="skeleton h-48" /></div>}>
          {(activeTab === 'kardex' || mountedViews.kardex) && (
            <div data-view="kardex" className={`flex-1 flex flex-col ${activeTab === 'kardex' ? '' : 'hidden'}`}>
              <ErrorBoundary>
                <KardexView isActive={activeTab === 'kardex'} />
              </ErrorBoundary>
            </div>
          )}
          {(activeTab === 'clientes' || mountedViews.clientes) && (
            <div data-view="clientes" className={`flex-1 flex flex-col ${activeTab === 'clientes' ? '' : 'hidden'}`}>
              <ErrorBoundary>
                <PremiumGuard featureName="Gestión de Clientes" isShop={true}>
                  <CustomersView triggerHaptic={triggerHaptic} rates={rates} isActive={activeTab === 'clientes'} />
                </PremiumGuard>
              </ErrorBoundary>
            </div>
          )}
          {!isCajero && (activeTab === 'reportes' || mountedViews.reportes) && (
            <div data-view="reportes" className={`flex-1 flex flex-col ${activeTab === 'reportes' ? '' : 'hidden'}`}>
              <ErrorBoundary>
                <PremiumGuard featureName="Reportes Históricos" isShop={true}>
                  <ReportsView rates={rates} triggerHaptic={triggerHaptic} onNavigate={navigateTab} isActive={activeTab === 'reportes'} />
                </PremiumGuard>
              </ErrorBoundary>
            </div>
          )}
          {!isCajero && (activeTab === 'ajustes' || mountedViews.ajustes) && (
            <div data-view="ajustes" className={`flex-1 flex flex-col ${activeTab === 'ajustes' ? '' : 'hidden'}`}>
              <ErrorBoundary>
                <SettingsView
                  theme={theme}
                  toggleTheme={toggleTheme}
                  triggerHaptic={triggerHaptic}
                  isTab={true}
                  rates={rates}
                />
              </ErrorBoundary>
            </div>
          )}
        </Suspense>

      </main>

      {!isMonitorMode && (!requireLogin || usuarioActivo) && <IntercomWidget
        primaryDeviceId={deviceId}
        deviceId={deviceId}
        senderRole="pos"
        senderName={usuarioActivo?.nombre || 'Caja'}
        dark={theme === 'dark'}
        hideFloatingOnDesktop={true}
        openRequest={intercomOpenRequest}
        onUnreadCountChange={setIntercomUnreadCount}
      />}
      <SupervisorRateNotification />
      <SupervisorInventoryNotification />
      </ProductProvider>
      </CartProvider>
      
      <CommandPalette 
          isOpen={isCommandPaletteOpen} 
          onClose={() => setIsCommandPaletteOpen(false)} 
          onToggle={() => setIsCommandPaletteOpen(p => !p)} 
          navigateTo={setActiveTab} 
      />

      {/* Bottom Nav — solo en móvil/tablet (< lg); en laptop/escritorio se usa DesktopNavRail */}
      {!isKeyboardOpen && (
        <div className="lg:hidden fixed bottom-0 left-0 right-0 px-3 sm:px-6 pb-[env(safe-area-inset-bottom)] pt-0 mb-4 max-w-full mx-auto z-30 pointer-events-none animate-in slide-in-from-bottom-4 duration-300">
          <div className="bg-slate-900 dark:bg-slate-950 rounded-2xl p-1 flex justify-between items-center shadow-xl shadow-slate-900/30 border border-white/10 ring-1 ring-black/5 pointer-events-auto">
            {TABS.map(tab => (
              <TabButton
                key={tab.id}
                icon={<tab.icon size={18} strokeWidth={activeTab === tab.id ? 3 : 2} />}
                label={tab.label}
                isActive={activeTab === tab.id}
                onClick={() => { triggerHaptic(); navigateTab(tab.id); }}
                onPrefetch={() => prefetchTab(tab.id)}
                data-tour={`tab-${tab.id}`}
              />
            ))}


            {installPrompt && activeTab === 'inicio' && (
              <button onClick={() => { triggerHaptic(); handleInstall(); }} className="flex-1 flex flex-col items-center justify-center gap-0.5 py-2 rounded-xl transition-all duration-300 bg-brand text-white shadow-md animate-pulse">
                <Download size={20} strokeWidth={3} />
              </button>
            )}

            {/* iOS: botón manual de instalación */}
            {!installPrompt && showIOSButton && activeTab === 'inicio' && (
              <button onClick={() => { triggerHaptic(); setShowIOSInstall(true); }} className="flex-1 flex flex-col items-center justify-center gap-0.5 py-2 rounded-xl transition-all duration-300 bg-brand text-white shadow-md animate-pulse">
                <Download size={20} strokeWidth={3} />
              </button>
            )}

            {/* Intercomunicador anclado en barra inferior para escritorio (evita solapar con Bottom Nav y COBRAR F9) */}
            {(!requireLogin || usuarioActivo) && (
              <>
                <span className="hidden lg:block mx-1.5 h-8 w-px bg-white/15 shrink-0" aria-hidden="true" />
                <IntercomNavButton
                  unreadCount={intercomUnreadCount}
                  onClick={() => { triggerHaptic(); setIntercomOpenRequest(n => n + 1); }}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* iOS Install Instructions Modal */}
      {showIOSInstall && (
        <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-sm flex items-end justify-center p-0 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-900 w-full max-w-sm rounded-t-[2rem] p-6 shadow-2xl animate-in slide-in-from-bottom-10 duration-200">
            <div className="flex justify-between items-start mb-5">
              <div>
                <h3 className="text-lg font-black text-slate-800 dark:text-white">Instalar App</h3>
                <p className="text-xs text-slate-400 mt-1">Sigue estos pasos en Safari</p>
              </div>
              <button onClick={() => { setShowIOSInstall(false); localStorage.setItem('ios_install_dismissed', '1'); }} className="p-2 bg-slate-100 dark:bg-slate-800 rounded-full text-slate-500">
                <X size={18} />
              </button>
            </div>
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 bg-brand-light dark:bg-surface-800/30 rounded-full flex items-center justify-center shrink-0 text-brand-dark font-bold text-sm">1</div>
                <p className="text-sm text-slate-600 dark:text-slate-300">Toca el botón <strong>Compartir</strong> <span className="inline-block w-5 h-5 align-middle">⬆️</span> en la barra de Safari</p>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 bg-brand-light dark:bg-surface-800/30 rounded-full flex items-center justify-center shrink-0 text-brand-dark font-bold text-sm">2</div>
                <p className="text-sm text-slate-600 dark:text-slate-300">Busca y toca <strong>"Agregar a la pantalla de inicio"</strong></p>
              </div>
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 bg-emerald-100 dark:bg-emerald-900/30 rounded-full flex items-center justify-center shrink-0 text-emerald-600 font-bold text-sm">✓</div>
                <p className="text-sm text-slate-600 dark:text-slate-300">¡Listo! La app aparecerá como un ícono en tu teléfono</p>
              </div>
            </div>
            <button onClick={() => { setShowIOSInstall(false); localStorage.setItem('ios_install_dismissed', '1'); }} className="w-full mt-6 py-3 bg-brand text-white font-bold rounded-xl shadow-lg active:scale-95 transition-transform">
              Entendido
            </button>
          </div>
        </div>
      )}

      {/* Admin Panel Modal */}
      {showAdminPanel && (
        <div className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl p-6 shadow-2xl">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <FlaskConical className="text-brand" /> Panel Dev
              </h2>
              <button onClick={() => setShowAdminPanel(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>

            <div className="space-y-3">
              <button
                onClick={() => { triggerHaptic(); setShowTester(true); setShowAdminPanel(false); }}
                className="w-full bg-brand-dark hover:bg-brand text-white font-bold py-3 rounded-lg text-sm uppercase tracking-wider transition-colors"
              >
                🚀 Abrir Tester
              </button>
              {import.meta.env.DEV && (
                <button
                  onClick={() => {
                    triggerHaptic();
                    const url = new URL(window.location.href);
                    url.searchParams.set('recovery-lab', '1');
                    window.location.assign(url.href);
                  }}
                  className="w-full bg-emerald-700 hover:bg-emerald-600 text-white font-bold py-3 rounded-lg text-sm uppercase tracking-wider transition-colors"
                >
                  🧪 Laboratorio de recuperación (sin Supabase)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

function TabButton({ icon, label, isActive, onClick, onPrefetch, 'data-tour': dataTour }) {
  return (
    <button
      data-tour={dataTour}
      onClick={onClick}
      onPointerEnter={onPrefetch}
      onTouchStart={onPrefetch}
      className="flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl transition-all duration-300"
    >
      <span className={`flex items-center justify-center w-9 h-9 rounded-full transition-all duration-300 ${isActive ? 'bg-brand text-white shadow-md' : 'text-slate-400 hover:text-white hover:bg-white/5'}`}>
        {icon}
      </span>
      {isActive && <span className="text-[10px] font-bold tracking-wide text-white leading-none whitespace-nowrap animate-in zoom-in duration-200">{label}</span>}
    </button>
  );
}
