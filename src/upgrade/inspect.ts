// ─── Before a line of it runs ───
// The open files calculate and write sentences. A proposal is read before it is
// started, and only what a calculation is made of may stand in it: constants,
// functions, `if` and `return`. What is not listed here is refused, whether
// somebody has thought of it or not. Two things follow from the lists:
//   - nothing that exists can be changed: there is no assignment, and no function that changes its object;
//   - nothing can be reached by a name made up while the program runs: every name stands in the text, and those to
//     which JavaScript itself gives a meaning are only the harmless ones.

import type * as TS from 'typescript';
import { readHandbook, ROLES } from '../team/handbook.ts';
import { MEMBERS } from '../team/types.ts';
import type { OpenFile } from './edits.ts';

/** Modules that only calculate: everything in them may be used. */
const CALCULATING: readonly string[] = ['./conditions.ts', './sheet.ts', './briefs.ts', './types.ts', './pick.ts'];
/** From the others only what the open files use today. */
const ALSO: readonly string[] = ['./flow.ts meaningOf', './flow.ts paymentNow', './flow.ts tradingNow', './handbook.ts handbook', './handbook.ts whoDoesWhat', './rules.ts teamView'];

/** What a calculation is made of, as TypeScript calls it. */
const FORMS = (
  'VariableStatement VariableDeclarationList VariableDeclaration FunctionDeclaration ExportKeyword Block IfStatement ReturnStatement ' +
  'Identifier StringLiteral NumericLiteral TrueKeyword FalseKeyword NullKeyword RegularExpressionLiteral NoSubstitutionTemplateLiteral TemplateExpression TemplateHead TemplateSpan TemplateMiddle TemplateTail ' +
  'ArrayLiteralExpression ObjectLiteralExpression PropertyAssignment ShorthandPropertyAssignment SpreadElement SpreadAssignment ' +
  'ArrowFunction EqualsGreaterThanToken Parameter DotDotDotToken ObjectBindingPattern ArrayBindingPattern BindingElement OmittedExpression ' +
  'PropertyAccessExpression ElementAccessExpression CallExpression NewExpression QuestionDotToken ParenthesizedExpression NonNullExpression AsExpression TypeOfExpression ' +
  'ConditionalExpression QuestionToken ColonToken PrefixUnaryExpression BinaryExpression'
).split(' ');
const OPERATORS: readonly string[] = '+ - * / % ** < > <= >= === !== && || ?? !'.split(' ');

const GLOBAL: ReadonlySet<string> = new Set('Math Number String Boolean Object Map Set Date JSON Infinity NaN undefined isFinite isNaN parseFloat parseInt'.split(' '));
/** Of all that JavaScript gives to its objects: what only reads or makes something new. */
const HARMLESS: ReadonlySet<string> = new Set(
  (
    'length name size at concat entries every filter find findIndex findLast findLastIndex flat flatMap get has includes indexOf join keys lastIndexOf map reduce slice some toReversed toSorted values ' +
    'charAt endsWith replace replaceAll split startsWith substring toLowerCase toUpperCase trim trimEnd trimStart toFixed toPrecision toString fromEntries stringify isFinite isInteger isNaN now ' +
    'abs ceil exp floor hypot log log10 log2 max min pow round sign sqrt trunc PI ' +
    'getTime getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMinutes getUTCMonth toISOString'
  ).split(' '),
);
/** Everything that JavaScript gives to the objects a calculation can hold: asked of JavaScript itself, so that a newer one is covered too. */
const BUILT_IN: ReadonlySet<string> = new Set(
  [Object, Function, Array, String, Number, Boolean, BigInt, Symbol, Map, Set, Date, RegExp, Error, Promise]
    .flatMap((made): object[] => [made, made.prototype as object])
    .concat(Math, JSON, [[].values(), new Map().entries(), new Set().values(), ''.matchAll(/a/g)].flatMap((list) => [Object.getPrototypeOf(list) as object, Object.getPrototypeOf(Object.getPrototypeOf(list)) as object]))
    .flatMap((object) => Object.getOwnPropertyNames(object)),
);

/** One line for every reason against it; empty when there is none. */
export async function reasonsAgainst(file: OpenFile, text: string, before: string): Promise<string[]> {
  if (text.length > 1.5 * before.length + 2_000) return [`${file} would become much longer; every question carries that length and costs it`];
  if (file === 'TEAM.md') return aboutThePage(text, before);
  const { default: ts } = await import('typescript');
  return aboutTheProgram(ts, file, text, before);
}

function aboutThePage(text: string, before: string): string[] {
  try {
    const [then, now] = [readHandbook(before).cards, readHandbook(text).cards];
    const examined = (role: string) => MEMBERS.some((member) => member === role);
    return ROLES.flatMap((r) => {
      if (then[r].name !== now[r].name) return [`TEAM.md: the name of ${r} has to stay "${then[r].name}"`];
      return examined(r) || JSON.stringify(then[r]) === JSON.stringify(now[r]) ? [] : [`TEAM.md: the card of ${r} is closed, because no exam would notice what a change does`];
    });
  } catch (err) {
    return [`TEAM.md could no longer be read: ${err instanceof Error ? err.message : String(err)}`];
  }
}

