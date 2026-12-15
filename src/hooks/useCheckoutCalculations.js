import { useState, useCallback, useMemo, useRef } from 'react';
import { round2, divR, mulR, subR, sumR } from '../utils/dinero';
import { FINANCIAL_EPSILON } from '../utils/securityConstants';
import { CurrencyService } from '../services/CurrencyService'; // FIN-016: safeParse en vez de parseFloat.
import { calculateChangeAllocation } from '../core/CheckoutPaymentEngine';

/**
 * Hook de cálculos de checkout.
 *
 * FIN-009 / FIN-033: No más fallback mágico a `4150` ni a `1` para tasas inválidas.
 *   Si effectiveRate <= 0 o tasaCop <= 0 (con COP habilitado), se expone `rateError`
 *   para que la UI bloquee el cobro. Los cálculos que dependen de la tasa devuelven 0
 *   en lugar de multiplicar por un número mágico.
 * FIN-016: Reemplaza toFixed/raw mul/div por round2/mulR/divR.
 * FIN-023: Umbral de "pago completo" usa FINANCIAL_EPSILON.PAYMENT_ZERO.
 */
export function useCheckoutCalculations({
    paymentMethods,
    effectiveRate,
    tasaCop,
    cartTotalUsd,
    cartTotalBs,
    triggerHaptic,
    onConfirmSale,
}) {
    const [barValues, setBarValues] = useState({});
    const [changeUsdGiven, setChangeUsdGiven] = useState('');
    const [changeBsGiven, setChangeBsGiven] = useState('');
    const [paymentWarning, setPaymentWarning] = useState(null);
    const pendingConfirmRef = useRef(null);

    const safeRate = effectiveRate > 0 ? effectiveRate : 0;
    const safeTasaCop = tasaCop > 0 ? tasaCop : 0;

    // Detección de pago 100% Bolívares
    const isPureBsPayment = useMemo(() => {
        const activeInputMethods = paymentMethods.filter(m => CurrencyService.safeParse(barValues[m.id]) > 0);
        if (activeInputMethods.length === 0) return false;
        return activeInputMethods.every(m => m.currency === 'BS');
    }, [barValues, paymentMethods]);

    const dynamicTotalUsd = useMemo(() => {
        if (isPureBsPayment && safeRate > 0) {
            return round2(divR(cartTotalBs, safeRate));
        }
        return cartTotalUsd;
    }, [isPureBsPayment, cartTotalUsd, cartTotalBs, safeRate]);

    const dynamicTotalBs = useMemo(() => {
        if (isPureBsPayment) {
            return cartTotalBs;
        }
        return round2(mulR(cartTotalUsd, safeRate));
    }, [isPureBsPayment, cartTotalUsd, cartTotalBs, safeRate]);

    // -- Cashea Hook Integration --
    const [casheaActive, setCasheaActive] = useState(false);
    const [casheaPercent, setCasheaPercent] = useState(60);

    const casheaEnabled = localStorage.getItem('cashea_enabled') === 'true';
    const casheaMinAmount = CurrencyService.safeParse(localStorage.getItem('cashea_min_amount') || '0') || 0;
    const casheaMeetsMinimum = casheaMinAmount <= 0 || dynamicTotalUsd >= casheaMinAmount;

    // FIN-009 / FIN-033: detectar tasa inválida y exponer flag para que la UI bloquee.
    const rateError = !effectiveRate || effectiveRate <= 0
        ? 'Tasa BCV no configurada. Configúrala antes de cobrar.'
        : null;
    const copRateError = (tasaCop == null || tasaCop <= 0)
        ? 'Tasa COP no configurada. Configúrala antes de aceptar pagos en pesos.'
        : null;

    const totalPaidUsd = useMemo(() => {
        return sumR(paymentMethods.map(m => {
            const val = CurrencyService.safeParse(barValues[m.id]);
            if (m.currency === 'USD') return round2(val);
            if (m.currency === 'COP') return safeTasaCop > 0 ? divR(val, safeTasaCop) : 0;
            return safeRate > 0 ? divR(val, safeRate) : 0;
        }));
    }, [barValues, paymentMethods, effectiveRate, tasaCop, safeRate, safeTasaCop]);

    const totalPaidBs = useMemo(() => {
        return sumR(paymentMethods.map(m => {
            const val = CurrencyService.safeParse(barValues[m.id]);
            if (m.currency === 'BS') return round2(val);
            if (m.currency === 'COP') return safeTasaCop > 0 && safeRate > 0
                ? mulR(divR(val, safeTasaCop), safeRate)
                : 0;
            return safeRate > 0 ? mulR(val, safeRate) : 0;
        }));
    }, [barValues, paymentMethods, effectiveRate, tasaCop, safeRate, safeTasaCop]);

    // Monto que Cashea cubre (virtual, se agrega como pago al confirmar)
    const casheaAmountUsd = useMemo(() => {
        if (!casheaActive) return 0;
        return round2(mulR(dynamicTotalUsd, (100 - casheaPercent) / 100));
    }, [casheaActive, casheaPercent, dynamicTotalUsd]);

    const totalPaidWithCasheaUsd = round2(totalPaidUsd + casheaAmountUsd);
    const totalPaidWithCasheaBs = sumR([totalPaidBs, mulR(casheaAmountUsd, safeRate)]);
    const remainingBs = round2(Math.max(0, subR(dynamicTotalBs, totalPaidWithCasheaBs)));
    const changeBs = round2(Math.max(0, subR(totalPaidWithCasheaBs, dynamicTotalBs)));
    // En puro Bs, el saldo y el vuelto se deben calcular desde Bs. Convertir los
    // dos equivalentes USD redondeados y restarlos inventa centavos.
    const remainingUsd = isPureBsPayment && safeRate > 0
        ? divR(remainingBs, safeRate)
        : round2(Math.max(0, subR(dynamicTotalUsd, totalPaidWithCasheaUsd)));
    const changeUsd = isPureBsPayment && safeRate > 0
        ? divR(changeBs, safeRate)
        : round2(Math.max(0, subR(totalPaidWithCasheaUsd, dynamicTotalUsd)));
    // FIN-023: umbral centralizado en securityConstants (antes `0.009` hardcodeado).
    const isPaid = isPureBsPayment
        ? remainingBs < FINANCIAL_EPSILON.PAYMENT_ZERO
        : remainingUsd < FINANCIAL_EPSILON.PAYMENT_ZERO;

    const PAYMENT_TOLERANCE = 0.01;
    const casheaConfirmReady = !casheaActive || isPaid || totalPaidUsd >= round2(dynamicTotalUsd - casheaAmountUsd) - PAYMENT_TOLERANCE;

    const handleBarChange = useCallback((methodId, value) => {
        let v = value.replace(',', '.');
        if (!/^[0-9.]*$/.test(v)) return;
        const dots = v.match(/\./g);
        if (dots && dots.length > 1) return;
        setBarValues(prev => ({ ...prev, [methodId]: v }));
    }, []);

    const fillBar = useCallback((methodId, currency) => {
        triggerHaptic && triggerHaptic();
        let val;
        if (currency === 'USD') {
            // FIN-016: round2 en vez de Number(remainingUsd.toFixed(2)).
            val = remainingUsd > 0 ? String(round2(remainingUsd)) : null;
        } else if (currency === 'COP') {
            // FIN-016: mulR en vez de (remainingUsd * safeTasaCop).toFixed(2).
            const copVal = safeTasaCop > 0 ? mulR(remainingUsd, safeTasaCop) : 0;
            val = remainingUsd > 0 ? String(round2(copVal)) : null;
        } else {
            val = remainingBs > 0 ? String(round2(remainingBs)) : null;
        }
        if (val) {
            setBarValues(prev => ({ ...prev, [methodId]: val }));
        }
    }, [remainingUsd, remainingBs, triggerHaptic, safeTasaCop]);

    // ── Tip Donated / Cliente deja el cambio + FX19 ───────────────────────────
    const [isTipDonated, setIsTipDonated] = useState(false);
    const [isChangeOwed, setIsChangeOwed] = useState(false);
    const [changeOwedMethod, setChangeOwedMethod] = useState('pago_movil');
    const [changeOwedNote, setChangeOwedNote] = useState('');
    const [isChangeVoucher, setIsChangeVoucher] = useState(false);

    const activeInputMethodsForTip = paymentMethods.filter(m => CurrencyService.safeParse(barValues[m.id]) > 0);
    const tipCurrency = activeInputMethodsForTip.find(m => m.currency === 'USD')?.currency
        || activeInputMethodsForTip.find(m => m.currency === 'BS')?.currency
        || activeInputMethodsForTip.find(m => m.currency === 'COP')?.currency
        || 'USD';

    const toggleTipDonated = useCallback(() => {
        triggerHaptic && triggerHaptic();
        setIsTipDonated(prev => !prev);
        setIsChangeOwed(false);
        setIsChangeVoucher(false);
    }, [triggerHaptic]);

    // ── Procesamiento final de la venta (sin validaciones) ────────────────────
    const _processPayments = useCallback(() => {
        const payments = paymentMethods
            .filter(m => CurrencyService.safeParse(barValues[m.id]) > 0)
            .map(m => {
                const amount = round2(CurrencyService.safeParse(barValues[m.id]));
                return {
                    id: crypto.randomUUID(),
                    methodId: m.id,
                    methodLabel: m.label,
                    currency: m.currency,
                    amountInput: amount,
                    amountInputCurrency: m.currency,
                    amountUsd: m.currency === 'USD' ? amount
                        : m.currency === 'COP' ? (safeTasaCop > 0 ? divR(amount, safeTasaCop) : 0)
                        : (safeRate > 0 ? divR(amount, safeRate) : 0),
                    amountBs: m.currency === 'BS' ? amount
                        : m.currency === 'COP' ? (safeTasaCop > 0 && safeRate > 0 ? mulR(divR(amount, safeTasaCop), safeRate) : 0)
                        : (safeRate > 0 ? mulR(amount, safeRate) : 0),
                };
            });

        // Agregar pago virtual de Cashea si está activo
        if (casheaActive && casheaAmountUsd > 0) {
            payments.push({
                id: crypto.randomUUID(),
                methodId: 'cashea',
                methodLabel: 'Cashea',
                currency: 'USD',
                amountInput: casheaAmountUsd,
                amountInputCurrency: 'USD',
                amountUsd: casheaAmountUsd,
                amountBs: mulR(casheaAmountUsd, safeRate),
                isCashea: true,
                casheaPercent: 100 - casheaPercent,
            });
        }

        const hasCustomUsd = changeUsdGiven !== undefined && changeUsdGiven !== null && changeUsdGiven !== '';
        const hasCustomBs  = changeBsGiven !== undefined && changeBsGiven !== null && changeBsGiven !== '';
        const defaultUsdChange = hasCustomUsd ? round2(CurrencyService.safeParse(changeUsdGiven)) : (isPureBsPayment ? 0 : changeUsd);
        const defaultBsChange  = hasCustomBs  ? round2(CurrencyService.safeParse(changeBsGiven))  : (isPureBsPayment ? changeBs : 0);

        const changeAllocation = calculateChangeAllocation({
            totalChangeUsd: changeUsd,
            totalChangeBs: isPureBsPayment ? changeBs : mulR(changeUsd, safeRate),
            physicalUsd: defaultUsdChange,
            physicalBs: defaultBsChange,
            rate: safeRate,
        });
        const cambioFaltanteCalc = changeAllocation.remainingUsd;

        const hasPhysicalChange = changeAllocation.distributedBs > 0.009;
        const tipAmountUsd = hasPhysicalChange ? cambioFaltanteCalc : changeUsd;
        const tipDonatedObj = (isTipDonated && tipAmountUsd > 0.009) ? {
            // Si ya se entregó una parte, la donación solo representa el
            // faltante. Registrar el total aquí duplicaría el efectivo físico.
            amountUsd: tipAmountUsd,
            amountBs: hasPhysicalChange ? changeAllocation.remainingBs : changeBs,
            currency: tipCurrency,
            partial: hasPhysicalChange,
            physicalGivenUsd: defaultUsdChange,
            physicalGivenBs: defaultBsChange,
        } : null;

        const changeDestinationCurrency = isPureBsPayment ? 'BS' : 'USD';
        const changeOwedObj = (isChangeOwed && cambioFaltanteCalc > 0.009) ? {
            amountUsd: cambioFaltanteCalc,
            amountBs: changeAllocation.remainingBs,
            currency: changeDestinationCurrency,
            method: changeOwedMethod,
            note: changeOwedNote,
            resolvedAt: null,
        } : null;

        const changeVoucherObj = (isChangeVoucher && cambioFaltanteCalc > 0.009) ? {
            amountUsd: cambioFaltanteCalc,
            amountBs: changeAllocation.remainingBs,
            currency: changeDestinationCurrency,
            voucherCode: `VCH-${Date.now()}`,
            issuedAt: new Date().toISOString(),
        } : null;
        
        onConfirmSale(payments, {
            // El efectivo entregado sigue siendo una salida real aunque el
            // remanente se deje como propina/donación.
            changeUsdGiven: Math.min(defaultUsdChange, changeUsd),
            changeBsGiven: Math.min(defaultBsChange, changeBs),
            vueltoParaMonederoCurrency: changeDestinationCurrency,
            tipDonated: tipDonatedObj,
            changeOwed: changeOwedObj,
            changeVoucher: changeVoucherObj,
        }, {
            cartTotalUsd: dynamicTotalUsd,
            cartTotalBs: dynamicTotalBs,
            cartSubtotalUsd: isPureBsPayment && safeRate > 0 ? round2(divR(cartTotalBs, safeRate)) : dynamicTotalUsd,
        });
    }, [barValues, paymentMethods, onConfirmSale, changeUsdGiven, changeBsGiven, changeUsd, changeBs, safeRate, safeTasaCop, casheaActive, casheaAmountUsd, casheaPercent, dynamicTotalUsd, dynamicTotalBs, isPureBsPayment, cartTotalBs, isTipDonated, tipCurrency, isChangeOwed, changeOwedMethod, changeOwedNote, isChangeVoucher]);

    // ── Detección inteligente de errores de entrada ───────────────────────────
    const _detectWarning = useCallback(() => {
        if (dynamicTotalUsd <= 0) return null;

        for (const m of paymentMethods) {
            const val = CurrencyService.safeParse(barValues[m.id]);
            if (val === 0) continue;

            // FIN-016: usar divR en vez de val/safeRate o val/safeTasaCop.
            const valUsd = m.currency === 'USD' ? val
                : m.currency === 'COP' ? (safeTasaCop > 0 ? divR(val, safeTasaCop) : 0)
                : (safeRate > 0 ? divR(val, safeRate) : 0);
            const diff = valUsd - dynamicTotalUsd;

            // Capa 1 — Confusión Bs → USD
            if (m.currency === 'USD' && safeRate > 1) {
                const impliedUsd = safeRate > 0 ? divR(val, safeRate) : 0;
                const ratio = impliedUsd / dynamicTotalUsd;
                if (ratio >= 0.90 && ratio <= 1.10 && val > dynamicTotalUsd * 3) {
                    const expectedBs = round2(mulR(dynamicTotalUsd, safeRate));
                    return {
                        isRound: false,
                    };
                }
            }

            // Capa 1b — Confusión USD → COP (monto muy bajo en COP)
            if (m.currency === 'COP' && safeTasaCop > 100) {
                const expectedCop = mulR(dynamicTotalUsd, safeTasaCop);
                // If user entered a value that looks like USD in COP field (e.g., 50 instead of 200,000)
                if (val < expectedCop * 0.05 && val > 0 && val <= dynamicTotalUsd * 2) {
                    return {
                        type: 'currency_confusion',
                        title: 'Posible error de moneda',
                        lines: [
                            `Ingresaste COP ${val.toLocaleString('es-CO')} pero el total en pesos es ${round2(expectedCop).toLocaleString('es-CO')} COP.`,
                            `¿Ingresaste dólares en el campo de pesos?`,
                        ],
                        isRound: false,
                    };
                }
            }

            // Capa 2 — Umbral proporcional según tamaño de venta
            const threshold = dynamicTotalUsd <= 10  ? { factor: 4,   minDiff: 15 }
                            : dynamicTotalUsd <= 50  ? { factor: 3,   minDiff: 30 }
                            : dynamicTotalUsd <= 200 ? { factor: 2,   minDiff: 50 }
                            :                      { factor: 1.5, minDiff: 100 };

            if (valUsd > dynamicTotalUsd * threshold.factor && diff > threshold.minDiff) {
                const symbol = m.currency === 'USD' ? '$' : m.currency === 'COP' ? 'COP ' : 'Bs ';
                const isRound = val >= 100 && val % 100 === 0;
                return {
                    type: 'high_amount',
                    title: 'Monto inusualmente alto',
                    lines: [
                        `Ingresaste ${symbol}${val.toLocaleString('es-VE', { minimumFractionDigits: 2 })} para una venta de $${round2(dynamicTotalUsd)}.`,
                        `¿El cliente realmente pagó esa cantidad?`,
                    ],
                    isRound,
                };
            }
        }
        return null;
    }, [barValues, paymentMethods, dynamicTotalUsd, safeRate, safeTasaCop]);

    const [isSubmitting, setIsSubmitting] = useState(false);
    const submittingRef = useRef(false);

    const _runProcessPayments = useCallback(async () => {
        if (submittingRef.current) return;
        submittingRef.current = true;
        setIsSubmitting(true);
        try {
            await Promise.resolve(_processPayments());
        } finally {
            submittingRef.current = false;
            setIsSubmitting(false);
        }
    }, [_processPayments]);

    const handleConfirm = useCallback(() => {
        if (submittingRef.current) return;
        triggerHaptic && triggerHaptic();
        const warning = _detectWarning();
        if (warning) {
            pendingConfirmRef.current = _runProcessPayments;
            setPaymentWarning(warning);
            return;
        }
        _runProcessPayments();
    }, [_detectWarning, _runProcessPayments, triggerHaptic]);

    const confirmWarning = useCallback(() => {
        setPaymentWarning(null);
        pendingConfirmRef.current?.();
        pendingConfirmRef.current = null;
    }, []);

    const dismissWarning = useCallback(() => {
        setPaymentWarning(null);
        pendingConfirmRef.current = null;
    }, []);

    return {
        barValues,
        totalPaidUsd,
        remainingUsd,
        remainingBs,
        changeUsd,
        changeBs,
        isPaid,
        changeUsdGiven,
        changeBsGiven,
        setChangeUsdGiven,
        setChangeBsGiven,
        isTipDonated,
        toggleTipDonated,
        tipCurrency,
        isChangeOwed, setIsChangeOwed,
        changeOwedMethod, setChangeOwedMethod,
        changeOwedNote, setChangeOwedNote,
        isChangeVoucher, setIsChangeVoucher,
        handleBarChange,
        fillBar,
        handleConfirm,
        isSubmitting,
        paymentWarning,
        confirmWarning,
        dismissWarning,
        safeRate,
        safeTasaCop,
        // FIN-009 / FIN-033: exponer errores de tasa para que la UI bloquee el cobro.
        rateError,
        copRateError,
        // Cashea outputs
        casheaActive,
        setCasheaActive,
        casheaPercent,
        setCasheaPercent,
        casheaAmountUsd,
        casheaConfirmReady,
        casheaEnabled,
        casheaMinAmount,
        casheaMeetsMinimum,
        dynamicTotalUsd,
        dynamicTotalBs,
    };
}
