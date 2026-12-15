-- =============================================================================
-- v1.2.5 — RPC atómico allocate_sale_number (hasta 4 viajes → 1)
-- Proyecto: kcananrtcmckovdstvao. Idempotente. Rollback: supabase_allocate_sale_number_rollback.sql
--
-- COMPATIBILIDAD: los clientes v1.2.x NO guardan su número final; lo deducen con la
-- compactación resolveClaims (saleNumberAllocator.js). Por eso el máximo de reclamos
-- se calcula REPLICANDO esa compactación (no con MAX(candidate)): dos reclamos viejos
-- con candidate=900 ocupan 900 y 901. El máximo resuelto depende solo del multiconjunto
-- de candidatos (los empates solo intercambian quién recibe cuál), así que la colación
-- del desempate no altera el resultado.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.allocate_sale_number(
    p_device_id TEXT,
    p_local_max INTEGER DEFAULT 0,
    p_instance_id TEXT DEFAULT 'sin-fingerprint'
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '10s'
AS $$
DECLARE
    v_device_id  TEXT := btrim(COALESCE(p_device_id, ''));
    v_monitor_id TEXT;
    v_payload    JSONB;
    v_doc_max    INTEGER := 0;
    v_claims_max INTEGER := 0;
    v_local_max  INTEGER := GREATEST(0, COALESCE(p_local_max, 0));
    v_cursor     INTEGER := NULL;
    v_assigned   INTEGER;
    v_recent     INTEGER;
    v_next       INTEGER;
    v_now        TIMESTAMPTZ := now();
    r            RECORD;
BEGIN
    IF v_device_id = '' THEN
        RAISE EXCEPTION 'POS_SYNC_SCOPE_REQUIRED';
    END IF;

    SELECT pairing.monitor_device_id INTO v_monitor_id
      FROM public.device_pairings pairing
     WHERE pairing.primary_device_id = v_device_id
     LIMIT 1;
    IF v_monitor_id IS NULL THEN
        RAISE EXCEPTION 'POS_SYNC_DEVICE_NOT_REGISTERED';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('sale_num:' || v_device_id));

    -- Límite de ráfaga (un solo cajero real: 120 ventas en 10 min es imposible)
    SELECT count(*) INTO v_recent
      FROM public.supervisor_commands c
     WHERE c.primary_device_id = v_device_id
       AND c.command_type = 'inventory_update'
       AND c.payload @> '{"action":"sale_number_claim"}'::jsonb
       AND c.created_at >= v_now - interval '10 minutes';
    IF v_recent > 120 THEN
        RAISE EXCEPTION 'POS_SALE_NUMBER_RATE_LIMIT';
    END IF;

    -- 1. Máximo del Doc 60 (mismo lector que get_sales_max_number)
    SELECT d.data->'payload' INTO v_payload
      FROM public.sync_documents d
     WHERE d.device_id = v_device_id
       AND d.collection = 'store'
       AND d.doc_id = 'bodega_sales_v1'
     LIMIT 1;
    IF v_payload IS NOT NULL AND jsonb_typeof(v_payload) = 'array' THEN
        SELECT COALESCE(MAX((elem->>'saleNumber')::integer), 0) INTO v_doc_max
          FROM jsonb_array_elements(v_payload) AS elem
         WHERE jsonb_typeof(elem) = 'object'
           AND COALESCE(elem->>'saleNumber', '') ~ '^[0-9]+$';
    END IF;

    -- 2. Máximo RESUELTO de reclamos (réplica exacta de resolveClaims, mismas 200 filas)
    FOR r IN
        SELECT s.cand
          FROM (
              SELECT (c.payload->>'candidate')::integer AS cand,
                     COALESCE(c.payload->>'requestedAt', '') AS req,
                     c.payload->>'claimKey' AS ck
                FROM public.supervisor_commands c
               WHERE c.primary_device_id = v_device_id
                 AND c.command_type = 'inventory_update'
                 AND c.status IN ('pending', 'applied')
                 AND c.payload @> '{"action":"sale_number_claim"}'::jsonb
                 AND c.created_at >= v_now - interval '24 hours'
                 AND COALESCE(c.payload->>'candidate', '') ~ '^[0-9]+$'
                 AND COALESCE(c.payload->>'claimKey', '') <> ''
               ORDER BY c.created_at DESC
               LIMIT 200
          ) s
         ORDER BY s.cand ASC, s.req ASC, s.ck ASC
    LOOP
        IF v_cursor IS NULL THEN
            v_cursor := GREATEST(1, r.cand);
        END IF;
        IF r.cand >= v_cursor THEN
            v_assigned := r.cand;
            v_cursor := r.cand + 1;
        ELSE
            v_assigned := v_cursor;
            v_cursor := v_cursor + 1;
        END IF;
        v_claims_max := GREATEST(v_claims_max, v_assigned);
    END LOOP;

    -- 3. Tope anti-salto: un local_max absurdo no puede inflar la numeración para siempre.
    --    Si la nube aún está en 0 (dispositivo recién emparejado antes del primer push),
    --    se permite hasta un techo absoluto seguro (100000); con historial en nube, +500.
    IF (GREATEST(v_doc_max, v_claims_max) > 0 AND v_local_max > GREATEST(v_doc_max, v_claims_max) + 500)
       OR (GREATEST(v_doc_max, v_claims_max) = 0 AND v_local_max > 100000) THEN
        RAISE EXCEPTION 'POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE';
    END IF;

    v_next := GREATEST(v_doc_max, v_claims_max, v_local_max) + 1;

    -- 4. Reclamo en la misma transacción. candidate = v_next > todo lo resuelto,
    --    así la compactación de clientes viejos le asigna exactamente v_next.
    INSERT INTO public.supervisor_commands (
        primary_device_id, monitor_device_id, command_type, status, applied_at, payload
    ) VALUES (
        v_device_id, v_monitor_id, 'inventory_update', 'applied', v_now,
        jsonb_build_object(
            'action', 'sale_number_claim',
            'candidate', v_next,
            'assignedNumber', v_next,
            'claimKey', v_device_id || ':' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ':' || gen_random_uuid()::text,
            'instanceId', COALESCE(NULLIF(btrim(p_instance_id), ''), 'sin-fingerprint'),
            'requestedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'source', 'atomic_rpc'
        )
    );

    RETURN json_build_object(
        'success', true,
        'sale_number', v_next,
        'doc_max', v_doc_max,
        'claims_max', v_claims_max
    );
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) TO anon, authenticated;
