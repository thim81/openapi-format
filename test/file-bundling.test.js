const fs = require('fs');
const os = require('os');
const path = require('path');
const {parseFile} = require('../utils/file');

async function bundleFiles(files, relative = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi-format-bundling-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
    }
    const rootPath = path.join(dir, 'root.json');
    return await parseFile(relative ? path.relative(process.cwd(), rootPath) : rootPath, {bundle: true});
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function root(schemas) {
  return {openapi: '3.0.3', info: {title: 'Test', version: '1'}, paths: {}, components: {schemas}};
}

function resolveLocalRef(document, node) {
  const seen = new Set();
  while (node && typeof node.$ref === 'string') {
    const ref = node.$ref;
    expect(ref.startsWith('#/')).toBe(true);
    if (seen.has(ref)) throw new Error('Unexpected reference loop');
    seen.add(ref);
    node = ref
      .slice(2)
      .split('/')
      .map(token => decodeURIComponent(token).replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce((value, key) => value[key], document);
  }
  return node;
}

describe('file reference bundling', () => {
  test('resolves nested external references', async () => {
    const result = await bundleFiles({
      'root.json': root({A: {$ref: './a.json'}}),
      'a.json': {type: 'object', properties: {child: {$ref: './b.json'}}},
      'b.json': {type: 'string'}
    });
    const a = resolveLocalRef(result, result.components.schemas.A);
    expect(a.type).toBe('object');
    expect(resolveLocalRef(result, a.properties.child)).toMatchObject({type: 'string'});
  });

  test('keeps circular external references resolvable', async () => {
    const result = await bundleFiles({
      'root.json': root({A: {$ref: './a.json'}}),
      'a.json': {type: 'object', properties: {self: {$ref: './a.json'}}}
    });
    const a = resolveLocalRef(result, result.components.schemas.A);
    expect(a.type).toBe('object');
    expect(resolveLocalRef(result, a.properties.self).type).toBe('object');
  });

  test('preserves siblings of external references', async () => {
    const result = await bundleFiles({
      'root.json': root({A: {$ref: './a.json', description: 'override'}}),
      'a.json': {type: 'string', description: 'original'}
    });
    const ref = result.components.schemas.A;
    expect(ref.description).toBe('override');
    expect(resolveLocalRef(result, ref)).toMatchObject({type: 'string', description: 'original'});
  });

  test('resolves escaped JSON Pointer tokens', async () => {
    const result = await bundleFiles({
      'root.json': root({A: {$ref: './a.json#/a~1b'}}),
      'a.json': {'a/b': {type: 'string'}}
    });
    expect(resolveLocalRef(result, result.components.schemas.A)).toMatchObject({type: 'string'});
  });

  test('resolves repeated references to the same external schema', async () => {
    const result = await bundleFiles({
      'root.json': root({A: {$ref: './a.json'}, B: {$ref: './a.json'}}),
      'a.json': {type: 'string'}
    });
    for (const name of ['A', 'B']) {
      expect(resolveLocalRef(result, result.components.schemas[name])).toMatchObject({type: 'string'});
    }
  });

  test('rejects missing external files', async () => {
    await expect(bundleFiles({'root.json': root({A: {$ref: './missing.json'}})})).rejects.toThrow();
  });

  test('rejects missing external pointer targets', async () => {
    await expect(
      bundleFiles({'root.json': root({A: {$ref: './a.json#/missing'}}), 'a.json': {type: 'string'}})
    ).rejects.toThrow();
  });

  test.each([false, true])('preserves unresolved root references with relative path %s', async relative => {
    const result = await bundleFiles(
      {'root.json': root({A: {$ref: '#/components/schemas/Missing'}})},
      relative
    );
    expect(result.components.schemas.A).toEqual({$ref: '#/components/schemas/Missing'});
  });
});
