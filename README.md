# EventWise

EventWise is a cloud-based event planning app. Organizers can manage events, collaborate with co-planners, and track budgets, expenses, payments, vendors, guests, tasks, and timelines. The app also supports guest RSVP links, shared schedules, moderated photo galleries, document uploads, and vendor contract drafts.

## Technology

- **Frontend** — React 19, TypeScript, Vite, React Router, and Amplify Auth for Amazon Cognito.
- **Backend** — TypeScript and Node.js, AWS Lambda, Amazon API Gateway, Amazon RDS for MySQL, DynamoDB, and Amazon S3. Feature-specific deployment guides describe email and scheduling services.
- **Local development** — Docker Compose for MySQL and optional DynamoDB Local. Frontend hosting on AWS Amplify is planned.

## Repository layout

| Directory | Purpose |
| --- | --- |
| [frontend/organizer](frontend/organizer/) | Organizer app and public guest routes |
| [backend](backend/) | Local HTTP server, Lambda handlers, and shared services |
| [database](database/) | MySQL schema, migrations, seeds, and verification |
| [infrastructure](infrastructure/) | Infrastructure assets, including the RSVP workflow definition |
| [docs](docs/) | Setup, architecture, API, testing, and deployment documentation |

## Getting started

Use Node.js **22.12 or newer** and npm. Copy [the organizer environment example](frontend/organizer/.env.example) to `frontend/organizer/.env.local` and supply your team's test Cognito pool and public app client settings.

```sh
npm --prefix frontend/organizer ci
npm --prefix frontend/organizer run dev
```

Open `http://localhost:5173`. Vite's default `/api` proxy targets the team's configured API Gateway stage. For local API work, see [backend development](docs/backend/local-development.md) for supported routes and [organizer setup](docs/frontend/setup.md) for choosing the API target.

Start with the [documentation index](docs/README.md) for API contracts, data models, verification, deployment guidance, and historical notes.
