import { useMemo, useCallback } from 'react';
import { FinancialEngine } from '../core/FinancialEngine';
import { sumR, mulR } from '../utils/dinero';
import { getLocalISODate } from '../utils/dateHelpers';
import { getOpenShiftMovements } from '../utils/shiftScope';

/**
 * Hook de métricas del Dashboard.
 *
 * FIN-013: weekData ya NO excluye VENTA_FIADA (criterio unificado con todayTotalUsd).
 * FIN-019: totalDeudas y topProducts usan sumR/mulR en vez de reduce/multiplicación raw.
 */
export function useDashboardMetrics(sales, customers, products, bcvRate) {
    const today = getLocalISODate();

    // Scope del turno activo (independiente del día calendario)
    const shiftScope = useMemo(() => getOpenShiftMovements(sales), [sales]);
    const shiftCashFlow = shiftScope.movements;
    const shiftOrphans = shiftScope.orphans;
    const shiftVoided = shiftScope.voided;
    const shiftApertura = shiftScope.apertura;

    const shiftSales = useMemo(() =>
        shiftCashFlow.filter(s => ['VENTA', 'VENTA_FIADA', 'VENTA_CASHEA'].includes(s.tipo || 'VENTA')), [shiftCashFlow]);
    const shiftTotalBs = useMemo(() => sumR(shiftSales.map(s => s.totalBs || 0)), [shiftSales]);
    const shiftTotalUsd = useMemo(() => sumR(shiftSales.map(s => s.totalUsd || 0)), [shiftSales]);
    const shiftTotalCop = useMemo(() => sumR(shiftSales.map(s => s.totalCop || 0)), [shiftSales]);
    const shiftItemsSold = useMemo(() => shiftSales.reduce((sum, s) => sum + (s.items ? s.items.reduce((is, i) => is + i.qty, 0) : 0), 0), [shiftSales]);

    const shiftProfit = useMemo(() =>
        FinancialEngine.calculateAggregateProfit(shiftSales, bcvRate, products),
        [shiftSales, bcvRate, products]
    );

    const shiftExpenses = useMemo(() => {
        return shiftCashFlow.filter(s => s.tipo === 'PAGO_PROVEEDOR' || (s.tipo === 'GASTO_INTERNO' && s.afectaCaja !== false));
    }, [shiftCashFlow]);
    const shiftExpensesUsd = useMemo(() => sumR(shiftExpenses.map(s => Math.abs(s.totalUsd || 0))), [shiftExpenses]);

    const shiftPaymentBreakdown = useMemo(() => {
        return FinancialEngine.calculatePaymentBreakdown(shiftCashFlow);
    }, [shiftCashFlow]);

    // Índice O(P) para evitar búsquedas O(S × I × P) en métricas de productos más vendidos
    const productIndex = useMemo(() => {
        const byId = new Map();
        const byName = new Map();
        for (let i = 0; i < (products || []).length; i++) {
            const p = products[i];
            if (!p) continue;
            if (p.id != null && !byId.has(p.id)) byId.set(p.id, p);
            if (p.name && !byName.has(p.name)) byName.set(p.name, p);
        }
        return { byId, byName };
    }, [products]);

    const shiftTopProducts = useMemo(() => {
        const productMap = {};
        shiftSales.forEach(s => {
            if (s.items) {
                s.items.forEach(item => {
                    if (!productMap[item.name]) productMap[item.name] = { name: item.name, qty: 0, revenue: 0 };
                    productMap[item.name].qty += item.qty;
                    const prod = productIndex.byId.get(item.id) || productIndex.byName.get(item.name);
                    const effectivePrice = (prod && item.priceUsd > 50 && prod.priceUsdt && Number(prod.priceUsdt) < 20)
                        ? Number(prod.priceUsdt)
                        : item.priceUsd;
                    productMap[item.name].revenue = sumR(productMap[item.name].revenue, mulR(effectivePrice, item.qty));
                });
            }
        });
        return Object.values(productMap).sort((a, b) => b.qty - a.qty).slice(0, 10);
    }, [shiftSales, productIndex]);

    // Memoize sales with pre-calculated local dates to avoid parsing new Date inside nested loops
    const salesWithLocalDate = useMemo(() => {
        return sales.map(s => {
            const localDate = s.timestamp ? getLocalISODate(new Date(s.timestamp)) : today;
            return {
                ...s,
                localDate
            };
        });
    }, [sales, today]);

    // Unificación Shift-First (Turno Activo):
    // Si la caja tiene un turno abierto (con o sin apertura explícita), las métricas
    // principales del Dashboard representan el TURNO ACTIVO real para que NUNCA se resetee
    // a $0.00 al cruzar la medianoche sin que un usuario o supervisor haga el cierre formal.
    const todaySales = shiftSales;
    const todayCashFlow = shiftCashFlow;
    const todayApertura = shiftApertura;
    const todayTotalBs = shiftTotalBs;
    const todayTotalUsd = shiftTotalUsd;
    const todayTotalCop = shiftTotalCop;
    const todayItemsSold = shiftItemsSold;
    const todayExpenses = shiftExpenses;
    const todayExpensesUsd = shiftExpensesUsd;
    const todayProfit = shiftProfit;

    const allShiftSales = useMemo(() => {
        const list = sales || [];
        const apertura = shiftApertura;
        const from = apertura?.timestamp ? new Date(apertura.timestamp).getTime() : null;
        return list.filter(s => {
            if (s.cajaCerrada === true) return false;
            if (!['VENTA', 'VENTA_FIADA', 'VENTA_CASHEA', 'COBRO_DEUDA', 'GASTO_INTERNO', 'PAGO_PROVEEDOR'].includes(s.tipo || 'VENTA')) return false;
            const ts = s.timestamp ? new Date(s.timestamp).getTime() : null;
            if (from !== null && ts !== null && ts < from) return false;
            return true;
        });
    }, [sales, shiftApertura]);

    // Últimas ventas (incluye las ventas ANULADAS del turno para la lista del inicio)
    const getRecentSales = useCallback((selectedChartDate) => {
        if (selectedChartDate) {
            const filteredSales = salesWithLocalDate.filter(s => ['VENTA', 'VENTA_FIADA', 'VENTA_CASHEA', 'COBRO_DEUDA', 'GASTO_INTERNO', 'PAGO_PROVEEDOR'].includes(s.tipo || 'VENTA') && s.localDate === selectedChartDate);
            return [...filteredSales].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        }
        return [...allShiftSales].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    }, [salesWithLocalDate, allShiftSales]);

    // Datos últimos 7 días (para gráfica)
    // FIN-013: unificar criterio — INCLUIR VENTA_FIADA como todayTotalUsd hace.
    // Antes weekData excluía VENTA_FIADA mientras todayTotalUsd la incluía →
    // la suma de la gráfica nunca cuadraba con el total del día.
    const weekData = useMemo(() => Array.from({ length: 7 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - (6 - i));
        const dateStr = getLocalISODate(d);
        const daySales = salesWithLocalDate.filter(s => {
            if (s.status === 'ANULADA') return false;
            if (s.tipo !== 'VENTA' && s.tipo !== 'VENTA_FIADA' && s.tipo !== 'VENTA_CASHEA') return false;
            return s.localDate === dateStr;
        });

        return { date: dateStr, total: sumR(daySales.map(s => s.totalUsd || 0)), count: daySales.length };
    }), [salesWithLocalDate]);

    // Productos bajo stock
    const lowStockProducts = useMemo(() =>
        products.filter(p => (p.stock ?? 0) <= (p.lowStockAlert ?? 5))
            .sort((a, b) => (a.stock ?? 0) - (b.stock ?? 0)).slice(0, 6),
        [products]
    );

    // Deudas pendientes totales
    // FIN-019: usar sumR en vez de reduce raw.
    const totalDeudas = useMemo(() => {
        const deudores = customers.filter(c => (c.deuda || 0) > 0.01 || (c.casheaDeuda || 0) > 0.01);
        const totalUsd = sumR(deudores.map(c => sumR(c.deuda || 0, c.casheaDeuda || 0)));
        return {
            count: deudores.length,
            totalUsd,
            top5: [...deudores].sort((a, b) => {
                const totalA = sumR(a.deuda || 0, a.casheaDeuda || 0);
                const totalB = sumR(b.deuda || 0, b.casheaDeuda || 0);
                return totalB - totalA;
            }).slice(0, 5)
        };
    }, [customers]);

    // Top productos vendidos (todas las ventas netas)
    // FIN-019: usar mulR + round2 en vez de multiplicación raw.
    // FIN-SANE: si item.priceUsd > 50 y el producto real vale < 20, usar priceUsdt del inventario.
    const topProducts = useMemo(() => {
        const productSalesMap = {};
        sales.filter(s => s.tipo !== 'COBRO_DEUDA' && s.tipo !== 'AJUSTE_ENTRADA' && s.tipo !== 'AJUSTE_SALIDA' && s.status !== 'ANULADA').forEach(s => {
            if (s.items) {
                s.items.forEach(item => {
                    if (!productSalesMap[item.name]) productSalesMap[item.name] = { name: item.name, qty: 0, revenue: 0 };
                    productSalesMap[item.name].qty += item.qty;
                    const prod = productIndex.byId.get(item.id) || productIndex.byName.get(item.name);
                    const effectivePrice = (prod && item.priceUsd > 50 && prod.priceUsdt && Number(prod.priceUsdt) < 20)
                        ? Number(prod.priceUsdt)
                        : item.priceUsd;
                    productSalesMap[item.name].revenue = sumR(productSalesMap[item.name].revenue, mulR(effectivePrice, item.qty));
                });
            }
        });
        return Object.values(productSalesMap).sort((a, b) => b.qty - a.qty).slice(0, 5);
    }, [sales, productIndex]);

    // Payment method breakdown (today)
    const paymentBreakdown = useMemo(() => {
        return FinancialEngine.calculatePaymentBreakdown(todayCashFlow);
    }, [todayCashFlow]);

    // Top productos vendidos HOY (para cierre del día)
    // FIN-019: usar mulR + round2 en vez de multiplicación raw.
    // FIN-SANE: si item.priceUsd > 50 y el producto real vale < 20, usar priceUsdt del inventario.
    const todayTopProducts = useMemo(() => {
        const todayProductMap = {};
        todaySales.forEach(s => {
            if (s.items) {
                s.items.forEach(item => {
                    if (!todayProductMap[item.name]) todayProductMap[item.name] = { name: item.name, qty: 0, revenue: 0 };
                    todayProductMap[item.name].qty += item.qty;
                    const prod = productIndex.byId.get(item.id) || productIndex.byName.get(item.name);
                    const effectivePrice = (prod && item.priceUsd > 50 && prod.priceUsdt && Number(prod.priceUsdt) < 20)
                        ? Number(prod.priceUsdt)
                        : item.priceUsd;
                    todayProductMap[item.name].revenue = sumR(todayProductMap[item.name].revenue, mulR(effectivePrice, item.qty));
                });
            }
        });
        return Object.values(todayProductMap).sort((a, b) => b.qty - a.qty).slice(0, 10);
    }, [todaySales, productIndex]);

    return {
        today,
        todaySales,
        todayCashFlow,
        todayApertura,
        todayTotalBs,
        todayTotalUsd,
        todayTotalCop,
        todayItemsSold,
        todayExpenses,
        todayExpensesUsd,
        todayProfit,
        getRecentSales,
        weekData,
        lowStockProducts,
        totalDeudas,
        topProducts,
        paymentBreakdown,
        todayTopProducts,
        // Metricas acotadas por turno (shiftScope)
        shiftScope,
        shiftCashFlow,
        shiftSales,
        shiftTotalBs,
        shiftTotalUsd,
        shiftTotalCop,
        shiftItemsSold,
        shiftExpensesUsd,
        shiftProfit,
        shiftPaymentBreakdown,
        shiftTopProducts,
        shiftOrphans,
        shiftVoided,
        shiftApertura,
    };
}
