#!/usr/bin/env bash
# Cut a release: tag the commit on main as vX.Y.Z and publish it on GitHub, with the
# release's own changelog entry as the notes.
#
# Run from the repo root (make release does). The version is not an argument - it is
# whatever main declares, and this refuses to tag anything else: a dirty tree, a branch,
# a commit that is not origin/main, version files that disagree, a changelog that was not
# regenerated, or a tag that already exists.
#
#   make release              tag, push the tag, create the GitHub release
#   make release DRY_RUN=1    every check, and what it would do, and nothing else
#
# A tag and a published release are public and effectively permanent, which is why this
# is a command a person runs rather than something a merge does.
set -euo pipefail

dry="${DRY_RUN:-}"

fail() {
  echo "release: $1" >&2
  exit 1
}

version=$(sed -n 's/^version = "\([0-9.]*\)"$/\1/p' pyproject.toml | head -1)
[ -n "$version" ] || fail "could not read the version from pyproject.toml"
tag="v$version"

web=$(sed -n 's/^  "version": "\([0-9.]*\)",$/\1/p' apps/web/package.json | head -1)
package=$(sed -n 's/^__version__ = "\([0-9.]*\)"$/\1/p' researchscout/__init__.py | head -1)
listed=$(sed -n "s/^    version: '\([0-9.]*\)',$/\1/p" apps/web/src/data/releases.ts | head -1)
[ "$web" = "$version" ] || fail "apps/web/package.json says ${web:-nothing}, pyproject.toml says $version"
[ "$package" = "$version" ] || fail "researchscout/__init__.py says ${package:-nothing}, pyproject.toml says $version"
[ "$listed" = "$version" ] || fail "the newest entry in apps/web/src/data/releases.ts is ${listed:-missing}, not $version"

branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$branch" != "main" ]; then
  [ -n "$dry" ] || fail "on $branch - releases are cut from main"
  echo "release: (dry run) on $branch; a real run refuses anything but main"
fi
if [ -n "$(git status --porcelain)" ]; then
  [ -n "$dry" ] || fail "the working tree has uncommitted changes"
  echo "release: (dry run) the working tree has uncommitted changes; a real run refuses"
fi

git fetch -q origin main --tags
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  [ -n "$dry" ] || fail "HEAD is not origin/main - pull, or push, first"
  echo "release: (dry run) HEAD is not origin/main; a real run refuses"
fi

(cd apps/web && node scripts/changelog.mjs --check) || fail "regenerate CHANGELOG.md and commit it first"

if git rev-parse -q --verify "refs/tags/$tag" > /dev/null; then
  fail "the tag $tag already exists - bump the version for a new release"
fi
if git ls-remote --exit-code --tags origin "refs/tags/$tag" > /dev/null 2>&1; then
  fail "the tag $tag already exists on origin"
fi

# This release's section of the changelog: from its heading to the next one.
notes=$(mktemp)
trap 'rm -f "$notes"' EXIT
awk -v heading="## $version " '
  index($0, heading) == 1 { printing = 1; next }
  printing && /^## / { exit }
  printing { print }
' CHANGELOG.md > "$notes"
[ -s "$notes" ] || fail "CHANGELOG.md has no entry for $version"

echo "release: $tag at $(git rev-parse --short HEAD)"
echo "release: notes:"
sed 's/^/  /' "$notes"

if [ -n "$dry" ]; then
  echo "release: dry run - nothing was tagged, pushed or published."
  exit 0
fi

git tag -a "$tag" -m "ResearchScout $version"
git push origin "$tag"
gh release create "$tag" --verify-tag --title "ResearchScout $version" --notes-file "$notes"
echo "release: published $tag"
