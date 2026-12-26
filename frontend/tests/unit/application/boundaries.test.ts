import ts from 'typescript';
import {expect, test} from 'vitest';

// Read source as text. Evaluating these modules would itself start browser
// entry points or require a renderer. Dynamic imports form lazy boundaries.
const sources = import.meta.glob<string>('/src/**/*.{ts,tsx}', {query:'?raw', import:'default', eager:true});
const graph = new Map<string, string[]>();

function edge(statement: ts.Statement) {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.isTypeOnly) return;
    const names = clause?.namedBindings;
    if (!clause?.name && names && ts.isNamedImports(names) && names.elements.length &&
      names.elements.every(item => item.isTypeOnly)) return;
  } else if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return;
    const names = statement.exportClause;
    if (names && ts.isNamedExports(names) && names.elements.length &&
      names.elements.every(item => item.isTypeOnly)) return;
  } else return;
  const specifier = statement.moduleSpecifier;
  if (specifier && ts.isStringLiteral(specifier)) return specifier.text;
}

function resolve(file: string, specifier: string) {
  if (!specifier.startsWith('.') && !specifier.startsWith('@/') && !specifier.startsWith('/')) return specifier;
  const path = new URL(specifier.replace(/^@\//, '/src/'), 'https://arena.invalid' + file).pathname;
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(suffix => path + suffix).find(key => key in sources) ?? path;
}

function dependencies(file: string) {
  const existing = graph.get(file);
  if (existing) return existing;
  const ast = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest);
  const imports = ast.statements.flatMap(statement => {
    const name = edge(statement);
    return name ? [resolve(file, name)] : [];
  });
  graph.set(file, imports);
  return imports;
}

// Include the whole dependency chain in the failure so the first incorrect
// import can be found even when it arrived through a re-export.
function violations(roots: string[], forbidden: (file: string) => boolean) {
  expect(roots.length).toBeGreaterThan(0);
  const found: string[] = [];
  const visited = new Set<string>();
  function visit(file: string, chain: string[]) {
    if (forbidden(file)) { found.push([...chain, file].join(' → ')); return; }
    if (!(file in sources) || visited.has(file)) return;
    visited.add(file);
    for (const next of dependencies(file)) visit(next, [...chain, file]);
  }
  for (const file of roots) {
    expect(sources[file], file).toBeDefined();
    visit(file, []);
  }
  return found;
}

const modules = (folder: string) => Object.keys(sources).filter(file => file.startsWith('/src/' + folder + '/'));

test('core can depend only on Effect and other core modules', () => {
  expect(violations(modules('core'), file => !file.startsWith('/src/core/') && !/^effect(\/|$)/.test(file))).toEqual([]);
});

test('application services can be composed without any view library', () => {
  const services = [
    'accounts/session', 'accounts/browserSession', 'accounts/library', 'accounts/repository',
    'robots/repository', 'devices/catalog', 'scene/scene-source', 'scene/editor', 'simulation/project',
    'control/remote', 'teaching/bench', 'teaching/feedback', 'navigation/tuning-session',
    'navigation/feedback', 'navigation/routes', 'navigation/mission', 'vehicle/monitor',
    'vehicle/agentUpdate', 'vehicle/registry', 'downloads/access', 'downloads/installer', 'downloads/transfer',
  ].map(name => '/src/' + name + '.ts');
  const ui = /^(?:react(?:-dom|-router-dom)?|@mui|@emotion|flexlayout-react|lucide-react|\/src\/ui)(?:\/|$)/;
  expect(violations([...modules('application'), ...services], file => ui.test(file) || file.endsWith('.tsx'))).toEqual([]);
});

test('the public login entry keeps the authorized workspace behind a lazy import', () => {
  const privateCode = /^\/src\/(?:App\.tsx|accounts\/Workspace\.tsx|(?:application|control|devices|models|navigation|projects|robots|scene|simulation|teaching|vehicle)\/)/;
  const heavy = /^(?:three|@mujoco|@xterm|flexlayout-react)(?:\/|$)/;
  expect(violations(['/src/site.tsx'], file => privateCode.test(file) || heavy.test(file))).toEqual([]);
});
