const {parse, query, stringify} = require('jsonpathly');

// Split only at this selection's level: commas inside names, nested queries,
// or function calls belong to the selector rather than to the selector list.
function splitSelectors(content) {
  const selectors = [];
  let start = 0;
  let depth = 0;
  let quote;
  for (let index = 0; index < content.length; index++) {
    const char = content[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '[' || char === '(') depth++;
    else if (char === ']' || char === ')') depth--;
    else if (char === ',' && depth === 0) {
      selectors.push(content.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(content.slice(start).trim());
  return selectors;
}

function parseSelectorQuery(source) {
  const lists = new Map();
  // Restoration works with decoded names, so reserve escaped spellings too.
  const reservedNames = new Set(
    [...source.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu)].map(
      ([literal]) => parse(`$[${literal}]`).next.value.value.value
    )
  );
  let identifier = 0;

  function rewrite(input) {
    let output = '';
    let quote;
    for (let index = 0; index < input.length; index++) {
      const char = input[index];
      if (quote) {
        output += char;
        if (char === '\\') output += input[++index] ?? '';
        else if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
        output += char;
      } else if (char === '[') {
        const start = index;
        let depth = 1;
        let innerQuote;
        while (++index < input.length && depth > 0) {
          const next = input[index];
          if (innerQuote) {
            if (next === '\\') index++;
            else if (next === innerQuote) innerQuote = undefined;
          } else if (next === '"' || next === "'") innerQuote = next;
          else if (next === '[') depth++;
          else if (next === ']') depth--;
        }
        if (depth !== 0) throw new Error('Unclosed JSONPath selection.');
        // The loop increments once after visiting the closing bracket.
        index--;
        const selectors = splitSelectors(input.slice(start + 1, index));
        if (selectors.some(selector => selector === '')) throw new Error('Empty JSONPath selector.');
        if (selectors.length === 1) {
          output += `[${rewrite(selectors[0])}]`;
        } else {
          let key;
          do {
            key = `__openapi_format_selector_${identifier++}__`;
          } while (source.includes(key) || reservedNames.has(key));
          lists.set(
            key,
            selectors.map(selector => parse(`$[${rewrite(selector)}]`).next.value)
          );
          output += `['${key}']`;
        }
      } else output += char;
    }
    return output;
  }

  function restore(node) {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(restore);
    if (node.type === 'bracketMember' && node.value.type === 'stringLiteral' && lists.has(node.value.value)) {
      return {
        type: 'bracketExpression',
        value: {type: 'selectorList', selectors: lists.get(node.value.value).map(restore)}
      };
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, restore(value)]));
  }
  return restore(parse(rewrite(normalizeSegmentWhitespace(source))));
}

// jsonpathly's parser does not accept RFC whitespace between path segments.
// Remove only that whitespace; preserve member names, strings, and operators.
function normalizeSegmentWhitespace(source) {
  let result = '';
  let quote;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      result += char;
      if (char === '\\') result += source[++index] ?? '';
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
      result += char;
    } else if (/[ \t\r\n]/u.test(char)) {
      let end = index + 1;
      while (end < source.length && /[ \t\r\n]/u.test(source[end])) end++;
      const previous = source[index - 1];
      const endsNumber = /(?:^|[^A-Za-z0-9_\u0080-\u{10ffff}])(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/u.test(
        source.slice(0, index)
      );
      const segmentBoundary =
        previous !== '.' &&
        !endsNumber &&
        (previous === '$' ||
          previous === '@' ||
          previous === ']' ||
          previous === '*' ||
          /[A-Za-z0-9_\u0080-\u{10ffff}]/u.test(previous ?? ''));
      if (!segmentBoundary || (source[end] !== '.' && source[end] !== '[')) result += source.slice(index, end);
      index = end - 1;
    } else result += char;
  }
  return result;
}

