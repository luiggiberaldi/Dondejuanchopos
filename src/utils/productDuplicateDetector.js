/**
 * productDuplicateDetector.js — Detector inteligente de duplicados para bodega.
 *
 * - Normaliza tildes, mayúsculas, signos y unidades comunes (gr/grs/g -> g, lt/lts/l -> l, ml/cc -> ml, kg/kilo -> kg).
 * - Separa medidas/tamaños explícitos para NO disparar falsos positivos en presentaciones distintas
 *   (ej. "Kesitos 25gr" vs "Kesitos 85gr" o "Pepsi 1.5L" vs "Pepsi 2L").
 * - Detecta:
 *   - `exact`: mismo nombre normalizado (ej. "Kesitos 25gr" vs "kesitos 25 grs").
 *   - `similar`: alta similitud por palabras + distancia de edición para errores de tipeo
 *     (ej. "Tocineta original 40gr" vs "Tosinetikas original 40gr",
 *          "Chicharrón son criollo" vs "Chicharronson criollo 25gr",
 *          "Chia kesitos 145gr" vs "Chiskesitos 145gr",
 *          "Nachos 42 grs" vs "Snachos 42gr").
 */

const STOP_WORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'con', 'en', 'por', 'para', 'y', 'a', 'un', 'una']);

export function normalizeProductName(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[,]/g, '.')
        .replace(/[^a-z0-9.\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    // Unificar medidas con o sin espacio: "25 grs", "25gr", "25 g" -> "25g"
    s = s
        .replace(/(\d+(?:\.\d+)?)\s*(?:gramos?|grs?|g)\b/g, '$1g')
        .replace(/(\d+(?:\.\d+)?)\s*(?:mililitros?|mls?|cc)\b/g, '$1ml')
        .replace(/(\d+(?:\.\d+)?)\s*(?:litros?|lts?|lt|l)\b/g, '$1l')
        .replace(/(\d+(?:\.\d+)?)\s*(?:kilogramos?|kilos?|kgs?|kg)\b/g, '$1kg')
        .replace(/(\d+(?:\.\d+)?)\s*(?:unidades?|unds?|und|uds?|u)\b/g, '$1u')
        .replace(/\s+/g, ' ')
        .trim();

    return s;
}

const SIZE_TOKEN_RE = /^\d+(?:\.\d+)?(?:g|ml|l|kg|u)$/;

function parseTokens(normalized) {
    const all = normalized ? normalized.split(' ').filter(Boolean) : [];
    const sizes = new Set();
    const words = [];
    for (const t of all) {
        if (SIZE_TOKEN_RE.test(t)) {
            sizes.add(t);
        } else if (!STOP_WORDS.has(t)) {
            words.push(t);
        }
    }
    return { all, sizes, words };
}

function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= n; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        [prev, curr] = [curr, prev];
    }
    return prev[n];
}

function stringSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 1;
    return 1 - levenshtein(a, b) / maxLen;
}

function tokenSetSimilarity(wordsA, wordsB) {
    if (wordsA.length === 0 || wordsB.length === 0) return 0;
    let sumA = 0;
    for (const wa of wordsA) {
        let best = 0;
        for (const wb of wordsB) {
            const sim = stringSimilarity(wa, wb);
            if (sim > best) best = sim;
        }
        sumA += best;
    }
    let sumB = 0;
    for (const wb of wordsB) {
        let best = 0;
        for (const wa of wordsA) {
            const sim = stringSimilarity(wb, wa);
            if (sim > best) best = sim;
        }
        sumB += best;
    }
    return (sumA / wordsA.length + sumB / wordsB.length) / 2;
}

function hasIncompatibleSizes(sizesA, sizesB) {
    if (sizesA.size === 0 || sizesB.size === 0) return false;
    for (const s of sizesA) {
        if (sizesB.has(s)) return false;
    }
    return true;
}

/**
 * Busca productos exactos o muy parecidos en `existingProducts`.
 * @param {string} candidateName
 * @param {Array<object>} existingProducts
 * @param {{ excludeId?: string|null, maxResults?: number }} [options]
 * @returns {{ exact: object|null, matches: Array<{ product: object, level: 'exact'|'similar', score: number }>, hasWarning: boolean }}
 */
export function findPotentialDuplicateProducts(candidateName, existingProducts, { excludeId = null, maxResults = 3 } = {}) {
    const candNorm = normalizeProductName(candidateName);
    if (!candNorm || candNorm.length < 3 || !Array.isArray(existingProducts) || existingProducts.length === 0) {
        return { exact: null, matches: [], hasWarning: false };
    }

    const cand = parseTokens(candNorm);
    const candCompact = cand.words.join('');

    let exact = null;
    const matches = [];

    for (const product of existingProducts) {
        if (!product || !product.name) continue;
        if (excludeId && String(product.id) === String(excludeId)) continue;

        const prodNorm = normalizeProductName(product.name);
        if (!prodNorm) continue;

        if (prodNorm === candNorm) {
            if (!exact) exact = product;
            matches.push({ product, level: 'exact', score: 1 });
            continue;
        }

        const prod = parseTokens(prodNorm);
        // Si ambos especifican gramaje/volumen y son distintos (ej. 25g vs 85g),
        // son presentaciones distintas y NO deben marcarse como duplicado.
        if (hasIncompatibleSizes(cand.sizes, prod.sizes)) {
            continue;
        }

        const prodCompact = prod.words.join('');
        const compactSim = stringSimilarity(candCompact, prodCompact);
        const tokenSim = tokenSetSimilarity(cand.words, prod.words);
        const sameSizeBonus = cand.sizes.size > 0 && prod.sizes.size > 0 ? 0.06 : 0;
        const score = Math.min(0.99, Math.max(compactSim, tokenSim) + sameSizeBonus);

        // Umbral calibrado para bodega: captura typos reales (Tosinetikas/Tocineta,
        // Chiskesitos/Chia kesitos, Chicharronson/Chicharrón son, Snachos/Nachos)
        // sin inundar con falsos positivos.
        if (score >= 0.72) {
            matches.push({ product, level: 'similar', score });
        }
    }

    matches.sort((a, b) => {
        if (a.level !== b.level) return a.level === 'exact' ? -1 : 1;
        return b.score - a.score;
    });

    const top = matches.slice(0, maxResults);
    return {
        exact,
        matches: top,
        hasWarning: top.length > 0,
    };
}
