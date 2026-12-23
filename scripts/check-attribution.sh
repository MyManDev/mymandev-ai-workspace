#!/bin/sh

# Refuses what attributes a change to an AI; the rule is in CLAUDE.md. The
# commit-msg hook and the Identity Guard workflow both run this script, so they
# refuse the same texts.
#
#   sh scripts/check-attribution.sh message <file>   the file of a commit-msg hook
#   sh scripts/check-attribution.sh commits <range>  people and messages of commits
#   sh scripts/check-attribution.sh text             standard input
#
# It must run in the sh of Git for Windows, macOS and Linux, with the grep and
# the sed that come with each of them.

set -eu

names="Claude|Anthropic|ChatGPT|OpenAI|Codex"

# The usual line may hold marks between its words: those of a Markdown link or of
# emphasis, an HTML tag, a character outside ASCII. Punctuation is no mark, so
# that a sentence that ends between the words passes. Before the name, "_" and "-"
# are not enough, so that an identifier in snake case or kebab case passes too.
# In a code span or in quotation marks, the name must stand alone, and after "@" it
# must not go on as the name of a package does. So a command, a file, or a package
# whose name only starts with one of these names passes.
gap="([^!-~]|[][*~|\\]|<[^>]*>)"
quoted="[\"'\`]($names|AI)([ -](Code|CLI))?[\"'\`]"
mention="@($names)([^[:alnum:]/-]|\$)"
marked="Generated(-|$gap+)(with|by)[_-]*($gap|:)($gap|[_:-])*"
marked="$marked($names|AI([^[:alnum:]]|\$)|$quoted|$mention)"
generated="Generated (with|by) ($names|AI)|$marked"

# In the C locale every byte is a character, so a byte that is not valid UTF-8
# does not hide the rest of its line.
find_lines() {
  printf '%s\n' "$2" | LC_ALL=C grep -Ei "$1"
}

refuse() {
  if [ "${GITHUB_ACTIONS-}" = "true" ]; then
    echo "::error::$1"
  else
    echo "ERROR: $1"
  fi
  exit 1
}

check_text() {
  if [ -n "$(find_lines "Co-Authored-By:.*($names)" "$1")" ]; then
    refuse "AI Co-Authored-By trailers are not allowed."
  fi
  if [ -n "$(find_lines "$generated" "$1")" ]; then
    refuse "AI generation attribution is not allowed."
  fi
}

# Whether Git removes the comment lines of a message from an editor.
removes_comments() {
  case "$(git config commit.cleanup || true)" in
    whitespace | verbatim | scissors) return 1 ;;
  esac
  # With "auto", Git takes a comment character that starts no line of the message,
  # so a line that starts with "#" can be one that it keeps.
  case "$(git config --get-regexp '^core\.comment(char|string)$' | tail -n 1)" in
    *" "[Aa][Uu][Tt][Oo]) return 1 ;;
  esac
}

case "${1-}" in
  message)
    if [ "${GIT_EDITOR-}" = ":" ]; then
      # Git sets this when it opens no editor. It then adds nothing to the
      # message and keeps the lines that look like comments.
      text="$(cat "$2")"
    else
      # `git commit -v` writes the diff below a scissors line, and Git removes
      # both after this hook. Git writes a second line with the same comment
      # character below it, in the language of the person. Without that line,
      # the scissors are part of the message, and Git can keep what follows.
      text="$(LC_ALL=C sed -e '/^..* -\{24\} >8 -\{24\}$/{$!N;}' \
        -e '/^\(..*\) -\{24\} >8 -\{24\}\n\1 /,$d' < "$2")"
      if removes_comments; then
        text="$(printf '%s\n' "$text" | git stripspace --strip-comments)"
      fi
    fi
    check_text "$text"
    ;;
  commits)
    people="$(git log --format="%H %an <%ae>, %cn <%ce>" "$2" --)"
    if find_lines "$names" "$people"; then
      refuse "AI identity detected in a commit."
    fi
    text="$(git log --format=%B "$2" --)"
    check_text "$text"
    ;;
  text)
    text="$(cat)"
    check_text "$text"
    ;;
  *)
    echo "Usage: check-attribution.sh message <file> | commits <range> | text" >&2
    exit 2
    ;;
esac
