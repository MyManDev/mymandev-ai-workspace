// The sentence about the chat messages that wait, which the page's question
// before a switch and the main process's own dialog before the window closes
// share. This module imports nothing, so the renderer may import its values.

/**
 * What waits: of `count` messages, the server may have stored
 * `mayBeStoredCount` already, because they were sent and no answer came. Only
 * the others are said not to be sent.
 */
export function describeWaitingMessages({
  count,
  mayBeStoredCount,
}: {
  readonly count: number;
  readonly mayBeStoredCount: number;
}): string {
  const messages = (number: number) =>
    number === 1 ? "1 message" : `${number} messages`;
  if (mayBeStoredCount === count) {
    return `${messages(count)} may have been sent already.`;
  }
  const notSent = count - mayBeStoredCount;
  const left = `${messages(notSent)} ${notSent === 1 ? "has" : "have"} not been sent yet`;
  return mayBeStoredCount === 0
    ? `${left}.`
    : `${left}, and ${mayBeStoredCount} may have been sent already.`;
}
