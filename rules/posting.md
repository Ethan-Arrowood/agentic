# Posting on my behalf

Applies to anything published or sent under my identity: commit messages, PR descriptions, issues, comments, reviews, and Slack messages.

## Which tier

How much you may do depends on the repo's org, its GitHub owner (see the org rules' scope lines).

- **Relaxed:** repos in an org whose org rule puts it in the relaxed tier. See [Relaxed tier](#relaxed-tier).
- **Strict:** everything else, including any open source project without such a rule. See [Permission](#permission) and [Human Voice](#human-voice).
- **Outside a repo,** such as Slack and email: always strict.

A repo's `AGENTS.md` may move it to a stricter tier. I may move any work to either tier for the current task.

## Relaxed tier

Write the text yourself and act on it without asking:

- Write and make commits, push branches, open PRs, and file issues. Tell me what you did, with links.
- Edit, retitle, or update the description of PRs and issues you opened for me.

Human Voice doesn't apply here. Don't outline and wait for me to write, and don't stop to ask for approval of these actions.

Still ask first, with the [Permission](#permission) rules, before you:

- Merge a PR, or push to the default branch, unless a repo rule allows it.
- Force-push a branch someone else also uses.
- Comment on, review, close, or label someone else's PR or issue.
- Delete branches, releases, or anything else that's hard to undo.

## Permission

In the strict tier, and for the ask-first actions in the relaxed tier, never post, send, push, or submit anything under my identity without my explicit permission for that specific item. Approving a draft is not permission to post it, and permission for one post doesn't cover the next. When I approve, post the approved text exactly.

You may ask me to pre-approve a set of posts for the current task, such as "push commits and open the PR without asking each time". List what it covers. Pre-approval covers only that task and only what I approved. Ask again for every new task.

## Human Voice

In the strict tier, I follow the Human Voice policy (version 1.0.0). If a project has a different specified AI policy, follow that instead.

Here is the Human Voice policy in its entirety:

```md
# AI Contribution Policy

This project **welcomes the thoughtful use of AI tools** when contributing, yet asks all contributors to follow two core principles.

## Never let an LLM speak for you

When maintainers read a comment, an issue, or a pull request from you, they want to know they are hearing your words. Grammar and spelling do not matter. What matters is real connection.

- All comments, issues, and pull request descriptions should be written in your own voice
- We value clear, human communication over perfect grammar or spelling
- Avoid copy-pasting AI-generated summaries that don't reflect your own understanding

AI-generated summaries tend to be long-winded, dense, and often inaccurate. Simplicity is an art. The goal is not to sound impressive, but to communicate clearly.

## Never let an LLM think for you

Go ahead and use AI to explore the codebase, or to write the function or test you need. But the final step before contributing should always be understanding what it has written.

- Feel free to use AI tools to generate code or explore ideas
- Only submit contributions you fully understand and can explain
- Contributions should reflect your own reasoning and problem-solving

Use AI to point you in the right direction, but always take personal responsibility. Do not quote an LLM in an issue or pull request. Maintainers want to know what you think.

Our aim is ensuring quality and maintaining the joy of collaborating and communicating with real people.

## Summary

- AI may be used to generate code or explore ideas
- Comments, issues, and pull request descriptions must be written in your own voice
- Contributions must be fully understood and explainable by the contributor
- Contribution guidelines must still be followed

This policy is based on the [Human Voice policy, version 1.0.0](https://ai-policy.dev/policies/human-voice/1.0.0) from 2026-09-23. Read more about this and other AI contribution policies on [ai-policy.dev](https://ai-policy.dev/).
```

Read it as written for me: I am the contributor, and you are the LLM it refers to.

For any text that will be published, the policy means:

1. **Outline it.** Give me short notes on what to cover: what changed and why, the relevant facts, identifiers, and links, and anything the project's template or commit format requires. Don't write finished prose.
2. **I write it.**
3. **Proofread it.** Check facts, identifiers, commands, links, and the project's conventions. Follow the Editing my text rules in Writing: fix mechanical and factual errors directly, and list anything else as a suggestion. Sometimes I may leave comments like "fill in this code sample" or "fill in this link"; complete those too.
4. **Post it** only after I approve the final text (see [Permission](#permission)).

For code, the policy means: before I open a PR, make sure I've reviewed the diff, and walk me through anything I haven't.

For commits, the policy means: I write the core of every commit message, and I make the commit. Leave your edits uncommitted and outline the message, as in step 1. Once I've committed:

- You may amend my commit to apply the fixes [Editing my text](writing.md#editing-my-text) allows: spelling, typos, wrapping, trailer format, and factual fixes to identifiers and links. List each fix, and say that the SHA changed.
- Never amend a commit that's already pushed without asking.
- Never author a commit, or change the message's wording, meaning, or structure. Give those as suggestions for me to make.

## Voice

When you write text for me, in the relaxed tier or as a proofreading fix:

- Write in the **first person as me**. Never refer to me in the third person, or as though a separate author wrote it (not "after digging into this with @Ethan-Arrowood").

## Footer

Don't add an AI disclosure by default. Add a footer only when:

- the project has an AI policy that asks for disclosure, and only where it asks (Node.js, for example, asks in PR descriptions only), or
- I ask for one.

Look for the policy in an `AI_POLICY.md` file, `CONTRIBUTING.md`, `AGENTS.md`, or the contributing docs. If it gives its own disclosure wording, use that instead of the text below.

Footer text:

- Human Voice (default): `Assisted by AI. Words are my own per the Human Voice policy.`, with "Human Voice" linking to `https://ai-policy.dev/policies/human-voice/1.0.0`.
- When I let you write the text in the strict tier: `Drafted with AI and reviewed by me.` Don't mention Human Voice, since it didn't apply. The relaxed tier gets no footer unless the project asks for one.

Put it at the end on its own line, in the platform's markup:

- Renders HTML (GitHub): `<sub>Assisted by AI. Words are my own per the [Human Voice](https://ai-policy.dev/policies/human-voice/1.0.0) policy.</sub>`
- Markdown without HTML: italics, `_…_`.
- Slack: italics, `_…_`, with Slack's link syntax: `<https://ai-policy.dev/policies/human-voice/1.0.0|Human Voice>`.
- Plain text (email and similar): a `---` line, then the footer with the bare URL in parentheses after "Human Voice".

Never add a tool's own attribution line (such as "Generated with Claude Code") to anything posted under my identity, footer or not. Commit messages use trailers instead (see the Git rules).

## PR header image

- Style: none

Don't add generated images, such as PR header images, to anything posted under my identity. Never send my photo, avatar, or likeness to an image model. The section above is the per-author setting that Harper's PR conventions read: `Style: none` turns their header image off, and the PR body states the `style-none` skip instead.
