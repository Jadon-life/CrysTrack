import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const nativeRequire = createRequire(import.meta.url);
const modules = new Map();
function load(url) {
  if (modules.has(url.href)) return modules.get(url.href).exports;
  const loaded = { exports: {} };
  modules.set(url.href, loaded);
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function('require', 'module', 'exports', outputText)(
    name => name.startsWith('.') ? load(new URL(`${name}.ts`, url)) : nativeRequire(name),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const root = new URL('../src/lib/', import.meta.url);
export const { sortDump } = load(new URL('dump-sorter.ts', root));
export const { modelWeights, LIVE_BASELINE_VERSION, CANDIDATE_VERSION } = load(new URL('dump-shadow.ts', root));
