---
"imagos": minor
---

Give individual tasks Claude in Chrome. Label an issue `runner:claude:chrome` and its Claude session starts with `--chrome` and a prompt section on using the browser; every other task starts with `--no-chrome`, so your global Chrome setting no longer decides. Set `chrome.default` to `true` in `.autopilot/config.json` to give every task Chrome, and opt single issues out with `runner:claude:no-chrome`. Both label names are configurable. Agents are told to close the tabs they opened before finishing, unless they leave one for you on a handoff, and `chrome.maxTabs` (default 5) is a hard cap on open tabs per run, enforced by a hook that refuses new tabs past it.
