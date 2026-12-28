import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, formatDiagnostic } from '../src/compiler/index.js';
import { diagnose } from './helpers.js';

/** Each case: source, expected message (regex), and the `line:col` it must be reported at. */
function expectErrors(cases) {
  for (const [source, pattern, at, hint] of cases) {
    const diags = diagnose(source);
    const found = diags.find((d) => pattern.test(d.message));
    assert.ok(found, `no diagnostic matching ${pattern} for:\n${source}\ngot: ${diags.map((d) => d.message).join(' | ')}`);
    if (at) assert.equal(`${found.line}:${found.col}`, at, `position of "${found.message}" in:\n${source}`);
    if (hint) assert.match(found.hint ?? '', hint, `hint of "${found.message}"`);
    assert.equal(diags.length, 1, `expected exactly one diagnostic for:\n${source}\ngot: ${diags.map((d) => d.message).join(' | ')}`);
  }
}

test('syntax errors', () => {
  expectErrors([
    ['let x = 1', /expected `;`/, '1:10'],
    ['let x = 1\nlet y = 2;', /expected `;`/, '1:10'],
    ['let = 5;', /expected a variable name, found `=`/, '1:5'],
    ['let x;', /bindings must be initialised/, '1:6'],
    ['fn f( { }', /expected a parameter name/, '1:7'],
    ['fn f(a) { }', /a type for parameter `a`/, '1:7'],
    ['fn f() {\n  let x = (1 + 2;\n}', /expected `\)`/, '2:17'],
    ['fn f() {\n  let x = 1;\n', /this `\{` is never closed/, '1:8'],
    ['let x = 1 +;', /expected an expression, found `;`/, '1:12'],
    ['let x = ;', /expected an expression/, '1:9'],
    ['if x = 1 { }', /expected `\{`, found `=`/, '1:6', /use `==`/],
    ['for i in 0 { }', /loops iterate over a range/, '1:12'],
    ['fn f() { fn g() { } }', /functions can only be declared at the top level/, '1:10'],
    ['let x = f(1)(2);', /only named functions can be called/, '1:13'],
    ['let x = 1 ? 2;', /to complete the `\?:` expression/, '1:14'],
    ['}', /expected an expression, found `}`/, '1:1'],
    ['let s = "abc;', /unterminated string/, '1:9'],
    ['let x = 3 $ 4;', /unexpected character `\$`/, '1:11'],
  ]);
});

test('the parser recovers and reports independent errors together', () => {
  const diags = diagnose('let a = ;\nlet b = 2;\nfn f() { return 1 +; }\nlet c = (3;\n');
  assert.deepEqual(diags.map((d) => d.line), [1, 3, 4]);
});

test('name resolution errors', () => {
  expectErrors([
    ['let x = y;', /undefined variable `y`/, '1:9'],
    ['let count = 1;\nlet x = cuont + 1;', /undefined variable `cuont`/, '2:9', /did you mean `count`\?/],
    ['let x = foo(1);', /undefined function `foo`/, '1:9'],
    ['let x = sqt(2.0);', /undefined function `sqt`/, '1:9', /did you mean `sqrt`\?/],
    ['let x = clmap(2.0, 0, 1);', /undefined function `clmap`/, '1:9', /did you mean `clamp`\?/],
    ['let x: Vec = 1;', /unknown type `Vec`/, '1:8'],
    ['struct Vec2 { x: float }\nlet v: Vec3 = Vec2(1);', /unknown type `Vec3`/, '2:8', /did you mean `Vec2`\?/],
    ['let x = 1;\nlet x = 2;', /`x` is already declared in this scope/, '2:5'],
    ['fn f() { }\nfn f() { }', /function `f` is already defined/, '2:4'],
    ['fn f(a: int, a: int) { }', /parameter `a` is declared more than once/, '1:14'],
    ['struct S { a: int, a: int }', /field `a` is declared more than once/, '1:20'],
    ['struct S { a: int }\nstruct S { b: int }', /struct `S` is already defined/, '2:8'],
    ['fn sqrt(x: float) -> float { return x; }', /`sqrt` is a built-in function/, '1:4'],
    ['let x = sqrt;', /undefined variable `sqrt`/, '1:9', /call it with `sqrt\(\.\.\.\)`/],
    ['let n = 1;\nlet x = n(2);', /undefined function `n`/, '2:9', /`n` is a variable/],
    ['let __x = 1;', /`__x` is a reserved name/, '1:5'],
    ['let x = __w;', /undefined variable `__w`/, '1:9'],
    ['__alloc(4);', /undefined function `__alloc`/, '1:1'],
    ['fn f() { let inner = 1; }\nlet y = inner;', /undefined variable `inner`/, '2:9'],
    ['let a = b;\nlet b = 1;', /undefined variable `b`/, '1:9'],
  ]);
});

