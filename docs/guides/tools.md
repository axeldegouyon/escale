# Tools

A tool is something the agent can do. It is configuration, not code: write it in the admin app, or ask the admin agent for a draft, try it in the test bench, then publish it.

## Choose a connector

| Your situation | Use |
|---|---|
| Your app has an API for it | An **HTTP** tool. Your app keeps its own rules: prefer it for anything that moves money or sends something |
| Your data is in PostgreSQL | A **database** connector, for reads and for simple changes |
| It happens in the page | A **client** tool: see [Host integration](host-integration.md) |

## The checks every call goes through

Whoever asks, whichever model answers, and over MCP too, Escale checks in this order that:

1. the tool is published, for this audience, this role and this agent;
2. the values that identify the person (**bindings**) come from their session: the model never sees them and cannot choose them;
3. the arguments match the JSON Schema;
4. the rate limit holds;
5. the **rules** of the procedures hold;
6. a person confirms or approves the action, if the tool asks for it.

After the call, only the fields you listed go back to the model, and the audit log keeps what was done.

| Risk | Meaning | Confirmation |
|---|---|---|
| `read` | Changes nothing | None |
| `write` | Can be undone | The person who asks |
| `destructive` | Money, deletion | Asked by a customer: a member of the staff. Asked by the staff: their password or second factor again |

A tool for customers cannot be published without a binding or an ownership check: this is what keeps one customer out of the data of another.

## Connect an API

1. In **Connectors**, add an HTTP connector: a base URL, and the credential to send in the `Authorization` header. Escale only calls this host. Private addresses are refused unless you allow them for this connector.
2. Keep the assertion key it shows once in your app.
3. Create the tool: its arguments, the method and the path, and where each argument goes.

```json
{
  "method": "POST",
  "path": "/api/refunds",
  "body": { "object": { "order_number": { "arg": "order_number" }, "customer": { "arg": "customer" } } }
}
```

Each request carries an `Escale-Assertion` header, a JWT that says on whose behalf Escale calls. Your app checks it, and uses it instead of a parameter:

| Claim | Content |
|---|---|
| `iss`, `aud` | `escale`, and the name of the connector |
| `kind` | `customer`, `staff` or `visitor` |
| `customer_external_id` | The customer's ID in your app |
| `role` | The role of a staff member |
| `tool`, `conversation_id` | What is called, and from where |

```ts
const { payload } = await jwtVerify(assertion, Buffer.from(assertionKey, 'base64'), {
  algorithms: ['HS256'],
  issuer: 'escale',
  audience: 'My shop',
});
```

An action that a person confirmed also carries an `Idempotency-Key`. If your app receives the same key twice, it answers the second time like the first.

## Connect a database

1. Create two roles in your database, one that reads and one that writes, with rights on the tables and the columns that you want to open and nothing else: see [`roles.sql`](../../examples/demo-store/roles.sql).
2. Add a database connector with the two addresses. Escale reads the schema.
3. Write the **data policy**: for each table, who it belongs to, and which columns each audience can read, change and filter. Escale can suggest a first one. Two examples: [an online store](../../examples/data-policies/online-store.json), [a SaaS](../../examples/data-policies/saas.json).
4. Publish the policy: Escale creates the tools that find, read, add, change and delete.

Escale builds the SQL itself from the policy. The model gives values, never SQL, and each query is limited to the rows of the customer who asks. A change shows the values before and after, and is refused if the row has changed since.

For a question that this cannot answer, an administrator can save a read-only SQL query as a tool, with typed parameters.

### Keep a second lock in your database

Escale sets `escale.customer_id` (the customer's ID in your app), `escale.principal_kind`, `escale.staff_id` and `escale.request_id` in each transaction. With row-level security, your database then checks the customer by itself:

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_orders ON orders TO escale_read, escale_write
  USING (current_setting('escale.principal_kind', true) = 'staff'
    OR customer_id = (SELECT id FROM customers
      WHERE external_id = current_setting('escale.customer_id', true)));
```

## Write a procedure

A procedure says how to handle one kind of request: when it applies, its steps, and its **rules**.

- The steps guide the model. They are advice.
- The rules are checked by Escale before the call. The model cannot skip them, even if it follows another procedure or none.

A rule compares facts: results already read in this conversation (`results.get_order.status`), arguments, or attributes of the customer. If a fact is missing, the call is refused, and the agent is told to read it first. For example, "refund only within 30 days after the delivery" is a `within_days` rule on `results.get_order.delivered_at`.

When several procedures have rules for one tool and none was chosen, the rules of at least one of them must hold.

## Before you publish

- Try the tool in the test bench, which shows the request exactly as your app receives it.
- Write simulations for the requests that matter, including the ones the agent must refuse. Escale runs them each time you publish the agent, and asks for a reason to publish when one fails.
