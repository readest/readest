#!/usr/bin/env bash
# Build origin/main for iOS and upload it to TestFlight, unless main hasn't
# moved since the last upload. launchd runs this every night on the Mac that
# holds the signing certificate and the App Store Connect key
# (~/Library/LaunchAgents/com.bilingify.readest.nightly-testflight.plist).
#
# Only the internal testers get these builds: their group receives every upload,
# with no beta review. The public group gets a build only from the release lane.
set -euo pipefail

trap 'osascript -e "display notification \"The build was not uploaded.\" with title \"Readest TestFlight nightly failed\""' ERR

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
WORKTREE="$(dirname "$ROOT")/readest-nightly-testflight"
UPLOADED=refs/nightly/testflight

cd "$ROOT/apps/readest-app"
git fetch -q origin main
if [ "$(git rev-parse origin/main)" = "$(git rev-parse -q --verify "$UPLOADED" || true)" ]; then
  echo "origin/main is already on TestFlight."
  exit 0
fi

# Starts over from origin/main in a clean worktree, dependencies included.
pnpm worktree:new nightly/testflight
cd "$WORKTREE/apps/readest-app"
SHA="$(git rev-parse HEAD)"

# Its own cargo target: Swift module caches in the shared one are tied to the
# path of the checkout that built them, and break a build from another.
TARGET="$(cd "$ROOT/target" && pwd -P)-testflight"
mkdir -p "$TARGET"
ln -sfn "$TARGET" "$WORKTREE/target"

# The app shows the same version as the other platforms' nightlies (nightly.yml).
BASE="$(node -p "require('./package.json').version")"
STAMP="$(TZ=Asia/Shanghai date +%Y%m%d%H)"
npm pkg set version="$BASE-$STAMP"

# App Store Connect takes no more builds for a version that is live, so these go
# under a later one: NEXT_READEST_VERSION from the environment (~/.zshrc), or one
# patch above main if that is unset or main has reached it. 0.0.<stamp> sorts
# below that version's release build, whose build number is the version itself.
IFS=. read -r MAJOR MINOR PATCH <<<"$BASE"
VERSION="$(printf '%s\n' "$MAJOR.$MINOR.$((PATCH + 1))" "${NEXT_READEST_VERSION:-}" | sort -V | tail -1)"
CONFIG="{\"version\":\"$VERSION\",\"bundle\":{\"iOS\":{\"bundleVersion\":\"0.0.$STAMP\"}}}"
echo "Building $SHA as $BASE-$STAMP: $CONFIG"
caffeinate -i pnpm release-ios-appstore --config "$CONFIG"

git update-ref "$UPLOADED" "$SHA"
