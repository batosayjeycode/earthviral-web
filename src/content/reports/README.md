# Monthly Global Attention Reports

Published at `/reports/{yyyy-mm}/`, e.g. `2026-12.md` → `/reports/2026-12/`, with the country
table as `/reports/2026-12-countries.csv`. The charts, tables and CSV are computed at build time
from the stats archive (`src/data/generated/stats/`); this file holds only the narrative.

## Writing one (first days of the next month)

1. `npm run report:draft` writes last month's file with the key figures (in a comment) and
   `[WRITE: …]` prompts. Wait until the 2nd: the archive keeps recomputing the last three days.
2. Write the title, description (50–160 characters) and at least 150 words of narrative.
3. Set `draft: false`, open a pull request and check the page in the preview build.

A report is published only when it has no `[WRITE` prompt left, enough words, a valid
description and a stats archive for its month (`reportProblems` in `src/lib/monthlyReport.ts`).
Otherwise the build skips it with a warning.
