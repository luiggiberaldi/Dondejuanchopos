/**
 * FinancialEngine.js
 *
 * Centralized, pure-function mathematical engine for POS calculations.
 * ALL financial logic across the app (profits, totals, discounts, breakdowns)
 * MUST route through these functions to guarantee 100% mathematical integrity
 * and shield against UI-side modifications.
 *
 * v2.1 — FIN-FIXES:
 *   - FIN-002: Apertura COP entra al breakdown de efectivo_cop.
 *   - FIN-003: No fallback mágico a tasaCop=1 para ventas legacy (skip + flag).
 *   - FIN-004: VENTA_FIADA usa sale.fiadoUsd y NO hace return; procesa pagos reales.
 *   - FIN-005: Anomalías de vuelto se devuelven en array (no se muta sale).
 *   - FIN-010: buildCartTotals.totalCop usa divR + round2 consistentemente.
 *   - FIN-011: calculateSaleProfit acepta Map<id, product> opcional (4to arg).
 */

import { round2, mulR, divR, subR, sumR } from '../utils/dinero';
import { FINANCIAL_EPSILON } from '../utils/securityConstants';
import { calculatePricing } from '../utils/productProcessor';
import { getChangeLedger, getChangeDisplayParts } from '../utils/changeLedger';

// ── Labels de métodos de pago de fábrica (lookup puro, sin async) ──
// Resuelve el nombre legible de un methodId sin necesitar el módulo async.
const FACTORY_LABELS = {
    efectivo_bs:       'Efectivo Bs',
    pago_movil:        'Pago Móvil',
    punto_venta:       'Punto de Venta',
    efectivo_usd:      'Efectivo $',
    efectivo_cop:      'Efectivo COP',
    transferencia_cop: 'Transferencia COP',
    saldo_favor:       'Saldo a Favor',
    fiado:             'Fiado (Por Cobrar)',
    cashea:            'Cashea (Por Cobrar)',
};

