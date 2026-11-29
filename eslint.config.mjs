import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// H1 / H10: banned everywhere.
const banned = [
  { selector: "ExpressionStatement[directive='use server']", message: "Server actions are banned (H1). Use route() handlers." },
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "Property[key.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "Property[key.value='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]", message: 'innerHTML/outerHTML assignment is banned (S3/H10).' },
  { selector: "CallExpression[callee.property.name=/^(insertAdjacentHTML|createContextualFragment)$/]", message: 'insertAdjacentHTML/createContextualFragment are HTML sinks, banned (S0-5).' },
  { selector: "CallExpression[callee.object.name='document'][callee.property.name=/^(write|writeln)$/]", message: 'document.write is an HTML sink, banned (S0-5).' },
  { selector: "CallExpression[callee.object.property.name='document'][callee.property.name=/^(write|writeln)$/]", message: 'document.write is an HTML sink, banned (S0-5).' },
  { selector: "JSXAttribute[name.name='srcDoc']", message: 'iframe srcDoc is banned (S0-5).' },
];

// S0-5: node:process (env access) only in src/lib/crypto.
const processImport = [
  { selector: "ImportDeclaration[source.value=/^(node:)?process$/]", message: 'Importing process is only allowed in src/lib/crypto (S0-5).' },
];

// C2: APP_KEY* is read only inside src/lib/crypto.
const appKey = [
  "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^APP_KEY/]",
  "MemberExpression[object.object.name='process'][object.property.name='env'][property.value=/^APP_KEY/]",
  "VariableDeclarator[init.object.name='process'][init.property.name='env'] > ObjectPattern > Property[key.name=/^APP_KEY/]",
].map((selector) => ({ selector, message: 'process.env.APP_KEY* is only readable in src/lib/crypto (C2).' }));

// P3-3: safeFetch's injectable test seam is importable only from tests.
const testSeam = [
  { selector: "ImportSpecifier[imported.name='_createSafeFetch']", message: '_createSafeFetch is a test-only seam (P3-3).' },
];

const config = [
  ...nextVitals,
  ...nextTs,
  { ignores: ['.next/**', 'node_modules/**', '.claude/**', 'coverage/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts'] },
  { rules: { 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error', 'no-restricted-syntax': ['error', ...banned, ...appKey, ...processImport, ...testSeam] } },
  { files: ['src/lib/crypto/**'], rules: { 'no-restricted-syntax': ['error', ...banned, ...testSeam] } },
  { files: ['**/*.test.ts', 'tests/**'], rules: { 'no-restricted-syntax': ['error', ...banned, ...appKey, ...processImport] } },
  // globalSetup generates the throwaway test APP_KEY.
  { files: ['tests/globalSetup.ts'], rules: { 'no-restricted-syntax': ['error', ...banned, ...processImport] } },
];
export default config;
