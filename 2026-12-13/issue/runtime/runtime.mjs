// Evaluate the computation portion of an already validated market model.

const DECIMAL = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/;
const RATIONAL_DIGITS = 512;
const RATIONAL_LIMIT = 10n ** BigInt(RATIONAL_DIGITS);
const OUTPUT_SCALE = 1_000_000_000_000n;
const ZERO = [0n, 1n];

function magnitude(value) {
  return value < 0n ? -value : value;
}

function gcd(first, second) {
  while (second !== 0n) {
    [first, second] = [second, first % second];
  }
  return first;
}

function rational(numerator, denominator) {
  if (numerator === 0n) return ZERO;
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  if (denominator === 1n) return [numerator, denominator];
  const divisor = gcd(magnitude(numerator), denominator);
  return [numerator / divisor, denominator / divisor];
}

function readDecimal(raw, label) {
  const match = typeof raw === "string" && raw.length <= 50 && DECIMAL.exec(raw);
  if (!match || match[0] !== raw) {
    throw new TypeError(`${label} must be a decimal string`);
  }
  const [, sign, integer, fraction = ""] = match;
  if (integer.length + fraction.length > 48) {
    throw new RangeError(`${label} exceeds 48 digits`);
  }
  const numerator = BigInt(sign + integer + fraction);
  const suffix = fraction.replace(/0+$/, "");
  const normalized = numerator === 0n ? "0" : sign + integer + (suffix ? "." + suffix : "");
  return {number: rational(numerator, 10n ** BigInt(fraction.length)), normalized};
}

function toOutput([numerator, denominator]) {
  if (denominator === 1n) return numerator.toString();
  const scaled = magnitude(numerator) * OUTPUT_SCALE;
  let rounded = scaled / denominator;
  if ((scaled % denominator) * 2n >= denominator) rounded += 1n;
  if (rounded === 0n) return "0";

  const digits = rounded.toString().padStart(13, "0");
  const integer = digits.slice(0, -12);
  const fraction = digits.slice(-12).replace(/0+$/, "");
  return (numerator < 0n ? "-" : "") + integer + (fraction ? "." + fraction : "");
}

function compare([left, leftScale], [right, rightScale]) {
  const difference = left * rightScale - right * leftScale;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function add([left, leftScale], [right, rightScale]) {
  return rational(left * rightScale + right * leftScale, leftScale * rightScale);
}

function subtract([left, leftScale], [right, rightScale]) {
  return rational(left * rightScale - right * leftScale, leftScale * rightScale);
}

function multiply([left, leftScale], [right, rightScale]) {
  return rational(left * right, leftScale * rightScale);
}

function divide([left, leftScale], [right, rightScale], nodeId) {
  if (right === 0n) throw new RangeError(`division by zero at node ${nodeId}`);
  return rational(left * rightScale, leftScale * right);
}

function bounded(value, nodeId) {
  if (magnitude(value[0]) >= RATIONAL_LIMIT || value[1] >= RATIONAL_LIMIT) {
    throw new RangeError(`node ${nodeId} exceeds ${RATIONAL_DIGITS}-digit rational limit`);
  }
  return value;
}

function boundedSum(args, nodeId) {
  return args.reduce((total, value) => bounded(add(total, value), nodeId), ZERO);
}

const operations = new Map([
  ["add", boundedSum],
  ["min", (args) => args.reduce((left, right) => compare(left, right) <= 0 ? left : right)],
  ["max", (args) => args.reduce((left, right) => compare(left, right) >= 0 ? left : right)],
  ["sub", ([left, right]) => subtract(left, right)],
  ["mul", ([left, right]) => multiply(left, right)],
  ["div", ([left, right], nodeId) => divide(left, right, nodeId)],
  ["abs", ([[numerator, denominator]]) => [magnitude(numerator), denominator]],
  ["neg", ([[numerator, denominator]]) => [-numerator, denominator]],
]);

function readParameter(parameter, raw) {
  const label = `parameter ${parameter.id}`;
  if (parameter.kind === "number") {
    const result = readDecimal(raw, label);
    if (compare(result.number, parameter.min) < 0 || compare(result.number, parameter.max) > 0) {
      throw new RangeError(`${label} is outside its bounds`);
    }
    return result;
  }

  if (parameter.kind === "choice") {
    if (typeof raw !== "string" || !parameter.options.has(raw)) {
      throw new TypeError(`${label} has an invalid choice`);
    }
    return {normalized: raw};
  }

  if (!Array.isArray(raw) || !raw.length || raw.length > parameter.options.size) {
    throw new TypeError(`${label} requires a nonempty subset`);
  }
  const selected = new Set();
  for (let index = 0; index < raw.length; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(raw, String(index));
    const item = entry?.value;
    if (typeof item !== "string" || !parameter.options.has(item) || selected.has(item)) {
      throw new TypeError(`${label} has an invalid or duplicate subset member`);
    }
    selected.add(item);
  }
  return {normalized: [...parameter.options].filter((item) => selected.has(item))};
}

function compileParameter(id, definition) {
  const parameter = {id, kind: definition.kind};
  if (definition.kind === "number") {
    parameter.min = readDecimal(definition.min, `minimum for ${id}`).number;
    parameter.max = readDecimal(definition.max, `maximum for ${id}`).number;
  } else {
    parameter.options = new Set(Object.keys(definition.options).sort());
  }
  parameter.default = readParameter(parameter, definition.default);
  return parameter;
}

function parameterState(parameters, overrides) {
  overrides ??= {};
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new TypeError("overrides must be an object");
  }
  const prototype = Object.getPrototypeOf(overrides);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("overrides must be a plain object");
  }

  const state = new Map();
  for (const key of Reflect.ownKeys(overrides)) {
    if (!parameters.has(key)) throw new TypeError(`unknown override ${String(key)}`);
    const entry = Object.getOwnPropertyDescriptor(overrides, key);
    if (!Object.hasOwn(entry, "value")) throw new TypeError(`override ${key} must be a value`);
    state.set(key, readParameter(parameters.get(key), entry.value));
  }
  for (const [key, parameter] of parameters) {
    if (!state.has(key)) state.set(key, parameter.default);
  }
  return state;
}

