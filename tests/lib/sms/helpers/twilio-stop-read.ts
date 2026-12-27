/** A provider fake for tests about SENDING: the sender's question for an earlier STOP is answered "none", every other request goes to `send`. */
export function withNoProviderStop<A extends [unknown, RequestInit?]>(send: (...args: A) => Promise<Response>) {
  return (...args: A): Promise<Response> =>
    (args[1]?.method ?? "GET") === "GET" && String(args[0]).includes("/Messages.json?From=")
      ? Promise.resolve(new Response(JSON.stringify({ messages: [], next_page_uri: null })))
      : send(...args);
}
