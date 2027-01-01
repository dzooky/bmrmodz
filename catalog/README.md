# Repo Explorer catalog

This directory holds the repository catalog published to Repo Explorer as the
`catalog.json` asset of the GitHub Release tag `catalog`.

## Adding a repository through the Add Repository workflow

The recommended way to add a repository with curated metadata is the manually
triggered **Add Repository** workflow (`.github/workflows/add-repository.yml`):

1. Open `dzooky/bmrmodz` on GitHub, open **Actions** and select **Add Repository**.
2. Click **Run workflow** and fill in:
   - `repository_url` - required GitHub repository URL
     (`https://github.com/<owner>/<repository>`).
   - `category` - required catalog category
     (`instrument_cluster_hud`, `driving_data_diagnostics`, `media_streaming`,
     `games` or `vehicle_functions`).
   - `labels` - optional comma-separated labels (`app`, `root_tool`,
     `changes_car`, `internet`, `car_tested`, `not_car_tested`,
     `unknown_test`, `no_source`); defaults to `unknown_test`.
   - `description` - optional repository description; defaults to the GitHub
     repository description.
3. Start the workflow.

The workflow validates the URL, category, labels and description, verifies
that the repository exists and is public, rejects duplicates in
`repositories.txt` or `catalog.json`, detects the distribution channel and
discovers the applications with the same Repo Monitor logic. If any step
fails (including a failed or partial discovery) the existing catalog and list
are left untouched and the error is reported. On success it commits the
updated `catalog/catalog.json` and `catalog/repositories.txt` to `main`,
updates the `catalog` release asset and writes a report to the workflow
summary (added repository, channel, category, labels, discovered application
count and publication status).

The workflow shares the `repo-monitor` concurrency group with the daily Repo
Monitor, uses a read-only token for the tests and `contents: write` only for
the publish job, and refuses to publish when `main` changed concurrently.

## Adding a repository manually to the list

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
- `add-repository.js` - Add Repository operation used by the manual workflow;
  it reuses the Repo Monitor metadata, channel detection and discovery logic.
- `*.test.js` - offline unit tests run by the workflows.
