# Host integration

How your app and Escale work together. Each part is optional: start with the widget, then sign your customers in.

The demo store shows all of it in one file: [`examples/demo-store/store.ts`](../../examples/demo-store/store.ts).

## Show the widget

Add this to the pages of your app:

```html
<script async src="https://support.example.com/widget/loader.js"></script>
```

Then allow the site in two places: `ESCALE_WIDGET_ORIGINS` of the Web template, so that browsers accept the frame, and the allowed origins in **Settings → General**, so that the chat trusts the page.

Set `window.EscaleWidget` before the script to change its behaviour:

| Setting | Use |
|---|---|
| `hostToken` | Function that gives a token of your app for the signed-in customer. Leave it out for a visitor |
| `tools` | Functions of the page that the agent may call, by the name of their tool |
| `language` | `en` or `fr`; the language of the page by default |
| `label`, `color`, `textColor` | Text and colours of the button |

After it has loaded, `EscaleWidget.open()` and `EscaleWidget.close()` are available, for a "Contact us" link of your own.

If your pages have a Content Security Policy, allow the address of the Web template in `script-src` and `frame-src`.

## Sign the customers in

Your back end tells Escale who the customer is, with a JWT that lives for a minute:

| Claim | Content |
|---|---|
| `sub` | The customer's ID in your app. Required, and never reused for somebody else |
| `iat`, `exp` | Required |
| `iss`, `aud` | Required if you set them in **Settings → Host app** |
| `name`, `email`, `language` | Optional |
| Others | Texts, numbers and booleans, kept as attributes that the rules of a procedure can read |

```ts
import { SignJWT } from 'jose';

// In a route that only the signed-in customer can call
const token = await new SignJWT({ name: customer.name, email: customer.email })
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject(customer.id)
  .setIssuedAt()
  .setExpirationTime('60s')
  .sign(Buffer.from(process.env.ESCALE_HOST_SECRET));
```

```html
<script>
  window.EscaleWidget = {
    hostToken: async () => (await (await fetch('/escale-token')).json()).token,
  };
</script>
```

- Take the customer from your own session, never from a parameter of the request.
- Prefer `EdDSA`: your back end keeps the private key, and Escale only has the public one.

### Sign in from the customer app

Set `ESCALE_SIGN_IN_URL` of the Web template to a page of your app. Escale sends the customer there with a `return` parameter. Once they are signed in, send them back to that address with `&token=<token>` at its end.

Check that `return` starts with the address of your Web template before you add a token to it: otherwise, any site could collect one.

## Let the agent act in the page

A **client tool** runs in the browser, for example to show a section or to open a form. Create the tool in the admin app with the kind "client", then give the widget a function with the same name:

```js
window.EscaleWidget = {
  tools: {
    show_section({ section }) {
      document.getElementById(section)?.scrollIntoView();
      return { shown: true };
    },
  },
};
```

What the function returns goes to the model. A person can change it from their browser, so never trust it for a decision: use a [connector](tools.md) for that.

## Build your own front end

`@escale/sdk` has no dependency and runs in browsers and in Node.js:

```ts
import { EscaleClient } from '@escale/sdk';

const escale = new EscaleClient({ baseUrl: 'https://support-api.example.com', hostToken });
const chat = await escale.startChat();
for await (const event of chat.send('Where is my order?')) {
  if (event.type === 'text') show(event.text);
  if (event.type === 'action') showCard(event.action); // Then confirm or reject it
}
```

[`examples/headless/chat.ts`](../../examples/headless/chat.ts) is a whole front end in a terminal. Every operation of the API is in [`api/openapi.yaml`](../../api/openapi.yaml), and `escale.call('<operation>')` reaches each of them.

Add the origin of your front end to the allowed origins in **Settings → General**.

## Call Escale from your back end

Create an API key in **Settings → Integrations**, with only the scopes it needs, and send it as a bearer token:

| Scope | Gives |
|---|---|
| `knowledge:write` | Send documents, for example from your documentation at each release |
| `tickets:read`, `tickets:write` | Read tickets; create and answer them |
| `reports:read` | Read the reports |
| `privacy:manage` | Export or erase a customer |
| `mcp:tools` | Use the tools that read, over MCP |

```sh
curl https://support-api.example.com/v1/tickets -H "Authorization: Bearer $ESCALE_API_KEY"
```

Errors follow RFC 9457: read `code` and `reason`, not the text of `detail`.

## Receive webhooks

Add an endpoint in **Settings → Integrations**. Its secret is shown once.

| Event | When |
|---|---|
| `conversation.resolved` | The agent solved a request |
| `handover.requested` | A conversation needs a person |
| `ticket.created`, `ticket.solved`, `ticket.overdue` | A ticket changed |
| `action.executed`, `action.rejected` | An action ended |
| `email.sent` | An email left |

The body is `{ "id", "event", "occurredAt", "data" }`. Check the `Escale-Signature: t=<seconds>,v1=<hex>` header on the raw body, before you parse it:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function isFromEscale(header: string, rawBody: string, secret: string): boolean {
  const { t, v1 } = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  const received = Buffer.from(v1 ?? '', 'hex');
  const isRecent = Math.abs(Date.now() / 1000 - Number(t)) < 300;
  return isRecent && received.length === expected.length && timingSafeEqual(received, expected);
}
```

Answer with a 2xx status within 10 seconds. Other answers are tried again for about a day, with the same `id`: ignore the ones you have already handled.

## Connect an MCP client

`/mcp` serves Escale's tools over Streamable HTTP, to a desktop assistant or to another agent. It takes an API key with the `mcp:tools` scope, which only reads, or the token of a staff member, who has the tools of their role. The same policies apply as in the chat: a tool that changes data answers with a pending action, and a person confirms it in Escale.
