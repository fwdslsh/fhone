#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
./setup.sh && exit 0
if [[ -t 0 ]]; then
  printf '\nPress Enter to close this window.'
  read -r
fi
exit 1
