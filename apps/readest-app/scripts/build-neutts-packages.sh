#!/usr/bin/env bash
# Collects what Readest downloads for its on-device NeuTTS voices and prints the
# sizes and hashes pinned in src-tauri/src/neutts.rs.
#
#   scripts/build-neutts-packages.sh <output-dir>
#
# To update: set the new version and hashes below, run it, upload
# <output-dir>/neutts to cdn.readest.com under /neutts/ with Cache-Control
# "public, max-age=31536000, immutable" (a published file never changes; a new
# version gets a new folder), then replace the pins.
#
# The files are Neuphonic's own, unchanged: the model from ModelScope, where it
# needs no account, and the engine from the `neutts` wheels on PyPI. The
# exception is the macOS libraries: Readest's hardened runtime only loads code
# signed by its own team, so those packages are built on a Mac, with
# APPLE_SIGNING_IDENTITY set, and skipped elsewhere. The signature holds the
# time, so every build has other hashes: upload the ones whose hashes you pin.
# Neuphonic has no wheel for Intel Macs, so that library is compiled here from
# their unchanged source, which needs Xcode and CMake (and Rosetta on arm64).
#
# A phone's app holds the engine itself and downloads data.zip, the rest of such
# a package. android.zip has the libraries scripts/fetch-neutts-android.sh puts
# into the app, also compiled from that source: with ANDROID_NDK (r28 or newer)
# and ANDROID_HOME set, and skipped otherwise. ios.zip is the same for the iPhone
# and iPad app, built on a Mac with Xcode; the app's build signs it. The hashes of
# both can differ per build too.
#
# The NeuTTS Open License asks for a copy of itself with every copy of the
# model or the engine. Keep LICENSE and the notices next to the files.
set -euo pipefail

VERSION=2.0.1
OUT="${1:?usage: $0 <output-dir>}/neutts/$VERSION"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# The file times and modes in the packages must not depend on this machine.
export TZ=UTC
umask 022

fetch() { # <url> <file> <sha256>
  if shasum -a 256 -c - >/dev/null 2>&1 <<<"$3  $2"; then return; fi
  curl -fsSL --retry 3 -o "$2" "$1"
  shasum -a 256 -c - >/dev/null <<<"$3  $2"
}

model() { # <file> <sha256>
  fetch "https://www.modelscope.cn/models/neuphonic/neutts-mini-1/resolve/master/$1" "$OUT/$1" "$2"
}

source_code() { # <dir>: puts Neuphonic's source in <dir>/neutts-$VERSION
  mkdir -p "$1"
  fetch "https://files.pythonhosted.org/packages/source/n/neutts/neutts-$VERSION.tar.gz" "$1/source.tar.gz" \
    05c283f090dc5db15e23d6fec50a365dcb819a4bb6ef414c579cafa313184fc4
  tar -xzf "$1/source.tar.gz" -C "$1"
}

pack() { # <dir> <zip>
  find "$1" -exec touch -t 202001010000 {} +
  find "$1" -type f -exec chmod 644 {} +
  rm -f "$2"
  (cd "$1" && find . -type f | sed 's|^\./||' | LC_ALL=C sort | zip -q -9 -X -D "$2" -@)
}

intel_mac_library() { # <library>
  local src="$WORK/intel/neutts-$VERSION"
  source_code "$WORK/intel"
  # The instruction sets of Neuphonic's other x86 builds, which ggml leaves out
  # when the Mac that builds is arm64. Telemetry -1: never report usage.
  cmake -S "$src/runtime" -B "$src/build" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES=x86_64 -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0 -DGGML_NATIVE=OFF \
    -DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_BMI2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
    -DNEUTTS_SHARED=ON -DNEUTTS_CLI=OFF -DNEUTTS_TELEMETRY_DEFAULT=-1 -DNEUTTS_TELEMETRY_URL= >/dev/null
  cmake --build "$src/build" --parallel "$(sysctl -n hw.ncpu)" >/dev/null
  cmake --install "$src/build" --prefix "$src/install" --strip >/dev/null
  cp "$src/install/lib/libneutts.dylib" "$1"
}

runtime() { # <target> <wheel tag> <library> <sha256>
  local wheel="$WORK/$1.whl" dir="$WORK/$1" zip="$OUT/$1.zip"
  fetch "https://files.pythonhosted.org/packages/py3/n/neutts/neutts-$VERSION-py3-none-$2.whl" "$wheel" "$4"
  unzip -q "$wheel" "neutts/$3" 'neutts/neutts-data/*' 'neutts/voices/*' '*.dist-info/licenses/*' -d "$dir"
  mv "$dir/neutts-$VERSION.dist-info/licenses" "$dir/neutts/licenses"
  # The rest of that package, text data and voices, is the same as in this wheel.
  if [[ "$1" == macos-x86_64 ]]; then intel_mac_library "$dir/neutts/$3"; fi
  if [[ "$1" == macos-* ]]; then
    codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$dir/neutts/$3"
  fi
  pack "$dir/neutts" "$zip"
  echo "$1 library: $(shasum -a 256 "$dir/neutts/$3" | cut -d' ' -f1)"
  if [[ "$1" == linux-x86_64 ]]; then
    cp -R "$dir/neutts/licenses/." "$OUT/"
    rm "$dir/neutts/$3"
    pack "$dir/neutts" "$OUT/data.zip"
  fi
}

