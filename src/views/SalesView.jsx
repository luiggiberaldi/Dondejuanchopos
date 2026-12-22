// v1.2.0: Rebrand al design system "Precios al Día" — colores warm cream + brand cian en elementos inline.
// Nota: SalesHeader.jsx y CartPanel.jsx son subcomponentes fuera de scope; se migran en P2-P4.
import { useState, useEffect, useCallback, useRef, useMemo, useDeferredValue } from 'react';
import { FinancialEngine } from '../core/FinancialEngine';
import { storageService } from '../utils/storageService';
import { CurrencyService } from '../services/CurrencyService';
import { round2, divR, subR, sumR } from '../utils/dinero';
import { matchProductSearch } from '../utils/searchUtils';
import { useSounds } from '../hooks/useSounds';
import { useVoiceSearch } from '../hooks/useVoiceSearch';
import { useNotifications } from '../hooks/useNotifications';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { showToast } from '../components/Toast';
import { ShoppingCart, X, DollarSign, CheckCircle2, Beer, UserRound } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useProductContext } from '../context/ProductContext';

import { useAuthStore } from '../hooks/store/useAuthStore';

// Components
import SalesHeader from '../components/Sales/SalesHeader';
import SearchBar from '../components/Sales/SearchBar';
import CategoryBar from '../components/Sales/CategoryBar';
import CartPanel from '../components/Sales/CartPanel';
import ReceiptModal from '../components/Sales/ReceiptModal';
import CheckoutModal from '../components/Sales/CheckoutModal';
import CheckoutModalPOS from '../components/Sales/CheckoutModalPOS';
import CustomAmountModal from '../components/Sales/CustomAmountModal';
import KeyboardHelpModal from '../components/Sales/KeyboardHelpModal';
import DiscountModal from '../components/Sales/DiscountModal';
import DiscountApprovalWaitModal from '../components/Sales/DiscountApprovalWaitModal';
import CajaCerradaOverlay from '../components/Sales/CajaCerradaOverlay';
import ModularComboPickerModal from '../components/Sales/ModularComboPickerModal';
import DeferredConsumptionModal from '../components/Sales/DeferredConsumptionModal';
import EmployeeConsumptionModal from '../components/Employees/EmployeeConsumptionModal';
import { getActiveSessions } from '../services/consumptionSessionService';
import { getLocalISODate } from '../utils/dateHelpers';
import { getOpenShiftMovements } from '../utils/shiftScope';
import {
    DISCOUNT_POLICY_STORAGE_KEY,
    computeCartApprovalHash,
    computeShiftDiscountsUsd,
    loadDiscountPolicy,
} from '../utils/discountPolicy';
import AperturaCajaModal from '../components/Dashboard/AperturaCajaModal';

import ConfirmModal from '../components/ConfirmModal';
import Confetti from '../components/Confetti';
import { useSalesKeyboard } from '../hooks/useSalesKeyboard';
import { buildReceiptWhatsAppUrl } from '../components/Sales/ReceiptShareHelper';

import { useSalesData } from '../hooks/useSalesData';
import { useCheckoutFlow } from '../hooks/useCheckoutFlow';
import { compareBarcodes } from '../utils/calculatorUtils';
import { calculatePricing, normalizeProduct } from '../utils/productProcessor';
import { uiPerfStart, uiPerfEnd } from '../utils/checkoutTelemetry';

