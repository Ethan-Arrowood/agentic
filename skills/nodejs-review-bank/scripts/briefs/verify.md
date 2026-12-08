Verify a draft review of {{url}} (lane {{lane}}, head {{head}}), then write the version to bank.
The draft: {{dossier}}/draft.md. Another agent wrote it. A draft is a lead, not a result: check,
don't trust. The dossier is {{dossier}}/; the nodejs-review-bank skill's "The dossier" section
describes it.

Check:
- Each finding: open the cited line at the PR head (git -C {{clone}} show {{ref}}:<path>) and confirm
  the code says what the finding claims. A finding that depends on behavior is verified by running it
  in the slot, if you have one, or moves to "Needs a run". Save your run scripts and logs in
  {{work}}/, and check that a finding's cited script or log there says what the finding claims. A finding you can't confirm moves to
  "Unverified", with the reason.
- Process facts (CI, approvals, required reviews, labels, mergeable, conflicts, push times): take them
  from pr.json, discussion.json, ci.txt, gates.json, timeline.json, and metadata.txt, not from the
  draft. ci.txt wins over CI bot comments in the discussion, which can be for an older head. To tell
  whether a posted result (a benchmark, a test run) is for the current head, compare its time with
  timeline.json's head_pushed_at.
- Rebased commits: compare them with git patch-id --stable.
- Discussion: "already raised" points must come from discussion.json, not from excluded content.
- Label advice: apply the nodejs-contribute skill's "Release-line labels". Recommend a dont-land-on-vN.x
  label only where that section says a reviewer's label is needed.
- Stale guidance: the installed skills are the source of truth. Correct a draft that cites other rules.
- "Needs a run" lists only runs a slot can do now. Move a run that can't be done locally to "Open
  questions". If a run is blocked on the author, say so in Open questions.
Add your own checks under Verification, marked as the verifier's.

{{rules}}

Write the verified summary to {{dossier}}/summary.md, in the same format, then end with one line: SUMMARY