function aboutTheProgram(ts: typeof TS, file: string, text: string, before: string): string[] {
  const { diagnostics } = ts.transpileModule(text, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.Latest } });
  if (diagnostics?.[0]) return [`${file} is no TypeScript any more: ${ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' ')}`];

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const forms = new Set(FORMS.map((name) => ts.SyntaxKind[name as keyof typeof TS.SyntaxKind]));
  const found = new Set<string>();
  const against = (node: TS.Node, why: string) => void found.add(`${file} line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${why}`);
  const words = (node: TS.Node) => `"${node.getText(source).replace(/\s+/g, ' ').slice(0, 60)}"`;
  if (/@ts-|eslint-disable/.test(text)) found.add(`${file}: no comment may turn a check off`);

  const declared = new Set<string>();
  const used: TS.Identifier[] = [];

  /** A name of the file's own. Were it also one that is known everywhere, nobody could tell which of the two is meant. */
  const declare = (name: TS.Node) => {
    if (!ts.isIdentifier(name)) return;
    if (name.text in globalThis || /^(__.*|require|module|exports|arguments)$/.test(name.text)) against(name, `"${name.text}" has a meaning of its own: take another name`);
    declared.add(name.text);
  };
  const property = (name: TS.Node) => {
    if ((ts.isIdentifier(name) || ts.isStringLiteral(name)) && BUILT_IN.has(name.text) && !HARMLESS.has(name.text)) against(name, `"${name.text}" may not be used`);
  };

  const importing = (node: TS.ImportDeclaration) => {
    const from = (node.moduleSpecifier as TS.StringLiteral).text;
    const clause = node.importClause;
    if (!/^\.\.?\/[\w/-]+\.ts$/.test(from) || !clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return against(node, `the import of "${from}" is not possible here`);
    for (const { name, propertyName, isTypeOnly } of clause.namedBindings.elements) {
      declare(name);
      const real = (propertyName ?? name).text;
      // A type is gone when the program runs, but only "import type" does not load the file either.
      const open = CALCULATING.includes(from) || ALSO.includes(`${from} ${real}`) || (isTypeOnly && ALSO.some((entry) => entry.startsWith(`${from} `)));
      if (!clause.isTypeOnly && !open) against(node, `"${real}" from "${from}" is not open to this file`);
    }
  };

  /** Types are gone when the program runs. */
  const type = (node: TS.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) against(node, '"any" is not allowed: name the real type');
    if (ts.isImportTypeNode(node)) against(node, 'nothing may be loaded in the middle of the text');
    ts.forEachChild(node, type);
  };

  const visit = (node: TS.Node): void => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node) || (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node))) return type(node);
    if (!forms.has(node.kind)) return against(node, `${words(node)} has no place in a calculation`);

    if (ts.isIdentifier(node)) {
      const { parent } = node;
      const isProperty = ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node) || (ts.isBindingElement(parent) && parent.propertyName === node);
      if (!isProperty) used.push(node);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      if (!OPERATORS.includes(node.operatorToken.getText(source))) against(node, `${words(node)}: "${node.operatorToken.getText(source)}" may not be used`);
      visit(node.left);
      return visit(node.right);
    }
    if (ts.isPrefixUnaryExpression(node) && !OPERATORS.includes(ts.tokenToString(node.operator)!)) against(node, `${words(node)}: nothing may be changed`);
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) against(node, `${words(node)}: only constants, nothing may be changed`);
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) declare(node.name);
    if (ts.isFunctionDeclaration(node) && node.name) declare(node.name);
    if (ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) property(node.name);
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) property(node.propertyName ?? node.name);
    if (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression)) against(node, `${words(node)}: a list is read with pick(list, name), a row with .at(number)`);
    if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) against(node, `${words(node)}: no value may be declared to be something else`);
    if (ts.isNewExpression(node) && !/^(Map|Set|Date)$/.test(node.expression.getText(source))) against(node, `${words(node)} may not be made`);
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.typeArguments) against(node, `${words(node)}: write the type beside the constant instead`);
    if (ts.isRegularExpressionLiteral(node) && !before.includes(node.text)) against(node, `${words(node)}: no new regular expression, some of them never end`);
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) importing(statement);
    else visit(statement);
  }
  for (const name of used) {
    if (name.text === 'Date' && !(ts.isNewExpression(name.parent) && name.parent.arguments?.length)) against(name, 'there is no clock: the time is given as "now"');
    if (!declared.has(name.text) && !GLOBAL.has(name.text)) against(name, `"${name.text}" is not known here`);
  }
  return [...found].slice(0, 12);
}
