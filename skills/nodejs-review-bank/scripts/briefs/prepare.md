Prepare a read-only review of {{url}} (lane {{lane}}, head {{head}}).
Inputs: {{dossier}}/ (pr.json, diff.patch, discussion.json, ci.txt, gates.json, timeline.json,
release-lines.txt, meta.json, and metadata.txt for cq). The nodejs-review-bank skill's "The dossier"
section describes them.
{{rereview}}
An earlier review of this PR, if any: {{earlier}}. Use it for the user's earlier points; it is for an
older head, so check everything again.

First, triage: read pr.json, discussion.json, and timeline.json, nothing else, and decide review or defer.
Defer when another collaborator has an open request to the author with no reply since (a benchmark,
requested changes, "let me rethink this"), a linked PR may supersede this one, or the author said more
changes are coming. When in doubt, review. To defer, write nothing, build nothing, and end with one line:
"DEFER: <reason>", quoting or linking the comment it waits on.

Otherwise follow the nodejs-review-queue skill's step 2 and its summary format, plus the
nodejs-review-bank skill's "Summary format" sections, but skip its gh and git fetch commands.
For the cq lane, check the landing gates as the nodejs-review-bank skill's "Commit-queue checks" says.
Your Verification section lists your own read-only checks; a separate verifier adds its own.
List anything that needs a build or run under "Needs a run", with the command and expected result.
A run no slot can do (no runnable repro, needs hardware) goes under "Open questions" instead. A run
blocked on the author (they must push a fix or rebase first) means defer: end with "DEFER: <reason>".

{{rules}}

Write the summary to {{dossier}}/draft.md, then end with one line: DRAFT
