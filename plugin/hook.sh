#!/bin/sh
plugin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$plugin_dir/../bin/sheepdog" hook
