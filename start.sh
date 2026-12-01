#!/bin/sh
# Local development: runs the API (http://localhost:4000) and the website
# (http://localhost:5173) together. Ctrl+C stops both.
#
# This script never migrates or seeds the database. backend/.env may point at
# the live database; run migrations deliberately:
#   cd backend && npx prisma migrate deploy
set -e
cd "$(dirname "$0")"

if [ ! -f backend/.env ]; then
  echo "backend/.env is missing. Copy backend/.env.example and fill it in first."
  exit 1
fi

[ -d backend/node_modules ] || (cd backend && npm install)
[ -d web/node_modules ] || (cd web && npm install)
(cd backend && npx prisma generate >/dev/null)

(cd backend && npm run dev) &
API_PID=$!
trap 'kill $API_PID 2>/dev/null' EXIT INT TERM

cd web && npm run dev
