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

const files = Object.keys(sources);
const view = (file: string) => file.endsWith('.tsx') || /\/use[A-Z][^/]*\.ts$/.test(file);
const ui = /^(?:react(?:-dom|-router-dom)?|@mui|@emotion|flexlayout-react|lucide-react|\/src\/ui)(?:\/|$)/;

test('application services and Effect workflows compose without any view library', () => {
  // Include new service modules automatically, even if no screen imports them yet.
  const workflows = files.filter(file => !view(file) && !ui.test(file)
    && dependencies(file).some(name => /^effect(?:\/(?:Context|Effect|Layer))?$/.test(name)));
  const domain = ['projects/open', 'scene/edits', 'scene/history', 'teaching/motion', 'robots/assembly'];
  const roots = [...modules('application'), ...workflows, ...domain.map(name => '/src/' + name + '.ts')];
  expect(violations(roots, file => ui.test(file) || view(file))).toEqual([]);
});

const heavy = /^(?:three|meshoptimizer|@mujoco|@xterm|flexlayout-react)(?:\/|$)/;

test('the public login entry keeps the authorized workspace behind a lazy import', () => {
  const privateCode = /^\/src\/(?:(?:App|Workspace|accounts\/Workspace)\.tsx|downloads\/(?:library|services|loadModel)\.ts|(?:application|control|desktop|devices|models|navigation|projects|robots|scene|simulation|teaching|vehicle)\/)/;
  expect(violations(['/src/site.tsx'], file => privateCode.test(file) || heavy.test(file))).toEqual([]);
});

test('the workspace directory keeps 3D, terminal and docking code behind feature imports', () => {
  // The common layout stylesheet is intentionally preloaded with the workspace.
  expect(violations(['/src/Workspace.tsx'], file => heavy.test(file) && !file.endsWith('.css'))).toEqual([]);
});

test('only the application host owns a ManagedRuntime', () => {
  expect(files.filter(file => dependencies(file).includes('effect/ManagedRuntime'))).toEqual(['/src/core/application.ts']);
});

test('views run work through their application and leave I/O to the supplied ports', () => {
  const violations: string[] = [];
  for (const file of files.filter(view)) {
    const ast = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest);
    const report = (node: ts.Node) => {
      const {line} = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      violations.push(file + ':' + (line + 1) + ' ' + node.getText(ast));
    };
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node)) {
        const name = edge(node);
        const bindings = node.importClause?.namedBindings;
        if (name && bindings && ts.isNamedImports(bindings)) {
          const target = resolve(file, name);
          for (const item of bindings.elements) {
            const key = (item.propertyName ?? item.name).text;
            if (item.isTypeOnly) continue;
            if ((target === 'effect/Effect' && key.startsWith('run')) ||
              (target === '/src/core/tasks.ts' && ['run', 'observe', 'consume'].includes(key)) ||
              (target === '/src/downloads/peer.ts' && key === 'peer') ||
              (target === '/src/downloads/library.ts' && key === 'downloads') ||
              ['workspaceTask', 'workspaceContext'].includes(key)) report(item);
          }
        }
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const call = node.expression.getText(ast);
        if (/^(?:(?:globalThis|window)\.)?(?:fetch|WebSocket|Worker|XMLHttpRequest)$/.test(call)
          || /^Effect\.run/.test(call)) report(node.expression);
      }
      if (ts.isIdentifier(node) && ['localStorage', 'sessionStorage'].includes(node.text)) report(node);
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  expect(violations).toEqual([]);
});
