export const ALLOWED_COMMENT =
  /^(\/\s*<|\s*(@ts-|eslint|@vitest-environment|@jest-environment|prettier-ignore|istanbul|c8\s|v8\s|@license|@preserve|#\s*source|global\s|exemption-db-pair:|@refresh|@jsx|webpack|turbopack|[#@]__PURE__|biome-ignore))|^!|@license|SPDX-License|@deprecated/;
export const CONSTRAINT_LINE = /^ (Security|Constraint): \S.{0,100}$/;
const JS_TYPE_DOC = /^\*[\s\S]*@(type|typedef|param|returns?|template|satisfies|import|callback|property)\b/;

export function commentAllowed(comment, filename) {
  if (comment.type === "Shebang") return true;
  if (ALLOWED_COMMENT.test(comment.value)) return true;
  if (comment.type === "Line" && CONSTRAINT_LINE.test(comment.value)) return true;
  return comment.type === "Block" && /\.[cm]?jsx?$/.test(filename) && JS_TYPE_DOC.test(comment.value);
}

export const noComments = {
  meta: {
    type: "suggestion",
    messages: {
      prose:
        "Prose comments are not kept here. Name things so the code explains itself; a non-obvious security or money rule may stay as one `// Security: ...` or `// Constraint: ...` line.",
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!commentAllowed(comment, context.filename)) context.report({ loc: comment.loc, messageId: "prose" });
        }
      },
    };
  },
};

export const commentsPlugin = { rules: { "no-comments": noComments } };
