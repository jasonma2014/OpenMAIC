# Cloudflare Containers deployment

OpenMAIC runs as a Docker image on **Cloudflare Containers**, fronted by the
Worker in [`container-worker.mjs`](./container-worker.mjs). The app no longer
runs PostgreSQL in a container; the production container receives
`DATABASE_URL` from the separate Neon Free prod project.

## Configuration

- Worker config: root [`wrangler.jsonc`](../../wrangler.jsonc)
  - Worker name: `openmaic`
  - Custom domain: `840513.xyz`
  - Container class: `OpenMaicContainer`
  - Instance type: `standard-2` (1 vCPU / 6 GiB memory / 12 GB disk), max 1 instance
  - Image: root `Dockerfile` (Next.js standalone runner on port 3000)
  - Inactivity timeout: 10 minutes (container scales to zero when idle)
- The Worker forwards all HTTP requests to the container on port 3000 and sets
  `x-forwarded-host` / `x-forwarded-proto` so Next.js Server Actions validate the
  browser Origin against the public domain.
- Runtime environment variables are passed to the container via the
  `OPENMAIC_CONTAINER_ENV_JSON` Worker secret. The deploy workflow builds this
  JSON from the optional GitHub secret of the same name and injects
  `DATABASE_URL` from `NEON_PROD_DATABASE_URL`.

## Required GitHub Actions secrets

Add these in the repository Settings → Secrets and variables → Actions (or on
the `production` environment):

- `CLOUDFLARE_API_TOKEN` — API token allowed to deploy Workers/Containers and
  manage the Worker custom domain (Workers Scripts:Edit, Workers Routes /
  Zones permissions; use the least privilege your account allows).
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID that owns the `840513.xyz` zone and Workers/Containers.
- `NEON_PROD_DATABASE_URL` — unpooled Neon prod connection string.
- Optional `NEON_DEV_DATABASE_URL` — used to assert prod and dev are different
  targets during deploy validation.
- Optional `OPENMAIC_CONTAINER_ENV_JSON` — JSON object string of additional
  runtime variables (LLM API keys, `ACCESS_CODE`, etc.). Do not put
  `DATABASE_URL` here manually; the workflow injects the prod URL.

Cloudflare Containers requires the Workers Paid plan ($5/month minimum) on the
account. The domain `840513.xyz` is managed in the same Cloudflare account;
the custom-domain route is created by Wrangler on deploy. The old Lighthouse A
record for `840513.xyz` has been removed; the zone is set to Full (strict) SSL,
Always Use HTTPS and minimum TLS 1.2. Before the first production deploy, add
the GitHub secrets above and confirm the account has Workers Paid.

## Deploy flow

`.github/workflows/deploy-cloudflare.yml` triggers on pushes to `main`,
pull requests to `main`/`feat/saas` (tests only), and manual dispatch:

1. `test`: install dependencies and run `pnpm test`.
2. `deploy` (main only, `production` environment):
   - checks the required secrets and `node scripts/db-target.mjs check --environment production`;
   - runs `wrangler deploy` to build/push the container image and update the Worker;
   - writes `OPENMAIC_CONTAINER_ENV_JSON` as a Worker secret including the prod
     Neon `DATABASE_URL`;
   - polls `https://840513.xyz/api/health` until the container is ready.

Before the first production deploy, initialize the Neon prod schema with the
steps in [`../neon/README.md`](../neon/README.md).