function compileNode(id, definition) {
  if (Object.hasOwn(definition, "value") || Object.hasOwn(definition, "constant")) {
    const {number} = readDecimal(definition.value ?? definition.constant, `node ${id}`);
    return {id, number, formatted: toOutput(number), references: []};
  }
  if (Object.hasOwn(definition, "parameter")) {
    return {id, parameter: definition.parameter, references: []};
  }
  const {op, selector} = definition;
  if (op === "choose" || op === "sum_selected") {
    const terms = new Map(Object.entries(definition.terms));
    return {id, op, selector, terms, references: [...terms.values()]};
  }
  const compute = operations.get(op);
  if (!compute) throw new TypeError(`unknown operation ${op} at node ${id}`);
  return {id, compute, references: [...definition.args]};
}

function dependencyOrder(nodes) {
  const dependentIds = new Map([...nodes.keys()].map((id) => [id, []]));
  const unresolved = new Map();
  const ordered = [];
  for (const node of nodes.values()) {
    unresolved.set(node.id, node.references.length);
    if (!node.references.length) ordered.push(node);
    for (const reference of node.references) {
      const dependents = dependentIds.get(reference);
      if (!dependents) throw new TypeError(`unknown input ${reference} at node ${node.id}`);
      dependents.push(node.id);
    }
  }
  for (let index = 0; index < ordered.length; index += 1) {
    for (const id of dependentIds.get(ordered[index].id)) {
      const count = unresolved.get(id) - 1;
      unresolved.set(id, count);
      if (count === 0) ordered.push(nodes.get(id));
    }
  }
  if (ordered.length !== nodes.size) throw new TypeError("model contains a dependency cycle");
  return ordered;
}

function invariantPlan(ordered) {
  const fixed = new Map();
  const varying = [];
  for (const node of ordered) {
    if (node.number) {
      fixed.set(node.id, node.number);
    } else if (node.parameter !== undefined || node.terms ||
               !node.references.every((id) => fixed.has(id))) {
      varying.push(node);
    } else {
      const number = bounded(node.compute(node.references.map((id) => fixed.get(id)), node.id), node.id);
      fixed.set(node.id, number);
      node.formatted = toOutput(number);
    }
  }
  return {fixed, varying};
}

export function prepare(model) {
  if (Object.hasOwn(model.presets ?? {}, "default")) {
    throw new TypeError("Reserved preset name 'default'");
  }
  const parameters = new Map(Object.entries(model.parameters).map(
    ([id, definition]) => [id, compileParameter(id, definition)],
  ));
  const nodes = new Map(Object.entries(model.nodes).map(
    ([id, definition]) => [id, compileNode(id, definition)],
  ));
  const ordered = dependencyOrder(nodes);
  const rows = model.rows.map(({id, dimensions, values}) => ({
    id, dimensions: Object.entries(dimensions), values: Object.entries(values),
  }));
  // Build the invariant values on first use. Each evaluation owns its numbers map
  // and returns its own arrays, including dependencies of invariant nodes.
  let plan;

  return (overrides = {}) => {
    const state = parameterState(parameters, overrides);
    const {fixed, varying} = plan ??= invariantPlan(ordered);
    const numeric = new Map(fixed);
    const selectedDependencies = new Map();
    for (const node of varying) {
      let result;
      if (node.parameter !== undefined) {
        result = state.get(node.parameter).number;
      } else if (node.terms) {
        const selection = state.get(node.selector).normalized;
        if (node.op === "choose") {
          const reference = node.terms.get(selection);
          selectedDependencies.set(node.id, [reference]);
          result = numeric.get(reference);
        } else {
          const active = selection.map((option) => node.terms.get(option));
          selectedDependencies.set(node.id, active);
          result = boundedSum(active.map((id) => numeric.get(id)), node.id);
        }
      } else {
        result = node.compute(node.references.map((id) => numeric.get(id)), node.id);
      }
      numeric.set(node.id, bounded(result, node.id));
    }

    const values = Object.fromEntries([...nodes.values()].map((node) => [
      node.id, node.formatted ?? toOutput(numeric.get(node.id)),
    ]));
    return {
      parameters: Object.fromEntries([...parameters.keys()].map((id) => {
        const {normalized} = state.get(id);
        return [id, Array.isArray(normalized) ? [...normalized] : normalized];
      })),
      values,
      dependencies: Object.fromEntries([...nodes.values()].map((node) => [
        node.id, selectedDependencies.get(node.id) ?? [...node.references],
      ])),
      rows: rows.map((row) => ({
        id: row.id,
        dimensions: Object.fromEntries(row.dimensions),
        values: Object.fromEntries(row.values.map(([column, node]) => [column, values[node]])),
      })),
    };
  };
}

export function evaluate(model, overrides = {}) {
  return prepare(model)(overrides);
}
