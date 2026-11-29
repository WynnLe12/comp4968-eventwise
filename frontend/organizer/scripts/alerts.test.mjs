import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function loadTsModule(relativePath, mocks = {}) {
  const fullPath = path.join(root, relativePath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  const fn = vm.runInThisContext(`(function(exports, require, module) { ${outputText}\n })`, { filename: fullPath });
  fn(module.exports, (spec) => (spec in mocks ? mocks[spec] : require(spec)), module);
  return module.exports;
}

const formatMoney = (amount) => {
  const value = Number(amount);
  const formatted = Math.abs(value).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? "-" : ""}$${formatted}`;
};

const { buildEventAlerts } = loadTsModule("src/features/alerts/alertsData.ts", {
  "../dashboard/dashboardApi": { formatMoney },
});

function makeDashboard(overrides = {}) {
  return {
    eventId: "1",
    asOfDate: "2026-11-29",
    budget: {
      eventBudget: "10000.00",
      allocatedBudget: "5000.00",
      committedTotal: "2000.00",
      paidTotal: "0.00",
      outstandingTotal: "2000.00",
      remainingBudget: "8000.00",
      isOverBudget: false,
      categories: [],
    },
    payments: {
      windowDays: 7,
      overdueTotal: "0.00",
      overdueCount: 0,
      upcomingTotal: "0.00",
      upcomingCount: 0,
      items: [],
    },
    guests: null,
    tasks: { total: 0, completed: 0, overdue: 0, percentComplete: 0, nextDue: [] },
    unavailable: [],
    ...overrides,
  };
}

test("buildEventAlerts includes payments due in 0..7 days and overdue, excludes day 8", () => {
  const dashboard = makeDashboard({
    payments: {
      windowDays: 7,
      overdueTotal: "100.00",
      overdueCount: 1,
      upcomingTotal: "900.00",
      upcomingCount: 2,
      items: [
        { expenseId: "1", description: "Overdue deposit", vendorName: "Venue Co", categoryName: "Venue", dueDate: "2026-11-28", outstandingAmount: "100.00", isOverdue: true },
        { expenseId: "2", description: "Due today", vendorName: null, categoryName: "Food", dueDate: "2026-11-29", outstandingAmount: "300.00", isOverdue: false },
        { expenseId: "3", description: "Due in 7 days", vendorName: "DJ", categoryName: "Music", dueDate: "2026-12-06", outstandingAmount: "600.00", isOverdue: false },
        { expenseId: "4", description: "Due in 8 days", vendorName: "Florist", categoryName: "Decor", dueDate: "2026-12-07", outstandingAmount: "200.00", isOverdue: false },
      ],
    },
  });

  const alerts = buildEventAlerts(dashboard);
  assert.equal(alerts.length, 3);
  assert.equal(alerts[0].title, "Payment overdue");
  assert.equal(alerts[1].title, "Payment due today");
  assert.equal(alerts[2].title, "Payment due in 7 days");
  assert.ok(alerts.every((a) => a.targetPage === "expenses"));
});

test("buildEventAlerts flags only over-budget categories and returns empty list when healthy", () => {
  const dashboard = makeDashboard({
    budget: {
      ...makeDashboard().budget,
      categories: [
        { categoryId: "1", categoryName: "Venue", plannedAmount: "5000.00", committedTotal: "5000.00", paidTotal: "0.00", remainingBudget: "0.00", isOverBudget: false },
        { categoryId: "2", categoryName: "Flowers", plannedAmount: "1000.00", committedTotal: "1250.50", paidTotal: "0.00", remainingBudget: "-250.50", isOverBudget: true },
      ],
    },
  });

  const alerts = buildEventAlerts(dashboard);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].title, "Flowers is over budget");
  assert.match(alerts[0].body, /\$250\.50 above your \$1,000\.00 allocation/);
  assert.equal(alerts[0].targetPage, "budget");

  assert.deepEqual(buildEventAlerts(makeDashboard()), []);
});
