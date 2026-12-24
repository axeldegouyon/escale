-- Two roles for Escale: it reads with the first one, and writes with the second one.
-- Give them only the tables and the columns that the data policy uses.
-- Replace the passwords before you use this file for a real database.
DO $$
BEGIN
  -- Roles belong to the whole server, which may already have them
  PERFORM pg_advisory_xact_lock(7242);
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'escale_read') THEN
    CREATE ROLE escale_read LOGIN PASSWORD 'escale_read';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'escale_write') THEN
    CREATE ROLE escale_write LOGIN PASSWORD 'escale_write';
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO escale_read, escale_write;
GRANT SELECT (id, external_id, email, full_name) ON customers TO escale_read, escale_write;
GRANT SELECT (id, name, description, price_cents, stock) ON products TO escale_read, escale_write;
GRANT SELECT ON orders, order_lines TO escale_read, escale_write;
GRANT UPDATE (status, shipping_address, shipping_city) ON orders TO escale_write;
