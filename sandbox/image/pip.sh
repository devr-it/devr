#!/bin/sh
# pip and pip3 in a Devr sandbox. The system is read-only, so packages go to the project's own
# virtual environment (/workspace/.venv, made on first use); it comes first on PATH afterwards.
set -eu
venv=/workspace/.venv

if [ ! -x "$venv/bin/pip" ]; then
  echo "Creating the project's Python environment in .venv…" >&2
  /usr/bin/python3 -m venv "$venv"
fi

exec "$venv/bin/pip" "$@"
