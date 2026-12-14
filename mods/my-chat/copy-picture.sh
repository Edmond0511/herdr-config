#!/bin/sh
# $1: an image file; puts it on the macOS clipboard as a picture, converting to PNG first when it isn't one.
src=$1
case "$src" in
  *.png|*.PNG) png=$src ;;
  *) png="${TMPDIR:-/tmp}/herdr-chat-copy.png"; sips -s format png "$src" --out "$png" >/dev/null 2>&1 || exit 4 ;;
esac
osascript -e "set the clipboard to (read (POSIX file \"$png\") as «class PNGf»)"
