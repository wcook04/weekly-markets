// Headless helpers for inspecting calculation snapshots.
import {prepare} from './runtime.mjs';

function sourceIds(model, node) {
  const parameter = node.parameter ?? node.selector;
  const parameterSources = parameter ? model.parameters[parameter].sources : undefined;
  return [...new Set([...(node.sources ?? []), ...(parameterSources ?? [])])];
}

function describeNode(model, result, id) {
  const node = model.nodes[id];
  const value = result.values[id];
  const authored = node.parameter ? result.parameters[node.parameter] : node.value ?? node.constant;
  return {
    id,
    label: node.label,
    unit: node.unit,
    value,
    ...(authored !== undefined && authored !== value && {input_value: authored}),
  };
}

function describeSelection(model, node, selection) {
  const {selector, terms} = node;
  const {kind, options} = model.parameters[selector];
  const validShape = kind === 'choice' ? typeof selection === 'string' : Array.isArray(selection);
  if (!validShape) throw new TypeError(`Invalid selection for ${selector}`);
  const selected = new Set(Array.isArray(selection) ? selection : [selection]);
  const active = [];
  const excluded = [];
  for (const key of Object.keys(options).sort()) {
    const operand = terms[key];
    const detail = {
      id: key,
      label: options[key],
      node: operand,
      operand_label: model.nodes[operand].label,
    };
    (selected.has(key) ? active : excluded).push(detail);
  }
  const count = Array.isArray(selection) ? selection.length : 1;
  if (!count || active.length !== count) throw new TypeError(`Invalid selection for ${selector}`);
  return {parameter: selector, active, excluded};
}

export function openCalculation(model) {
  const run = prepare(model);
  const rows = new Map(model.rows.map(row => [row.id, row]));

  function locate(row, column) {
    const cells = rows.get(row)?.values;
    const id = cells && Object.hasOwn(cells, column) ? cells[column] : undefined;
    if (typeof id !== 'string' || !Object.hasOwn(model.nodes, id)) {
      throw new Error('Unknown output cell');
    }
    return id;
  }

  function explain(result, row, column) {
    const root = locate(row, column);
    const steps = [];
    const sources = new Set();
    const parameters = new Map();
    const visited = new Set();
    const stack = [[root, false]];

    while (stack.length) {
      const [id, ready] = stack.pop();
      if (visited.has(id)) continue;
      const node = model.nodes[id];
      const inputs = result?.dependencies?.[id];
      const value = result?.values?.[id];
      const parameter = node.parameter ?? node.selector;
      const parameterInfo = parameter ? model.parameters[parameter] : undefined;
      const rawSelection = parameter ? result?.parameters?.[parameter] : undefined;
      const selection = Array.isArray(rawSelection) ? [...rawSelection] : rawSelection;
      const selectionDetail = node.selector && selection !== undefined
        ? describeSelection(model, node, selection)
        : undefined;
      const expected = selectionDetail?.active.map(option => option.node) ?? node.args ?? [];
      if (typeof value !== 'string' || (parameter && selection === undefined) ||
          (!node.selector && parameter && typeof selection !== 'string') || !Array.isArray(inputs) ||
          inputs.length !== expected.length || expected.some((input, index) => inputs[index] !== input)) {
        throw new TypeError(`Invalid calculation result at node ${id}`);
      }

      if (!ready) {
        stack.push([id, true]);
        for (let index = inputs.length - 1; index >= 0; index -= 1) {
          stack.push([inputs[index], false]);
        }
        continue;
      }

      visited.add(id);
      if (parameterInfo && !parameters.has(parameter)) {
        const {kind, label, unit, description, sources} = parameterInfo;
        parameters.set(parameter, {kind, label, unit, description, sources: [...(sources ?? [])],
          value: Array.isArray(selection) ? [...selection] : selection});
      }
      const refs = sourceIds(model, node);
      for (const ref of refs) sources.add(ref);
      steps.push({
        ...describeNode(model, result, id),
        operation: node.op ?? (node.parameter ? 'parameter' : node.constant !== undefined ? 'constant' : 'observation'),
        inputs: [...inputs],
        operands: inputs.map(input => describeNode(model, result, input)),
        sources: refs,
        reason: node.reason ?? node.description,
        parameter,
        selection,
        ...(selectionDetail && {selection_detail: selectionDetail}),
      });
    }

    return {root, steps, sources: [...sources], parameters: Object.fromEntries(parameters)};
  }

  function impact(sourceId, result = run()) {
    const ids = Object.keys(model.nodes);
    const affected = new Set(ids.filter(id => sourceIds(model, model.nodes[id]).includes(sourceId)));
    if (!affected.size && !Object.hasOwn(model.sources ?? {}, sourceId)) {
      throw new Error(`Unknown model source ${sourceId}`);
    }

    const consumers = new Map(ids.map(id => [id, new Set()]));
    for (const id of ids) {
      const inputs = result?.dependencies?.[id];
      if (!Array.isArray(inputs) || inputs.some(input => !consumers.has(input))) {
        throw new TypeError(`Invalid calculation result at node ${id}`);
      }
      for (const input of inputs) consumers.get(input).add(id);
    }

    for (const id of affected) {
      for (const consumer of consumers.get(id)) affected.add(consumer);
    }
    return [...affected].sort();
  }

  function compare(overrides = {}) {
    const before = run();
    const after = run(overrides);
    const changes = [];
    for (const row of model.rows) {
      for (const [column, id] of Object.entries(row.values)) {
        if (before.values[id] !== after.values[id]) {
          changes.push({row: row.id, column, before: before.values[id], after: after.values[id],
            unit: model.nodes[id].unit});
        }
      }
    }
    return {parameters: after.parameters, changes};
  }

  function sweep(parameter, values, overrides = {}) {
    if (model.parameters[parameter]?.kind !== 'number') {
      throw new Error('Expected numeric parameter');
    }
    if (!Array.isArray(values)) throw new TypeError('Expected an array of sweep values');
    if (!values.length) throw new TypeError('Supply distinct numeric sweep values');
    if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
      throw new TypeError('overrides must be a plain object');
    }
    const prototype = Object.getPrototypeOf(overrides);
    if (prototype !== null && prototype !== Object.prototype) {
      throw new TypeError('overrides must be a plain object');
    }

    const descriptors = Object.getOwnPropertyDescriptors(overrides);
    const seen = new Set();
    return Array.from(values, value => {
      const state = Object.create(null, {...descriptors, [parameter]: {value}});
      const {parameters, rows} = run(state);
      const normalized = parameters[parameter];
      if (seen.has(normalized)) throw new TypeError('Supply distinct numeric sweep values');
      seen.add(normalized);
      return {parameters, rows};
    });
  }

  return {run, locate, explain, impact, compare, sweep};
}
