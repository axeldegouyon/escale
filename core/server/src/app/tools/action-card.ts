import { isObject } from '../../domain/json.ts';
import { localized, type Language } from '../../domain/language.ts';
import type { ActionCard, ActionChange, PendingAction } from '../../domain/pending-action.ts';
import { schemaProperties, type ToolDefinition } from '../../domain/tool.ts';

const MAX_VALUE = 5_000;

/** Writes an argument for a person. */
function display(value: unknown): string {
  const text =
    typeof value === 'string'
      ? value
      : Array.isArray(value) && value.every((item) => typeof item !== 'object')
        ? value.join(', ')
        : JSON.stringify(value);
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text;
}

/** Fills the `{name}` marks of a template with the arguments. The result is text, never markup. */
function fill(template: string, args: Record<string, unknown>): string {
  return template.replaceAll(/\{([a-z][a-z0-9_]*)\}/gi, (mark, name: string) =>
    Object.hasOwn(args, name) ? display(args[name]) : mark,
  );
}

/**
 * Renders the card of an action from the tool version and the stored arguments.
 * Every argument is listed, so nothing the action does is left out. The model writes none of it.
 */
export function renderCard(
  action: PendingAction,
  definition: ToolDefinition,
  args: Record<string, unknown> | null,
  changes: ActionChange[],
  language: Language,
): ActionCard {
  const template = definition.confirmationTemplate
    ? localized(definition.confirmationTemplate, language)
    : { title: definition.title, body: definition.title };
  const bound = new Set(definition.bindings.map((binding) => binding.parameter));
  const properties = schemaProperties(definition.inputSchema);
  const details = Object.entries(args ?? {})
    .filter(([name, value]) => !bound.has(name) && value !== undefined)
    .map(([name, value]) => {
      const property = properties[name];
      const title = isObject(property) ? property['title'] : undefined;
      return {
        label: typeof title === 'string' ? title : name.replaceAll('_', ' '),
        value: display(value),
      };
    });
  return {
    id: action.id,
    toolName: definition.name,
    title: fill(template.title, args ?? {}),
    // Without its arguments, a finished action keeps only the name of what was done
    body: args ? fill(template.body, args) : definition.title,
    details,
    changes,
    risk: definition.risk,
    status: action.status,
    needsApproval: action.needsApproval,
    needsStepUp: action.needsStepUp,
    ticketId: action.ticketId,
    requestedBy: action.customerId
      ? 'customer'
      : action.staffId
        ? 'staff'
        : action.apiKeyId
          ? 'api_key'
          : 'visitor',
    rejectedReason: action.rejectedReason,
    expiresAt: action.expiresAt,
    createdAt: action.createdAt,
  };
}
