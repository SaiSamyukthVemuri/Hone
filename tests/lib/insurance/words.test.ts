import { expect, it } from "vitest";
import { sentThrough } from "@/lib/insurance/words";

it("keeps the capitals of a company name inside a sentence", () => {
  expect((["office_ally", "insurer_site", "client", "other"] as const).map(sentThrough)).toEqual(["Office Ally", "the insurer's own website", "the client submits it", "another way"]);
});
