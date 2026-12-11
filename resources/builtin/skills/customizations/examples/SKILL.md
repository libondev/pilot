---
name: data-migrations
description: Use when adding or changing a database migration in this repository. Don't use for read-only queries or seed data.
---

# Data migrations

1. Read the existing migrations and the schema they build; follow their naming and ordering.
2. Write the migration so it can run on an empty database and on the current one.
3. Run the migration locally, then the tests that touch the changed tables.
4. Report the rollback path and anything that needs a backfill.
