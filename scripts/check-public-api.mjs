import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const packageContracts = {
  contracts: {
    name: '@federated-module-runtime/contracts',
    values: [],
    types: [
      'AdapterId',
      'ArtifactId',
      'ArtifactIdentity',
      'CapabilityAccess',
      'CapabilityBinding',
      'CapabilityDeclaration',
      'CapabilityId',
      'CapabilityProviderSelection',
      'CapabilityRequirement',
      'Generation',
      'InstanceDisposalFailure',
      'InstanceDisposalReport',
      'InstanceId',
      'IntegrationDescriptor',
      'JsonObject',
      'JsonPrimitive',
      'JsonValue',
      'LoadRequest',
      'LoadedModule',
      'LoaderId',
      'ModuleAdapter',
      'ModuleAdapterCapabilities',
      'ModuleCleanupSnapshot',
      'ModuleDependency',
      'ModuleId',
      'ModuleInstance',
      'ModuleInstanceSnapshot',
      'ModuleLifecycleState',
      'ModuleLoader',
      'ModuleManifest',
      'ModuleRequest',
      'ModuleUpdate',
      'MountCommitResult',
      'MountTarget',
      'MountedHandle',
      'OperationId',
      'PreparedMount',
      'RegistrySnapshot',
      'ResolutionDecision',
      'ResolutionDecisionKind',
      'ResolutionDecisionReason',
      'ResolutionPolicy',
      'ResolvedDependency',
      'ResolvedModule',
      'ResolvedPlan',
      'ResourceCleanupContext',
      'ResourceCleanupFailure',
      'ResourceDisposalReport',
      'ResourceScope',
      'RuntimeContext',
      'RuntimeDecision',
      'RuntimeDiagnostics',
      'RuntimeError',
      'RuntimeErrorCode',
      'RuntimeErrorOrigin',
      'RuntimeEvent',
      'RuntimeId',
      'RuntimeOperationOutcome',
      'RuntimeSnapshot',
      'RuntimeTrace',
      'SemanticVersion',
      'SpanId',
      'TraceId',
      'VersionBound',
      'VersionRange',
    ],
  },
  core: {
    name: '@federated-module-runtime/core',
    values: [
      'FMRRuntime',
      'FMRRuntimeError',
      'ModuleRegistry',
      'ModuleResourceScope',
      'assertJsonObject',
      'assertModuleId',
      'canonicalManifest',
      'compareVersions',
      'invalidManifest',
      'normalizeManifest',
      'resolveIntegrations',
      'satisfiesVersionRange',
      'validateSemanticVersion',
      'validateVersionRange',
      'versionToString',
    ],
    types: [
      'ActivationOptions',
      'AdapterId',
      'ArtifactId',
      'ArtifactIdentity',
      'CapabilityAccess',
      'FMRRuntimeError',
      'CapabilityBinding',
      'CapabilityDeclaration',
      'CapabilityId',
      'CapabilityProviderSelection',
      'CapabilityRequirement',
      'FMRRuntime',
      'FMRRuntimeOptions',
      'Generation',
      'InstanceDisposalFailure',
      'InstanceDisposalReport',
      'InstanceId',
      'IntegrationDescriptor',
      'JsonObject',
      'JsonPrimitive',
      'JsonValue',
      'LoadRequest',
      'LoadedModule',
      'LoaderId',
      'ModuleAdapter',
      'ModuleAdapterCapabilities',
      'ModuleCleanupSnapshot',
      'ModuleDependency',
      'ModuleId',
      'ModuleInstance',
      'ModuleInstanceSnapshot',
      'ModuleLifecycleState',
      'ModuleLoader',
      'ModuleManifest',
      'ModuleRegistry',
      'ModuleRegistryOptions',
      'ModuleRequest',
      'ModuleResourceScope',
      'ModuleUpdate',
      'MountCommitResult',
      'MountTarget',
      'MountedHandle',
      'OperationId',
      'PreparedMount',
      'RegistryMutationResult',
      'RegistrySnapshot',
      'ReplacementOptions',
      'ResolutionDecision',
      'ResolutionDecisionKind',
      'ResolutionDecisionReason',
      'ResolutionPolicy',
      'ResolvedDependency',
      'ResolvedIntegrations',
      'ResolvedModule',
      'ResolvedPlan',
      'ResourceCleanupContext',
      'ResourceCleanupFailure',
      'ResourceDisposalReport',
      'ResourceScope',
      'RuntimeContext',
      'RuntimeDecision',
      'RuntimeDiagnostics',
      'RuntimeError',
      'RuntimeErrorCode',
      'RuntimeErrorOptions',
      'RuntimeErrorOrigin',
      'RuntimeEvent',
      'RuntimeId',
      'RuntimeOperationOutcome',
      'RuntimeSnapshot',
      'RuntimeTrace',
      'SemanticVersion',
      'SpanId',
      'TraceId',
      'VersionBound',
      'VersionRange',
    ],
  },
  dom: {
    name: '@federated-module-runtime/dom',
    values: ['createDOMModuleAdapter'],
    types: ['DOMModuleFactory', 'DOMModuleInstance', 'DOMModuleNamespace'],
  },
  'esm-loader': {
    name: '@federated-module-runtime/esm-loader',
    values: ['createESMModuleLoader'],
    types: ['ESMModuleLoaderOptions', 'ESMModuleSpecifier'],
  },
  opentelemetry: {
    name: '@federated-module-runtime/opentelemetry',
    values: ['instrumentRuntimeDiagnostics'],
    types: ['FMRDiagnosticRecord', 'OpenTelemetryInstrumentationOptions'],
  },
};

