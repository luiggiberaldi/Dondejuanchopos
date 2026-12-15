-- Rollback seguro de v1.2.5 allocate_sale_number.
-- El cliente v1.2.5 detecta PGRST202 y vuelve automáticamente al flujo get_sales_max_number + reclamos.
DROP FUNCTION IF EXISTS public.allocate_sale_number(TEXT, INTEGER, TEXT);
