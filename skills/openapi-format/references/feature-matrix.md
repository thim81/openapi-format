# openapi-format feature matrix

This matrix summarizes CLI/config options, defaults, and notable interactions.

## Input and output

| Option           | Type     | Default                           | Effect                             | Notes                                                   |
|------------------|----------|-----------------------------------|------------------------------------|---------------------------------------------------------|
| `oaFile`         | argument | required unless overlay `extends` | Input OpenAPI/AsyncAPI source      | Supports local path and remote URL.                     |
| `--output`, `-o` | path     | none                              | Write output to file or split root | Required for `--split`.                                 |
| `--json`         | boolean  | false                             | Print stdout as JSON               | Affects stdout formatting when no output file is given. |
| `--yaml`         | boolean  | false                             | Print stdout as YAML               | Affects stdout formatting when no output file is given. |

## Config loading and precedence

| Source                    | Applied when                       | Priority |
|---------------------------|------------------------------------|----------|
| `.openapiformatrc` in CWD | only when `--configFile` is absent | lowest   |
| `--configFile`            | when provided                      | middle   |
| CLI flags                 | always                             | highest  |

Normalization behavior:
- `--no-sort` sets `sort=false`.
- `--no-bundle` sets `bundle=false`.

Defaults with explicit fallback logic:
- `sort=true`
- `bundle=true`
- `keepComments=false`
- `sortComponentsProps=false`
- `split=false`
- `lineWidth=-1`

## Sorting

| Option                  | Type    | Default            | Effect                                      | Notes                                       |
|-------------------------|---------|--------------------|---------------------------------------------|---------------------------------------------|
| `--sortFile`, `-s`      | path    | `defaultSort.json` | Field order priorities                      | Used when `sort=true`.                      |
| `--no-sort`             | boolean | false              | Disable sorting                             | Skips sort stage entirely.                  |
| `--sortComponentsFile`  | path    | none               | Alphabetize listed component groups         | See `defaultSortComponents.json`.           |
| `--sortComponentsProps` | boolean | false              | Alphabetize schema properties in components | Scope is `components.schemas.*.properties`. |
| `sortSet.sortPathsBy`   | enum    | `original`         | Path order mode                             | Values: `original`, `path`, `tags`.         |

## Filtering

| Key                      | Type             | Semantics                                           |
|--------------------------|------------------|-----------------------------------------------------|
| `methods`                | string[]         | Remove matching HTTP methods from path items        |
| `inverseMethods`         | string[]         | Keep only matching methods                          |
| `tags`                   | string[]         | Remove operations/tag entries with matching tags    |
| `inverseTags`            | string[]         | Keep operations/tag entries with matching tags      |
| `operationIds`           | string[]         | Remove matching operationIds                        |
| `inverseOperationIds`    | string[]         | Keep only matching operationIds                     |
| `operations`             | string[]         | Remove matching `path#method` patterns              |
| `flags`                  | string[]         | Remove objects containing matching marker keys      |
| `inverseFlags`           | string[]         | Keep objects containing matching marker keys        |
| `flagValues`             | object[]         | Remove objects/values matching key-value markers    |
| `inverseFlagValues`      | object[]         | Keep objects matching marker key-values             |
| `responseContent`        | string[]         | Remove matching response media types                |
| `inverseResponseContent` | string[]         | Keep only matching response media types             |
| `requestContent`         | string[]         | Remove matching request media types                 |
| `inverseRequestContent`  | string[]         | Keep only matching request media types              |
| `unusedComponents`       | string[]         | Remove unreferenced components recursively          |
| `stripFlags`             | string[]         | Remove flag keys after filtering                    |
| `textReplace`            | object[]         | Replace text in `description`, `summary`, and `url` |
| `preserveEmptyObjects`   | boolean/string[] | Preserve selected empty objects instead of pruning  |

Important behavior:
- Filter stage is recursive and may run multiple passes to remove now-unused components.
- Empty path items are removed when no operations remain.

## Casing

