// v1.2.0: Rebrand al design system "Precios al Día" — shadow-tone-sm en cards, font-display en totales, text-accent para Bs (BCV-derived), reveal-on-scroll.
import React, { useState, useEffect, useRef, useMemo } from 'react';
import ProductImage from '../components/common/ProductImage';
import { processVoidSale, isRecyclableSale } from '../utils/voidSaleProcessor';
import { storageService } from '../utils/storageService';
import { withLock } from '../utils/withLock';
import { showToast } from '../components/Toast';
import { BarChart3, TrendingUp, Package, AlertTriangle, ShoppingCart, Store, Users, Settings, LogOut, Bell, BellOff, Lock, Coins, Wallet, CheckCircle2 } from 'lucide-react';
import { formatBs, formatCop } from '../utils/calculatorUtils';
import DashboardStats from '../components/Dashboard/DashboardStats';
import DashboardPaymentBreakdown from '../components/Dashboard/DashboardPaymentBreakdown';
import SalesHistory from '../components/Dashboard/SalesHistory';
import SalesChart from '../components/Dashboard/SalesChart';
import ConfirmModal from '../components/ConfirmModal';
import CierreCajaWizard from '../components/Dashboard/CierreCajaWizard';
import CierreCajaSummaryModal from '../components/Dashboard/CierreCajaSummaryModal';
import { generateTicketPDF, printThermalTicket } from '../utils/ticketGenerator';
import { shareSaleWhatsApp } from '../utils/dashboardActions';
import { generateDailyClosePDF } from '../utils/dailyCloseGenerator';
import { useNotifications } from '../hooks/useNotifications';
import SyncStatus from '../components/SyncStatus';
import { useProductContext } from '../context/ProductContext';
import { useCart } from '../context/CartContext';
import { useSecurity } from '../hooks/useSecurity';
import { useAudit } from '../hooks/useAudit';
import { useAuthStore } from '../hooks/store/useAuthStore';
import { getLocalISODate } from '../utils/dateHelpers';
import { getOpenShiftMovements } from '../utils/shiftScope';
import { buildShiftCloseSummary, shiftScopeRequiresClose } from '../utils/shiftCloseSummary';
import { pushCriticalCloudSync } from '../hooks/useCloudSync';
import {
    enqueuePendingCloseSignal,
    flushPendingCloseSignals,
    hasPendingCloseSignal,
} from '../services/shiftCloseSignalService';
import Skeleton from '../components/Skeleton';
import { useDashboardData } from '../hooks/useDashboardData';
import { useDashboardMetrics } from '../hooks/useDashboardMetrics';
import { TicketClientModal, DeleteHistoryModal, RecycleOfferModal } from '../components/Dashboard/DashboardModals';
import { useReveal } from '../hooks/useReveal';
import MonitorView from './MonitorView';
import { useOfflineQueue } from '../hooks/useOfflineQueue';
import { useGastosInternos } from '../hooks/useGastosInternos';
import GastosInternosModal from '../components/GastosInternos/GastosInternosModal';
import { Receipt } from 'lucide-react';

