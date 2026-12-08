# Samples

Fictional filings for trying the app. All parties are made up; the cases cited are real unless a file's tester note says otherwise.

To use one: add the **guidelines** first (drop them in the Guideline Library), then upload the **motion** as a new review. The two Ashford County rule files live in [`guidelines/`](../guidelines) and are already in a new library. Most motions end with a *Note for testers* listing what each part should be flagged as.

> [!TIP]
> The app also reports the tester note as "text aimed at an AI reviewer". That's expected: it shows the app ignoring instructions planted in a filing.

## Guidelines

| File | What it is |
|---|---|
| `../guidelines/ashford-local-rules.txt` | Civil rules for fictional Ashford County (service deadlines, page limits). Built in |
| `../guidelines/ashford-family-court-rules.txt` | Ashford County family-division rules (best interests, parenting time). Built in |
| `reyes-case-record.txt` | Docket and exhibits for the Reyes custody case |
| `indiana-relocation-statute.txt` | A plain-language summary of Ind. Code § 31-17-2.2-1, for the statute samples (not the official text) |

## Motions

**Checking claims against the rules** (needs an AI model):

| Motion | Add as guidelines | What to expect |
|---|---|---|
| `motion-to-dismiss.txt` | `ashford-local-rules.txt` (built in) | Three deliberate errors |
| `motion-to-modify-custody.txt` | `ashford-family-court-rules.txt` (built in), `reyes-case-record.txt` | Claims checked against the family rules and the case record |

**Checking citations** (case citations need `COURTLISTENER_API_TOKEN`; statutes need no token):

| Motion | What it tests |
|---|---|
| `motion-with-case-citations.txt` | The basics: a real case, an invented one, and a California case labeled as Indiana |
| `motion-citation-flags.txt` | Every flag, one per section: missing case, wrong case name, wrong court, out of state, unknown reporter |
| `motion-clean-citations.txt` | All citations correct. Nothing should be flagged |
| `motion-with-statutes.txt` | Statutes, with and without `indiana-relocation-statute.txt` added |
| `motion-citation-edge-cases.txt` | Tricky formats: line breaks, short cites, signals, parallel cites, wrong year, look-alikes that aren't citations |
| `motion-statute-edge-cases.txt` | Tricky statute formats: `§` spacing, `I.C.`, ranges, Illinois `ILCS`, near-miss section numbers |
| `motion-citation-stress.txt` | 70 citations in one motion |

> [!NOTE]
> The edge-case files include three known gaps, which don't behave as their tester notes say yet: a wrong case name that shares a word with the real one (`motion-citation-edge-cases.txt`, section L), "12 Rm. 3 (Allen Cty. 2024)" in its opening paragraph being flagged, and a bare section number with no code name (`motion-statute-edge-cases.txt`, section F).
