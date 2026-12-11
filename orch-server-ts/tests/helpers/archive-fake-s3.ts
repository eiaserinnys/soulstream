import { createServer } from "node:http";

export async function fakeS3() {
  const objects = new Map<string, Buffer>();
  const requests: { method: string; url: string; authorization: string; ifNoneMatch?: string }[] = [];
  const server = createServer((req, res) => {
    const key = req.url!;
    requests.push({ method: req.method!, url: key, authorization: req.headers.authorization ?? "", ifNoneMatch: req.headers["if-none-match"] });
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => { objects.set(key, Buffer.concat(chunks)); res.writeHead(200).end(); });
    } else if (req.method === "DELETE") { objects.delete(key); res.writeHead(204).end(); }
    else {
      const data = objects.get(key);
      if (!data) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "content-length": data.length });
      res.end(req.method === "GET" ? data : undefined);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server address unavailable");
  return { endpoint: `http://127.0.0.1:${address.port}`, requests,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
