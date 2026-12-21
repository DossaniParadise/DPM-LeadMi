<!-- gstack:begin team-init hash:3086764f586cdc19d12b48a8ec7410d86d31e96f -->
## gstack (recommended)

This project uses [gstack](https://github.com/garrytan/gstack) for AI-assisted workflows.
Install it for the best experience:

```bash
git clone --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack
cd ~/.claude/skills/gstack && ./setup --team
```

Default install includes the Core-10 skills (such as /review, /qa, and /gstack-ship); your AI coding tool lists installed skills automatically.
If the optional browser pack is installed (`./setup --pack browser`), use /browse for web browsing (Aside first, the bundled gstack browser as fallback). Use ~/.claude/skills/gstack/... for gstack file paths.
<!-- gstack:end team-init -->

Cloud sessions (claude.ai/code) install gstack automatically through the `SessionStart` hook in `.claude/settings.json` (`.claude/hooks/install-gstack.sh`). Local machines install it once with the two commands above.

## Project

LeadMi is plain static files with no build step and no test suite: `index.html` (app shell, sign-in, People tab), `labor.js` (Labor tab and CSV import) and `staffing.js` (Staffing / Bench tab). Data lives in Firestore project `dpm-trainmi`; see README.md. Never commit payroll, punch or employee data.
