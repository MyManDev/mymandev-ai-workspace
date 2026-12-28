import type {
  AgentView,
  ChatMessageView,
  MountedRepository,
  RunningCommandView,
} from "../src/shared/ipc-contract.ts";
import { CONNECTION_IDS } from "./sample-account.ts";
import { sampleDecisions } from "./sample-decisions.ts";
import {
  emptyProject,
  inDays,
  inHours,
  inMinutes,
  newId,
  yesterdayAt,
  type SampleProject,
} from "./world.ts";

const MOUNTS = { website: newId(), tokens: newId(), api: newId() };
const COMMIT = "4f1c9a7e2b6d8035c1e9f4a7b2d6083e5c1f9a47";

/** The folders mounted on this device. */
export const SAMPLE_MOUNTS: readonly MountedRepository[] = [
  {
    mountId: MOUNTS.website,
    name: "website",
    path: "C:\\Projects\\website",
    watching: true,
    state: {
      kind: "ready",
      branch: {
        name: "feature/launch-page",
        commit: COMMIT,
        upstream: "origin/feature/launch-page",
        ahead: 2,
        behind: 1,
      },
      changes: { staged: 2, unstaged: 3, untracked: 1, conflicted: 0 },
      remotes: [
        {
          name: "origin",
          fetchUrl: "https://github.example/studio-nord/website.git",
          pushUrl: "https://github.example/studio-nord/website.git",
        },
      ],
    },
  },
  {
    mountId: MOUNTS.tokens,
    name: "design-tokens",
    path: "C:\\Projects\\design-tokens",
    watching: false,
    state: { kind: "unavailable", problem: "missing" },
  },
  {
    mountId: MOUNTS.api,
    name: "api",
    path: "C:\\Projects\\api",
    watching: true,
    state: {
      kind: "ready",
      branch: {
        name: "main",
        commit: COMMIT,
        upstream: "origin/main",
        ahead: 0,
        behind: 0,
      },
      changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
      remotes: [
        {
          name: "origin",
          fetchUrl: "https://github.example/studio-nord/api.git",
          pushUrl: "https://github.example/studio-nord/api.git",
        },
      ],
    },
  },
];

export const SAMPLE_COMMANDS: readonly RunningCommandView[] = [
  {
    id: "1",
    command: "npm run build -- --mode staging",
    commandTruncated: false,
    startedAt: inMinutes(-2),
  },
];

type Line = readonly [
  author: string,
  createdAt: string,
  body: string,
  kind?: "agent",
];

function messages(first: number, lines: readonly Line[]): ChatMessageView[] {
  return lines.map(([authorName, createdAt, body, kind], index) => ({
    id: newId(),
    seq: first + index,
    authorKind: kind ?? "member",
    authorName,
    writtenByMe: authorName === "Ayla",
    body,
    createdAt,
  }));
}

const OLDER_LINES: readonly Line[] = [
  ["Mert", inDays(-3), "I moved the old site to the archive repository."],
  ["Ayla", inDays(-3), "Thank you. Then we can start with the launch page."],
  ["Deniz", inDays(-2), "The new logo files are in design-tokens."],
];