| Option (`casingSet`)                                                                                                                                                                                     | Effect                                                                 |
|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------|
| `operationId`                                                                                                                                                                                            | Casing for operation IDs                                               |
| `operationIdKeepChars`                                                                                                                                                                                   | Extra characters to preserve while casing `operationId`                |
| `summary` / `description`                                                                                                                                                                                | Casing for operation summaries and descriptions                        |
| `summaryKeepChars` / `descriptionKeepChars`                                                                                                                                                              | Extra characters to preserve while casing summaries and descriptions   |
| `properties`                                                                                                                                                                                             | Casing for schema/path property keys and required names                |
| `propertiesKeepChars`                                                                                                                                                                                    | Extra characters to preserve while casing properties                   |
| `parametersQuery` / `parametersHeader` / `parametersPath` / `parametersCookie`                                                                                                                           | Casing for inline parameter names by location                          |
| `parametersQueryKeepChars` / `parametersHeaderKeepChars` / `parametersPathKeepChars` / `parametersCookieKeepChars`                                                                                       | Extra characters to preserve while casing inline parameter names       |
| `componentsSchemas` / `componentsExamples` / `componentsHeaders` / `componentsResponses` / `componentsRequestBodies` / `componentsSecuritySchemes`                                                       | Casing for component keys                                              |
| `componentsSchemasKeepChars` / `componentsExamplesKeepChars` / `componentsHeadersKeepChars` / `componentsResponsesKeepChars` / `componentsRequestBodiesKeepChars` / `componentsSecuritySchemesKeepChars` | Extra characters to preserve while casing component keys               |
| `componentsParametersQuery` / `componentsParametersHeader` / `componentsParametersPath` / `componentsParametersCookie`                                                                                   | Casing for `components.parameters` keys by parameter `in`              |
| `componentsParametersQueryKeepChars` / `componentsParametersHeaderKeepChars` / `componentsParametersPathKeepChars` / `componentsParametersCookieKeepChars`                                               | Extra characters to preserve while casing `components.parameters` keys |

Reference behavior:
- Related `$ref` values are updated for renamed component keys.
- Custom keep chars are merged with the built-in defaults (`$`, `@`).

## Generate

| Key (`generateSet`)   | Type    | Default | Effect                                         |
|-----------------------|---------|---------|------------------------------------------------|
| `operationIdTemplate` | string  | none    | Template used to generate operationIds         |
| `overwriteExisting`   | boolean | false   | If true, regenerate even existing operationIds |

Template resolves against operation context using internal parse template utilities.

## Overlay

| Option                | Type | Effect                                           |
|-----------------------|------|--------------------------------------------------|
| `--overlayFile`, `-l` | path | Load overlay actions and apply to input document |

Notable behavior:
- If no input file is provided and overlay includes `extends`, CLI uses that value as effective input.
- Overlay 1.0.x, 1.1.x, and missing/blank versions retain existing behavior; local `extends` resolves relative to the overlay file directory.
- Explicit Overlay 1.2.x enables reusable `components.actions` references and resolves `extends` against `$self` or the overlay retrieval URI. `$self` and `extends` cannot contain fragments.
- Reusable modifiers are nested in `fields`; the reference supplies `target` and may override action fields. Only fragment-only references into `components.actions` are supported.
- Overlay 1.2 uses RFC JSONPath without legacy array `.length` access, concatenates nested arrays, and rejects incompatible merge types and mixed target categories. Zero target matches succeed without changes.
- Overlay 1.2 supports mixed and multiple-filter selector lists, preserving their order and duplicate matches through a jsonpathly-backed adapter.
- Inline Overlay 1.2 configuration can supply `overlayBaseUri`; absent a base URI or overlay file, resolution uses the current directory.
- CLI reports action usage summary and unused actions in verbose logs.

## Convert and rename

| Option        | Type   | Effect                        |
|---------------|--------|-------------------------------|
| `--convertTo` | string | Convert OpenAPI to 3.1 or 3.2 |
| `--rename`    | string | Replace `info.title`          |

Convert stage details:
- Converts nullable/exclusive limits/example/const forms as needed.
- `x-webhooks` migration is handled.
- Additional 3.2 transforms are applied when target is 3.2.

## Split and bundle

| Option        | Type    | Default | Effect                                            |
|---------------|---------|---------|---------------------------------------------------|
| `--split`     | boolean | false   | Write multi-file output structure                 |
| `--no-bundle` | boolean | false   | Disable local/remote `$ref` bundling during parse |

Split behavior:
- Requires `--output`.
- Writes component files, path files, and a root split spec.

## Pipeline order

The CLI runs transformations in this exact sequence:
1. generate
2. filter
3. overlay
4. sort
5. casing
6. convertTo
7. rename
8. write output (single file or split) or print stdout
