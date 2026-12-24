import { readFile } from 'node:fs/promises';

/**
 * Checks what npm itself does not: that the protections of `.npmrc` are still there, that every
 * package comes from the registry with its hash, and that the SDK brings no dependency.
 */
interface LockedPackage {
  resolved?: string;
  integrity?: string;
  link?: boolean;
  hasInstallScript?: boolean;
}

const ROOT = new URL('../', import.meta.url);
const REGISTRY = 'https://registry.npmjs.org/';
/** Settings that must stay in `.npmrc`. A higher value of the release age is fine. */
const REQUIRED: Record<string, (value: string) => boolean> = {
  'min-release-age': (value) => Number(value) >= 7,
  'strict-allow-scripts': (value) => value === 'true',
  'allow-git': (value) => value === 'none',
  'allow-remote': (value) => value === 'none',
  'save-exact': (value) => value === 'true',
};
/** Workspaces that users install: a dependency there would reach every host app. */
const WITHOUT_DEPENDENCIES = ['core/sdk'];

const read = (path: string): Promise<string> => readFile(new URL(path, ROOT), 'utf8');
const problems: string[] = [];

const settings = new Map(
  (await read('.npmrc'))
    .split('\n')
    .filter((line) => line.includes('=') && !line.startsWith('#'))
    .map((line) => line.split('=').map((part) => part.trim()) as [string, string]),
);
for (const [name, isSafe] of Object.entries(REQUIRED)) {
  if (!isSafe(settings.get(name) ?? '')) problems.push(`.npmrc: "${name}" is missing or too weak`);
}

const manifests = [
  'package.json',
  'core/server/package.json',
  'core/sdk/package.json',
  'examples/package.json',
];
const allowed = new Set<string>();
for (const path of manifests) {
  const manifest = JSON.parse(await read(path)) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    allowScripts?: Record<string, boolean>;
  };
  for (const name of Object.keys(manifest.allowScripts ?? {})) allowed.add(name);
  const versions = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies });
  for (const [name, version] of versions) {
    if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
      problems.push(`${path}: "${name}" is not pinned to one version`);
    }
  }
  const isBare = WITHOUT_DEPENDENCIES.some((folder) => path.startsWith(`${folder}/`));
  if (isBare && Object.keys(manifest.dependencies ?? {}).length > 0) {
    problems.push(`${path}: this package must have no dependency`);
  }
}

const lock = JSON.parse(await read('package-lock.json')) as {
  packages: Record<string, LockedPackage>;
};
for (const [path, item] of Object.entries(lock.packages)) {
  if (!path.includes('node_modules/') || item.link) continue;
  const name = path.split('node_modules/').at(-1)!;
  if (!item.resolved?.startsWith(REGISTRY)) problems.push(`${name}: not from the npm registry`);
  if (!item.integrity?.startsWith('sha512-')) problems.push(`${name}: no SHA-512 hash`);
  if (item.hasInstallScript && ![...allowed].some((entry) => entry.startsWith(name))) {
    problems.push(`${name}: its install script is neither allowed nor denied`);
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Supply chain: ${Object.keys(lock.packages).length} packages checked`);
}
