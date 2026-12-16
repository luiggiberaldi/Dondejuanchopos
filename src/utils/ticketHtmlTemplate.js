import { formatBs, formatCop, formatUsd } from './calculatorUtils';
// FIN-024: reemplazar `* rate` raw y `.toFixed(2)` con mulR + formatUsd (sin Math.round/toFixed).
import { mulR, divR } from './dinero';
import { getChangeLedger, getChangeDisplayParts } from './changeLedger';

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    const s = String(str);
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Genera el HTML completo para impresión térmica de un ticket de venta.
 */
export function buildTicketHtml(sale, bcvRate, paperConfig, settings) {
    const {
        is80, cssPageSize, cssBodyWidth, cssLogoW,
        fDisclaimer, fTiny, fSmall, fBase, fTitle, fTotalU, fTotalB,
    } = paperConfig;

    const receiptCurrencyMode = localStorage.getItem('receipt_currency_mode') || 'bs';
    const rate = sale.rate || bcvRate || 1;
    const isCop = sale.copEnabled && sale.tasaCop > 0;
    // FIN-024: formatUsd en vez de parseFloat(v).toFixed(2).
    const fmtUsd = (v) => isCop ? `USD ${formatUsd(v)}` : `$${formatUsd(v)}`;
    const saleNum = String(sale.saleNumber || 0).padStart(7, '0');
    const d = new Date(sale.timestamp);
    const fecha = d.toLocaleDateString('es-VE');
    const hora = d.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' });
    const hasFiado = sale.fiadoUsd > 0;
    const changeLedger = getChangeLedger(sale, rate);
    const formatChangeDisplayPart = ({ currency, amount }) => {
        if (currency === 'BS') return 'Bs ' + formatBs(amount);
        if (currency === 'COP') return 'COP ' + formatCop(amount);
        return '$' + formatUsd(amount);
    };
    const formatPhysicalChange = () => getChangeDisplayParts(changeLedger.delivered, { physical: true })
        .map(formatChangeDisplayPart)
        .join(' + ');
    const formatDestinationAmount = (part) => getChangeDisplayParts(part)
        .map(formatChangeDisplayPart)
        .join(' · ') || '$0.00';

    // Generar filas de productos
    const isBsSale = sale.currency === 'BS' || (!sale.currency && (sale.totalUsd === 0 || !sale.totalUsd) && sale.totalBs !== 0);

    const itemsHtml = (sale.items || []).map(item => {
        // FIN-024: formatUsd para qty peso, sin toFixed.
        const qty = item.isWeight ? formatUsd(item.qty) : String(item.qty);
        const unit = item.isWeight ? 'Kg' : 'u';
        const isBsItem = ((!item.priceUsd || item.priceUsd === 0) && item.costBs != null && item.costBs !== 0) || (sale.currency === 'BS' && (!item.priceUsd || item.priceUsd === 0));
        const itemBsVal = (item.costBs != null && item.costBs !== 0) ? item.costBs : ((sale.totalBs || 0) / (item.qty || 1));
        // D2: Si el producto tiene precio Bs manual, usarlo directamente en el ticket
        const hasManual = item.priceBsManual != null && Number(item.priceBsManual) > 0;
        const priceBs = isBsItem ? itemBsVal : (hasManual ? Number(item.priceBsManual) : mulR(item.priceUsd, rate));
        const subBs = isBsItem ? mulR(itemBsVal, item.qty) : (hasManual ? mulR(Number(item.priceBsManual), item.qty) : mulR(mulR(item.priceUsd, item.qty), rate));
        const sub = isBsItem && rate > 0 ? divR(subBs, rate) : mulR(item.priceUsd, item.qty);
        const name = escapeHtml(item.name);

        let totalStr = '';
        let unitPriceStr = '';

        if (isBsItem) {
            totalStr = 'Bs ' + formatBs(subBs);
            unitPriceStr = `Bs ${formatBs(priceBs)}` + (rate > 0 ? ` ($${formatUsd(Math.abs(priceBs / rate))})` : '');
        } else if (receiptCurrencyMode === 'usd') {
            totalStr = fmtUsd(sub);
            unitPriceStr = `$${formatUsd(item.priceUsd)}`;
        } else if (receiptCurrencyMode === 'bs') {
            totalStr = 'Bs ' + formatBs(subBs);
            unitPriceStr = `Bs ${formatBs(priceBs)}`;
        } else {
            totalStr = fmtUsd(sub);
            unitPriceStr = isCop
                ? 'USD ' + formatUsd(item.priceUsd) + ' (' + formatCop(item.priceCop || mulR(item.priceUsd, sale.tasaCop)) + ' COP)'
                : `$${formatUsd(item.priceUsd)}`;
        }

        let modularSubRows = '';
        if (item.isModular && item.modularSelections?.length > 0) {
            modularSubRows = item.modularSelections.map(sel => `
                <tr>
                    <td colspan="2" style="text-align:left;font-size:${fTiny};color:#555;padding:0 0 2px 10px;line-height:1.2;">
                        ▪ ${sel.qty}x ${escapeHtml(sel.productName)}
                    </td>
                </tr>
            `).join('');
        }

        return `
            <tr>
                <td style="font-size:${fBase};padding:3px 4px 1px 0;text-align:left;vertical-align:top;">
                    <div style="font-weight:bold;line-height:1.2;color:#000;">${name}</div>
                    <div style="font-size:${fTiny};color:#000;margin-top:1px;">
                        ${qty} ${unit} x ${unitPriceStr}
                    </div>
                </td>
                <td style="font-size:${fBase};font-weight:bold;padding:3px 0 1px 4px;text-align:right;vertical-align:top;white-space:nowrap;color:#000;">
                    ${totalStr}
                </td>
            </tr>
            ${modularSubRows}`;
    }).join('');

    // Generar filas de pagos
    const paymentsHtml = (sale.payments || []).map(p => {
        const pIsCop = p.currency === 'COP';
        const isBs = !pIsCop && (p.currency ? p.currency !== 'USD' : (p.methodId?.includes('_bs') || p.methodId === 'pago_movil'));
        // FIN-024: mulR en vez de multiplicación raw.
        const val = pIsCop
            ? 'COP ' + (p.amountInput || mulR(p.amountUsd, (sale.tasaCop || 1))).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : isBs
            ? 'Bs ' + formatBs(p.amountBs || mulR(p.amountUsd, rate))
            : fmtUsd(p.amountUsd || 0);
        return `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:65%;word-break:break-word;vertical-align:top;">${escapeHtml(p.methodLabel || 'Pago')}</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:35%;white-space:nowrap;vertical-align:top;">${val}</td>
            </tr>`;
    }).join('');

    const fiadoRate = bcvRate || rate;
    // FIN-024: mulR en vez de multiplicación raw.
    let fiadoHtml = '';
    if (hasFiado) {
        let debtVal = '';
        let debtSub = '';

        if (receiptCurrencyMode === 'usd') {
            debtVal = fmtUsd(sale.fiadoUsd);
        } else if (receiptCurrencyMode === 'bs') {
            debtVal = 'Bs ' + formatBs(mulR(sale.fiadoUsd, fiadoRate));
        } else {
            debtVal = fmtUsd(sale.fiadoUsd);
            debtSub = `<tr><td></td><td style="color:#000;font-size:9px;width:35%;text-align:right;white-space:nowrap;vertical-align:top;">Bs ${formatBs(mulR(sale.fiadoUsd, fiadoRate))} (tasa actual)</td></tr>`;
        }

        fiadoHtml = `
            <div style="margin-top:6px;padding:4px 0;border-top:1px dashed #000;">
                <table style="width:100%"><tr>
                    <td style="color:#000;font-weight:bold;font-size:11px;width:65%;text-align:left;vertical-align:top;">Deuda pendiente:</td>
                    <td style="color:#000;font-weight:bold;font-size:11px;width:35%;text-align:right;white-space:nowrap;vertical-align:top;">${debtVal}</td>
                </tr>${debtSub}</table>
            </div>`;
    }

    // Generar bloque de subtotal y descuento dinámico
    let subtotalBlockHtml = '';
    if (Number(sale.discountAmountUsd || 0) > 0 || Number(sale.discountAmountBs || 0) > 0) {
        let subVal = '';
        let descVal = '';

        if (receiptCurrencyMode === 'usd') {
            subVal = fmtUsd(sale.cartSubtotalUsd || (sale.totalUsd + sale.discountAmountUsd));
            descVal = '-' + fmtUsd(sale.discountAmountUsd);
        } else if (receiptCurrencyMode === 'bs') {
            const exactDiscBs = Number(sale.discountAmountBs || 0) || mulR(sale.discountAmountUsd, rate);
            const exactSubBs = (sale.totalBs || 0) + exactDiscBs;
            subVal = 'Bs ' + formatBs(exactSubBs);
            descVal = '-Bs ' + formatBs(exactDiscBs);
        } else {
            subVal = fmtUsd(sale.cartSubtotalUsd || (sale.totalUsd + sale.discountAmountUsd));
            descVal = '-' + fmtUsd(sale.discountAmountUsd);
        }

        subtotalBlockHtml = `
        <table style="margin-bottom:6px; font-size:${fTiny}; border-bottom: 1px dashed #000; padding-bottom: 4px;">
            <tr>
                <td style="text-align:left; color:#000; font-weight:bold;">SUBTOTAL:</td>
                <td style="text-align:right; color:#000; font-weight:bold;">${subVal}</td>
            </tr>
            <tr>
                <td style="text-align:left; color:#000; font-weight:bold;">${sale.discountType === 'percentage' ? `DESCUENTO (${sale.discountValue}%):` : 'DESCUENTO:'}</td>
                <td style="text-align:right; color:#000; font-weight:bold;">${descVal}</td>
            </tr>
        </table>
        `;
    }

    // Generar bloque total dinámico
    let totalBlockHtml = '';
    if (isBsSale || receiptCurrencyMode === 'bs') {
        totalBlockHtml = `
        <div class="total-usd">Bs ${formatBs(sale.totalBs || 0)}</div>
        ${rate > 0 ? `<div class="total-bs" style="margin-bottom:4px">Ref: $${formatUsd(Math.abs((sale.totalBs || 0) / rate))}</div>` : ''}`;
    } else if (receiptCurrencyMode === 'usd') {
        totalBlockHtml = `<div class="total-usd">${fmtUsd(sale.totalUsd || 0)}</div>`;
    } else {
        totalBlockHtml = `
        <div class="total-usd">${fmtUsd(sale.totalUsd || 0)}</div>
        ${isCop ? `<div class="total-bs" style="font-size:${is80 ? '16px' : '13px'};">COP ${formatCop(sale.totalCop || mulR(sale.totalUsd, sale.tasaCop))}</div>` : ''}
        <div class="total-bs" style="margin-bottom:4px">Bs ${formatBs(sale.totalBs || 0)}</div>`;
    }

    // Generar filas de vuelto físico y destinos digitales. Cada fila representa
    // una sola salida; los equivalentes Bs nunca se vuelven a sumar.
    let changeExtraHtml = '';
    if (changeLedger.delivered.usd > 0.009 || changeLedger.delivered.bs > 0.009 || changeLedger.delivered.cop > 0.009) {
        changeExtraHtml += `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:55%;">Vuelto Entregado:</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:45%;">${escapeHtml(formatPhysicalChange())}</td>
            </tr>`;
    }
    if (changeLedger.wallet.usd > 0.009 || changeLedger.wallet.bs > 0.009) {
        changeExtraHtml += `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:55%;">Abono a cuenta:</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:45%;">${escapeHtml(formatDestinationAmount(changeLedger.wallet))}</td>
            </tr>`;
    }
    if (changeLedger.owed.usd > 0.009 || changeLedger.owed.bs > 0.009) {
        const methodNames = {
            pago_movil: 'Pago Móvil',
            zelle: 'Zelle',
            transferencia: 'Transferencia',
            efectivo_externo: 'Efectivo Externo',
            otro: 'Otro'
        };
        const mName = methodNames[changeLedger.owed.method] || changeLedger.owed.method || 'Por Fuera';
        changeExtraHtml += `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:55%;">Vuelto Fuera (${escapeHtml(mName)}):</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:45%;">${escapeHtml(formatDestinationAmount(changeLedger.owed))}</td>
            </tr>`;
        if (changeLedger.owed.reference) {
            changeExtraHtml += `
            <tr>
                <td colspan="2" style="font-size:9px;color:#666;text-align:left;padding:0 0 2px 10px;">Ref: ${escapeHtml(changeLedger.owed.reference)}</td>
            </tr>`;
        }
    }
    if (changeLedger.voucher.usd > 0.009 || changeLedger.voucher.bs > 0.009) {
        changeExtraHtml += `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:55%;">Voucher (${escapeHtml(changeLedger.voucher.code || 'sin código')}):</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:45%;">${escapeHtml(formatDestinationAmount(changeLedger.voucher))}</td>
            </tr>`;
    }
    if (changeLedger.donated.usd > 0.009 || changeLedger.donated.bs > 0.009) {
        changeExtraHtml += `
            <tr>
                <td style="font-size:11px;padding:2px 4px 2px 0;text-align:left;width:55%;">Vuelto Cedido/Donado:</td>
                <td style="font-size:11px;font-weight:bold;text-align:right;width:45%;">${escapeHtml(formatDestinationAmount(changeLedger.donated))}</td>
            </tr>`;
    }

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>Ticket #${saleNum}</title>
<style>
    @page {
        size: ${cssPageSize};
        margin: 0;
    }
    * { 
        margin: 0; 
        padding: 0; 
        box-sizing: border-box; 
        font-weight: bold !important; 
        color: #000 !important;
    }
    body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-weight: bold;
        width: ${cssBodyWidth};
        max-width: ${cssBodyWidth};
        margin: 0 auto;
        padding: 4mm 2mm;
        color: #000;
        background: #fff;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
    }
    .center { text-align: center; }
    .bold { font-weight: bold; }
    .dash {
        border: none;
        border-top: 1px dashed #000 !important;
        margin: ${is80 ? '8px 0' : '6px 0'};
    }
    .total-usd {
        font-size: ${fTotalU};
        font-weight: 900;
        color: #000;
        text-align: center;
        margin: 4px 0;
    }
    .total-bs {
        font-size: ${fTotalB};
        font-weight: bold;
        text-align: center;
        margin-bottom: 4px;
    }
    table { width: 100%; border-collapse: collapse; }
    @media print {
        body { width: ${cssBodyWidth}; max-width: ${cssBodyWidth}; }
    }
    @media screen {
        body {
            border: 1px solid #ccc;
            margin-top: 10px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.15);
        }
    }
