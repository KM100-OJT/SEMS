#!/usr/bin/env bash
# Start the Laravel server, the queue worker and the Vite dev server together.
# Usage: bash start.sh
set -e

cd "$(dirname "$0")"

exec php artisan dev
