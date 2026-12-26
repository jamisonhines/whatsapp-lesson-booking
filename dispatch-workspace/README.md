# The Agent folder

Every Agent thread runs in this locked-down folder. The Lessons plugin keeps the templates in its `dispatch-workspace/` folder and makes the Agent folder from them the first time you send the Agent a message: in the "Agent folder" plugin setting, or `~/.lessons-agent` on the bb server's Mac when that setting is empty. It fills in your lessons folder ({{ROOM}}) and the Agent folder's own path ({{WORKSPACE}}).

- `.claude/settings.json`: deny rules (web, write, edit, agents, search) and a hook that runs before every tool call.
- `.claude/guard.py`: the hook. It allows one plain `bb lessons` command (not migrate) and reading the lessons folder's CONTEXT.md, days-off.md, settings.md and dispatch/*.md. It refuses everything else, without asking.
- `CLAUDE.md`: who the Agent is. You may add your own words here.

The plugin never writes over a file that is already here. It makes the folder only when `.claude/guard.py` is missing, and it refuses to start the Agent when the guard here is for another lessons folder, or when `.claude/settings.json` is missing. To take newer files after a plugin update, delete this folder: the next Agent message makes it again. The Agent's logs live in the lessons folder's dispatch/, not here.