// Use the same RFC evaluator for every 1.2 query. jsonpathly supplies parsing,
// string serialization, and I-Regexp handling; legacy versions use its engine.
function resolveSelectorPaths(tree, readNode) {
  const nothing = Symbol('JSONPath Nothing');
  const read = path => ({...readNode(path), path});
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  function child(parent, key) {
    const selector = {
      type: 'bracketMember',
      value: {
        type: typeof key === 'number' ? 'numericLiteral' : 'stringLiteral',
        value: key
      }
    };
    return {
      value: parent.value[key],
      parent: parent.value,
      key,
      segments: [...parent.segments, key],
      path: parent.path + stringify(selector)
    };
  }
  function children(node) {
    if (Array.isArray(node.value)) {
      const result = [];
      for (let index = 0; index < node.value.length; index++) {
        if (own(node.value, index)) result.push(child(node, index));
      }
      return result;
    }
    return isObject(node.value) ? Object.keys(node.value).map(key => child(node, key)) : [];
  }

  function* descendants(node) {
    yield node;
    for (const child of children(node)) yield* descendants(child);
  }

  function select(selector, parent) {
    if (selector.type === 'bracketExpression' && selector.value.type === 'selectorList') {
      return selector.value.selectors.flatMap(value => select(value, parent));
    }
    if (selector.type === 'bracketExpression' && selector.value.type === 'filterExpression') {
      return children(parent).filter(node => logical(selector.value.value, node));
    }
    const content = selector.value;
    switch (content.type) {
      case 'identifier':
      case 'stringLiteral':
        return isObject(parent.value) && own(parent.value, content.value) ? [child(parent, content.value)] : [];
      case 'numericLiteral': {
        if (!Array.isArray(parent.value)) return [];
        const index = content.value < 0 ? parent.value.length + content.value : content.value;
        return index >= 0 && index < parent.value.length && own(parent.value, index) ? [child(parent, index)] : [];
      }
      case 'wildcard':
        return children(parent);
      case 'slices': {
        if (!Array.isArray(parent.value)) return [];
        const length = parent.value.length;
        const step = content.step ?? 1;
        if (step === 0) return [];
        const bound = (index, fallback) => {
          const value = index === null ? fallback : index < 0 ? length + index : index;
          return step > 0 ? Math.max(0, Math.min(length, value)) : Math.max(-1, Math.min(length - 1, value));
        };
        const start = bound(content.start, step > 0 ? 0 : length - 1);
        const end = bound(content.end, step > 0 ? length : -1);
        const selected = [];
        for (let index = start; step > 0 ? index < end : index > end; index += step) {
          if (own(parent.value, index)) selected.push(child(parent, index));
        }
        return selected;
      }
    }
    throw new Error(`Unsupported JSONPath selector: ${content.type}.`);
  }

  function evaluate(node, current) {
    let nodes = node.type === 'root' ? [read('$')] : [current];
    for (let segment = node.next; segment; segment = segment.next) {
      const selector = segment.value;
      if (selector.type === 'dotdot') {
        const childSelector = ['identifier', 'wildcard'].includes(selector.value.type)
          ? {type: 'dot', value: selector.value}
          : selector.value;
        nodes = nodes.flatMap(parent => [...descendants(parent)].flatMap(child => select(childSelector, child)));
      } else nodes = nodes.flatMap(parent => select(selector, parent));
    }
    return nodes;
  }

  function value(node, current) {
    if (node.type === 'value') return node.value;
    if (node.type === 'root' || node.type === 'current') {
      const nodes = evaluate(node, current);
      return nodes.length === 1 ? nodes[0].value : nothing;
    }
    if (node.type === 'functionCall') {
      const arg = node.args[0];
      if (node.name === 'count') return evaluate(arg, current).length;
      if (node.name === 'value') {
        const nodes = evaluate(arg, current);
        return nodes.length === 1 ? nodes[0].value : nothing;
      }
      const input = value(arg, current);
      if (node.name === 'length') {
        if (typeof input === 'string') return [...input].length;
        if (Array.isArray(input)) return input.length;
        if (input !== null && typeof input === 'object') return Object.keys(input).length;
        return nothing;
      }
      // Keep jsonpathly's I-Regexp handling for match/search.
      const pattern = value(node.args[1], current);
      if (input === nothing || pattern === nothing) return false;
      return query([{input, pattern}], `$[?${node.name}(@.input, @.pattern)]`, {returnArray: true}).length > 0;
    }
    throw new Error(`Unsupported JSONPath expression: ${node.type}.`);
  }

  function equal(left, right) {
    if (left === right) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && equal(left[key], right[key]))
    );
  }

  function less(left, right) {
    if (typeof left === 'number' && typeof right === 'number') return left < right;
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const a = [...left];
    const b = [...right];
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      if (a[index] !== b[index]) return a[index].codePointAt(0) < b[index].codePointAt(0);
    }
    return a.length < b.length;
  }

  function logical(node, current) {
    switch (node.type) {
      case 'root':
      case 'current':
        return evaluate(node, current).length > 0;
      case 'functionCall':
        return value(node, current);
      case 'groupExpression':
        return logical(node.value, current);
      case 'notExpression':
        return !logical(node.value, current);
      case 'logicalExpression':
        return node.operator === 'and'
          ? logical(node.left, current) && logical(node.right, current)
          : logical(node.left, current) || logical(node.right, current);
      case 'comparator': {
        const left = value(node.left, current);
        const right = value(node.right, current);
        switch (node.operator) {
          case 'eq':
            return equal(left, right);
          case 'ne':
            return !equal(left, right);
          case 'lt':
            return less(left, right);
          case 'le':
            return less(left, right) || equal(left, right);
          case 'gt':
            return less(right, left);
          case 'ge':
            return less(right, left) || equal(left, right);
        }
      }
    }
    throw new Error(`Unsupported JSONPath logical expression: ${node.type}.`);
  }

  return evaluate(tree, read('$')).map(node => node.path);
}

module.exports = {parseSelectorQuery, resolveSelectorPaths, splitSelectors};
