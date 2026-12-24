import { localized, type Language, type Localized } from '../../domain/language.ts';

/** Sentences Escale writes itself, when no model may or can answer. */
const TEXTS = {
  llmUnavailable: {
    en: 'I cannot answer right now. You can try again in a moment, or ask for a person.',
    fr: 'Je ne peux pas répondre pour le moment. Vous pouvez réessayer dans un instant, ou demander une personne.',
  },
  budgetReached: {
    en: 'The assistant is not available at the moment, but our support team is: ask for a person and they will answer you.',
    fr: 'L’assistant n’est pas disponible pour le moment, mais notre équipe l’est : demandez une personne et elle vous répondra.',
  },
  limitReached: {
    en: 'This request needs more steps than I can take in one go. Would you like a person from our team to take over?',
    fr: 'Cette demande demande plus d’étapes que je ne peux en faire d’un coup. Souhaitez-vous qu’une personne de notre équipe prenne le relais ?',
  },
  handedOver: {
    en: 'I have passed your request to our team with a summary, so you do not have to repeat yourself. A person will answer you. Your request number is {number}.',
    fr: 'J’ai transmis votre demande à notre équipe avec un résumé, pour que vous n’ayez pas à vous répéter. Une personne vous répondra. Le numéro de votre demande est {number}.',
  },
  leaveMessage: {
    en: 'I cannot solve this here. Leave your email and a message, and our team will answer you.',
    fr: 'Je ne peux pas résoudre cela ici. Laissez votre email et un message, et notre équipe vous répondra.',
  },
  askResolution: { en: 'Did this solve it?', fr: 'Votre problème est-il résolu ?' },
  blockedAnswer: {
    en: 'I cannot share that information.',
    fr: 'Je ne peux pas partager cette information.',
  },
  actionDone: {
    en: 'The action "{title}" was approved and done.',
    fr: 'L’action « {title} » a été approuvée et effectuée.',
  },
  actionFailed: {
    en: 'The action "{title}" was approved but could not be done. Our team is looking into it.',
    fr: 'L’action « {title} » a été approuvée mais n’a pas pu être effectuée. Notre équipe s’en occupe.',
  },
  actionRejected: {
    en: 'The action "{title}" was not approved: {reason}',
    fr: 'L’action « {title} » n’a pas été approuvée : {reason}',
  },
} satisfies Record<string, Localized>;

/** Gives a fixed sentence in the language of the requester. */
export function fixedText(
  name: keyof typeof TEXTS,
  language: Language,
  values: Record<string, string> = {},
): string {
  return localized<string>(TEXTS[name], language).replaceAll(
    /\{([a-z]+)\}/g,
    (mark, key: string) => values[key] ?? mark,
  );
}
