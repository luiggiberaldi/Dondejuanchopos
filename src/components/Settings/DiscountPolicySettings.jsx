import React, { useState, useEffect } from 'react';
import { Percent, ShieldCheck, Bell, Save, Loader2 } from 'lucide-react';
import { SectionCard, Toggle } from '../SettingsShared';
import {
    DISCOUNT_POLICY_STORAGE_KEY,
    loadDiscountPolicy,
    normalizeDiscountPolicy,
} from '../../utils/discountPolicy';
import { publishDiscountPolicyFromPc } from '../../utils/discountPolicySync';

export default function DiscountPolicySettings({
    mode = 'pc', // 'pc' | 'monitor'
    policy: externalPolicy,
    pendingSync = false,
    onSaveMonitorPolicy,
    showToast,
    triggerHaptic,
    primaryDeviceId,
}) {
    const [draft, setDraft] = useState(() => normalizeDiscountPolicy(externalPolicy || loadDiscountPolicy()));
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (externalPolicy) {
            setDraft(normalizeDiscountPolicy(externalPolicy));
        }
    }, [externalPolicy]);

    useEffect(() => {
        if (mode !== 'pc') return;
        const onUpdate = (e) => {
            if (!e?.detail?.key || e.detail.key === DISCOUNT_POLICY_STORAGE_KEY) {
                setDraft(loadDiscountPolicy());
            }
        };
        window.addEventListener('app_storage_update', onUpdate);
        return () => window.removeEventListener('app_storage_update', onUpdate);
    }, [mode]);

    const updateField = (key, value) => {
        setDraft(prev => ({ ...prev, [key]: value }));
    };

    const handleSave = async (e) => {
        e?.preventDefault?.();
        setSaving(true);
        try {
            const normalized = normalizeDiscountPolicy(draft);
            if (mode === 'monitor' && typeof onSaveMonitorPolicy === 'function') {
                await onSaveMonitorPolicy(normalized);
            } else {
                const devId = primaryDeviceId || localStorage.getItem('dj_device_id') || '';
                const res = await publishDiscountPolicyFromPc({
                    primaryDeviceId: devId,
                    policy: normalized,
                    updatedBy: 'ADMIN (PC)',
                });
                setDraft(res.policy);
                if (res.synced) {
                    showToast?.('Reglas de descuento guardadas y sincronizadas con el Monitor', 'success');
                } else {
                    showToast?.('Reglas de descuento guardadas localmente', 'success');
                }
            }
            triggerHaptic?.();
        } catch (err) {
            showToast?.(err?.message || 'Error al guardar reglas de descuento', 'error');
        } finally {
            setSaving(false);
        }
    };

    const content = (
        <form onSubmit={handleSave} className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Exigir aprobación del Supervisor en todos los descuentos</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        El cajero puede aplicar cualquier descuento o cambio de precio sin límite, pero la venta se bloquea al cobrar hasta tu aprobación remota (o PIN de Admin en caja).
                    </p>
                </div>
                <Toggle
                    enabled={draft.requireSupervisorApproval !== false}
                    onChange={() => updateField('requireSupervisorApproval', !(draft.requireSupervisorApproval !== false))}
                />
            </div>

            <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-start gap-2">
                        <ShieldCheck size={16} className="text-emerald-500 mt-0.5 shrink-0" />
                        <div>
                            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Advertir margen bajo costo</p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">Avisar si el descuento deja la venta por debajo del costo</p>
                        </div>
                    </div>
                    <Toggle
                        enabled={draft.blockBelowCost}
                        onChange={() => updateField('blockBelowCost', !draft.blockBelowCost)}
                    />
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-start gap-2 min-w-0">
                        <Bell size={16} className="text-amber-500 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Alerta al teléfono por cada descuento</p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">Avisar al dueño al instante cada vez que se aplique una rebaja</p>
                        </div>
                    </div>
                    <Toggle
                        enabled={draft.notifySupervisorPush}
                        onChange={() => updateField('notifySupervisorPush', !draft.notifySupervisorPush)}
                    />
                </div>
            </div>

            <div className="pt-2 flex items-center justify-between gap-3">
                <div className="text-[10px] font-medium text-slate-400">
                    {pendingSync
                        ? 'Pendiente de aplicarse en caja...'
                        : draft.updatedBy
                            ? `Último cambio: ${draft.updatedBy}`
                            : 'Valores por defecto'}
                </div>
                <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm active:scale-95 transition-colors disabled:opacity-60 cursor-pointer"
                >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    {saving ? 'Guardando...' : (mode === 'monitor' ? 'Enviar a Caja' : 'Guardar Reglas')}
                </button>
            </div>
        </form>
    );

    if (mode === 'monitor') {
        return content;
    }

    return (
        <SectionCard
            icon={Percent}
            title="Descuentos Seguros"
            subtitle="Topes y alertas (Solo Admin)"
            iconColor="text-amber-500"
        >
            {content}
        </SectionCard>
    );
}