test('type errors', () => {
  expectErrors([
    ['let x: int = 1.5;', /expected `int`, found `float`/, '1:14', /int\(\.\.\.\)/],
    ['let x: bool = 1;', /expected `bool`, found `int`/, '1:15'],
    ['let x = 1 + true;', /operator `\+` cannot be applied to `int` and `bool`/, '1:9'],
    ['let x = true && 1;', /operator `&&` cannot be applied to `bool` and `int`/, '1:9'],
    ['let x = 1.5 & 2;', /operator `&` cannot be applied to `float` and `int`/, '1:9'],
    ['let x = true & false;', /operator `&` cannot be applied/, '1:9', /use `&&`/],
    ['let x = -true;', /operator `-` cannot be applied to `bool`/, '1:9'],
    ['let x = !1;', /operator `!` cannot be applied to `int`/, '1:9'],
    ['let x = ~1.5;', /operator `~` cannot be applied to `float`/, '1:9'],
    ['if 1 { }', /expected a `bool` condition, found `int`/, '1:4', /not implicitly truthy/],
    ['while 1.0 { }', /expected a `bool` condition, found `float`/, '1:7'],
    ['let x = 1 ? 2 : 3;', /expected a `bool` condition/, '1:9'],
    ['let x = true ? 1 : false;', /branches of `\?:` have different types: `int` and `bool`/, '1:9'],
    ['fn f() -> int { return 1.5; }', /expected `int`, found `float`/, '1:24'],
    ['fn f() -> int { return; }', /must return a `int`/, '1:17'],
    ['fn f() { return 1; }', /does not return a value/, '1:17'],
    ['fn f() -> int { }', /does not return a value on every path/, '1:4'],
    ['fn f(n: int) -> int { if n > 0 { return 1; } }', /does not return a value on every path/, '1:4'],
    ['fn f(n: int) -> int { while n > 0 { return 1; } }', /does not return a value on every path/, '1:4'],
    ['fn f() -> int { while true { break; } }', /does not return a value on every path/, '1:4'],
    ['fn f() { }\nlet x = f();', /`f` does not return a value/, '2:9'],
    ['fn f(a: int) { }\nf(1, 2);', /`f` takes 1 argument, but 2 were given/, '2:1'],
    ['fn f(a: int, b: int) { }\nf(1);', /`f` takes 2 arguments, but 1 was given/, '2:1'],
    ['fn f(a: int) { }\nf(1.5);', /expected `int`, found `float`/, '2:3'],
    ['let x = sqrt(true);', /expected `float`, found `bool`/, '1:14'],
    ['let x = sqrt(1, 2);', /`sqrt` takes 1 argument, but 2 were given/, '1:9'],
    ['let x = min(1, true);', /`min` expects two numbers, found `int` and `bool`/, '1:9'],
    ['let x = len(5);', /`len` expects an array, found `int`/, '1:13'],
    ['let x = float(true);', /cannot convert `bool` to `float`/, '1:15'],
    ['pixel(1.5, 2, 3);', /expected `int`, found `float`/, '1:7'],
    ['let s = "hi";', /strings can only be used as arguments to `print`/, '1:9'],
    ['for i in 0..2.5 { }', /range bounds must be `int`, found `float`/, '1:13'],
    ['let x = 1 / 0;', /division by zero/, '1:9'],
    ['const Z = 0;\nlet x = 5 % Z;', /division by zero/, '2:9'],
    ['1 + 2;', /this expression has no effect/, '1:1'],
    ['fn frame(t: int) { }', /`frame` must be declared as/, '1:4'],
    ['fn init(n: int) { }', /`init` must be declared as `fn init\(\)`/, '1:4'],
  ]);
});

