import type { DecisionView } from "../src/shared/ipc-contract.ts";
import { inDays, inHours, inMinutes, newId } from "./world.ts";

function question(
  text: string,
  askedMinutesAgo: number,
  details: Partial<DecisionView> = {},
): DecisionView {
  return {
    id: newId(),
    state: "open",
    question: text,
    choices: [],
    createdAt: inMinutes(-askedMinutesAgo),
    expiresAt: inHours(24 - askedMinutesAgo / 60),
    closedAt: null,
    agentName: "Builder",
    agentOwnedByMe: true,
    answererName: "Ayla",
    answerableHere: true,
    repositoryName: "website",
    message: null,
    answer: null,
    ...details,
  };
}

/** Questions that wait, and earlier ones with each way that one can close. */
export function sampleDecisions(): readonly DecisionView[] {
  return [
    question(
      "The pricing section needs a currency for the plans.\nThe design shows euros, but the text in the repository says US dollars.\n\nWhich one should I use?",
      6,
      {
        choices: ["Euro (€)", "US dollar ($)", "Both, with a switch"],
        message: {
          authorName: "Ayla",
          text: "@Builder please add the pricing section with three plans, and check it on a small screen.",
          cut: false,
        },
      },
    ),
    question(
      "I found two places for the new icons: src/icons and public/icons. What should the folder be?",
      41,
      { agentName: "Reviewer" },
    ),
    question("Should the notes name the people who reported each fault?", 95, {
      agentName: "Release notes",
      agentOwnedByMe: false,
      answererName: "Mert",
      answerableHere: false,
      repositoryName: null,
      choices: ["Yes", "No"],
      message: {
        authorName: "Mert",
        text: "Write the release notes for this week.",
        cut: false,
      },
    }),
    question("May the examples use the short form of the command?", 130, {
      agentName: "Docs helper",
      answerableHere: false,
      repositoryName: "design-tokens",
    }),
    question("Which browser versions should the page support?", 1_500, {
      state: "answered",
      createdAt: inHours(-27),
      closedAt: inHours(-26),
      answer: {
        authorName: "Ayla",
        text: "The two newest versions of each browser.\nNo special work for older ones.",
        answeredAt: inHours(-26),
      },
    }),
    question("Is the word “workspace” right for customers?", 3_000, {
      state: "expired",
      agentName: "Release notes",
      agentOwnedByMe: false,
      answererName: "Mert",
      createdAt: inDays(-3),
      closedAt: inDays(-2),
    }),
    question("Should I update the packages first?", 6_000, {
      state: "ended",
      agentName: "Reviewer",
      createdAt: inDays(-5),
      closedAt: inDays(-5),
    }),
  ];
}
