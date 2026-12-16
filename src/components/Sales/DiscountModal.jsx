import React, { useState, useEffect, useRef, useMemo } from 'react';
import { X, DollarSign, Calculator, ShieldAlert, Lock, CheckCircle2, Tag, ShieldCheck } from 'lucide-react';
import { formatCop, formatBs } from '../../utils/calculatorUtils';
import { verifyPin } from '../../utils/crypto';
import { useAuthStore } from '../../hooks/store/useAuthStore';
import {
    DISCOUNT_REASONS,
    computePriceOverrideDiscount,
    evaluateDiscountAuthorization,
    getDiscountReasonLabel,
    loadDiscountPolicy,
} from '../../utils/discountPolicy';
import { round2, subR } from '../../utils/dinero';

export default function DiscountModal({
    currentDiscount,
    onApply,
    onClose,
    cart = [],
    cartSubtotalUsd,
    cartSubtotalBs = 0,
    targetItem = null, // { item, subtotalUsd, subtotalBs } cuando es descuento por artículo
    otherSaleDiscountsUsd = 0,
    effectiveRate,
    tasaCop,
    copEnabled,
    copPrimary,
    discountPolicy: propPolicy,
    shiftUsedUsd = 0,
    activeUser,
}) {
    const policy = useMemo(() => propPolicy || loadDiscountPolicy(), [propPolicy]);
    const userRole = activeUser?.rol || 'CAJERO';
    const userName = activeUser?.nombre || 'Caja';
    const isAdmin = String(userRole).toUpperCase() === 'ADMIN';

    const isItemMode = Boolean(targetItem?.item);
    const activeDiscount = isItemMode ? targetItem.item.discount : currentDiscount;
    const baseSubtotalUsd = isItemMode ? round2(Number(targetItem.subtotalUsd || 0)) : round2(Number(cartSubtotalUsd || 0));
    const baseSubtotalBs = isItemMode ? round2(Number(targetItem.subtotalBs || 0)) : round2(Number(cartSubtotalBs || 0));

    const isDualPriceItem = Boolean(
        isItemMode && (
            Number(targetItem?.item?.priceBsManual || 0) > 0 ||
            Number(targetItem?.item?.priceBsUsdRef || 0) > 0 ||
            targetItem?.item?.pricingMode === 'bs_fijo' ||
            targetItem?.item?.pricingMode === 'dual_usd' ||
            Number(targetItem?.item?.precioBsFijo || 0) > 0 ||
            targetItem?.item?.tipoPrecio === 'bs_fijo' ||
            targetItem?.item?.tipoPrecio === 'dual_usd' ||
            targetItem?.item?.priceMode === 'bs_fijo' ||
            targetItem?.item?.priceMode === 'dual_usd'
        )
    );

    // Moneda strictly 'usd' | 'bs' (sin %)
    const initialCurrency = activeDiscount?.type === 'fixed_bs' ? 'bs' : 'usd';
    // Tanto en artículo como en venta completa: por defecto "Precio/Total final"
    const initialEntryMode = activeDiscount?.mode === 'subtract' ? 'subtract' : 'price_override';

    const computeInitialInputValue = () => {
        if (!activeDiscount || !(Number(activeDiscount.value) > 0)) return '';
        if (initialEntryMode === 'price_override') {
            if (activeDiscount.targetPrice != null && Number(activeDiscount.targetPrice) >= 0) {
                return String(activeDiscount.targetPrice);
            }
            const base = initialCurrency === 'bs' ? baseSubtotalBs : baseSubtotalUsd;
            const computed = round2(Math.max(0, subR(base, Number(activeDiscount.value) || 0)));
            return String(computed);
        }
        return String(activeDiscount.value);
    };

    const [currency, setCurrency] = useState(initialCurrency);
    const [entryMode, setEntryMode] = useState(initialEntryMode);
    const [value, setValue] = useState(computeInitialInputValue);
    const [reason, setReason] = useState(activeDiscount?.reason || '');
    const [note, setNote] = useState(activeDiscount?.note || '');
    const [adminPin, setAdminPin] = useState('');
    const [pinError, setPinError] = useState('');
    const [verifyingPin, setVerifyingPin] = useState(false);
    const [reasonError, setReasonError] = useState('');
    const inputRef = useRef(null);

    useEffect(() => {
        const id = setTimeout(() => inputRef.current?.focus(), 150);
        return () => clearTimeout(id);
    }, []);

    const hasTypedValue = String(value).trim() !== '';
    const numValue = hasTypedValue ? parseFloat(String(value).replace(',', '.')) : NaN;

    // Si está en modo "Precio/Total final", convertimos a descuento equivalente (fixed / fixed_bs)
    const priceOverrideEval = useMemo(() => {
        if (entryMode !== 'price_override') return null;
        if (!hasTypedValue) {
            return {
                valid: false,
                error: null,
                type: currency === 'bs' ? 'fixed_bs' : 'fixed',
                value: 0,
                discountUsd: 0,
                discountBs: 0,
                finalUsd: baseSubtotalUsd,
                finalBs: baseSubtotalBs,
            };
        }
        return computePriceOverrideDiscount({
            baseUsd: baseSubtotalUsd,
            baseBs: baseSubtotalBs,
            currency,
            newPrice: numValue,
        });
    }, [entryMode, hasTypedValue, currency, baseSubtotalUsd, baseSubtotalBs, numValue]);

    const effectiveDiscountType = currency === 'bs' ? 'fixed_bs' : 'fixed';
    const effectiveDiscountValue = entryMode === 'price_override'
        ? (priceOverrideEval?.valid ? priceOverrideEval.value : 0)
        : (Number.isFinite(numValue) && numValue > 0 ? numValue : 0);

    const authEval = useMemo(() => evaluateDiscountAuthorization({
        policy,
        userRole,
        cart: isItemMode ? [targetItem.item] : cart,
        cartSubtotalUsd,
        targetSubtotalUsd: baseSubtotalUsd,
        targetSubtotalBs: baseSubtotalBs,
        effectiveRate,
        otherSaleDiscountsUsd,
        discountType: effectiveDiscountType,
        discountValue: effectiveDiscountValue,
        shiftUsedUsd,
    }), [
        policy, userRole, isItemMode, targetItem, cart,
        cartSubtotalUsd, baseSubtotalUsd, baseSubtotalBs,
        effectiveRate, otherSaleDiscountsUsd, effectiveDiscountType, effectiveDiscountValue, shiftUsedUsd,
    ]);

    const {
        discountAmountUsd,
        discountAmountBs,
        newTotalUsd,
        newTotalBs,
        requiresAdminPin,
        requiresSupervisorApproval,
        blockedReason,
        remainingShiftUsd,
    } = authEval;

    const verifyAdminPinLocally = async (pinCandidate) => {
        const cleanPin = String(pinCandidate || '').trim();
        if (!cleanPin) return null;
        const usuarios = useAuthStore.getState()?.usuarios || [];
        const admins = usuarios.filter(u => String(u?.rol || '').toUpperCase() === 'ADMIN' && u?.activo !== false);
        for (const admin of admins) {
            if (!admin?.pin) continue;
            try {
                const check = await verifyPin(cleanPin, admin.pin);
                if (check?.valid) return admin;
            } catch {
                // Continue checking other admin accounts
            }
        }
        return null;
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setPinError('');
        setReasonError('');

        if (entryMode === 'price_override' && hasTypedValue && priceOverrideEval?.error) {
            return;
        }

        if (discountAmountUsd <= 0 && discountAmountBs <= 0) {
            handleClear();
            return;
        }

        if (reason === 'otro' && note.trim().length > 0 && note.trim().length < 2) {
            setReasonError('Escribe una nota corta.');
            return;
        }

        let approvedBy = null;
        let authMode = isAdmin
            ? 'admin_direct'
            : (requiresSupervisorApproval ? 'pending_approval' : 'auto_cap');

        if (requiresAdminPin) {
            setVerifyingPin(true);
            try {
                const matchedAdmin = await verifyAdminPinLocally(adminPin);
                if (!matchedAdmin) {
                    setPinError('PIN de Administrador incorrecto.');
                    return;
                }
                approvedBy = matchedAdmin.nombre || 'Administrador';
                authMode = 'admin_pin';
            } finally {
                setVerifyingPin(false);
            }
        }

        const effectiveReason = reason || null;
        const reasonLabel = effectiveReason ? getDiscountReasonLabel(effectiveReason, note) : (note.trim() || 'Sin motivo');

        onApply({
            type: effectiveDiscountType,
            value: effectiveDiscountValue,
            mode: entryMode,
            targetPrice: (entryMode === 'price_override' && Number.isFinite(numValue))
                ? round2(numValue)
                : null,
            reason: effectiveReason,
            reasonLabel,
            note: note.trim(),
            appliedBy: userName,
            approvedBy,
            authMode,
        });
    };

    const handleClear = () => {
        onApply({
            type: 'fixed',
            value: 0,
            mode: null,
            targetPrice: null,
            reason: null,
            reasonLabel: null,
            note: '',
            appliedBy: null,
            approvedBy: null,
            authMode: null,
        });
    };

    const priceError = (entryMode === 'price_override' && hasTypedValue)
        ? priceOverrideEval?.error
        : null;

    return (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200 p-3" onClick={onClose}>
            <div
                className="bg-white dark:bg-slate-900 w-full max-w-md max-h-[92vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-200 border border-slate-100 dark:border-slate-800"
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 shrink-0">
                    <div className="min-w-0 pr-2">
                        <h3 className="font-black text-slate-800 dark:text-white text-base sm:text-lg flex items-center gap-2">
                            {isItemMode ? <Tag size={18} className="text-amber-500 shrink-0" /> : <Calculator size={20} className="text-brand shrink-0" />}
                            <span className="truncate">{isItemMode ? 'Cambiar precio / Descuento' : 'Descuento a toda la venta'}</span>
                        </h3>
                        {isItemMode ? (
                            <p className="text-xs font-bold text-amber-600 dark:text-amber-400 truncate mt-0.5">
                                {targetItem.item.name} ({targetItem.item.qty}x)
                            </p>
                        ) : (
                            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                                Se resta al total de toda la cesta
                            </p>
                        )}
                        {!isAdmin && (
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                                {policy.requireSupervisorApproval
                                    ? 'Requiere aprobación del Supervisor (o PIN Admin) al cobrar'
                                    : (policy.enabledForCashier && policy.maxUsdPerSale > 0
                                        ? `Límite autónomo: $${policy.maxUsdPerSale.toFixed(2)} venta · Turno disp: $${remainingShiftUsd.toFixed(2)}`
                                        : 'Requiere autorización con PIN de Administrador')}
                            </p>
                        )}
                    </div>
                    <button onClick={onClose} className="p-2 -mr-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors active:scale-95 shrink-0">
                        <X size={18} />
                    </button>
                </div>

                {/* Body + Footer fijo para pantallas 768px */}
                <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
                    <div className="p-4 sm:p-5 flex flex-col gap-3.5 overflow-y-auto flex-1 min-h-0">
                    {/* Selector de modo: Precio/Total final vs Restar monto */}
                    <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-950 p-1 rounded-2xl gap-1">
                        <button
                            type="button"
                            onClick={() => { setEntryMode('price_override'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`py-2 text-xs font-black rounded-xl transition-all ${entryMode === 'price_override'
                                ? 'bg-white dark:bg-slate-900 shadow-sm text-brand-dark dark:text-brand ring-1 ring-slate-900/5 dark:ring-white/10'
                                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            {isItemMode ? 'Precio final' : 'Total final'}
                        </button>
                        <button
                            type="button"
                            onClick={() => { setEntryMode('subtract'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`py-2 text-xs font-black rounded-xl transition-all ${entryMode === 'subtract'
                                ? 'bg-white dark:bg-slate-900 shadow-sm text-amber-600 dark:text-amber-400 ring-1 ring-slate-900/5 dark:ring-white/10'
                                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            Restar monto
                        </button>
                    </div>

                    {/* Selector de moneda: SOLO USD ($) | Bs */}
                    <div className="grid grid-cols-2 bg-slate-100 dark:bg-slate-950 p-1.5 rounded-2xl shadow-inner gap-1.5">
                        <button
                            type="button"
                            onClick={() => { setCurrency('usd'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`flex items-center justify-center gap-1.5 py-2.5 text-sm font-black rounded-xl transition-all duration-200 ${currency === 'usd'
                                ? 'bg-white dark:bg-slate-900 shadow-sm text-emerald-600 dark:text-emerald-400 ring-1 ring-slate-900/5 dark:ring-white/10'
                                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            <DollarSign size={15} /> Dólares ($)
                        </button>
                        <button
                            type="button"
                            onClick={() => { setCurrency('bs'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`flex items-center justify-center gap-1.5 py-2.5 text-sm font-black rounded-xl transition-all duration-200 ${currency === 'bs'
                                ? 'bg-white dark:bg-slate-900 shadow-sm text-amber-600 dark:text-amber-400 ring-1 ring-slate-900/5 dark:ring-white/10'
                                : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            Bolívares (Bs)
                        </button>
                    </div>

                    {isDualPriceItem && (
                        <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-800/60 px-3 py-1.5 rounded-xl">
                            Doble precio (${baseSubtotalUsd.toFixed(2)} / {formatBs(baseSubtotalBs)} Bs) — elige la moneda en que acordaste el precio.
                        </p>
                    )}

                    {/* Input Area */}
                    <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center justify-between">
                            <span>
                                {entryMode === 'price_override'
                                    ? `${isItemMode ? 'Nuevo precio final' : 'Nuevo total final'} (${currency === 'bs' ? 'Bs' : '$'})`
                                    : `Monto a descontar (${currency === 'bs' ? 'Bs' : '$'})`}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-400">
                                Actual: {currency === 'bs' ? `${formatBs(baseSubtotalBs)} Bs` : `$${baseSubtotalUsd.toFixed(2)}`}
                            </span>
                        </label>
                        <div className="relative group">
                            <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none">
                                {currency === 'bs' ? (
                                    <span className="text-sm font-black text-slate-400 group-focus-within:text-amber-500 transition-colors">Bs</span>
                                ) : (
                                    <DollarSign size={20} className="text-slate-400 group-focus-within:text-emerald-500 transition-colors" />
                                )}
                            </div>
                            <input
                                ref={inputRef}
                                type="number"
                                inputMode="decimal"
                                step="any"
                                min="0"
                                value={value}
                                onChange={(e) => {
                                    setValue(e.target.value);
                                    setPinError('');
                                }}
                                className="w-full bg-white dark:bg-slate-950 border-2 border-slate-200 dark:border-slate-800 rounded-2xl py-3.5 pl-12 pr-4 text-2xl font-black text-slate-800 dark:text-white placeholder:text-slate-300 dark:placeholder:text-slate-700 focus:outline-none focus:ring-4 focus:ring-brand/20 focus:border-brand transition-all text-center"
                                placeholder={currency === 'bs' ? '0,00 Bs' : '0.00'}
                                autoFocus
                            />
                        </div>
                        {priceError && (
                            <p className="text-xs font-bold text-red-500">{priceError}</p>
                        )}
                    </div>

                    {/* Motivo rápido */}
                    {(discountAmountUsd > 0 || discountAmountBs > 0) && (
                        <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center justify-between">
                                <span>Motivo del descuento <span className="text-slate-400 font-medium">(opcional)</span></span>
                                {reason && <CheckCircle2 size={14} className="text-emerald-500" />}
                            </label>
                            <div className="flex flex-wrap gap-1.5">
                                {DISCOUNT_REASONS.map(r => {
                                    const selected = reason === r.id;
                                    return (
                                        <button
                                            key={r.id}
                                            type="button"
                                            onClick={() => { setReason(r.id); setReasonError(''); }}
                                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all active:scale-95 border ${selected
                                                ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                                                : 'bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-amber-300'}`}
                                        >
                                            {r.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {reason === 'otro' && (
                                <input
                                    type="text"
                                    maxLength={60}
                                    value={note}
                                    onChange={e => { setNote(e.target.value); setReasonError(''); }}
                                    placeholder="Especifica brevemente el motivo..."
                                    className="w-full px-3.5 py-2.5 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                                />
                            )}
                            {reasonError && (
                                <p className="text-xs font-bold text-red-500">{reasonError}</p>
                            )}
                        </div>
                    )}

                    {/* Aviso de aprobación al cobrar o PIN Admin */}
                    {(discountAmountUsd > 0 || discountAmountBs > 0) && blockedReason && (
                        <div className={`p-3.5 rounded-2xl border space-y-2.5 ${requiresSupervisorApproval
                            ? 'bg-indigo-50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/60'
                            : requiresAdminPin
                                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
                                : 'bg-orange-50 dark:bg-orange-950/30 border-orange-200 dark:border-orange-800/50'}`}>
                            <div className={`flex items-start gap-2 text-xs font-bold ${requiresSupervisorApproval
                                ? 'text-indigo-800 dark:text-indigo-200'
                                : 'text-amber-800 dark:text-amber-300'}`}>
                                {requiresSupervisorApproval
                                    ? <ShieldCheck size={16} className="shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400" />
                                    : <ShieldAlert size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />}
                                <span>{blockedReason}</span>
                            </div>
                            {requiresAdminPin && (
                                <div className="space-y-1.5">
                                    <div className="relative">
                                        <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-amber-600 dark:text-amber-400" />
                                        <input
                                            type="password"
                                            inputMode="numeric"
                                            value={adminPin}
                                            onChange={e => { setAdminPin(e.target.value); setPinError(''); }}
                                            placeholder="PIN de Administrador"
                                            className="w-full pl-9 pr-3 py-2.5 text-sm font-bold tracking-widest rounded-xl border-2 border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                                        />
                                    </div>
                                    {pinError && <p className="text-xs font-bold text-red-600 dark:text-red-400">{pinError}</p>}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Preview Area */}
                    <div className="bg-slate-50 dark:bg-slate-800/50 p-3.5 rounded-2xl border border-slate-100 dark:border-slate-800 space-y-1.5">
                        <div className="flex justify-between items-center text-xs sm:text-sm">
                            <span className="text-slate-500 font-medium">{isItemMode ? 'Precio original:' : 'Subtotal:'}</span>
                            <div className="text-right">
                                <span className="text-slate-700 dark:text-slate-300 font-bold block">
                                    ${baseSubtotalUsd.toFixed(2)}
                                </span>
                                <span className="text-[11px] font-semibold text-slate-400 block">
                                    {formatBs(baseSubtotalBs)} Bs
                                </span>
                            </div>
                        </div>
                        <div className="flex justify-between items-center text-xs sm:text-sm">
                            <span className="text-red-500 font-medium tracking-tight">Descuento:</span>
                            <div className="text-right">
                                <span className="text-red-500 font-black block">
                                    -${discountAmountUsd.toFixed(2)}
                                </span>
                                <span className="text-[11px] font-bold text-red-400 block">
                                    -{formatBs(discountAmountBs)} Bs
                                </span>
                            </div>
                        </div>
                        <div className="pt-2 mt-1 border-t border-slate-200 dark:border-slate-700 flex justify-between items-end">
                            <span className="text-xs sm:text-sm font-bold text-slate-600 dark:text-slate-400">
                                {isItemMode ? 'Queda en:' : 'Total Final:'}
                            </span>
                            <div className="text-right">
                                {copEnabled && copPrimary && tasaCop > 0 ? (
                                    <span className="text-xl font-black text-amber-500 block leading-none">
                                        {formatCop(newTotalUsd * tasaCop)} COP
                                    </span>
                                ) : (
                                    <>
                                        <span className="text-xl font-black text-slate-800 dark:text-white block leading-none">
                                            ${newTotalUsd.toFixed(2)}
                                        </span>
                                        <span className="text-xs font-bold text-slate-400 mt-0.5 block">
                                            {formatBs(newTotalBs)} Bs
                                        </span>
                                    </>
                                )}
                            </div>
                        </div>
                    </div>

                    </div>

                    {/* Footer fijo con acciones siempre visibles */}
                    <div className="shrink-0 px-4 sm:px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex gap-2.5">
                        {activeDiscount?.value > 0 && (
                            <button
                                type="button"
                                onClick={handleClear}
                                className="min-h-[44px] px-4 py-2.5 rounded-xl font-bold text-sm bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors active:scale-95"
                            >
                                Quitar
                            </button>
                        )}
                        <button
                            type="submit"
                            disabled={verifyingPin || Boolean(priceError)}
                            className="flex-1 min-h-[44px] py-2.5 bg-brand hover:bg-brand-dark disabled:opacity-50 text-white font-black rounded-xl text-sm shadow-lg shadow-brand/25 transition-colors active:scale-95"
                        >
                            {verifyingPin
                                ? 'Verificando PIN...'
                                : requiresAdminPin
                                    ? 'Autorizar y Aplicar'
                                    : (entryMode === 'price_override'
                                        ? (isItemMode ? 'Aplicar Nuevo Precio' : 'Aplicar Nuevo Total')
                                        : 'Aplicar Descuento')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
