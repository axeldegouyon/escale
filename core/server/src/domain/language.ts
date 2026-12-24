export type Language = string;

/** Texts of one message, by language code. */
export type Localized<T = string> = Record<Language, T>;

/** Chooses the text of a language, then English, then any text there is. */
export function localized<T>(texts: Localized<T>, language: Language): T {
  const found =
    texts[language] ?? texts[language.slice(0, 2)] ?? texts['en'] ?? Object.values(texts)[0];
  if (found === undefined) throw new Error('A localized text needs at least one language');
  return found;
}

/** Keeps a requested language only when the installation offers it. */
export function supportedLanguage(
  requested: string | undefined | null,
  languages: readonly Language[],
  fallback: Language,
): Language {
  if (!requested) return fallback;
  if (languages.includes(requested)) return requested;
  const short = requested.slice(0, 2).toLowerCase();
  return languages.includes(short) ? short : fallback;
}
