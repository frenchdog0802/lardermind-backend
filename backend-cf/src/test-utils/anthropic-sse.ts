/** Helpers to fake an Anthropic Messages SSE stream in tests. */
export type Ev = [string, Record<string, unknown>];

export function sseBody(events: Ev[]): string {
  return events.map(([t, d]) => `event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`).join('');
}

/** Streams the body in tiny slices so events are split across chunks. */
export function streamResponse(body: string, slice = 11): Response {
  const bytes = new TextEncoder().encode(body);
  let i = 0;
  const rs = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(i, i + slice));
      i += slice;
    },
  });
  return new Response(rs, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

