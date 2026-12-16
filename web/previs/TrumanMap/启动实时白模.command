#!/bin/zsh
cd -- "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if node live-agent.mjs > /dev/null 2>&1; then
  open -a "Google Chrome" 'http://127.0.0.1:5209/?rehearsal'
  exit
fi
if [[ ! -f dist/index.html ]]; then npm run build || exit 1; fi
exec node live-server.mjs --open
