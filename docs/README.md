# EventWise documentation

Start with the [repository README](../README.md) or choose a guide below. Deployment guides describe repository expectations and operator steps. Confirm live settings with the team before using them.

## Development and architecture

- [Organizer setup and API configuration](frontend/setup.md)
- [Shared frontend UI components](frontend/shared-ui.md)
- [Backend local development](backend/local-development.md)
- [Local MySQL setup](architecture/local-mysql-setup.md)

## API and feature references

- [Events CRUD local guide](backend/event-service.md), [event deletion policy](api/delete-event.md), and [dashboard API](api/dashboard.md)
- [Event Templates API](api/event-templates.md) and [organizer template integration](frontend/event-templates.md)
- [Guest list API in the current code](api/guest-endpoint.md) and [historical guest API draft](api/guests.md)
- [Invitations and RSVP](api/rsvp.md)
- [Tasks and checklists](api/tasks.md)
- [Timeline API contract](api/timeline.md)
- [Vendor API](api/vendors.md) and [vendor management feature notes](mvp/vendor-management.md)
- [Expenses API design and payment rules](api/expenses.md)

## Database

- [MySQL schema](../database/mysql/schemas/eventwise_schema.sql), [migrations](../database/mysql/migrations/), and [seeds](../database/mysql/seeds/)
- DynamoDB table designs for [guests](database/dynamodb/guests.md), [RSVP](database/dynamodb/rsvp.md), and [timeline](database/dynamodb/timeline.md)

## Testing

- [Cognito frontend checks](testing/cognito-frontend.md)
- [Event workspace and forms](testing/event-workspace.md)
- [Vendor and expense demo seed](testing/demo-seed.md)
- [Historical expense test notes](mvp/feature4-crud.md), including [fixtures](mvp/feature4-fixtures.md), [payments](mvp/feature4-payments.md), and [summaries](mvp/feature4-summary.md)

## Deployment

- [Amplify Hosting readiness for the organizer app](deployment/frontend-amplify.md)
- Lambda guides for [Events and co-planner invitations](api/events-lambda.md), [Event Templates](api/event-templates-lambda.md), [Expenses](api/expenses-lambda.md), [Vendors](api/vendors-lambda.md), and [Dashboard](api/dashboard.md#deployment)
- Notification and scheduling guides for [payment and budget alerts](api/alerts-lambda.md), [RSVP](api/rsvp-lambda.md), and [Timeline](api/timeline-lambda.md)

## Project history

- [Original repository overview and MVP team ownership](project-management/mvp-repository-overview.md)
- [Original backend overview](project-management/backend-mvp-overview.md)
- [November 11, 2026 merge and TypeScript migration](architecture/typescript-migration.md)
