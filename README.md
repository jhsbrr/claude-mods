# claude-mods

Mods for Claude Code.

## Context Tide

A dark theme for the Claude desktop and mobile apps. The background is a tide that rises as the context window fills: teal, then amber from 60%, then red from 80%, with a label at the waterline (`context 62% · 124k / 200k`) and faint guides at 25%, 50% and 75%. A ring in the top-right corner counts down the time left in the prompt cache and turns amber, then red, as it runs out; it reads `cold` once the cache has expired.

It reads only the figures Claude Code already has from each reply, so it sends nothing to the model and uses no tokens. The terminal and editors draw no themes, so it shows only in the apps.

### Install

At the prompt of a terminal session:

```
/plugin install context-tide --marketplace jhsbrr/claude-mods
```

From a shell:

```bash
claude plugin install context-tide --marketplace jhsbrr/claude-mods
```

Answer `y` to add the marketplace, then pick the **user** scope so it loads in every project.

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `jhsbrr/claude-mods`, then **Add plugin**.
