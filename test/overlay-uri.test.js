const fs = require('fs');
const os = require('os');
const path = require('path');
const {pathToFileURL} = require('url');
const {spawnSync} = require('child_process');
const {resolveOverlayExtends, validateOverlayDocumentUris} = require('../utils/overlay-uri');
const {openapiOverlay} = require('../utils/overlay');
const yaml = require('yaml');

describe('Overlay 1.2 document URI resolution', () => {
  it('uses the overlay retrieval URI when $self is absent', () => {
    expect(resolveOverlayExtends({extends: '../openapi.yaml'}, {overlayFile: '/tmp/overlays/docs.yaml'})).toBe(
      '/tmp/openapi.yaml'
    );
    expect(
      resolveOverlayExtends({extends: '../openapi.yaml'}, {overlayFile: 'https://example.com/overlays/docs.yaml'})
    ).toBe('https://example.com/openapi.yaml');
  });

  it('uses absolute $self ahead of the retrieval URI', () => {
    expect(
      resolveOverlayExtends(
        {$self: 'https://example.com/overlays/docs.yaml', extends: '../openapi.yaml'},
        {
          overlayFile: '/tmp/docs.yaml'
        }
      )
    ).toBe('https://example.com/openapi.yaml');
  });

  it('resolves relative $self before extends', () => {
    expect(
      resolveOverlayExtends(
        {$self: 'overlays/docs.yaml', extends: '../openapi.yaml'},
        {
          overlayFile: 'https://example.com/v2/root.yaml'
        }
      )
    ).toBe('https://example.com/v2/openapi.yaml');
  });

  it('decodes file URI paths and accepts absolute extends', () => {
    expect(resolveOverlayExtends({extends: 'file:///tmp/my%20api.yaml'})).toBe('/tmp/my api.yaml');
    expect(resolveOverlayExtends({extends: 'https://example.com/openapi.yaml'})).toBe(
      'https://example.com/openapi.yaml'
    );
  });

  it('supports an inline base URI and a cwd default', () => {
    expect(
      resolveOverlayExtends({extends: './openapi.yaml'}, {overlayBaseUri: 'https://example.com/v2/docs.yaml'})
    ).toBe('https://example.com/v2/openapi.yaml');
    expect(resolveOverlayExtends({extends: './openapi.yaml'})).toBe(path.resolve('openapi.yaml'));
  });

  it.each(['$self', 'extends'])('rejects fragments and malformed %s', field => {
    for (const value of ['https://example.com/doc#part', 'doc#', 'bad path.yaml', 'bad%GG.yaml', '\\bad']) {
      expect(() => validateOverlayDocumentUris({[field]: value})).toThrow(field);
    }
    expect(() => validateOverlayDocumentUris({[field]: 42})).toThrow(field);
  });

  it('allows identifier URIs but explains when they cannot be fetched', () => {
    expect(() => validateOverlayDocumentUris({$self: 'urn:overlay:docs', extends: 'urn:api:petstore'})).not.toThrow();
    expect(() => resolveOverlayExtends({extends: 'urn:api:petstore'})).toThrow('input file');
  });

  it.each(['http://127.1/api.yaml', 'http://0x7f000001/api.yaml', '//127.1/api.yaml'])(
    'rejects host normalization that changes identity: %s',
    extendsRef => {
      expect(() =>
        resolveOverlayExtends({extends: extendsRef}, {overlayBaseUri: 'http://example.com/docs.yaml'})
      ).toThrow('input file');
    }
  );

  it('retains canonical IPv4 hosts', () => {
    expect(resolveOverlayExtends({extends: 'http://127.0.0.1/api.yaml'})).toBe('http://127.0.0.1/api.yaml');
  });

  it.each([
    '%2e%2e/api.yaml',
    'https:other.example/api.yaml',
    'https:/other.example/api.yaml',
    'https:///other.example/api.yaml',
    '///other.example/api.yaml'
  ])('rejects URI normalization that changes the target: %s', extendsRef => {
    expect(() =>
      resolveOverlayExtends({extends: extendsRef}, {overlayBaseUri: 'https://example.com/overlays/docs.yaml'})
    ).toThrow('input file');
  });

  it('rejects fragmented identities in the library before applying actions', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await openapiOverlay(
        {info: {}},
        {
          overlaySet: {overlay: '1.2.0', $self: 'docs.yaml#bad', actions: [{target: '$.info', update: {title: 'Bad'}}]}
        }
      );
      expect(result.data.info).toEqual({});
      expect(result.resultData.totalUnusedActions).toBe(1);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('$self'));
    } finally {
      errors.mockRestore();
    }
  });
});

