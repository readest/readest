#!/usr/bin/env bash
# Build this checkout for iOS and upload it to TestFlight, unless its commit was
# already uploaded, then send it to the public testers. launchd runs this every
# night on the Mac that holds the signing certificate and the App Store Connect key
# (~/Library/LaunchAgents/com.bilingify.readest.nightly-testflight.plist).
#
# The job has a clone of its own, ~/dev/readest-nightly-testflight, and resets it
# to origin/main before it runs this script from there. The clone keeps the
# git-ignored files a build needs: links to .env.local and .env.ios-appstore.local,
# a copy of src-tauri/gen/apple, and its own cargo target (Swift module caches
# are tied to the path of the checkout that built them).
set -euo pipefail

trap 'osascript -e "display notification \"See ~/Library/Logs/readest-nightly-testflight.log\" with title \"Readest TestFlight nightly failed\""' ERR

UPLOADED=refs/nightly/testflight
SENT=refs/nightly/testflight-sent

cd "$(dirname "$0")/.."
SHA="$(git rev-parse HEAD)"
if [ "$SHA" != "$(git rev-parse -q --verify "$UPLOADED" || true)" ]; then
  git submodule update --init --recursive
  pnpm install --frozen-lockfile
  pnpm setup-vendors

  # Two mobile builds at once break each other: the Tauri CLI writes the address it
  # listens on to one temporary file per app. A release can run several of its
  # scripts in a row, so look again before taking a gap between them for the end.
  releasing() { pgrep -f '^bash scripts/release-' >/dev/null; }
  while releasing || { sleep 10 && releasing; }; do
    echo "A release is running, checking again in a minute"
    sleep 60
  done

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
fi

# The internal testers have the build by now. Apple reviews the first build of
# each version before the public testers get it. A submission that failed is tried
# again on the next run, for a commit that was already uploaded too.
LAST_SENT="$(git rev-parse -q --verify "$SENT" || true)"
if [ "$SHA" != "$LAST_SENT" ]; then
  # What changed since the build the public testers have, in five lines at most:
  # the titles of the commits an iPhone user can notice, features first.
  TESTFLIGHT_CHANGES="$(git log --no-merges --format=%s "$LAST_SENT..$SHA" -- . ../../packages | awk '
    !/^(feat|fix|perf)(\([^)]*\))?!?: / { next }
    /^[a-z]+\((android|windows|linux|macos|web|lite|koplugin|obsidian|build|ci|test|scripts)\)/ { next }
    /Android|Windows|Linux|macOS|Macs/ { next }
    {
      feature = /^feat/
      sub(/^[^:]*: /, "")
      while (sub(/ \((#[0-9]+|owner: [^()]*)\)$/, "")) {}
      line = "- " toupper(substr($0, 1, 1)) substr($0, 2)
      if (feature) features[++f] = line; else others[++o] = line
    }
    END {
      total = f + o
      shown = total > 5 ? 4 : total
      for (i = 1; i <= shown; i++) print (i <= f ? features[i] : others[i - f])
      if (total > shown) print "- And " (total - shown) " more changes"
    }')"
  export TESTFLIGHT_CHANGES
  caffeinate -i pnpm submit-testflight-nightly
  git update-ref "$SENT" "$SHA"
fi
