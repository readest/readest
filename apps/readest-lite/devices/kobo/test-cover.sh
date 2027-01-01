#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/data"
settings=$HOME/.config/com.bilingify.readest/settings.json
books=$HOME/.local/share/com.bilingify.readest/Readest/Books
mkdir -p "${settings%/*}" "$books/abc123" "$books/other"
cp power.sh "$tmp/"
printf '#!/bin/sh\necho "$1"\n' > "$tmp/clara-cover"
chmod +x "$tmp/clara-cover"
printf image > "$books/abc123/cover.png"
printf image > "$books/other/cover.png"

check() {
	printf '%s' "$1" > "$settings"
	actual=$(sh "$tmp/power.sh" cover)
	[ "$actual" = "$2" ] || { echo "Expected '$2', got '$actual'" >&2; exit 1; }
}
check '{"other":true,"lastOpenBooks":["abc123","other"]}' "$books/abc123/cover.png"
check '{"lastOpenBooks":["other"]}' "$books/other/cover.png"
check '{"lastOpenBooks":["missing"]}' ''
check '{"lastOpenBooks":[]}' ''
check '{"lastOpenBooks":["../Books/abc123"]}' ''
check '{"lastOpenBooks":' ''

# A saved book may have an empty cover or an older installation without the helper.
: > "$books/abc123/cover.png"
check '{"lastOpenBooks":["abc123"]}' ''
chmod -x "$tmp/clara-cover"
check '{"lastOpenBooks":["other"]}' ''
