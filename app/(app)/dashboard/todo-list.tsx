"use client";

import { useState } from "react";
import { PendingLink } from "@/components/pending-link";
import {
  TODO_COMPACT_COUNT,
  type DashboardTodo,
} from "@/lib/dashboard/todo-model";

export function DashboardTodoList({ todo }: { todo: DashboardTodo }) {
  const [expanded, setExpanded] = useState(false);

  if (!todo.hasItems) {
    return (
      <p className="rounded-lg border border-dashed border-neutral-300 px-4 py-6 text-sm text-neutral-500 dark:border-neutral-700">
        Nothing to do right now. Finished work drops off this list
        automatically.
      </p>
    );
  }

  const hiddenCount = Math.max(0, todo.items.length - TODO_COMPACT_COUNT);
  const visible = expanded ? todo.items : todo.items.slice(0, TODO_COMPACT_COUNT);

  return (
    <>
    <ul id="dashboard-todo-list" className="flex flex-col divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
      {visible.map((item) => {
        const urgent = item.tone === "urgent";
        return (
          <li
            key={item.id}
            data-todo-id={item.id}
            data-todo-kind={item.kind}
            className={
              urgent
                ? "flex flex-wrap items-start justify-between gap-3 border-l-4 border-l-amber-500 bg-amber-50 px-4 py-3 first:rounded-t-lg last:rounded-b-lg dark:bg-amber-950/30"
                : "flex flex-wrap items-start justify-between gap-3 px-4 py-3"
            }
          >
            <div className="min-w-0 flex-1 basis-64">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span
                  className={
                    urgent
                      ? "break-words font-medium text-amber-900 dark:text-amber-200"
                      : "break-words font-medium text-neutral-900 dark:text-neutral-100"
                  }
                >
                  {item.subject.label}
                </span>
                <span
                  aria-hidden
                  className="text-xs text-neutral-400 dark:text-neutral-600"
                >
                  ·
                </span>
                <span
                  className={
                    urgent
                      ? "text-sm text-amber-800 dark:text-amber-300/90"
                      : "text-sm text-neutral-600 dark:text-neutral-400"
                  }
                >
                  {item.reason}
                </span>
              </div>
              {item.detail && (
                <p className="mt-0.5 break-words text-xs text-neutral-500 dark:text-neutral-500">
                  {item.detail}
                </p>
              )}
            </div>
            <PendingLink
              href={item.action.href}
              className="self-center shrink-0 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:border-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-neutral-100 dark:hover:bg-neutral-900"
            >
              {item.action.label}
            </PendingLink>
          </li>
        );
      })}
    </ul>
    {hiddenCount > 0 && (
      <button
        type="button"
        data-testid="todo-disclosure-toggle"
        aria-expanded={expanded}
        aria-controls="dashboard-todo-list"
        onClick={() => setExpanded((v) => !v)}
        className="mt-2 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:border-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-neutral-100 dark:hover:bg-neutral-900"
      >
        {expanded ? "Show less" : `Show ${hiddenCount} more`}
      </button>
    )}
    {todo.moreCount > 0 && (
      <p className="mt-2 text-xs text-neutral-500">
        Older items beyond this list are not included.
      </p>
    )}
    </>
  );
}
