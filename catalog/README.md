# Repo Explorer catalog

This directory holds the repository catalog published to Repo Explorer as the
`catalog.json` asset of the GitHub Release tag `catalog`.

## Adding a repository

Edit `repositories.txt` and add one GitHub URL per line:

```
https://github.com/<owner>/<repository>
```

- Blank lines and lines starting with `#` are ignored.
- Duplicate URLs are removed automatically.
- Invalid lines are listed in the Repo Monitor report and skipped.
- `repositories.txt` is the only list that needs manual editing.

The daily **Repo Monitor** GitHub Actions workflow
(`.github/workflows/repo-monitor.yml`) reads `repositories.txt`, adds every
new repository to `catalog/catalog.json` (key, GitHub metadata, detected
discovery channel, default labels/categories), discovers applications for all
catalog repositories and publishes the updated `catalog/catalog.json`.
Existing repository metadata is preserved and unavailable repositories are
reported without aborting the rest of the run.

## Removing a repository

Removing a URL from `repositories.txt` does **not** remove the repository from
`catalog/catalog.json`. Removal is an explicit operation: run the **Repo
Monitor** workflow manually (`workflow_dispatch`) with the
`remove_repository` input set to the GitHub URL or `owner/repository`. The
repository entry and its applications are removed from the catalog and the
URL is removed from `repositories.txt`.

## Files

- `catalog.json` - generated catalog consumed by Repo Explorer; do not edit
  the `applications` list manually.
- `repositories.txt` - manually edited list of repositories to add.
- `repo-monitor.js`, `repositories.js`, `catalog-validate.js`, `discovery.js` -
  Repo Monitor implementation; `discovery.js` is kept in sync with
  `apps/mgu-directory/discovery.js` from the BMRMODZ DEV repository.
- `*.test.js` - offline unit tests run by the workflow.
