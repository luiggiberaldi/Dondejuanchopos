import React from 'react';
import { AlertTriangle, Check, Edit3 } from 'lucide-react';

/**
 * Aviso en vivo de productos duplicados o muy parecidos debajo del campo Nombre.
 * Si `needsConfirmation` es true (el usuario pulsó Guardar), muestra el botón
 * explícito para confirmar la creación de todas formas.
 */
export default function DuplicateProductWarning({
    exact,
    matches = [],
    needsConfirmation = false,
    onConfirmCreate,
    onCancelConfirm,
    onSelectExisting,
}) {
    if (!Array.isArray(matches) || matches.length === 0) return null;

    const isExact = Boolean(exact);
    const boxCls = isExact
        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-100'
        : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100';

    return (
        <div className={`mt-2 rounded-2xl border p-3 text-xs space-y-2 animate-in fade-in duration-150 ${boxCls}`}>
            <div className="flex items-start gap-2">
                <AlertTriangle size={16} className={`shrink-0 mt-0.5 ${isExact ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`} />
                <div className="flex-1 min-w-0">
                    <p className="font-black leading-snug">
                        {isExact
                            ? 'Ya existe un producto con este mismo nombre'
                            : 'Encontramos productos muy parecidos en tu catálogo'}
                    </p>
                    <p className="text-[11px] opacity-80 leading-snug mt-0.5">
                        Revisa si es el mismo antes de crear un duplicado.
                    </p>
                </div>
            </div>

            <div className="space-y-1.5">
                {matches.map(({ product, level }) => {
                    const price = Number(product.priceUsd ?? product.priceUsdt ?? 0);
                    const stock = Number(product.stock ?? 0);
                    return (
                        <div
                            key={product.id || product.name}
                            className="flex items-center justify-between gap-2 bg-white/80 dark:bg-slate-900/70 rounded-xl px-2.5 py-1.5 border border-black/5 dark:border-white/10"
                        >
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-slate-800 dark:text-white truncate">
                                        {product.name}
                                    </span>
                                    {level === 'exact' && (
                                        <span className="px-1.5 py-0.5 rounded-md bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-200 text-[9px] font-black uppercase shrink-0">
                                            Exacto
                                        </span>
                                    )}
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                                    ${price.toFixed(2)} · Stock: {stock} u
                                </p>
                            </div>
                            {typeof onSelectExisting === 'function' && (
                                <button
                                    type="button"
                                    onClick={() => onSelectExisting(product)}
                                    className="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-black text-[10px] flex items-center gap-1 shrink-0 hover:opacity-90 active:scale-95 transition-all cursor-pointer"
                                >
                                    <Edit3 size={11} />
                                    Editar
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>

            {needsConfirmation && (
                <div className="pt-2 border-t border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-extrabold text-[11px]">
                        ¿Seguro que deseas crearlo como producto nuevo?
                    </span>
                    <div className="flex items-center gap-1.5 ml-auto">
                        {typeof onCancelConfirm === 'function' && (
                            <button
                                type="button"
                                onClick={onCancelConfirm}
                                className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-bold text-[11px] cursor-pointer"
                            >
                                Revisar
                            </button>
                        )}
                        {typeof onConfirmCreate === 'function' && (
                            <button
                                type="button"
                                onClick={onConfirmCreate}
                                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-[11px] flex items-center gap-1 shadow-sm active:scale-95 transition-all cursor-pointer"
                            >
                                <Check size={12} />
                                Sí, crear igual
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
