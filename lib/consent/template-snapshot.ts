import "server-only";
import { createHash } from "crypto";

export type ConsentTemplateInput = {
  title: string;
  body: string;
  version: number;
};

export type ConsentTemplateSnapshot = {
  templateTitleSnapshot: string;
  templateBodySnapshot: string;
  templateVersion: number;
  templateHash: string;
};

export function withRenderedTemplateHash<T extends ConsentTemplateInput>(
  template: T,
): T & { renderedTemplateHash: string } {
  return {
    ...template,
    renderedTemplateHash: buildConsentTemplateSnapshot(template).templateHash,
  };
}

export function buildConsentTemplateSnapshot(
  input: ConsentTemplateInput,
): ConsentTemplateSnapshot {
  const templateTitleSnapshot = input.title;
  const templateBodySnapshot = input.body;
  const templateVersion = input.version;
  const canonical =
    `${templateTitleSnapshot}\n---\n${templateBodySnapshot}\n---\n${templateVersion}`;
  const templateHash = createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  return {
    templateTitleSnapshot,
    templateBodySnapshot,
    templateVersion,
    templateHash,
  };
}
