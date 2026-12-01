#!/usr/bin/env bash
#
# One-command start for the CleanShift demo on macOS / Linux.
#
#     ./start-demo.sh
#
# Assumes MySQL/MariaDB is already running.

set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "CleanShift demo"
echo "----------------------------------------"

if [ ! -f "$root/.env" ]; then
  cp "$root/.env.example" "$root/.env"
  echo "Created .env from .env.example"
fi

echo "Setting up the database..."
php "$root/database/setup.php"

echo "Starting the PHP API on http://127.0.0.1:8080 ..."
php -S 127.0.0.1:8080 -t "$root/backend/public" "$root/backend/public/router.php" &
api_pid=$!
trap 'kill $api_pid 2>/dev/null || true' EXIT

if [ ! -d "$root/frontend/node_modules" ]; then
  echo "Installing front-end dependencies..."
  (cd "$root/frontend" && npm install)
fi

echo ""
echo "Open http://localhost:5173 and sign in as hanna@cleanshift.example / demo1234"
echo ""
cd "$root/frontend" && npm run dev
