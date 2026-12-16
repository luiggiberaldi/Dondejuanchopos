import { storageService } from '../utils/storageService';
import { showToast } from '../components/Toast';
import { processSaleTransaction } from '../utils/checkoutProcessor';
import { withLock } from '../utils/withLock';  // FIN-026: lock para apertura de caja.
import { round2 } from '../utils/dinero';
import { CurrencyService } from '../services/CurrencyService'; // FIN-026: safeParse en vez de parseFloat.
import { SALES_KEY } from './useSalesData';
import { useAuthStore } from './store/useAuthStore';
import { enqueueAndSendDiscountAlert } from '../utils/discountAlertPush';
import { sniperLog } from '../utils/sniperPayDiagnostic';
import { checkoutEnd } from '../utils/checkoutTelemetry';
import { findOpenApertura } from '../utils/shiftScope';

function getCheckoutDiagnosticCode(error) {
    if (error?.code === 'STORAGE_LOCK_UNAVAILABLE') return 'VTA-BLOQUEO-01';
    if (error?.code === 'STORAGE_LOCK_FAILED') return 'VTA-BLOQUEO-02';
    if (error?.code === 'STORAGE_WRITE_FAILED') return 'VTA-GUARDADO-01';
    if (error?.code === 'STORAGE_RECOVERY_REQUIRED') return 'VTA-GUARDADO-02';
    if (error?.code === 'STORAGE_READ_FAILED') return 'VTA-DATOS-01';
    // Errores de forma de datos (valores sin proyección JSON, ciclos, tipos
    // exóticos): el mensaje incluye clave[ruta] del valor culpable.
    if (/transaccional|no representable|no admitido|no JSON|circular|sin proyección/i.test(String(error?.message || ''))) return 'VTA-DATOS-01';
    return 'VTA-PROCESO-01';
}

