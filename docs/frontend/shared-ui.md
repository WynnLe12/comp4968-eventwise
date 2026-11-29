# Shared EventWise UI

Shared React components live in [`frontend/organizer/src/components/ui/`](../../frontend/organizer/src/components/ui/) and use TypeScript/TSX. Import from
`./components/ui` from the organizer's `src/` directory, or `../../components/ui` from a feature.
The barrel `ui/index.ts` exports Badge, Button, Card, Field, Icon, Modal, SelectField, and TextAreaField.
Direct imports such as `./components/ui/Button` also work. Each component has one
implementation; the former monolithic `ui.tsx` has been consolidated here.

| Component | Props |
| --- | --- |
| Icon | name, optional size (18 by default); unknown names fall back to grid |
| Button | children, optional variant, icon, onClick, type, disabled, and form |
| Badge | children, optional tone |
| Card | children, optional className |
| Field | label, input attributes, inline error, and hint |
| SelectField / TextAreaField | label, native control attributes, inline error, and hint |
| Modal | title, children, onClose, optional footer and descriptionId |

Button variants are primary, secondary, ghost, and danger. Fields support controlled values. The modal has an accessible name, optional description, a labeled close button, backdrop and Escape dismissal, keyboard focus trapping, and focus restoration. Background content is inert while the modal is open.

Global styles load once in `src/main.tsx` from `src/styles/index.css`.
The stylesheet contains shared design tokens, responsive rules and font references, including Fraunces. Keep shared styles and tokens
in that file and feature logic in the existing feature folders.

Run `npm run typecheck` and `npm run build` from `frontend/organizer`.
