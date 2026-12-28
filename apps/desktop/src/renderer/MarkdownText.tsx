import { memo } from "react";
import {
  parseMarkdown,
  type Block,
  type Inline,
  type ListItem,
} from "./markdown.ts";

/**
 * An agent's text with its format (`markdown.ts`), as React elements only.
 * It holds no link, no picture, and no control. Each block takes its
 * direction from its own content (`dir="auto"`), and code is left to right.
 *
 * The chat draws every message again with each new state of the chat, so a
 * text is read again only when it changed (`memo`).
 */
export const MarkdownText = memo(function MarkdownText({
  text,
}: {
  readonly text: string;
}) {
  return <Blocks blocks={parseMarkdown(text)} place="message" />;
});

/** Where blocks stand. */
type Place = "message" | "quote" | "item";

/**
 * Blocks below each other. The first block inside a quote or a list item has
 * no `dir`: the element around it finds its own direction in that block,
 * because it skips every element with a `dir`. So the line of a quote and
 * the mark of an item stand on the side where the text starts.
 */
function Blocks({
  blocks,
  place,
  number = "",
}: {
  readonly blocks: readonly Block[];
  readonly place: Place;
  /** The number of a list item, which stands before its first line. */
  readonly number?: string;
}) {
  const kind = blocks[0]?.kind;
  const inLine = kind === "paragraph" || kind === "heading";
  return (
    <>
      {number === "" || inLine ? null : (
        <div>
          <ItemNumber number={number} />
        </div>
      )}
      {blocks.map((block, index) => (
        <BlockElement
          key={index}
          block={block}
          place={place}
          dir={index === 0 && place !== "message" ? undefined : "auto"}
          number={index === 0 && inLine ? number : ""}
        />
      ))}
    </>
  );
}

function BlockElement({
  block,
  place,
  dir,
  number,
}: {
  readonly block: Block;
  readonly place: Place;
  readonly dir: "auto" | undefined;
  readonly number: string;
}) {
  // A copy of the text gets an empty line after each `p`, which the items of
  // a list do not have.
  const Text = place === "item" ? "div" : "p";
  switch (block.kind) {
    case "paragraph":
      return (
        <Text dir={dir}>
          <ItemNumber number={number} />
          <Parts parts={block.parts} />
        </Text>
      );
    // A strong line and no h1 to h6, so that the outline of the chat stays.
    case "heading":
      return (
        <Text dir={dir}>
          <ItemNumber number={number} />
          <strong>
            <Parts parts={block.parts} />
          </strong>
        </Text>
      );
    case "code":
      return (
        <div className="markdown-code" dir="ltr">
          {block.info === "" ? null : (
            <div className="markdown-code-info">{block.info}</div>
          )}
          <pre>
            <code>{block.text}</code>
          </pre>
        </div>
      );
    case "table":
      return (
        <div className="markdown-table" dir={dir}>
          <table>
            <thead>
              <tr>
                {block.head.map((cell, column) => (
                  <th
                    key={column}
                    scope="col"
                    data-align={block.columns[column]}
                  >
                    <Parts parts={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td key={column} data-align={block.columns[column]}>
                      <Parts parts={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "preformatted":
      return <pre dir={dir}>{block.text}</pre>;
    case "quote":
      return (
        <blockquote dir={dir}>
          <Blocks blocks={block.blocks} place="quote" />
        </blockquote>
      );
    case "list":
      return block.ordered ? (
        <ol>
          <Items items={block.items} dir={dir} />
        </ol>
      ) : (
        <ul>
          <Items items={block.items} dir={dir} />
        </ul>
      );
    case "rule":
      return <hr />;
  }
}

function Items({
  items,
  dir,
}: {
  readonly items: readonly ListItem[];
  readonly dir: "auto" | undefined;
}) {
  return items.map((item, index) => (
    <li key={index} dir={index === 0 ? dir : "auto"}>
      <Blocks blocks={item.blocks} place="item" number={item.number} />
    </li>
  ));
}

/**
 * The number as the agent wrote it. It is text and not the list's own mark,
 * so that it is copied with the item and never counted anew.
 */
function ItemNumber({ number }: { readonly number: string }) {
  return number === "" ? null : (
    <span className="markdown-number">{`${number} `}</span>
  );
}

function Parts({ parts }: { readonly parts: readonly Inline[] }) {
  return parts.map((part, index) => {
    if (typeof part === "string") {
      return part;
    }
    switch (part.kind) {
      case "code":
        return (
          <code key={index} dir="ltr">
            {part.text}
          </code>
        );
      case "strong":
        return (
          <strong key={index}>
            <Parts parts={part.parts} />
          </strong>
        );
      case "emphasis":
        return (
          <em key={index}>
            <Parts parts={part.parts} />
          </em>
        );
    }
  });
}