const violations = [];
const expectedExportMap = {
  '.': {
    import: { types: './dist/index.d.ts', default: './dist/index.js' },
    require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
  },
};

function sorted(values) {
  return [...values].sort();
}

function compareList(label, actual, expected) {
  const actualSorted = sorted(actual);
  const expectedSorted = sorted(expected);

  if (JSON.stringify(actualSorted) !== JSON.stringify(expectedSorted)) {
    const unexpected = actualSorted.filter((name) => !expectedSorted.includes(name));
    const missing = expectedSorted.filter((name) => !actualSorted.includes(name));

    violations.push(
      `${label}: ${[
        ...(unexpected.length ? [`unexpected [${unexpected.join(', ')}]`] : []),
        ...(missing.length ? [`missing [${missing.join(', ')}]`] : []),
      ].join('; ')}`,
    );
  }
}

const configPath = resolve(root, 'tsconfig.json');
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);

if (configFile.error) {
  const message = ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n');

  violations.push(`tsconfig.json: ${message}`);
} else {
  const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
  const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
  const checker = program.getTypeChecker();

  for (const [directory, contract] of Object.entries(packageContracts)) {
    const packageRoot = resolve(root, 'packages', directory);
    const packageJsonPath = resolve(packageRoot, 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    const entryPath = resolve(packageRoot, 'src/index.ts');
    const entryFile = program.getSourceFile(entryPath);

    if (packageJson.name !== contract.name) {
      violations.push(
        `packages/${directory}/package.json: expected package name '${contract.name}', ` +
          `received '${packageJson.name}'`,
      );
    }

    for (const [field, expected] of Object.entries({
      main: './dist/index.cjs',
      module: './dist/index.js',
      types: './dist/index.d.ts',
    })) {
      if (packageJson[field] !== expected) {
        violations.push(`packages/${directory}/package.json: '${field}' must be '${expected}'`);
      }
    }

    if (JSON.stringify(packageJson.exports) !== JSON.stringify(expectedExportMap)) {
      violations.push(
        `packages/${directory}/package.json: exports must expose only the verified ESM, CJS, ` +
          'and declaration root entry points',
      );
    }

    if (!Array.isArray(packageJson.files) || !packageJson.files.includes('dist')) {
      violations.push(`packages/${directory}/package.json: published files must include 'dist'`);
    }

    if (packageJson.scripts?.build !== 'tsup --config tsup.config.ts') {
      violations.push(`packages/${directory}/package.json: build script must use tsup.config.ts`);
    }

    if (!entryFile) {
      violations.push(`packages/${directory}/src/index.ts: public source entry point is missing`);
      continue;
    }

    const moduleSymbol = checker.getSymbolAtLocation(entryFile);

    if (!moduleSymbol) {
      violations.push(
        `packages/${directory}/src/index.ts: TypeScript could not resolve the entry module`,
      );
      continue;
    }

    const exports = checker.getExportsOfModule(moduleSymbol);
    const valueExports = [];
    const typeExports = [];

    for (const exported of exports) {
      if (exported.flags & ts.SymbolFlags.Value) {
        valueExports.push(exported.getName());
      }

      if (exported.flags & ts.SymbolFlags.Type) {
        typeExports.push(exported.getName());
      }
    }

    compareList(`packages/${directory} public value exports`, valueExports, contract.values);
    compareList(`packages/${directory} public type exports`, typeExports, contract.types);
  }
}

if (violations.length > 0) {
  const details = violations.map((item) => `- ${item}`).join('\n');

  process.stderr.write(`FMR public API verification failed:\n${details}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('FMR public API exports and package entry points passed.\n');
}
