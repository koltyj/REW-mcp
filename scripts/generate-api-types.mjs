// Generate TypeScript types from the REW REST API Swagger document.
//
// Fetches the live spec from a running REW instance (default
// http://127.0.0.1:4735/doc.json) and generates data-contract types with
// swagger-typescript-api into src/api/generated/rew-api.ts.
//
// The Swagger document itself is intentionally NOT committed. It is fetched at
// generation time, lightly patched in memory (REW's spec sets an invalid
// `info.termsOfService`, which the swagger2openapi step rejects), and passed to
// the generator programmatically so no temp spec file touches the repo.
//
// Re-run with REW running: `npm run gen:api`. The spec must be for the API
// version the client is pinned to (SUPPORTED_API_VERSION); any other version is
// refused so the types cannot drift from the client unnoticed.
//
// Note: these types mirror what the spec DECLARES. REW's live responses deviate
// in places (e.g. POST /groups is documented as APIResponse but returns
// GroupInfo); keep those live-verified corrections in ../schemas.ts.

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateApi } from 'swagger-typescript-api';

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC_URL = process.env.REW_DOC_URL ?? 'http://127.0.0.1:4735/doc.json';
const CLIENT_PATH = resolve(HERE, '../src/api/rew-client.ts');
const OUT_DIR = resolve(HERE, '../src/api/generated');
const OUT_NAME = 'rew-api.ts';

// The API version the client is pinned to. The generated types must describe
// that same version, so it is read from the client rather than repeated here.
function supportedApiVersion() {
  const match = /SUPPORTED_API_VERSION = '([^']+)'/.exec(readFileSync(CLIENT_PATH, 'utf8'));
  if (!match) {
    throw new Error(`Could not find SUPPORTED_API_VERSION in ${CLIENT_PATH}`);
  }
  return match[1];
}

async function main() {
  const res = await fetch(SPEC_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${SPEC_URL}: HTTP ${res.status}`);
  }
  const spec = await res.json();

  // Generating from another REW version would overwrite the types with a
  // contract the client was not verified against, without any visible sign.
  const expected = supportedApiVersion();
  const actual = spec?.info?.version;
  if (actual !== expected) {
    throw new Error(
      `${SPEC_URL} describes REW API ${actual ?? 'of unknown version'}, but the client is pinned to ${expected}. ` +
        'To move to that version, re-verify the client against it, update SUPPORTED_API_VERSION in ' +
        'src/api/rew-client.ts, then run this again.'
    );
  }

  // REW's spec sets info.termsOfService to a non-URL string, which
  // swagger2openapi (used internally) rejects. Drop the offending metadata; it
  // has no effect on the generated types.
  if (spec.info) {
    delete spec.info.termsOfService;
  }

  await generateApi({
    spec,
    output: OUT_DIR,
    fileName: OUT_NAME,
    generateClient: false, // types only, no fetch/axios client
    generateRouteTypes: false,
    extractEnums: true,
    extractRequestParams: false,
    silent: true,
  });

  console.error(`Wrote generated types to ${resolve(OUT_DIR, OUT_NAME)}`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
