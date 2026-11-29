# Backend local development

Use Node.js 22.12 or newer and follow the [local MySQL guide](../architecture/local-mysql-setup.md) to initialize the database when you need persistence. Copy [the repository environment example](../../.env.example) to `.env` and supply your local database settings. For protected routes, use the Cognito test pool and client that issued your access token.

```sh
npm --prefix backend ci
npm --prefix backend run db:up
npm --prefix backend run db:check
npm --prefix backend run dev
```

The environment loader checks shell variables first, then `backend/.env`, then the repository-root `.env`. The local server defaults to `127.0.0.1:3000`. `GET /health` checks liveness. `GET /health/db` checks database connectivity.

[The local HTTP server](../../backend/server.ts) handles event CRUD, budget categories and totals, templates, expenses and payments, and contract drafts. AWS Lambda entry points handle additional routes, including Dashboard, event membership and co-planner invitations, Tasks, Timeline, RSVP, Vendors, Guests, Documents, and Photos. Consult the [documentation index](../README.md#api-and-feature-references) before assuming a route exists on both targets.

The shared MySQL pool uses `mysql2/promise`. Repository calls use parameterized SQL. Keep decimal money, big integer IDs, and date-only values in their documented string forms.

## Checks

```sh
npm --prefix backend run typecheck
npm --prefix backend run build
npm --prefix backend test
```

The build emits `backend/dist`. The default test command builds and runs the compiled suites. Integration checks flagged as opt-in require a disposable database and the environment switches listed in their feature guides. The [Events CRUD guide](event-service.md) includes local authenticated requests.
