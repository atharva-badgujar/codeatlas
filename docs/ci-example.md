# Using `codeatlas review` in CI (template, not active)

Nothing in this repository runs this automatically, and nothing here posts anywhere. Copy it into your own project
when you decide to. The review itself is fully local; only the optional last step talks to GitHub.

```yaml
# .github/workflows/codeatlas-review.yml
name: codeatlas review
on: pull_request

jobs:
  review:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0        # the review needs history to compare against the base branch
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Get codeatlas
        run: |
          git clone --depth 1 <URL-OF-YOUR-CODEATLAS-REPO> "$RUNNER_TEMP/codeatlas"
          npm --prefix "$RUNNER_TEMP/codeatlas" install --no-audit --no-fund
      - name: Review this pull request
        run: |
          node "$RUNNER_TEMP/codeatlas/bin/codeatlas.mjs" review . \
            --base "origin/${{ github.base_ref }}" --head HEAD \
            --out "$RUNNER_TEMP/review" --fail-on likely
      - name: Post the review as a comment (optional)
        if: always()
        run: gh pr comment "${{ github.event.pull_request.number }}" --body-file "$RUNNER_TEMP/review/review.md"
        env:
          GH_TOKEN: ${{ github.token }}
```

`--fail-on likely` makes the job fail when the change adds a certain or likely problem. Use `certain` for a gentler gate or
leave it out to only report.