android() {
  local dir="$WORK/android"
  source_code "$dir"
  # Telemetry -1: never report usage.
  NEUTTS_TELEMETRY_DEFAULT=-1 NEUTTS_TELEMETRY_URL= \
    "$dir/neutts-$VERSION/runtime/scripts/build_android.sh" --abi arm64-v8a,x86_64 --out "$dir/out" >/dev/null
  for abi in arm64-v8a x86_64; do
    mkdir -p "$dir/pack/jniLibs/$abi"
    cp "$dir/out/libs/$abi/libneutts.so" "$dir/pack/jniLibs/$abi/"
  done
  # Goes into the app with the libraries, as the license asks.
  mkdir -p "$dir/pack/assets/neutts"
  cp -R "$dir/neutts-$VERSION/runtime/"{LICENSE,THIRD_PARTY_NOTICES.md,licenses} "$dir/pack/assets/neutts/"
  pack "$dir/pack" "$OUT/android.zip"
}

ios() {
  local dir="$WORK/ios" sdk framework
  source_code "$dir"
  NEUTTS_TELEMETRY_DEFAULT=-1 NEUTTS_TELEMETRY_URL= \
    "$dir/neutts-$VERSION/runtime/scripts/build_apple.sh" --slices 'ios ios-sim' --out "$dir/out" >/dev/null
  for sdk in iphoneos iphonesimulator; do
    mkdir -p "$dir/pack/$sdk"
    case $sdk in
      iphoneos) framework="$dir/out/NeuTTS.xcframework/ios-arm64/NeuTTS.framework" ;;
      *) framework="$dir/out/NeuTTS.xcframework/ios-arm64-simulator/NeuTTS.framework" ;;
    esac
    cp -R "$framework" "$dir/pack/$sdk/"
    framework="$dir/pack/$sdk/NeuTTS.framework"
    # The text data is in data.zip. It collects nothing without the usage reports.
    rm -rf "$framework/neutts-data" "$framework/_CodeSignature"
    plutil -replace NSPrivacyCollectedDataTypes -json '[]' "$framework/PrivacyInfo.xcprivacy"
  done
  pack "$dir/pack" "$OUT/ios.zip"
}

jobs=()
model neutts-backbone-q8_0.gguf 03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119 & jobs+=($!)
model neutts-decoder-q8_0.gguf 3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d & jobs+=($!)
runtime linux-x86_64 manylinux_2_27_x86_64.manylinux_2_28_x86_64 libneutts.so \
  fcd679b7a0c96fd3c76f417a00dfbf998758d9ea111354b85f90563f12f3c3d9 & jobs+=($!)
runtime linux-aarch64 manylinux_2_27_aarch64.manylinux_2_28_aarch64 libneutts.so \
  0342b5bb11134322873d29cf8ab0f118139b65dd06a362fc28c40d9a77aa3dc7 & jobs+=($!)
runtime windows-x86_64 win_amd64 neutts.dll \
  32365bbc0da068cff984c03591e3e5c38aeb89910306ea00002c4676917115b9 & jobs+=($!)
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  runtime macos-aarch64 macosx_11_0_arm64 libneutts.dylib \
    70d7bbab02e3ddc6d646acc1afeb31b5015ab15a8fbcc936f87f1574d814b8dc & jobs+=($!)
  runtime macos-x86_64 macosx_11_0_arm64 libneutts.dylib \
    70d7bbab02e3ddc6d646acc1afeb31b5015ab15a8fbcc936f87f1574d814b8dc & jobs+=($!)
else
  echo "macOS skipped: set APPLE_SIGNING_IDENTITY on a Mac to build its packages" >&2
fi
if [[ -n "${ANDROID_NDK:-}" ]]; then
  android & jobs+=($!)
else
  echo "Android skipped: set ANDROID_NDK and ANDROID_HOME to build its libraries" >&2
fi
if xcrun --sdk iphoneos --show-sdk-path >/dev/null 2>&1; then
  ios & jobs+=($!)
else
  echo "iOS skipped: needs a Mac with Xcode" >&2
fi
for job in "${jobs[@]}"; do wait "$job"; done

cd "$OUT" && wc -c ./*.gguf ./*.zip && shasum -a 256 ./*.gguf ./*.zip
