#!/bin/zsh
cd -- "${0:A:h}" || exit 1
source deploy/mac-env.zsh || exit 1
node scripts/install-mediamtx.mjs && node server/setup-cameras.mjs
result=$?
if [[ $result -eq 0 ]]; then
  print 'Camera configuration is ready. Double-click Start-Dashboard.command next.'
else
  print 'Setup did not finish. Review the message above before retrying.'
fi
read -r '?Press Return to close this window.'
exit $result
