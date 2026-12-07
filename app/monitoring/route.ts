import {
  forwardUpstream,
  readCappedBody,
  sentryEnvelopeUpstreamUrl,
} from "@/lib/observability/egress-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const body = await readCappedBody(req);
  if (body === null) return new Response(null, { status: 413 });
  const upstream = sentryEnvelopeUpstreamUrl(body);
  if (upstream === null) return new Response(null, { status: 400 });
  return forwardUpstream(upstream, "POST", req.headers, body);
}
