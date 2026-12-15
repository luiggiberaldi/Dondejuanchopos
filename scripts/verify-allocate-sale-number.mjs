/**
 * Verificación en vivo de public.allocate_sale_number usando un device de pruebas
 * efímero (NUNCA toca PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F) y limpiando todo al salir.
 *
 * Pruebas:
 *  1. Device no emparejado -> POS_SYNC_DEVICE_NOT_REGISTERED
 *  2. Convivencia con 2 reclamos viejos con candidate = 900 -> devuelve 902 (no 901)
 *  3. Concurrencia: 5 llamadas Promise.all simultáneas -> 903, 904, 905, 906, 907 (sin duplicados)
 *  4. Tope anti-salto: p_local_max = 99999 -> POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE
 */
import fs from 'node:fs';
import path from 'node:path';

const envText = fs.readFileSync(path.resolve(process.cwd(), '.env'), 'utf8');
const token = envText.match(/SUPABASE_ACCESS_TOKEN\s*=\s*([^\r\n]+)/)?.[1]?.trim().replace(/^["']|["']$/g, '');
const anonKey = envText.match(/VITE_SUPABASE_CLOUD_ANON_KEY\s*=\s*([^\r\n]+)/)?.[1]?.trim().replace(/^["']|["']$/g, '')
    || envText.match(/VITE_SUPABASE_ANON_KEY\s*=\s*([^\r\n]+)/)?.[1]?.trim().replace(/^["']|["']$/g, '');
const cloudUrl = envText.match(/VITE_SUPABASE_CLOUD_URL\s*=\s*([^\r\n]+)/)?.[1]?.trim().replace(/^["']|["']$/g, '')
    || 'https://kcananrtcmckovdstvao.supabase.co';
const ref = 'kcananrtcmckovdstvao';

if (!token) throw new Error('Falta SUPABASE_ACCESS_TOKEN en .env');

async function mgmtSql(query) {
    const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Mgmt SQL HTTP ${res.status}: ${text}`);
    return JSON.parse(text);
}

async function callRpcAnon(deviceId, localMax = 0, instanceId = 'verify-script') {
    const res = await fetch(`${cloudUrl}/rest/v1/rpc/allocate_sale_number`, {
        method: 'POST',
        headers: {
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            p_device_id: deviceId,
            p_local_max: localMax,
            p_instance_id: instanceId,
        }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
}

const testDevice = `TEST-ALLOC-${Date.now()}`;
const testMonitor = `MON-ALLOC-${Date.now()}`;

try {
    // 1. No emparejado
    const rUnreg = await callRpcAnon(testDevice, 0);
    if (rUnreg.ok || !String(rUnreg.body?.message || '').includes('POS_SYNC_DEVICE_NOT_REGISTERED')) {
        throw new Error('Fallo test 1 (no emparejado): ' + JSON.stringify(rUnreg));
    }
    console.log('✓ Test 1 (no emparejado): rechazado con POS_SYNC_DEVICE_NOT_REGISTERED');

    // Crear par temporal
    await mgmtSql(`
        INSERT INTO public.device_pairings (primary_device_id, monitor_device_id)
        VALUES ('${testDevice}', '${testMonitor}');
    `);

    // 2. Convivencia: 2 reclamos viejos con candidate = 900 -> deben compactarse a 900 y 901, RPC devuelve 902
    await mgmtSql(`
        INSERT INTO public.supervisor_commands (primary_device_id, monitor_device_id, command_type, status, applied_at, payload)
        VALUES
          ('${testDevice}', '${testMonitor}', 'inventory_update', 'applied', now(), '{"action":"sale_number_claim","candidate":900,"claimKey":"legacy-1","requestedAt":"2026-12-15T10:00:00.000Z"}'::jsonb),
          ('${testDevice}', '${testMonitor}', 'inventory_update', 'applied', now(), '{"action":"sale_number_claim","candidate":900,"claimKey":"legacy-2","requestedAt":"2026-12-15T10:00:01.000Z"}'::jsonb);
    `);

    const rCompat = await callRpcAnon(testDevice, 899);
    if (!rCompat.ok || rCompat.body?.sale_number !== 902 || rCompat.body?.claims_max !== 901) {
        throw new Error('Fallo test 2 (convivencia resolveClaims): ' + JSON.stringify(rCompat));
    }
    console.log('✓ Test 2 (convivencia resolveClaims): 2 reclamos en 900 -> RPC devolvió', rCompat.body.sale_number);

    // 3. Concurrencia: 5 llamadas simultáneas -> 903..907 sin duplicados
    const t0 = Date.now();
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => callRpcAnon(testDevice, 900, `conc-${i}`)));
    const elapsed = Date.now() - t0;
    const nums = results.map((r) => r.body?.sale_number).sort((a, b) => a - b);
    if (results.some((r) => !r.ok) || JSON.stringify(nums) !== JSON.stringify([903, 904, 905, 906, 907])) {
        throw new Error('Fallo test 3 (concurrencia): ' + JSON.stringify(results));
    }
    console.log(`✓ Test 3 (concurrencia 5x): ${nums.join(', ')} en ${elapsed}ms total`);

    // 4. Tope anti-salto
    const rRange = await callRpcAnon(testDevice, 99999);
    if (rRange.ok || !String(rRange.body?.message || '').includes('POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE')) {
        throw new Error('Fallo test 4 (tope anti-salto): ' + JSON.stringify(rRange));
    }
    console.log('✓ Test 4 (tope anti-salto): rechazado con POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE');
} finally {
    await mgmtSql(`
        DELETE FROM public.supervisor_commands WHERE primary_device_id = '${testDevice}';
        DELETE FROM public.device_pairings WHERE primary_device_id = '${testDevice}';
    `);
    console.log('✓ Limpieza completa de datos efímeros de prueba');
}
