import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const workspacePackages = new Map([
  [
    '@federated-module-runtime/contracts',
    {
      directory: 'contracts',
      dependencies: [],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/core',
    {
      directory: 'core',
      dependencies: [
        '@dagrejs/graphlib',
        '@federated-module-runtime/contracts',
        'async-mutex',
        'semver',
      ],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/dom',
    {
      directory: 'dom',
      dependencies: ['@federated-module-runtime/contracts'],
      internalDevDependencies: ['@federated-module-runtime/core'],
    },
  ],
  [
    '@federated-module-runtime/react',
    {
      directory: 'react',
      dependencies: ['@federated-module-runtime/contracts'],
      peerDependencies: ['react', 'react-dom'],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/vue',
    {
      directory: 'vue',
      dependencies: ['@federated-module-runtime/contracts'],
      peerDependencies: ['vue'],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/svelte',
    {
      directory: 'svelte',
      dependencies: ['@federated-module-runtime/contracts'],
      peerDependencies: ['svelte'],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/ember',
    {
      directory: 'ember',
      dependencies: ['@federated-module-runtime/contracts'],
      peerDependencies: ['ember-source'],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/esm-loader',
    {
      directory: 'esm-loader',
      dependencies: ['@federated-module-runtime/contracts'],
      internalDevDependencies: [],
      dynamicImport: true,
    },
  ],
  [
    '@federated-module-runtime/webpack',
    {
      directory: 'webpack',
      dependencies: ['@federated-module-runtime/contracts'],
      internalDevDependencies: [],
    },
  ],
  [
    '@federated-module-runtime/opentelemetry',
    {
      directory: 'opentelemetry',
      dependencies: ['@federated-module-runtime/contracts', '@opentelemetry/api'],
      internalDevDependencies: [],
    },
  ],
]);
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts']);
const violations = [];

function collectSourceFiles(directory) {
  const files = [];

  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const stats = statSync(path);

    if (stats.isDirectory()) {
      files.push(...collectSourceFiles(path));
    } else if (sourceExtensions.has(extname(path))) {
      files.push(path);
    }
  }

  return files;
}

function report(file, node, sourceFile, message) {
  const location = node.getStart(sourceFile);
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(location);

  violations.push(`${relative(root, file)}:${line + 1}:${character + 1} ${message}`);
}

function getPackageName(specifier) {
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');

    return scope && name ? `${scope}/${name}` : specifier;
  }

  return specifier.split('/')[0] ?? specifier;
}

function inspectSpecifier(specifier, file, node, sourceFile, packageName, sourceRoot) {
  if (specifier.startsWith('.')) {
    const resolvedPath = resolve(dirname(file), specifier);

    if (resolvedPath !== sourceRoot && !resolvedPath.startsWith(`${sourceRoot}${sep}`)) {
      report(file, node, sourceFile, `imports outside its package source boundary: '${specifier}'`);
    }

    return;
  }

  const importedPackage = getPackageName(specifier);
  const policy = workspacePackages.get(packageName);
  const allowedDependencies = new Set([...policy.dependencies, ...(policy.peerDependencies ?? [])]);

  if (!allowedDependencies.has(importedPackage)) {
    report(file, node, sourceFile, `imports forbidden or undeclared module '${specifier}'`);

    return;
  }

  if (specifier !== importedPackage) {
    report(file, node, sourceFile, `uses unsupported package subpath '${specifier}'`);
  }
}

for (const [packageName, policy] of workspacePackages) {
  const packageRoot = join(root, 'packages', policy.directory);
  const sourceRoot = join(packageRoot, 'src');
  const packageJsonPath = join(packageRoot, 'package.json');
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  const runtimeDependencies = Object.keys(packageJson.dependencies ?? {}).sort();
  const expectedDependencies = [...policy.dependencies].sort();

  if (packageJson.name !== packageName) {
    violations.push(
      `packages/${policy.directory}/package.json declares '${packageJson.name}', expected '${packageName}'`,
    );
  }

  if (JSON.stringify(runtimeDependencies) !== JSON.stringify(expectedDependencies)) {
    violations.push(
      `packages/${policy.directory}/package.json runtime dependencies must be exactly: ${expectedDependencies.join(', ') || '(none)'}`,
    );
  }

  if (policy.peerDependencies !== undefined) {
    const peerDependencies = Object.keys(packageJson.peerDependencies ?? {}).sort();
    const expectedPeerDependencies = [...policy.peerDependencies].sort();

    if (JSON.stringify(peerDependencies) !== JSON.stringify(expectedPeerDependencies)) {
      violations.push(
        `packages/${policy.directory}/package.json peer dependencies must be exactly: ${expectedPeerDependencies.join(', ') || '(none)'}`,
      );
    }
  }

  const internalDevDependencies = Object.keys(packageJson.devDependencies ?? {})
    .filter((dependency) => workspacePackages.has(dependency))
    .sort();
  const expectedInternalDevDependencies = [...policy.internalDevDependencies].sort();

  if (JSON.stringify(internalDevDependencies) !== JSON.stringify(expectedInternalDevDependencies)) {
    violations.push(
      `packages/${policy.directory}/package.json internal devDependencies must be exactly: ${expectedInternalDevDependencies.join(', ') || '(none)'}`,
    );
  }

  for (const file of collectSourceFiles(sourceRoot)) {
    const sourceText = readFileSync(file, 'utf8');
    const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);

    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (ts.isStringLiteralLike(node.moduleSpecifier)) {
          inspectSpecifier(
            node.moduleSpecifier.text,
            file,
            node,
            sourceFile,
            packageName,
            sourceRoot,
          );
        } else {
          report(file, node, sourceFile, 'contains a non-literal import/export specifier');
        }
      }

      if (ts.isImportTypeNode(node)) {
        const argument = node.argument;
        const specifier =
          ts.isLiteralTypeNode(argument) && ts.isStringLiteralLike(argument.literal)
            ? argument.literal.text
            : undefined;

        if (specifier === undefined) {
          report(file, node, sourceFile, 'contains a non-literal import type');
        } else {
          inspectSpecifier(specifier, file, node, sourceFile, packageName, sourceRoot);
        }
      }

      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const argument = node.arguments[0];

        if (!argument || !ts.isStringLiteralLike(argument)) {
          if (!workspacePackages.get(packageName).dynamicImport) {
            report(file, node, sourceFile, 'contains a non-literal dynamic import');
          }
        } else {
          inspectSpecifier(argument.text, file, node, sourceFile, packageName, sourceRoot);
        }
      }

      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require'
      ) {
        report(file, node, sourceFile, 'uses require(); use an explicit ESM import instead');
      }

      if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        report(
          file,
          node,
          sourceFile,
          'uses import-equals/require(); use an explicit ESM import instead',
        );
      }

      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === 'module' &&
        node.expression.name.text === 'require'
      ) {
        report(file, node, sourceFile, 'uses module.require(); use an explicit ESM import instead');
      }

      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

if (violations.length > 0) {
  const details = violations.map((item) => `- ${item}`).join('\n');

  process.stderr.write(`FMR workspace dependency boundary violations:\n${details}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('FMR workspace dependency boundaries passed.\n');
}
