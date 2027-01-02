#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_name="$(basename -- "$project_dir")"
timestamp="$(date +%Y%m%d-%H%M%S)"
archive_path="${1:-"$project_dir/../${project_name}-archive-${timestamp}.tar.gz"}"
archive_path="$(realpath -m -- "$archive_path")"

case "$archive_path" in
  "$project_dir"/*)
    printf 'Archive destination must be outside the project directory: %s\n' "$archive_path" >&2
    exit 1
    ;;
esac

mkdir -p -- "$(dirname -- "$archive_path")"
file_list="$(mktemp)"
trap 'rm -f -- "$file_list"' EXIT

(
  cd -- "$project_dir"
  find . -mindepth 1 \
    \( -type d \( -name .git -o -name node_modules -o -name .venv -o -name venv -o -name env -o -name .next \) -prune \) -o \
    \( -path ./data/workspace -prune \) -o \
    \( \( -type f -o -type l \) \
      \( ! -name '.env' -a \( ! -name '.env.*' -o -name '.env.example' \) \) \
      -print0 \)
) > "$file_list"

tar -czf "$archive_path" --directory="$project_dir" --null --files-from="$file_list"
printf 'Created archive: %s\n' "$archive_path"