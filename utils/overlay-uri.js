const path = require('path');
const {pathToFileURL, fileURLToPath} = require('url');

function validateOverlayDocumentUris(document) {
  for (const field of ['$self', 'extends']) {
    if (!Object.prototype.hasOwnProperty.call(document, field)) continue;
    const reference = document[field];
    if (
      typeof reference !== 'string' ||
      /[^A-Za-z0-9\-._~:/?\[\]@!$&'()*+,;=%]/u.test(reference) ||
      /%(?![0-9a-f]{2})/iu.test(reference)
    ) {
      throw new Error(`Overlay "${field}" must be a URI reference without a fragment.`);
    }
    try {
      new URL(reference, 'file:///overlay.yaml');
    } catch {
      throw new Error(`Overlay "${field}" must be a valid URI reference.`);
    }
  }
}

function retrievalUri(options) {
  const location = options.overlayBaseUri ?? options.overlayFile;
  if (location === undefined) return pathToFileURL(path.resolve('overlay.yaml')).href;
  if (typeof location !== 'string') throw new Error('Overlay base URI must be a string.');
  assertPortableResolution(location);
  if (/^[a-z][a-z0-9+.-]*:/iu.test(location)) return new URL(location).href;
  return pathToFileURL(path.resolve(location)).href;
}

function resolveOverlayExtends(document, options = {}) {
  validateOverlayDocumentUris(document);
  for (const reference of [document.$self, document.extends]) {
    if (reference !== undefined) assertPortableResolution(reference);
  }
  const retrieval = retrievalUri(options);
  let resolved;
  try {
    const base = document.$self === undefined ? retrieval : new URL(document.$self, retrieval).href;
    resolved = new URL(document.extends, base);
  } catch {
    throw new Error(
      'Unable to resolve Overlay "extends" against its base URI; provide an input file or overlayBaseUri.'
    );
  }
  if (resolved.protocol === 'file:') return fileURLToPath(resolved);
  if (resolved.protocol === 'http:' || resolved.protocol === 'https:') return resolved.href;
  throw new Error(`Overlay "extends" identifies "${resolved.href}"; provide an input file for this URI scheme.`);
}

// The existing file/HTTP loaders use WHATWG URLs. These RFC3986-valid forms
// would change identity during that conversion; require an explicit target.
function assertPortableResolution(reference) {
  const pathname = reference.split('?')[0];
  const encodedDots = pathname
    .split('/')
    .some(segment => /%2e/iu.test(segment) && /^\.{1,2}$/u.test(segment.replace(/%2e/giu, '.')));
  const malformedHttpAuthority = /^https?:/iu.test(reference) && !/^https?:\/\/[^/?#]/iu.test(reference);
  const authority = reference.match(/^(?:https?:)?\/\/([^/?#]*)/iu)?.[1];
  let changedHost = false;
  if (authority !== undefined && !malformedHttpAuthority) {
    const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
    const hostname = hostPort.startsWith('[') ? hostPort.slice(0, hostPort.indexOf(']') + 1) : hostPort.split(':')[0];
    changedHost = hostname.toLowerCase() !== new URL(reference, 'https://overlay.invalid/').hostname.toLowerCase();
  }
  if (
    encodedDots ||
    changedHost ||
    malformedHttpAuthority ||
    /^file:(?:[^/]|$)/iu.test(reference) ||
    reference.startsWith('///')
  ) {
    throw new Error('Overlay URI resolution would normalize the document identity; provide an input file.');
  }
}

module.exports = {resolveOverlayExtends, validateOverlayDocumentUris};
