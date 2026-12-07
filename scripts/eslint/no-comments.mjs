import path from "node:path";
import { exemptionReason, isExcludedPath } from "../comments/policy.mjs";

export const noComments = {
  meta: {
    type: "suggestion",
    docs: { description: "New code carries no comments; existing files may only lose them." },
    schema: [
      {
        type: "object",
        properties: { allowed: { type: "object", additionalProperties: { type: "integer", minimum: 0 } } },
        additionalProperties: false,
      },
    ],
    messages: {
      banned:
        "Comments are banned. Put the reason in a name, a type, a test, or docs/decisions/. {{file}} has {{count}} comment(s); the ratchet allows {{allowed}}.",
    },
  },
  create(context) {
    const file = path
      .relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename())
      .split(path.sep)
      .join("/");
    return {
      "Program:exit"() {
        if (isExcludedPath(file)) return;
        const comments = context.sourceCode
          .getAllComments()
          .filter((c) => (c.type === "Line" || c.type === "Block") && !exemptionReason(c.value));
        const allowed = context.options[0]?.allowed?.[file] ?? 0;
        if (comments.length <= allowed) return;
        const data = { file, count: String(comments.length), allowed: String(allowed) };
        const flagged = allowed === 0 ? comments : comments.slice(-1);
        for (const comment of flagged) context.report({ loc: comment.loc, messageId: "banned", data });
      },
    };
  },
};

export const commentsPlugin = { rules: { "no-comments": noComments } };