function _resolveMethodLabel(methodId) {
    if (!methodId) return 'Método Desconocido';
    if (FACTORY_LABELS[methodId]) return FACTORY_LABELS[methodId];
    if (methodId.startsWith('custom_')) return 'Método Personalizado';
    // Fallback: snake_case → Title Case
    return methodId.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// FIN-011: Helpers para construir/consultar Map<id, product> (O(1) lookup).
function _buildProductsMap(products) {
    const map = new Map();
    if (!Array.isArray(products)) return map;
    for (const p of products) {
        if (!p) continue;
        if (p.id != null && !map.has(p.id)) map.set(p.id, p);
        if (p.name != null && !map.has(p.name)) map.set(p.name, p);
    }
    return map;
}

function _lookupProduct(map, item) {
    if (!map || !(map instanceof Map) || !item) return null;
    if (item.id != null && map.has(item.id)) return map.get(item.id);
    if (item._originalId != null && map.has(item._originalId)) return map.get(item._originalId);
    if (item.name != null && map.has(item.name)) return map.get(item.name);
    return null;
}

export class FinancialEngine {

    /**
     * Calculates the true net profit of a single sale.
     * Subtracts the global cart discount and evaluates margin per item.
     *
     * @param {Object} sale - The sale object from database
     * @param {number} bcvRate - The active BCV rate for fallback comparisons
     * @param {Array} products - The global product dictionary to resolve unknown costs
     * @param {Map} [productsMap] - Optional pre-built Map<id|name, product> for O(1) lookup (FIN-011).
     *                              If not provided, the array is indexed on every call (O(n) per item).
     * @returns {number} Net Profit in Bs.
     */
    static calculateSaleProfit(sale, bcvRate, products, productsMap) {
        if (!sale || !sale.items || sale.items.length === 0) return 0;

        const saleRate = sale.rate || bcvRate;
        // FIN-011: usar Map si viene, si no construirlo una sola vez por call.
        const pMap = (productsMap instanceof Map)
            ? productsMap
            : _buildProductsMap(products);

        // Sum the profit of each individual item (Revenue - Cost)
        const itemProfits = sale.items.map(item => {
            let costBs = 0;

            if (item.costUsd) {
                costBs = mulR(item.costUsd, saleRate);
            } else if (item.costBs) {
                costBs = round2(item.costBs);
            } else {
                // Fallback: Resolve cost dynamically — O(1) con Map, O(n) sin él.
                const p = _lookupProduct(pMap, item);
                if (p) {
                    costBs = p.costUsd ? mulR(p.costUsd, saleRate) : round2(p.costBs || 0);
                    if (item.id && typeof item.id === 'string' && item.id.endsWith('_unit')) {
                        costBs = divR(costBs, (p.unitsPerPackage || 1));
                    }
                }
            }

            // Revenue = exact subtotalBs saved if available, else price * qty * rate
            const itemRevenueBs = item.subtotalBs != null && item.subtotalBs > 0
                ? round2(item.subtotalBs)
                : mulR(mulR(item.priceUsd, item.qty), saleRate);
            const itemCostBs = mulR(costBs, item.qty);
            return subR(itemRevenueBs, itemCostBs);
        });

        const itemsProfit = sumR(itemProfits);

        // Subtract the global cart discount spread (represented in Bs)
        const discountBs = mulR((sale.discountAmountUsd || 0), saleRate);

        return subR(itemsProfit, discountBs);
    }

    /**
     * Aggregates total profit for an array of sales.
     * FIN-011: builds the products Map once for the whole array (was O(K·N·M), now O(N + K·M)).
     */
    static calculateAggregateProfit(salesArray, bcvRate, products) {
        if (!Array.isArray(salesArray) || salesArray.length === 0) return 0;
        const pMap = _buildProductsMap(products);
        const profits = salesArray.map(sale => this.calculateSaleProfit(sale, bcvRate, products, pMap));
        return sumR(profits);
    }

    /**
     * Integrates opening float (_apertura), change given (_vuelto_*), and gross cash receipts (efectivo_*)
     * into a single unified expected cash amount per currency.
     *
     * @param {Object} breakdown - Breakdown produced by calculatePaymentBreakdown
     * @returns {{ bs: number, usd: number, cop: number }} Expected physical cash in drawer per currency
     */
    static computeExpectedCash(breakdown) {
        if (!breakdown || typeof breakdown !== 'object') return { bs: 0, usd: 0, cop: 0 };

        const aperturaUsd = round2(breakdown['_apertura']?.openingUsd || breakdown['_apertura']?.montoUsd || breakdown['_apertura']?.usd || 0);
        const aperturaBs  = round2(breakdown['_apertura']?.openingBs  || breakdown['_apertura']?.montoBs  || breakdown['_apertura']?.bs  || 0);
        const aperturaCop = round2(breakdown['_apertura']?.openingCop || breakdown['_apertura']?.montoCop || breakdown['_apertura']?.cop || 0);

        let brutoUsd = 0;
        let brutoBs = 0;
        let brutoCop = 0;

        const isDigitalOrCredit = (key, label, isCash) => {
            if (isCash === false) return true;
            if (isCash === true) return false;

            const l = (key + ' ' + (label || '')).toLowerCase();
            return l.includes('zelle') || l.includes('binance') || l.includes('punto') || 
                   l.includes('transfer') || l.includes('trasfer') || l.includes('transf') || 
                   l.includes('banco') || l.includes('banesco') || l.includes('mercantil') || 
                   l.includes('bdv') || l.includes('provincial') || l.includes('venezuela') || 
                   l.includes('tarjeta') || l.includes('debito') || l.includes('credito') ||
                   l.includes('pago_movil') || l.includes('pagomovil') || l.includes('movil') || 
                   l.includes('biopago') || l.includes('fiado') || l.includes('cashea') || 
                   l.includes('saldo_favor') || l.includes('digital') || l.includes('pos');
        };

        Object.keys(breakdown).forEach(k => {
            if (k.startsWith('_')) return;
            const item = breakdown[k];
            if (!item || typeof item.total !== 'number') return;
            if (isDigitalOrCredit(k, item.label, item.isCash)) return;

            const curr = (item.currency || '').toUpperCase();
            const keyLower = k.toLowerCase();

            if (curr === 'USD' || keyLower.includes('usd') || keyLower.includes('dolar') || keyLower.includes('divisa')) {
                brutoUsd = round2(brutoUsd + item.total);
            } else if (curr === 'COP' || keyLower.includes('cop') || keyLower.includes('peso')) {
                brutoCop = round2(brutoCop + item.total);
            } else {
                brutoBs = round2(brutoBs + item.total);
            }
        });

        const vueltoUsd = round2(breakdown['_vuelto_usd']?.total || 0);
        const vueltoBs  = round2(breakdown['_vuelto_bs']?.total || 0);
        const vueltoCop = round2(breakdown['_vuelto_cop']?.total || 0);

        return {
            usd: round2(aperturaUsd + brutoUsd - vueltoUsd),
            bs:  round2(aperturaBs + brutoBs - vueltoBs),
            cop: round2(aperturaCop + brutoCop - vueltoCop)
        };
    }

    static calculateDrawerTotalUsdAndBs(breakdown) {
        return this.computeExpectedCash(breakdown);
    }

    /**
     * Calculates the breakdown of payments received across multiple sales,
     * deducting the change returned (`changeUsd` or `changeBs`) to find the True Net Receipts.
     *
     * @param {Array} salesArray - Array of sales to aggregate
     * @param {{ withAnomalies?: boolean }} [opts] - If true, returns { breakdown, anomalies } (FIN-005).
     * @returns {Object|{ breakdown: Object, anomalies: Array }}
     */
    static calculatePaymentBreakdown(salesArray, opts = {}) {
        const breakdown = {};
        // FIN-005: Collect anomalies in a side array instead of mutating sale objects.
        const anomalies = [];
        const addChangeDisplayAmounts = (bucket, part) => {
            for (const displayPart of getChangeDisplayParts(part)) {
                const key = displayPart.currency === 'USD'
                    ? 'displayUsd'
                    : displayPart.currency === 'BS'
                        ? 'displayBs'
                        : 'displayCop';
                bucket[key] = round2((bucket[key] || 0) + displayPart.amount);
            }
        };

        salesArray.forEach(sale => {
            // ── APERTURA DE CAJA: store opening float in _apertura metadata bucket (not as revenue or payment method) ──
            if (sale.tipo === 'APERTURA_CAJA') {
                const hasFloat = (Number(sale.openingBs) || 0) > 0 || (Number(sale.openingUsd) || 0) > 0 || (Number(sale.openingCop) || 0) > 0;
                const currentHasFloat = breakdown['_apertura'] && (
                    (Number(breakdown['_apertura'].openingBs) || 0) > 0 ||
                    (Number(breakdown['_apertura'].openingUsd) || 0) > 0 ||
                    (Number(breakdown['_apertura'].openingCop) || 0) > 0
                );

                if (!breakdown['_apertura'] || (!currentHasFloat && hasFloat)) {
                    breakdown['_apertura'] = {
                        openingBs: round2(sale.openingBs || 0),
                        openingUsd: round2(sale.openingUsd || 0),
                        openingCop: round2(sale.openingCop || 0),
                        isApertura: true,
                        id: sale.id
                    };
                }
                return; // Do NOT count opening float as sales revenue or payment method receipts, and do not duplicate if multiple aperturas exist
            }

            // ── GASTO_INTERNO: egreso de caja chica (o autoconsumo inofensivo para la caja) ──
            if (sale.tipo === 'GASTO_INTERNO') {
                if (!sale.afectaCaja) return; // Autoconsumo: no afecta arqueo de caja física

                if (sale.payments && sale.payments.length > 0) {
                    sale.payments.forEach(p => {
                        if (!breakdown[p.methodId]) {
                            const resolvedLabel = (p.methodLabel && p.methodLabel !== p.methodId)
                                ? p.methodLabel
                                : _resolveMethodLabel(p.methodId);
                            breakdown[p.methodId] = {
                                total: 0,
                                currency: p.currency || 'BS',
                                label: resolvedLabel,
                                isCash: typeof p.isCash === 'boolean'
                                    ? p.isCash
                                    : (p.methodId?.startsWith('efectivo_') || p.methodId === 'efectivo' || p.methodId === 'dolares')
                            };
                        }
                        let val = 0;
                        if (p.currency === 'USD') val = p.amountUsd;
                        else if (p.currency === 'BS') val = p.amountBs;
                        else if (p.currency === 'COP') val = p.amountCop || p.amountBs;

                        const valToDeduct = val < 0 ? val : -Math.abs(val);
                        breakdown[p.methodId].total = round2(breakdown[p.methodId].total + round2(valToDeduct));
                    });
                } else {
                    const method = sale.paymentMethod || 'efectivo_bs';
                    let currency = 'BS';
                    let valToDeduct = -Math.abs(sale.totalBs || 0);

                    if (method.includes('usd') || method.includes('zelle') || method.includes('binance')) {
                        currency = 'USD';
                        valToDeduct = -Math.abs(sale.totalUsd || 0);
                    } else if (method.includes('cop')) {
                        currency = 'COP';
                        valToDeduct = -Math.abs(sale.totalCop || 0);
                    }

                    if (!breakdown[method]) {
                        const isCashVal = method.startsWith('efectivo_') || method === 'efectivo' || method === 'dolares';
                        breakdown[method] = { total: 0, currency: currency, label: _resolveMethodLabel(method), isCash: isCashVal };
                    }
                    breakdown[method].total = round2(breakdown[method].total + round2(valToDeduct));
                }
                return;
            }

            // Fiado sales: bucket "fiado" tracks the *outstanding debt* generated (fiadoUsd),
            // NOT the total sale (which may have partial real payments).
            // FIN-004: usar sale.fiadoUsd || sale.totalUsd para ventas legacy sin fiadoUsd.
            if (sale.tipo === 'VENTA_FIADA') {
                if (!breakdown['fiado']) {
                    breakdown['fiado'] = { total: 0, currency: 'FIADO', label: 'Fiado (Por Cobrar)' };
                }
                const fiadoAmount = round2(sale.fiadoUsd != null ? sale.fiadoUsd : (sale.totalUsd || 0));
                breakdown['fiado'].total = round2(breakdown['fiado'].total + fiadoAmount);
            }

            // Cashea sales: bucket "cashea" tracks the cashea financed amount
            if (sale.tipo === 'VENTA_CASHEA' || (sale.casheaUsd && sale.casheaUsd > 0)) {
                if (!breakdown['cashea']) {
                    breakdown['cashea'] = { total: 0, currency: 'FIADO', label: 'Cashea (Por Cobrar)' };
                }
                const casheaAmount = round2(sale.casheaUsd || 0);
                if (casheaAmount > 0) {
                    breakdown['cashea'].total = round2(breakdown['cashea'].total + casheaAmount);
                }
            }

            // Debt collection reduces the outstanding fiado balance for the period (using USD to prevent exchange rate drift)
            if (sale.tipo === 'COBRO_DEUDA') {
                if (!breakdown['fiado']) {
                    breakdown['fiado'] = { total: 0, currency: 'FIADO', label: 'Fiado (Por Cobrar)' };
                }
                breakdown['fiado'].total = round2(breakdown['fiado'].total - round2(sale.totalUsd || 0));
                // Continue execution below to register the actual cash/transfer received
            }

            if (!sale.payments || sale.payments.length === 0) {
                // Si la venta es VENTA_FIADA o VENTA_CASHEA y NO tiene payments (es decir, fue 100% fiada o a crédito),
                // NO se debe sumar sale.totalBs al bucket de efectivo_bs u otros métodos legacy.
                if (sale.tipo === 'VENTA_FIADA' || sale.tipo === 'VENTA_CASHEA') {
                    const fiadoAmount = round2(sale.fiadoUsd != null ? sale.fiadoUsd : (sale.casheaUsd != null ? sale.casheaUsd : (sale.totalUsd || 0)));
                    const remainingUpfrontUsd = round2(subR(sale.totalUsd || 0, fiadoAmount));
                    if (remainingUpfrontUsd <= 0.009) {
                        return; // 100% a crédito/fiado, no hay pago al contado que sumar
                    }
                }

                // V1 Legacy Sales & Cobro Deudas
                const method = sale.paymentMethod || 'efectivo_bs';
                let currency = 'BS';
                let valueToSum = round2(sale.totalBs || 0);

                if (method.includes('usd') || method.includes('zelle') || method.includes('binance')) {
                    currency = 'USD';
                    valueToSum = round2(sale.totalUsd || 0);
                } else if (method.includes('cop')) {
                    currency = 'COP';
                    valueToSum = round2(sale.totalCop || 0);
                }

                if (!breakdown[method]) {
                    const isCashVal = method.startsWith('efectivo_') || method === 'efectivo' || method === 'dolares';
                    breakdown[method] = { total: 0, currency: currency, label: _resolveMethodLabel(method), isCash: isCashVal };
                }
                breakdown[method].total = round2(breakdown[method].total + valueToSum);
            } else {
                // Aggregate incoming payments (V2 sales)
                sale.payments.forEach(p => {
                    if (p.methodId === 'fiado' || p.methodId === 'cashea') return;

                    if (!breakdown[p.methodId]) {
                        const resolvedLabel = (p.methodLabel && p.methodLabel !== p.methodId)
                            ? p.methodLabel
                            : _resolveMethodLabel(p.methodId);

                        breakdown[p.methodId] = {
                            total: 0,
                            currency: p.currency || 'BS',
                            label: resolvedLabel,
                            isCash: typeof p.isCash === 'boolean'
                                ? p.isCash
                                : (p.methodId?.startsWith('efectivo_') || p.methodId === 'efectivo' || p.methodId === 'dolares')
                        };
                    }

                    const saleRate = sale.rate || (sale.payments?.[0]?.amountUsd ? divR(sale.payments?.[0]?.amountBs, sale.payments?.[0]?.amountUsd) : 1) || 1;
                    const amountUsd = p.amountUsd !== undefined
                        ? round2(p.amountUsd)
                        : (p.currency === 'USD' ? round2(p.amount) : divR(p.amount, saleRate));
                    const amountBs = p.amountBs !== undefined
                        ? round2(p.amountBs)
                        : (p.currency === 'BS' ? round2(p.amount) : mulR(p.amount, saleRate));

                    if (p.currency === 'USD') {
                        breakdown[p.methodId].total = round2(breakdown[p.methodId].total + amountUsd);
                    } else if (p.currency === 'COP') {
                        // FIN-003: Ventas legacy sin tasaCop → fallback a `1` subestimaba COP por ~4000x.
                        // Si no hay tasaCop, NO sumamos al bucket COP (mejor ausente que mal).
                        // Registramos la anomalía para auditoría.
                        if (!sale.tasaCop || sale.tasaCop <= 0) {
                            anomalies.push({
                                saleId: sale.id,
                                type: 'TASA_COP_MISSING',
                                message: `Venta ${sale.id || '(sin id)'} con pago COP pero sin tasaCop; COP no contabilizado.`,
                                severity: 'warning'
                            });
                            // Sumamos al bucket en USD para que el pago NO desaparezca del flujo.
                            breakdown[p.methodId].total = round2(breakdown[p.methodId].total + amountUsd);
                        } else {
                            const copAmount = mulR(amountUsd, sale.tasaCop);
                            breakdown[p.methodId].total = round2(breakdown[p.methodId].total + copAmount);
                        }
                    } else {
                        breakdown[p.methodId].total = round2(breakdown[p.methodId].total + amountBs);
                    }
                });
            }

            // Deduct only the physical change from cash. The canonical ledger
            // collapses legacy USD+Bs aliases that represent the same delivery;
            // digital destinations are reported separately and never reduce the drawer.
            const inferredRatePayment = sale.payments?.find(payment => Number(payment.amountUsd) > 0 && Number(payment.amountBs) > 0);
            const saleChangeRate = sale.rate
                || (inferredRatePayment ? divR(inferredRatePayment.amountBs, inferredRatePayment.amountUsd) : 0);
            const saleChangeLedger = getChangeLedger(sale, saleChangeRate);
            let safeChangeUsd = round2(saleChangeLedger.delivered.usd || 0);
            let safeChangeBs  = round2(saleChangeLedger.delivered.bs || 0);
            const safeChangeCop = round2(saleChangeLedger.delivered.cop || 0);

            // GR-7b: COP guardrail
            const copEnabledInSale = sale.copEnabled === true;
            const hasCopPayment = (sale.payments || []).some(p => p.currency === 'COP' || (p.methodId && p.methodId.includes('cop')));
            const hasCopChange = safeChangeCop > 0 || (sale.changeCop > 0);
            if (!copEnabledInSale && (hasCopPayment || hasCopChange)) {
                anomalies.push({
                    saleId: sale.id,
                    type: 'UNSUPPORTED_COP_PAYMENT',
                    severity: 'warning',
                    message: `Anomalía COP en venta ${sale.id || '(sin id)'}: pago/vuelto en COP detectado con copEnabled=false`
                });
            }

            // ── ANOMALY DETECTION (FIN-005): collect into array, no mutation of sale ──
            const saleRateForAnomaly = sale.rate
                || (sale.payments?.[0]?.amountBs && sale.payments?.[0]?.amountUsd
                    ? divR(sale.payments[0].amountBs, sale.payments[0].amountUsd)
                    : 1);
            const saleTotalUsd = round2(sale.totalUsd || 0);
            const saleTotalBs = round2(sale.totalBs || 0);
            // FIN-005: Umbrales centralizados en securityConstants.
            const isChangeAnomalousUsd =
                safeChangeUsd > FINANCIAL_EPSILON.CHANGE_ANOMALY_MIN_USD
                && safeChangeUsd > mulR(saleTotalUsd, FINANCIAL_EPSILON.CHANGE_ANOMALY_MULTIPLIER);
            const isChangeAnomalousBs =
                safeChangeBs > mulR(FINANCIAL_EPSILON.CHANGE_ANOMALY_MIN_BS_FACTOR, saleRateForAnomaly)
                && safeChangeBs > mulR(saleTotalBs, FINANCIAL_EPSILON.CHANGE_ANOMALY_MULTIPLIER);

            if (isChangeAnomalousUsd || isChangeAnomalousBs) {
                anomalies.push({
                    saleId: sale.id,
                    type: 'CHANGE_ANOMALY',
                    severity: 'warning',
                    changeUsd: safeChangeUsd,
                    changeBs: safeChangeBs,
                    totalUsd: saleTotalUsd,
                    totalBs: saleTotalBs,
                    message: `Anomalía de vuelto en venta ${sale.id || '(sin id)'}: changeUsd=${safeChangeUsd}, changeBs=${safeChangeBs}, totalUsd=${saleTotalUsd}`
                });
            }

            // If the sale was completely free/zero, any outgoing change is a glitch
            if (saleTotalUsd === 0 && saleTotalBs === 0) {
                safeChangeUsd = 0;
                safeChangeBs = 0;
            }

            if (safeChangeUsd > 0) {
                if (!breakdown['_vuelto_usd']) breakdown['_vuelto_usd'] = { total: 0, currency: 'USD', label: 'Vuelto En $ Entregado', isChange: true };
                breakdown['_vuelto_usd'].total = round2(breakdown['_vuelto_usd'].total + safeChangeUsd);
            }
            if (safeChangeBs > 0) {
                if (!breakdown['_vuelto_bs']) breakdown['_vuelto_bs'] = { total: 0, currency: 'BS', label: 'Vuelto En Bs Entregado', isChange: true };
                breakdown['_vuelto_bs'].total = round2(breakdown['_vuelto_bs'].total + safeChangeBs);
            }
            if (safeChangeCop > 0) {
                if (!breakdown['_vuelto_cop']) breakdown['_vuelto_cop'] = { total: 0, currency: 'COP', label: 'Vuelto En COP Entregado', isChange: true };
                breakdown['_vuelto_cop'].total = round2(breakdown['_vuelto_cop'].total + safeChangeCop);
            }

            if (sale.tipDonated) {
                if (!breakdown['_propina_donada']) {
                    breakdown['_propina_donada'] = { totalUsd: 0, totalBs: 0, displayUsd: 0, displayBs: 0, displayCop: 0, label: 'Cambio Dejado en Caja (Propina)', isTip: true };
                }
                if (sale.tipDonated.amountUsd > 0 || sale.tipDonated.amountBs > 0) {
                    breakdown['_propina_donada'].totalUsd = round2((breakdown['_propina_donada'].totalUsd || 0) + round2(sale.tipDonated.amountUsd));
                }
                if (sale.tipDonated.amountBs > 0) {
                    breakdown['_propina_donada'].totalBs = round2((breakdown['_propina_donada'].totalBs || 0) + round2(sale.tipDonated.amountBs));
                }
                addChangeDisplayAmounts(breakdown['_propina_donada'], saleChangeLedger.donated);
            }

            // FX19-S2: Vuelto adeudado externo — NO se descuenta de la gaveta
            if (sale.changeOwed && (sale.changeOwed.amountUsd > 0 || sale.changeOwed.amountBs > 0)) {
                if (!breakdown['_cambio_adeudado']) {
                    breakdown['_cambio_adeudado'] = {
                        totalUsd: 0, totalBs: 0, displayUsd: 0, displayBs: 0, displayCop: 0,
                        label: 'Vuelto Adeudado (Pago Externo)',
                        isChangeOwed: true,
                    };
                }
                breakdown['_cambio_adeudado'].totalUsd = round2(
                    (breakdown['_cambio_adeudado'].totalUsd || 0) + round2(sale.changeOwed.amountUsd)
                );
                breakdown['_cambio_adeudado'].totalBs = round2(
                    (breakdown['_cambio_adeudado'].totalBs || 0) + round2(sale.changeOwed.amountBs || 0)
                );
                addChangeDisplayAmounts(breakdown['_cambio_adeudado'], saleChangeLedger.owed);
            }

            // FX19-S3: Voucher — solo auditoría, no afecta saldo físico
            if (sale.changeVoucher && (sale.changeVoucher.amountUsd > 0 || sale.changeVoucher.amountBs > 0)) {
                if (!breakdown['_cambio_voucher']) {
                    breakdown['_cambio_voucher'] = {
                        totalUsd: 0,
                        totalBs: 0,
                        displayUsd: 0, displayBs: 0, displayCop: 0,
                        label: 'Vuelto con Voucher Emitido',
                        isChangeVoucher: true,
                    };
                }
                breakdown['_cambio_voucher'].totalUsd = round2(
                    (breakdown['_cambio_voucher'].totalUsd || 0) + round2(sale.changeVoucher.amountUsd || 0)
                );
                breakdown['_cambio_voucher'].totalBs = round2(
                    (breakdown['_cambio_voucher'].totalBs || 0) + round2(sale.changeVoucher.amountBs || 0)
                );
                addChangeDisplayAmounts(breakdown['_cambio_voucher'], saleChangeLedger.voucher);
            }
        });

        // Final pass: round all totals strictly and filter out zeroes (preserving metadata buckets starting with _)
        const finalBreakdown = {};
        Object.keys(breakdown).forEach(k => {
            if (k.startsWith('_')) {
                finalBreakdown[k] = { ...breakdown[k] };
                if (typeof breakdown[k].total === 'number') {
                    finalBreakdown[k].total = round2(breakdown[k].total);
                }
                return;
            }
            const roundedTotal = round2(breakdown[k].total);
            if (roundedTotal !== 0) {
                finalBreakdown[k] = { ...breakdown[k], total: roundedTotal };
            }
        });

        if (opts.withAnomalies) {
            return { breakdown: finalBreakdown, anomalies };
        }
        return finalBreakdown;
    }

    /**
     * Generates standard Checkout Cart Totals (Gross -> Discount -> Net -> Bs / COP equivalent)
     * Used exclusively BEFORE persisting a sale.
     *
     * @param {Array} cartItems - Array of live cart items
     * @param {Object} discountData - { type: 'percentage'|'fixed', value: number }
     * @param {number} bcvRate - Exchange rate (global effective rate)
     * @param {number} copRate - USD to COP Exchange rate
     * @param {number} realBcvRate - Real official BCV rate
     * @returns {Object} Complete financial summary for the receipt.
     */
    static buildCartTotals(cartItems, discountData, bcvRate, copRate = 0, realBcvRate = 0, bsRoundingStep = null) {
        // USD: suma directa e independiente de priceUsd (redondear cada línea antes de sumar).
        const lineItemsUsd = cartItems.map(item => mulR(item.priceUsd, item.qty));
        const subtotalUsd = sumR(lineItemsUsd);

        // Bs: usa calculatePricing para respetar bs_fijo, bcv, dual_usd, tasa_dia y alineación canónica
        const pricingErrors = [];
        const lineItemsBs = cartItems.map(item => {
            const { unitPriceBs, pricingError, mode } = calculatePricing(item, bcvRate, realBcvRate, null, bsRoundingStep);
            if (pricingError) {
                pricingErrors.push({
                    itemId: item.id || item._originalId || null,
                    itemName: item.name || 'Producto sin nombre',
                    mode: item._mode || mode || 'unit',
                    code: pricingError,
                });
            }
            return mulR(unitPriceBs, item.qty);
        });
        const subtotalBs = sumR(lineItemsBs);

        // Helper proporcional USD ↔ Bs que respeta el precio real en Bs de cada línea
        // (bs_fijo, dual_usd, bcv o tasa_dia) y soporta %, monto fijo USD y monto fijo Bs.
        const computeDiscountPair = (baseUsd, baseBs, disc, fallbackRate) => {
            if (!disc || !(Number(disc.value) > 0)) {
                return { discountUsd: 0, discountBs: 0 };
            }
            const val = Number(disc.value) || 0;
            if (disc.type === 'percentage') {
                const pct = Math.min(100, Math.max(0, val));
                const discountUsd = pct >= 100 ? baseUsd : Math.min(baseUsd, mulR(baseUsd, pct / 100));
                const discountBs = pct >= 100 ? baseBs : Math.min(baseBs, mulR(baseBs, pct / 100));
                return { discountUsd, discountBs };
            }
            if (disc.type === 'fixed_bs') {
                const discountBs = Math.min(baseBs, round2(Math.max(0, val)));
                let discountUsd = 0;
                if (baseBs > 0 && baseUsd > 0) {
                    discountUsd = discountBs >= baseBs
                        ? baseUsd
                        : Math.min(baseUsd, round2((baseUsd * discountBs) / baseBs));
                } else if (fallbackRate > 0) {
                    discountUsd = divR(discountBs, fallbackRate);
                }
                return { discountUsd, discountBs };
            }
            // Default: 'fixed' (USD)
            const discountUsd = Math.min(baseUsd, round2(Math.max(0, val)));
            let discountBs = 0;
            if (baseUsd > 0 && baseBs > 0) {
                discountBs = discountUsd >= baseUsd
                    ? baseBs
                    : Math.min(baseBs, round2((baseBs * discountUsd) / baseUsd));
            } else {
                discountBs = mulR(discountUsd, fallbackRate || 0);
            }
            return { discountUsd, discountBs };
        };

        // 1) Descuentos por artículo específico (item.discount)
        const itemDiscountBreakdown = cartItems.map((item, idx) => {
            const grossUsd = lineItemsUsd[idx];
            const grossBs = lineItemsBs[idx];
            const itemRate = item.forceBcv ? (realBcvRate || bcvRate) : bcvRate;
            const { discountUsd, discountBs } = computeDiscountPair(grossUsd, grossBs, item.discount, itemRate);
            return {
                grossUsd,
                grossBs,
                discountUsd,
                discountBs,
                netUsd: round2(Math.max(0, subR(grossUsd, discountUsd))),
                netBs: round2(Math.max(0, subR(grossBs, discountBs))),
            };
        });

        const itemDiscountsTotalUsd = sumR(itemDiscountBreakdown.map(d => d.discountUsd));
        const itemDiscountsTotalBs = sumR(itemDiscountBreakdown.map(d => d.discountBs));
        const afterItemDiscountsUsd = round2(Math.max(0, subR(subtotalUsd, itemDiscountsTotalUsd)));
        const afterItemDiscountsBs = round2(Math.max(0, subR(subtotalBs, itemDiscountsTotalBs)));

        // 2) Descuento global sobre el remanente del carrito
        const globalDisc = computeDiscountPair(afterItemDiscountsUsd, afterItemDiscountsBs, discountData, bcvRate);

        const discountAmountUsd = Math.min(subtotalUsd, sumR(itemDiscountsTotalUsd, globalDisc.discountUsd));
        const discountAmountBs = Math.min(subtotalBs, sumR(itemDiscountsTotalBs, globalDisc.discountBs));

        const totalUsd = round2(Math.max(0, subR(subtotalUsd, discountAmountUsd)));
        const totalBs = round2(Math.max(0, subR(subtotalBs, discountAmountBs)));

        // FIN-010: totalCop unificado — divR para descuento proporcional, round2 consistente.
        const allItemsHaveCop = cartItems.every(i => i.priceCop != null && i.priceCop > 0);
        const totalCop = copRate > 0
            ? (allItemsHaveCop
                ? round2(mulR(
                    sumR(cartItems.map(i => mulR(i.priceCop, i.qty))),
                    subR(1, divR(discountAmountUsd, (subtotalUsd || 1)))
                ))
                : mulR(totalUsd, copRate))
            : 0;

        // ── F7: divergencia entre lo cobrado en Bs y la conversión directa desde USD ──
        // Con redondeo al múltiplo más cercano (política D-2) esta diferencia es de signo
        // variable: `45 → 50` suma, `44 → 40` resta. Hasta ahora no se contabilizaba en
        // ninguna parte, así que era dinero real sin cuenta contable donde caer.
        //
        // OJO con el nombre: NO es sólo redondeo. Incluye también los precios manuales en
        // Bs (`bs_fijo`), que divergen de la tasa a propósito. Se llama por lo que contiene
        // — la divergencia Bs-vs-USD — y no "diferencial de redondeo", que sería engañoso
        // en un carrito con precios manuales. Para el arqueo lo que importa es el
        // ACUMULADO del turno, no el de cada línea.
        const bsVsUsdDiffBs = bcvRate > 0
            ? round2(subR(totalBs, mulR(totalUsd, bcvRate)))
            : 0;

        return {
            subtotalUsd,
            subtotalBs,
            discountAmountUsd,
            discountAmountBs,
            globalDiscountAmountUsd: globalDisc.discountUsd,
            globalDiscountAmountBs: globalDisc.discountBs,
            itemDiscountsTotalUsd,
            itemDiscountsTotalBs,
            itemDiscountBreakdown,
            totalUsd,
            totalBs,
            totalCop,
            bsVsUsdDiffBs,
            pricingErrors,
        };
    }
}
