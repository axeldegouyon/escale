import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type { ID } from '../../domain/ids.ts';
import type { Clock, SecretBox } from '../../domain/ports/platform.ts';
import type { PrincipalAssertions, ToolConnectorConfig } from '../../domain/ports/tools.ts';
import type { Principal } from '../../domain/principal.ts';

const LIFETIME_SECONDS = 60;

/** HS256 assertions, valid 60 seconds, signed with the key of the connector. */
export class JwtPrincipalAssertions implements PrincipalAssertions {
  readonly #box: SecretBox;
  readonly #clock: Clock;

  constructor(box: SecretBox, clock: Clock) {
    this.#box = box;
    this.#clock = clock;
  }

  sign(
    principal: Principal,
    toolName: string,
    connector: ToolConnectorConfig,
    conversationId: ID | null,
  ): Promise<string> {
    const context = `tool_connectors.assertion_key_encrypted:${connector.id}`;
    const key = this.#box.open(connector.assertionKeyEncrypted, context);
    const now = Math.floor(this.#clock.now().getTime() / 1000);
    return new SignJWT({
      kind: principal.kind,
      tool: toolName,
      ...(principal.kind === 'customer' ? { customer_external_id: principal.externalId } : {}),
      ...(principal.kind === 'staff' ? { role: principal.role } : {}),
      ...(conversationId ? { conversation_id: conversationId } : {}),
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer('escale')
      .setAudience(connector.name)
      .setSubject(principal.kind === 'customer' ? principal.externalId : principal.id)
      .setIssuedAt(now)
      .setExpirationTime(now + LIFETIME_SECONDS)
      .setJti(randomUUID())
      .sign(key);
  }
}
