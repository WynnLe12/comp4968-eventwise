import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function load(path, dependencies = {}, extra = "") {
  const input = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(
    input.replaceAll("import.meta.env", "({})") + "\n" + extra,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
  );
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)(name => {
    if (name.endsWith(".css")) return {};
    if (name === "react/jsx-runtime") return jsx;
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected import ${name}`);
    return dependencies[name];
  }, module, module.exports);
  return module.exports;
}

function host(component) {
  const state = [], refs = [], effects = [], pending = [];
  let si, ri, ei;
  const react = {
    useId: () => "fixture",
    useState(initial) {
      const index = si++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
    },
    useRef(initial) { return refs[ri++] ??= { current: initial }; },
    useMemo: compute => compute(),
    useCallback: callback => callback,
    useEffect(effect, deps) {
      const index = ei++;
      if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) {
        pending.push(() => {
          effects[index]?.cleanup?.();
          effects[index] = { deps, cleanup: effect() };
        });
      }
    },
  };
  const render = () => {
    si = ri = ei = 0;
    const tree = component(react);
    for (const apply of pending.splice(0)) apply();
    return tree;
  };
  return { react, render, html: () => renderToStaticMarkup(render()) };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const submitEvent = { preventDefault() {} };
const text = node => React.isValidElement(node) ? text(node.props.children) : Array.isArray(node) ? node.map(text).join("") :
  typeof node === "string" || typeof node === "number" ? String(node) : "";
function find(tree, predicate) {
  if (Array.isArray(tree)) return tree.map(child => find(child, predicate)).find(Boolean);
  if (!React.isValidElement(tree)) return undefined;
  return predicate(tree) ? tree : find(tree.props.children, predicate) ?? find(tree.props.footer, predicate);
}

const ui = {
  Button: ({ variant, icon, ...props }) => React.createElement("button", props),
  Card: ({ children, className }) => React.createElement("article", { className }, children),
  Badge: ({ children }) => React.createElement("span", {}, children),
  Modal: ({ title, children, footer }) => React.createElement("section", {}, title, children, footer),
  Field: ({ label, error, hint, ...props }) => React.createElement("label", {}, label, React.createElement("input", props), error),
  SelectField: ({ label }) => React.createElement("span", {}, label),
  TextAreaField: ({ label }) => React.createElement("span", {}, label),
  Icon: () => null,
};
const page = {
  PageHeader: ({ page }) => React.createElement("h1", {}, page),
  LoadingState: ({ label }) => React.createElement("p", {}, label),
  ErrorState: ({ message, onRetry }) => React.createElement("section", {}, message, React.createElement(ui.Button, { onClick: onRetry }, "Try again")),
  EmptyState: ({ title, message }) => React.createElement("section", {}, title, message),
};
const button = (tree, label) => find(tree, node => node.type === ui.Button && text(node) === label);

const auth = {
  requireAuthSession: async () => ({ user: { userId: "owner" }, session: { tokens: { accessToken: "fixture-token" } } }),
  isInvalidAuthSession: error => error?.name === "NotAuthorizedException",
};
const budgetApi = load("features/budgets/budgetApi.ts", {
  "../../services/apiConfig": { apiUrl: path => "/api" + path },
  "../auth/services/authService": auth,
});
const categorySave = load("features/budgets/budgetCategorySave.ts", { "./budgetApi": budgetApi });
const category = (categoryId, name, share, sortOrder = 0) => ({
  eventId: "10", categoryId, name, allocationPercentage: share,
  plannedAmount: Number(share).toFixed(2), sortOrder,
});
const venue = category("1", "Venue", "40.00");
const startingBudget = { eventId: "10", totalBudget: "100.00", categories: [venue] };
const json = (body, status = 200) => Response.json(body, { status });

test("confirmed category creation keeps its persisted ID when a later update fails; retry sends only the remaining write", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push([options.method, path]);
    if (options.method === "POST") return json({ categoryId: "22", message: "Created" }, 201);
    return calls.length === 2 ? json({ error: "private database details" }, 409) : json({ message: "Updated" });
  };
  try {
    const draft = [category("new-fixture", "Flowers", "20", 1), { ...venue, name: "Venue and food" }];
    const first = await categorySave.saveCategoryChanges(startingBudget, draft, "owner", () => true);
    assert.equal(first.count, 1);
    assert.equal(first.failure.error.status, 409);
    assert.doesNotMatch(first.failure.error.message, /database/);
    assert.deepEqual(first.draft.map(row => row.categoryId), ["22", "1"]);
    const refreshed = { ...startingBudget, categories: [venue, first.draft[0], category("99", "Other", "0", 2)] };
    const merged = categorySave.reconcileBudgetDraft(first.budget, first.draft, refreshed);
    assert.deepEqual(merged.map(row => row.name), ["Venue and food", "Flowers", "Other"]);
    const retry = await categorySave.saveCategoryChanges(refreshed, merged, "owner", () => true);
    assert.equal(retry.count, 1);
    assert.equal(retry.failure, null);
    assert.deepEqual(calls.map(([method]) => method), ["POST", "PATCH", "PATCH"]);
  } finally { globalThis.fetch = original; }
});

function budgetHost() {
  let EventBudget, props;
  const fixture = host(() => EventBudget(props));
  ({ EventBudget } = load("features/budgets/Budget.tsx", {
    react: fixture.react, "../events/EventsContext": {}, "../../components/ui": ui, "../../components/page": page,
    "./budgetApi": budgetApi, "./budgetCategorySave": categorySave,
  }, "export { EventBudget };"));
  props = { eventId: "10", accountId: "owner", canEditTotalBudget: true, reloadDetails() {}, expireSession() {} };
  return {
    ...fixture,
    click(label) { return button(fixture.render(), label).props.onClick(); },
    add(name) {
      this.click("Add category");
      find(fixture.render(), node => node.props["aria-label"] === "New category name").props.onChange({ target: { value: name } });
      this.click("Add");
    },
  };
}

test("budget load retry, duplicate clicks and a failed refresh never repeat a confirmed creation", async () => {
  const original = globalThis.fetch;
  const post = deferred();
  const added = category("2", "Flowers", "0.00", 1);
  let reads = 0, writes = 0;
  globalThis.fetch = async (_path, options) => {
    if (options.method === "POST") { writes++; return post.promise; }
    reads++;
    if (reads === 1 || reads === 3) return json({ error: "private SQL" }, 500);
    return json(reads === 2 ? startingBudget : { ...startingBudget, categories: [venue, added] });
  };
  try {
    const budget = budgetHost();
    budget.render(); await settle();
    assert.match(budget.html(), /couldn(?:.|&#x27;)t load your budget/);
    const error = find(budget.render(), node => node.type === page.ErrorState);
    error.props.onRetry(); error.props.onRetry();
    await settle(); assert.equal(reads, 2);
    budget.add("Flowers");
    const save = button(budget.render(), "Save changes").props.onClick;
    save(); save(); await settle(); assert.equal(writes, 1);
    post.resolve(json({ categoryId: "2", message: "Created" }, 201));
    await settle();
    assert.match(budget.html(), /Budget changes saved successfully.*couldn(?:.|&#x27;)t refresh your budget/);
    assert.doesNotMatch(budget.html(), /private SQL/);
    assert.equal(button(budget.render(), "Save changes").props.disabled, true);
    budget.click("Refresh budget"); await settle();
    assert.equal(writes, 1);
    assert.match(budget.html(), /Budget refreshed/);
    assert.ok(find(budget.render(), node => node.type === "tr" && node.key === "2"));
  } finally { globalThis.fetch = original; }
});

test("an unconfirmed budget create remains blocked through review until it can be matched to a saved row", async () => {
  const original = globalThis.fetch;
  let writes = 0, reads = 0;
  globalThis.fetch = async (_path, options) => {
    if (options.method === "POST") { writes++; throw new Error("private transport message"); }
    reads++;
    return json(reads < 3 ? startingBudget : { ...startingBudget, categories: [venue, category("2", "Flowers", "0.00", 1)] });
  };
  try {
    const budget = budgetHost();
    budget.render(); await settle();
    budget.add("Flowers");
    budget.click("Save changes"); await settle();
    assert.match(budget.html(), /couldn(?:.|&#x27;)t confirm whether your changes were saved/);
    assert.doesNotMatch(budget.html(), /private transport/);
    assert.equal(button(budget.render(), "Save changes").props.disabled, true);
    budget.click("Review budget"); await settle();
    assert.match(budget.html(), /still can(?:.|&#x27;)t confirm/);
    assert.equal(button(budget.render(), "Save changes").props.disabled, true);
    budget.click("Review budget"); await settle();
    assert.match(budget.html(), /found your change/);
    assert.ok(find(budget.render(), node => node.type === "tr" && node.key === "2"));
    assert.equal(writes, 1);
  } finally { globalThis.fetch = original; }
});

test("placeholder, external and malformed login destinations fall back while valid workspace query strings survive", () => {
  const { workspaceDestination } = load("routes/navigation.ts");
  assert.equal(workspaceDestination("/APP/EXPENSES/?vendorId=90&name=Spring%20Event"), "/APP/EXPENSES/?vendorId=90&name=Spring%20Event");
  for (const value of [null, {}, "", "/", "/login", "/app/nope", "/app/tasks/../expenses", "/app/%74asks",
    "https://example.test/app/tasks", "//example.test/app/tasks", "/\\example.test", "/app/tasks\n", "/app/tasks/extra"]) {
    assert.equal(workspaceDestination(value), "/app/dashboard", JSON.stringify(value));
  }
});

const guestApi = load("features/guests/services/guestApi.ts", { "../../auth/services/authService": auth });

test("guest API maps status and transport failures to safe, operation-specific guidance", async () => {
  const original = globalThis.fetch;
  const cases = [
    [400, () => guestApi.createGuest("10", { firstName: "Sam" }), /Check the guest details/],
    [401, () => guestApi.listGuests("10"), /sign in again/],
    [403, () => guestApi.deleteGuest("10", "guest"), /permission/],
    [404, () => guestApi.updateGuest("10", "guest", {}), /no longer available.*Refresh your guest list/],
    [500, () => guestApi.listGuests("10"), /couldn(?:.|&#x27;)t load your guest list/],
    [500, () => guestApi.createGuest("10", { firstName: "Sam" }), /confirm whether this guest was added/],
  ];
  try {
    for (const [status, run, message] of cases) {
      globalThis.fetch = async () => json({ error: "private exception and record ID" }, status);
      await assert.rejects(run(), error => {
        assert.equal(error.status, status);
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, /private exception/);
        return true;
      });
    }
    globalThis.fetch = async () => { throw new Error("private network details"); };
    await assert.rejects(guestApi.listGuests("10"), /Check your connection/);
    await assert.rejects(guestApi.createGuest("10", { firstName: "Sam" }), error => error.uncertain);
  } finally { globalThis.fetch = original; }
});

test("guest form keeps user input after a confirmed rejection and blocks duplicate or uncertain writes", async () => {
  let AddGuestModal;
  const form = host(() => AddGuestModal({ eventId: "10", onReview() {}, onAccessError() {}, onClose() {}, onAdded() {} }));
  const request = deferred();
  let writes = 0;
  ({ AddGuestModal } = load("features/guests/AddGuestModal.tsx", {
    react: form.react, "../../components/ui": ui, "./services/guestApi": {
      GuestApiError: guestApi.GuestApiError,
      createGuest: () => { writes++; return writes === 1 ? request.promise : Promise.reject(new guestApi.GuestApiError("Check your guest list.", 0, true)); },
    },
  }));
  const submit = () => find(form.render(), node => node.type === "form").props.onSubmit(submitEvent);
  await submit();
  assert.match(form.html(), /Enter a first name/);
  find(form.render(), node => node.props.label === "First name").props.onChange({ target: { value: "Sam" } });
  const first = submit(); await submit(); assert.equal(writes, 1);
  request.reject(new guestApi.GuestApiError("Check the guest details and try again.", 400));
  await first;
  assert.match(form.html(), /Check the guest details/);
  assert.match(form.html(), /value="Sam"/);
  await submit(); await submit();
  assert.equal(writes, 2);
  assert.match(form.html(), /Review guest list/);
});

class EventSessionError extends Error {}
const rsvpApi = load("features/guests/services/rsvpApi.ts", {
  "../../../services/apiConfig": { apiUrl: path => path },
  "../../events/services/eventApi": { EventSessionError, authenticatedEventRequest: async () => ({ token: "fixture" }) },
});
const settings = {
  eventName: "Fixture event", status: "OPEN", deadline: "2030-02-01T19:00:00Z", eventDate: "2030-02-02",
  reminderSentAt: null, startTime: null, message: "See you there", reminderAt: null,
};

function invitationHost({ sendInvitations, listGuests }) {
  let InvitationBuilder;
  let loaded = { eventId: "10", settings, guests: [{ guestId: "g1", rsvpStatus: "UNINVITED", email: "guest@example.test" }] };
  const form = host(() => InvitationBuilder({
    eventId: "10", eventName: settings.eventName, eventDate: settings.eventDate, venue: null, loaded,
    onSaved: (nextSettings, guests) => { loaded = { ...loaded, settings: nextSettings, guests }; },
    onSessionExpired() {}, onAccessRevoked() {},
  }));
  ({ InvitationBuilder } = load("features/guests/Invitations.tsx", {
    react: form.react, "../../components/page": page, "../../components/ui": ui, "../events/EventsContext": {},
    "../events/services/eventApi": { EventSessionError },
    "./services/guestApi": { ...guestApi, listGuests },
    "./services/rsvpApi": { ...rsvpApi, sendInvitations },
  }, "export { InvitationBuilder };"));
  return { ...form, submit: () => find(form.render(), node => node.type === "form").props.onSubmit(submitEvent),
    click: label => button(form.render(), label).props.onClick() };
}

test("invitation request feedback reflects accepted and unsuccessful counts; guest refresh retry never sends again", async () => {
  let sends = 0, reads = 0;
  const result = deferred();
  const invitation = invitationHost({
    sendInvitations: () => { sends++; return result.promise; },
    listGuests: async () => {
      reads++;
      if (reads === 1) throw new Error("private database details");
      return [{ guestId: "g1", rsvpStatus: "PENDING", email: "guest@example.test" }];
    },
  });
  const first = invitation.submit(); await invitation.submit();
  assert.equal(sends, 1);
  result.resolve({ settings, queued: 1, failed: 1, skippedNoEmail: 1 });
  await first;
  assert.match(invitation.html(), /1 invitation submitted/);
  assert.match(invitation.html(), /confirm submission for 1 invitation/);
  assert.match(invitation.html(), /may be out of date/);
  assert.doesNotMatch(invitation.html(), /private database|Sent 1 invitation/);
  await invitation.submit();
  assert.equal(sends, 1);
  await invitation.click("Refresh guest list");
  assert.equal(sends, 1);
  assert.equal(reads, 2);
  assert.doesNotMatch(invitation.html(), /may be out of date/);
  assert.match(invitation.html(), /1<\/b><span>Pending/);
});

test("unconfirmed invitation submission requires refresh and review; confirmed validation keeps the draft", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => json({ error: { code: "VALIDATION_ERROR", fields: { deadline: "private internal value", unsafe: "raw SQL" } } }, 422);
    const validation = invitationHost({ sendInvitations: rsvpApi.sendInvitations, listGuests: async () => [] });
    await validation.submit();
    assert.match(validation.html(), /Choose a future deadline/);
    assert.doesNotMatch(validation.html(), /private internal value|raw SQL/);
    const error = new rsvpApi.RsvpApiError("Offline", 0, "NETWORK");
    let sends = 0;
    const uncertain = invitationHost({ sendInvitations: async () => { sends++; throw error; }, listGuests: async () => [] });
    await uncertain.submit();
    assert.match(uncertain.html(), /couldn(?:.|&#x27;)t confirm whether your invitations were submitted/);
    await uncertain.click("Refresh guest list");
    await uncertain.submit();
    assert.equal(sends, 1);
    assert.match(uncertain.html(), /Continue editing/);
  } finally { globalThis.fetch = original; }
});

test("timeline does not promise email delivery or repeat a pending or unconfirmed deletion", async () => {
  class TimelineApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
  let DeleteActivityDialog, request = deferred(), writes = [];
  const feedback = [];
  const props = { eventId: "10", item: { title: "Cake", itemId: "3", visibility: "TEAM" },
    onClose() {}, onDeleted: (...args) => feedback.push(args), onActionError: () => false, onReview() {} };
  const dialog = host(() => DeleteActivityDialog(props));
  ({ DeleteActivityDialog } = load("features/planning/Timeline.tsx", {
    react: dialog.react, qrcode: {}, "../../components/ui": ui, "../../components/page": page,
    "../events/EventsContext": {}, "../events/services/eventApi": { EventSessionError },
    "../../routes/navigation": {}, "./timelineFormat": { formatRange: () => "Noon" },
    "./timelineApi": { TimelineApiError, deleteTimelineItem: (...args) => { writes.push(args); return request.promise; } },
  }, "export { DeleteActivityDialog };"));
  const click = () => button(dialog.render(), "Delete").props.onClick();
  const first = click();
  await button(dialog.render(), "Deleting...").props.onClick(); assert.equal(writes.length, 1);
  request.resolve(); await first;
  assert.deepEqual(feedback[0], ["Activity deleted."]);
  find(dialog.render(), node => node.props.type === "checkbox").props.onChange({ target: { checked: true } });
  request = deferred(); const second = click();
  request.resolve(); await second;
  assert.deepEqual(writes[1], ["10", "3", true]);
  assert.match(feedback[1][0], /couldn(?:.|&#x27;)t confirm that notifications were sent/);
  assert.equal(feedback[1][1], "warning");
  request = deferred(); const third = click();
  request.reject(new TimelineApiError("private diagnostic", 500)); await third;
  assert.match(dialog.html(), /Refresh timeline/);
  assert.doesNotMatch(dialog.html(), /private diagnostic/);
  assert.equal(feedback.length, 2);
});
