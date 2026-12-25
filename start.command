#!/bin/bash
# Double-click this file to start MATS on a Mac.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  MATS needs Node.js, a free program. Its download page opens now."
  echo "  Install it, then double-click start.command again."
  echo
  open "https://nodejs.org/en/download"
  exit 1
fi

npm start
