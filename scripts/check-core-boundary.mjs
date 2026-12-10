import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const coreRoot = join(root, 'packages', 'core');
const sourceRoot = join(coreRoot, 'src');
const packageJson = JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8'));
const allowedPackagePrefix = '@federated-module-runtime/';
const allowedExternalDependencies = new Set(['@dagrejs/graphlib', 'async-mutex', 'semver']);
const violations = [];

function collectTypeScriptFiles(directory) {
  const files = [];

  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const stats = statSync(path);

    if (stats.isDirectory()) {
      files.push(...collectTypeScriptFiles(path));
    } else if (extname(path) === '.ts' || extname(path) === '.tsx') {
      files.push(path);
    }
  }

  return files;
}

function inspectModuleSpecifier(specifier, file, node, sourceFile) {
  if (
    (specifier.startsWith(allowedPackagePrefix) || allowedExternalDependencies.has(specifier)) &&
    Object.hasOwn(dependencies, specifier)
  ) {
    return;
  }

  if (specifier.startsWith('.')) {
    const resolvedPath = resolve(dirname(file), specifier);

    if (resolvedPath === sourceRoot || resolvedPath.startsWith(`${sourceRoot}${sep}`)) {
      return;
    }
  }

  const location = node.getStart(sourceFile);
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(location);

  violations.push(
    `${relative(root, file)}:${line + 1}:${character + 1} imports forbidden module '${specifier}'`,
  );
}

const dependencies = {
  ...packageJson.dependencies,
  ...packageJson.devDependencies,
  ...packageJson.optionalDependencies,
  ...packageJson.peerDependencies,
};

for (const dependency of Object.keys(dependencies)) {
  if (
    !dependency.startsWith(allowedPackagePrefix) &&
    !allowedExternalDependencies.has(dependency)
  ) {
    violations.push(`packages/core/package.json declares forbidden dependency '${dependency}'`);
  }
}

for (const file of collectTypeScriptFiles(sourceRoot)) {
  const sourceText = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);

  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (ts.isStringLiteralLike(node.moduleSpecifier)) {
        inspectModuleSpecifier(node.moduleSpecifier.text, file, node, sourceFile);
      } else {
        violations.push(`${relative(root, file)} contains a non-literal import/export specifier`);
      }
    }

    if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      const specifier =
        ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)
          ? argument.literal.text
          : undefined;

      if (specifier === undefined) {
        violations.push(`${relative(root, file)} contains a non-literal import type`);
      } else {
        inspectModuleSpecifier(specifier, file, node, sourceFile);
      }
    }

    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];

      if (!argument || !ts.isStringLiteralLike(argument)) {
        violations.push(`${relative(root, file)} contains a non-literal dynamic import`);
      } else {
        inspectModuleSpecifier(argument.text, file, node, sourceFile);
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require'
    ) {
      violations.push(
        `${relative(root, file)} uses require(); use an explicit FMR contract instead`,
      );
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

if (violations.length > 0) {
  const details = violations.map((item) => `- ${item}`).join('\n');

  process.stderr.write(`FMR core dependency boundary violations:\n${details}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('FMR core dependency boundary passed.\n');
}
