# Neon Free databases (dev / prod)

OpenMAIC uses two separate external Neon Free PostgreSQL projects. PostgreSQL is
not run inside the app container anymore.

| Environment | Neon project | Where the connection string lives |
| --- | --- | --- |
| Development | `openmaic-dev` | local `.env.local` (`DATABASE_URL`), CI secret `NEON_DEV_DATABASE_URL` |
| Production | `openmaic-prod` | deployment secret `NEON_PROD_DATABASE_URL`; injected at runtime as `DATABASE_URL` |

Both projects are in `aws-ap-southeast-1` (Singapore) by default. Keep the two
projects separate on Neon: each Free plan project has its own 1 GB storage and
100 CU-hours allowance, and production cannot share the dev database.

## Connection string rules

Use Neon's **unpooled/direct** connection string from **Connect → Postgres** (the
hostname does not contain `-pooler`, port `5432`). OpenMAIC runs session-level
features (`LISTEN`/`NOTIFY`, advisory locks, schema initialization) that should
not go through the transaction pooler. Set `sslmode=verify-full` (Neon's
`require` is accepted but pg v8 warns about it).

Never commit real connection strings. `.env.local` is ignored by git; production
strings belong only in the deployment secret store.

## Provisioning and schema init

```bash
# Development (uses DATABASE_URL from the shell or .env.local):
pnpm db:init --environment dev

# Production (injects the prod URL from the deployment secret, never from git):
DATABASE_URL="$NEON_PROD_DATABASE_URL" pnpm db:init --environment prod

# Or read an ignored/restricted env file:
DB_ENV_FILE="$HOME/.config/openmaic/neon-prod.env" pnpm db:init --environment prod
```

`pnpm db:init` opens a pooled connection to the configured database, runs the
same idempotent schema bootstrap the app uses on first access, and verifies the
required tables exist. It never creates roles, drops data, or logs passwords.

Before a production deploy, validate that the production target is external and
different from development:

```bash
DATABASE_URL="$NEON_PROD_DATABASE_URL" \
NEON_DEV_DATABASE_URL="$NEON_DEV_DATABASE_URL" \
node scripts/db-target.mjs check --environment production
```

`node scripts/db-target.mjs check-pair` verifies both supplied URLs point at
different targets. The production guard rejects localhost/private hostnames and
rejects a prod URL that resolves to the dev database target.

## GitHub / deployment secrets

Add these repository secrets in GitHub Actions (Settings → Secrets and variables
→ Actions):

- `NEON_DEV_DATABASE_URL` — unpooled Neon dev URL.
- `NEON_PROD_DATABASE_URL` — unpooled Neon prod URL; the Cloudflare deploy
  workflow validates it and passes it to the container as `DATABASE_URL`.
- Optional `OPENMAIC_CONTAINER_ENV_JSON` — JSON object with additional runtime
  environment variables for the Cloudflare container (for example API keys). The
  deploy workflow merges `DATABASE_URL` from `NEON_PROD_DATABASE_URL` into this
  object; never include the database URL inside that JSON manually.

Neon Free projects scale compute to zero after a few minutes of inactivity and
resume on the next query; this is expected. For generated media/assets, prefer
setting `ASSET_S3_BUCKET` (S3-compatible storage such as Cloudflare R2) so the
1 GB Free database storage is not filled by asset bytes.
