// Explicit 1.2 documents use this executor; legacy execution stays in overlay.js.
const {validateOverlayDocumentUris} = require('./overlay-uri');
function isOverlay12(version) {
  return typeof version === 'string' && /^1\.2\.\d+$/.test(version.trim());
}

const hasOwn = (value, key) => value != null && Object.prototype.hasOwnProperty.call(value, key);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const category = value => (Array.isArray(value) ? 'array' : isObject(value) ? 'object' : 'primitive');

function resolveAction(action, document) {
  if (!isObject(action)) throw new Error('action must be an object.');
  if (!hasOwn(action, '$ref')) return action;

  if (typeof action.$ref !== 'string' || !action.$ref.startsWith('#')) {
    throw new Error('"$ref" must be a fragment-only reference to /components/actions/.');
  }
  const pointer = decodeURIComponent(action.$ref.slice(1));
  const prefix = '/components/actions/';
  if (!pointer.startsWith(prefix)) throw new Error('"$ref" must point to /components/actions/.');
  const token = pointer.slice(prefix.length);
  if (token.includes('/') || /~(?![01])/u.test(token)) throw new Error('invalid component JSON Pointer token.');
  const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
  const components = document.components?.actions;
  if (!hasOwn(components, key) || !isObject(components[key])) {
    throw new Error(`reusable action "${key}" was not found.`);
  }
  const fields = components[key].fields;
  if (fields !== undefined && !isObject(fields)) throw new Error('reusable action fields must be an object.');
  if (hasOwn(fields, 'target')) throw new Error('reusable action fields MUST NOT include "target".');
  return {...fields, ...action};
}

// Build a new value first, so an incompatible nested property cannot partially
// mutate the input or a reusable definition. Arrays deliberately concatenate.
function mergeCompatible(target, incoming, mutate = false) {
  if (category(target) !== category(incoming)) throw new Error('incompatible property value types.');
  if (Array.isArray(target)) {
    if (mutate) {
      target.push(...structuredClone(incoming));
      return target;
    }
    return [...structuredClone(target), ...structuredClone(incoming)];
  }
  if (!isObject(target)) return incoming;
  const result = mutate ? target : structuredClone(target);
  for (const key of Object.keys(incoming)) {
    Object.defineProperty(result, key, {
      value: hasOwn(target, key) ? mergeCompatible(target[key], incoming[key], mutate) : structuredClone(incoming[key]),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return result;
}

function mergeTarget(target, incoming, mutate = false) {
  if (Array.isArray(target)) {
    return mergeCompatible(target, Array.isArray(incoming) ? incoming : [incoming], mutate);
  }
  return mergeCompatible(target, incoming, mutate);
}

function removeTargets(targets) {
  if (targets.some(node => node.parent === undefined)) throw new Error('remove is not supported at target "$".');
  const parents = new Map();
  for (const node of targets) {
    if (!parents.has(node.parent)) parents.set(node.parent, new Set());
    parents.get(node.parent).add(node.key);
  }
  for (const [parent, keys] of parents) {
    if (Array.isArray(parent)) {
      for (const key of [...keys].sort((a, b) => b - a)) parent.splice(key, 1);
    } else {
      for (const key of keys) delete parent[key];
    }
  }
}

function applyAction(root, action, resolveNodes) {
  if (typeof action.target !== 'string' || !action.target.startsWith('$')) {
    throw new Error('action target must be a JSONPath string starting with "$".');
  }
  if (hasOwn(action, 'remove') && typeof action.remove !== 'boolean') {
    throw new Error('"remove" must be a boolean.');
  }
  const targets = resolveNodes(root, action.target);
  if (action.remove === true) {
    removeTargets(targets);
    return root;
  }

  const hasUpdate = hasOwn(action, 'update');
  const hasCopy = hasOwn(action, 'copy');
  // The spec suppresses each modifier when the other contains a value.
  if (hasUpdate === hasCopy) return root;
  if (hasCopy && (typeof action.copy !== 'string' || !action.copy.startsWith('$'))) {
    throw new Error('"copy" must be a JSONPath string starting with "$".');
  }
  const source = hasCopy ? resolveNodes(root, action.copy) : undefined;
  if (targets.length === 0) return root;
  if (new Set(targets.map(node => category(node.value))).size !== 1) {
    throw new Error('selected nodes must all have the same category (objects, arrays, or primitives).');
  }
  if (hasCopy && source.length !== 1) {
    throw new Error(`"copy" must resolve to exactly one node, resolved ${source.length}.`);
  }
  const incoming = structuredClone(hasCopy ? source[0].value : action.update);
  const paths = new Set(targets.map(node => JSON.stringify(node.segments)));
  const overlapping = targets.some(node =>
    node.segments.some((_, index) => paths.has(JSON.stringify(node.segments.slice(0, index))))
  );
  if (overlapping) {
    // Apply cumulative changes to a draft, preserving node identities within it.
    // An ancestor can otherwise detach a selected descendant or introduce an
    // incompatibility that independent per-node validation would not catch.
    const draft = structuredClone(root);
    for (const node of resolveNodes(draft, action.target)) mergeTarget(node.value, incoming, true);
    return draft;
  }
  const values = targets.map(node => mergeTarget(node.value, incoming));
  targets.forEach((node, index) => {
    if (node.parent === undefined) root = values[index];
    else
      Object.defineProperty(node.parent, node.key, {
        value: values[index],
        writable: true,
        enumerable: true,
        configurable: true
      });
  });
  return root;
}

function applyOverlay12(root, document, resolveNodes) {
  const actions = document.actions;
  if (!Array.isArray(actions)) {
    console.error('Overlay 1.2 actions must be an array.');
    return {
      data: root,
      resultData: {unusedActions: [], usedActions: [], totalActions: 0, totalUsedActions: 0, totalUnusedActions: 0}
    };
  }
  const usedActions = [];
  const unusedActions = [];
  try {
    validateOverlayDocumentUris(document);
  } catch (error) {
    console.error(error.message);
    return {
      data: root,
      resultData: {
        usedActions,
        unusedActions: [...actions],
        totalActions: actions.length,
        totalUsedActions: 0,
        totalUnusedActions: actions.length
      }
    };
  }
  actions.forEach((original, index) => {
    try {
      root = applyAction(root, resolveAction(original, document), resolveNodes);
      usedActions.push(original);
    } catch (error) {
      console.error(`Overlay action #${index + 1}: ${error.message}`);
      unusedActions.push(original);
    }
  });
  return {
    data: root,
    resultData: {
      usedActions,
      unusedActions,
      totalActions: actions.length,
      totalUsedActions: usedActions.length,
      totalUnusedActions: unusedActions.length
    }
  };
}

module.exports = {applyOverlay12, isOverlay12};
