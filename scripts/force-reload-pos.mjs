#!/usr/bin/env node
/**
 * scripts/force-reload-pos.mjs
 * Encola un comando remoto `force_reload` para que la caja principal (Sunmi V2)
 * busque el último Service Worker y recargue la app automáticamente.
 *
 * Uso:
 *   node scripts/force-reload-pos.mjs                 # espera si hay carrito activo
 *   node scripts/force-reload-pos.mjs --force         # recarga inmediatamente
 *   node scripts/force-reload-pos.mjs --reason "..."  # mensaje personalizado
 */
import fs from 'fs';
import crypto from 'crypto';

const args = process.argv.slice(2);
const force = args.includes('--force');
const reasonIdx = args.indexOf('--reason');
const reason = reasonIdx >= 0 && args[reasonIdx + 1]
  ? args[reasonIdx + 1]
  : 'Actualización remota del sistema';
const deviceIdx = args.indexOf('--device');
const DEVICE = deviceIdx >= 0 && args[deviceIdx + 1]
  ? args[deviceIdx + 1]
  : 'PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F';

const env = Object.fromEntries(
  fs.readFileSync('.env', 'utf8')
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const url = env.VITE_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_KEY;
if (!url || !key) {
  console.error('Faltan VITE_SUPABASE_URL o SUPABASE_SERVICE_KEY en .env');
  process.exit(1);
}

const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
  Prefer: 'return=representation',
};

const commandId = crypto.randomUUID();
const row = {
  id: commandId,
  primary_device_id: DEVICE,
  monitor_device_id: 'mon_j3mewwp8q6_mtdn9jyo',
  command_type: 'inventory_update',
  status: 'pending',
  payload: {
    action: 'force_reload',
    commandId,
    force,
    reason,
    issuedAt: new Date().toISOString(),
    supervisorNombre: 'Soporte Remoto',
    supervisorRol: 'SUPERVISOR',
  },
};

const res = await fetch(`${url}/rest/v1/supervisor_commands`, {
  method: 'POST',
  headers,
  body: JSON.stringify([row]),
});

if (!res.ok) {
  console.error('Error al encolar force_reload:', res.status, await res.text());
  process.exit(1);
}

const [inserted] = await res.json();
console.log(`✅ Comando force_reload encolado para ${DEVICE}`);
console.log(`   ID: ${inserted.id} | force=${force} | reason="${reason}"`);
console.log('   La caja recargará automáticamente al recibirlo (si no hay cobro activo).');
