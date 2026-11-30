#!/bin/zsh
cd -- "${0:A:h}" || exit 1
source deploy/mac-env.zsh || exit 1
node scripts/start-local.mjs
result=$?
if [[ $result -ne 0 ]]; then
  read -r '?Startup did not finish. Press Return to close this window.'
fi
exit $result
