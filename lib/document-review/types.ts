export type ScanKind = "card" | "machine" | "receipt" | "insurance";

export type Candidate = {
  key: string;
  label: string;
  value: string;
  source: string;
};

export type Review = {
  fields: Candidate[];
  warnings: string[];
};