test('struct and array errors', () => {
  expectErrors([
    ['struct V { x: float, y: float }\nlet v = V(1);', /struct `V` has 2 fields, but 1 was given/, '2:9'],
    ['struct V { x: float, y: float }\nlet v = V(1, true);', /expected `float`, found `bool`/, '2:14'],
    ['struct V { x: float, y: float }\nlet v = V(1, 2);\nlet z = v.z;', /struct `V` has no field `z`/, '3:11', /its fields are `x`, `y`/],
    ['struct V { width: float }\nlet v = V(1);\nlet z = v.widht;', /has no field `widht`/, '3:11', /did you mean `width`\?/],
    ['let x = 5;\nlet y = x.field;', /type `int` has no fields/, '2:11'],
    ['let a = [1, 2];\nlet n = a.len;', /type `\[int\]` has no fields/, '2:11', /use `len\(array\)`/],
    ['struct P { id: int }\nlet a = P(1) + P(2);', /operator `\+` cannot be applied to `P` and `P`/, '2:9', /fields are all `float`/],
    ['struct A { x: float }\nstruct B { x: float }\nlet c = A(1) + B(2);', /cannot be applied to `A` and `B`/, '3:9'],
    ['struct V { x: float }\nlet c = V(1) == V(1);', /operator `==` cannot be applied to `V` and `V`/, '2:9'],
    ['struct Node { next: Node }', /struct `Node` contains itself/, '1:8', /use an array/],
    ['struct A { b: B }\nstruct B { a: A }', /contains itself \(A -> B -> A\)/, '1:8'],
    ['struct E { }', /must have at least one field/, '1:8'],
    ['let a = [];', /cannot infer the element type of an empty array/, '1:9'],
    ['let a = [1, true];', /expected `int`, found `bool`/, '1:13'],
    ['let a = [0; 2.5];', /array length must be `int`/, '1:13'],
    ['let a = [1, 2];\nlet x = a[1.0];', /array index must be `int`, found `float`/, '2:11'],
    ['let x = 5;\nlet y = x[0];', /cannot index into a value of type `int`/, '2:9'],
    ['let a = [1, 2];\nlet b: [float] = a;', /expected `\[float\]`, found `\[int\]`/, '2:18'],
  ]);
});

test('assignment errors', () => {
  expectErrors([
    ['const N = 5;\nN = 6;', /cannot assign to constant `N`/, '2:1'],
    ['struct V { x: float }\nconst v = V(1);\nv.x = 2;', /cannot assign to constant `v`/, '3:1'],
    ['for i in 0..3 { i = 5; }', /cannot assign to loop variable `i`/, '1:17'],
    ['fn f() -> int { return 1; }\nf() = 2;', /cannot assign to this expression/, '2:1'],
    ['struct V { x: float }\nfn f() -> V { return V(1); }\nf().x = 2;', /cannot assign to this expression/, '3:1'],
    ['let x = 1;\nx = 1.5;', /expected `int`, found `float`/, '2:5'],
    ['let x = 1;\nx += 1.5;', /cannot assign `float` to `int`/, '2:6', /int\(\.\.\.\)/],
    ['let x = 1.5;\nx <<= 2;', /operator `<<` cannot be applied to `float` and `int`/, '2:1'],
    ['let x = true;\nx += 1;', /operator `\+` cannot be applied to `bool` and `int`/, '2:1'],
    ['break;', /`break` can only be used inside a loop/, '1:1'],
    ['fn f() { continue; }', /`continue` can only be used inside a loop/, '1:10'],
    ['return;', /`return` can only be used inside a function/, '1:1'],
  ]);
});

test('constant array elements can still be written through a const binding', () => {
  assert.equal(compile('const a = [1, 2];\na[0] = 5;').ok, true);
});

test('one mistake produces one diagnostic, not a cascade', () => {
  const diags = diagnose('let x = undefined_thing;\nlet y = x + 1;\nlet z = y * x;\nfn f(a: Missing) -> int { return a + 1; }');
  assert.deepEqual(diags.map((d) => d.message), ['undefined variable `undefined_thing`', 'unknown type `Missing`']);
});

test('diagnostics render with a source excerpt and caret', () => {
  const result = compile('fn main() {\n  let total: int = 2.5 * 4;\n}\n');
  assert.equal(formatDiagnostic(result.diagnostics[0], result.file, { filename: 'demo.flint' }), [
    'error: expected `int`, found `float`',
    ' --> demo.flint:2:20',
    '  |',
    '2 |   let total: int = 2.5 * 4;',
    '  |                    ^^^^^^^',
    '  = hint: convert explicitly with `int(...)`',
  ].join('\n'));
});
