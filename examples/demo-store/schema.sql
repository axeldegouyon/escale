-- Tables of a small online store, as a company would already have them
CREATE TABLE customers (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  external_id text NOT NULL UNIQUE,
  email text NOT NULL UNIQUE,
  full_name text NOT NULL,
  password_hash text NOT NULL
);
CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0),
  stock integer NOT NULL DEFAULT 0,
  supplier_cost_cents integer NOT NULL
);
CREATE TABLE orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  number text NOT NULL UNIQUE,
  customer_id integer NOT NULL REFERENCES customers (id),
  status text NOT NULL CHECK (status IN ('preparing', 'sent', 'delivered', 'cancelled')),
  shipping_address text NOT NULL,
  shipping_city text NOT NULL,
  total_cents integer NOT NULL,
  internal_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
COMMENT ON TABLE orders IS 'Orders of the customers';
CREATE INDEX orders_customer ON orders (customer_id);
CREATE TABLE order_lines (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id),
  product_id integer NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0)
);
CREATE INDEX order_lines_order ON order_lines (order_id);
CREATE TABLE payments (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders (id),
  amount_cents integer NOT NULL,
  status text NOT NULL CHECK (status IN ('paid', 'refunded')),
  card_token text NOT NULL
);

INSERT INTO customers (external_id, email, full_name, password_hash) VALUES
  ('alice', 'alice@example.com', 'Alice Martin', 'not-a-real-hash'),
  ('bruno', 'bruno@example.com', 'Bruno Silva', 'not-a-real-hash');
INSERT INTO products (name, description, price_cents, stock, supplier_cost_cents) VALUES
  ('Trail backpack', 'Backpack of 30 litres, waterproof', 8900, 14, 4100),
  ('Steel bottle', 'Keeps drinks cold for 24 hours', 2400, 120, 700),
  ('Head torch', '400 lumens, rechargeable', 3900, 0, 1500);
INSERT INTO orders (number, customer_id, status, shipping_address, shipping_city, total_cents,
                    internal_note, created_at, delivered_at) VALUES
  ('S-1001', 1, 'preparing', '12 rue des Lilas', 'Lyon', 8900, 'Check the stock',
   now() - interval '1 day', NULL),
  ('S-1002', 1, 'delivered', '12 rue des Lilas', 'Lyon', 2400, NULL,
   now() - interval '50 days', now() - interval '45 days'),
  ('S-1003', 1, 'delivered', '12 rue des Lilas', 'Lyon', 3900, NULL,
   now() - interval '9 days', now() - interval '5 days'),
  ('S-2001', 2, 'preparing', '4 rua do Sol', 'Porto', 2400, 'Late payment',
   now() - interval '2 days', NULL);
INSERT INTO order_lines (order_id, product_id, quantity) VALUES (1, 1, 1), (2, 2, 1), (3, 3, 1), (4, 2, 1);
INSERT INTO payments (order_id, amount_cents, status, card_token) VALUES
  (1, 8900, 'paid', 'tok_a'), (2, 2400, 'paid', 'tok_b'),
  (3, 3900, 'paid', 'tok_c'), (4, 2400, 'paid', 'tok_d');

-- What the store keeps to work with Escale
CREATE TABLE escale_integration (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  assertion_key text NOT NULL
);
