
#!/usr/bin/env bash

set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
PACKAGES_DIR="$ROOT_DIR/packages"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "ERROR: pnpm is not installed." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed." >&2
  exit 1
fi

if [[ ! -d "$PACKAGES_DIR" ]]; then
  echo "ERROR: Package directory not found: $PACKAGES_DIR" >&2
  exit 1
fi

manifest_list="$(mktemp)"
trap 'rm -f "$manifest_list"' EXIT

find "$PACKAGES_DIR" \
  -mindepth 2 -maxdepth 2 \
  -type f -name package.json \
  -print | sort > "$manifest_list"

passed=0
failed=0
skipped=0
discovered=0
failed_packages=()

printf '\nFMR package artifact audit\n'
printf '%s\n' '=========================='

while IFS= read -r manifest; do
  [[ -n "$manifest" ]] || continue

  package_dir="$(dirname "$manifest")"

  metadata="$(
    node -e '
      const pkg = require(process.argv[1]);
      process.stdout.write(
        JSON.stringify({
          name: pkg.name ?? "",
          private: pkg.private === true
        })
      );
    ' "$manifest"
  )" || {
    printf 'FAIL  Invalid package manifest: %s\n' "$package_dir"
    failed=$((failed + 1))
    failed_packages+=("$package_dir")
    continue
  }

  package_name="$(
    node -e 'process.stdout.write(JSON.parse(process.argv[1]).name)' "$metadata"
  )"

  is_private="$(
    node -e 'process.stdout.write(String(JSON.parse(process.argv[1]).private))' "$metadata"
  )"

  if [[ "$is_private" == "true" ]]; then
    printf 'SKIP  %s (private)\n' "${package_name:-$package_dir}"
    skipped=$((skipped + 1))
    continue
  fi

  discovered=$((discovered + 1))

  printf '\n----------------------------------------\n'
  printf 'PACK  %s\n' "${package_name:-$package_dir}"
  printf '%s\n' '----------------------------------------'

  if (cd "$package_dir" && pnpm pack --dry-run); then
    printf 'PASS  %s\n' "${package_name:-$package_dir}"
    passed=$((passed + 1))
  else
    printf 'FAIL  %s\n' "${package_name:-$package_dir}"
    failed=$((failed + 1))
    failed_packages+=("${package_name:-$package_dir}")
  fi

done < "$manifest_list"

printf '\n========================================\n'
printf 'PACKAGE AUDIT SUMMARY\n'
printf '========================================\n'
printf 'Discovered: %d\n' "$discovered"
printf 'Passed:     %d\n' "$passed"
printf 'Failed:     %d\n' "$failed"
printf 'Skipped:    %d\n' "$skipped"

if (( ${#failed_packages[@]} > 0 )); then
  printf '\nFailed packages:\n'
  printf '  - %s\n' "${failed_packages[@]}"
fi

if (( discovered == 0 )); then
  printf '\nERROR: No publishable packages discovered.\n' >&2
  exit 1
fi

if (( failed > 0 )); then
  exit 1
fi

printf '\nAll package packing checks passed.\n'
