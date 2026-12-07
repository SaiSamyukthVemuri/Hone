/**
 * ADR golden-0002: one owner per concept. A golden-path concept (scripts/golden-paths.mjs CONCEPT_OWNERS) may be
 * declared only in its owner file. A second declaration is how duplicate sources of truth start: the copy drifts,
 * and the golden path's proofs keep testing the original while production runs the copy.
 */
import path from "node:path";
import { CONCEPT_OWNERS } from "../golden-paths.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

function declaredName(node) {
  switch (node.type) {
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration":
    case "TSEnumDeclaration":
      return node.id?.name ?? null;
    case "VariableDeclarator":
      return node.id.type === "Identifier" ? node.id.name : null;
    default:
      return null;
  }
}

const oneOwner = {
  meta: {
    type: "problem",
    docs: { description: "A golden-path concept is declared only in its owner file (ADR golden-0002)." },
    schema: [],
  },
  create(context) {
    const file = path.relative(ROOT, context.filename ?? context.getFilename()).split(path.sep).join("/");
    const check = (node) => {
      const name = declaredName(node);
      if (!name) return;
      for (const c of CONCEPT_OWNERS) {
        if (c.retired?.includes(name)) {
          context.report({ node, message: `\`${name}\` was a duplicate of \`${c.name}\` and is retired. FIX: import { ${c.name} } from "@/${c.owner.replace(/\.tsx?$/, "")}" (ADR golden-0002).` });
        } else if (c.name === name && file !== c.owner && !c.recorded?.includes(file)) {
          context.report({ node, message: `\`${name}\` has one owner: ${c.owner}. FIX: import it from "@/${c.owner.replace(/\.tsx?$/, "")}" and delete this copy (ADR golden-0002).` });
        }
      }
    };
    return {
      FunctionDeclaration: check,
      ClassDeclaration: check,
      TSTypeAliasDeclaration: check,
      TSInterfaceDeclaration: check,
      TSEnumDeclaration: check,
      VariableDeclarator: check,
    };
  },
};

export const goldenPlugin = { rules: { "one-owner": oneOwner } };
