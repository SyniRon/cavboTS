# Coding standards

Judgement rules for the Standards review. Each heading names the code its
rules govern. You are done with this file when you have checked every hunk
against the rules under each heading it touches. Look up a term in
`GLOSSARY.md` when its meaning decides a finding.

## Previews, Confirms and saves

**A no-op says so and stops.** A preview that would change nobody says why
where its Confirm would be. A save that would change nothing ends with the
store and the change log as they were. The server refuses it too, since a
form kept from an earlier load still posts. Reference: `nobody-to-remove`,
`nobody-to-add`, `nobody-to-re-add` and `nobody-to-purge` in
`panel/templates/foxhole.html`, and `commands.ErrNobodyToChange`, which
`FoxholeRuntime.start` returns before it writes a report.

**A Confirm acts on what its preview showed.** The gap between a preview
and its Confirm is a TOCTOU window. The member list can move in it, as when
a username changes hands. A Confirm acts only on members its preview
listed, or refuses and shows the preview again. A Confirm's other effects,
such as clearing an approval, reach only what its preview named. Reference:
`startRemoval` acts on the IDs its preview posted and clears only the
approvals its preview listed, and `startAdd` matches its lines again
and refuses with `errAddChanged` when they name other members. A purge
acts on the holders its preview listed, never on a member who took the role
after it. Reference: `plan` in `src/foxhole/core.ts` keeps only the IDs the
Confirm posted.

## What a save answers

**A save's JSON answer carries its result.** The client shows what the save
did from that answer, not from the next load of the page, and a reload drops
it. Reference: `skipped` in the approvals answer and `offPage` in the note
answer, both in `src/panel/foxhole.ts`.

## ADRs

**The ADR wins.** Each file name in `docs/adr/` states its decision. Open
the ADRs whose decision a hunk touches. A conflict's finding asks for the
change to fit the ADR. Report an edit to a file in `docs/adr/` as needing
the maintainer's sign-off.

## SQL queries

**Every value is a parameter.** gosec catches concatenated SQL and a
formatted query held in a variable. Review checks the shape it misses:
`fmt.Sprintf` written inside the `Query` or `Exec` call.