const SALES_KEY = 'bodega_sales_v1';
export default function DashboardView({ rates, onRefreshRates, loadingRates, triggerHaptic, onNavigate, theme, toggleTheme, isActive }) {
    const { notifyCierrePendiente, requestPermission } = useNotifications();
    const { deviceId } = useSecurity();
    const usuarioActivo = useAuthStore(s => s.usuarioActivo);
    const isCajero = usuarioActivo?.rol === 'CAJERO';
    const blindModeEnabled = useAuthStore(s => s.blindModeEnabled);
    const isBlindMode = isCajero || blindModeEnabled;
    const { log: auditLog } = useAudit();
    const { products, setProducts, hydrateProducts, isLoadingProducts, effectiveRate: bcvRate, copEnabled, copPrimary, tasaCop, rateMode } = useProductContext();
    const syncProductsFromStorage = hydrateProducts || setProducts;
    const { loadCart } = useCart();
    
    // Auth actions
    const logout = useAuthStore(s => s.logout);
    const requireLogin = useAuthStore(s => s.requireLogin);
    const lastTouchLogoutRef = useRef(0);

    const handleLogout = (e) => {
        const now = Date.now();
        if (now - lastTouchLogoutRef.current < 500) return;
        lastTouchLogoutRef.current = now;
        if (e) {
            e.preventDefault?.();
            e.stopPropagation?.();
        }
        triggerHaptic && triggerHaptic();
        logout();
    };

    // Data loading
    const { sales, setSales, customers, setCustomers, isLoadingLocal, refreshData } = useDashboardData(isActive, requestPermission);
    const isLoading = isLoadingProducts || isLoadingLocal;

    // Gastos Internos & Autoconsumo hook
    const { isAddGastoOpen, setIsAddGastoOpen, registrarGasto, registrarAutoconsumo, anularGasto } = useGastosInternos({
        bcvRate, tasaCop, copEnabled, triggerHaptic, auditLog, sales, setSales
    });

    // UI state
    const [showMonitor, setShowMonitor] = useState(false);
    const [notificationsEnabled, setNotificationsEnabled] = useState(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            return Notification.permission === 'granted';
        }
        return false;
    });

    useEffect(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            const checkPermission = () => {
                setNotificationsEnabled(Notification.permission === 'granted');
            };
            const handleVisibility = () => {
                if (document.visibilityState === 'visible') checkPermission();
            };
            window.addEventListener('focus', checkPermission);
            document.addEventListener('visibilitychange', handleVisibility);
            return () => {
                window.removeEventListener('focus', checkPermission);
                document.removeEventListener('visibilitychange', handleVisibility);
            };
        }
    }, []);

    const toggleNotifications = () => {
        triggerHaptic && triggerHaptic();
        
        if (!('Notification' in window)) {
            showToast('Tu navegador no soporta notificaciones de sistema', 'error');
            return;
        }

        if (Notification.permission === 'granted') {
            showToast('Las notificaciones del sistema ya están activadas 🔔', 'info');
            setNotificationsEnabled(true);
        } else if (Notification.permission === 'denied') {
            showToast('Notificaciones bloqueadas. Actívalas en la configuración de la página.', 'warning');
            setNotificationsEnabled(false);
        } else {
            // Solicitar permisos de notificación nativos por primera vez
            Notification.requestPermission().then(permission => {
                const isGranted = permission === 'granted';
                setNotificationsEnabled(isGranted);
                if (isGranted) {
                    showToast('¡Notificaciones del sistema activadas! 🔔', 'success');
                    try {
                        new Notification('Donde Juancho POS', {
                            body: 'Las notificaciones del sistema están listas y activas.',
                            icon: '/apple-touch-icon.png'
                        });
                    } catch (e) {}
                } else {
                    showToast('Permiso de notificaciones denegado', 'error');
                }
            }).catch(() => {
                showToast('Error al solicitar permisos de notificación', 'error');
            });
        }
    };
    const { isOnline } = useOfflineQueue();
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [deleteConfirmText, setDeleteConfirmText] = useState('');
    const [voidSaleTarget, setVoidSaleTarget] = useState(null);
    const [isCashReconOpen, setIsCashReconOpen] = useState(false);
    const [ticketPendingSale, setTicketPendingSale] = useState(null);
    const [ticketClientName, setTicketClientName] = useState('');
    const [ticketClientPhone, setTicketClientPhone] = useState('');
    const [ticketClientDocument, setTicketClientDocument] = useState('');
    const [recycleOffer, setRecycleOffer] = useState(null);
    const [pullDistance, setPullDistance] = useState(0);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isScrolled, setIsScrolled] = useState(false);
    const [selectedChartDate, setSelectedChartDate] = useState(null);
    const [showTopDeudas, setShowTopDeudas] = useState(false);
    const [showCierreSummary, setShowCierreSummary] = useState(false);
    const [cierreSummaryData, setCierreSummaryData] = useState(null);
    const touchStartY = useRef(0);
    const scrollRef = useRef(null);
    // v1.2.0: reveal-on-scroll para cards de stats y secciones principales.
    const revealRef = useReveal();
    // Combina scrollRef (pull-to-refresh) + revealRef (IntersectionObserver) en un solo nodo.
    const setRootRef = (node) => {
        scrollRef.current = node;
        revealRef.current = node;
    };

    // Escuchar el scroll del contenedor <main> abuelo
    useEffect(() => {
        const mainEl = document.querySelector('main');
        const handleScroll = (e) => {
            if (mainEl) {
                setIsScrolled(mainEl.scrollTop > 10);
            }
        };
        if (mainEl) {
            mainEl.addEventListener('scroll', handleScroll);
        }
        return () => {
            if (mainEl) {
                mainEl.removeEventListener('scroll', handleScroll);
            }
        };
    }, []);

    // Saneamiento de ventas para corregir de forma retroactiva precios erróneos (COP asignados como USD por bug heredado)
    useEffect(() => {
        const sanear = async () => {
            try {
                const sales = await storageService.getItem('bodega_sales_v1', []);
                const products = await storageService.getItem('bodega_products_v1', []);
                if (!sales || sales.length === 0 || !products || products.length === 0) return;
                let changed = false;

                const fixedSales = sales.map(sale => {
                    if (!sale.items) return sale;
                    let saleChanged = false;
                    const fixedItems = sale.items.map(item => {
                        const prod = products.find(p => p.id === item.id || p.name === item.name);
                        if (prod && item.priceUsd > 50 && prod.priceUsdt && parseFloat(prod.priceUsdt) < 20) {
                            saleChanged = true;
                            changed = true;
                            return {
                                ...item,
                                priceUsd: parseFloat(prod.priceUsdt)
                            };
                        }
                        return item;
                    });

                    if (saleChanged) {
                        const totalUsd = fixedItems.reduce((sum, i) => sum + (i.priceUsd * i.qty), 0);
                        const totalBs = sale.rate ? totalUsd * sale.rate : sale.totalBs;
                        return {
                            ...sale,
                            items: fixedItems,
                            totalUsd: parseFloat(totalUsd.toFixed(2)),
                            totalBs: parseFloat(totalBs.toFixed(2))
                        };
                    }
                    return sale;
                });

                if (changed) {
                    await storageService.setItem('bodega_sales_v1', fixedSales);
                    window.location.reload();
                }
            } catch (e) {
                console.error('Error al sanear ventas:', e);
            }
        };
        sanear();
    }, []);

    // Reloj digital y fecha en tiempo real
    const [currentTime, setCurrentTime] = useState(new Date());
    useEffect(() => {
        const timer = setInterval(() => {
            setCurrentTime(new Date());
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    const timeString = currentTime.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true });
    const dateString = currentTime.toLocaleDateString('es-VE', { weekday: 'long', day: 'numeric', month: 'long' });
    const formattedDate = dateString.charAt(0).toUpperCase() + dateString.slice(1);

    // Metrics
    const {
        today, todaySales, todayCashFlow, todayApertura,
        todayTotalBs, todayTotalUsd, todayTotalCop, todayItemsSold,
        todayExpenses, todayExpensesUsd, todayProfit,
        getRecentSales, weekData, lowStockProducts,
        totalDeudas, topProducts, paymentBreakdown, todayTopProducts,
        shiftCashFlow, shiftSales, shiftTotalUsd, shiftTotalBs, shiftTotalCop, shiftProfit,
        shiftItemsSold, shiftExpensesUsd, shiftPaymentBreakdown, shiftTopProducts, shiftApertura,
    } = useDashboardMetrics(sales, customers, products, bcvRate);

    const recentSales = useMemo(() => getRecentSales(selectedChartDate), [getRecentSales, selectedChartDate]);

    // Estado del turno: si hay apertura activa o movimientos pendientes, la caja está abierta
    const hasOpenShift = useMemo(() => {
        return Boolean(
            shiftApertura || 
            (shiftCashFlow && shiftCashFlow.length > 0) || 
            (shiftSales && shiftSales.length > 0)
        );
    }, [shiftApertura, shiftCashFlow, shiftSales]);

    const shiftStartDateLabel = useMemo(() => {
        const ap = shiftApertura || todayApertura;
        if (!ap?.timestamp) return null;
        try {
            const dt = new Date(ap.timestamp);
            const now = new Date();
            const isDifferentDay = dt.toDateString() !== now.toDateString();
            if (isDifferentDay) {
                return `Iniciado ${dt.toLocaleDateString('es-VE', { weekday: 'short', day: 'numeric', month: 'short' })} · ${dt.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
            }
        } catch {}
        return null;
    }, [shiftApertura, todayApertura]);

    // Limpiar filtro de fecha al salir de la pestaña de Inicio
    useEffect(() => {
        if (!isActive) {
            setSelectedChartDate(null);
        }
    }, [isActive]);

    // Notificar cierre de caja pendiente (>7pm con ventas o cobros sin cerrar)
    useEffect(() => {
        if (todayCashFlow.length > 0) {
            const ventasHoy = todayCashFlow.filter(s => s.tipo === 'VENTA' || s.tipo === 'VENTA_FIADA' || s.tipo === 'VENTA_CASHEA');
            const deudasHoy = todayCashFlow.filter(s => s.tipo === 'VENTA_FIADA' || s.tipo === 'VENTA_CASHEA');
            notifyCierrePendiente({
                salesCount: ventasHoy.length || todayCashFlow.length,
                totalUsd: todayTotalUsd,
                totalBs: todayTotalBs,
                totalDeudas,
                deudasCount: deudasHoy.length,
            });
        }
    }, [todayCashFlow.length, notifyCierrePendiente, todayTotalUsd, todayTotalBs, totalDeudas]);

    // ── Funciones de Historial Avanzado ──
    const handleVoidSale = async (sale) => {
        setVoidSaleTarget(sale);
    };

    const confirmVoidSale = async () => {
        const sale = voidSaleTarget;
        if (!sale) return;
        setVoidSaleTarget(null);

        try {
            const { updatedSales, updatedProducts, updatedCustomers } = await processVoidSale(sale, sales, products);
            setSales(updatedSales);
            syncProductsFromStorage(updatedProducts);
            setCustomers(updatedCustomers);
            showToast('Venta anulada con éxito', 'success');
            if (isRecyclableSale(sale)) {
                setRecycleOffer(sale);
            }
            
            // Notificar a toda la app para refrescar métricas
            window.dispatchEvent(new CustomEvent('sales-updated'));
        } catch (error) {
            console.error('Error anulando venta:', error);
            showToast('Hubo un problema anulando la venta', 'error');
        }
    };

    const handleShareWhatsApp = (sale) => {
        const saleCustomer = sale.customerId ? customers.find(c => c.id === sale.customerId) : null;
        shareSaleWhatsApp(sale, saleCustomer, bcvRate);
    };

    const handleDownloadPDF = (sale) => {
        triggerHaptic();
        generateTicketPDF(sale, bcvRate);
    };

    const handlePrintTicket = (sale) => {
        triggerHaptic();
        printThermalTicket(sale, bcvRate);
    };

    // ── Registrar cliente para ticket ──
    const handleRegisterClientForTicket = async () => {
        if (!ticketClientName.trim() || !ticketPendingSale) return;

        let createdCustomer = null;
        let updatedSale = null;

        await withLock('pos_write_lock', async () => {
            const freshCustomers = await storageService.getItem('bodega_customers_v1', []) || [];
            const nextCodeNum = freshCustomers.reduce((mx, c) => {
                const numPart = parseInt(c.code?.replace('CLI-', ''), 10);
                return isNaN(numPart) ? mx : Math.max(mx, numPart);
            }, 0) + 1;
            const code = `CLI-${String(nextCodeNum).padStart(5, '0')}`;

            createdCustomer = {
                id: crypto.randomUUID(),
                code,
                name: ticketClientName.trim(),
                documentId: ticketClientDocument.trim() || '',
                phone: ticketClientPhone.trim() || '',
                deuda: 0,
                favor: 0,
                createdAt: new Date().toISOString(),
            };

            const updatedCustomers = [...freshCustomers, createdCustomer];
            await storageService.setItem('bodega_customers_v1', updatedCustomers);
            setCustomers(updatedCustomers);
            window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: 'bodega_customers_v1', value: updatedCustomers } }));

            updatedSale = {
                ...ticketPendingSale,
                customerId: createdCustomer.id,
                customerName: createdCustomer.name,
                customerPhone: createdCustomer.phone,
                // La fusión del servidor (`merge_single_sale_jsonb`) da la victoria a la
                // nube en empate de timestamp: sin `updatedAt` esta edición se descartaba.
                updatedAt: new Date().toISOString(),
            };

            const freshSales = await storageService.getItem(SALES_KEY, []) || [];
            const updatedSales = freshSales.map(s => s.id === updatedSale.id ? updatedSale : s);
            setSales(updatedSales);
            await storageService.setItem(SALES_KEY, updatedSales);
            try {
                const mirrorSales = await storageService.getItem('bodega_sales_mirror_v1', []) || [];
                const updatedMirror = mirrorSales.map(s => s.id === updatedSale.id ? updatedSale : s);
                await storageService.setItem('bodega_sales_mirror_v1', updatedMirror);
            } catch (mErr) {}
        });

        setTicketPendingSale(null);
        setTicketClientName('');
        setTicketClientPhone('');
        setTicketClientDocument('');
        if (updatedSale) {
            handleShareWhatsApp(updatedSale);
        }
    };

    // Handler: Cierre de Caja
    const handleDailyClose = () => {
        triggerHaptic && triggerHaptic();

        console.log('[CIERRE_CAJA_DEBUG] Evaluando movimientos para cierre de caja:', {
            todayCashFlow_count: todayCashFlow?.length || 0,
            todaySales_count: todaySales?.length || 0,
            shiftCashFlow_count: shiftCashFlow?.length || 0,
            shiftSales_count: shiftSales?.length || 0,
            shiftCashFlow,
            todayCashFlow,
            sales_total_in_memory: sales?.length || 0
        });

        const hasShiftMovements = (shiftCashFlow && shiftCashFlow.length > 0) || (shiftSales && shiftSales.length > 0);
        const hasTodayMovements = (todayCashFlow && todayCashFlow.length > 0) || (todaySales && todaySales.length > 0);

        if (!hasShiftMovements && !hasTodayMovements) {
            showToast('No hay movimientos abiertos para cerrar caja', 'error');
            return;
        }
        setIsCashReconOpen(true);
    };

    // Estado de sincronización del último cierre de caja (Fase 1 + Fase 2B + v1.2.0)
    const [cierreSyncStatus, setCierreSyncStatus] = useState('idle'); // 'idle' | 'syncing' | 'synced' | 'failed'
    const [cierreSyncError, setCierreSyncError] = useState(null);
    const [cierreSignalPending, setCierreSignalPending] = useState(false);
    const lastClosedSalesSnapshotRef = useRef(null);
    const lastClosedRegistroRef = useRef(null);
    const isFlushingCloseSignalRef = useRef(false);
    const cierreSyncRetryableRef = useRef(false);
    const cierreAutoRetryCountRef = useRef(0);
    const CIERRE_AUTO_RETRY_INTERVAL_MS = 10000;
    const CIERRE_AUTO_RETRY_MAX = 6;
    const NON_RETRYABLE_CIERRE_REASONS = new Set(['circuit_breaker', 'too_large', 'not_active', 'monitor', 'merge_vetoed']);

    const resolveActiveDeviceId = () => deviceId || localStorage.getItem('dj_device_id');

    useEffect(() => {
        const refreshSignalPending = () => {
            if (isFlushingCloseSignalRef.current) return;
            const activeId = resolveActiveDeviceId();
            const activeCloseId = lastClosedRegistroRef.current?.cierreId;
            if (!activeId || activeCloseId == null) {
                setCierreSignalPending(false);
                return;
            }
            setCierreSignalPending(hasPendingCloseSignal(activeId, activeCloseId));
        };
        refreshSignalPending();
        window.addEventListener('close_signal_queue_changed', refreshSignalPending);
        return () => window.removeEventListener('close_signal_queue_changed', refreshSignalPending);
    }, [deviceId]);

    const formatCierreSyncError = (reason) => {
        switch (reason) {
            case 'timeout':
                return 'Tiempo de espera agotado (2 min). Se reintentará automáticamente al estabilizarse el internet.';
            case 'too_large':
                return 'El historial de ventas supera el límite de 16 MB para la nube.';
            case 'circuit_breaker':
                return 'Subida pausada por protección de integridad del historial.';
            case 'merge_vetoed':
                return 'La nube no confirmó el nuevo registro de cierre tras la fusión. Pulsa reintentar.';
            case 'merge_reference_unavailable':
                return 'No se pudo consultar la referencia en la nube para fusionar ventas.';
            case 'not_active':
                return 'La sincronización en la nube no está activa en esta caja.';
            default:
                return 'Sin conexión estable con la nube. Se reintentará automáticamente en segundo plano.';
        }
    };

    const syncLatestCloseToCloud = async (salesSnapshot, registroCierre = null) => {
        const activeId = resolveActiveDeviceId();
        setCierreSyncStatus('syncing');
        setCierreSyncError(null);
        setCierreSignalPending(false);
        try {
            const result = await pushCriticalCloudSync('bodega_sales_v1', salesSnapshot, {
                expectedCierreId: registroCierre?.cierreId ?? null,
            });
            if (result?.ok === true) {
                cierreSyncRetryableRef.current = false;
                cierreAutoRetryCountRef.current = 0;
                setCierreSyncStatus('synced');
                setCierreSyncError(null);
                if (activeId && registroCierre?.cierreId != null) {
                    isFlushingCloseSignalRef.current = true;
                    flushPendingCloseSignals(activeId, { immediate: true })
                        .catch(() => {})
                        .finally(() => {
                            isFlushingCloseSignalRef.current = false;
                            setCierreSignalPending(hasPendingCloseSignal(activeId, registroCierre.cierreId));
                        });
                }
                return { ok: true, registroCierre };
            }
            cierreSyncRetryableRef.current = !NON_RETRYABLE_CIERRE_REASONS.has(result?.reason);
            setCierreSyncStatus('failed');
            setCierreSyncError(formatCierreSyncError(result?.reason));
            return { ok: false, registroCierre };
        } catch {
            cierreSyncRetryableRef.current = true;
            setCierreSyncStatus('failed');
            setCierreSyncError(formatCierreSyncError('transport'));
            return { ok: false, registroCierre };
        }
    };

    const handleRetryCierreSync = async () => {
        const freshSales = (await storageService.getItem(SALES_KEY, null)) || lastClosedSalesSnapshotRef.current;
        if (!Array.isArray(freshSales)) return;
        lastClosedSalesSnapshotRef.current = freshSales;
        await syncLatestCloseToCloud(freshSales, lastClosedRegistroRef.current);
    };

    // Auto-reintento cada 10 s mientras el modal siga abierto tras fallo transitorio
    useEffect(() => {
        if (!showCierreSummary || cierreSyncStatus !== 'failed') return;
        if (!cierreSyncRetryableRef.current) return;
        if (cierreAutoRetryCountRef.current >= CIERRE_AUTO_RETRY_MAX) return;

        const timer = setTimeout(() => {
            cierreAutoRetryCountRef.current += 1;
            handleRetryCierreSync().catch(() => {});
        }, CIERRE_AUTO_RETRY_INTERVAL_MS);
        return () => clearTimeout(timer);
    }, [showCierreSummary, cierreSyncStatus]);

    const handleRetryCierreSignal = async () => {
        const activeId = resolveActiveDeviceId();
        const activeCloseId = lastClosedRegistroRef.current?.cierreId;
        if (!activeId) return;
        await flushPendingCloseSignals(activeId, { immediate: true, manual: true });
        if (activeCloseId != null) {
            setCierreSignalPending(hasPendingCloseSignal(activeId, activeCloseId));
        }
    };

    const handleConfirmCashRecon = async (reconData) => {
        try {
            const activeUser = useAuthStore.getState().usuarioActivo;
            const currentCierreId = new Date().getTime();

            // Fase 0 (H5): el registro y el resumen se construyen SIEMPRE desde el
            // scope fresco leído bajo el lock. El estado React (`shiftCashFlow`)
            // puede estar vacío o desfasado y antes producía un turno marcado como
            // cerrado sin su REGISTRO_CIERRE.
            const { updatedSales, registroCierre, summaryObj } = await withLock('pos_write_lock', async () => {
                const freshSales = await storageService.getItem(SALES_KEY, []) || [];
                const existingCloses = freshSales.filter(s => s.tipo === 'REGISTRO_CIERRE');
                const cierreNumber = existingCloses.reduce((mx, s) => Math.max(mx, s.cierreNumber || 0), 0) + 1;

                const freshShiftScope = getOpenShiftMovements(freshSales);
                let registroCierre = null;
                let summaryObj = null;
                if (shiftScopeRequiresClose(freshShiftScope)) {
                    const fresh = buildShiftCloseSummary(freshShiftScope, { bcvRate, products });
                    registroCierre = {
                        id: `cierre_${currentCierreId}`,
                        tipo: 'REGISTRO_CIERRE',
                        cierreId: currentCierreId,
                        cierreNumber: cierreNumber,
                        timestamp: new Date().toISOString(),
                        cajaCerrada: true,
                        summary: {
                            todayTotalUsd: fresh.todayTotalUsd,
                            todayTotalBs: fresh.todayTotalBs,
                            todayProfit: fresh.todayProfit,
                            todayItemsSold: fresh.todayItemsSold,
                            reconData,
                            copEnabled,
                            tasaCop,
                            cashier: {
                                nombre: activeUser?.nombre || 'Cajero',
                                rol: activeUser?.rol || 'CAJERO'
                            }
                        }
                    };
                    summaryObj = {
                        sales: fresh.sales,
                        allSales: fresh.cashFlow,
                        bcvRate,
                        paymentBreakdown: fresh.paymentBreakdown,
                        topProducts: fresh.topProducts,
                        todayTotalUsd: fresh.todayTotalUsd,
                        todayTotalBs: fresh.todayTotalBs,
                        todayProfit: fresh.todayProfit,
                        todayItemsSold: fresh.todayItemsSold,
                        reconData,
                        apertura: freshShiftScope.apertura || shiftApertura || todayApertura,
                        copEnabled,
                        tasaCop,
                    };
                }

                const closingIds = new Set([
                    ...(freshShiftScope.movements || []).map(s => s.id),
                    ...(freshShiftScope.orphans || []).map(s => s.id),
                    ...(freshShiftScope.voided || []).map(s => s.id),
                    ...(freshShiftScope.apertura ? [freshShiftScope.apertura.id] : [])
                ]);
                const freshUpdated = freshSales.map(s => {
                    if (closingIds.has(s.id)) {
                        return { ...s, cajaCerrada: true, cierreId: currentCierreId };
                    }
                    return s;
                });

                if (registroCierre) {
                    freshUpdated.push(registroCierre);
                }

                // Evitar push debounced competidor: `pushCriticalCloudSync` toma el control
                // exclusivo de la subida del cierre inmediatamente al salir del lock.
                await storageService.setItem(SALES_KEY, freshUpdated, { skipCloudSync: true });
                try {
                    await storageService.setItem('bodega_sales_mirror_v1', freshUpdated);
                    localStorage.removeItem('bodega_active_shift_anchor');
                    await storageService.removeItem('bodega_active_shift_v1');
                } catch (_) {}
                return { updatedSales: freshUpdated, registroCierre, summaryObj };
            });

            cierreAutoRetryCountRef.current = 0;
            lastClosedSalesSnapshotRef.current = updatedSales;
            lastClosedRegistroRef.current = registroCierre || null;

            // Fase 2B: persistir intención de señal en `awaiting_upload` justo tras
            // guardar localmente en IndexedDB y ANTES de subir a la nube.
            const activeId = resolveActiveDeviceId();
            if (registroCierre && activeId) {
                enqueuePendingCloseSignal({ deviceId: activeId, registroCierre });
                setCierreSignalPending(hasPendingCloseSignal(activeId, registroCierre.cierreId));
            } else {
                setCierreSignalPending(false);
            }

            if (summaryObj) setCierreSummaryData(summaryObj);
            setSales(updatedSales);
            setIsCashReconOpen(false);
            window.dispatchEvent(new CustomEvent('sales-updated'));

            if (summaryObj) {
                setShowCierreSummary(true);
            } else {
                showToast('Cierre de caja completado (Sin movimientos)', 'success');
            }

            auditLog('VENTA', 'CIERRE_CAJA', 'Cierre de caja completado');

            // Fase 1: subida crítica garantizada sin bloquear el guardado local ya confirmado.
            syncLatestCloseToCloud(updatedSales, registroCierre).catch(() => {});
        } catch (err) {
            console.error('[DashboardView] Error al procesar cierre de caja:', err);
            showToast('Error al procesar el cierre de caja', 'error');
        }
    };

    if (isLoading) {
        return (
            <div className="flex-1 p-3 sm:p-6 space-y-4">
                <Skeleton className="h-14 w-40 rounded-2xl" />
                <div className="grid grid-cols-3 gap-3">
                    <Skeleton className="h-24 rounded-2xl" />
                    <Skeleton className="h-24 rounded-2xl" />
                    <Skeleton className="h-24 rounded-2xl" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                    <Skeleton className="h-32 rounded-3xl" />
                    <Skeleton className="h-32 rounded-3xl" />
                </div>
                <Skeleton className="h-48 rounded-3xl" />
                <Skeleton className="h-24 rounded-2xl" />
            </div>
        );
    }

    // Pull-to-refresh handlers
    const handleTouchStart = (e) => {
        // No iniciar pull-to-refresh si el toque viene del botón de logout
        if (e.target.closest('[data-logout-btn]')) return;
        if (scrollRef.current?.scrollTop === 0) {
            touchStartY.current = e.touches[0].clientY;
        }
    };
    const handleTouchMove = (e) => {
        if (scrollRef.current?.scrollTop > 0) return;
        const diff = e.touches[0].clientY - touchStartY.current;
        if (diff > 0) setPullDistance(Math.min(diff * 0.4, 80));
    };
    const handleTouchEnd = async () => {
        if (pullDistance > 60) {
            setIsRefreshing(true);
            await refreshData(syncProductsFromStorage);
            setIsRefreshing(false);
        }
        setPullDistance(0);
    };

    return (
        <div
            ref={setRootRef}
            className="flex flex-col bg-surface-50 dark:bg-surface-950 p-3 sm:p-5 lg:p-6 xl:p-8"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
        >
            {/* Pull-to-refresh indicator */}
            {(pullDistance > 0 || isRefreshing) && (
                <div className="flex justify-center pb-3 transition-all" style={{ height: pullDistance > 0 ? pullDistance : 40 }}>
                    <div className={`w-6 h-6 rounded-full border-2 border-slate-300 dark:border-slate-700 border-t-brand ${isRefreshing || pullDistance > 60 ? 'animate-spin-slow' : ''}`}
                        style={{ opacity: Math.min(pullDistance / 60, 1), transform: `rotate(${pullDistance * 4}deg)` }}
                    />
                </div>
            )}

            {/* Header / Top Bar adaptativo */}
            <div className={`sticky top-0 z-20 flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-2 md:mb-3 py-2 transition-all duration-200 -mx-3 sm:-mx-5 lg:-mx-6 xl:-mx-8 px-3 sm:px-5 lg:px-6 xl:px-8 bg-surface-50/95 dark:bg-surface-950/95 backdrop-blur-md border-b ${isScrolled ? 'border-slate-200/80 dark:border-slate-800/80 shadow-md' : 'border-slate-100 dark:border-slate-800/60'}`}>
                {/* Lado Izquierdo: Logo (centrado en móviles con el doble de tamaño, alineado a la izquierda en PC) */}
                <div className="w-full flex justify-center md:w-auto md:justify-start relative items-center">
                    {/* Botón de Cerrar Sesión — izquierda absoluta en móvil (oculto en PC) */}
                    {requireLogin && usuarioActivo && (
                        <button
                            type="button"
                            data-logout-btn
                            onClick={handleLogout}
                            onTouchStart={(e) => {
                                e.stopPropagation();
                            }}
                            onTouchEnd={handleLogout}
                            onPointerDown={(e) => {
                                e.stopPropagation();
                            }}
                            className="absolute left-0 top-1/2 -translate-y-1/2 z-40 md:hidden w-11 h-11 rounded-2xl bg-white/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-center text-slate-600 dark:text-slate-300 shadow-sm active:scale-90 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 transition-all cursor-pointer"
                            title={`Cerrar sesión (${usuarioActivo.nombre})`}
                            aria-label={`Cerrar sesión (${usuarioActivo.nombre})`}
                        >
                            <LogOut size={18} strokeWidth={2.2} className="text-slate-600 dark:text-slate-300 translate-x-[0.5px]" />
                        </button>
                    )}

                    <div className="flex items-center justify-center gap-3">
                        <img 
                            src={theme === 'dark' ? './logodark.png' : './logo.png'} 
                            alt="Donde Juancho" 
                            className="h-[75px] md:h-[95px] w-auto object-contain drop-shadow-md scale-110 md:scale-130 origin-left -my-2 md:-my-4 transition-transform" 
                        />
                    </div>
                    {/* Estatus Sync a la derecha absoluta en móvil, relativo normal en PC */}
                    <div className="absolute right-0 top-1/2 -translate-y-1/2 md:relative md:right-auto md:top-auto md:translate-y-0 md:hidden">
                        <SyncStatus />
                    </div>
                </div>

                {/* Centro en PC: Menú de Navegación Compacto (Acciones Rápidas) */}
                <div className="hidden md:flex items-center justify-center gap-2 bg-slate-100/80 dark:bg-slate-900/50 p-1.5 rounded-2xl border border-slate-200/30 dark:border-slate-800/30">
                    <button 
                        onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('ventas'); } }} 
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                    >
                        <ShoppingCart size={18} />
                        <span>Vender</span>
                    </button>
                    <button 
                        onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('catalogo'); } }} 
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                    >
                        <Store size={18} />
                        <span>Inventario</span>
                    </button>
                    <button 
                        onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('clientes'); } }} 
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                    >
                        <Users size={18} />
                        <span>Clientes</span>
                    </button>
                    <button 
                        onClick={() => { triggerHaptic(); setShowMonitor(true); }} 
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200/50 dark:hover:bg-slate-800/50 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                    >
                        <TrendingUp size={18} />
                        <span>Monitor</span>
                    </button>
                    <button 
                        onClick={() => { triggerHaptic && triggerHaptic(); setIsAddGastoOpen(true); }} 
                        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer"
                    >
                        <Receipt size={18} />
                        <span>Gastos</span>
                    </button>
                    {hasOpenShift && (
                        <button 
                            onClick={handleDailyClose} 
                            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 font-bold text-sm transition-all hover:scale-[1.02] active:scale-95 cursor-pointer border border-amber-200/60 dark:border-amber-800/60"
                        >
                            <Lock size={18} />
                            <span>Cerrar Caja</span>
                        </button>
                    )}
                </div>

                {/* Lado Derecho en PC: Reloj, fecha y Sincronización */}
                <div className="hidden md:flex items-center justify-end gap-4">
                    {/* Botón Activar/Silenciar Notificaciones Visuales */}
                    <button
                        onClick={toggleNotifications}
                        className={`flex items-center justify-center p-2 rounded-xl transition-all duration-200 active:scale-95 cursor-pointer ${
                            notificationsEnabled 
                                ? 'text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-950/20' 
                                : 'text-slate-400 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800/50'
                        }`}
                        title={notificationsEnabled ? 'Desactivar notificaciones de tasa' : 'Activar notificaciones de tasa'}
                    >
                        {notificationsEnabled ? <Bell size={18} strokeWidth={2} /> : <BellOff size={18} strokeWidth={2} />}
                    </button>

                    {/* Botón de Cerrar Sesión en PC (izquierda de hora y fecha) */}
                    {requireLogin && usuarioActivo && (
                        <button
                            type="button"
                            onClick={handleLogout}
                            className="flex items-center justify-center p-2 rounded-xl text-slate-400 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors active:scale-95 cursor-pointer"
                            title={`Cerrar sesión (${usuarioActivo.nombre})`}
                            aria-label={`Cerrar sesión (${usuarioActivo.nombre})`}
                        >
                            <LogOut size={18} strokeWidth={2} />
                        </button>
                    )}

                    <div className="flex flex-col items-end gap-0.5">
                        <span className="text-lg font-display font-black text-slate-800 dark:text-white leading-none">
                            {timeString}
                        </span>
                        <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider leading-none">
                            {formattedDate}
                        </span>
                    </div>
                    <div className="h-6 w-[1px] bg-slate-200 dark:bg-slate-800" />
                    <SyncStatus />
                </div>
            </div>

            {/* Acciones Rápidas en Móvil (Ocultas en PC) */}
            <div className="grid grid-cols-6 gap-1 mb-5 md:hidden">
                <button 
                    onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('ventas'); } }} 
                    className="bg-brand hover:bg-brand-dark text-white dark:text-slate-950 rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                >
                    <ShoppingCart size={16} />
                    <span className="text-[9px] font-bold">Vender</span>
                </button>
                <button 
                    onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('catalogo'); } }} 
                    className="bg-brand hover:bg-brand-dark text-white dark:text-slate-950 rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                >
                    <Store size={16} />
                    <span className="text-[9px] font-bold">Inventario</span>
                </button>
                <button 
                    onClick={() => { if (onNavigate) { triggerHaptic(); onNavigate('clientes'); } }} 
                    className="bg-brand hover:bg-brand-dark text-white dark:text-slate-950 rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                >
                    <Users size={16} />
                    <span className="text-[9px] font-bold">Clientes</span>
                </button>
                <button 
                    onClick={() => { triggerHaptic(); setShowMonitor(true); }} 
                    className="bg-brand hover:bg-brand-dark text-white dark:text-slate-950 rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                >
                    <TrendingUp size={16} />
                    <span className="text-[9px] font-bold">Monitor</span>
                </button>
                <button 
                    onClick={() => { triggerHaptic && triggerHaptic(); setIsAddGastoOpen(true); }} 
                    className="bg-rose-500 hover:bg-rose-600 text-white rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                >
                    <Receipt size={16} />
                    <span className="text-[9px] font-bold">Gastos</span>
                </button>
                {hasOpenShift && (
                    <button 
                        onClick={handleDailyClose} 
                        className="bg-amber-500 hover:bg-amber-600 text-white rounded-xl p-2 flex flex-col items-center justify-center gap-1 shadow-tone-sm transition-all cursor-pointer"
                    >
                        <Lock size={16} />
                        <span className="text-[9px] font-bold">Cierre</span>
                    </button>
                )}
            </div>

            {/* ── CAJERO: vista simplificada + Botón Prominente de Cierre de Caja ── */}
            {isCajero ? (
                <div className="space-y-4 mb-5">
                    {/* Banner de Fondo Inicial para Cajero */}
                    {(shiftApertura || todayApertura) && (
                        <div className="card !p-4 !rounded-2xl bg-gradient-to-r from-emerald-500/15 via-emerald-500/5 to-transparent border border-emerald-500/30 relative overflow-hidden shadow-tone-sm">
                            <div className="flex items-center justify-between flex-wrap gap-2">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-emerald-500/20 rounded-xl flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                                        <Coins size={20} />
                                    </div>
                                    <div>
                                        <div className="flex items-center gap-2 mb-1">
                                            <p className="text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Fondo Inicial en Caja (Apertura)</p>
                                            {(shiftApertura?.sellerName || todayApertura?.sellerName) && (
                                                <span className="text-[10px] text-slate-400 font-medium">· {shiftApertura?.sellerName || todayApertura?.sellerName}</span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-2 flex-wrap">
                                            {/* Zona de Bolívares */}
                                            <div className="flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 dark:bg-emerald-900/30 border border-emerald-500/30 rounded-xl">
                                                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Efectivo Bs:</span>
                                                <span className="font-outfit text-base font-black text-slate-800 dark:text-white">
                                                    {formatBs((shiftApertura || todayApertura).openingBs || 0)} Bs
                                                </span>
                                            </div>

                                            {/* Zona de Dólares ($) */}
                                            {(shiftApertura || todayApertura).openingUsd > 0 && (
                                                <div className="flex items-center gap-1.5 px-3 py-1 bg-blue-500/10 dark:bg-blue-900/30 border border-blue-500/30 rounded-xl">
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">Efectivo $:</span>
                                                    <span className="font-outfit text-base font-black text-blue-700 dark:text-blue-300">
                                                        ${(shiftApertura || todayApertura).openingUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
                                                    </span>
                                                </div>
                                            )}

                                            {/* Zona de Pesos COP */}
                                            {(shiftApertura || todayApertura).openingCop > 0 && (
                                                <div className="flex items-center gap-1.5 px-3 py-1 bg-amber-500/10 dark:bg-amber-900/30 border border-amber-500/30 rounded-xl">
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-amber-600 dark:text-amber-400">Efectivo COP:</span>
                                                    <span className="font-outfit text-base font-black text-amber-700 dark:text-amber-300">
                                                        {formatCop((shiftApertura || todayApertura).openingCop)} COP
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 flex-wrap">
                                    {shiftStartDateLabel && (
                                        <span className="text-[9.5px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/80 px-2 py-0.5 rounded-lg border border-amber-500/30">
                                            {shiftStartDateLabel}
                                        </span>
                                    )}
                                    <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-950/80 px-2.5 py-1 rounded-lg border border-emerald-500/20">
                                        TURNO ACTIVO
                                    </span>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="grid grid-cols-2 gap-3">
                        <div className="reveal card !p-4 !rounded-2xl relative overflow-hidden">
                            <div className="absolute -right-4 -top-4 w-16 h-16 bg-brand-light dark:bg-surface-800/10 rounded-full blur-2xl" />
                            <div className="w-9 h-9 bg-brand-light dark:bg-surface-800/30 rounded-xl flex items-center justify-center mb-2">
                                <ShoppingCart size={18} className="text-brand" />
                            </div>
                            <p className="font-outfit text-4xl font-semibold text-surface-700 dark:text-surface-100 leading-none">{shiftSales.length}</p>
                            <p className="text-[11px] font-medium text-surface-400 mt-1">{shiftSales.length === 1 ? 'venta en este turno' : 'ventas en este turno'}</p>
                            <p className="text-[10px] font-bold text-brand mt-1">${shiftTotalUsd.toFixed(2)} · {formatBs(shiftTotalBs)} Bs</p>
                        </div>
                        <div className="reveal card !p-4 !rounded-2xl relative overflow-hidden">
                            <div className="absolute -right-4 -top-4 w-16 h-16 bg-emerald-50 dark:bg-emerald-900/10 rounded-full blur-2xl" />
                            <div className="w-9 h-9 bg-emerald-100 dark:bg-emerald-900/30 rounded-xl flex items-center justify-center mb-2">
                                <Package size={18} className="text-emerald-500" />
                            </div>
                            <p className="font-outfit text-4xl font-semibold text-surface-700 dark:text-surface-100 leading-none">{shiftItemsSold}</p>
                            <p className="text-[11px] font-medium text-surface-400 mt-1">{shiftItemsSold === 1 ? 'artículo vendido' : 'artículos vendidos'}</p>
                        </div>
                    </div>

                    {/* Botón de Cierre de Caja para Cajero */}
                    {hasOpenShift ? (
                        <button
                            onClick={handleDailyClose}
                            className="w-full py-4 px-6 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white font-black text-sm uppercase tracking-wider shadow-lg shadow-amber-500/25 flex items-center justify-center gap-3 transition-all active:scale-[0.98] cursor-pointer"
                        >
                            <Lock size={20} />
                            <span>Cerrar Caja (Turno Actual)</span>
                        </button>
                    ) : (
                        <div className="w-full bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 rounded-2xl p-4 flex items-center justify-center gap-3 text-emerald-700 dark:text-emerald-300 shadow-sm">
                            <CheckCircle2 size={20} className="text-emerald-500" />
                            <span className="text-xs sm:text-sm font-black">Caja Cerrada · No hay turno activo pendiente de cierre</span>
                        </div>
                    )}
                </div>
            ) : (
            /* ── ADMIN: layout completo ── */
            <div className={`${(lowStockProducts.length > 0 || topProducts.length > 0) ? 'lg:grid lg:grid-cols-[1fr_300px] xl:grid-cols-[1fr_340px] lg:gap-6 lg:items-start' : ''}`}>

            {/* LEFT: Stats + Payment + Chart */}
            <div>
            {/* Stats Cards */}
            <DashboardStats
                deviceId={deviceId}
                todayTotalUsd={shiftTotalUsd}
                todayTotalBs={shiftTotalBs}
                todayTotalCop={shiftTotalCop}
                todaySales={shiftSales}
                todayItemsSold={shiftItemsSold}
                todayExpenses={todayExpenses}
                todayExpensesUsd={shiftExpensesUsd}
                todayProfit={shiftProfit}
                bcvRate={bcvRate}
                rateMode={rateMode}
                todayCashFlow={shiftCashFlow}
                totalDeudas={totalDeudas}
                showTopDeudas={showTopDeudas}
                setShowTopDeudas={setShowTopDeudas}
                triggerHaptic={triggerHaptic}
                onDailyClose={handleDailyClose}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
                tasaCop={tasaCop}
                onTasaClick={() => setShowMonitor(true)}
                apertura={shiftApertura || todayApertura}
            />

            {/* Pago por Metodo */}
            <DashboardPaymentBreakdown
                paymentBreakdown={shiftPaymentBreakdown}
                todayTotalBs={shiftTotalBs}
                bcvRate={bcvRate}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
                tasaCop={tasaCop}
            />

            {/* Gráfica semanal */}
            <SalesChart
                weekData={weekData}
                selectedDate={selectedChartDate}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
                tasaCop={tasaCop}
                bcvRate={bcvRate}
                onDayClick={(date) => {
                    triggerHaptic();
                    setSelectedChartDate(prev => prev === date ? null : date);
                    setTimeout(() => {
                        window.scrollBy({ top: 150, behavior: 'smooth' });
                    }, 50);
                }}
            />

            </div>{/* end LEFT column */}

            {/* RIGHT: Low stock + Top products */}
            <div>
            {/* Bajo Stock — v1.2.0: reveal + shadow-tone-sm */}
            {lowStockProducts.length > 0 && (
                <div className="bg-surface dark:bg-surface-100 rounded-2xl p-4 border border-amber-200 dark:border-amber-800/30 shadow-tone-sm mb-5">
                    <h3 className="text-xs font-bold text-amber-500 uppercase mb-3 flex items-center gap-1">
                        <AlertTriangle size={12} /> Bajo Stock ({lowStockProducts.length})
                    </h3>
                    <div className="space-y-2">
                        {lowStockProducts.map(p => (
                            <div key={p.id} className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 overflow-hidden">
                                    <ProductImage
                                        src={p.image}
                                        alt={p.name}
                                        className="w-full h-full object-contain"
                                        fallback={<Package size={14} className="text-slate-400" />}
                                    />
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{p.name}</p>
                                </div>
                                <span className={`text-xs font-black px-2 py-0.5 rounded-full ${(p.stock ?? 0) === 0 ? 'bg-red-100 text-red-600 dark:bg-red-900/20 dark:text-red-400' : 'bg-amber-100 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400'
                                    }`}>
                                    {p.stock ?? 0} {p.unit === 'kg' ? 'kg' : p.unit === 'litro' ? 'lt' : 'ud'}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Top Productos — v1.2.0: reveal + shadow-tone-sm, text-accent para Bs (BCV-derived) */}
            {topProducts.length > 0 && (
                <div className="bg-surface dark:bg-surface-100 rounded-2xl p-4 border border-surface-200 dark:border-surface-700 shadow-tone-sm mb-5">
                    <h3 className="text-xs font-bold text-slate-400 uppercase mb-3 flex items-center gap-1">
                        <TrendingUp size={12} /> Más Vendidos
                    </h3>
                    <div className="space-y-2">
                        {topProducts.map((p, i) => (
                            <div key={p.name} className="flex items-center gap-3">
                                <span className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-black ${i === 0 ? 'bg-amber-100 text-amber-600' : i === 1 ? 'bg-slate-200 text-slate-500' : 'bg-orange-50 text-orange-400'
                                    }`}>{i + 1}</span>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{p.name}</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">{p.qty} vendidos</p>
                                    <p className={`text-[10px] ${copEnabled && copPrimary ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>
                                        {copEnabled && copPrimary && tasaCop > 0
                                            ? `${formatCop(p.revenue * tasaCop)} COP`
                                            : `$${p.revenue.toFixed(2)}`}
                                    </p>
                                    {/* v1.2.0: Bs (BCV-derived) destacado con text-accent-600 */}
                                    {copEnabled && tasaCop > 0
                                        ? <p className="text-[10px] text-accent-600 dark:text-accent-400">
                                            {copPrimary
                                                ? `$${p.revenue.toFixed(2)} · ${formatBs(p.revenue * bcvRate)} Bs`
                                                : `${formatCop(p.revenue * tasaCop)} COP · ${formatBs(p.revenue * bcvRate)} Bs`}
                                          </p>
                                        : <p className="text-[10px] text-accent-600 dark:text-accent-400">{formatBs(p.revenue * bcvRate)} Bs</p>
                                    }
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            </div>{/* end RIGHT column */}
            </div>/* end two-col grid */
            )}{/* end isCajero conditional */}

            <SalesHistory
                sales={sales}
                recentSales={recentSales}
                bcvRate={bcvRate}
                selectedDate={selectedChartDate}
                selectedChartDate={selectedChartDate}
                onClearDateFilter={() => setSelectedChartDate(null)}
                totalSalesCount={sales.filter(s => s.tipo === 'VENTA' || s.tipo === 'VENTA_FIADA' || s.tipo === 'VENTA_CASHEA').length}
                isAdmin={!isCajero}
                onVoidSale={handleVoidSale}
                onShareWhatsApp={handleShareWhatsApp}
                onDownloadPDF={handleDownloadPDF}
                onOpenDeleteModal={() => setIsDeleteModalOpen(true)}
                onRequestClientForTicket={(sale) => {
                    triggerHaptic && triggerHaptic();
                    setTicketPendingSale(sale);
                }}
                onRecycleSale={(sale) => {
                    triggerHaptic && triggerHaptic();
                    if (!isRecyclableSale(sale)) {
                        showToast('Este registro no contiene productos válidos para reciclar.', 'warning');
                        return;
                    }
                    loadCart(sale.items);
                    if (onNavigate) onNavigate('ventas');
                }}
                onPrintTicket={handlePrintTicket}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
                tasaCop={tasaCop}
            />

            {/* Empty state */}
            {sales.length === 0 && (
                <div className="flex-1 flex flex-col items-center justify-center text-slate-300 dark:text-slate-700 py-10 space-y-3">
                    <BarChart3 size={64} strokeWidth={1} />
                    <p className="text-sm font-medium">Sin datos aún</p>
                    <p className="text-xs text-slate-400">Las estadísticas aparecerán cuando hagas tu primera venta</p>
                </div>
            )}

            {/* Modals */}
            <TicketClientModal
                ticketPendingSale={ticketPendingSale}
                ticketClientName={ticketClientName}
                ticketClientPhone={ticketClientPhone}
                ticketClientDocument={ticketClientDocument}
                setTicketClientName={setTicketClientName}
                setTicketClientPhone={setTicketClientPhone}
                setTicketClientDocument={setTicketClientDocument}
                onClose={() => { setTicketPendingSale(null); setTicketClientName(''); setTicketClientPhone(''); setTicketClientDocument(''); }}
                onRegister={handleRegisterClientForTicket}
            />

            <DeleteHistoryModal
                isOpen={isDeleteModalOpen}
                deleteConfirmText={deleteConfirmText}
                setDeleteConfirmText={setDeleteConfirmText}
                onClose={() => { setIsDeleteModalOpen(false); setDeleteConfirmText(''); }}
                onConfirm={async () => {
                    if (deleteConfirmText.trim().toUpperCase() === 'BORRAR') {
                        await storageService.setItem(SALES_KEY, []);
                        setIsDeleteModalOpen(false);
                        setDeleteConfirmText('');
                        window.location.reload();
                    }
                }}
            />

            <RecycleOfferModal
                recycleOffer={recycleOffer}
                onClose={() => setRecycleOffer(null)}
                onRecycle={() => {
                    loadCart(recycleOffer.items);
                    setRecycleOffer(null);
                    if (onNavigate) onNavigate('ventas');
                }}
            />

            {/* Modal Confirmación: Anular Venta */}
            <ConfirmModal
                isOpen={!!voidSaleTarget}
                onClose={() => setVoidSaleTarget(null)}
                onConfirm={confirmVoidSale}
                title={`Anular venta #${voidSaleTarget?.id?.substring(0, 6).toUpperCase() || ''}`}
                message={`Esta acción:\n• Marcará la venta como ANULADA\n• Devolverá el stock a la bodega\n• Revertirá deudas o saldos a favor\n\nEsta acción no se puede deshacer.`}
                confirmText="Sí, anular"
                variant="danger"
            />
            <CierreCajaWizard
                isOpen={isCashReconOpen}
                onClose={() => setIsCashReconOpen(false)}
                onConfirm={handleConfirmCashRecon}
                todaySales={shiftSales}
                todayTotalUsd={shiftTotalUsd}
                todayTotalBs={shiftTotalBs}
                todayTotalCop={shiftTotalCop}
                todayProfit={shiftProfit}
                todayItemsSold={shiftItemsSold}
                todayExpensesUsd={shiftExpensesUsd}
                paymentBreakdown={shiftPaymentBreakdown}
                todayTopProducts={shiftTopProducts}
                bcvRate={bcvRate}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
                tasaCop={tasaCop}
                isBlindMode={isBlindMode}
                apertura={shiftApertura}
            />
            <CierreCajaSummaryModal
                isOpen={showCierreSummary}
                onClose={() => setShowCierreSummary(false)}
                summaryData={cierreSummaryData}
                isBlindMode={isBlindMode}
                syncStatus={cierreSyncStatus}
                syncError={cierreSyncError}
                onRetrySync={handleRetryCierreSync}
                signalPending={cierreSignalPending}
                onRetrySignal={handleRetryCierreSignal}
                onPrint={() => {
                    generateDailyClosePDF({ ...cierreSummaryData, action: 'print' });
                }}
                onDownload={() => {
                    generateDailyClosePDF({ ...cierreSummaryData, action: 'download' });
                }}
                onShare={() => {
                    generateDailyClosePDF({ ...cierreSummaryData, action: 'share' });
                }}
            />
            <GastosInternosModal
                isOpen={isAddGastoOpen}
                onClose={() => setIsAddGastoOpen(false)}
                sales={sales}
                products={products}
                bcvRate={bcvRate}
                tasaCop={tasaCop}
                copEnabled={copEnabled}
                registrarGasto={registrarGasto}
                registrarAutoconsumo={registrarAutoconsumo}
                anularGasto={anularGasto}
                triggerHaptic={triggerHaptic}
            />
            {showMonitor && (
                <div className="fixed inset-0 z-[150] bg-[#080E1C] flex flex-col">
                    <MonitorView
                        rates={rates}
                        loading={loadingRates}
                        isOffline={!isOnline}
                        onRefresh={async () => {
                            if (onRefreshRates) await onRefreshRates();
                            refreshData(syncProductsFromStorage);
                        }}
                        toggleTheme={toggleTheme}
                        theme={theme}
                        addLog={console.log}
                        triggerHaptic={triggerHaptic}
                        onClose={() => setShowMonitor(false)}
                    />
                </div>
            )}
        </div>
    );
}
