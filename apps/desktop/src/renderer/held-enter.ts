/**
 * Keeps an Enter that is still held from sending the form of a dialog, or
 * from pressing the button in it that has the focus. The button that opens
 * the dialog reacts to the first press, and the focus moves into the dialog
 * at once, so the repeated key of the same press would answer a question
 * that the person has not read, or send a name that was typed before. A new
 * press answers. It is the `onKeyDown` of every dialog, or of the form in
 * it, and of a question that shows inside a screen and takes the focus. It is
 * also the one of a button that stays with the focus and then does the
 * opposite, such as the pause of the join requests, which one held press would
 * start and end.
 */
export function keepHeldEnter(event: {
  readonly key: string;
  readonly repeat: boolean;
  readonly preventDefault: () => void;
}): void {
  if (event.key === "Enter" && event.repeat) {
    event.preventDefault();
  }
}
