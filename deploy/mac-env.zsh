# Shared by the double-click launchers. nvm is needed when Finder has a minimal PATH.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  if [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
    source "${NVM_DIR:-$HOME/.nvm}/nvm.sh" --no-use
    nvm use 24 || return 1
  fi
fi
node --input-type=module -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major!==24||minor<14){console.error("Node.js 24.14 or newer in the 24.x line is required.");process.exit(1)}' || return 1