export default function SalesView({
    triggerHaptic,
    isActive,
}) {
    const { playAdd, playRemove, playCheckout, playError } = useSounds();
    const { notifyLowStock, notifySaleComplete } = useNotifications();

    // ── Global Context ──────────────────────────────────────
    const { products, setProducts, hydrateProducts, isLoadingProducts, rateMode, setRateMode, useAutoRate, setUseAutoRate, customRate, setCustomRate, effectiveRate, rates, copEnabled, copPrimary, tasaCop, autoCopEnabled, setAutoCopEnabled, tasaCopManual, setTasaCopManual, categories, checkoutMode, setCheckoutMode, bsRoundingStep } = useProductContext();
    const syncProductsFromStorage = hydrateProducts || setProducts;



    const [showConfetti, setShowConfetti] = useState(false);
    const [showClearCartConfirm, setShowClearCartConfirm] = useState(false);
    const [showCustomAmountModal, setShowCustomAmountModal] = useState(false);
    const [showKeyboardHelp, setShowKeyboardHelp] = useState(false); // Keyboard shortcuts modal state

    // Apertura Caja
    const [isAperturaOpen, setIsAperturaOpen] = useState(false);

    // Cart (from global context)
    const { cart, setCart, cartRef, pendingNavigate, setPendingNavigate, discount, setDiscount } = useCart();
    const activeUser = useAuthStore(s => s.usuarioActivo);
    const [showDiscountModal, setShowDiscountModal] = useState(false);
    const [discountTargetItem, setDiscountTargetItem] = useState(null);
    const [showApprovalWaitModal, setShowApprovalWaitModal] = useState(false);
    const [approvedDiscount, setApprovedDiscount] = useState(null); // { hash, approvedBy, authMode, expiresAt }
    const [discountPolicy, setDiscountPolicy] = useState(() => loadDiscountPolicy());

    useEffect(() => {
        const onStorageUpdate = (e) => {
            if (!e?.detail?.key || e.detail.key === DISCOUNT_POLICY_STORAGE_KEY) {
                setDiscountPolicy(loadDiscountPolicy());
            }
        };
        window.addEventListener('app_storage_update', onStorageUpdate);
        return () => window.removeEventListener('app_storage_update', onStorageUpdate);
    }, []);

    // Search
    const searchInputRef = useRef(null);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [selectedCategory, setSelectedCategory] = useState('todos');

    // Modals
    const [showCheckout, setShowCheckout] = useState(false);
    const [showReceipt, setShowReceipt] = useState(null);
    const [hierarchyPending, setHierarchyPending] = useState(null);
    const [weightPending, setWeightPending] = useState(null);
    const [selectedCustomerId, setSelectedCustomerId] = useState('');
    const [modularComboPickerOpen, setModularComboPickerOpen] = useState(false);
    const [pendingModularCombo, setPendingModularCombo] = useState(null);
    const [editingCartItem, setEditingCartItem] = useState(null);

    // Consumo Diferido en Sitio (Fichas Activas)
    const [showDeferredModal, setShowDeferredModal] = useState(false);
    const [showEmployeeConsumptionModal, setShowEmployeeConsumptionModal] = useState(false);
    const [activeSessionsCount, setActiveSessionsCount] = useState(0);

    const updateSessionsCount = useCallback(async () => {
        try {
            const active = await getActiveSessions();
            setActiveSessionsCount(active.length);
        } catch (e) {}
    }, []);

    useEffect(() => {
        updateSessionsCount();
        window.addEventListener('consumption-sessions-updated', updateSessionsCount);
        return () => window.removeEventListener('consumption-sessions-updated', updateSessionsCount);
    }, [updateSessionsCount]);

    // Rate config
    const [showRateConfig, setShowRateConfig] = useState(false);

    const [isCartSheetOpen, setIsCartSheetOpen] = useState(false);

    // Ventas en Espera (Listo POS: "ESPERA")
    const [pendingCarts, setPendingCarts] = useState([]);

    // Cart Navigation State
    const [cartSelectedIndex, setCartSelectedIndex] = useState(-1);

    // ── Sales Data Hook ─────────────────────────────
    const {
        customers, setCustomers,
        paymentMethods,
        isLoadingLocal,
        salesData, setSalesData,
        todayAperturaData, setTodayAperturaData,
    } = useSalesData({ setCart, cartRef, setProducts: syncProductsFromStorage, isActive });

    const isLoading = isLoadingProducts || isLoadingLocal;

    // Auto-select last item when cart length changes (if user was already interacting with the cart)
    useEffect(() => {
        if (cart.length > 0) {
            setCartSelectedIndex(prev => prev === -1 ? prev : Math.min(prev, cart.length - 1));
        } else if (cart.length === 0) {
            setCartSelectedIndex(-1);
        }
    }, [cart.length]);

    // Cargar ventas en espera desde IndexedDB al iniciar
    useEffect(() => {
        storageService.getItem('bodega_pending_holds_v1', []).then(data => {
            if (Array.isArray(data)) setPendingCarts(data);
        });
    }, []);

    // Función para guardar el carrito activo como "en espera" (Listo POS: ESPERA)
    const handleHoldCart = async () => {
        if (cart.length === 0) return;
        triggerHaptic && triggerHaptic();
        const newHolds = [...pendingCarts, { id: Date.now(), items: cart, discount }];
        setPendingCarts(newHolds);
        await storageService.setItem('bodega_pending_holds_v1', newHolds);
        setCart([]);
        setDiscount({ type: 'percentage', value: 0 });
        showToast(`Venta guardada en espera (${newHolds.length} en cola)`, 'info');
    };

    // Función para restaurar una venta en espera
    const handleRestoreHold = async (holdId) => {
        if (!todayAperturaData) {
            playError && playError();
            showToast('Debes aperturar la caja antes de restaurar una venta en espera.', 'warning');
            setIsAperturaOpen(true);
            return;
        }
        const hold = pendingCarts.find(h => h.id === holdId);
        if (!hold) return;
        if (cart.length > 0) {
            showToast('Vacía la cesta actual antes de restaurar una venta en espera.', 'warning');
            return;
        }
        const sanitizedItems = (hold.items || []).filter(Boolean).map((item, idx) => ({
            ...item,
            id: item.id || item.productId || item._originalId || `hold_${holdId}_${idx}`,
            qty: Number(item.qty) || 1
        }));
        setCart(sanitizedItems);
        setDiscount(hold.discount || { type: 'percentage', value: 0 });
        const newHolds = pendingCarts.filter(h => h.id !== holdId);
        setPendingCarts(newHolds);
        await storageService.setItem('bodega_pending_holds_v1', newHolds);
    };

    const handleOpenCustomAmount = useCallback(() => setShowCustomAmountModal(true), []);
    const handleClearCartClick = useCallback(() => {
        triggerHaptic && triggerHaptic();
        setShowClearCartConfirm(true);
    }, [triggerHaptic]);
    const handleOpenHelp = useCallback(() => setShowKeyboardHelp(true), []);

    // Despejar el botón flotante de Intercom cuando la barra móvil "Ver Cesta" está visible
    const isMobileCartFabVisible = Boolean(isActive) && cart.length > 0 && !isCartSheetOpen && !showCheckout && !showReceipt;
    useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const root = document.documentElement;
        if (isMobileCartFabVisible) {
            root.style.setProperty('--dj-fab-offset', '4.75rem');
        } else {
            root.style.removeProperty('--dj-fab-offset');
        }
        return () => root.style.removeProperty('--dj-fab-offset');
    }, [isMobileCartFabVisible]);

    // Voice
    const handleSetSearchTerm = (text) => { setSearchTerm(text); setSelectedIndex(0); };
    const { isRecording, isProcessingAudio, startRecording, stopRecording } = useVoiceSearch({
        onResult: (text) => {
            if (!text) return;
            const normalizedTerm = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const bestMatches = products.filter(p => {
                const normalizedName = p.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                return normalizedName.includes(normalizedTerm);
            });

            if (bestMatches.length > 0) {
                // Auto-agregar la primera (mejor) coincidencia
                addToCart(bestMatches[0]);
                handleSetSearchTerm('');
            } else {
                playError();
                showToast(`No encontré ningún producto parecido a "${text}"`, 'warning');
                // Al menos dejamos el texto en el buscador por si el usuario quiere corregirlo manualmente
                handleSetSearchTerm(text);
                searchInputRef.current?.focus();
            }
        },
        triggerHaptic,
    });

    // Barcode Scanner Global
    useBarcodeScanner({
        onScan: (barcode) => {
            if (showCheckout || showReceipt || showClearCartConfirm) return;

            // Pesa electrónica con PLU
            if (barcode.startsWith('21') && barcode.length >= 13) {
                const parsedPlu = parseInt(barcode.substring(2, 7), 10);
                const pluCode = isNaN(parsedPlu) ? '' : String(parsedPlu);
                const weightKg = (parseInt(barcode.substring(7, 12), 10) || 0) / 1000;
                const p = pluCode ? products.find(p => p.id === pluCode || p.barcode?.includes(pluCode) || p.barcode?.includes(barcode.substring(0, 7))) : null;
                if (p) { addToCart({ ...p, isWeight: true }, weightKg, null, true); return; }
            }

            // Buscar producto y formato por código de barra (comparación robusta)
            let foundProduct = null;
            let foundMode = null;
            for (const p of products) {
                if (p.sellByBox && compareBarcodes(p.boxBarcode, barcode)) {
                    foundProduct = p;
                    foundMode = 'box';
                    break;
                }
                if (p.sellByHalfBox && compareBarcodes(p.halfBoxBarcode, barcode)) {
                    foundProduct = p;
                    foundMode = 'halfBox';
                    break;
                }
                if (compareBarcodes(p.barcode, barcode) || compareBarcodes(p.id, barcode)) {
                    foundProduct = p;
                    foundMode = 'unit'; // Al escanear el código principal (unidad), se agrega directamente a la cesta
                    break;
                }
            }

            if (foundProduct) {
                addToCart(foundProduct, null, foundMode, true);
            } else {
                playError();
                showToast(`Producto no encontrado (${barcode})`, 'warning');
            }
        },
        enabled: !isLoading && isActive && !!todayAperturaData
    });

    // Paste Barcode Handler (Ctrl+V)
    const handlePasteBarcode = (pastedText) => {
        if (showCheckout || showReceipt || showClearCartConfirm || !todayAperturaData) return;

        // Intentar Pesa Electrónica
        if (pastedText.startsWith('21') && pastedText.length >= 13) {
            const parsedPlu = parseInt(pastedText.substring(2, 7), 10);
            const pluCode = isNaN(parsedPlu) ? '' : String(parsedPlu);
            const weightKg = (parseInt(pastedText.substring(7, 12), 10) || 0) / 1000;
            const p = pluCode ? products.find(p => p.id === pluCode || p.barcode?.includes(pluCode) || p.barcode?.includes(pastedText.substring(0, 7))) : null;
            if (p) {
                addToCart({ ...p, isWeight: true }, weightKg, null, true);
                setTimeout(() => setSearchTerm(''), 10);
                return;
            }
        }

        // Buscar producto y formato por código de barra pegado (comparación robusta)
        let foundProduct = null;
        let foundMode = null;
        for (const p of products) {
            if (p.sellByBox && compareBarcodes(p.boxBarcode, pastedText)) {
                foundProduct = p;
                foundMode = 'box';
                break;
            }
            if (p.sellByHalfBox && compareBarcodes(p.halfBoxBarcode, pastedText)) {
                foundProduct = p;
                foundMode = 'halfBox';
                break;
            }
            if (compareBarcodes(p.barcode, pastedText) || compareBarcodes(p.id, pastedText)) {
                foundProduct = p;
                foundMode = 'unit'; // Al pegar el código principal (unidad), se agrega directamente a la cesta
                break;
            }
        }

        if (foundProduct) {
            addToCart(foundProduct, null, foundMode, true);
            setTimeout(() => setSearchTerm(''), 10);
        }
        // Si no es un código exacto, no hacemos nada extra, el navegador lo pegará como texto normal para buscar.
    };

    // ── Derived (memos) ───────────────────────────
    const deferredSearchTerm = useDeferredValue(searchTerm);

    const searchResults = useMemo(() => {
        if (!deferredSearchTerm || !deferredSearchTerm.trim()) return [];
        return products
            .filter(p => matchProductSearch(p, deferredSearchTerm))
            .slice(0, 6);
    }, [deferredSearchTerm, products]);

    const [hideOutOfStock, setHideOutOfStock] = useState(() => {
        try {
            return localStorage.getItem('pos_hide_out_of_stock') !== 'false';
        } catch {
            return true;
        }
    });

    const handleToggleHideOutOfStock = useCallback(() => {
        setHideOutOfStock(prev => {
            const next = !prev;
            try {
                localStorage.setItem('pos_hide_out_of_stock', String(next));
            } catch { /* noop */ }
            return next;
        });
    }, []);

    const { filteredByCategory, outOfStockCount } = useMemo(() => {
        const base = selectedCategory === 'todos'
            ? products
            : products.filter(p => p.category === selectedCategory);
        const inStock = [];
        const outOfStock = [];
        for (let i = 0; i < base.length; i++) {
            const p = base[i];
            if ((p.stock ?? 0) > 0) inStock.push(p);
            else outOfStock.push(p);
        }
        return {
            filteredByCategory: hideOutOfStock ? inStock : [...inStock, ...outOfStock],
            outOfStockCount: outOfStock.length,
        };
    }, [selectedCategory, products, hideOutOfStock]);

    const {
        subtotalUsd: cartSubtotalUsd,
        subtotalBs: cartSubtotalBs,
        discountAmountUsd,
        discountAmountBs,
        globalDiscountAmountUsd = 0,
        itemDiscountsTotalUsd = 0,
        itemDiscountBreakdown = [],
        totalUsd: cartTotalUsd,
        totalBs: cartTotalBs,
        totalCop: cartTotalCop,
        pricingErrors,
    } = useMemo(() =>
        FinancialEngine.buildCartTotals(cart, discount, effectiveRate, copEnabled ? tasaCop : 0, rates?.bcv?.price || effectiveRate, bsRoundingStep)
    , [cart, discount, effectiveRate, copEnabled, tasaCop, rates, bsRoundingStep]);

    const currentApprovalHash = useMemo(() => computeCartApprovalHash(cart, discount, {
        subtotalUsd: cartSubtotalUsd,
        subtotalBs: cartSubtotalBs,
        discountAmountUsd,
        discountAmountBs,
        totalUsd: cartTotalUsd,
        totalBs: cartTotalBs,
    }), [cart, discount, cartSubtotalUsd, cartSubtotalBs, discountAmountUsd, discountAmountBs, cartTotalUsd, cartTotalBs]);

    // Anti-trampa: si la cesta queda vacía o el cajero cambia productos/descuentos tras aprobar, invalida la aprobación
    useEffect(() => {
        if (cart.length === 0 && approvedDiscount) {
            setApprovedDiscount(null);
            return;
        }
        if (approvedDiscount && approvedDiscount.hash !== currentApprovalHash) {
            setApprovedDiscount(null);
        }
    }, [cart.length, approvedDiscount, currentApprovalHash]);

    // Variables estáticas para pasar a los componentes hijos
    const firstItemDiscount = cart.find(i => i?.discount?.value > 0)?.discount || null;
    const effectiveReason = discount?.reason || firstItemDiscount?.reason || null;
    const effectiveReasonLabel = discount?.reasonLabel || firstItemDiscount?.reasonLabel || null;
    const effectiveNote = discount?.note || firstItemDiscount?.note || '';
    const effectiveAppliedBy = discount?.appliedBy || firstItemDiscount?.appliedBy || null;
    const validApproval = approvedDiscount && approvedDiscount.hash === currentApprovalHash && approvedDiscount.expiresAt > Date.now()
        ? approvedDiscount
        : null;
    const effectiveApprovedBy = validApproval?.approvedBy || discount?.approvedBy || firstItemDiscount?.approvedBy || null;
    const effectiveAuthMode = validApproval?.authMode || discount?.authMode || firstItemDiscount?.authMode || null;

    const discountData = useMemo(() => ({
        active: discountAmountUsd > 0 || discountAmountBs > 0,
        amountUsd: discountAmountUsd,
        amountBs: discountAmountBs,
        globalDiscountAmountUsd,
        itemDiscountsTotalUsd,
        // `type` y `value` representan SOLO el descuento global del carrito.
        // Los descuentos por artículo ya viven en `item.discount`; copiar su value aquí
        // causaría que `checkoutProcessor` los aplicara dos veces en `buildCartTotals`.
        type: discount?.value > 0 ? discount?.type : null,
        value: discount?.value > 0 ? discount?.value : 0,
        reason: effectiveReason,
        reasonLabel: effectiveReasonLabel,
        note: effectiveNote,
        appliedBy: effectiveAppliedBy,
        approvedBy: effectiveApprovedBy,
        authMode: effectiveAuthMode,
    }), [
        discountAmountUsd,
        discountAmountBs,
        globalDiscountAmountUsd,
        itemDiscountsTotalUsd,
        discount?.type,
        discount?.value,
        effectiveReason,
        effectiveReasonLabel,
        effectiveNote,
        effectiveAppliedBy,
        effectiveApprovedBy,
        effectiveAuthMode,
    ]);

    const shiftUsedDiscountsUsd = useMemo(() => computeShiftDiscountsUsd(salesData), [salesData]);

    const latestSaleReceipt = useMemo(() => {
        if (!Array.isArray(salesData) || salesData.length === 0) return null;
        return salesData.find(s =>
            s &&
            s.status !== 'ANULADA' &&
            s.tipo !== 'REGISTRO_CIERRE' &&
            s.tipo !== 'APERTURA_CAJA' &&
            s.tipo !== 'GASTO_INTERNO' &&
            Array.isArray(s.items) &&
            s.items.length > 0
        ) || null;
    }, [salesData]);

    const handleRequestCheckout = useCallback(() => {
        triggerHaptic && triggerHaptic();
        const isAdminUser = String(activeUser?.rol || '').toUpperCase() === 'ADMIN';
        const hasAnyDiscount = discountAmountUsd > 0 || discountAmountBs > 0;
        const needsApproval = !isAdminUser && hasAnyDiscount && Boolean(discountPolicy?.requireSupervisorApproval);
        const alreadyApproved = Boolean(
            approvedDiscount &&
            approvedDiscount.hash === currentApprovalHash &&
            approvedDiscount.expiresAt > Date.now()
        );

        if (needsApproval && !alreadyApproved) {
            setIsCartSheetOpen(false);
            setShowApprovalWaitModal(true);
            return;
        }
        setShowCheckout(true);
        setIsCartSheetOpen(false);
    }, [triggerHaptic, activeUser, discountAmountUsd, discountAmountBs, discountPolicy, approvedDiscount, currentApprovalHash]);

    const handleClearGlobalDiscount = useCallback(() => {
        triggerHaptic && triggerHaptic();
        setDiscount({ type: 'percentage', value: 0 });
        setApprovedDiscount(null);
    }, [triggerHaptic, setDiscount]);

    const handleClearAllDiscounts = useCallback(() => {
        triggerHaptic && triggerHaptic();
        setDiscount({ type: 'percentage', value: 0 });
        setCart(prev => prev.map(it => {
            if (!it?.discount) return it;
            const copy = { ...it };
            delete copy.discount;
            return copy;
        }));
    }, [setDiscount, setCart, triggerHaptic]);

    const handleClearItemDiscount = useCallback((targetIdx) => {
        triggerHaptic && triggerHaptic();
        setCart(prev => prev.map((it, idx) => {
            if (idx !== targetIdx || !it?.discount) return it;
            const copy = { ...it };
            delete copy.discount;
            return copy;
        }));
    }, [setCart, triggerHaptic]);

    const handleOpenLastReceipt = useCallback(() => {
        if (!latestSaleReceipt) {
            showToast('Aún no hay ventas recientes para reimprimir.', 'info');
            return;
        }
        triggerHaptic && triggerHaptic();
        setShowReceipt(latestSaleReceipt);
    }, [latestSaleReceipt, triggerHaptic]);

    // ── Current cash float (for soft change warning in CheckoutModal) ──
    const currentFloat = useMemo(() => {
        const { movements } = getOpenShiftMovements(salesData);
        const bd = FinancialEngine.calculatePaymentBreakdown(movements);
        return FinancialEngine.computeExpectedCash(bd);
    }, [salesData]);

    const cartItemCount = cart.reduce((sum, item) => sum + item.qty, 0);

    const formatBs = (n) => new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

    // Re-evaluar ítems en la cesta si los datos del producto (precio, modo) cambian en el catálogo
    useEffect(() => {
        if (!products || products.length === 0 || cart.length === 0) return;
        const bcvRateNow = rates?.bcv?.price || effectiveRate;
        let hasChanges = false;
        const updatedCart = cart.map(item => {
            const fresh = products.find(p => p.id === (item._originalId || item.id));
            if (!fresh) return item;

            const freshProduct = normalizeProduct(fresh);

            const mode = item._mode || 'unit';
            const pricing = calculatePricing(freshProduct, effectiveRate, bcvRateNow, mode, bsRoundingStep);
            const priceToUse = pricing.unitPriceUsd;
            const pricingModeToUse = pricing.mode || freshProduct.pricingMode || 'tasa_dia';
            let priceBsToUse = freshProduct.priceBsManual;
            let priceBsUsdRefToUse = freshProduct.priceBsUsdRef;
            let baseName = freshProduct.name;

            if (mode === 'box') {
                priceBsToUse = freshProduct.boxPriceBs != null ? freshProduct.boxPriceBs : freshProduct.priceBsManual;
                priceBsUsdRefToUse = freshProduct.boxPriceBsUsdRef != null ? freshProduct.boxPriceBsUsdRef : freshProduct.priceBsUsdRef;
                baseName = freshProduct.name + ' (Caja)';
            } else if (mode === 'halfBox') {
                priceBsToUse = freshProduct.halfBoxPriceBs != null ? freshProduct.halfBoxPriceBs : freshProduct.priceBsManual;
                priceBsUsdRefToUse = freshProduct.halfBoxPriceBsUsdRef != null ? freshProduct.halfBoxPriceBsUsdRef : freshProduct.priceBsUsdRef;
                baseName = freshProduct.name + ' (½ Caja)';
            }

            if (
                item.priceUsd !== priceToUse ||
                item.priceBsManual !== priceBsToUse ||
                item.priceBsUsdRef !== priceBsUsdRefToUse ||
                item.pricingMode !== pricingModeToUse ||
                item.forceBcv !== (pricingModeToUse === 'bcv') ||
                item.name !== baseName
            ) {
                hasChanges = true;
                return {
                    ...item,
                    name: baseName,
                    priceUsd: priceToUse,
                    priceBsManual: priceBsToUse,
                    priceBsUsdRef: priceBsUsdRefToUse,
                    pricingMode: pricingModeToUse,
                    forceBcv: pricingModeToUse === 'bcv',
                    boxPriceUsd: freshProduct.boxPriceUsd,
                    boxPricingMode: freshProduct.boxPricingMode,
                    boxPriceBs: freshProduct.boxPriceBs,
                    boxPriceBsManual: freshProduct.boxPriceBsManual,
                    boxPriceBsUsdRef: freshProduct.boxPriceBsUsdRef,
                    halfBoxPriceUsd: freshProduct.halfBoxPriceUsd,
                    halfBoxPricingMode: freshProduct.halfBoxPricingMode,
                    halfBoxPriceBs: freshProduct.halfBoxPriceBs,
                    halfBoxPriceBsManual: freshProduct.halfBoxPriceBsManual,
                    halfBoxPriceBsUsdRef: freshProduct.halfBoxPriceBsUsdRef,
                    costUsd: freshProduct.costUsd || item.costUsd,
                    costBs: freshProduct.costBs || item.costBs,
                };
            }
            return item;
        });

        if (hasChanges) {
            setCart(updatedCart);
        }
    }, [products, effectiveRate, rates, bsRoundingStep]);

    // Persist cart (With Debounce to avoid blocking UI on rapid scans)
    const isCartInitialized = useRef(false);
    useEffect(() => {
        if (!isCartInitialized.current) { isCartInitialized.current = true; return; }
        const timer = setTimeout(() => {
            if (cart.length > 0) storageService.setItem('bodega_pending_cart_v1', cart);
            else storageService.removeItem('bodega_pending_cart_v1');
        }, 1000);
        return () => clearTimeout(timer);
    }, [cart]);

    // Handle pending navigation from recycled cart (replaces old localStorage approach)
    useEffect(() => {
        if (pendingNavigate && cart.length > 0 && isActive) {
            setPendingNavigate(null);
        }
    }, [pendingNavigate, cart, isActive, setPendingNavigate]);

    // Auto-focus search
    useEffect(() => { if (!isLoading && searchInputRef.current) searchInputRef.current.focus(); }, [isLoading]);

    // Return focus after closing modals
    useEffect(() => { if (!showCheckout && !showReceipt && searchInputRef.current) searchInputRef.current.focus(); }, [showCheckout, showReceipt]);

    // Global keybind: Escape = close modals (F9 se gestiona únicamente en useSalesKeyboard → handleRequestCheckout)
    useEffect(() => {
        const handler = (e) => {
            if (e.key === 'Escape') {
                if (showCheckout) { setShowCheckout(false); setSelectedCustomerId(''); }
                else if (showReceipt) { setShowReceipt(null); setSelectedCustomerId(''); }
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [showCheckout, showReceipt]);

    // ── Checkout Flow Hook ──────────────────────────
    const { handleCheckout, handleCreateCustomer, handleSaveApertura } = useCheckoutFlow({
        cart, cartTotalUsd, cartTotalBs, cartSubtotalUsd,
        selectedCustomerId, customers, setCustomers, products, setProducts: syncProductsFromStorage,
        effectiveRate, tasaCop, copEnabled, discountData, useAutoRate, bcvRate: rates?.bcv?.price || effectiveRate, bsRoundingStep,
        setSalesData, setShowReceipt, setShowCheckout, setSelectedCustomerId,
        setCart, setCartSelectedIndex, setShowConfetti, setTodayAperturaData, setIsAperturaOpen,
        playCheckout, playError, notifyLowStock, notifySaleComplete, triggerHaptic, paymentMethods,
        todayAperturaData
    });

    // ── Callbacks ─────────────────────────────────
    const handleModularComboConfirm = useCallback((modularSelections, deferredOpts = null) => {
        setModularComboPickerOpen(false);
        const combo = pendingModularCombo;
        const editingItem = editingCartItem;
        setPendingModularCombo(null);
        setEditingCartItem(null);
        if (!combo) return;

        const isDeferred = !!deferredOpts?.isDeferredConsumption;
        const deferredRef = deferredOpts?.deferredCustomerRef || null;

        if (editingItem) {
            setCart(prev => prev.map(item => item.id === editingItem.id ? {
                ...item,
                modularSelections: modularSelections,
                isDeferredConsumption: isDeferred,
                deferredCustomerRef: deferredRef
            } : item));
            playAdd();
            return;
        }

        const cartId = `${combo.id}_modular_${Date.now()}`;
        const itemCostBs = combo.costBs || (combo.costUsd ? combo.costUsd * effectiveRate : 0);

        setCart(prev => [{
            ...combo,
            id: cartId,
            name: combo.name,
            priceUsd: CurrencyService.safeParse(combo.priceUsd) || 0,
            priceBsManual: combo.priceBsManual ? CurrencyService.safeParse(combo.priceBsManual) : null,
            costUsd: CurrencyService.safeParse(combo.costUsd) || 0,
            costBs: itemCostBs,
            qty: 1,
            isWeight: false,
            _originalId: combo.id,
            _mode: 'unit',
            isModular: true,
            modularSelections: modularSelections,
            isDeferredConsumption: isDeferred,
            deferredCustomerRef: deferredRef
        }, ...prev]);

        playAdd();
    }, [pendingModularCombo, editingCartItem, playAdd, effectiveRate, setCart]);

    const handleEditModularComboInCart = useCallback((cartItem) => {
        const originalCombo = products?.find(p => p.id === cartItem._originalId || p.id === cartItem.id) || cartItem;
        setPendingModularCombo(originalCombo);
        setEditingCartItem(cartItem);
        setModularComboPickerOpen(true);
    }, [products]);

    const addToCart = useCallback((product, qtyOverride = null, forceMode = null, isBarcodeSource = false) => {
        if (!todayAperturaData) {
            playError && playError();
            showToast('La caja está cerrada. Debes aperturarla para vender.', 'warning');
            setIsAperturaOpen(true);
            return;
        }
        triggerHaptic && triggerHaptic();
        uiPerfStart('ui.addToCart');
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => setTimeout(() => uiPerfEnd('ui.addToCart'), 0));
        } else {
            uiPerfEnd('ui.addToCart');
        }

        // Intercepción: combo modular → abrir picker antes de agregar
        if (product.isCombo && product.isModular && product.modularGroups?.length > 0) {
            setPendingModularCombo(product);
            setModularComboPickerOpen(true);
            return;
        }

        // Si tiene formatos habilitados y no hay modo forzado, mostrar selector
        if ((product.sellByBox || product.sellByHalfBox) && !forceMode && !qtyOverride) {
            setHierarchyPending(product);
            return;
        }

        // Si es a granel
        if ((product.unit === 'kg' || product.unit === 'litro') && !qtyOverride) {
            setWeightPending(product);
            return;
        }

        const mode = forceMode || 'unit';
        const productForCart = normalizeProduct(product);
        const bcvRateNow = rates?.bcv?.price || effectiveRate;
        const pricing = calculatePricing(productForCart, effectiveRate, bcvRateNow, mode, bsRoundingStep);
        let priceToUse = pricing.unitPriceUsd;
        let priceBsToUse = productForCart.priceBsManual;
        let priceBsUsdRefToUse = productForCart.priceBsUsdRef;
        let pricingModeToUse = pricing.mode || productForCart.pricingMode || 'tasa_dia';
        let cartId = product?.id || product?._originalId || product?.barcode || `cart_${Date.now()}`;
        let cartName = product?.name || 'Producto';
        let unitsMultiplier = 1;

        if (mode === 'box') {
            priceBsToUse = productForCart.boxPriceBs;
            priceBsUsdRefToUse = productForCart.boxPriceBsUsdRef;
            cartId = `${cartId}_box`;
            cartName = `${cartName} (Caja)`;
            unitsMultiplier = parseInt(product.boxUnits, 10) || 1;
        } else if (mode === 'halfBox') {
            priceBsToUse = productForCart.halfBoxPriceBs;
            priceBsUsdRefToUse = productForCart.halfBoxPriceBsUsdRef;
            cartId = `${cartId}_half`;
            cartName = `${cartName} (½ Caja)`;
            unitsMultiplier = parseInt(product.halfBoxUnits, 10) || 1;
        }

        // Validación de precio
        if (pricing.pricingError) {
            playError();
            const formatLabel = mode === 'halfBox' ? 'Media caja' : mode === 'box' ? 'Caja' : 'Unidad';
            showToast(`${formatLabel} sin precio Bs fijo válido. Revisa la configuración del producto.`, 'warning');
            return;
        }
        if (priceToUse <= 0) {
            playError();
            showToast('Este formato no tiene un precio válido asignado', 'warning');
            return;
        }

        const allowNegativeStock = localStorage.getItem('allow_negative_stock') === 'true';
        const currentStock = CurrencyService.safeParse(product.stock) || 0;
        const qtyToAdd = qtyOverride || 1;

        // Validación de stock
        if (!allowNegativeStock) {
            const currentCart = cartRef.current;
            const existingInCart = currentCart.find(i => i.id === cartId);
            const existingQty = existingInCart ? existingInCart.qty : 0;
            const stockNeeded = (existingQty + qtyToAdd) * unitsMultiplier;

            // Calcular stock usado por otros formatos del mismo producto en el carrito
            const otherCartItems = currentCart.filter(i => (i._originalId || i.id) === product.id && i.id !== cartId);
            const otherStockUsed = otherCartItems.reduce((sum, item) => {
                const mult = item._mode === 'box' ? (item.boxUnits || 1) : item._mode === 'halfBox' ? (item.halfBoxUnits || 1) : 1;
                return sum + (item.qty * mult);
            }, 0);

            if (stockNeeded + otherStockUsed > currentStock) {
                playError();
                if (currentStock <= 0) {
                    const deficitLabel = currentStock < 0 ? `está en déficit (${currentStock} ud)` : 'está sin stock (0 ud)';
                    showToast(`⚠️ ${product.name} ${deficitLabel}. Activa "Ventas sin stock" en Configuración o ingresa inventario.`, 'warning');
                } else {
                    showToast(`⚠️ ${product.name}: solo quedan ${currentStock} ud disponibles`, 'warning');
                }
                return;
            }
        }

        playAdd();

        setCart(prev => {
            const existing = prev.find(i => i.id === cartId);
            if (existing) {
                const nextQty = existing.qty + (qtyOverride || 1);
                if (existing.discount?.value > 0) {
                    showToast(`Descuento retirado de ${existing.name} al cambiar cantidad`, 'info');
                }
                return prev.map(i => {
                    if (i.id !== cartId) return i;
                    const updated = { ...i, qty: nextQty };
                    delete updated.discount;
                    return updated;
                });
            }

            const itemCostBs = productForCart.costBs || (productForCart.costUsd ? productForCart.costUsd * effectiveRate : 0);
            return [{
                ...productForCart,
                id: cartId,
                name: cartName,
                priceUsd: priceToUse,
                pricingMode: pricingModeToUse,
                forceBcv: pricingModeToUse === 'bcv',
                priceBsManual: priceBsToUse,
                priceBsUsdRef: priceBsUsdRefToUse,
                costUsd: productForCart.costUsd ? CurrencyService.safeParse(productForCart.costUsd) * unitsMultiplier : 0,
                costBs: itemCostBs * unitsMultiplier,
                qty: qtyToAdd,
                isWeight: !!qtyOverride,
                _originalId: product.id,
                _mode: mode,
            }, ...prev];
        });

        handleSetSearchTerm('');
        setHierarchyPending(null);

        // --- LISTO POS Flow: blur/focus search dynamic based on source ---
        setTimeout(() => {
            if (isBarcodeSource) {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
                setCartSelectedIndex(-1); // Resetea navegación en la cesta
            } else {
                searchInputRef.current?.blur();
                setCartSelectedIndex(0); // Enfoca el ítem para +/- rápido
            }
        }, 50);
    }, [triggerHaptic, effectiveRate, tasaCop, todayAperturaData, playError, setIsAperturaOpen]);

    // Recalculate priceUsd for cart items with priceCop when tasaCop changes
    useEffect(() => {
        if (!tasaCop || tasaCop <= 0) return;
        setCart(prev => {
            const needsUpdate = prev.some(i => i.priceCop && i.priceCop > 0);
            if (!needsUpdate) return prev;
            return prev.map(i => {
                if (i.priceCop && i.priceCop > 0) {
                    return { ...i, priceUsd: i.priceCop / tasaCop };
                }
                return i;
            });
        });
    }, [tasaCop]);

    const updateQty = (id, delta) => {
        triggerHaptic && triggerHaptic();
        if (delta < 0) playRemove();

        const allowNeg = localStorage.getItem('allow_negative_stock') === 'true';

        // Pre-check stock BEFORE setCart to avoid React StrictMode double toast
        if (!allowNeg && delta > 0) {
            const currentCart = cartRef.current;
            const cartItem = currentCart.find(i => i.id === id);
            if (cartItem) {
                const originalId = cartItem._originalId || cartItem.id;
                const productData = products.find(p => p.id === originalId);
                if (productData) {
                    const availableStock = CurrencyService.safeParse(productData.stock) || 0;
                    const newQty = Math.round((cartItem.qty + delta) * 1000) / 1000;
                    const getItemMultiplier = (item) => {
                        if (item._mode === 'box') return item.boxUnits || productData.boxUnits || 1;
                        if (item._mode === 'halfBox') return item.halfBoxUnits || productData.halfBoxUnits || 1;
                        if (item._mode === 'unit' && item._unitsPerPackage) return 1 / item._unitsPerPackage;
                        return 1;
                    };
                    const totalUsed = currentCart.reduce((sum, item) => {
                        if ((item._originalId || item.id) !== originalId) return sum;
                        if (item.id === id) return sum;
                        return sum + (item.qty * getItemMultiplier(item));
                    }, 0);
                    const thisItemStock = newQty * getItemMultiplier(cartItem);
                    if (totalUsed + thisItemStock > availableStock) {
                        playError();
                        showToast(`${cartItem.name}: stock máximo alcanzado (${availableStock} disponibles)`, 'warning');
                        return;
                    }
                }
            }
        }

        let clearedDiscountName = null;
        setCart(prev => prev.map(i => {
            if (i.id !== id) return i;
            let newQty = Math.round((i.qty + delta) * 1000) / 1000;
            if (newQty < 0) newQty = 0;
            if (newQty === 0) return null;
            if (i.discount?.value > 0) {
                clearedDiscountName = i.name;
                const copy = { ...i, qty: newQty };
                delete copy.discount;
                return copy;
            }
            return { ...i, qty: newQty };
        }).filter(Boolean));
        if (clearedDiscountName) {
            showToast(`Descuento retirado de ${clearedDiscountName} al cambiar cantidad`, 'info');
        }
    };

    const removeFromCart = (id) => {
        triggerHaptic && triggerHaptic();
        playRemove();
        setCart(prev => prev.filter(i => i.id !== id));
    };

    const handleSearchKeyDown = (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIndex(prev => Math.min(prev + 1, searchResults.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex(prev => Math.max(prev - 1, 0)); }
        else if (e.key === 'ArrowRight') {
            // Jump to cart navigation if items exist
            if (cart.length > 0) {
                e.preventDefault();
                searchInputRef.current?.blur();
            }
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            const trimmedTerm = searchTerm.trim();

            // 1. Coincidencia exacta de código de barras o ID primero (pistola enfocada)
            if (trimmedTerm.length >= 3) {
                let exactMatch = null;
                let exactMode = null;
                for (const p of products) {
                    if (p.sellByBox && compareBarcodes(p.boxBarcode, trimmedTerm)) {
                        exactMatch = p;
                        exactMode = 'box';
                        break;
                    }
                    if (p.sellByHalfBox && compareBarcodes(p.halfBoxBarcode, trimmedTerm)) {
                        exactMatch = p;
                        exactMode = 'halfBox';
                        break;
                    }
                    if (compareBarcodes(p.barcode, trimmedTerm) || compareBarcodes(p.id, trimmedTerm)) {
                        exactMatch = p;
                        exactMode = 'unit'; // Al ingresar o escanear el código principal, se agrega directamente
                        break;
                    }
                }
                if (exactMatch) {
                    addToCart(exactMatch, null, exactMode, true);
                    handleSetSearchTerm('');
                    return;
                }
            }

            // 2. Barcode de balanza/pesa electrónica (prefijo 21)
            if (trimmedTerm.startsWith('21') && trimmedTerm.length >= 13) {
                const parsedPlu = parseInt(trimmedTerm.substring(2, 7), 10);
                const pluCode = isNaN(parsedPlu) ? '' : String(parsedPlu);
                const weightKg = (parseInt(trimmedTerm.substring(7, 12), 10) || 0) / 1000;
                const p = pluCode ? products.find(p => p.id === pluCode || p.barcode?.includes(pluCode) || p.barcode?.includes(trimmedTerm.substring(0, 7))) : null;
                if (p) { addToCart({ ...p, isWeight: true }, weightKg, null, true); handleSetSearchTerm(''); return; }
            }

            // 3. Fallbacks de selección
            if (searchResults[selectedIndex]) {
                addToCart(searchResults[selectedIndex]);
            } else if (searchResults.length === 1) {
                addToCart(searchResults[0]);
            }
        }
    };

    const handleAddCustomAmount = (amount, currency) => {
        let amountUsd = 0;
        let exactBsToStore = null;

        if (currency === 'USD') {
            amountUsd = round2(amount);
            // exactBsToStore remains null to float with effectiveRate
        } else if (currency === 'COP') {
            const tasaCopVal = (tasaCop && tasaCop > 0) ? tasaCop : 4150;
            amountUsd = round2(divR(amount, tasaCopVal));
            // exactBsToStore remains null to float with effectiveRate
        } else {
            // Default BS
            amountUsd = round2(divR(amount, effectiveRate));
            exactBsToStore = round2(amount);
        }

        if (amountUsd <= 0) return;

        const customProduct = {
            id: `custom_${Date.now()}`,
            name: 'Venta Libre',
            priceUsd: amountUsd,
            priceBsManual: exactBsToStore,
            exactBs: exactBsToStore, // Monto exacto original en Bs, o null si debe flotar
            costBs: 0,
            costUsd: 0,
            unit: 'unidad',
            category: 'otros',
            stock: 9999,
        };

        addToCart(customProduct);
        setShowCustomAmountModal(false);
    };

    // ==========================================
    // KEYBOARD SHORTCUTS (LISTO POS Port)
    // ==========================================
    useSalesKeyboard({
        todayAperturaData, showCheckout, showReceipt, hierarchyPending, weightPending,
        showClearCartConfirm, showCustomAmountModal, showRateConfig, showKeyboardHelp,
        showDiscountModal, showApprovalWaitModal, searchInputRef, setCartSelectedIndex, setShowClearCartConfirm,
        cartRef, setShowCheckout, onCheckout: handleRequestCheckout, cartSelectedIndex, updateQty, removeFromCart
    });

    // ── Loading ───────────────────────────────────
    if (isLoading) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center">
                <div className="w-8 h-8 rounded-full border-4 border-slate-200 dark:border-slate-800 border-t-emerald-500 animate-spin" />
            </div>
        );
    }

    // ── Render ─────────────────────────────────────
    return (
        <div className="flex-1 min-h-0 flex flex-col dark:bg-slate-950 p-2 sm:p-4 sm:pb-4 overflow-hidden relative">

            {/* Header + Rate Config */}
            <SalesHeader
                effectiveRate={effectiveRate}
                rateMode={rateMode} setRateMode={setRateMode}
                useAutoRate={useAutoRate} setUseAutoRate={setUseAutoRate}
                customRate={customRate} setCustomRate={setCustomRate}
                rates={rates}
                showRateConfig={showRateConfig} setShowRateConfig={setShowRateConfig}
                setShowKeyboardHelp={setShowKeyboardHelp}
                triggerHaptic={triggerHaptic}
                copEnabled={copEnabled} copPrimary={copPrimary} tasaCop={tasaCop}
                autoCopEnabled={autoCopEnabled} setAutoCopEnabled={setAutoCopEnabled}
                tasaCopManual={tasaCopManual} setTasaCopManual={setTasaCopManual}
                onOpenDeferredModal={() => setShowDeferredModal(true)}
                onOpenEmployeeConsumption={() => setShowEmployeeConsumptionModal(true)}
                activeSessionsCount={activeSessionsCount}
            />

            {!todayAperturaData ? (
                <CajaCerradaOverlay
                    cartCount={cart.length}
                    onOpenApertura={() => setIsAperturaOpen(true)}
                />
            ) : (
                <>


                    {/* ── Split Layout: Products (left) + Cart Sidebar (right) on desktop ── */}
                    <div className="flex-1 min-h-0 flex flex-col lg:flex-row lg:gap-4">

                        {/* ── Left Column: Search + Categories ── */}
                        <div className="flex-1 min-h-0 flex flex-col lg:min-w-0 overflow-y-auto lg:overflow-hidden" style={{ WebkitOverflowScrolling: 'touch' }}>
                            {/* ── ZONA SUPERIOR: Buscador + Mesas + Personal + Tasa ── */}
                            <div className="shrink-0 mb-2.5 flex items-stretch gap-2.5">
                                {/* Buscador: ocupa todo el espacio */}
                                <div className="flex-1 bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-3 sm:p-4 shadow-sm border border-slate-100 dark:border-slate-800 relative">
                                    <SearchBar
                                        ref={searchInputRef}
                                        searchTerm={searchTerm}
                                        onSearchChange={handleSetSearchTerm}
                                        onKeyDown={handleSearchKeyDown}
                                        onPasteBarcode={handlePasteBarcode}
                                        searchResults={searchResults}
                                        selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex}
                                        effectiveRate={effectiveRate}
                                        addToCart={addToCart}
                                        isRecording={isRecording} isProcessingAudio={isProcessingAudio} startRecording={startRecording} stopRecording={stopRecording}
                                        hierarchyPending={hierarchyPending} setHierarchyPending={setHierarchyPending}
                                        weightPending={weightPending} setWeightPending={setWeightPending}
                                        copEnabled={copEnabled} copPrimary={copPrimary} tasaCop={tasaCop}
                                    />
                                </div>

                                {/* Botón Consumo en Sitio Flotante (Desktop) */}
                                <button
                                    type="button"
                                    onClick={() => {
                                        triggerHaptic?.();
                                        setShowDeferredModal(true);
                                    }}
                                    className={`hidden lg:flex shrink-0 flex-col items-center justify-center rounded-2xl sm:rounded-3xl px-3.5 border shadow-xs transition-all min-w-[105px] gap-0.5 relative cursor-pointer active:scale-95 ${
                                        activeSessionsCount > 0
                                            ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/80 text-amber-900 dark:text-amber-200 hover:border-amber-400'
                                            : 'bg-white dark:bg-slate-900 border-slate-100 dark:border-slate-800 text-slate-500 hover:border-amber-400 dark:hover:border-amber-600'
                                    }`}
                                    title="Ver Fichas Activas de Consumo en Sitio"
                                >
                                    <div className="flex items-center gap-1.5 font-black text-xs text-amber-600 dark:text-amber-400">
                                        <Beer size={15} />
                                        <span>MESAS</span>
                                        {activeSessionsCount > 0 && (
                                            <span className="flex items-center justify-center min-w-[1.2rem] h-4.5 px-1.5 text-[10px] font-black text-white bg-amber-500 rounded-full shadow-xs animate-pulse">
                                                {activeSessionsCount}
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 leading-none">
                                        {activeSessionsCount === 0 ? 'Sin cuotas' : `${activeSessionsCount} activa${activeSessionsCount > 1 ? 's' : ''}`}
                                    </span>
                                </button>

                                {/* Consumo de Personal — acceso rápido para la caja */}
                                <button
                                    type="button"
                                    onClick={() => {
                                        triggerHaptic?.();
                                        setShowEmployeeConsumptionModal(true);
                                    }}
                                    className="hidden lg:flex shrink-0 flex-col items-center justify-center rounded-2xl sm:rounded-3xl px-3.5 border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs transition-all min-w-[112px] gap-0.5 cursor-pointer hover:border-brand/50 active:scale-95"
                                    title="Registrar consumo de empleado"
                                >
                                    <div className="flex items-center gap-1.5 font-black text-xs text-brand">
                                        <UserRound size={15} />
                                        <span>PERSONAL</span>
                                    </div>
                                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 leading-none">Consumo empleado</span>
                                </button>

                                {/* Tasa de Referencia Flotante (estilo Listo POS 2026) — solo visible en desktop (lg:flex) */}
                                <button
                                    onClick={() => {
                                        const activeUser = useAuthStore.getState().usuarioActivo;
                                        const allowCajeroEditRate = localStorage.getItem('allow_cajero_edit_rate') === 'true';
                                        const isCajero = activeUser?.rol === 'CAJERO';
                                        if (isCajero && !allowCajeroEditRate) {
                                            showToast('Acceso denegado: Solo administradores pueden cambiar la tasa.', 'warning');
                                            return;
                                        }
                                        setShowRateConfig(v => !v);
                                    }}
                                    className={`hidden lg:flex shrink-0 flex-col items-center justify-center bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl px-5 border border-slate-100 dark:border-slate-800 shadow-sm transition-all min-w-[100px] gap-0.5 ${
                                        (() => {
                                            const activeUser = useAuthStore.getState().usuarioActivo;
                                            const allowCajeroEditRate = localStorage.getItem('allow_cajero_edit_rate') === 'true';
                                            const isCajero = activeUser?.rol === 'CAJERO';
                                            return !(isCajero && !allowCajeroEditRate);
                                        })() ? 'hover:border-brand/40 cursor-pointer' : 'cursor-not-allowed opacity-80'
                                    }`}
                                >
                                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                                        {copEnabled && copPrimary ? 'TASA COP' : 'TASA BCV'}
                                    </span>
                                    <span className="text-base font-black text-brand leading-none tabular-nums">
                                        {copEnabled && copPrimary
                                            ? Math.round(tasaCop).toLocaleString('es-CO')
                                            : formatBs(effectiveRate).replace('.', ',')}
                                    </span>
                                    {!useAutoRate && <span className="text-[8px] bg-brand-light dark:bg-surface-800/30 text-brand-dark dark:text-brand px-1 rounded font-bold">Manual</span>}
                                </button>
                            </div>

                            {/* Category Chips + Product Grid */}
                            {!showCheckout && !showReceipt && (
                                <CategoryBar
                                    selectedCategory={selectedCategory} setSelectedCategory={setSelectedCategory}
                                    filteredByCategory={filteredByCategory}
                                    addToCart={addToCart}
                                    triggerHaptic={triggerHaptic}
                                    searchTerm={searchTerm}
                                    onOpenCustomAmount={handleOpenCustomAmount}
                                    copEnabled={copEnabled}
                                    copPrimary={copPrimary}
                                    tasaCop={tasaCop}
                                    effectiveRate={effectiveRate}
                                    bsRoundingStep={bsRoundingStep}
                                    hideOutOfStock={hideOutOfStock}
                                    onToggleHideOutOfStock={handleToggleHideOutOfStock}
                                    outOfStockCount={outOfStockCount}
                                    products={products}
                                    categories={categories}
                                    onClearCart={handleClearCartClick}
                                    onOpenHelp={handleOpenHelp}
                                />
                    )}
                </div>

                {/* ── Right Column: Cart Sidebar — desktop only ── */}
                <div className="hidden lg:flex lg:w-[380px] lg:shrink-0 lg:flex-col">
                    <CartPanel
                        cart={cart} effectiveRate={effectiveRate} bcvRate={rates?.bcv?.price || effectiveRate}
                        cartSubtotalUsd={cartSubtotalUsd} cartSubtotalBs={cartSubtotalBs}
                        cartTotalUsd={cartTotalUsd} cartTotalBs={cartTotalBs} cartTotalCop={cartTotalCop} cartItemCount={cartItemCount}
                        discountData={discountData}
                        itemDiscountBreakdown={itemDiscountBreakdown}
                        onOpenDiscount={() => { setDiscountTargetItem(null); setShowDiscountModal(true); }}
                        onClearDiscount={handleClearGlobalDiscount}
                        onOpenItemDiscount={(item, idx, subtotalUsd, subtotalBs) => {
                            setDiscountTargetItem({ item, index: idx, subtotalUsd, subtotalBs });
                            setShowDiscountModal(true);
                        }}
                        onClearItemDiscount={handleClearItemDiscount}
                        updateQty={updateQty} removeFromCart={removeFromCart}
                        onCheckout={handleRequestCheckout}
                        onClearCart={() => { triggerHaptic && triggerHaptic(); setShowClearCartConfirm(true); }}
                        onOpenCustomAmount={handleOpenCustomAmount}
                        onOpenLastReceipt={latestSaleReceipt ? handleOpenLastReceipt : null}
                        triggerHaptic={triggerHaptic}
                        cartSelectedIndex={cartSelectedIndex}
                        copEnabled={copEnabled}
                        copPrimary={copPrimary}
                        tasaCop={tasaCop}
                        onEditModularCombo={handleEditModularComboInCart}
                    />
                </div>

            </div>

            {/* ── Mobile Cart FAB & Bottom Sheet (lg:hidden) ── */}
            <div className="lg:hidden">
                {/* Floating Action Button — v1.2.0: bg-brand (cian) en vez de emerald */}
                {cart.length > 0 && !isCartSheetOpen && !showCheckout && !showReceipt && (
                    <button
                        onClick={() => { triggerHaptic && triggerHaptic(); setIsCartSheetOpen(true); }}
                        className="fixed bottom-[max(6.2rem,env(safe-area-inset-bottom)+5.7rem)] left-4 right-4 bg-brand hover:bg-brand-dark text-white p-4 rounded-2xl shadow-primary-tone flex items-center justify-between z-40 active:scale-95 transition-all animate-in slide-in-from-bottom"
                    >
                        <div className="flex items-center gap-3">
                            <div className="bg-white/20 p-2 rounded-xl">
                                <ShoppingCart size={20} />
                            </div>
                            <div className="text-left">
                                <div className="text-xs font-bold text-white/80 uppercase tracking-wider">Ver Cesta</div>
                                <div className="font-black leading-none">{cartItemCount} artículo{cartItemCount !== 1 && 's'}</div>
                            </div>
                        </div>
                        <div className="text-right">
                            <div className="text-2xl font-black leading-none">
                                {copEnabled && copPrimary && tasaCop > 0
                                    ? `${new Intl.NumberFormat('es-CO').format(Math.round(cartTotalCop))} COP`
                                    : `$${cartTotalUsd.toFixed(2)}`}
                            </div>
                            <div className="text-xs font-bold text-white/80 mt-1">Bs {formatBs(cartTotalBs)}</div>
                        </div>
                    </button>
                )}

                {/* Bottom Sheet Overlay — v1.2.0: cart panel con bg-surface-2 */}
                {isCartSheetOpen && !showCheckout && !showReceipt && (
                    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-surface-950/60 backdrop-blur-sm animate-in fade-in duration-200 pb-[max(0px,env(safe-area-inset-bottom))]"
                         onClick={() => setIsCartSheetOpen(false)}>
                        <div className="bg-surface-2 dark:bg-surface-950 w-full rounded-t-3xl shadow-tone-lg flex flex-col max-h-[85vh] animate-in slide-in-from-bottom-full duration-300"
                             onClick={e => e.stopPropagation()}>
                            <div className="shrink-0 flex justify-center pt-3 pb-2" onClick={() => setIsCartSheetOpen(false)}>
                                <div className="w-12 h-1.5 bg-surface-300 dark:bg-surface-700 rounded-full cursor-pointer" />
                            </div>
                            <div className="shrink-0 px-4 pb-3 flex items-center justify-between border-b border-surface-200 dark:border-surface-700">
                                <h3 className="font-black text-surface-700 dark:text-surface-100 text-lg flex items-center gap-2">
                                    <ShoppingCart size={20} className="text-brand" /> Cesta Actual
                                </h3>
                                <button onClick={() => setIsCartSheetOpen(false)} className="p-2 -mr-2 text-surface-400 hover:text-surface-600 dark:hover:text-surface-200 transition-colors">
                                    <X size={20} />
                                </button>
                            </div>
                            <div className="flex-1 overflow-y-auto">
                                <CartPanel
                                    cart={cart} effectiveRate={effectiveRate} bcvRate={rates?.bcv?.price || effectiveRate}
                                    cartSubtotalUsd={cartSubtotalUsd} cartSubtotalBs={cartSubtotalBs}
                                    cartTotalUsd={cartTotalUsd} cartTotalBs={cartTotalBs} cartTotalCop={cartTotalCop} cartItemCount={cartItemCount}
                                    discountData={discountData}
                        itemDiscountBreakdown={itemDiscountBreakdown}
                        onOpenDiscount={() => { setDiscountTargetItem(null); setShowDiscountModal(true); }}
                        onClearDiscount={handleClearGlobalDiscount}
                        onOpenItemDiscount={(item, idx, subtotalUsd, subtotalBs) => {
                            setDiscountTargetItem({ item, index: idx, subtotalUsd, subtotalBs });
                            setShowDiscountModal(true);
                        }}
                        onClearItemDiscount={handleClearItemDiscount}
                                    updateQty={updateQty} removeFromCart={removeFromCart}
                                    onCheckout={handleRequestCheckout}
                                    onClearCart={() => { triggerHaptic && triggerHaptic(); setShowClearCartConfirm(true); }}
                                    triggerHaptic={triggerHaptic}
                                    cartSelectedIndex={cartSelectedIndex}
                                    copEnabled={copEnabled}
                                    copPrimary={copPrimary}
                                    tasaCop={tasaCop}
                                    onEditModularCombo={handleEditModularComboInCart}
                                />
                            </div>
                        </div>
                    </div>
                )}
            </div>
            </>
            )}

            {/* Checkout Modal — modo dinámico según preferencia del usuario */}
            {showCheckout && (() => {
                const sharedProps = {
                    onClose: () => { setShowCheckout(false); setSelectedCustomerId(''); },
                    cartSubtotalUsd, cartSubtotalBs,
                    cartTotalUsd, cartTotalBs, cartTotalCop,
                    pricingErrors,
                    discountData, effectiveRate,
                    customers, selectedCustomerId, setSelectedCustomerId,
                    paymentMethods,
                    onConfirmSale: handleCheckout, onCreateCustomer: handleCreateCustomer,
                    triggerHaptic,
                    copEnabled, copPrimary, tasaCop,
                    currentFloatUsd: currentFloat.usd,
                    currentFloatBs: currentFloat.bs,
                    onSwitchMode: setCheckoutMode,
                };
                return checkoutMode === 'pos'
                    ? <CheckoutModalPOS {...sharedProps} />
                    : <CheckoutModal {...sharedProps} />;
            })()}

            {/* Receipt Modal */}
            <ReceiptModal
                receipt={showReceipt}
                onClose={() => { setShowReceipt(null); setSelectedCustomerId(''); }}
                onShareWhatsApp={(r) => { window.open(buildReceiptWhatsAppUrl(r, effectiveRate), '_blank'); }}
                currentRate={effectiveRate}
                copPrimary={copPrimary}
            />

            {/* Custom Amount Modal */}
            {showCustomAmountModal && (
                <CustomAmountModal
                    onClose={() => setShowCustomAmountModal(false)}
                    onConfirm={handleAddCustomAmount}
                    effectiveRate={effectiveRate}
                    triggerHaptic={triggerHaptic}
                />
            )}

            {/* Clear Cart Confirm */}
            <ConfirmModal
                isOpen={showClearCartConfirm}
                onClose={() => setShowClearCartConfirm(false)}
                onConfirm={() => { setCart([]); setDiscount({ type: 'percentage', value: 0 }); setShowClearCartConfirm(false); setCartSelectedIndex(-1); }}
                title="¿Vaciar toda la cesta?"
                message="Todos los productos serán eliminados de la cesta actual. Esta acción no se puede deshacer."
                confirmText="Sí, vaciar"
                variant="cart"
            />

            {/* Discount Modal */}
            {showDiscountModal && (
                <DiscountModal
                    currentDiscount={discount}
                    targetItem={discountTargetItem}
                    otherSaleDiscountsUsd={
                        discountTargetItem
                            ? Math.max(0, discountAmountUsd - (itemDiscountBreakdown?.[discountTargetItem.index]?.discountUsd || 0))
                            : itemDiscountsTotalUsd
                    }
                    onApply={(newDiscount) => {
                        if (discountTargetItem) {
                            const targetIdx = discountTargetItem.index;
                            setCart(prev => prev.map((it, idx) => {
                                if (idx !== targetIdx) return it;
                                if (!newDiscount || !(newDiscount.value > 0)) {
                                    const copy = { ...it };
                                    delete copy.discount;
                                    return copy;
                                }
                                return { ...it, discount: newDiscount };
                            }));
                        } else {
                            setDiscount(newDiscount);
                        }
                        setDiscountTargetItem(null);
                        setShowDiscountModal(false);
                    }}
                    onClose={() => {
                        setDiscountTargetItem(null);
                        setShowDiscountModal(false);
                    }}
                    cart={cart}
                    cartSubtotalUsd={
                        discountTargetItem
                            ? cartSubtotalUsd
                            : round2(Math.max(0, subR(cartSubtotalUsd, itemDiscountsTotalUsd)))
                    }
                    cartSubtotalBs={
                        discountTargetItem
                            ? cartSubtotalBs
                            : round2(Math.max(0, subR(cartSubtotalBs, sumR((itemDiscountBreakdown || []).map(b => b?.discountBs || 0)))))
                    }
                    effectiveRate={effectiveRate}
                    tasaCop={tasaCop}
                    copEnabled={copEnabled}
                    copPrimary={copPrimary}
                    discountPolicy={discountPolicy}
                    shiftUsedUsd={shiftUsedDiscountsUsd}
                    activeUser={activeUser}
                />
            )}

            {/* Discount Approval Wait Modal (al pulsar Cobrar como Cajero con descuento) */}
            {showApprovalWaitModal && (
                <DiscountApprovalWaitModal
                    approvalHash={currentApprovalHash}
                    cashierName={activeUser?.nombre || 'Cajero'}
                    subtotalUsd={cartSubtotalUsd}
                    subtotalBs={cartSubtotalBs}
                    totalUsd={cartTotalUsd}
                    totalBs={cartTotalBs}
                    discountUsd={discountAmountUsd}
                    discountBs={discountAmountBs}
                    reasonLabel={effectiveReasonLabel || 'Descuento en caja'}
                    note={effectiveNote}
                    items={cart.map((it, idx) => {
                        const bd = itemDiscountBreakdown?.[idx];
                        const origUsd = bd ? bd.grossUsd : round2(Number(it.priceUsd || 0) * Number(it.qty || 1));
                        const origBs = bd ? bd.grossBs : 0;
                        const itemDiscUsd = bd ? bd.discountUsd : 0;
                        const itemDiscBs = bd ? bd.discountBs : 0;
                        const finalUsd = bd ? bd.netUsd : origUsd;
                        const finalBs = bd ? bd.netBs : origBs;
                        const unitCostUsd = Number(it.costUsd ?? it.cost ?? 0);
                        const lineCostUsd = unitCostUsd > 0 ? round2(unitCostUsd * Number(it.qty || 1)) : 0;
                        return {
                            name: it.name,
                            qty: it.qty,
                            origUsd,
                            origBs,
                            finalUsd,
                            finalBs,
                            discountUsd: itemDiscUsd,
                            discountBs: itemDiscBs,
                            costUsd: lineCostUsd,
                            priceChanged: it.discount?.mode === 'price_override',
                            hasItemDiscount: itemDiscUsd > 0 || itemDiscBs > 0,
                        };
                    })}
                    onApproved={(approval) => {
                        setApprovedDiscount(approval);
                        setShowApprovalWaitModal(false);
                        setShowCheckout(true);
                        showToast(`Descuento aprobado por ${approval.approvedBy}`, 'success');
                    }}
                    onCancel={() => {
                        setShowApprovalWaitModal(false);
                    }}
                />
            )}

            {/* Confetti */}
            {showConfetti && <Confetti onDone={() => setShowConfetti(false)} />}

            {/* Keyboard Shortcuts Help Modal (Desktop Only) */}
            <KeyboardHelpModal
                isOpen={showKeyboardHelp}
                onClose={() => setShowKeyboardHelp(false)}
            />

            {/* Apertura Caja Modal */}
            <AperturaCajaModal
                isOpen={isAperturaOpen}
                onClose={() => setIsAperturaOpen(false)}
                onConfirm={handleSaveApertura}
                copEnabled={copEnabled}
                copPrimary={copPrimary}
            />

            {/* Selector de Combos Modulares */}
            {modularComboPickerOpen && pendingModularCombo && (
                <ModularComboPickerModal
                    isOpen={modularComboPickerOpen}
                    onClose={() => { setModularComboPickerOpen(false); setPendingModularCombo(null); setEditingCartItem(null); }}
                    combo={pendingModularCombo}
                    products={products}
                    effectiveRate={effectiveRate}
                    initialSelections={editingCartItem ? editingCartItem.modularSelections : null}
                    onConfirm={handleModularComboConfirm}
                />
            )}

            {/* Modal de Fichas Activas de Consumo Diferido en Sitio */}
            <DeferredConsumptionModal
                isOpen={showDeferredModal}
                onClose={() => setShowDeferredModal(false)}
                products={products}
                triggerHaptic={triggerHaptic}
            />

            <EmployeeConsumptionModal
                isOpen={showEmployeeConsumptionModal}
                onClose={() => setShowEmployeeConsumptionModal(false)}
                products={products}
                effectiveRate={effectiveRate}
                tasaFuente={rates?.bcv?.source || 'BCV'}
                triggerHaptic={triggerHaptic}
            />
        </div>
    );
}
