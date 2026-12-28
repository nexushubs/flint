# Flint language guide

A source file has declarations and executable statements. Semicolons end simple statements. Braces delimit blocks. Write comments with `//` or `/* … */`.

## Execution

The host runs top-level statements in order, then calls an optional `fn init()`. A program without a frame function is complete at that point. When present, `fn frame(t: float)` receives seconds since the start of the animation. `fn frame()` also works. The first frame is at zero. Pausing stops the playground clock.

```rust
let clicks = 0;
let held = false;
fn init() { screen(160, 100); }
fn frame() {
  if mouse_down() && !held {
    clicks += 1;
    print("click", clicks);
  }
  held = mouse_down();
  if held { pixel(int(mouse_x()), int(mouse_y()), rgb(1, 0.7, 0)); }
}
```

Functions can refer to later functions. Initialize global data before calling a function that reads it. Mutable globals begin with zeroed storage and receive their initial values when execution reaches the declaration.

## Values

| Type | Example | Meaning |
| --- | --- | --- |
| `int` | `let i = 0xFF;` | Signed 32-bit integer. Addition, subtraction and multiplication wrap. |
| `float` | `let u: float = 1;` | IEEE 754 double. Integers widen implicitly. |
| `bool` | `let valid = i > 0;` | Conditions require booleans. |
| `[T]` | `let row = [0; 32];` | Mutable array with fixed length and checked, zero-based indexing. |
| Named struct | `struct Pos { x: float, y: float }` | Value composed of fields. |

`let` introduces a mutable binding. `const` prevents rebinding but allows writes through an array reference. Variables need an initializer. Write explicit function parameter and return types. Omit the return type for procedures. Only named functions can be called. Names beginning with `__` belong to the runtime. `memory` is reserved as a module export.

```rust
struct Vec { x: float, y: float }
fn offset(p: Vec, d: Vec) -> Vec { return p + d * 2.0; }
let points = [Vec(1, 2), Vec(3, 4)];
let alias = points;
alias[0] = offset(points[0], Vec(2, 3));
print(points[0]); // Vec(5.0, 8.0)
```

Struct assignment copies the fields. Arrays inside the struct still refer to the same storage. The repeat expression `[value; count]` evaluates the value once, so repeating an array shares its rows. Initialize each row separately for independent storage. All-float structs support component-wise arithmetic and scalar multiplication, division, addition and subtraction.

## Control flow and numbers

Use `if … else`, `while`, `break`, `continue` and `return`. In `for i in lo..hi` the lower bound is inclusive and the upper bound is exclusive. Both are evaluated once. The loop variable is read-only. Functions may recurse but there is no tail-call guarantee.

Integer division truncates toward zero. Integer remainder follows the dividend. Integer division by zero and signed division overflow are errors. Floating-point division follows IEEE 754. `int(x)` truncates floats, saturates outside the integer range and maps NaN to zero. It also maps booleans to 0 or 1. Use `float(x)` to force floating-point arithmetic.

Precedence from tight to loose is field access, calls and indexing, unary `- ! ~`, then `* / %`, `+ -`, shifts, bitwise AND, XOR, OR, comparisons, logical AND, logical OR and the conditional expression `condition ? yes : no`. `>>` sign-extends and `>>>` shifts in zeros. Logical operators short-circuit. Arithmetic, shifts and bitwise operators support compound assignment.

## Host and library

- `screen(w, h)` allocates a fresh RGBA buffer. Use positive integer dimensions. `width()` and `height()` report its size.
- `rgb(r, g, b)` clamps channels to 0–1 and produces an opaque color. `pixel(x, y, color)` clips outside the screen. `clear(color)` fills it. Unwritten pixels start transparent.
- `mouse_x()` and `mouse_y()` use framebuffer coordinates from the top left. `mouse_down()` reports button state.
- `print(...)` separates arguments with spaces. Quoted string literals work as print arguments. Arrays print their element type and length. `len(a)` returns the length.
- `seed(n)`, `rand_int()`, `rand()` supply repeatable randomness. `rand()` is in [0, 1). `clock()` returns host milliseconds.
- Math functions include `abs min max sqrt floor ceil trunc round sign fract sin cos tan asin acos atan atan2 exp log pow`. Trigonometric arguments use radians.
- `clamp(x, lo, hi)`, `mix(a, b, t)`, `step(edge, x)` and `smoothstep(lo, hi, x)` help build gradients.

The playground reference is also available offline. [Return to Flint](../README.md)