describe('CLI Overlay 1.2 integration', () => {
  let directory;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay12-'));
    fs.mkdirSync(path.join(directory, 'definitions'));
    fs.writeFileSync(
      path.join(directory, 'definitions/api.json'),
      JSON.stringify({
        openapi: '3.2.0',
        $self: 'urn:api:example',
        info: {title: 'Original', version: '1.0.0'},
        paths: {}
      })
    );
  });
  afterEach(() => fs.rmSync(directory, {recursive: true, force: true}));

  function run(overlay, input, format = 'json') {
    const overlayFile = path.join(directory, `overlay.${format}`);
    const output = path.join(directory, 'output.json');
    const document = {
      overlay: '1.2.0',
      info: {title: 'Docs', version: '1'},
      components: {actions: {docs: {fields: {update: {title: 'Overlaid'}}}}},
      actions: [{$ref: '#/components/actions/docs', target: '$.info'}],
      ...overlay
    };
    fs.writeFileSync(overlayFile, format === 'yaml' ? yaml.stringify(document) : JSON.stringify(document));
    const args = [
      path.resolve('bin/cli.js'),
      ...(input ? [input] : []),
      '--overlayFile',
      overlayFile,
      '--output',
      output,
      '--no-sort',
      '--no-bundle'
    ];
    const result = spawnSync(process.execPath, args, {encoding: 'utf8', cwd: directory});
    return {...result, document: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : undefined};
  }

  it('applies reusable actions with relative $self and no positional input', () => {
    const result = run({$self: 'definitions/docs.yaml', extends: './api.json'});
    expect(result.status).toBe(0);
    expect(result.document.info.title).toBe('Overlaid');
  });

  it('applies YAML reusable definitions and preserves OpenAPI $ref payloads', () => {
    const result = run(
      {
        extends: './definitions/api.json',
        components: {
          actions: {
            docs: {fields: {update: {$ref: '#/components/schemas/Pet'}}}
          }
        }
      },
      undefined,
      'yaml'
    );
    expect(result.status).toBe(0);
    expect(result.document.info.$ref).toBe('#/components/schemas/Pet');
    expect(result.document.info.title).toBe('Original');
  });

  it('resolves absolute file $self and encoded filenames', () => {
    fs.copyFileSync(path.join(directory, 'definitions/api.json'), path.join(directory, 'definitions/my api.json'));
    const result = run({
      $self: pathToFileURL(path.join(directory, 'definitions/docs.yaml')).href,
      extends: './my%20api.json'
    });
    expect(result.status).toBe(0);
    expect(result.document.info.title).toBe('Overlaid');
  });

  it('uses a supplied target whose $self matches a non-fetchable extends identifier', () => {
    const result = run({extends: 'urn:api:example'}, path.join(directory, 'definitions/api.json'));
    expect(result.status).toBe(0);
    expect(result.document.info.title).toBe('Overlaid');
  });

  it('uses the same resolution when falling back after a missing input', () => {
    const result = run({$self: 'definitions/docs.yaml', extends: './api.json'}, 'missing.json');
    expect(result.status).toBe(0);
    expect(result.document.info.title).toBe('Overlaid');
  });

  it('reports invalid document identity even with explicit input', () => {
    const result = run({$self: 'docs.yaml#fragment'}, path.join(directory, 'definitions/api.json'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('$self');
    expect(result.document).toBeUndefined();
  });

  it('reports non-fetchable extends when no input is supplied', () => {
    const result = run({extends: 'urn:api:example'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('input file');
  });

  it.each(['1.0.0', '1.1.0', undefined, ''])('keeps legacy path resolution for %s', overlay => {
    const result = run({
      overlay,
      $self: 'somewhere/docs.yaml',
      extends: './definitions/api.json',
      actions: [{target: '$.info', update: {title: 'Legacy'}}]
    });
    expect(result.status).toBe(0);
    expect(result.document.info.title).toBe('Legacy');
  });
});
