import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(testDirectory, '..');
const workspaceRoot = resolve(packageRoot, '../..');
const browserGlobals = new Set([
  'window',
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'MutationObserver',
  'customElements',
  'navigator',
  'localStorage',
  'sessionStorage',
  'XMLHttpRequest',
  'fetch',
]);

function collectTypeScriptFiles(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const stats = statSync(path);

    if (stats.isDirectory()) {
      files.push(...collectTypeScriptFiles(path));
    } else if (/\.(?:ts|tsx|mts|cts)$/.test(path)) {
      files.push(path);
    }
  }

  return files;
}

describe('core architecture boundaries', () => {
  it('keeps core and canonical contracts independent of browser globals', () => {
    const sourceRoots = [
      join(packageRoot, 'src'),
      join(workspaceRoot, 'packages', 'contracts', 'src'),
    ];
    const violations: string[] = [];

    for (const sourceRoot of sourceRoots) {
      for (const path of collectTypeScriptFiles(sourceRoot)) {
        const source = ts.createSourceFile(
          path,
          readFileSync(path, 'utf8'),
          ts.ScriptTarget.Latest,
          true,
        );

        function visit(node: ts.Node): void {
          if (ts.isIdentifier(node) && browserGlobals.has(node.text)) {
            const parent = node.parent;
            const isPropertyName =
              (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
              (ts.isPropertyAssignment(parent) && parent.name === node) ||
              (ts.isMethodDeclaration(parent) && parent.name === node) ||
              (ts.isPropertyDeclaration(parent) && parent.name === node);

            if (!isPropertyName) {
              const { line, character } = source.getLineAndCharacterOfPosition(
                node.getStart(source),
              );

              violations.push(
                `${path.slice(workspaceRoot.length + 1)}:${line + 1}:${character + 1} references browser global '${node.text}'`,
              );
            }
          }

          ts.forEachChild(node, visit);
        }

        visit(source);
      }
    }

    expect(violations).toEqual([]);
  });

  it('runs the core package in a non-DOM Node environment', async () => {
    expect(typeof globalThis).toBe('object');
    expect('document' in globalThis).toBe(false);
    expect('window' in globalThis).toBe(false);

    const core = await import('../src/index.js');

    expect(core.FMRRuntime).toBeTypeOf('function');
    expect(core.createResolutionPlan).toBeTypeOf('function');
  });
});
