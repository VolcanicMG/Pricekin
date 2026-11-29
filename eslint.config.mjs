import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// H1 / H10: banned everywhere.
const banned = [
  { selector: "ExpressionStatement[directive='use server']", message: "Server actions are banned (H1). Use route() handlers." },
  { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "Property[key.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "Property[key.value='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (S3/H10).' },
  { selector: "AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]", message: 'innerHTML/outerHTML assignment is banned (S3/H10).' },
];

// C2: APP_KEY* is read only inside src/lib/crypto.
const appKey = [
  "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^APP_KEY/]",
  "MemberExpression[object.object.name='process'][object.property.name='env'][property.value=/^APP_KEY/]",
  "VariableDeclarator[init.object.name='process'][init.property.name='env'] > ObjectPattern > Property[key.name=/^APP_KEY/]",
].map((selector) => ({ selector, message: 'process.env.APP_KEY* is only readable in src/lib/crypto (C2).' }));

const config = [
  ...nextVitals,
  ...nextTs,
  { ignores: ['.next/**', 'node_modules/**', '.claude/**', 'coverage/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts'] },
  { rules: { 'no-restricted-syntax': ['error', ...banned, ...appKey] } },
  { files: ['src/lib/crypto/**'], rules: { 'no-restricted-syntax': ['error', ...banned] } },
];
export default config;
