export const DOCS = [
  /^docs\//,
  /^README\.md$/,
  /^CLAUDE\.md$/,
  /\.md$/,
  /^\.github\/(ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)/,
];

export const isDocsPath = (file) => DOCS.some((re) => re.test(file));
