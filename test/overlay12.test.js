const {openapiOverlay} = require('../utils/overlay');

describe('explicit Overlay 1.2 execution', () => {
  let errors;
  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  const apply = (root, actions, extra = {}) =>
    openapiOverlay(root, {overlaySet: {overlay: '1.2.0', actions, ...extra}});

  it.each(['1.2.0', '1.2.7'])('accepts %s and supports copy', async overlay => {
    const result = await apply(
      {info: {title: 'Old', version: 'New'}},
      [{target: '$.info.title', copy: '$.info.version'}],
      {overlay}
    );
    expect(result.data.info.title).toBe('New');
    expect(result.resultData.totalUsedActions).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it('resolves reusable fields and local overrides without mutating the overlay', async () => {
    const actions = [
      {$ref: '#/components/actions/shared', target: '$.a'},
      {$ref: '#/components/actions/shared', target: '$.b', update: {tags: ['override']}, description: 'local'},
      {target: '$.a.tags', update: ['later']}
    ];
    const components = {actions: {shared: {description: 'component', fields: {update: {tags: ['shared']}}}}};
    const original = JSON.stringify({actions, components});
    const result = await apply({a: {}, b: {}}, actions, {components});
    expect(result.data).toEqual({a: {tags: ['shared', 'later']}, b: {tags: ['override']}});
    expect(JSON.stringify({actions, components})).toBe(original);
    expect(result.resultData.usedActions).toEqual(actions);
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    ['a/b~c', '#/components/actions/a~1b~0c'],
    ['a b', '#/components/actions/a%20b'],
    ['~1', '#/components/actions/~01'],
    ['', '#/components/actions/']
  ])('decodes component key %s', async (key, $ref) => {
    const result = await apply({info: {}}, [{$ref, target: '$.info'}], {
      components: {actions: {[key]: {fields: {update: {title: 'Added'}}}}}
    });
    expect(result.data.info.title).toBe('Added');
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    ['external.yaml#/components/actions/shared', {fields: {update: {title: 'Bad'}}}],
    ['#/components/actions/missing', {fields: {update: {title: 'Bad'}}}],
    ['#/components/schemas/shared', {fields: {update: {title: 'Bad'}}}],
    ['#/components/actions/shared', {fields: {target: '$.info', update: {title: 'Bad'}}}],
    ['#/components/actions/shared', {fields: []}],
    ['#/components/actions/shared/bad', {fields: {update: {title: 'Bad'}}}],
    ['#/components/actions/shared~2', {fields: {update: {title: 'Bad'}}}],
    ['#/components/actions/%GG', {fields: {update: {title: 'Bad'}}}],
    [null, {fields: {update: {title: 'Bad'}}}]
  ])('reports invalid reusable action %s and continues', async ($ref, component) => {
    const actions = [
      {$ref, target: '$.info'},
      {target: '$.info', update: {title: 'Good'}}
    ];
    const result = await apply({info: {}}, actions, {components: {actions: {shared: component}}});
    expect(result.data.info.title).toBe('Good');
    expect(result.resultData.unusedActions).toEqual([actions[0]]);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('Overlay action #1:'));
  });

  it('does not execute unreferenced components or dereference update payloads', async () => {
    const result = await apply({info: {}}, [{target: '$.info', update: {$ref: '#/components/schemas/Pet'}}], {
      components: {actions: {unused: {fields: {update: {title: 'Unreferenced'}}}}}
    });
    expect(result.data.info).toEqual({$ref: '#/components/schemas/Pet'});
  });

  it('concatenates nested arrays including matching OpenAPI parameters', async () => {
    const parameter = {name: 'id', in: 'query'};
    const result = await apply({info: {parameters: [parameter]}}, [
      {target: '$.info', update: {parameters: [{...parameter, description: 'Second'}]}}
    ]);
    expect(result.data.info.parameters).toEqual([parameter, {...parameter, description: 'Second'}]);
  });

  it.each([
    [{x: []}, {x: {}}],
    [{x: {}}, {x: null}],
    [{x: 1}, {x: []}],
    [{x: []}, {x: 1}]
  ])('rejects incompatible nested values without partial mutation', async (value, update) => {
    const root = {info: value};
    const original = JSON.stringify(root);
    const result = await apply(root, [{target: '$.info', update: {newKey: true, ...update}}]);
    expect(JSON.stringify(result.data)).toBe(original);
    expect(result.resultData.totalUnusedActions).toBe(1);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('incompatible'));
  });

  it('rejects mixed selected categories before modifying any node', async () => {
    const root = {values: [{}, []]};
    const result = await apply(root, [{target: '$.values[*]', update: {added: true}}]);
    expect(result.data).toEqual({values: [{}, []]});
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('same category'));
  });

  it('validates all selected objects before merging any of them', async () => {
    const result = await apply({values: [{x: {}}, {x: 1}]}, [{target: '$.values[*]', update: {x: {added: true}}}]);
    expect(result.data).toEqual({values: [{x: {}}, {x: 1}]});
    expect(result.resultData.totalUnusedActions).toBe(1);
  });

  it('updates overlapping ancestor and descendant targets', async () => {
    const result = await apply({a: {a: {}}}, [{target: '$..a', update: {added: true}}]);
    expect(result.data).toEqual({a: {a: {added: true}, added: true}});
  });

  it('rejects overlapping merges that become incompatible without partial changes', async () => {
    const result = await apply({a: {a: {}}}, [{target: '$..a', update: {b: {}, a: {b: 1}}}]);
    expect(result.data).toEqual({a: {a: {}}});
    expect(result.resultData.totalUnusedActions).toBe(1);
  });

  it.each([
    '$.tags[1.0]',
    '$.tags[01]',
    '$.tags[-0]',
    '$.tags[0:1.0]',
    '$.tags[?@ + 1 > 2]',
    '$.tags[foo]',
    '$.tags[?length(@)]',
    '$.foo-bar',
    '$..foo-bar',
    '$.tags[?@ in [1,2]]',
    '$.tags[?@.nested[01] == 1]'
  ])('rejects non-RFC JSONPath %s', async target => {
    const result = await apply({tags: [1, 2, 3]}, [{target, update: 9}]);
    expect(result.data.tags).toEqual([1, 2, 3]);
    expect(result.resultData.totalUnusedActions).toBe(1);
    expect(errors).toHaveBeenCalled();
  });

  it('permits decimal literals in RFC filters and quoted numeric names', async () => {
    const result = await apply({values: [1, 2], '01': 'Old'}, [
      {target: '$.values[?@ == 1.0]', update: 9},
      {target: '$["01"]', update: 'New'}
    ]);
    expect(result.data).toEqual({values: [9, 2], '01': 'New'});
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    '$.values[?length(@.tags) == 1]',
    '$.values[?count(@.tags[*]) == 1]',
    '$.values[?value(@.tags[*]) == "a"]',
    '$.values[?match(@.name, "pet")]',
    '$.values[?search(@.name, "et")]',
    '$.values[?(@.tags && !(@.name == "dog"))]'
  ])('accepts RFC function types and logical tests: %s', async target => {
    const result = await apply({values: [{tags: ['a'], name: 'pet'}]}, [{target, update: {valid: true}}]);
    expect(result.data.values[0].valid).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it('supports primitive replacement, array append, and root merge', async () => {
    const result = await apply({info: {title: 'Old'}, tags: []}, [
      {target: '$.info.title', update: null},
      {target: '$.tags', update: 'new'},
      {target: '$', update: {paths: {}}}
    ]);
    expect(result.data).toEqual({info: {title: null}, tags: ['new'], paths: {}});
  });

  it('treats zero matches as successful no-ops', async () => {
    const result = await apply({info: {}}, [
      {target: '$.missing', update: {}},
      {target: '$.missing', remove: true},
      {target: '$.missing', copy: '$.info'}
    ]);
    expect(result.resultData.totalUsedActions).toBe(3);
    expect(result.data).toEqual({info: {}});
    expect(errors).not.toHaveBeenCalled();
  });

  it('honors remove suppression and accepts remove: false', async () => {
    const result = await apply({info: {title: 'Old'}, removed: {}}, [
      {target: '$.removed', remove: true, update: {}, copy: '$.missing'},
      {target: '$.info', remove: false, update: {title: 'New'}}
    ]);
    expect(result.data).toEqual({info: {title: 'New'}});
    expect(errors).not.toHaveBeenCalled();
  });

  it('suppresses both update and copy when both contain values', async () => {
    const result = await apply({info: {title: 'Old'}}, [
      {target: '$.info.title', update: 'Updated', copy: '$.info.title'}
    ]);
    expect(result.data.info.title).toBe('Old');
    expect(errors).not.toHaveBeenCalled();
  });

  it('removes selected array items without shifting later matches', async () => {
    const result = await apply({tags: ['a', 'b', 'c', 'd']}, [{target: '$.tags[0,1,1,2]', remove: true}]);
    expect(result.data.tags).toEqual(['d']);
  });

  it.each(['$.info[', '$.info[?@.title == ]'])('reports invalid JSONPath %s', async target => {
    const result = await apply({info: {}}, [{target, update: {title: 'Bad'}}]);
    expect(result.resultData.totalUnusedActions).toBe(1);
    expect(errors).toHaveBeenCalled();
  });

  it('uses RFC length function and does not expose array .length compatibility', async () => {
    const result = await apply({values: [{tags: []}, {tags: ['a']}], tags: ['a']}, [
      {target: '$.values[?length(@.tags) == 0]', update: {empty: true}},
      {target: '$.tags.length', update: 0}
    ]);
    expect(result.data.values[0].empty).toBe(true);
    expect(result.data.tags).toEqual(['a']);
  });

  it.each(['line\nbreak', 'tab\tkey', 'null\u0000key', "quote'key", 'slash\\key'])(
    'updates escaped key %s',
    async key => {
      const result = await apply({[key]: 'Old'}, [{target: `$[${JSON.stringify(key)}]`, update: 'New'}]);
      expect(result.data[key]).toBe('New');
      expect(errors).not.toHaveBeenCalled();
    }
  );

  it('rejects leading-zero comparison literals', async () => {
    const result = await apply({values: [{x: 1}]}, [{target: '$.values[?@.x == 01]', update: {found: true}}]);
    expect(result.data.values).toEqual([{x: 1}]);
    expect(result.resultData.totalUnusedActions).toBe(1);
    expect(errors).toHaveBeenCalled();
  });

  it.each([String.raw`$["a\'b"]`, String.raw`$['a\"b']`, String.raw`$["\uD800"]`, String.raw`$["\uDC00"]`])(
    'rejects non-RFC string escapes: %s',
    async target => {
      const result = await apply({"a'b": 'Old', 'a"b': 'Old'}, [{target, update: 'New'}]);
      expect(result.data).toEqual({"a'b": 'Old', 'a"b': 'Old'});
      expect(result.resultData.totalUnusedActions).toBe(1);
      expect(errors).toHaveBeenCalled();
    }
  );

  it.each([String.raw`$['a\'b']`, String.raw`$["a\"b"]`, String.raw`$["\uD83D\uDC31"]`])(
    'accepts RFC string escapes: %s',
    async target => {
      const result = await apply({"a'b": 'Old', 'a"b': 'Old', '🐱': 'Old'}, [{target, update: 'New'}]);
      expect(Object.values(result.data)).toContain('New');
      expect(errors).not.toHaveBeenCalled();
    }
  );

  it.each(['$.missing', '$.values[*]'])('reports copy source cardinality errors for %s', async copy => {
    const result = await apply({info: {}, values: [{}, {}]}, [{target: '$.info', copy}]);
    expect(result.resultData.totalUnusedActions).toBe(1);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('exactly one node'));
  });

  it.each(['1.0.0', '1.1.0', undefined, '', '   '])('preserves existing merges for version %s', async overlay => {
    const result = await apply(
      {info: {parameters: [{name: 'id', in: 'query'}]}},
      [{target: '$.info', update: {parameters: [{name: 'id', in: 'query', description: 'Merged'}]}}],
      {overlay}
    );
    expect(result.data.info.parameters).toEqual([{name: 'id', in: 'query', description: 'Merged'}]);
    expect(errors).not.toHaveBeenCalled();
  });
});
