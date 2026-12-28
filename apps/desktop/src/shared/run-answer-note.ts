// The note about a cut answer, which the main process writes into the chat
// message of an agent and the page shows apart from the agent's text. This
// module imports nothing, so the renderer may import its value.

/**
 * The note that ends an answer cut to fit the longest chat message (default
 * until the Project Manager decides, #450: cut and say so, rather than fail).
 */
export const RUN_ANSWER_CUT_NOTE = "\n\n[The answer was cut to fit the chat.]";