export function useCheckoutFlow({
    cart, cartTotalUsd, cartTotalBs, cartSubtotalUsd,
    selectedCustomerId, customers, setCustomers, products, setProducts,
    effectiveRate, tasaCop, copEnabled, discountData, useAutoRate, bcvRate, bsRoundingStep,
    setSalesData, setShowReceipt, setShowCheckout, setSelectedCustomerId,
    setCart, setCartSelectedIndex, setShowConfetti, setTodayAperturaData, setIsAperturaOpen,
    playCheckout, playError, notifyLowStock, notifySaleComplete, triggerHaptic, paymentMethods,
    todayAperturaData
}) {
    const handleCheckout = async (payments, changeBreakdown, totalOverrides = null) => {
        triggerHaptic && triggerHaptic();

        // GUARDA DE SEGURIDAD ESTRICTA: Impedir cobros si la caja está cerrada
        if (!todayAperturaData) {
            const localSales = await storageService.getItem(SALES_KEY, []);
            const openAp = findOpenApertura(localSales);
            if (!openAp) {
                playError && playError();
                showToast('No se puede procesar el cobro: la caja está cerrada. Debes aperturar la caja.', 'error');
                setIsAperturaOpen && setIsAperturaOpen(true);
                return { success: false, error: 'CAJA_CERRADA' };
            }
            setTodayAperturaData && setTodayAperturaData(openAp);
        }

        sniperLog('2_HANDLE_CHECKOUT', 'Ejecutando handleCheckout', { paymentsCount: payments?.length, totalOverrides });

        // El checkout interno del POS es la fuente más reciente de selección.
        // Usar su cliente evita que un render padre atrasado deje el abono sin destino.
        const effectiveCustomerId = changeBreakdown?.clienteId !== undefined
            ? changeBreakdown.clienteId
            : selectedCustomerId;
        const opts = {
            cart,
            cartTotalUsd: totalOverrides?.cartTotalUsd ?? cartTotalUsd,
            cartTotalBs: totalOverrides?.cartTotalBs ?? cartTotalBs,
            cartSubtotalUsd: totalOverrides?.cartSubtotalUsd ?? cartSubtotalUsd,
            payments,
            changeBreakdown,
            selectedCustomerId: effectiveCustomerId,
            customers,
            products,
            effectiveRate,
            tasaCop,
            copEnabled,
            discountData,
            useAutoRate,
            bcvRate,
            bsRoundingStep,
            paymentMethods,
            checkoutOperationId: totalOverrides?.checkoutOperationId ?? changeBreakdown?.checkoutOperationId
        };

        let result;
        try {
            sniperLog('2_PROCESS_START', 'Llamando a processSaleTransaction...');
            result = await processSaleTransaction(opts);
            sniperLog('2_PROCESS_RESULT', 'Resultado de processSaleTransaction', { success: result?.success, error: result?.error });
        } catch (err) {
            const storageCause = err?.cause || err?.primaryError || err?.fallbackError;
            const causeLabel = [storageCause?.name, storageCause?.message]
                .filter(Boolean)
                .join(': ')
                .slice(0, 120);
            const diagnostic = {
                code: err?.code || null,
                message: err?.message || 'excepción',
                cause: causeLabel || null,
                stack: err?.stack,
            };
            sniperLog('2_PROCESS_EXCEPTION', 'Excepción en processSaleTransaction', diagnostic);
            console.error('[checkout] Error inesperado en processSaleTransaction:', diagnostic);
            // Telemetría: cierre con excepción de persistencia.
            checkoutEnd({ ok: false, error: `${diagnostic.code || 'ERROR'}: ${diagnostic.message}` });
            const diagnosticCode = getCheckoutDiagnosticCode(err);
            const message = err?.code === 'STORAGE_LOCK_UNAVAILABLE'
                ? 'Este equipo no permite coordinar guardados seguros. Abre el POS desde HTTPS o localhost en un navegador actualizado.'
                : err?.code === 'STORAGE_LOCK_FAILED'
                    ? 'No se pudo obtener el bloqueo de guardado en este equipo. Cierra otras pestañas del POS.'
                    : err?.code === 'STORAGE_WRITE_FAILED'
                        ? `Falló el guardado local de la venta${causeLabel ? ` — ${causeLabel}` : ''}.`
                        : `No se confirmó la venta completa${diagnostic.message ? ` (${diagnostic.message})` : ''}.`;
            const userMessage = `${message} Revisa el historial antes de repetir el cobro.\nCódigo de diagnóstico: ${diagnosticCode}${err?.code ? ` (${err.code})` : ''}`;
            // Error persistente hasta cerrar: el cajero debe poder sacar captura y compartir el código.
            showToast(userMessage, 'error', 0);
            playError();
            return { success: false, error: userMessage, diagnosticCode };
        }

        if (!result.success) {
            sniperLog('2_PROCESS_ABORTED', `Venta cancelada: ${result.error}`);
            console.error('Abortando venta:', result.error);
            // Telemetría: cierre con error de negocio (no llegó al receipt).
            checkoutEnd({ ok: false, error: result.error });
            showToast(result.error, result.error.includes('No se pueden') ? 'warning' : 'error');
            playError();
            return result;
        }

        setProducts(result.updatedProducts);
        if (result.updatedCustomers) setCustomers(result.updatedCustomers);
        setSalesData(prev => [result.sale, ...prev]);

        // Telemetría: cierre exitoso justo antes de disparar los efectos del UI
        // (receipt, sonidos, confetti, resets de carrito).
        checkoutEnd({ ok: true, duplicate: result.duplicate === true });
        setShowReceipt(result.sale);
        playCheckout();
        setShowConfetti(true);
        notifyLowStock(result.updatedProducts);
        notifySaleComplete && notifySaleComplete(result.sale);
        if (!result.duplicate && (Number(result.sale?.discountAmountUsd || 0) > 0 || Number(result.sale?.discountAmountBs || 0) > 0)) {
            enqueueAndSendDiscountAlert(result.sale).catch(() => {});
        }

        // Despachar evento para que el Dashboard se entere en caliente
        window.dispatchEvent(new CustomEvent('sales-updated'));

        setCart([]);
        setShowCheckout(false);
        setSelectedCustomerId('');
        setCartSelectedIndex(-1);
        return result;
    };

    const handleCreateCustomer = async (name, documentId, phone) => {
        let newCustomer = null;
        try {
            await withLock('pos_write_lock', async () => {
                const freshCustomers = await storageService.getItem('bodega_customers_v1', []) || [];
                const nextCodeNum = freshCustomers.reduce((mx, c) => {
                    const numPart = parseInt(c.code?.replace('CLI-', ''), 10);
                    return isNaN(numPart) ? mx : Math.max(mx, numPart);
                }, 0) + 1;
                const code = `CLI-${String(nextCodeNum).padStart(5, '0')}`;
                newCustomer = {
                    id: crypto.randomUUID(),
                    code,
                    name: (name || '').trim(),
                    documentId: (documentId || '').trim(),
                    phone: (phone || '').trim(),
                    deuda: 0,
                    favor: 0,
                    createdAt: new Date().toISOString()
                };
                const updated = [...freshCustomers, newCustomer];
                await storageService.setItem('bodega_customers_v1', updated);
                setCustomers(updated);
                window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: 'bodega_customers_v1', value: updated } }));
            });
        } catch (err) {
            console.error('[checkout] Error al guardar cliente:', err);
            showToast('Error al guardar el cliente', 'error');
            return null;
        }
        return newCustomer;
    };

    // FIN-026: handleSaveApertura envuelto en withLock + validación de montos >= 0.
    const handleSaveApertura = async (data) => {
        // Validar montos no negativos.
        const openingUsd = round2(CurrencyService.safeParse(data.openingUsd));
        const openingBs = round2(CurrencyService.safeParse(data.openingBs));
        const openingCop = round2(CurrencyService.safeParse(data.openingCop));

        if (openingUsd < 0 || openingBs < 0 || openingCop < 0) {
            showToast('Los montos de apertura no pueden ser negativos.', 'error');
            if (playError) playError();
            return;
        }

        try {
            const today = new Date().toISOString();
            const activeUser = useAuthStore.getState().usuarioActivo;
            const cajeroNombre = activeUser ? (activeUser.nombre || activeUser.usuario || 'Cajero') : null;

            // FIN-026: envolver en withLock para evitar duplicar aperturas en doble-click.
            await withLock('pos_write_lock', async () => {
                const existingSales = await storageService.getItem(SALES_KEY, []);
                const existingApertura = findOpenApertura(existingSales);

                let aperturaRecordToSave;
                let updatedSales;

                if (existingApertura) {
                    // Guarda-rail Anti-Reinicio Accidental:
                    // Si ya existía una apertura abierta en el turno activo, preservamos el timestamp
                    // original de apertura para que ninguna venta previa de la jornada se convierta en huérfana.
                    // Si el usuario especificó nuevos fondos positivos, los adoptamos; si introdujo 0 pero
                    // ya había fondos declarados, preservamos los fondos existentes.
                    aperturaRecordToSave = {
                        ...existingApertura,
                        openingUsd: openingUsd > 0 ? openingUsd : (existingApertura.openingUsd || 0),
                        openingBs: openingBs > 0 ? openingBs : (existingApertura.openingBs || 0),
                        openingCop: openingCop > 0 ? openingCop : (existingApertura.openingCop || 0),
                        cajero: cajeroNombre || existingApertura.cajero,
                        cajeroId: activeUser?.id || existingApertura.cajeroId,
                        updatedAt: today
                    };
                    updatedSales = existingSales.map(s => s.id === existingApertura.id ? aperturaRecordToSave : s);
                } else {
                    aperturaRecordToSave = {
                        id: `apertura_${Date.now()}`,
                        tipo: 'APERTURA_CAJA',
                        openingUsd,
                        openingBs,
                        // FIN-026: incluir openingCop siempre (aunque sea 0) para trazabilidad.
                        openingCop,
                        cajero: cajeroNombre,
                        cajeroId: activeUser?.id || null,
                        timestamp: today,
                        cajaCerrada: false
                    };
                    updatedSales = [...existingSales, aperturaRecordToSave];
                }

                await storageService.setItem(SALES_KEY, updatedSales);

                // Arnés 1: Guardar también en el espejo de seguridad de ventas (paridad con checkoutProcessor)
                try {
                    const mirrorSales = await storageService.getItem('bodega_sales_mirror_v1', []) || [];
                    const updatedMirror = existingApertura
                        ? mirrorSales.map(s => s.id === existingApertura.id ? aperturaRecordToSave : s)
                        : [...mirrorSales, aperturaRecordToSave];
                    await storageService.setItem('bodega_sales_mirror_v1', updatedMirror);
                } catch (mirrorErr) {
                    console.warn('[handleSaveApertura] Error actualizando espejo:', mirrorErr);
                }

                // Arnés 2: Sellar en ancla persistente dedicada (LocalStorage y almacenamiento de turno)
                try {
                    localStorage.setItem('bodega_active_shift_anchor', JSON.stringify(aperturaRecordToSave));
                    await storageService.setItem('bodega_active_shift_v1', aperturaRecordToSave);
                } catch (anchorErr) {
                    console.warn('[handleSaveApertura] Error guardando ancla de turno:', anchorErr);
                }

                setTodayAperturaData(aperturaRecordToSave);
            });

            setIsAperturaOpen(false);
            showToast('Caja abierta exitosamente', 'success');
            if (triggerHaptic) triggerHaptic();

            // Despachar evento para notificar al Dashboard
            window.dispatchEvent(new CustomEvent('sales-updated'));

        } catch (error) {
            console.error('Error al guardar apertura:', error);
            showToast('Error al abrir la caja', 'error');
            if (playError) playError();
        }
    };

    return {
        handleCheckout,
        handleCreateCustomer,
        handleSaveApertura,
    };
}