const LINES: readonly Line[] = [
  [
    "Mert",
    yesterdayAt(9, 12),
    "Good morning. The launch page is the only thing left for this week. Who takes which part?",
  ],
  ["Ayla", yesterdayAt(9, 15), "I take the pricing table and the footer."],
  [
    "Deniz",
    yesterdayAt(9, 21),
    "Then I do the hero section.\nI also need the final text for the three feature cards:\n- Shared chat\n- Agents\n- Permissions",
  ],
  [
    "Jonas",
    yesterdayAt(10, 2),
    "The text for the cards is in the brief. I added it an hour ago.",
  ],
  [
    "Ayla",
    yesterdayAt(14, 40),
    "Builder, please add the pricing table from the brief to the launch page, with one column for each plan.",
  ],
  [
    "Builder",
    yesterdayAt(14, 52),
    'The pricing table is on the launch page. I added a component for the table and one for a single plan, and I used the spacing and the colors from design-tokens, so both themes work. The table has three columns on a wide window and one column on a narrow one. Each plan shows its name, its price for a month, what it includes, and a button.\n\nTwo things need a person. The brief gives no price for the largest plan, so the column says "Contact us" for now. The button of the free plan has no target yet, because the sign-up page does not exist.\n\nI ran the checks for types and formatting, and both passed. I did not run the browser tests, because I may not start commands in this repository.',
    "agent",
  ],
  [
    "Mert",
    yesterdayAt(15, 5),
    "That looks good. The price of the largest plan stays open until Monday.",
  ],
  [
    "Lena",
    yesterdayAt(16, 31),
    "The stylesheet of the old page still holds a class with the name launchPageHeroSectionBackgroundGradientOverlayContainerWithAnimatedNoiseTextureAndReducedMotionFallback. Can we remove it?",
  ],
  [
    "Deniz",
    inMinutes(-96),
    "Yes, nothing uses it any more. The hero section is ready for a review.",
  ],
  [
    "Ayla",
    inMinutes(-88),
    "Reviewer, please look at the hero section and tell us what you would change.",
  ],
  [
    "Reviewer",
    inMinutes(-81),
    [
      "## Review of the hero section",
      "",
      "I read the **four changed files**. Two things should change before the merge:",
      "",
      "1. The heading skips a level, from `h1` to `h3`.",
      "2. The background image has no size, so the text jumps while it loads:",
      "   - on a narrow window by about 80 pixels",
      "   - on a wide one by *twice* as much",
      "",
      "This keeps the space free in `src/components/Hero.tsx`:",
      "",
      "```tsx",
      '<img src="/hero.webp" alt="" width={1600} height={900} className="hero-image" fetchPriority="high" />',
      "```",
      "",
      "| Window | Before | After |",
      "| ------ | ------ | ----- |",
      "| 640    | 0.18   | 0.01  |",
      "| 1280   | 0.31   | 0.01  |",
      "",
      "> The text over the image needs a contrast of 4.5:1.",
      "",
      "It has that in both themes. See [the brief](https://github.example/studio-nord/website/blob/main/docs/brief.md) for the rule.",
      "",
      "---",
      "",
      "Everything else is fine.",
    ].join("\n"),
    "agent",
  ],
  ["Deniz", inMinutes(-70), "Good points. I fix both now."],
  [
    "Jonas",
    inMinutes(-34),
    "The staging server is free again if you want to test the page there.",
  ],
  [
    "Ayla",
    inMinutes(-6),
    "Builder, please build the page for staging and tell me if anything fails.",
  ],
];

const AGENTS = {
  builder: newId(),
  reviewer: newId(),
  docs: newId(),
  releaseNotes: newId(),
  importer: newId(),
};

function agent(
  id: string,
  name: string,
  ownerName: string,
  flags: Partial<AgentView> = {},
): AgentView {
  return {
    id,
    name,
    ownerName,
    disabledAt: null,
    ownedByMe: ownerName === "Ayla",
    grantableHere: false,
    hostedElsewhere: false,
    ...flags,
  };
}

const REPOSITORIES = {
  website: newId(),
  secondWebsite: newId(),
  tokens: newId(),
  icons: newId(),
};

