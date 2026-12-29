#!/bin/sh
# An Xcode build step ("Embed On-Device Voices"): puts the engine of the NeuTTS
# voices into the app, if scripts/fetch-neutts-ios.sh fetched it, and signs it
# like the app.
set -eu

engine="$SRCROOT/NeuTTS/$PLATFORM_NAME/NeuTTS.framework"
embedded="$TARGET_BUILD_DIR/$FRAMEWORKS_FOLDER_PATH/NeuTTS.framework"
# Of an earlier build.
rm -rf "$embedded"
[ -d "$engine" ] || exit 0
mkdir -p "$(dirname "$embedded")"
cp -R "$engine" "$embedded"
chmod 755 "$embedded/NeuTTS"
codesign --force --timestamp=none --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$embedded"
