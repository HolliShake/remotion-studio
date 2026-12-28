#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_name="$(basename -- "$project_dir")"
timestamp="$(date +%Y%m%d-%H%M%S)"
archive_path="${1:-"$project_dir/${project_name}-archive-${timestamp}.tar.gz"}"
archive_path="$(realpath -m -- "$archive_path")"

archive_relative_path=""
case "$archive_path" in
  "$project_dir"/*) archive_relative_path="${archive_path#"$project_dir"/}" ;;
esac
archive_exclude=()
if [[ -n "$archive_relative_path" ]]; then
  archive_exclude=( ! -path "./$archive_relative_path" )
fi

mkdir -p -- "$(dirname -- "$archive_path")"
file_list="$(mktemp)"
trap 'rm -f -- "$file_list"' EXIT

(
  cd -- "$project_dir"
  find . -mindepth 1 \
    \( -name .git -o -name node_modules -o -name .next -o -name .venv -o -name venv -o -name env -o -path './data/workspace' \) -prune -o \
    \( \( -type f -o -type l \) \
      \( ! -name '.env' -a \( ! -name '.env.*' -o -name '.env.example' \) \) \
      ! -name '*.db' \
      ! -name '*.db-*' \
      ! -name '*.sqlite' \
      ! -name '*.sqlite-*' \
      ! -name '*.sqlite3' \
      ! -name '*.sqlite3-*' \
      ! -name '*.tsbuildinfo' \
      ! -name 'errors.txt' \
      ! -name "${project_name}-archive-*.tar.gz" \
      "${archive_exclude[@]}" \
      -print0 \)
) > "$file_list"

tar -czf "$archive_path" --directory="$project_dir" --null --files-from="$file_list"
printf 'Created archive: %s\n' "$archive_path"