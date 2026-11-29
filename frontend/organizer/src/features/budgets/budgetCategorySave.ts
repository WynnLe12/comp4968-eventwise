import { addBudgetCategory, editBudgetCategory, BudgetRequestError,
  type BudgetCategory, type BudgetCategoryInput, type EventBudgetResponse } from "./budgetApi";

export function calculatePlannedCents(totalCents: number, percentage: string | null): number {
  const percentageUnits = Math.round(Number(percentage ?? 0) * 100);
  return Math.round((totalCents * percentageUnits) / 10000);
}

function hasEdits(draft: BudgetCategory, saved?: BudgetCategory): boolean {
  return !saved || draft.name.trim() !== saved.name || draft.sortOrder !== saved.sortOrder ||
    (draft.allocationPercentage === null || saved.allocationPercentage === null
      ? draft.allocationPercentage !== saved.allocationPercentage
      : Number(draft.allocationPercentage) !== Number(saved.allocationPercentage));
}

export interface CategoryWrite {
  categoryId: string;
  input: BudgetCategoryInput;
}

export async function saveCategoryChanges(
  budget: EventBudgetResponse, draft: BudgetCategory[], accountId: string, isActive: () => boolean,
) {
  const totalCents = Math.round(Number(budget.totalBudget) * 100);
  const confirmed = new Map<string, BudgetCategory>();
  let failure: { error: unknown; write: CategoryWrite } | null = null;
  for (const category of draft) {
    if (!isActive()) break;
    if (!hasEdits(category, budget.categories.find(saved => saved.categoryId === category.categoryId))) continue;
    const { categoryId } = category;
    const input = {
      name: category.name.trim(),
      allocationPercentage: Number(category.allocationPercentage).toFixed(2),
      plannedAmount: (calculatePlannedCents(totalCents, category.allocationPercentage) / 100).toFixed(2),
      sortOrder: category.sortOrder,
    };
    try {
      let savedId = categoryId;
      if (categoryId.startsWith("new-")) {
        const result = await addBudgetCategory(budget.eventId, input, accountId);
        if (typeof result?.categoryId !== "string" || !/^[1-9]\d*$/.test(result.categoryId)) {
          throw new BudgetRequestError(201, "We couldn't confirm your category was saved.", true);
        }
        savedId = result.categoryId;
      } else {
        await editBudgetCategory(budget.eventId, categoryId, input, accountId);
      }
      confirmed.set(categoryId, { ...category, ...input, categoryId: savedId });
    } catch (error) {
      failure = { error, write: { categoryId, input } };
      break;
    }
  }
  const originalIds = new Set(budget.categories.map(item => item.categoryId));
  return {
    count: confirmed.size,
    failure,
    draft: draft.map(item => confirmed.get(item.categoryId) ?? item),
    budget: {
      ...budget,
      categories: [
        ...budget.categories.map(item => confirmed.get(item.categoryId) ?? item),
        ...Array.from(confirmed).filter(([id]) => !originalIds.has(id)).map(([, item]) => item),
      ],
    },
  };
}

export function reviewCategoryWrite(budget: EventBudgetResponse, write: CategoryWrite) {
  return budget.categories.find(category =>
    (write.categoryId.startsWith("new-") || category.categoryId === write.categoryId) &&
    category.name === write.input.name && category.sortOrder === write.input.sortOrder &&
    category.allocationPercentage !== null && Number(category.allocationPercentage) === Number(write.input.allocationPercentage) &&
    Number(category.plannedAmount) === Number(write.input.plannedAmount),
  );
}

export function reconcileBudgetDraft(
  previous: EventBudgetResponse, draft: BudgetCategory[], refreshed: EventBudgetResponse,
  resolvedIds: ReadonlySet<string> = new Set(),
) {
  const pending = new Map(draft.filter(item => !resolvedIds.has(item.categoryId) &&
    hasEdits(item, previous.categories.find(saved => saved.categoryId === item.categoryId)))
    .map(item => [item.categoryId, item]));
  const result = refreshed.categories.map(saved => {
    const edited = pending.get(saved.categoryId);
    pending.delete(saved.categoryId);
    if (!edited) return saved;
    const original = previous.categories.find(item => item.categoryId === saved.categoryId);
    return {
      ...saved,
      name: !original || edited.name !== original.name ? edited.name : saved.name,
      allocationPercentage: !original || edited.allocationPercentage !== original.allocationPercentage
        ? edited.allocationPercentage : saved.allocationPercentage,
      sortOrder: !original || edited.sortOrder !== original.sortOrder ? edited.sortOrder : saved.sortOrder,
    };
  });
  return [...result, ...pending.values()];
}
