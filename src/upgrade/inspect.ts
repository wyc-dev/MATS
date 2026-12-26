// ─── Before a line of it runs ───
// The open files calculate and write sentences; they need no file, no network
// and no other program. A proposal that reaches for any of these is refused by
// reading it, long before it is started.

import type * as TS from 'typescript';
import { readHandbook, ROLES } from '../team/handbook.ts';
import type { OpenFile } from './edits.ts';

/** Modules that only calculate: everything in them may be used. */
const CALCULATING: readonly string[] = ['./conditions.ts', './sheet.ts', './briefs.ts', './types.ts'];
/** From the others only what the open files use today. */
const ALSO: readonly string[] = ['./flow.ts meaningOf', './flow.ts paymentNow', './flow.ts tradingNow', './handbook.ts handbook', './handbook.ts whoDoesWhat', './rules.ts teamView'];

const KNOWN: ReadonlySet<string> = new Set(
  'Math Number String Boolean Array Object Map Set JSON Date Intl Error RegExp Infinity NaN undefined isFinite isNaN parseFloat parseInt'.split(' '),
);
/** Ways out of a calculation. Not even as the name of a property. */
const NEVER: ReadonlySet<string> = new Set(
  ('process global globalThis window self eval Function constructor prototype __proto__ __defineGetter__ __defineSetter__ require module exports Reflect Proxy Symbol ' +
    'fetch WebSocket XMLHttpRequest setTimeout setInterval setImmediate queueMicrotask WebAssembly Worker SharedArrayBuffer Atomics Buffer console navigator getPrototypeOf setPrototypeOf defineProperty defineProperties').split(' '),
);

/** One line for every reason against it; empty when there is none. */
export async function reasonsAgainst(file: OpenFile, text: string, before: string): Promise<string[]> {
  if (text.length > 1.5 * before.length + 2_000) return [`${file} would become much longer; every question carries that length and costs it`];
  if (file === 'TEAM.md') return aboutThePage(text, before);
  const { default: ts } = await import('typescript');
  return aboutTheProgram(ts, file, text);
}

function aboutThePage(text: string, before: string): string[] {
  try {
    const [then, now] = [readHandbook(before), readHandbook(text)];
    return ROLES.filter((r) => then.cards[r].name !== now.cards[r].name).map((r) => `TEAM.md: the name of ${r} has to stay "${then.cards[r].name}"`);
  } catch (err) {
    return [`TEAM.md could no longer be read: ${err instanceof Error ? err.message : String(err)}`];
  }
}

function aboutTheProgram(ts: typeof TS, file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const against = (node: TS.Node, why: string) => void found.add(`${file} line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${why}`);
  if (/@ts-|eslint-disable/.test(text)) found.add(`${file}: no comment may turn a check off`);

  const declared = new Set<string>();
  const used: TS.Identifier[] = [];

  const importing = (node: TS.ImportDeclaration) => {
    const from = (node.moduleSpecifier as TS.StringLiteral).text;
    const clause = node.importClause;
    if (!/^\.\.?\/[\w/-]+\.ts$/.test(from) || !clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return against(node, `the import of "${from}" is not possible here`);
    for (const { name, propertyName, isTypeOnly } of clause.namedBindings.elements) {
      declared.add(name.text);
      const real = (propertyName ?? name).getText(source);
      if (!clause.isTypeOnly && !isTypeOnly && !CALCULATING.includes(from) && !ALSO.includes(`${from} ${real}`)) against(node, `"${real}" from "${from}" is not open to this file`);
    }
  };

  const visit = (node: TS.Node): void => {
    if (ts.isImportDeclaration(node)) return importing(node);
    if (ts.isIdentifier(node) && NEVER.has(node.text)) against(node, `"${node.text}" may not be used`);
    if (node.kind === ts.SyntaxKind.AnyKeyword) against(node, '"any" is not allowed: name the real type');
    if (ts.isAsExpression(node) && [ts.SyntaxKind.UnknownKeyword, ts.SyntaxKind.NeverKeyword, ts.SyntaxKind.FunctionType].includes(node.type.kind)) against(node, 'no value may be declared to be something else');
    if (ts.isStringLiteralLike(node) && node.text === 'function') against(node, 'nothing may be tested for being a function');
    if (ts.isTypeAssertionExpression(node) || ts.isMetaProperty(node) || ts.isImportEqualsDeclaration(node)) against(node, 'this form is not allowed');
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) against(node, 'nothing may be loaded while the program runs');
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) against(node, 'nothing may be passed on from another file');
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && NEVER.has(node.argumentExpression.text)) against(node, `"${node.argumentExpression.text}" may not be used`);
    // Types are gone when the program runs.
    if (isType(ts, node)) return ts.forEachChild(node, visit);
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) && node.name && ts.isIdentifier(node.name)) declared.add(node.name.text);
    if (ts.isIdentifier(node) && isValue(ts, node)) used.push(node);
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements) {
    if (ts.isExpressionStatement(statement)) against(statement, 'nothing may happen by itself when the file is loaded');
    visit(statement);
  }
  for (const name of used) if (!declared.has(name.text) && !KNOWN.has(name.text)) against(name, `"${name.text}" is not known here`);
  return [...found].slice(0, 12);
}

const isType = (ts: typeof TS, node: TS.Node): boolean => ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node);

/** Not the name of a property, of a field, or of a type. */
function isValue(ts: typeof TS, node: TS.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) return parent.name !== node;
  if (ts.isBindingElement(parent)) return parent.initializer === node;
  for (let up: TS.Node | undefined = parent; up; up = up.parent) {
    if (isType(ts, up)) return false;
    if (ts.isStatement(up)) break;
  }
  return true;
}
