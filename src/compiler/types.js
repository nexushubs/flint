// Flint's type model. Every type is interned, so two types are equal iff they are identical.
//
// A value of any type is represented by a fixed list of WebAssembly values ("slots"): a struct is
// simply its fields laid side by side, and an array is a (pointer, length) pair. Structs therefore
// live in wasm locals and are passed and returned by value at zero cost.

export const INT = { kind: 'int' };
export const FLOAT = { kind: 'float' };
export const BOOL = { kind: 'bool' };
export const VOID = { kind: 'void' };
export const STR = { kind: 'str' };
/** The type of an expression that already produced a diagnostic; compatible with everything. */
export const ERROR = { kind: 'error' };

const arrayTypes = new WeakMap();

export function arrayOf(elem) {
  let type = arrayTypes.get(elem);
  if (!type) {
    type = { kind: 'array', elem };
    arrayTypes.set(elem, type);
  }
  return type;
}

export function makeStruct(name) {
  return { kind: 'struct', name, fields: [], slots: [], leaves: [], size: 0 };
}

const ARRAY_LEAVES = [{ wasm: 'i32', offset: 0, path: '.ptr' }, { wasm: 'i32', offset: 4, path: '.len' }];

/** The scalar leaves of a type: wasm value type, byte offset within the in-memory layout, and a debug path. */
export function leavesOf(type) {
  switch (type.kind) {
    case 'int':
    case 'bool':
      return [{ wasm: 'i32', offset: 0, path: '' }];
    case 'float':
      return [{ wasm: 'f64', offset: 0, path: '' }];
    case 'array':
      return ARRAY_LEAVES;
    case 'struct':
      return type.leaves;
    default:
      return [];
  }
}

export function sizeOf(type) {
  switch (type.kind) {
    case 'int':
    case 'bool':
      return 4;
    case 'float':
    case 'array':
      return 8;
    case 'struct':
      return type.size;
    default:
      return 0;
  }
}

export function slotCount(type) {
  return leavesOf(type).length;
}

/** Computes field slot indices and byte offsets once all field types are known. */
export function layoutStruct(type) {
  let offset = 0;
  type.leaves = [];
  for (const field of type.fields) {
    field.slot = type.leaves.length;
    field.offset = offset;
    for (const leaf of leavesOf(field.type)) {
      type.leaves.push({ wasm: leaf.wasm, offset: offset + leaf.offset, path: `.${field.name}${leaf.path}` });
    }
    offset += sizeOf(field.type);
  }
  type.size = offset;
  type.slots = type.leaves.map((leaf) => leaf.wasm);
}

export const isNumeric = (type) => type === INT || type === FLOAT;

/** A struct made only of floats; arithmetic operators apply to these component-wise. */
export const isVector = (type) => type.kind === 'struct' && type.leaves.length > 0 && type.leaves.every((leaf) => leaf.wasm === 'f64');

export function typeName(type) {
  switch (type.kind) {
    case 'array':
      return `[${typeName(type.elem)}]`;
    case 'struct':
      return type.name;
    case 'str':
      return 'string';
    case 'error':
      return '{unknown}';
    default:
      return type.kind;
  }
}
