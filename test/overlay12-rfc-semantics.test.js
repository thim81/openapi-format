const {openapiOverlay, resolveJsonPath} = require('../utils/overlay');

describe('consistent Overlay 1.2 RFC execution', () => {
  let errors;
  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  const nodes = (root, target) => resolveJsonPath(root, target, true);

  it.each(['', ',999'])('counts selected nodes with selector suffix %s', suffix => {
    const root = {rows: [{x: [1, 2]}, {x: []}, {}]};
    expect(nodes(root, `$.rows[?count(@.x) == 1${suffix}]`).map(node => node.segments)).toEqual([
      ['rows', 0],
      ['rows', 1]
    ]);
    expect(errors).not.toHaveBeenCalled();
  });

  it.each(['', ',999'])('value() retains an array-valued node with selector suffix %s', suffix => {
    const root = {rows: [{x: [1, 2]}, {x: []}], expected: [1, 2]};
    expect(nodes(root, `$.rows[?value(@.x) == $.expected${suffix}]`).map(node => node.segments)).toEqual([['rows', 0]]);
  });

  it.each(['', ',999'])('length() counts Unicode scalar values with selector suffix %s', suffix => {
    const root = {rows: [{x: '🐱'}, {x: 'ab'}]};
    expect(nodes(root, `$.rows[?length(@.x) == 1${suffix}]`).map(node => node.segments)).toEqual([['rows', 0]]);
  });

  it.each(['', ',999'])('compares strings by Unicode scalar values with selector suffix %s', suffix => {
    const root = {rows: [{x: '🐱'}, {x: '\uE000'}]};
    expect(nodes(root, `$.rows[?@.x > "\uE000"${suffix}]`).map(node => node.segments)).toEqual([['rows', 0]]);
  });

  it.each(['', ',999'])('distinguishes null from Nothing with selector suffix %s', suffix => {
    const root = {rows: [{x: null}, {}, {x: false}], expected: null};
    expect(nodes(root, `$.rows[?@.x == $.expected${suffix}]`).map(node => node.segments)).toEqual([['rows', 0]]);
    expect(nodes(root, `$.rows[?value(@.x[*]) == $.missing${suffix}]`)).toHaveLength(3);
  });

  it('applies singleton descendant filters to array and object children', async () => {
    const root = {a: [{x: 1}, {x: 2}], b: {x: 1}};
    const result = await openapiOverlay(root, {
      overlaySet: {overlay: '1.2.0', actions: [{target: '$..[?@.x == 1]', update: {selected: true}}]}
    });
    expect(result.data).toEqual({a: [{x: 1, selected: true}, {x: 2}], b: {x: 1, selected: true}});
    expect(errors).not.toHaveBeenCalled();
  });

  it.each(['$..[0:1]', '$..[0:1,999]'])('evaluates descendant array slices: %s', target => {
    expect(nodes({a: [{x: 1}, {x: 2}], b: {x: 1}}, target).map(node => node.segments)).toEqual([['a', 0]]);
  });

  it.each([
    ['[::-1]', [4, 3, 2, 1, 0]],
    ['[4:0:-2]', [4, 2]],
    ['[-20:20:2]', [0, 2, 4]],
    ['[20:-20:-2]', [4, 2, 0]],
    ['[1:4:0]', []],
    ['[-1]', [4]],
    ['[-6]', []]
  ])('applies RFC array bounds and steps: %s', (selector, expected) => {
    expect(nodes({values: [0, 1, 2, 3, 4]}, `$.values${selector}`).map(node => node.value)).toEqual(expected);
  });

  it('compares object and array values structurally in both query forms', () => {
    const root = {rows: [{x: {a: [1, 2], b: null}}, {x: {a: [2, 1], b: null}}], expected: {b: null, a: [1, 2]}};
    for (const suffix of ['', ',999']) {
      expect(nodes(root, `$.rows[?@.x == $.expected${suffix}]`).map(node => node.segments)).toEqual([['rows', 0]]);
    }
  });

  it.each(['$', '$.rows'])('ignores inherited member names beneath %s', prefix => {
    const root = prefix === '$' ? [{}, {constructor: 0}] : {rows: [{}, {constructor: 0}]};
    expect(nodes(root, `${prefix}[?@.constructor]`).map(node => node.value)).toEqual([{constructor: 0}]);
  });

  it.each(['$.constructor', '$["toString"]', '$..constructor', '$..["__proto__"]'])(
    'does not select inherited members: %s',
    target => {
      expect(nodes({rows: [{}]}, target)).toEqual([]);
    }
  );

  it('selects own prototype-like names and updates only the row containing one', async () => {
    const result = await openapiOverlay(
      {rows: [{}, {constructor: 0}]},
      {
        overlaySet: {overlay: '1.2.0', actions: [{target: '$.rows[?@.constructor]', update: {selected: true}}]}
      }
    );
    expect(result.data.rows).toEqual([{}, {constructor: 0, selected: true}]);
    const root = JSON.parse('{"__proto__":{"x":1},"constructor":0,"toString":false}');
    expect(nodes(root, '$["__proto__","constructor","toString"]').map(node => node.value)).toEqual([{x: 1}, 0, false]);
  });

  it.each(['$ .a .b', '$\t.a\r\n.b', '$ ["a"] ["b"]', '$.a ["b"]', '$.a .b'])(
    'accepts whitespace between segments: %s',
    target => {
      expect(nodes({a: {b: 1}}, target).map(node => node.value)).toEqual([1]);
    }
  );

  it('accepts segment whitespace within root and current filter queries', () => {
    const root = {rows: [{x: 1}, {x: 2}], expected: 1};
    expect(nodes(root, '$ .rows[?@ .x == $ .expected]').map(node => node.segments)).toEqual([['rows', 0]]);
  });

  it.each(['$.* .b', '$..* .b'])('accepts segment whitespace after wildcard shorthand: %s', target => {
    expect(nodes({a: {b: 1}}, target).map(node => node.value)).toEqual([1]);
  });

  it('retains whitespace in quoted names and strings', () => {
    const root = {'a .b': [{x: 'a .b'}, {x: 'a.b'}]};
    expect(nodes(root, '$["a .b"][?@.x == "a .b"]').map(node => node.segments)).toEqual([['a .b', 0]]);
  });

  it.each(['$. a', '$.. a', '$ . .a', '$.. ["a"]', '$.a\v.b', '$.a \u00a0.b', '$.rows[?@.x == 2 .3]'])(
    'rejects invalid segment whitespace: %s',
    target => {
      expect(() => nodes({a: {b: 1}}, target)).toThrow();
    }
  );

  it.each(['1.0.0', '1.1.0', undefined, '   '])(
    'preserves inherited-member behavior for legacy version %s',
    async overlay => {
      const result = await openapiOverlay(
        {rows: [{}, {constructor: 0}]},
        {
          overlaySet: {overlay, actions: [{target: '$.rows[?@.constructor]', update: {selected: true}}]}
        }
      );
      expect(result.data.rows).toEqual([{selected: true}, {constructor: 0, selected: true}]);
    }
  );
});
