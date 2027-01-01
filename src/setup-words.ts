// What the page and `bb lessons` say while a plugin setting is still to be set.
// No Node imports: the page imports this too.

/** What a person pastes into a bb chat to be set up (skills/lessons-setup/). */
export const SETUP_MESSAGE = "Set up Lessons with me.";

/** No lessons folder in the plugin settings yet. */
export const NO_FOLDER = `Lessons isn't set up yet. Paste "${SETUP_MESSAGE}" into a bb chat. An AI starts with: bb lessons setup`;

/** No bb project for the Agent's threads yet. */
export const NO_AGENT_PROJECT = "Set Agent project in the plugin settings (see the README).";

/** No Mac for the Agent's threads yet. */
export const NO_AGENT_MAC = "Set Agent Mac in the plugin settings (see the README).";

/** The page's one line while nothing can be shown: a settings.md problem says where to fix it; a plugin setting says it all already. */
export const blockedLine = (blocked: string) => (blocked === NO_FOLDER ? blocked : `Fix settings.md: ${blocked}`);
