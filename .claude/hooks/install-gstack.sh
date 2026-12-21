#!/usr/bin/env bash
# Installs gstack (https://github.com/garrytan/gstack) for Claude Code cloud sessions,
# where each container starts fresh. Local machines install it once by hand (see CLAUDE.md).
# Never blocks the session: any failure just prints a note.
set -u
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
GS="$HOME/.claude/skills/gstack"
if [ -x "$GS/bin/gstack-config" ]; then
  echo "gstack: already installed"
  exit 0
fi
{
  git clone --single-branch --depth 1 -q https://github.com/garrytan/gstack.git "$GS" &&
  (cd "$GS" && ./setup --yes --no-plan-tune-hooks >/tmp/gstack-setup.log 2>&1)
} && echo "gstack: installed (Core-10 skills: /review, /qa, /gstack-ship, /office-hours, /autoplan ...)" \
  || echo "gstack: install failed, see /tmp/gstack-setup.log (session continues without it)"
exit 0
