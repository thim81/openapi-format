const {parseSelectorQuery, splitSelectors} = require('./overlay-selectors');

// jsonpathly also supports extensions. Keep them out of explicit 1.2 queries.
function validateRfcJsonPath(query) {
  validateStringLexemes(query);
  validateNumberLexemes(query);
  validateIndexLexemes(query);
  const tree = parseSelectorQuery(query);
  const fail = () => {
    throw new Error('JSONPath must use RFC9535 syntax and function types.');
  };
  const singular = node => {
    if (!['root', 'current'].includes(node.type)) return false;
    for (let segment = node.next; segment; segment = segment.next) {
      const selector = segment.value;
      if (selector.type === 'dot' && selector.value.type === 'identifier') continue;
      if (selector.type === 'bracketMember' && ['stringLiteral', 'numericLiteral'].includes(selector.value.type))
        continue;
      return false;
    }
    return true;
  };
  const expressionType = node => {
    if (['root', 'current'].includes(node.type)) return 'nodes';
    if (node.type === 'value') return 'value';
    if (node.type === 'functionCall') return ['match', 'search'].includes(node.name) ? 'logical' : 'value';
    if (['comparator', 'logicalExpression', 'notExpression', 'groupExpression'].includes(node.type)) return 'logical';
    return undefined;
  };
  const valueExpression = node => expressionType(node) === 'value' || singular(node);
  const logicalExpression = node => ['logical', 'nodes'].includes(expressionType(node));
  const signatures = {
    length: ['value'],
    count: ['nodes'],
    value: ['nodes'],
    match: ['value', 'value'],
    search: ['value', 'value']
  };
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    switch (node.type) {
      case 'operation':
      case 'groupOperation':
        fail();
        break;
      case 'value':
        if (['regex', 'array', 'object'].includes(node.subtype)) fail();
        break;
      case 'dot':
        if (!['wildcard', 'identifier'].includes(node.value.type)) fail();
        break;
      case 'identifier':
        if (!/^[A-Za-z_\u0080-\ud7ff\ue000-\u{10ffff}][A-Za-z0-9_\u0080-\ud7ff\ue000-\u{10ffff}]*$/u.test(node.value))
          fail();
        break;
      case 'bracketMember':
        // Names in brackets must be quoted; dot names follow member-name syntax.
        if (!['numericLiteral', 'stringLiteral'].includes(node.value.type)) fail();
        break;
      case 'numericLiteral':
        if (!Number.isSafeInteger(node.value)) fail();
        break;
      case 'unions':
        if (node.values.some(value => value.type === 'identifier')) fail();
        break;
      case 'comparator':
        if (
          !['eq', 'ne', 'lt', 'le', 'gt', 'ge'].includes(node.operator) ||
          !valueExpression(node.left) ||
          !valueExpression(node.right)
        )
          fail();
        break;
      case 'filterExpression':
      case 'notExpression':
      case 'groupExpression':
        if (!logicalExpression(node.value)) fail();
        break;
      case 'logicalExpression':
        if (!logicalExpression(node.left) || !logicalExpression(node.right)) fail();
        break;
      case 'functionCall': {
        const signature = signatures[node.name];
        if (
          !signature ||
          node.args.length !== signature.length ||
          signature.some((type, index) =>
            type === 'value' ? !valueExpression(node.args[index]) : expressionType(node.args[index]) !== type
          )
        )
          fail();
        break;
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value);
  }
  visit(tree);
  return tree;
}

function validateStringLexemes(query) {
  let quote;
  const invalid = () => {
    throw new Error('JSONPath strings must use RFC9535 quote and Unicode escapes.');
  };
  for (let index = 0; index < query.length; index++) {
    const char = query[index];
    if (!quote) {
      if (char === '"' || char === "'") quote = char;
      continue;
    }
    if (char === quote) {
      quote = undefined;
    } else if (char === '\\') {
      const escape = query[++index];
      if (escape === 'u') {
        const hex = query.slice(index + 1, index + 5);
        if (!/^[0-9a-f]{4}$/iu.test(hex)) invalid();
        const code = parseInt(hex, 16);
        index += 4;
        if (code >= 0xd800 && code <= 0xdbff) {
          const low = query.slice(index + 3, index + 7);
          if (query.slice(index + 1, index + 3) !== '\\u' || !/^[dD][c-fC-F][0-9a-f]{2}$/iu.test(low)) invalid();
          index += 6;
        } else if (code >= 0xdc00 && code <= 0xdfff) invalid();
      } else if (escape !== quote && !['\\', '/', 'b', 'f', 'n', 'r', 't'].includes(escape)) invalid();
    } else {
      const code = query.charCodeAt(index);
      if (code < 0x20) invalid();
      if (code >= 0xd800 && code <= 0xdbff) {
        const low = query.charCodeAt(++index);
        if (!(low >= 0xdc00 && low <= 0xdfff)) invalid();
      } else if (code >= 0xdc00 && code <= 0xdfff) invalid();
    }
  }
  if (quote) invalid();
}

function validateNumberLexemes(query) {
  let quote;
  for (let index = 0; index < query.length; index++) {
    const char = query[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (
      (/\d/u.test(char) && !/[A-Za-z0-9_\u0080-\u{10ffff}]/u.test(query[index - 1] ?? '')) ||
      (char === '-' && /\d/u.test(query[index + 1] ?? ''))
    ) {
      const token = query.slice(index).match(/^-?\d[\d.eE+-]*/u)[0];
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(token)) {
        throw new Error('JSONPath number literals must use RFC9535 syntax.');
      }
      index += token.length - 1;
    }
  }
}

// AST numeric values discard the spelling of indexes/slices. Check their source
// lexemes too, while allowing decimal comparison literals inside filters.
function validateIndexLexemes(query) {
  const brackets = [];
  let quote;
  for (let index = 0; index < query.length; index++) {
    const char = query[index];
    if (quote) {
      if (char === '\\') index++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '[') {
      brackets.push(index);
    } else if (char === ']') {
      const start = brackets.pop();
      const content = query.slice(start + 1, index).trim();
      for (const selector of splitSelectors(content)) {
        if (selector.startsWith('?')) continue;
        const withoutStrings = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, '');
        for (const token of withoutStrings.split(':').map(value => value.trim())) {
          if (!token || token === '*') continue;
          if (!/^(?:0|-?[1-9]\d*)$/u.test(token) || !Number.isSafeInteger(Number(token))) {
            throw new Error('JSONPath index and slice selectors must use RFC9535 integer syntax.');
          }
        }
      }
    }
  }
}

module.exports = {validateRfcJsonPath};
