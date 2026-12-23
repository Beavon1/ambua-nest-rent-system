/** Serves a stored `data:image/…;base64,…` value as an image response. */
export function imageDataUrlResponse(dataUrl: string): Response {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(dataUrl);
  if (!match) return Response.json({ error: "No image attached." }, { status: 404 });
  return new Response(Buffer.from(match[2], "base64"), {
    headers: {
      "Content-Type": match[1],
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
