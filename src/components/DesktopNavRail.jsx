import { memo } from 'react';
import { MessageSquare, LogOut } from 'lucide-react';

/**
 * DesktopNavRail — Barra lateral fina (64px) en tema claro integrado para laptop/escritorio (lg:).
 * Estándar Material Design Navigation Rail + Apple HIG (botones ≥52px, 1 toque, 0px de altura robada).
 * En celulares (< lg) permanece oculta y se usa la barra inferior tradicional.
 */
const DesktopNavRail = memo(function DesktopNavRail({
    tabs = [],
    activeTab,
    onSelectTab,
    onPrefetchTab,
    showIntercom = false,
    intercomUnreadCount = 0,
    onOpenIntercom,
    showLogout = false,
    userName = '',
    onLogout,
}) {
    return (
        <aside
            aria-label="Navegación principal"
            className="hidden lg:flex lg:flex-col w-16 shrink-0 h-full bg-white dark:bg-slate-900 border-r border-slate-200/80 dark:border-slate-800 py-2.5 px-1.5 items-center justify-between z-30 select-none"
        >
            {/* Parte superior: Mini logo + Pestañas principales */}
            <div className="w-full flex flex-col items-center min-h-0 flex-1">
                <div className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-100 dark:border-slate-800 p-1 flex items-center justify-center mb-2.5 shrink-0">
                    <img
                        src="/logo.png"
                        alt="Donde Juancho"
                        className="w-full h-full object-contain"
                    />
                </div>

                <div className="w-8 h-px bg-slate-100 dark:bg-slate-800 mb-2 shrink-0" />

                <nav className="w-full flex flex-col items-center gap-1 overflow-y-auto scrollbar-hide">
                    {tabs.map((tab) => {
                        const TabIcon = tab.icon;
                        const isActive = activeTab === tab.id;
                        const shortLabel =
                            tab.label === 'Inventario'
                                ? 'Invent.'
                                : tab.label === 'Contactos'
                                    ? 'Clientes'
                                    : tab.label;

                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => onSelectTab(tab.id)}
                                onPointerEnter={() => onPrefetchTab?.(tab.id)}
                                onTouchStart={() => onPrefetchTab?.(tab.id)}
                                data-tour={`rail-${tab.id}`}
                                aria-current={isActive ? 'page' : undefined}
                                title={tab.label}
                                className={`w-full min-h-[52px] px-1 py-1.5 rounded-xl flex flex-col items-center justify-center gap-1 relative transition-colors active:scale-95 cursor-pointer touch-manipulation ${
                                    isActive
                                        ? 'bg-brand/10 dark:bg-brand/20 text-brand dark:text-brand'
                                        : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100'
                                }`}
                            >
                                {isActive && (
                                    <span
                                        aria-hidden="true"
                                        className="absolute left-0 top-2.5 bottom-2.5 w-1 rounded-r-full bg-brand"
                                    />
                                )}
                                <TabIcon size={19} strokeWidth={isActive ? 2.5 : 2} />
                                <span className={`text-[9.5px] leading-none truncate max-w-full ${isActive ? 'font-black' : 'font-bold'}`}>
                                    {shortLabel}
                                </span>
                            </button>
                        );
                    })}
                </nav>
            </div>

            {/* Acciones inferiores: Chat + Cerrar sesión */}
            {((showIntercom && onOpenIntercom) || (showLogout && onLogout)) && (
                <div className="w-full pt-2 border-t border-slate-100 dark:border-slate-800 shrink-0 flex flex-col gap-1.5">
                    {showIntercom && onOpenIntercom && (
                        <button
                            type="button"
                            onClick={onOpenIntercom}
                            aria-label="Abrir Chat"
                            title="Chat"
                            className="w-full min-h-[52px] px-1 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200/70 dark:border-indigo-800/60 flex flex-col items-center justify-center gap-1 transition-colors active:scale-95 cursor-pointer touch-manipulation relative"
                        >
                            <MessageSquare size={18} strokeWidth={2.2} />
                            <span className="text-[9.5px] font-bold leading-none">Chat</span>
                            {intercomUnreadCount > 0 && (
                                <span className="absolute top-1 right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-black flex items-center justify-center shadow">
                                    {intercomUnreadCount}
                                </span>
                            )}
                        </button>
                    )}
                    {showLogout && onLogout && (
                        <button
                            type="button"
                            onClick={onLogout}
                            aria-label={userName ? `Cerrar sesión (${userName})` : 'Cerrar sesión'}
                            title={userName ? `Cerrar sesión (${userName})` : 'Cerrar sesión'}
                            className="w-full min-h-[52px] px-1 py-1.5 rounded-xl text-slate-500 dark:text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 dark:hover:text-rose-400 border border-transparent hover:border-rose-200/70 dark:hover:border-rose-900/50 flex flex-col items-center justify-center gap-1 transition-colors active:scale-95 cursor-pointer touch-manipulation"
                        >
                            <LogOut size={18} strokeWidth={2.2} />
                            <span className="text-[9.5px] font-bold leading-none">Salir</span>
                        </button>
                    )}
                </div>
            )}
        </aside>
    );
});

export default DesktopNavRail;
