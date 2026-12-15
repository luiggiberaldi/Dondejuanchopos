import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const stripSqlComments = (sql) => sql.replace(/--.*$/gm, '');

describe('v1.2.5 — Contrato SQL de allocate_sale_number', () => {
    const setupPath = path.join(ROOT, 'supabase_allocate_sale_number_setup.sql');
    const rollbackPath = path.join(ROOT, 'supabase_allocate_sale_number_rollback.sql');

    it('setup SQL cumple seguridad, lock por dispositivo, compactación resolveClaims y límites', () => {
        const raw = fs.readFileSync(setupPath, 'utf8');
        const sql = stripSqlComments(raw);

        expect(sql).toContain('CREATE OR REPLACE FUNCTION public.allocate_sale_number');
        expect(sql).toContain('SECURITY DEFINER');
        expect(sql).toContain('SET search_path = public');
        expect(sql).toContain("SET statement_timeout = '10s'");
        expect(sql).toContain('POS_SYNC_SCOPE_REQUIRED');
        expect(sql).toContain('POS_SYNC_DEVICE_NOT_REGISTERED');
        expect(sql).toContain("pg_advisory_xact_lock(hashtext('sale_num:' || v_device_id))");
        expect(sql).toContain('POS_SALE_NUMBER_RATE_LIMIT');
        expect(sql).toContain('POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE');

        // Réplica de resolveClaims (LIMIT 200 por created_at DESC + bucle cursor ordenado)
        expect(sql).toContain('ORDER BY c.created_at DESC');
        expect(sql).toContain('LIMIT 200');
        expect(sql).toContain('ORDER BY s.cand ASC, s.req ASC, s.ck ASC');
        expect(sql).toContain('IF r.cand >= v_cursor THEN');

        // Caso borde dispositivo nuevo sin Doc 60 en la nube (v_cloud_base = 0)
        expect(sql).toContain('GREATEST(v_doc_max, v_claims_max) = 0');

        // Reclamo aplicado con applied_at = v_now (sin bug 31/12/1969) y source = atomic_rpc
        expect(sql).toContain("'applied', v_now");
        expect(sql).toContain("'source', 'atomic_rpc'");

        // Permisos explícitos
        expect(sql).toContain('REVOKE ALL ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) FROM PUBLIC');
        expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) TO anon, authenticated');
    });

    it('rollback SQL elimina exactamente la función allocate_sale_number', () => {
        const raw = fs.readFileSync(rollbackPath, 'utf8');
        const sql = stripSqlComments(raw);
        expect(sql).toContain('DROP FUNCTION IF EXISTS public.allocate_sale_number(TEXT, INTEGER, TEXT)');
    });
});