export function websiteProject(): SampleProject {
  return {
    ...emptyProject("Website"),
    decisions: sampleDecisions(),
    olderMessages: messages(1, OLDER_LINES),
    messages: messages(1 + OLDER_LINES.length, LINES),
    agents: [
      agent(AGENTS.builder, "Builder", "Ayla", { grantableHere: true }),
      agent(AGENTS.reviewer, "Reviewer", "Ayla", { grantableHere: true }),
      agent(AGENTS.docs, "Docs helper", "Ayla", { hostedElsewhere: true }),
      agent(AGENTS.releaseNotes, "Release notes", "Mert"),
      agent(AGENTS.importer, "Old importer", "Jonas", {
        disabledAt: inDays(-4),
      }),
    ],
    unfinishedRuns: [
      {
        id: newId(),
        agentId: AGENTS.builder,
        state: "running",
        reason: null,
        createdAt: inMinutes(-5),
        finishedAt: null,
      },
      {
        id: newId(),
        agentId: AGENTS.reviewer,
        state: "awaiting_input",
        reason: "waiting_for_answer",
        createdAt: inMinutes(-22),
        finishedAt: null,
      },
      {
        id: newId(),
        agentId: AGENTS.releaseNotes,
        state: "awaiting_input",
        reason: "waiting_for_answer",
        createdAt: inMinutes(-97),
        finishedAt: null,
      },
      {
        id: newId(),
        agentId: AGENTS.docs,
        state: "awaiting_input",
        reason: "waiting_for_answer",
        createdAt: inMinutes(-134),
        finishedAt: null,
      },
    ],
    finishedRuns: [
      {
        id: newId(),
        agentId: AGENTS.releaseNotes,
        state: "failed",
        reason: "provider_rate_limited",
        createdAt: inMinutes(-118),
        finishedAt: inMinutes(-117),
      },
      {
        id: newId(),
        agentId: AGENTS.reviewer,
        state: "completed",
        reason: null,
        createdAt: inMinutes(-147),
        finishedAt: inMinutes(-141),
      },
      {
        id: newId(),
        agentId: AGENTS.importer,
        state: "cancelled",
        reason: "agent_disabled",
        createdAt: inDays(-4),
        finishedAt: inDays(-4),
      },
    ],
    repositories: [
      {
        repositoryId: REPOSITORIES.website,
        name: "website",
        linked: true,
        mountId: MOUNTS.website,
        removable: true,
      },
      {
        repositoryId: REPOSITORIES.secondWebsite,
        name: "website",
        linked: false,
        mountId: null,
        removable: true,
      },
      {
        repositoryId: REPOSITORIES.tokens,
        name: "design-tokens",
        linked: true,
        mountId: MOUNTS.tokens,
        removable: true,
      },
      {
        repositoryId: REPOSITORIES.icons,
        name: "icons",
        linked: true,
        mountId: null,
        removable: true,
      },
    ],
    grants: [
      {
        id: newId(),
        agentId: AGENTS.builder,
        capability: "repo.read",
        repositoryId: REPOSITORIES.website,
        providerConnectionId: null,
        createdAt: inDays(-9),
        expiresAt: null,
        expired: false,
      },
      {
        id: newId(),
        agentId: AGENTS.builder,
        capability: "repo.write",
        repositoryId: REPOSITORIES.website,
        providerConnectionId: null,
        createdAt: inDays(-2),
        expiresAt: inDays(5),
        expired: false,
      },
      {
        id: newId(),
        agentId: AGENTS.builder,
        capability: "terminal.execute",
        repositoryId: REPOSITORIES.website,
        providerConnectionId: null,
        createdAt: inMinutes(-15),
        expiresAt: inMinutes(45),
        expired: false,
      },
      {
        id: newId(),
        agentId: AGENTS.builder,
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: CONNECTION_IDS.claude,
        createdAt: inDays(-9),
        expiresAt: null,
        expired: false,
      },
      {
        id: newId(),
        agentId: AGENTS.builder,
        capability: "git.commit",
        repositoryId: REPOSITORIES.website,
        providerConnectionId: null,
        createdAt: inDays(-8),
        expiresAt: inDays(-1),
        expired: true,
      },
      {
        id: newId(),
        agentId: AGENTS.reviewer,
        capability: "repo.read",
        repositoryId: REPOSITORIES.website,
        providerConnectionId: null,
        createdAt: inDays(-6),
        expiresAt: inDays(24),
        expired: false,
      },
      {
        id: newId(),
        agentId: AGENTS.docs,
        capability: "repo.read",
        repositoryId: REPOSITORIES.tokens,
        providerConnectionId: null,
        createdAt: inDays(-12),
        expiresAt: inDays(18),
        expired: false,
      },
      {
        // A connection of the other device, which this one does not list.
        id: newId(),
        agentId: AGENTS.docs,
        capability: "provider.use",
        repositoryId: null,
        providerConnectionId: newId(),
        createdAt: inDays(-12),
        expiresAt: null,
        expired: false,
      },
    ],
  };
}

export function mobileProject(): SampleProject {
  return {
    ...emptyProject("Mobile app"),
    messages: messages(1, [
      [
        "Jonas",
        inHours(-28),
        "The first build runs on both platforms. Notifications come next week.",
      ],
      ["Ayla", inHours(-27), "Great, I try it tonight."],
    ]),
    agents: [agent(newId(), "Tester", "Jonas")],
  };
}
