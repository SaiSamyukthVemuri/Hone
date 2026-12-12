export declare const NANPA_NPA_REPORT_URL: string;
export declare const US_STATES_AND_DC: ReadonlySet<string>;
export declare const RULE: string;
export declare function selectAreaCodes(csvText: string): {
  fileDate: string;
  canada: string[];
  unitedStates: string[];
};
