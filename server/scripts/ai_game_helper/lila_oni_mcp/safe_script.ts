import ts from 'typescript';
import { isDeepStrictEqual } from 'node:util';

/** 可执行脚本的资源上限。 */
const SCRIPT_LIMITS = {
  source: 16_000,
  input: 64_000,
  output: 64_000,
  steps: 20_000,
  milliseconds: 100,
  depth: 40,
  collection: 2_000,
} as const;
type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
type Env = Map<string, Value>;

/** 提供给缺氧助手的纯计算 TypeScript 编写指南。仅支持 solve(input) 函数、变量、条件、有限循环、数组/对象、算术及 Math.max/min/floor/ceil/round/abs。不得使用导入、全局对象或任意函数。示例：`function solve(input: any) { return input.oxygen - input.demand; }` */
export const SCRIPT_GUIDE =
  '编写 function solve(input) { return ...; }，仅做纯计算；支持变量、if、有限 for/while、数组/对象、算术和 Math.max/min/floor/ceil/round/abs。禁止导入、宿主 API、递归和其他函数调用。示例：function solve(input) { return input.oxygen - input.demand; }';

/** 执行受限纯计算 TypeScript 脚本；脚本语法由解释器逐节点执行，绝不交给宿主 JS 引擎执行。 */
export async function runSafeScript(source: string, input: unknown): Promise<unknown> {
  const src = String(source);
  const inputText = JSON.stringify(input);
  if (src.length > SCRIPT_LIMITS.source || inputText === undefined || inputText.length > SCRIPT_LIMITS.input)
    throw new Error('脚本或输入超出大小限制');
  const file = ts.createSourceFile('safe.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const allowed = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.SourceFile,
    ts.SyntaxKind.FunctionDeclaration,
    ts.SyntaxKind.Parameter,
    ts.SyntaxKind.Block,
    ts.SyntaxKind.ReturnStatement,
    ts.SyntaxKind.VariableStatement,
    ts.SyntaxKind.VariableDeclarationList,
    ts.SyntaxKind.VariableDeclaration,
    ts.SyntaxKind.Identifier,
    ts.SyntaxKind.TypeReference,
    ts.SyntaxKind.AnyKeyword,
    ts.SyntaxKind.NumberKeyword,
    ts.SyntaxKind.StringKeyword,
    ts.SyntaxKind.BooleanKeyword,
    ts.SyntaxKind.IfStatement,
    ts.SyntaxKind.ForStatement,
    ts.SyntaxKind.WhileStatement,
    ts.SyntaxKind.EmptyStatement,
    ts.SyntaxKind.ExpressionStatement,
    ts.SyntaxKind.ParenthesizedExpression,
    ts.SyntaxKind.NumericLiteral,
    ts.SyntaxKind.StringLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral,
    ts.SyntaxKind.TrueKeyword,
    ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword,
    ts.SyntaxKind.ArrayLiteralExpression,
    ts.SyntaxKind.ObjectLiteralExpression,
    ts.SyntaxKind.PropertyAssignment,
    ts.SyntaxKind.PropertyAccessExpression,
    ts.SyntaxKind.ElementAccessExpression,
    ts.SyntaxKind.PrefixUnaryExpression,
    ts.SyntaxKind.PostfixUnaryExpression,
    ts.SyntaxKind.BinaryExpression,
    ts.SyntaxKind.ConditionalExpression,
    ts.SyntaxKind.CallExpression,
    ts.SyntaxKind.CommaToken,
  ]);
  const preflight = (node: ts.Node, depth = 0): void => {
    if (depth > SCRIPT_LIMITS.depth) throw new Error('代码嵌套过深');
    if (ts.isFunctionDeclaration(node) && node.parent !== file) throw new Error('不允许嵌套函数');
    if (ts.isParameter(node) && node.name.getText(file) !== 'input') throw new Error('参数名必须是 input');
    if (ts.isStringLiteral(node) && ['constructor', '__proto__', 'prototype'].includes(node.text))
      throw new Error('禁止特殊属性');
    if (node.kind >= ts.SyntaxKind.FirstToken && node.kind <= ts.SyntaxKind.LastToken && !ts.isIdentifier(node)) return;
    if (!allowed.has(node.kind)) throw new Error(`脚本包含不允许的语法: ${ts.SyntaxKind[node.kind]}`);
    if (
      ts.isFunctionDeclaration(node) &&
      (node.name?.text !== 'solve' || node.parameters.length !== 1 || node.modifiers?.length)
    )
      throw new Error('仅允许无修饰符的 solve(input) 函数');
    if (
      ts.isParameter(node) &&
      (!ts.isIdentifier(node.name) || node.dotDotDotToken || node.initializer || node.questionToken)
    )
      throw new Error('参数格式不受支持');
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        !ts.isPropertyAccessExpression(callee) ||
        !ts.isIdentifier(callee.expression) ||
        callee.expression.text !== 'Math' ||
        !['max', 'min', 'floor', 'ceil', 'round', 'abs'].includes(callee.name.text) ||
        node.arguments.some(ts.isSpreadElement)
      )
        throw new Error('仅允许调用有限的 Math 函数');
    }
    if (ts.isPropertyAccessExpression(node) && ['__proto__', 'constructor', 'prototype'].includes(node.name.text))
      throw new Error('禁止特殊属性');
    if (
      ts.isIdentifier(node) &&
      [
        'eval',
        'Function',
        'globalThis',
        'process',
        'require',
        'module',
        'constructor',
        'prototype',
        '__proto__',
        'this',
      ].includes(node.text)
    )
      throw new Error('脚本包含禁止的全局或属性名称');
    ts.forEachChild(node, (child) => preflight(child, depth + 1));
  };
  preflight(file);
  // 仅请求内存源码的语法诊断，不解析 import、三斜线指令或类型库。
  const diagnostics = ts.transpileModule(src, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, noResolve: true, noLib: true, types: [] },
  }).diagnostics;
  if (diagnostics?.length) throw new Error('脚本语法错误');
  const fn =
    file.statements.length === 1 && ts.isFunctionDeclaration(file.statements[0]) ? file.statements[0] : undefined;
  if (!fn || fn.name?.text !== 'solve' || fn.parameters.length !== 1 || !fn.body)
    throw new Error('脚本必须声明 function solve(input)');
  let steps = 0;
  const started = Date.now();
  const tick = () => {
    if (++steps > SCRIPT_LIMITS.steps || Date.now() - started > SCRIPT_LIMITS.milliseconds)
      throw new Error('脚本超出计算资源限制');
  };
  const safeValue = (v: unknown): Value => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (Array.isArray(v)) {
      if (v.length > SCRIPT_LIMITS.collection) throw new Error('输入数组过大');
      return v.map(safeValue);
    }
    if (v && typeof v === 'object') {
      const o: Record<string, Value> = Object.create(null);
      for (const k of Object.keys(v)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error('禁止特殊属性');
        o[k] = safeValue((v as Record<string, unknown>)[k]);
      }
      return o;
    }
    throw new Error('输入只允许 JSON 数据');
  };
  const root: Env = new Map([[fn.parameters[0].name.getText(file), safeValue(JSON.parse(inputText))]]);
  const get = (env: Env, n: string): Value => {
    if (!env.has(n)) throw new Error(`未定义变量: ${n}`);
    return env.get(n)!;
  };
  const number = (v: Value): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('数值运算只接受有限数字');
    return v;
  };
  const concat = (a: Value, b: Value): string => {
    const x = String(a);
    const y = String(b);
    if (x.length + y.length > SCRIPT_LIMITS.output) throw new Error('字符串结果超出大小限制');
    return x + y;
  };
  /** 禁止对象和数组隐式转换。 */
  const keyOf = (value: Value) => {
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error('属性名必须为字符串或下标');
    return String(value);
  };
  const expr = (n: ts.Expression, env: Env, depth = 0): Value => {
    tick();
    if (depth > SCRIPT_LIMITS.depth) throw new Error('表达式嵌套过深');
    if (ts.isParenthesizedExpression(n)) return expr(n.expression, env, depth + 1);
    if (ts.isNumericLiteral(n)) return Number(n.text);
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (n.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(n)) return get(env, n.text);
    if (
      ts.isPostfixUnaryExpression(n) &&
      ts.isIdentifier(n.operand) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      const old = number(get(env, n.operand.text));
      env.set(n.operand.text, old + (n.operator === ts.SyntaxKind.PlusPlusToken ? 1 : -1));
      return old;
    }
    if (ts.isArrayLiteralExpression(n)) {
      if (n.elements.length > SCRIPT_LIMITS.collection) throw new Error('数组过大');
      return n.elements.map((x) => {
        if (ts.isSpreadElement(x)) throw new Error('禁止展开语法');
        return expr(x, env, depth + 1);
      });
    }
    if (ts.isObjectLiteralExpression(n)) {
      const o: Record<string, Value> = Object.create(null);
      for (const p of n.properties) {
        if (!ts.isPropertyAssignment(p) || (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name)))
          throw new Error('仅支持普通对象属性');
        const k = p.name.text;
        if (['__proto__', 'constructor', 'prototype'].includes(k)) throw new Error('禁止特殊属性');
        o[k] = expr(p.initializer, env, depth + 1);
      }
      return o;
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const o = expr(n.expression, env, depth + 1);
      const k = ts.isPropertyAccessExpression(n) ? n.name.text : keyOf(expr(n.argumentExpression!, env, depth + 1));
      if (['__proto__', 'constructor', 'prototype'].includes(k)) throw new Error('禁止特殊属性');
      if ((Array.isArray(o) || typeof o === 'string') && k === 'length') return o.length;
      if (Array.isArray(o) && /^\d+$/.test(k)) return o[Number(k)] ?? null;
      if (!o || typeof o !== 'object' || !Object.hasOwn(o, k)) return null;
      return (o as Record<string, Value>)[k];
    }
    if (ts.isPrefixUnaryExpression(n)) {
      const v = expr(n.operand, env, depth + 1);
      if (n.operator === ts.SyntaxKind.ExclamationToken) return !v;
      if (n.operator === ts.SyntaxKind.PlusToken) return number(v);
      if (n.operator === ts.SyntaxKind.MinusToken) return -number(v);
      throw new Error('不支持的一元运算');
    }
    if (ts.isBinaryExpression(n)) {
      const a = expr(n.left, env, depth + 1);
      if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return a ? expr(n.right, env, depth + 1) : a;
      if (n.operatorToken.kind === ts.SyntaxKind.BarBarToken) return a ? a : expr(n.right, env, depth + 1);
      const b = expr(n.right, env, depth + 1);
      switch (n.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken:
          if (typeof a === 'string' && typeof b === 'string') return concat(a, b);
          if (typeof a === 'number' && typeof b === 'number') return a + b;
          throw new Error('加法只接受两个字符串或两个数字');
        case ts.SyntaxKind.MinusToken:
          return number(a) - number(b);
        case ts.SyntaxKind.AsteriskToken:
          return number(a) * number(b);
        case ts.SyntaxKind.SlashToken:
          return number(a) / number(b);
        case ts.SyntaxKind.PercentToken:
          return number(a) % number(b);
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          return a === b;
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return a !== b;
        case ts.SyntaxKind.LessThanToken:
          return number(a) < number(b);
        case ts.SyntaxKind.LessThanEqualsToken:
          return number(a) <= number(b);
        case ts.SyntaxKind.GreaterThanToken:
          return number(a) > number(b);
        case ts.SyntaxKind.GreaterThanEqualsToken:
          return number(a) >= number(b);
        default:
          throw new Error('不支持的二元运算');
      }
    }
    if (ts.isConditionalExpression(n))
      return expr(n.condition, env, depth + 1) ? expr(n.whenTrue, env, depth + 1) : expr(n.whenFalse, env, depth + 1);
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.expression.getText(file) === 'Math'
    ) {
      const name = n.expression.name.text;
      const fns: Record<string, (...xs: number[]) => number> = {
        max: Math.max,
        min: Math.min,
        floor: Math.floor,
        ceil: Math.ceil,
        round: Math.round,
        abs: Math.abs,
      };
      const f = fns[name];
      if (!f || n.arguments.length > 32) throw new Error('不允许此函数');
      return f(...n.arguments.map((x) => number(expr(x, env, depth + 1))));
    }
    throw new Error(`不支持的表达式: ${ts.SyntaxKind[n.kind]}`);
  };
  type Flow = { returned: boolean; value: Value };
  const block = (s: ts.Statement, env: Env, depth = 0): Flow => {
    tick();
    if (depth > SCRIPT_LIMITS.depth) throw new Error('代码嵌套过深');
    if (ts.isBlock(s)) {
      for (const st of s.statements) {
        const r = block(st, env, depth + 1);
        if (r.returned) return r;
      }
      return { returned: false, value: null };
    }
    if (ts.isReturnStatement(s)) return { returned: true, value: s.expression ? expr(s.expression, env) : null };
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) throw new Error('变量需为简单名称并初始化');
        env.set(d.name.text, expr(d.initializer, env));
      }
      return { returned: false, value: null };
    }
    if (
      ts.isExpressionStatement(s) &&
      ts.isBinaryExpression(s.expression) &&
      s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(s.expression.left)
    ) {
      env.set(s.expression.left.text, expr(s.expression.right, env));
      return { returned: false, value: null };
    }
    if (ts.isExpressionStatement(s) && ts.isPostfixUnaryExpression(s.expression)) {
      expr(s.expression, env);
      return { returned: false, value: null };
    }
    if (ts.isIfStatement(s))
      return block(
        expr(s.expression, env) ? s.thenStatement : (s.elseStatement ?? ts.factory.createEmptyStatement()),
        env,
        depth + 1,
      );
    if (ts.isForStatement(s) || ts.isWhileStatement(s)) {
      const local = env;
      if (ts.isForStatement(s) && s.initializer) {
        if (ts.isVariableDeclarationList(s.initializer)) {
          for (const d of s.initializer.declarations)
            if (ts.isIdentifier(d.name) && d.initializer) local.set(d.name.text, expr(d.initializer, local));
            else throw new Error('循环变量无效');
        } else expr(s.initializer, local);
      }
      for (let i = 0; i < SCRIPT_LIMITS.steps; i++) {
        if (ts.isForStatement(s) ? s.condition && !expr(s.condition, local) : !expr(s.expression, local)) break;
        const r = block(s.statement, local, depth + 1);
        if (r.returned) return r;
        if (ts.isForStatement(s) && s.incrementor) block(ts.factory.createExpressionStatement(s.incrementor), local);
      }
      return { returned: false, value: null };
    }
    if (ts.isEmptyStatement(s)) return { returned: false, value: null };
    throw new Error(`不支持的语句: ${ts.SyntaxKind[s.kind]}`);
  };
  const result = block(fn.body, root);
  if (!result.returned) throw new Error('solve 必须返回结果');
  // 嵌套的重复引用可能展开成指数大小。必须在序列化之前按展开长度扣预算。
  let remaining = SCRIPT_LIMITS.output;
  function measure(value: Value, depth: number) {
    tick();
    if (depth > SCRIPT_LIMITS.depth || --remaining < 0) throw new Error('输出超出大小限制');
    if (typeof value === 'number') number(value);
    if (typeof value === 'string') remaining -= value.length;
    if (value && typeof value === 'object')
      for (const key of Object.keys(value)) {
        remaining -= key.length;
        measure((value as Record<string, Value>)[key], depth + 1);
      }
    if (remaining < 0) throw new Error('输出超出大小限制');
  }
  measure(result.value, 0);
  const output = JSON.stringify(result.value);
  if (output === undefined || output.length > SCRIPT_LIMITS.output) throw new Error('输出超出大小限制');
  return JSON.parse(output);
}

/** 用至少两个输入不同的独立示例核验脚本输出。 */
export async function verifyScript(source: string, examples: { input: unknown; expected: unknown }[]): Promise<void> {
  if (
    !Array.isArray(examples) ||
    examples.length < 2 ||
    examples.every((x) => isDeepStrictEqual(x.input, examples[0].input))
  )
    throw new Error('至少需要两个不同输入的测试用例');
  for (const example of examples) {
    const actual = await runSafeScript(source, example.input);
    if (!isDeepStrictEqual(actual, example.expected)) throw new Error('脚本示例核验失败');
  }
}