</style>
</head>
<body>
    <div class="center" style="margin-bottom:0;">
        <img src="./logo.png" alt="Logo" style="width:45mm;height:auto;display:block;margin:-5mm auto -9mm auto;position:relative;left:-1mm;" onerror="this.style.display='none'">
    </div>

    <!-- Info del Negocio -->
    <div class="center" style="margin-bottom:6px;line-height:1.2;">
        ${settings.name ? `<div class="bold" style="font-size:${fTitle};text-transform:uppercase;">${escapeHtml(settings.name)}</div>` : ''}
        ${settings.rif ? `<div style="font-size:${fTiny};">RIF: ${escapeHtml(settings.rif)}</div>` : ''}
        ${settings.address ? `<div style="font-size:${fTiny};">${escapeHtml(settings.address)}</div>` : ''}
        ${settings.phone ? `<div style="font-size:${fTiny};">Tel: ${escapeHtml(settings.phone)}</div>` : ''}
        ${settings.instagram ? `<div style="font-size:${fTiny};">Ig: ${escapeHtml(settings.instagram)}</div>` : ''}
    </div>

    <hr class="dash">

    <!-- Info -->
    <div style="font-size:${fSmall};font-weight:bold;margin-bottom:2px;text-align:left;">N: #${saleNum}</div>
    <div style="font-size:${fTiny};color:#000;margin-bottom:4px;text-align:left;">Fecha: ${fecha} ${hora}</div>
    <div style="font-size:${fSmall};margin:3px 0 2px;">
        <span style="font-weight:bold;">Cliente:</span> ${escapeHtml(sale.customerName || 'Consumidor Final')}
    </div>
    ${sale.customerDocument ? `<div style="font-size:${fTiny};color:#000;">C.I/RIF: ${escapeHtml(sale.customerDocument)}</div>` : ''}

    <hr class="dash">

    <!-- Productos Header -->
    <table style="margin-bottom:4px;width:100%;">
        <tr style="font-size:${fTiny};color:#555;font-weight:bold;">
            <td style="text-align:left;width:70%;">CONCEPTO</td>
            <td style="text-align:right;width:30%;">TOTAL</td>
        </tr>
    </table>

    <!-- Productos -->
    <table style="width:100%;">${itemsHtml}</table>

    <!-- Total -->
    <div style="margin:8px 0;">
        ${subtotalBlockHtml}
        <div class="center bold" style="font-size:${fSmall};color:#000;margin-bottom:4px;">TOTAL</div>
        ${totalBlockHtml}
    </div>

    <hr class="dash">

    <!-- Pagos -->
    ${(sale.payments && sale.payments.length > 0) || hasFiado || changeExtraHtml ? `
    <div style="margin:4px 0;">
        <div style="font-size:${fTiny};color:#000;font-weight:bold;margin-bottom:4px;">PAGOS Y VUELTOS</div>
        <table>${paymentsHtml}${changeExtraHtml}</table>
        ${fiadoHtml}
    </div>
    <hr class="dash">
    ` : ''}

    <!-- Pie -->
    <div class="center bold" style="font-size:${fBase};margin:8px 0 4px;">Gracias por tu compra!</div>
    <div class="center" style="font-size:${fDisclaimer};color:#888;margin-top:4px;line-height:1.4;">Este documento no constituye factura fiscal.<br>Comprobante de control interno sin validez tributaria.</div>
</body>
</html>`;
}
