import React, { useState } from 'react';
import { Package, CreditCard, FileText, Coins } from 'lucide-react';
import { SectionCard, Toggle } from '../../SettingsShared';
import PaymentMethodsManager from '../PaymentMethodsManager';
import CasheaIcon from '../../CasheaIcon';
import { useProductContext } from '../../../context/ProductContext';
import { useAuthStore } from '../../../hooks/store/useAuthStore';
import DiscountPolicySettings from '../DiscountPolicySettings';

export default function SettingsTabVentas({
    allowNegativeStock, setAllowNegativeStock,
    allowCajeroEditRate, setAllowCajeroEditRate,
    forceHeartbeat, showToast, triggerHaptic
}) {
    const { bsRoundingStep, setBsRoundingStep } = useProductContext();
    const activeUser = useAuthStore(s => s.usuarioActivo);
    const isAdmin = !activeUser || String(activeUser.rol || '').toUpperCase() === 'ADMIN';
    const [casheaEnabled, setCasheaEnabled] = useState(localStorage.getItem('cashea_enabled') === 'true');
    const [casheaMinAmount, setCasheaMinAmount] = useState(localStorage.getItem('cashea_min_amount') || '0');
    const [receiptCurrency, setReceiptCurrency] = useState(() => localStorage.getItem('receipt_currency_mode') || 'bs');

    return (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* Columna izquierda: Reglas operativas compactas (sin huecos blancos) */}
            <div className={`${isAdmin ? 'xl:col-span-7' : 'xl:col-span-12'} grid grid-cols-1 md:grid-cols-2 gap-4 items-start`}>
                <SectionCard icon={Package} title="Inventario" subtitle="Reglas de ventas" iconColor="text-emerald-500">
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Vender sin existencia</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Permitir ventas aunque el inventario esté en 0</p>
                        </div>
                        <Toggle
                            enabled={allowNegativeStock}
                            ariaLabel="Vender sin existencia"
                            onChange={() => {
                                const newVal = !allowNegativeStock;
                                setAllowNegativeStock(newVal);
                                localStorage.setItem('allow_negative_stock', newVal.toString());
                                forceHeartbeat();
                                showToast(newVal ? 'Se permite vender sin existencia' : 'No se permite vender sin existencia', 'success');
                                triggerHaptic?.();
                            }}
                        />
                    </div>
                </SectionCard>

                <SectionCard icon={CreditCard} title="Permisos Cambiarios" subtitle="Configuración de tasas" iconColor="text-amber-500">
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Cajeros editan tasa</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Permitir a los cajeros modificar la tasa del día</p>
                        </div>
                        <Toggle
                            enabled={allowCajeroEditRate}
                            ariaLabel="Cajeros editan tasa"
                            onChange={() => {
                                const newVal = !allowCajeroEditRate;
                                setAllowCajeroEditRate(newVal);
                                localStorage.setItem('allow_cajero_edit_rate', newVal.toString());
                                forceHeartbeat();
                                showToast(newVal ? 'Los cajeros ahora pueden cambiar la tasa' : 'Acceso restringido: cajeros no pueden cambiar la tasa', 'success');
                                triggerHaptic?.();
                            }}
                        />
                    </div>
                </SectionCard>

                <SectionCard icon={Coins} title="Redondeo en Bolívares" subtitle="Billetes en circulación" iconColor="text-emerald-500">
                    <div className="space-y-4">
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Redondeo en Bs (Tasa Día)</p>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Adaptar precios a billetes circulantes (múltiplos de 10 Bs por defecto)</p>
                            </div>
                            <Toggle
                                enabled={bsRoundingStep > 0}
                                ariaLabel="Redondeo en bolívares"
                                onChange={() => {
                                    const newStep = bsRoundingStep > 0 ? 0 : 10;
                                    setBsRoundingStep(newStep);
                                    forceHeartbeat();
                                    showToast(newStep > 0 ? 'Redondeo a 10 Bs activado' : 'Redondeo en Bs desactivado', 'success');
                                    triggerHaptic?.();
                                }}
                            />
                        </div>

                        {bsRoundingStep > 0 && (
                            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 animate-in fade-in space-y-2">
                                <p className="text-xs font-bold text-slate-700 dark:text-slate-300">Paso de redondeo en Bs:</p>
                                <div className="grid grid-cols-2 gap-1.5">
                                    {[
                                        { id: 1, label: 'Sin centavos (1 Bs)' },
                                        { id: 5, label: 'Múltiplos de 5 Bs' },
                                        { id: 10, label: 'Múltiplos de 10 Bs (Fábrica)' },
                                        { id: 20, label: 'Múltiplos de 20 Bs' },
                                        { id: 50, label: 'Múltiplos de 50 Bs' },
                                    ].map(stepOpt => {
                                        const isSelected = bsRoundingStep === stepOpt.id;
                                        return (
                                            <button
                                                key={stepOpt.id}
                                                type="button"
                                                onClick={() => {
                                                    setBsRoundingStep(stepOpt.id);
                                                    forceHeartbeat();
                                                    showToast(`Redondeo configurado en ${stepOpt.label}`, 'success');
                                                    triggerHaptic?.();
                                                }}
                                                className={`min-h-[40px] py-2 px-2 rounded-xl text-[11px] font-bold transition-colors border cursor-pointer ${
                                                    isSelected
                                                        ? 'bg-emerald-600 text-white border-transparent shadow-sm'
                                                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-emerald-500/40'
                                                }`}
                                            >
                                                {stepOpt.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                </SectionCard>

                <SectionCard icon={CasheaIcon} title="Financiamiento Cashea" subtitle="Configuración de Cashea" iconColor="text-purple-500">
                    <div className="space-y-4">
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Activar Cashea</p>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Habilitar cobros financiados por Cashea en caja</p>
                            </div>
                            <Toggle
                                enabled={casheaEnabled}
                                ariaLabel="Activar Cashea"
                                onChange={() => {
                                    const newVal = !casheaEnabled;
                                    setCasheaEnabled(newVal);
                                    localStorage.setItem('cashea_enabled', newVal.toString());
                                    forceHeartbeat();
                                    showToast(newVal ? 'Módulo Cashea activado' : 'Módulo Cashea desactivado', 'success');
                                    triggerHaptic?.();
                                }}
                            />
                        </div>

                        {casheaEnabled && (
                            <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 animate-in fade-in">
                                <div className="min-w-0">
                                    <p className="text-sm font-bold text-slate-700 dark:text-slate-200">Compra Mínima ($)</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Monto mínimo en dólares para permitir Cashea</p>
                                </div>
                                <input
                                    type="number"
                                    min="0"
                                    step="0.50"
                                    placeholder="0.00"
                                    value={casheaMinAmount}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setCasheaMinAmount(val);
                                        localStorage.setItem('cashea_min_amount', val);
                                        forceHeartbeat();
                                    }}
                                    className="w-24 h-10 shrink-0 text-right font-bold text-sm bg-slate-50/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-slate-700 dark:text-white outline-none focus:ring-2 focus:ring-purple-500/40"
                                />
                            </div>
                        )}
                    </div>
                </SectionCard>

                <SectionCard icon={FileText} title="Ticket de Venta" subtitle="Moneda del comprobante" iconColor="text-blue-500" className="md:col-span-2">
                    <div className="space-y-3">
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            Elige en qué moneda se mostrarán los precios y totales del recibo al imprimir o compartir:
                        </p>
                        <div className="grid grid-cols-3 gap-2 pt-1">
                            {[
                                { id: 'bs', label: 'Bolívares' },
                                { id: 'usd', label: 'Dólares ($)' },
                                { id: 'mixto', label: 'Mixto' }
                            ].map(opt => {
                                const isSelected = receiptCurrency === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => {
                                            setReceiptCurrency(opt.id);
                                            localStorage.setItem('receipt_currency_mode', opt.id);
                                            forceHeartbeat();
                                            showToast(`Recibo configurado en ${opt.label}`, 'success');
                                            triggerHaptic?.();
                                        }}
                                        className={`min-h-[44px] py-2 rounded-xl text-xs font-bold transition-colors border cursor-pointer ${
                                            isSelected
                                                ? 'bg-brand text-white border-transparent shadow-sm'
                                                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-brand/40'
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </SectionCard>
            </div>

            {/* Columna derecha: Descuentos Seguros (alto natural alineado, sin empujar la fila) */}
            {isAdmin && (
                <div className="xl:col-span-5">
                    <DiscountPolicySettings
                        mode="pc"
                        showToast={showToast}
                        triggerHaptic={triggerHaptic}
                    />
                </div>
            )}

            <div className="xl:col-span-12">
                <SectionCard icon={CreditCard} title="Métodos de Pago" subtitle="Configura cómo te pagan" iconColor="text-brand">
                    <PaymentMethodsManager triggerHaptic={triggerHaptic} />
                </SectionCard>
            </div>
        </div>
    );
}
