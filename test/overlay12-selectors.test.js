const {openapiOverlay, resolveJsonPath} = require('../utils/overlay');

describe('Overlay 1.2 RFC selector lists', () => {
  let errors;
  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  const apply = (root, actions, overlay = '1.2.0') => openapiOverlay(root, {overlaySet: {overlay, actions}});

  it.each(['$.values[0,?@ == 2]', '$.values[?@ == 2,0]', '$.values[?@ == 1,?@ == 2]'])(
    'updates all selected nodes for %s',
    async target => {
      const result = await apply({values: [1, 2, 3]}, [{target, update: 9}]);
      expect(result.data.values).toEqual([9, 9, 3]);
      expect(result.resultData.totalUsedActions).toBe(1);
      expect(errors).not.toHaveBeenCalled();
    }
  );

  it('preserves selector ordering and duplicate matches for each parent', () => {
    const root = {
      groups: [
        [1, 2],
        [3, 2]
      ]
    };
    const matches = resolveJsonPath(root, '$.groups[*][?@ == 2,0,?@ == 2]', true);
    expect(matches.map(node => node.value)).toEqual([2, 1, 2, 2, 3, 2]);
    expect(matches.map(node => node.segments)).toEqual([
      ['groups', 0, 1],
      ['groups', 0, 0],
      ['groups', 0, 1],
      ['groups', 1, 1],
      ['groups', 1, 0],
      ['groups', 1, 1]
    ]);
  });

  it('combines slices, indexes, wildcards, and filters', () => {
    const matches = resolveJsonPath({values: [1, 2, 3]}, '$.values[1:3,0,*,?@ == 2]', true);
    expect(matches.map(node => node.value)).toEqual([2, 3, 1, 1, 2, 3, 2]);
  });

  it('continues a path after mixed selectors and keeps the original root in filters', async () => {
    const root = {
      selected: 2,
      groups: [
        [{id: 1}, {id: 2}],
        [{id: 3}, {id: 2}]
      ]
    };
    const result = await apply(root, [{target: '$.groups[*][0,?@.id == $.selected].id', update: 9}]);
    expect(result.data.groups).toEqual([
      [{id: 9}, {id: 9}],
      [{id: 9}, {id: 9}]
    ]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('supports selector lists in nested filter queries and function arguments', async () => {
    const root = {values: [{tags: [1, 2]}, {tags: [3]}, {tags: []}]};
    const result = await apply(root, [
      {
        target: '$.values[?count(@.tags[0,?@ == 2]) == 2]',
        update: {selected: true}
      }
    ]);
    expect(result.data.values).toEqual([{tags: [1, 2], selected: true}, {tags: [3]}, {tags: []}]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('counts nodes rather than the contents of array-valued nodes in list filters', async () => {
    const result = await apply({values: [{tags: [1, 2]}]}, [
      {
        target: '$.values[?count(@.tags) == 1,9]',
        update: {selected: true}
      }
    ]);
    expect(result.data.values).toEqual([{tags: [1, 2], selected: true}]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('uses existence and Nothing semantics inside list filters', () => {
    const root = {values: [{x: null, tags: [1, 2]}, {tags: [1, 2]}, {x: false, tags: [1, 2]}]};
    const matches = resolveJsonPath(root, '$.values[?count(@.tags[0,?@ == 2]) == 2 && @.x,?@.x == null]', true);
    expect(matches.map(node => node.segments)).toEqual([
      ['values', 0],
      ['values', 2],
      ['values', 0]
    ]);
  });

  it('supports descendant lists and object name/filter combinations', () => {
    const root = {first: {id: 1}, nested: {second: {id: 2}}};
    const matches = resolveJsonPath(root, '$..["first",?@.id == 2].id', true);
    expect(matches.map(node => node.value)).toEqual([1, 2]);
  });

  it('keeps quoted commas and function argument commas inside their selectors', async () => {
    const result = await apply({'a,b': {name: 'pet'}, other: {name: 'dog'}}, [
      {
        target: '$["a,b",?match(@.name, "dog")].name',
        update: 'updated'
      }
    ]);
    expect(result.data).toEqual({'a,b': {name: 'updated'}, other: {name: 'updated'}});
    expect(errors).not.toHaveBeenCalled();
  });

  it('keeps Unicode-escaped names distinct from internal list placeholders', () => {
    const matches = resolveJsonPath(
      {__openapi_format_selector_0__: 4, other: 2},
      String.raw`$["__openapi_format_selector_\u0030__","other"]`,
      true
    );
    expect(matches.map(node => node.value)).toEqual([4, 2]);
  });

  it('removes mixed selector matches without shifting or deleting duplicates twice', async () => {
    const result = await apply({values: [1, 2, 3, 4]}, [{target: '$.values[0,?@ == 2,1]', remove: true}]);
    expect(result.data.values).toEqual([3, 4]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('supports mixed selector copy sources with exactly one match', async () => {
    const result = await apply({values: [1, 2], destination: 0}, [
      {
        target: '$.destination',
        copy: '$.values[9,?@ == 2]'
      }
    ]);
    expect(result.data.destination).toBe(2);
    expect(errors).not.toHaveBeenCalled();
  });

  it('retains duplicate matches when checking copy cardinality', async () => {
    const result = await apply({values: [1, 2], destination: 0}, [
      {
        target: '$.destination',
        copy: '$.values[1,?@ == 2]'
      }
    ]);
    expect(result.data.destination).toBe(0);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('resolved 2'));
  });

  it('treats valid selector lists matching nothing as successful no-ops', async () => {
    const result = await apply({values: [1]}, [{target: '$.values[9,?@ == 2]', update: 9}]);
    expect(result.data.values).toEqual([1]);
    expect(result.resultData.totalUsedActions).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it.each(['$.values[0,?@ == ]', '$.values[01,?@ == 2]', '$.values[?@ == 2,]'])(
    'still rejects invalid selector lists: %s',
    async target => {
      const result = await apply({values: [1, 2, 3]}, [{target, update: 9}]);
      expect(result.data.values).toEqual([1, 2, 3]);
      expect(result.resultData.totalUnusedActions).toBe(1);
      expect(errors).toHaveBeenCalled();
    }
  );

  it.each(['1.0.0', '1.1.0', undefined, '   '])('preserves legacy selector behavior for %s', async overlay => {
    const result = await openapiOverlay(
      {values: [1, 2, 3]},
      {
        overlaySet: {overlay, actions: [{target: '$.values[0,?@ == 2]', update: 9}]}
      }
    );
    expect(result.data.values).toEqual([1, 2, 3]);
    expect(errors).toHaveBeenCalled();
  });
});
