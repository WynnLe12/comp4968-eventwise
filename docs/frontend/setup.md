# Organizer frontend setup

Use Node.js 22.12 or newer. Copy [the organizer environment example](../../frontend/organizer/.env.example) to `frontend/organizer/.env.local`. Set `VITE_AWS_REGION`, `VITE_COGNITO_USER_POOL_ID`, and `VITE_COGNITO_CLIENT_ID` for the test user pool and its public app client. Restart Vite if you change environment values after startup. Keep secrets out of all `VITE_*` variables because they can be included in the browser build.

From the repository root, install and start the app.

```sh
npm --prefix frontend/organizer ci
npm --prefix frontend/organizer run dev
```

## API targets

| Setting | Used for |
| --- | --- |
| `VITE_API_BASE_URL` | Shared REST client. The default `/api` uses the [Vite development proxy](../../frontend/organizer/vite.config.ts), which forwards to the API Gateway stage configured there. |
| `VITE_TEMPLATES_API_BASE_URL` | Optional public template catalog base. If unset, template reads use the shared base. |
| `VITE_GUESTS_API_URL` | Full guest endpoint URL. Its [client](../../frontend/organizer/src/features/guests/services/guestApi.ts) defines a separate default. |
| `VITE_PHOTOS_API_BASE_URL` | Optional base for photo endpoints. If unset, photos use the shared base. |

Starting the local Node server on port 3000 leaves the Vite proxy target unchanged. For local browser integration, use a development proxy or API target that intentionally routes to the local server. The [local server guide](../backend/local-development.md) lists its supported routes. When using multiple API targets, keep the event IDs, catalog IDs, and authentication environment consistent.

## Checks

```sh
npm --prefix frontend/organizer test
npm --prefix frontend/organizer run typecheck
npm --prefix frontend/organizer run build
```

Vite outputs production files to `frontend/organizer/dist`. See the [hosting readiness guide](../deployment/frontend-amplify.md) before publishing. The [authentication](../testing/cognito-frontend.md) and [event workspace](../testing/event-workspace.md) checks cover flows that need a test account.
