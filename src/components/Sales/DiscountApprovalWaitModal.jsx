import React, { useEffect, useRef, useState } from 'react';
import {
    ShieldAlert,
    Clock,
    Lock,
    X,
    CheckCircle2,
    XCircle,
    RefreshCw,
    WifiOff,
    Send,
} from 'lucide-react';
import { supabaseCloud } from '../../config/supabaseCloud';
import { verifyPin } from '../../utils/crypto';
import { useAuthStore } from '../../hooks/store/useAuthStore';
import { formatBs } from '../../utils/calculatorUtils';
import {
    DISCOUNT_APPROVAL_DECISION_ACTION,
    DISCOUNT_APPROVAL_TTL_MS,
    acknowledgeApprovalRows,
    closeDiscountApprovalRequest,
    createDiscountApprovalRequest,
    pollDiscountApprovalDecision,
} from '../../utils/discountApprovalService';

// Deduplicador por huella de carrito para evitar envíos duplicados en React StrictMode o doble toque
const _inFlightApprovalRequests = new Map();

export default function DiscountApprovalWaitModal({
    approvalHash,
    cashierName,
    subtotalUsd,
    subtotalBs,
    totalUsd,
    totalBs,
    discountUsd,
    discountBs,
    reasonLabel,
    note,
    items = [],
    onApproved,
    onCancel,
}) {
    const primaryDeviceId = (() => {
        try {
            return localStorage.getItem('dj_device_id') || '';
        } catch {
            return '';
        }
    })();

    const [status, setStatus] = useState('sending'); // sending | waiting | rejected | expired | offline | error
    const [statusMessage, setStatusMessage] = useState('Enviando solicitud al Supervisor...');
    const [requestId, setRequestId] = useState(null);
    const [requestRowId, setRequestRowId] = useState(null);
    const [expiresAtMs, setExpiresAtMs] = useState(() => Date.now() + DISCOUNT_APPROVAL_TTL_MS);
    const [secondsLeft, setSecondsLeft] = useState(Math.floor(DISCOUNT_APPROVAL_TTL_MS / 1000));

    // Respaldo presencial / offline: PIN de Administrador
    const [showPinForm, setShowPinForm] = useState(false);
    const [adminPin, setAdminPin] = useState('');
    const [pinError, setPinError] = useState('');
    const [verifyingPin, setVerifyingPin] = useState(false);

    const settledRef = useRef(false);
    const requestRowIdRef = useRef(null);
    const requestIdRef = useRef(null);

    const handleDecision = (decision) => {
        if (!decision || settledRef.current) return;
        settledRef.current = true;
        acknowledgeApprovalRows({
            requestRowId: requestRowIdRef.current,
            decisionRowId: decision.rowId || null,
        });

        if (decision.decision === 'approved') {
            onApproved({
                hash: approvalHash,
                approvedBy: decision.decidedBy || 'Supervisor',
                authMode: 'supervisor_remote',
                expiresAt: Date.now() + DISCOUNT_APPROVAL_TTL_MS,
            });
            return;
        }

        setStatus('rejected');
        setStatusMessage(
            decision.rejectReason
                ? `Rechazado por ${decision.decidedBy || 'Supervisor'}: ${decision.rejectReason}`
                : `El descuento fue rechazado por ${decision.decidedBy || 'Supervisor'}.`
        );
    };

    const sendRequest = async ({ forceNew = false } = {}) => {
        settledRef.current = false;
        setStatus('sending');
        setStatusMessage('Enviando solicitud al Supervisor...');

        const dedupKey = `${primaryDeviceId}:${approvalHash}`;
        let promise = !forceNew ? _inFlightApprovalRequests.get(dedupKey) : null;
        if (!promise) {
            promise = createDiscountApprovalRequest({
                primaryDeviceId,
                approvalHash,
                cashierName,
                subtotalUsd,
                subtotalBs,
                totalUsd,
                totalBs,
                discountUsd,
                discountBs,
                reasonLabel,
                note,
                items,
            });
            _inFlightApprovalRequests.set(dedupKey, promise);
            // Liberar entrada del deduplicador tras 4s para permitir reenvíos manuales posteriores
            setTimeout(() => {
                if (_inFlightApprovalRequests.get(dedupKey) === promise) {
                    _inFlightApprovalRequests.delete(dedupKey);
                }
            }, 4000);
        }

        const res = await promise;

        if (!res.ok) {
            if (res.offline) {
                setStatus('offline');
                setStatusMessage(res.error || 'Sin conexión a internet. Usa PIN de Admin en caja.');
                setShowPinForm(true);
            } else {
                setStatus('error');
                setStatusMessage(res.error || 'No se pudo enviar la solicitud al Supervisor.');
                setShowPinForm(true);
            }
            return;
        }

        requestIdRef.current = res.requestId;
        requestRowIdRef.current = res.rowId;
        setRequestId(res.requestId);
        setRequestRowId(res.rowId);
        const expMs = new Date(res.expiresAt).getTime();
        setExpiresAtMs(expMs);
        setSecondsLeft(Math.max(0, Math.ceil((expMs - Date.now()) / 1000)));
        setStatus('waiting');
        setStatusMessage('Esperando respuesta del Supervisor en vivo...');
    };

    // Enviar solicitud al abrir el modal
    useEffect(() => {
        sendRequest();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Contador regresivo mientras espera
    useEffect(() => {
        if (status !== 'waiting') return;
        const interval = setInterval(() => {
            const left = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
            setSecondsLeft(left);
            if (left <= 0 && !settledRef.current) {
                setStatus('expired');
                setStatusMessage('La solicitud expiró (5 min sin respuesta). Puedes reenviar o usar PIN de Admin.');
                closeDiscountApprovalRequest({
                    rowId: requestRowIdRef.current,
                    requestId: requestIdRef.current,
                    reason: 'expired_in_pos',
                });
            }
        }, 1000);
        return () => clearInterval(interval);
    }, [status, expiresAtMs]);

    // Realtime + polling de respaldo cada 2s mientras espera decisión
    useEffect(() => {
        if (status !== 'waiting' || !requestId || !primaryDeviceId || !supabaseCloud) return;

        let active = true;
        const channel = supabaseCloud
            .channel(`discount_approval_${requestId}`)
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'supervisor_commands',
                    filter: `primary_device_id=eq.${primaryDeviceId}`,
                },
                (payload) => {
                    const row = payload?.new;
                    if (!active || !row?.payload) return;
                    if (
                        row.payload.action === DISCOUNT_APPROVAL_DECISION_ACTION &&
                        row.payload.requestId === requestId
                    ) {
                        handleDecision({ rowId: row.id, ...row.payload });
                    }
                }
            )
            .subscribe();

        // Respaldo de polling cada 5s (Realtime entrega en <300ms; reduce egress)
        const pollTimer = setInterval(async () => {
            if (!active || settledRef.current) return;
            const decision = await pollDiscountApprovalDecision({ primaryDeviceId, requestId });
            if (active && decision) {
                handleDecision(decision);
            }
        }, 5000);

        return () => {
            active = false;
            clearInterval(pollTimer);
            supabaseCloud.removeChannel(channel);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, requestId, primaryDeviceId]);

    const handleCancelClick = async () => {
        settledRef.current = true;
        if (requestRowIdRef.current || requestIdRef.current) {
            await closeDiscountApprovalRequest({
                rowId: requestRowIdRef.current,
                requestId: requestIdRef.current,
                reason: 'cancelled_by_cashier',
            });
        }
        onCancel();
    };

    const handlePinSubmit = async (e) => {
        e.preventDefault();
        setPinError('');
        const cleanPin = String(adminPin || '').trim();
        if (!cleanPin) {
            setPinError('Ingresa el PIN de Administrador.');
            return;
        }
        setVerifyingPin(true);
        try {
            const usuarios = useAuthStore.getState()?.usuarios || [];
            const admins = usuarios.filter(u => String(u?.rol || '').toUpperCase() === 'ADMIN' && u?.activo !== false);
            let matchedAdmin = null;
            for (const admin of admins) {
                if (!admin?.pin) continue;
                try {
                    const check = await verifyPin(cleanPin, admin.pin);
                    if (check?.valid) {
                        matchedAdmin = admin;
                        break;
                    }
                } catch {
                    // continue
                }
            }
            if (!matchedAdmin) {
                setPinError('PIN de Administrador incorrecto.');
                return;
            }
            settledRef.current = true;
            if (requestRowIdRef.current || requestIdRef.current) {
                closeDiscountApprovalRequest({
                    rowId: requestRowIdRef.current,
                    requestId: requestIdRef.current,
                    reason: 'pin_approved_local',
                });
            }
            onApproved({
                hash: approvalHash,
                approvedBy: matchedAdmin.nombre || 'Administrador',
                authMode: 'admin_pin',
                expiresAt: Date.now() + DISCOUNT_APPROVAL_TTL_MS,
            });
        } finally {
            setVerifyingPin(false);
        }
    };

    const mins = Math.floor(secondsLeft / 60);
    const secs = String(secondsLeft % 60).padStart(2, '0');

    return (
        <div className="fixed inset-0 z-[220] flex items-center justify-center bg-slate-900/70 backdrop-blur-sm animate-in fade-in duration-200 p-3">
            <div className="bg-white dark:bg-slate-900 w-full max-w-md max-h-[92vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden border border-slate-100 dark:border-slate-800 animate-in zoom-in-95 duration-200">
                {/* Header */}
                <div className={`p-4 sm:p-5 border-b flex items-center justify-between gap-2 shrink-0 ${
                    status === 'rejected'
                        ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/60'
                        : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50'
                }`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                        {status === 'rejected' ? (
                            <XCircle size={22} className="text-red-500 shrink-0" />
                        ) : status === 'offline' ? (
                            <WifiOff size={22} className="text-amber-600 shrink-0" />
                        ) : (
                            <ShieldAlert size={22} className="text-amber-600 dark:text-amber-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                            <h3 className="font-black text-slate-900 dark:text-white text-base leading-tight truncate">
                                {status === 'rejected'
                                    ? 'Descuento rechazado'
                                    : 'Aprobación del Supervisor'}
                            </h3>
                            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">
                                Venta bloqueada hasta recibir autorización
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleCancelClick}
                        className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 bg-white/70 dark:bg-slate-800 rounded-full transition-colors shrink-0"
                        title="Cancelar y volver al carrito"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Body */}
                <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                    {/* Estado en vivo */}
                    <div className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 ${
                        status === 'rejected'
                            ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300'
                            : status === 'waiting'
                                ? 'bg-indigo-50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-200'
                                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200'
                    }`}>
                        <div className="flex items-center gap-2.5 min-w-0">
                            {(status === 'sending' || status === 'waiting') && (
                                <RefreshCw size={18} className="animate-spin shrink-0" />
                            )}
                            <span className="text-xs font-bold leading-snug">{statusMessage}</span>
                        </div>
                        {status === 'waiting' && (
                            <span className="inline-flex items-center gap-1 text-xs font-black px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/60 shrink-0 tabular-nums">
                                <Clock size={12} /> {mins}:{secs}
                            </span>
                        )}
                    </div>

                    {/* Resumen de la venta solicitada */}
                    <div className="bg-slate-50 dark:bg-slate-800/50 rounded-2xl p-3.5 border border-slate-100 dark:border-slate-800 space-y-2">
                        {items.length > 0 && (
                            <div className="space-y-1.5 pb-2 border-b border-slate-200 dark:border-slate-700">
                                {items.map((it, idx) => {
                                    const hasDisc = Boolean(it.hasItemDiscount || Number(it.discountUsd || 0) > 0 || Number(it.discountBs || 0) > 0);
                                    return (
                                        <div key={idx} className="flex items-start justify-between gap-2 text-xs">
                                            <span className="font-bold text-slate-700 dark:text-slate-200 leading-snug">
                                                {it.qty}x {it.name}
                                            </span>
                                            <span className={`font-black shrink-0 text-right ${hasDisc ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}`}>
                                                {hasDisc
                                                    ? `$${Number(it.origUsd || 0).toFixed(2)} → $${Number(it.finalUsd || 0).toFixed(2)}`
                                                    : `$${Number(it.origUsd || 0).toFixed(2)}`}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-slate-500 font-semibold">Descuento total</span>
                            <span className="font-black text-red-500">
                                -${Number(discountUsd || 0).toFixed(2)} / -{formatBs(discountBs || 0)} Bs
                            </span>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                            <span className="font-bold text-slate-700 dark:text-slate-300">Total a cobrar</span>
                            <div className="text-right">
                                <span className="font-black text-slate-900 dark:text-white block leading-none">
                                    ${Number(totalUsd || 0).toFixed(2)}
                                </span>
                                <span className="text-[11px] font-bold text-slate-400">
                                    {formatBs(totalBs || 0)} Bs
                                </span>
                            </div>
                        </div>
                        {reasonLabel && (
                            <div className="pt-1.5 border-t border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                Motivo: <span className="text-slate-700 dark:text-slate-200 font-bold">{reasonLabel}</span>
                            </div>
                        )}
                    </div>

                    {/* Respaldo presencial: Aprobar con PIN de Admin */}
                    {status !== 'rejected' && (
                        <div className="border border-slate-200 dark:border-slate-700 rounded-2xl p-3 space-y-2.5">
                            {!showPinForm ? (
                                <button
                                    type="button"
                                    onClick={() => setShowPinForm(true)}
                                    className="w-full py-2 text-xs font-black text-slate-600 dark:text-slate-300 hover:text-amber-600 dark:hover:text-amber-400 flex items-center justify-center gap-1.5 transition-colors"
                                >
                                    <Lock size={14} /> ¿Admin en el local? Aprobar con PIN aquí
                                </button>
                            ) : (
                                <form onSubmit={handlePinSubmit} className="space-y-2">
                                    <label className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                        <Lock size={13} className="text-amber-500" /> Aprobación presencial (PIN Admin)
                                    </label>
                                    <div className="flex gap-2">
                                        <input
                                            type="password"
                                            inputMode="numeric"
                                            value={adminPin}
                                            onChange={e => { setAdminPin(e.target.value); setPinError(''); }}
                                            placeholder="PIN de Admin"
                                            className="flex-1 px-3 py-2.5 text-sm font-bold tracking-widest rounded-xl border-2 border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                                            autoFocus
                                        />
                                        <button
                                            type="submit"
                                            disabled={verifyingPin}
                                            className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1 transition-colors active:scale-95 shrink-0"
                                        >
                                            <CheckCircle2 size={14} />
                                            {verifyingPin ? '...' : 'Aprobar'}
                                        </button>
                                    </div>
                                    {pinError && <p className="text-xs font-bold text-red-500">{pinError}</p>}
                                </form>
                            )}
                        </div>
                    )}

                    {/* Footer actions */}
                    <div className="flex gap-2">
                        {(status === 'expired' || status === 'error' || status === 'offline') && (
                            <button
                                type="button"
                                onClick={() => sendRequest({ forceNew: true })}
                                className="flex-1 py-3 rounded-xl bg-brand hover:bg-brand-dark text-white text-xs font-black flex items-center justify-center gap-1.5 transition-colors active:scale-95"
                            >
                                <Send size={14} /> Reenviar al Supervisor
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleCancelClick}
                            className="flex-1 py-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition-colors active:scale-95"
                        >
                            {status === 'rejected' ? 'Volver al carrito' : 'Cancelar solicitud'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
