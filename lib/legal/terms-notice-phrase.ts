export const termsNoticePhrase = (count: number, version: string, again = 0) =>
  `SEND ${count} ${count === 1 ? "NOTICE" : "NOTICES"} ${version}${again > 0 ? ` ${again} AGAIN` : ""}`;
