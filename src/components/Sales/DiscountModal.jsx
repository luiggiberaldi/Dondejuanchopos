import React, { useState, useEffect, useRef, useMemo } from 'react';
import { X, Percent, DollarSign, Calculator, ShieldAlert, Lock, CheckCircle2, Tag } from 'lucide-react';
import { formatCop, formatBs } from '../../utils/calculatorUtils';
import { verifyPin } from '../../utils/crypto';
import { useAuthStore } from '../../hooks/store/useAuthStore';
import {
    DISCOUNT_REASONS,
    evaluateDiscountAuthorization,
    getDiscountReasonLabel,
    loadDiscountPolicy,
} from '../../utils/discountPolicy';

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
    const baseSubtotalUsd = isItemMode ? Number(targetItem.subtotalUsd || 0) : Number(cartSubtotalUsd || 0);
    const baseSubtotalBs = isItemMode ? Number(targetItem.subtotalBs || 0) : Number(cartSubtotalBs || 0);

    const [type, setType] = useState(activeDiscount?.type || 'percentage');
    const [value, setValue] = useState(activeDiscount?.value ? String(activeDiscount.value) : '');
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

    const numValue = parseFloat(value) || 0;

    const authEval = useMemo(() => evaluateDiscountAuthorization({
        policy,
        userRole,
        cart: isItemMode ? [targetItem.item] : cart,
        cartSubtotalUsd,
        targetSubtotalUsd: baseSubtotalUsd,
        targetSubtotalBs: baseSubtotalBs,
        effectiveRate,
        otherSaleDiscountsUsd,
        discountType: type,
        discountValue: numValue,
        shiftUsedUsd,
    }), [
        policy, userRole, isItemMode, targetItem, cart,
        cartSubtotalUsd, baseSubtotalUsd, baseSubtotalBs,
        effectiveRate, otherSaleDiscountsUsd, type, numValue, shiftUsedUsd,
    ]);

    const {
        discountAmountUsd,
        discountAmountBs,
        newTotalUsd,
        newTotalBs,
        requiresAdminPin,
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

        if (discountAmountUsd <= 0 && discountAmountBs <= 0) {
            handleClear();
            return;
        }

        if (policy.requireReason && !isAdmin) {
            if (!reason) {
                setReasonError('Selecciona un motivo para aplicar el descuento.');
                return;
            }
            if (reason === 'otro' && note.trim().length < 3) {
                setReasonError('Escribe una nota corta (mín. 3 caracteres).');
                return;
            }
        }

        let approvedBy = null;
        let authMode = isAdmin ? 'admin_direct' : 'auto_cap';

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

        const effectiveReason = reason || (isAdmin ? 'promo' : 'otro');
        const reasonLabel = getDiscountReasonLabel(effectiveReason, note);

        onApply({
            type,
            value: numValue,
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
            type: 'percentage',
            value: 0,
            reason: null,
            reasonLabel: null,
            note: '',
            appliedBy: null,
            approvedBy: null,
            authMode: null,
        });
    };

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
                            <span className="truncate">{isItemMode ? 'Descuento a este producto' : 'Descuento a toda la venta'}</span>
                        </h3>
                        {isItemMode ? (
                            <p className="text-xs font-bold text-amber-600 dark:text-amber-400 truncate mt-0.5">
                                {targetItem.item.name} ({targetItem.item.qty}x)
                            </p>
                        ) : (
                            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                                Se aplica al total de toda la cesta
                            </p>
                        )}
                        {!isAdmin && (
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                                {policy.enabledForCashier && policy.maxPercentPerSale > 0 && policy.maxUsdPerSale > 0
                                    ? `Límite: máx ${policy.maxPercentPerSale}% / $${policy.maxUsdPerSale.toFixed(2)} · Turno disp: $${remainingShiftUsd.toFixed(2)}`
                                    : 'Requiere autorización con PIN de Administrador'}
                            </p>
                        )}
                    </div>
                    <button onClick={onClose} className="p-2 -mr-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors active:scale-95 shrink-0">
                        <X size={18} />
                    </button>
                </div>

                {/* Body */}
                <form onSubmit={handleSubmit} className="p-4 sm:p-5 flex flex-col gap-4 overflow-y-auto">
                    {/* Toggle Type: % | USD | Bs */}
                    <div className="grid grid-cols-3 bg-slate-100 dark:bg-slate-950 p-1.5 rounded-2xl shadow-inner gap-1">
                        <button
                            type="button"
                            onClick={() => { setType('percentage'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs sm:text-sm font-bold rounded-xl transition-all duration-200 ${type === 'percentage' ? 'bg-white dark:bg-slate-900 shadow-sm text-brand-dark dark:text-brand ring-1 ring-slate-900/5 dark:ring-white/10' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            <Percent size={14} /> Porcentaje
                        </button>
                        <button
                            type="button"
                            onClick={() => { setType('fixed'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`flex items-center justify-center gap-1.5 py-2.5 text-xs sm:text-sm font-bold rounded-xl transition-all duration-200 ${type === 'fixed' ? 'bg-white dark:bg-slate-900 shadow-sm text-emerald-600 dark:text-emerald-400 ring-1 ring-slate-900/5 dark:ring-white/10' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            <DollarSign size={14} /> USD
                        </button>
                        <button
                            type="button"
                            onClick={() => { setType('fixed_bs'); setValue(''); setPinError(''); inputRef.current?.focus(); }}
                            className={`flex items-center justify-center gap-1 py-2.5 text-xs sm:text-sm font-bold rounded-xl transition-all duration-200 ${type === 'fixed_bs' ? 'bg-white dark:bg-slate-900 shadow-sm text-amber-600 dark:text-amber-400 ring-1 ring-slate-900/5 dark:ring-white/10' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                            Bs
                        </button>
                    </div>

                    {/* Input Area */}
                    <div>
                        <div className="relative group">
                            <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none">
                                {type === 'percentage' ? (
                                    <Percent size={20} className="text-slate-400 group-focus-within:text-brand transition-colors" />
                                ) : type === 'fixed_bs' ? (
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
                                    let val = e.target.value;
                                    if (type === 'percentage' && parseFloat(val) > 100) val = '100';
                                    setValue(val);
                                    setPinError('');
                                }}
                                className="w-full bg-white dark:bg-slate-950 border-2 border-slate-200 dark:border-slate-800 rounded-2xl py-3.5 pl-12 pr-4 text-2xl font-black text-slate-800 dark:text-white placeholder:text-slate-300 dark:placeholder:text-slate-700 focus:outline-none focus:ring-4 focus:ring-brand/20 focus:border-brand transition-all text-center"
                                placeholder={type === 'percentage' ? '0%' : type === 'fixed_bs' ? '0,00 Bs' : '0.00'}
                                autoFocus
                            />
                        </div>
                    </div>

                    {/* Motivo rápido */}
                    {(discountAmountUsd > 0 || discountAmountBs > 0) && (
                        <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center justify-between">
                                <span>Motivo del descuento {!isAdmin && policy.requireReason && <span className="text-red-500">*</span>}</span>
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

                    {/* Autorización Admin PIN cuando supera tope o baja del costo */}
                    {(discountAmountUsd > 0 || discountAmountBs > 0) && blockedReason && (
                        <div className={`p-3.5 rounded-2xl border space-y-2.5 ${requiresAdminPin
                            ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
                            : 'bg-orange-50 dark:bg-orange-950/30 border-orange-200 dark:border-orange-800/50'}`}>
                            <div className="flex items-start gap-2 text-xs font-bold text-amber-800 dark:text-amber-300">
                                <ShieldAlert size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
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
                            <span className="text-slate-500 font-medium">{isItemMode ? 'Precio artículo:' : 'Subtotal:'}</span>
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
                            <span className="text-red-500 font-medium tracking-tight">Descuento aplicado:</span>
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
                                {isItemMode ? 'Final artículo:' : 'Total Final:'}
                            </span>
                            <div className="text-right">
                                {copEnabled && copPrimary && tasaCop > 0 ? (
                                    <>
                                        <span className="text-xl font-black text-amber-600 dark:text-amber-400 leading-none block">
                                            {formatCop(newTotalUsd * tasaCop)} COP
                                        </span>
                                        <span className="text-xs font-bold text-slate-400 block">${newTotalUsd.toFixed(2)}</span>
                                    </>
                                ) : (
                                    <>
                                        <span className="text-xl font-black text-emerald-600 dark:text-emerald-400 leading-none block">
                                            ${newTotalUsd.toFixed(2)}
                                        </span>
                                        {copEnabled && tasaCop > 0 && (
                                            <span className="text-[10px] font-bold text-slate-400 block">{formatCop(newTotalUsd * tasaCop)} COP</span>
                                        )}
                                    </>
                                )}
                                <span className="text-xs font-bold text-slate-400">Bs {formatBs(newTotalBs)}</span>
                            </div>
                        </div>
                    </div>

                    {/* Actions — pie fijo en 768px */}
                    <div className="sticky bottom-0 z-10 bg-white dark:bg-slate-900 -mx-4 sm:-mx-5 px-4 sm:px-5 pt-3 pb-1 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-3">
                        <button
                            type="button"
                            onClick={handleClear}
                            className="min-h-[44px] py-3 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold rounded-xl active:scale-95 transition-all outline-none"
                        >
                            Quitar
                        </button>
                        <button
                            type="submit"
                            disabled={verifyingPin}
                            className="min-h-[44px] py-3 bg-brand hover:bg-brand-dark text-white font-bold rounded-xl active:scale-95 transition-all outline-none shadow-lg shadow-primary/30 disabled:opacity-60"
                        >
                            {verifyingPin ? 'Verificando...' : (requiresAdminPin ? 'Autorizar y Aplicar' : 'Aplicar')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
