#!/bin/sh
set -eu
source_dir="$SRCROOT/../../frontend"
target="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/Web"
mkdir -p "$target"
/usr/bin/rsync -a --delete --exclude=/downloads/ --exclude=/PWA.md "$source_dir/" "$target/"
