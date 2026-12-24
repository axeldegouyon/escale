import { OptionDefaults } from 'typedoc';

/** Builds the site of the documentation: the guides, the references, and the API of the SDK. */
export default {
  name: 'Escale',
  entryPoints: ['core/sdk/src/index.ts'],
  tsconfig: 'core/sdk/tsconfig.json',
  readme: 'docs/README.md',
  projectDocuments: ['docs/guides/*.md', 'docs/references/*.md'],
  out: 'site',
  excludePrivate: true,
  highlightLanguages: [...OptionDefaults.highlightLanguages, 'sql'],
  // Tags the generator of the contract writes
  blockTags: [...OptionDefaults.blockTags, '@constant', '@description'],
  validation: { notExported: false, invalidLink: true, invalidPath: true, notDocumented: false },
  treatWarningsAsErrors: true,
};
